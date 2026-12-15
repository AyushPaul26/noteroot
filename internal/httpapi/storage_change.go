package httpapi

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"net/http"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"noteroot/internal/notebooks"
	"noteroot/internal/objstore"
	"noteroot/internal/storecfg"
	"noteroot/internal/storemigrate"
)

// Changing the object store location (#252, ADR 0007). Nothing is applied
// by a check. A confirmed choice is queued as a pending change that takes
// effect at the next start (config.Load applies it), so a running server
// never swaps its store. Credentials stay in the environment: the candidate
// location is dialled with the credentials already configured.

const (
	storageChangeURL     = "/api/v1/storage/change"
	storageChangeTimeout = 30 * time.Second
	maxChangeBody        = 8 << 10
	keyFingerprintName   = ".key-fingerprint"
)

var storageChangeMu sync.Mutex

type changeRequest struct {
	Endpoint  string `json:"endpoint"`
	Bucket    string `json:"bucket"`
	Region    string `json:"region"`
	PathStyle bool   `json:"pathStyle"`
	Choice    string `json:"choice"`
}

func (c changeRequest) location() storecfg.Location {
	return storecfg.Location{Endpoint: strings.TrimRight(c.Endpoint, "/"), Bucket: c.Bucket, Region: c.Region, PathStyle: c.PathStyle}
}

// storeRefusalBody is the 423 body of a start-check refusal: the stable code
// plus the choices and where a client makes one (#252).
func storeRefusalBody(code, msg string) map[string]any {
	return map[string]any{
		"error": msg, "code": code,
		"options": []string{"migrate", "start_fresh", "attach"},
		"change":  storageChangeURL,
	}
}

// captureID is an Identity that only remembers: the id the server expects
// changes at the next start, not now.
type captureID struct{ id string }

func (c *captureID) Load() (string, error) { return c.id, nil }
func (c *captureID) Save(id string) error  { c.id = id; return nil }

// keyFingerprint identifies an encrypted notebook's key without being key
// material: a hash of the public key check stored in its manifest.
func keyFingerprint(nb *notebooks.Notebook) string {
	if nb.Manifest.Encryption == nil || nb.Manifest.Encryption.Check == "" {
		return ""
	}
	sum := sha256.Sum256([]byte("noteroot key fingerprint v1\n" + nb.Manifest.Encryption.Check))
	return hex.EncodeToString(sum[:])
}

func fingerprintKey(storeID, slug string) (string, error) {
	ks, err := objstore.NewKeyspace(storeID, slug)
	if err != nil {
		return "", err
	}
	return ks.Prefix() + keyFingerprintName, nil
}

// putFingerprints records, for every encrypted notebook that has none yet,
// the fingerprint of its key in the store. It returns how many failed.
func (s *Server) putFingerprints(ctx context.Context, st objstore.Store, storeID string) int {
	failed := 0
	for _, nb := range s.reg.List() {
		fp := keyFingerprint(nb)
		if fp == "" {
			continue
		}
		key, err := fingerprintKey(storeID, nb.Manifest.Slug)
		if err != nil {
			failed++
			continue
		}
		if _, err := st.Head(ctx, key); err == nil {
			continue
		} else if !errors.Is(err, objstore.ErrNotFound) {
			failed++
			continue
		}
		if err := st.Put(ctx, key, strings.NewReader(fp), int64(len(fp))); err != nil {
			failed++
		}
	}
	if failed > 0 {
		s.log.Warn("storage: key fingerprints could not be recorded", "count", failed)
	}
	return failed
}

// rollbackFreshStore removes what this request itself just wrote to a new
// location (its marker and key fingerprints) so a failed start fresh leaves
// the location empty and can be tried again. Nothing else is ever deleted.
func (s *Server) rollbackFreshStore(ctx context.Context, st objstore.Store, storeID string) {
	// A fresh bounded context: the request's own may be what ran out.
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Second)
	defer cancel()
	keys := []string{objstore.MarkerKey}
	for _, nb := range s.reg.List() {
		if k, err := fingerprintKey(storeID, nb.Manifest.Slug); err == nil && keyFingerprint(nb) != "" {
			keys = append(keys, k)
		}
	}
	failed := 0
	for _, k := range keys {
		if err := st.Delete(ctx, k); err != nil {
			failed++
		}
	}
	if failed > 0 {
		s.log.Warn("storage change: the new location could not be cleaned up", "count", failed)
	}
}

func readSmall(ctx context.Context, st objstore.Store, key string) (string, error) {
	rc, err := st.Get(ctx, key)
	if err != nil {
		return "", err
	}
	defer func() { _ = rc.Close() }()
	b, err := io.ReadAll(io.LimitReader(rc, 256))
	return strings.TrimSpace(string(b)), err
}

// localHasNotes reports whether the notebook's vault holds any file other
// than hidden bookkeeping (the git directory, the opaque manifest).
func localHasNotes(nb *notebooks.Notebook) bool {
	found := false
	_ = filepath.WalkDir(nb.Layout.Vault(), func(p string, d fs.DirEntry, err error) error {
		if err != nil || found {
			return nil
		}
		if strings.HasPrefix(d.Name(), ".") && p != nb.Layout.Vault() {
			if d.IsDir() {
				return filepath.SkipDir
			}
			return nil
		}
		if d.Type().IsRegular() {
			found = true
		}
		return nil
	})
	return found
}

// attachProblems lists why attaching to the store with this id would lose or
// mix data. Empty means attach is safe: each encrypted notebook's own key
// matches the one recorded in the store, and every notebook that has notes
// here has objects there.
func (s *Server) attachProblems(ctx context.Context, st objstore.Store, storeID string) ([]string, error) {
	var out []string
	for _, nb := range s.reg.List() {
		slug := nb.Manifest.Slug
		ks, err := objstore.NewKeyspace(storeID, slug)
		if err != nil {
			continue
		}
		if fp := keyFingerprint(nb); fp != "" {
			got, err := readSmall(ctx, st, ks.Prefix()+keyFingerprintName)
			switch {
			case errors.Is(err, objstore.ErrNotFound):
				out = append(out, "the key of the encrypted notebook \""+slug+"\" cannot be checked: the location records no key for it")
			case err != nil:
				return nil, objstore.Typed(err)
			case got != fp:
				out = append(out, "the key of the encrypted notebook \""+slug+"\" does not match the one in the location")
			}
		}
		if localHasNotes(nb) {
			page, err := st.List(ctx, ks.VaultPrefix(), "", 1)
			if err != nil {
				return nil, objstore.Typed(err)
			}
			if len(page.Items) == 0 {
				out = append(out, "the notebook \""+slug+"\" has notes here that the location does not hold")
			}
		}
	}
	return out, nil
}

type changeOption struct {
	Choice    string `json:"choice"`
	Available bool   `json:"available"`
	Reason    string `json:"reason,omitempty"`
	// Plan is what a migration would copy (migrate only).
	Plan *storemigrate.Plan `json:"plan,omitempty"`
}

func decodeChange(w http.ResponseWriter, r *http.Request) (changeRequest, bool) {
	var req changeRequest
	if err := json.NewDecoder(io.LimitReader(r.Body, maxChangeBody)).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "bad JSON"})
		return req, false
	}
	if err := req.location().Validate(); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return req, false
	}
	return req, true
}

// openCandidate opens the candidate location with the configured
// credentials, answering the refusal itself.
func (s *Server) openCandidate(w http.ResponseWriter, r *http.Request, req changeRequest) (objstore.Store, bool) {
	if s.cfg.S3AccessKey == "" || s.cfg.S3SecretKey == "" {
		writeJSON(w, http.StatusConflict, map[string]string{
			"error": "object storage credentials are not configured (NOTEROOT_S3_ACCESS_KEY and NOTEROOT_S3_SECRET_KEY)",
			"code":  "storage_not_configured",
		})
		return nil, false
	}
	if !s.endpointAllowed(req.Endpoint) {
		writeJSON(w, http.StatusForbidden, map[string]string{
			"error": "this endpoint is not allowed: use the configured endpoint, or list it in NOTEROOT_S3_CHANGE_ENDPOINTS",
			"code":  "endpoint_not_allowed",
		})
		return nil, false
	}
	cur := storecfg.Location{Endpoint: strings.TrimRight(s.cfg.S3Endpoint, "/"), Bucket: s.cfg.S3Bucket}
	if loc := req.location(); loc.Endpoint == cur.Endpoint && loc.Bucket == cur.Bucket {
		writeJSON(w, http.StatusConflict, map[string]string{"error": "this is the location already in use", "code": "same_location"})
		return nil, false
	}
	st, err := s.openStoreAt(req.location())
	if err != nil {
		s.storageChangeFailed(w, r, err)
		return nil, false
	}
	return st, true
}

func (s *Server) storageChangeFailed(w http.ResponseWriter, r *http.Request, err error) {
	s.log.Warn("storage change: the location could not be used", "reason", offsiteReason(err),
		"request_id", requestIDFrom(r.Context()))
	code := http.StatusBadGateway
	switch {
	case errors.Is(err, objstore.ErrTimeout):
		code = http.StatusGatewayTimeout
	case errors.Is(err, objstore.ErrUnavailable):
		code = http.StatusServiceUnavailable
	}
	writeJSON(w, code, map[string]string{"error": "the location could not be reached or refused access", "reason": offsiteReason(err)})
}

// currentLocation says only that a location is in use: an endpoint or bucket
// name is kept out of answers, like everywhere else (notes.go).
func (s *Server) currentLocation() map[string]any {
	return map[string]any{"configured": s.cfg.S3Enabled()}
}

// endpointAllowed: the candidate is dialled with the server's S3
// credentials, so only the configured endpoint (another bucket there) or one
// the operator listed may be used. Anything else would let a user send the
// credentials' signature to a host of their choice.
func (s *Server) endpointAllowed(endpoint string) bool {
	endpoint = strings.TrimRight(endpoint, "/")
	if endpoint == strings.TrimRight(s.cfg.S3Endpoint, "/") {
		return true
	}
	for _, e := range s.cfg.S3ChangeEndpoints {
		if endpoint == e {
			return true
		}
	}
	return false
}

// checkStorageChange handles POST /api/v1/storage/change: it reads the
// candidate location and reports what it holds and which choices exist. It
// writes nothing and queues nothing; cancelling means not confirming.
func (s *Server) checkStorageChange(w http.ResponseWriter, r *http.Request) {
	req, ok := decodeChange(w, r)
	if !ok {
		return
	}
	st, ok := s.openCandidate(w, r, req)
	if !ok {
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), storageChangeTimeout)
	defer cancel()
	id := objstore.FileIdentity(filepath.Join(s.cfg.DataDir, storecfg.StoreIDFile))
	in, err := objstore.Inspect(ctx, st, id)
	if err != nil {
		s.storageChangeFailed(w, r, err)
		return
	}
	mig, plan := s.migrateOption(ctx, in)
	mig.Plan = plan
	opts := []changeOption{
		mig,
		{Choice: "start_fresh", Available: in.State == objstore.StateEmpty},
		{Choice: "attach"},
	}
	if !opts[1].Available {
		opts[1].Reason = "Start fresh needs an empty location."
	}
	switch in.State {
	case objstore.StateSame, objstore.StateOther:
		problems, err := s.attachProblems(ctx, st, in.Marker.StoreID)
		if err != nil {
			s.storageChangeFailed(w, r, err)
			return
		}
		opts[2].Available = len(problems) == 0
		opts[2].Reason = strings.Join(problems, "; ")
	default:
		opts[2].Reason = "Attach needs a location that holds a NoteRoot store."
	}
	s.log.Info("storage change checked", "state", string(in.State), "request_id", requestIDFrom(r.Context()))
	writeJSON(w, http.StatusOK, map[string]any{
		"current": s.currentLocation(),
		"state":   string(in.State), "options": opts,
	})
}

// confirmStorageChange handles POST /api/v1/storage/change/confirm: it
// performs start fresh or attach against the candidate location and queues
// the switch for the next start.
func (s *Server) confirmStorageChange(w http.ResponseWriter, r *http.Request) {
	req, ok := decodeChange(w, r)
	if !ok {
		return
	}
	switch req.Choice {
	case "migrate":
		s.startMigrationConfirmed(w, r, req)
		return
	case "start_fresh", "attach":
	default:
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "choice must be migrate, start_fresh or attach"})
		return
	}
	st, ok := s.openCandidate(w, r, req)
	if !ok {
		return
	}
	storageChangeMu.Lock()
	defer storageChangeMu.Unlock()
	ctx, cancel := context.WithTimeout(r.Context(), storageChangeTimeout)
	defer cancel()
	have, _ := objstore.FileIdentity(filepath.Join(s.cfg.DataDir, storecfg.StoreIDFile)).Load()
	id := &captureID{id: have}

	var m objstore.Marker
	var err error
	if req.Choice == "start_fresh" {
		m, err = objstore.StartFresh(ctx, st, id, objstore.ResolveOptions{Conditional: s.capabilityOK(objstore.CapConditionalWrites)})
		if errors.Is(err, objstore.ErrLocationNotEmpty) {
			writeJSON(w, http.StatusConflict, map[string]string{"error": "the location is not empty: start fresh needs an empty location"})
			return
		}
	} else {
		var mk objstore.Marker
		if mk, err = objstore.ReadMarker(ctx, st); err == nil {
			var problems []string
			if problems, err = s.attachProblems(ctx, st, mk.StoreID); err == nil && len(problems) > 0 {
				writeJSON(w, http.StatusConflict, map[string]any{"error": "attach refused: " + strings.Join(problems, "; "), "problems": problems})
				return
			}
		}
		if err == nil {
			m, err = objstore.Attach(ctx, st, id)
		}
	}
	if err != nil {
		if _, msg, refusal := storeRefusal(err); refusal {
			writeJSON(w, http.StatusConflict, map[string]string{"error": msg})
			return
		}
		s.storageChangeFailed(w, r, err)
		return
	}
	if req.Choice == "start_fresh" {
		// A fresh store is only usable when every key fingerprint is in it.
		if s.putFingerprints(ctx, st, m.StoreID) > 0 {
			s.rollbackFreshStore(ctx, st, m.StoreID)
			writeJSON(w, http.StatusBadGateway, map[string]string{"error": "the location could not be prepared; nothing was changed"})
			return
		}
	}
	if err := storecfg.WritePending(s.cfg.DataDir, storecfg.Pending{Location: req.location(), StoreID: m.StoreID, Choice: req.Choice}); err != nil {
		s.log.Error("storage change could not be queued", "err", err, "request_id", requestIDFrom(r.Context()))
		if req.Choice == "start_fresh" {
			s.rollbackFreshStore(ctx, st, m.StoreID)
		}
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "the change could not be saved"})
		return
	}
	s.log.Info("storage change queued", "choice", req.Choice, "request_id", requestIDFrom(r.Context()))
	writeJSON(w, http.StatusOK, map[string]any{
		"choice": req.Choice, "restartRequired": true,
		"message": "Restart NoteRoot to switch. The previous location keeps its objects and its marker; " +
			"nothing was copied or deleted there, and you can remove it yourself when you no longer need it.",
	})
}

// storageChangeStatus handles GET /api/v1/storage/change.
func (s *Server) storageChangeStatus(w http.ResponseWriter, r *http.Request) {
	p, ok, err := storecfg.ReadPending(s.cfg.DataDir)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "the pending change is unreadable"})
		return
	}
	out := map[string]any{"pending": ok, "current": s.currentLocation()}
	if ok {
		out["choice"] = p.Choice
	}
	if m, busy := s.migrationSnapshot(); busy {
		out["migration"] = migrationProgress(m)
	}
	writeJSON(w, http.StatusOK, out)
}

// cancelStorageChange handles DELETE /api/v1/storage/change: a queued change
// is dropped and the previous configuration stays active.
func (s *Server) cancelStorageChange(w http.ResponseWriter, r *http.Request) {
	storageChangeMu.Lock()
	defer storageChangeMu.Unlock()
	if err := s.cancelMigration(); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "the migration could not be cancelled"})
		return
	}
	if err := storecfg.ClearPending(s.cfg.DataDir); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "the pending change could not be removed"})
		return
	}
	s.log.Info("storage change cancelled", "request_id", requestIDFrom(r.Context()))
	writeJSON(w, http.StatusOK, map[string]any{"pending": false})
}
