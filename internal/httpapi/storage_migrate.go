package httpapi

import (
	"context"
	"errors"
	"net/http"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"

	"noteroot/internal/objstore"
	"noteroot/internal/storecfg"
	"noteroot/internal/storemigrate"
)

// Migrating the object store to a new location (#253, ADR 0007). The copy
// runs in the background (storemigrate); until the owner restarts onto the
// result, every write is refused with 423 and a migration code, so the
// source cannot drift from the copy. The record in the data directory makes a
// killed migration resume at the next start.

const (
	codeMigrating       = "storage_migrating"
	codeMigrationFailed = "storage_migration_failed"
	codeMigrationDone   = "storage_migrated_restart"
)

type migrationRun struct {
	mu     sync.Mutex
	active atomic.Bool
	cancel context.CancelFunc
	done   chan struct{}
	m      storecfg.Migration
}

// migrationProgress is what a client may see: counts and codes only.
func migrationProgress(m storecfg.Migration) map[string]any {
	out := map[string]any{
		"state": m.State, "objects": m.Verified, "bytes": m.VerifiedBytes,
		"totalObjects": m.TotalObjects, "totalBytes": m.TotalBytes,
		"unit": m.Unit, "units": len(m.Units),
	}
	if m.Reason != "" {
		out["reason"] = m.Reason
	}
	return out
}

func (s *Server) migrationSnapshot() (storecfg.Migration, bool) {
	s.migr.mu.Lock()
	defer s.migr.mu.Unlock()
	return s.migr.m, s.migr.active.Load()
}

// migrationExempt lists the writes that stay open while a migration is
// recorded: the migration's own endpoints, sign-in, and the locking of
// notebooks (memory only).
func migrationExempt(path string) bool {
	if strings.HasPrefix(path, "/api/v1/storage/") || strings.HasPrefix(path, "/api/v1/auth/") {
		return true
	}
	if _, rest, ok := notebookRoute(path); ok {
		switch rest {
		case "encryption/unlock", "encryption/lock", "contentlock/unlock", "contentlock/lock":
			return true
		}
	}
	return false
}

// migrationGuard refuses every write while a migration is recorded.
func (s *Server) migrationGuard(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.Method {
		case http.MethodGet, http.MethodHead, http.MethodOptions:
			next.ServeHTTP(w, r)
			return
		}
		if !s.migr.active.Load() || migrationExempt(r.URL.Path) {
			next.ServeHTTP(w, r)
			return
		}
		m, _ := s.migrationSnapshot()
		code, msg := codeMigrating, "the storage is being migrated to a new location; writes are paused until it is done"
		switch m.State {
		case storecfg.MigrationFailed:
			code, msg = codeMigrationFailed, "the storage migration stopped; writes stay paused until it is resumed or cancelled"
		case storecfg.MigrationComplete:
			code, msg = codeMigrationDone, "the migration is done; restart NoteRoot to switch to the new location (or cancel the change)"
		}
		s.log.Debug("write refused: storage migration", "code", code, "method", r.Method, "request_id", requestIDFrom(r.Context()))
		w.Header().Set("Retry-After", "30")
		writeJSON(w, http.StatusLocked, map[string]any{
			"error": msg, "code": code, "migration": migrationProgress(m), "change": storageChangeURL,
		})
	})
}

func (s *Server) migrationDeps(src, dst objstore.Store) storemigrate.Deps {
	return storemigrate.Deps{
		Src: src, Dst: dst, Dir: s.cfg.DataDir, Log: s.log,
		Notebooks: func() []string {
			var out []string
			for _, nb := range s.reg.List() {
				out = append(out, nb.Manifest.Slug)
			}
			return out
		},
		LiveBlobs: func(ctx context.Context, slug string) (map[string]bool, error) {
			nb, ok := s.reg.Get(slug)
			if !ok {
				return nil, errors.New("no such notebook")
			}
			_, journal, cleanup, err := s.openResources(ctx, nb)
			if err != nil {
				return nil, err
			}
			defer cleanup()
			return journal.LiveSHAs()
		},
	}
}

// initMigration picks up a recorded migration at start: it blocks writes and
// resumes one that was running.
func (s *Server) initMigration() {
	m, ok, err := storecfg.ReadMigration(s.cfg.DataDir)
	if err != nil {
		s.log.Error("storage migration record is unreadable; writes stay paused until it is cancelled")
		s.migr.m = storecfg.Migration{State: storecfg.MigrationFailed, Reason: "unreadable_record"}
		s.migr.active.Store(true)
		return
	}
	if !ok {
		return
	}
	s.migr.m = m
	s.migr.active.Store(true)
	if m.State == storecfg.MigrationRunning {
		s.log.Info("storage migration resumes", "verified", m.Verified, "total", m.TotalObjects)
		if err := s.launchMigration(m); err != nil {
			s.log.Error("storage migration could not resume", "reason", offsiteReason(err))
		}
	}
}

// launchMigration runs (or resumes) the migration in the background.
func (s *Server) launchMigration(m storecfg.Migration) error {
	if !s.cfg.S3Enabled() {
		s.failMigration(m, "not_configured")
		return errors.New("object storage is not configured")
	}
	src, err := s.openOffsiteStore()
	if err != nil {
		s.failMigration(m, "unavailable")
		return err
	}
	dst, err := s.openStoreAt(m.Dest)
	if err != nil {
		s.failMigration(m, "unavailable")
		return err
	}
	deps := s.migrationDeps(src, dst)
	ctx, cancel := context.WithCancel(s.encCtx)
	done := make(chan struct{})
	s.migr.mu.Lock()
	s.migr.m, s.migr.cancel, s.migr.done = m, cancel, done
	s.migr.mu.Unlock()
	s.migr.active.Store(true)
	s.encWG.Add(1)
	go func() {
		defer s.encWG.Done()
		defer close(done)
		defer cancel()
		deps.Hook = func(int64) error {
			s.migr.mu.Lock()
			s.migr.m = m
			s.migr.mu.Unlock()
			return nil
		}
		err := storemigrate.Run(ctx, deps, &m)
		s.migr.mu.Lock()
		s.migr.m = m
		s.migr.mu.Unlock()
		if err != nil && !errors.Is(err, context.Canceled) {
			s.log.Error("storage migration stopped", "reason", m.Reason)
		}
	}()
	return nil
}

func (s *Server) failMigration(m storecfg.Migration, reason string) {
	m.State, m.Reason = storecfg.MigrationFailed, reason
	_ = storecfg.WriteMigration(s.cfg.DataDir, m)
	s.migr.mu.Lock()
	s.migr.m = m
	s.migr.mu.Unlock()
	s.migr.active.Store(true)
}

// stopMigration cancels a running migration and waits for it.
func (s *Server) stopMigration() {
	s.migr.mu.Lock()
	cancel, done := s.migr.cancel, s.migr.done
	s.migr.cancel, s.migr.done = nil, nil
	s.migr.mu.Unlock()
	if cancel != nil {
		cancel()
		<-done
	}
}

// migrateOption describes the migrate choice of a check: available only for
// an empty target and a source that is the store this server expects.
func (s *Server) migrateOption(ctx context.Context, in objstore.Inspection) (changeOption, *storemigrate.Plan) {
	opt := changeOption{Choice: "migrate"}
	if _, busy := s.migrationSnapshot(); busy {
		opt.Reason = "A migration is already recorded; cancel or finish it first."
		return opt, nil
	}
	if in.State != objstore.StateEmpty {
		opt.Reason = "Migrate needs an empty location."
		return opt, nil
	}
	src, err := s.openOffsiteStore()
	if err != nil {
		opt.Reason = "The current location could not be opened."
		return opt, nil
	}
	have, _ := objstore.FileIdentity(filepath.Join(s.cfg.DataDir, storecfg.StoreIDFile)).Load()
	mk, err := objstore.ReadMarker(ctx, src)
	if err != nil || have == "" || mk.StoreID != have {
		opt.Reason = "The current location holds no store of this server to migrate."
		return opt, nil
	}
	plan, err := storemigrate.BuildPlan(ctx, s.migrationDeps(src, nil), have)
	if err != nil {
		opt.Reason = "The current location could not be read."
		return opt, nil
	}
	opt.Available = true
	return opt, &plan
}

// startMigrationConfirmed handles confirm with choice migrate.
func (s *Server) startMigrationConfirmed(w http.ResponseWriter, r *http.Request, req changeRequest) {
	dst, ok := s.openCandidate(w, r, req)
	if !ok {
		return
	}
	storageChangeMu.Lock()
	defer storageChangeMu.Unlock()
	ctx, cancel := context.WithTimeout(r.Context(), storageChangeTimeout)
	defer cancel()

	if cur, busy := s.migrationSnapshot(); busy {
		// resuming a stopped migration to the same location
		if cur.State == storecfg.MigrationFailed && cur.Dest == req.location() && cur.DstID != "" && cur.SrcID != "" {
			cur.State, cur.Reason = storecfg.MigrationRunning, ""
			if err := s.launchMigration(cur); err != nil {
				s.storageChangeFailed(w, r, err)
				return
			}
			writeJSON(w, http.StatusAccepted, map[string]any{"choice": "migrate", "migrating": true, "resumed": true, "migration": migrationProgress(cur)})
			return
		}
		writeJSON(w, http.StatusConflict, map[string]string{"error": "a migration is already recorded", "code": "migration_exists"})
		return
	}
	if _, pending, _ := storecfg.ReadPending(s.cfg.DataDir); pending {
		writeJSON(w, http.StatusConflict, map[string]string{"error": "a storage change is already queued; cancel it first", "code": "change_pending"})
		return
	}
	id := objstore.FileIdentity(filepath.Join(s.cfg.DataDir, storecfg.StoreIDFile))
	in, err := objstore.Inspect(ctx, dst, id)
	if err != nil {
		s.storageChangeFailed(w, r, err)
		return
	}
	opt, plan := s.migrateOption(ctx, in)
	if !opt.Available {
		writeJSON(w, http.StatusConflict, map[string]string{"error": opt.Reason, "code": "migrate_unavailable"})
		return
	}
	have, _ := id.Load()
	dstID, err := storemigrate.NewStoreID()
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "the migration could not be prepared"})
		return
	}
	src, err := s.openOffsiteStore()
	if err != nil {
		s.storageChangeFailed(w, r, err)
		return
	}
	m, err := storemigrate.Start(s.migrationDeps(src, dst), req.location(), have, dstID, *plan)
	if err != nil {
		s.log.Error("storage migration could not be recorded", "request_id", requestIDFrom(r.Context()))
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "the migration could not be recorded"})
		return
	}
	if err := s.launchMigration(m); err != nil {
		s.storageChangeFailed(w, r, err)
		return
	}
	s.log.Info("storage migration started", "objects", plan.Objects, "bytes", plan.Bytes, "request_id", requestIDFrom(r.Context()))
	writeJSON(w, http.StatusAccepted, map[string]any{
		"choice": "migrate", "migrating": true, "plan": plan, "migration": migrationProgress(m),
		"message": "Writes are paused while the notes are copied. The previous location is never changed or deleted; " +
			"when the copy is verified, restart NoteRoot to switch.",
	})
}

// cancelMigration drops a recorded migration. The destination keeps what was
// copied (never deleted here) and the source is untouched.
func (s *Server) cancelMigration() error {
	s.stopMigration()
	if err := storecfg.ClearMigration(s.cfg.DataDir); err != nil {
		return err
	}
	s.migr.mu.Lock()
	s.migr.m = storecfg.Migration{}
	s.migr.mu.Unlock()
	s.migr.active.Store(false)
	return nil
}
