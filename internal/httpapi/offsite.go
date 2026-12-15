package httpapi

import (
	"context"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"sync"
	"time"

	"noteroot/internal/backup"
	"noteroot/internal/crypt"
	"noteroot/internal/notebooks"
	"noteroot/internal/objstore"
	objs3 "noteroot/internal/objstore/s3"
	"noteroot/internal/resources"
	"noteroot/internal/storecfg"
)

// Offsite shipping statuses. "ok" and "failed" come from backup.ShipOffsite;
// "skipped" says why a backup was deliberately not sent; "not_run" is a
// notebook whose backup was never shipped since the server started (S3 off,
// or no scheduled backup yet). A failure is never reported as anything else.
const (
	offsiteOK      = "ok"
	offsiteFailed  = "failed"
	offsiteSkipped = "skipped"
	offsiteNotRun  = "not_run"
)

// storeIDFile remembers, in the data directory, which object store this
// server expects (#228). The note storage wiring (#251) reads the same file,
// so backups and notes can never refer to different stores.
const storeIDFile = storecfg.StoreIDFile

// OffsiteStatus is the last offsite shipment of one notebook's scheduled
// backup. It holds counts and reason codes only: no key, URL, bucket,
// credential or note name.
type OffsiteStatus struct {
	At          time.Time `json:"at"`
	Status      string    `json:"status"`
	Reason      string    `json:"reason,omitempty"`
	Backup      string    `json:"backup,omitempty"` // the manifest file shipped
	Files       int       `json:"files,omitempty"`
	Retries     int       `json:"retries,omitempty"`
	Kept        int       `json:"kept,omitempty"`
	Pruned      int       `json:"pruned,omitempty"`
	PruneFailed bool      `json:"prune_failed,omitempty"`
}

// offsiteStore keeps the last status per notebook, in memory: the next
// scheduled backup reports again, and a restart starts as "not_run".
type offsiteStore struct {
	mu   sync.Mutex
	last map[string]OffsiteStatus

	now func() time.Time
	// gate keeps a shipment and an offsite drill apart (one at a time).
	gate chan struct{}
	// sleep waits between tries (nil: a timer); a test removes the wait.
	sleep func(context.Context, time.Duration) error
}

func newOffsiteStore() offsiteStore {
	return offsiteStore{last: map[string]OffsiteStatus{}, now: time.Now, gate: make(chan struct{}, 1)}
}

// acquire waits for the gate or for ctx.
func (o *offsiteStore) acquire(ctx context.Context) error {
	select {
	case o.gate <- struct{}{}:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (o *offsiteStore) release() { <-o.gate }

func (o *offsiteStore) set(slug string, st OffsiteStatus) {
	o.mu.Lock()
	o.last[slug] = st
	o.mu.Unlock()
}

func (o *offsiteStore) get(slug string) OffsiteStatus {
	o.mu.Lock()
	defer o.mu.Unlock()
	return o.last[slug]
}

// offsiteBackend is the remote a sweep ships to, opened once per sweep.
type offsiteBackend struct {
	store objstore.Store
	id    string // the store id from the marker
	err   error  // why it could not be opened; every notebook then reports it
}

// openOffsiteStore builds the S3 compatible client from the existing
// NOTEROOT_S3_* settings.
func (s *Server) openOffsiteStore() (objstore.Store, error) {
	return s.openStoreAt(storecfg.Location{Endpoint: s.cfg.S3Endpoint, Bucket: s.cfg.S3Bucket,
		Region: s.cfg.S3Region, PathStyle: s.cfg.S3PathStyle})
}

// openStoreAt opens the object store at loc with the configured credentials.
func (s *Server) openStoreAt(loc storecfg.Location) (objstore.Store, error) {
	st, err := resources.NewS3Store(resources.S3Config{
		Endpoint:  loc.Endpoint,
		Bucket:    loc.Bucket,
		Region:    loc.Region,
		AccessKey: s.cfg.S3AccessKey,
		SecretKey: s.cfg.S3SecretKey,
		PathStyle: loc.PathStyle,
		SSE:       s.cfg.S3SSE,
		SSEKeyID:  s.cfg.S3SSEKeyID,
		Transport: s.transport,
	})
	if err != nil {
		return nil, objstore.ErrUnavailable
	}
	return objs3.New(st), nil
}

// openOffsite opens the remote and runs the store start check (#228): the
// marker must be the store this server remembers, or be created once for a
// new store. A refusal is reported by reason on every notebook and nothing
// is written.
func (s *Server) openOffsite(ctx context.Context) *offsiteBackend {
	return s.openOffsiteOpt(ctx, objstore.ResolveOptions{Conditional: s.capabilityOK(objstore.CapConditionalWrites)})
}

// openOffsiteReadOnly is openOffsite for a reader: a store without a marker
// is reported as such and never initialized.
func (s *Server) openOffsiteReadOnly(ctx context.Context) *offsiteBackend {
	return s.openOffsiteOpt(ctx, objstore.ResolveOptions{ReadOnly: true})
}

func (s *Server) openOffsiteOpt(ctx context.Context, opt objstore.ResolveOptions) *offsiteBackend {
	store, err := s.openOffsiteStore()
	if err != nil {
		s.log.Error("offsite backup: the object store could not be opened", "reason", offsiteReason(err))
		return &offsiteBackend{err: err}
	}
	id := objstore.FileIdentity(filepath.Join(s.cfg.DataDir, storeIDFile))
	m, err := objstore.Resolve(ctx, store, id, opt)
	if err != nil {
		s.log.Error("offsite backup: the object store was refused", "reason", offsiteReason(err))
		return &offsiteBackend{err: err}
	}
	return &offsiteBackend{store: store, id: m.StoreID}
}

// offsiteReason is the reason code of a store or shipping error: a class,
// never the error's own text.
func offsiteReason(err error) string {
	for _, c := range []struct {
		err  error
		code string
	}{
		{objstore.ErrStoreMismatch, "store_mismatch"},
		{objstore.ErrMarkerMissing, "marker_missing"},
		{objstore.ErrMarkerCorrupt, "marker_corrupt"},
		{objstore.ErrMarkerUnsupported, "marker_unsupported"},
		{objstore.ErrAccessDenied, "access_denied"},
		{objstore.ErrTimeout, "timeout"},
		{context.DeadlineExceeded, "timeout"},
		{backup.ErrRemoteMismatch, "remote_mismatch"},
		{objstore.ErrBadKey, "bad_key"},
		{context.Canceled, "canceled"},
	} {
		if errors.Is(err, c.err) {
			return c.code
		}
	}
	return "unavailable"
}

// shipOffsite sends one notebook's freshly made backup offsite and records
// the outcome. It never fails the local backup.
func (s *Server) shipOffsite(ctx context.Context, ob *offsiteBackend, nb *notebooks.Notebook, m backup.Manifest, manifestPath string) {
	slug := nb.Manifest.Slug
	st := OffsiteStatus{At: s.offsite.now()}
	if manifestPath != "" {
		st.Backup = filepath.Base(manifestPath)
	}
	switch {
	case ob.err != nil:
		st.Status, st.Reason = offsiteFailed, offsiteReason(ob.err)
	case manifestPath == "":
		st.Status, st.Reason = offsiteFailed, "manifest_not_saved"
	case nb.Manifest.Encrypted() && !sealedOnDisk(nb.Layout.Backups(), m):
		// A locked notebook's backup was not sealed: nothing readable may
		// leave the machine, so it stays local.
		st.Status, st.Reason = offsiteSkipped, "not_sealed"
	default:
		st = s.shipSealed(ctx, ob, nb, m, manifestPath, st)
	}
	s.offsite.set(slug, st)
	s.logOffsite(slug, st)
}

func (s *Server) shipSealed(ctx context.Context, ob *offsiteBackend, nb *notebooks.Notebook, m backup.Manifest, manifestPath string, st OffsiteStatus) OffsiteStatus {
	ks, err := objstore.NewKeyspace(ob.id, nb.Manifest.Slug)
	if err != nil {
		st.Status, st.Reason = offsiteFailed, "bad_key"
		return st
	}
	// An offsite restore drill waits for a shipment and a shipment for a
	// drill: the manifest is written last, so a drill in between would see a
	// backup that is merely not finished.
	if err := s.offsite.acquire(ctx); err != nil {
		st.Status, st.Reason = offsiteFailed, "canceled"
		return st
	}
	defer s.offsite.release()
	res, err := backup.ShipOffsite(ctx, backup.OffsiteOptions{
		Store: ob.store,
		Keys:  ks,
		Sleep: s.offsite.sleep,
		Log:   s.log.With("notebook", nb.Manifest.Slug),
	}, nb.Layout.Backups(), m, manifestPath)
	st.Files, st.Retries, st.Kept, st.Pruned = res.Uploaded, res.Retries, res.Kept, res.Pruned
	st.PruneFailed = res.PruneErr != nil
	if err != nil {
		st.Status, st.Reason = offsiteFailed, offsiteReason(err)
		return st
	}
	st.Status = offsiteOK
	return st
}

// sealedOnDisk reports whether every data file of the backup is ciphertext.
func sealedOnDisk(dir string, m backup.Manifest) bool {
	for _, name := range []string{m.BundlePath, m.StatePath} {
		if name == "" {
			continue
		}
		f, err := os.Open(filepath.Join(dir, filepath.Base(name)))
		if err != nil {
			return false
		}
		head := make([]byte, 16)
		n, _ := f.Read(head)
		_ = f.Close()
		if !crypt.IsEncrypted(head[:n]) {
			return false
		}
	}
	return true
}

func (s *Server) logOffsite(slug string, st OffsiteStatus) {
	attrs := []any{"notebook", slug, "status", st.Status, "reason", st.Reason, "backup", st.Backup,
		"files", st.Files, "retries", st.Retries, "kept", st.Kept, "pruned", st.Pruned, "prune_failed", st.PruneFailed}
	switch st.Status {
	case offsiteOK:
		s.log.Info("offsite backup", attrs...)
	case offsiteFailed:
		s.log.Error("offsite backup failed", attrs...)
	default:
		s.log.Warn("offsite backup skipped", attrs...)
	}
}

// offsiteStatus serves the last offsite shipment of a notebook.
func (s *Server) offsiteStatus(w http.ResponseWriter, r *http.Request) {
	nb, ok := s.reg.Get(r.PathValue("slug"))
	if !ok {
		http.NotFound(w, r)
		return
	}
	st := s.offsite.get(nb.Manifest.Slug)
	if st.Status == "" {
		st = OffsiteStatus{Status: offsiteNotRun}
	}
	writeJSON(w, http.StatusOK, st)
}
