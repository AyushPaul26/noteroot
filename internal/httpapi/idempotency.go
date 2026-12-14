package httpapi

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"net/http"
	"regexp"
	"sync"
	"time"

	"noteroot/internal/state"
	"noteroot/internal/vault"
)

// Idempotency-Key support for note and folder writes (#159, ADR 0009).
// The key is optional: a request without it is untouched. The middleware
// sits inside auth, CSRF and the notebook breaker, so none of them can be
// skipped by sending a key.

const (
	idemHeader       = "Idempotency-Key"
	idemRetention    = 7 * 24 * time.Hour
	idemMaxStoreBody = 64 << 10
	idemStripes      = 64
)

var idemKeyRe = regexp.MustCompile(`^[A-Za-z0-9._:-]{1,128}$`)

// idemLocks serialize requests that carry the same key, so two
// simultaneous sends of one operation are applied once.
var idemLocks [idemStripes]sync.Mutex

func idemStripe(key string) *sync.Mutex {
	h := sha256.Sum256([]byte(key))
	return &idemLocks[int(h[0])%idemStripes]
}

// recorder captures the status and body a handler writes while still
// passing them to the client.
type idemRecorder struct {
	http.ResponseWriter
	status int
	buf    bytes.Buffer
	over   bool
}

func (w *idemRecorder) WriteHeader(code int) {
	if w.status == 0 {
		w.status = code
	}
	w.ResponseWriter.WriteHeader(code)
}

func (w *idemRecorder) Write(p []byte) (int, error) {
	if w.status == 0 {
		w.status = http.StatusOK
	}
	if w.buf.Len()+len(p) > idemMaxStoreBody {
		w.over = true
	} else {
		w.buf.Write(p)
	}
	return w.ResponseWriter.Write(p)
}

// idem wraps a notebook write handler with Idempotency-Key handling.
// Only successful (2xx) answers are stored: a failure is retried as a
// normal request.
func (s *Server) idem(h http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		key := r.Header.Get(idemHeader)
		if key == "" {
			h(w, r)
			return
		}
		if !idemKeyRe.MatchString(key) {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid Idempotency-Key"})
			return
		}
		nb, ok := s.reg.Get(r.PathValue("slug"))
		if !ok {
			h(w, r) // the handler answers 404
			return
		}
		if nb.Manifest.Encrypted() {
			// The stored answer carries the note path, which an encrypted
			// notebook keeps out of state.db in clear (ADR 0006), and offline
			// editing excludes these notebooks in v1 (#158): no key is kept.
			h(w, r)
			return
		}
		body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, vault.MaxReadBytes+1))
		if err != nil {
			var tooBig *http.MaxBytesError
			if errors.As(err, &tooBig) {
				writeJSON(w, http.StatusRequestEntityTooLarge, map[string]string{"error": "file too large"})
			} else {
				writeJSON(w, http.StatusBadRequest, map[string]string{"error": "cannot read the request body"})
			}
			return
		}
		r.Body = io.NopCloser(bytes.NewReader(body))

		sum := sha256.New()
		for _, part := range []string{r.Method, "\x00", r.URL.Path, "\x00", r.URL.RawQuery, "\x00", actorFrom(r), "\x00",
			r.Header.Get("If-Match"), "\x00", r.Header.Get("If-None-Match"), "\x00"} {
			sum.Write([]byte(part))
		}
		sum.Write(body)
		fp := hex.EncodeToString(sum.Sum(nil))

		mu := idemStripe(key)
		mu.Lock()
		defer mu.Unlock()

		db, _, err := state.OpenFor(r.Context(), nb.Layout.StateDB(), nb.Layout.Vault())
		if err != nil {
			// Not applying a write we cannot de-duplicate is safer than a double apply.
			s.log.Error("idempotency store unavailable", "notebook", nb.Manifest.Slug, "err", err, "request_id", requestIDFrom(r.Context()))
			writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "idempotency store unavailable"})
			return
		}
		defer func() { _ = db.Close() }()

		prev, found, err := db.IdemGet(r.Context(), key, idemRetention)
		if err != nil {
			s.log.Error("idempotency lookup failed", "notebook", nb.Manifest.Slug, "err", err, "request_id", requestIDFrom(r.Context()))
			writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "idempotency store unavailable"})
			return
		}
		if found {
			if prev.Fingerprint != fp {
				writeJSON(w, http.StatusUnprocessableEntity, map[string]string{"error": "Idempotency-Key was already used for a different request"})
				return
			}
			if prev.ContentType != "" {
				w.Header().Set("Content-Type", prev.ContentType)
			}
			if prev.ETag != "" {
				w.Header().Set("ETag", prev.ETag)
			}
			w.Header().Set("Idempotent-Replayed", "true")
			w.WriteHeader(prev.Status)
			_, _ = w.Write(prev.Body)
			s.log.Debug("idempotent replay", "notebook", nb.Manifest.Slug, "status", prev.Status, "request_id", requestIDFrom(r.Context()))
			return
		}

		rec := &idemRecorder{ResponseWriter: w}
		h(rec, r)
		if rec.over {
			s.log.Warn("idempotency: answer too large to store, a replay will be applied again", "notebook", nb.Manifest.Slug, "request_id", requestIDFrom(r.Context()))
		}
		if rec.status < 200 || rec.status > 299 || rec.over {
			return
		}
		res := state.IdemResult{
			Fingerprint: fp,
			Status:      rec.status,
			ContentType: w.Header().Get("Content-Type"),
			ETag:        w.Header().Get("ETag"),
			Body:        rec.buf.Bytes(),
		}
		// Expired rows go first, so a reused expired key stores its new result.
		if _, err := db.IdemPrune(r.Context(), idemRetention); err != nil {
			s.log.Warn("idempotency prune failed", "notebook", nb.Manifest.Slug, "err", err)
		}
		if err := db.IdemPut(r.Context(), key, res); err != nil {
			s.log.Warn("idempotency store failed", "notebook", nb.Manifest.Slug, "err", err, "request_id", requestIDFrom(r.Context()))
		}
	}
}
