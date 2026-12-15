package httpapi

import (
	"context"
	"errors"
	"path/filepath"
	"strconv"
	"sync"

	"noteroot/internal/notebooks"
	"noteroot/internal/objstore"
	"noteroot/internal/vault"
)

// notesRemote is the object store that holds notes when the owner opted in
// (NOTEROOT_S3_NOTES, #251). The store start check (#228) runs on the first
// write and its result is kept; a refusal is never kept, so the owner's fix
// takes effect on the next write.
type notesRemote struct {
	mu    sync.Mutex
	store objstore.Store
	id    string
}

// noteRemoteEnabled reports whether notes are written to the object store:
// S3 is configured and the opt-in is set. Otherwise no note ever causes an
// object-store call.
func (s *Server) noteRemoteEnabled() bool {
	return s.cfg.S3Notes && s.cfg.S3Enabled()
}

// remoteStore returns the store and its id after the start check. The
// remembered id is the file the offsite backups use, so notes and backups
// always refer to one store.
func (s *Server) remoteStore(ctx context.Context) (objstore.Store, string, error) {
	s.notesRemote.mu.Lock()
	defer s.notesRemote.mu.Unlock()
	if s.notesRemote.store != nil {
		return s.notesRemote.store, s.notesRemote.id, nil
	}
	st, err := s.openOffsiteStore()
	if err != nil {
		s.log.Error("note storage: the object store could not be opened", "reason", offsiteReason(err),
			"request_id", requestIDFrom(ctx))
		s.storeHealth.Report(err)
		return nil, "", err
	}
	id := objstore.FileIdentity(filepath.Join(s.cfg.DataDir, storeIDFile))
	// The check runs under the lock, so it is bounded: a hung endpoint must
	// not hold every other note write for longer than one store call.
	// The start probe is waited for first (it is bounded), so the check below
	// gets its whole timeout.
	s.waitStartProbe(ctx)
	cctx, cancel := context.WithTimeout(ctx, objstore.DefaultWriteTimeout)
	defer cancel()
	// The marker is created with a conditional write only when the probe saw
	// the backend honour it; without a passing probe the feature stays off.
	m, err := objstore.Resolve(cctx, st, id, objstore.ResolveOptions{Conditional: s.capabilityOK(objstore.CapConditionalWrites)})
	if err != nil {
		if _, _, refusal := storeRefusal(err); !refusal {
			err = objstore.Typed(err) // a class, never the error's own text
		}
		s.log.Warn("note storage: the object store was refused", "reason", offsiteReason(err),
			"request_id", requestIDFrom(ctx))
		s.storeHealth.Report(err)
		return nil, "", err
	}
	s.storeHealth.Report(nil)
	// Record each encrypted notebook's key fingerprint once, so a later
	// attach (#252) can tell whether a location holds the right keys.
	fctx, fcancel := context.WithTimeout(ctx, objstore.DefaultWriteTimeout)
	s.putFingerprints(fctx, st, m.StoreID)
	fcancel()
	st = objstore.WithHealth(st, s.storeHealth) // every call from now on reports, this first one too
	s.notesRemote.store, s.notesRemote.id = st, m.StoreID
	return st, m.StoreID, nil
}

// isStorageError reports whether err is an object store failure (a class
// from objstore or a start check refusal), as opposed to a local one.
func isStorageError(err error) bool {
	if _, _, ok := storeRefusal(err); ok {
		return true
	}
	for _, c := range []error{objstore.ErrUnavailable, objstore.ErrTimeout, objstore.ErrAccessDenied, objstore.ErrBadKey, context.Canceled, errStorageReadOnly} {
		if errors.Is(err, c) {
			return true
		}
	}
	return false
}

// vaultForRead is the notebook's vault with a lazily resolved object store:
// only when the cache lacks something does the vault resolve the store (the
// start check included) and ask it. Without the opt-in it is the plain vault.
func (s *Server) vaultForRead(ctx context.Context, nb *notebooks.Notebook) *vault.Vault {
	v := vault.Open(nb.Layout.Vault())
	if !s.noteRemoteEnabled() {
		return v
	}
	slug := nb.Manifest.Slug
	return v.WithRemote(ctx, &vault.Remote{
		Lazy: func(ctx context.Context) (objstore.Store, objstore.Keyspace, error) {
			st, id, err := s.remoteStore(ctx)
			if err != nil {
				return nil, objstore.Keyspace{}, err
			}
			ks, err := objstore.NewKeyspace(id, slug)
			return st, ks, err
		},
		VaultMarker: filepath.Join(nb.Layout.App(), "cache-vault.done"),
		TrashMarker: filepath.Join(nb.Layout.App(), "cache-trash.done"),
	})
}

// trashForRead opens the notebook's trash for reading. With the object store
// opt-in a trash directory that was never filled from the store is filled
// first; a failure is returned, never shown as an empty trash.
func (s *Server) trashForRead(ctx context.Context, nb *notebooks.Notebook) (*vault.Trash, error) {
	tr := vault.OpenTrash(s.vaultForRead(ctx, nb), nb.Layout.Trash())
	if err := tr.WarmFromRemote(); err != nil {
		return nil, err
	}
	return tr, nil
}

// warnVisibleKeys logs one WARN per notebook whose note paths are object
// keys (the S3 notes opt-in with a notebook that is not opaque, #269). Only
// the slug is logged: never a note name, key, endpoint or credential.
func (s *Server) warnVisibleKeys() {
	if !s.noteRemoteEnabled() {
		return
	}
	for _, nb := range s.reg.List() {
		if !vault.IsOpaque(nb.Layout.Vault()) {
			s.log.Warn("note storage: note paths are object keys visible to the bucket operator; hide file names to avoid it",
				"notebook", nb.Manifest.Slug)
		}
	}
}

// hydrateCold fills the cache of every notebook whose cache is not yet
// complete (no marker: a fresh disk, or the first start with the opt-in)
// from the object store, trash included: a fresh disk with an intact store
// comes back as it was. A complete cache makes no request. The search index and the derived parts of
// state.db rebuild from the notes through the usual paths. A failure is
// logged, never fatal: a cold read fetches what it needs, and a listing asks
// again.
func (s *Server) hydrateCold(ctx context.Context) {
	if !s.noteRemoteEnabled() {
		return
	}
	for _, nb := range s.reg.List() {
		if ctx.Err() != nil {
			return
		}
		v := s.vaultForRead(ctx, nb)
		if err := v.WarmFromRemote(); err != nil {
			s.log.Warn("note storage: the cache could not be filled", "notebook", nb.Manifest.Slug, "reason", offsiteReason(err))
			continue
		}
		if err := vault.OpenTrash(v, nb.Layout.Trash()).WarmFromRemote(); err != nil {
			s.log.Warn("note storage: the trash could not be filled", "notebook", nb.Manifest.Slug, "reason", offsiteReason(err))
		}
	}
}

// vaultForWrite opens the notebook's vault for writing notes: with the
// opt-in every write reaches the notebook's keyspace in the object store
// before the local file changes, bounded by ctx. Without it the vault is
// local only. The error is typed (a store refusal or an objstore class) and
// goes to vaultError.
func (s *Server) vaultForWrite(ctx context.Context, nb *notebooks.Notebook) (*vault.Vault, error) {
	v := vault.Open(nb.Layout.Vault())
	if !s.noteRemoteEnabled() {
		return v, nil
	}
	if err := s.storageGate(); err != nil {
		return nil, err
	}
	st, id, err := s.remoteStore(ctx)
	if err != nil {
		return nil, err
	}
	ks, err := objstore.NewKeyspace(id, nb.Manifest.Slug)
	if err != nil {
		return nil, err
	}
	return v.WithRemote(ctx, &vault.Remote{Store: st, Keys: ks}), nil
}

// conversionRemote is the store a conversion keeps in step (#276): with the
// opt-in, the notebook's keyspace in the object store, resolved lazily; nil
// otherwise.
func (s *Server) conversionRemote(nb *notebooks.Notebook) *vault.Remote {
	if !s.noteRemoteEnabled() {
		return nil
	}
	slug := nb.Manifest.Slug
	return &vault.Remote{
		Lazy: func(ctx context.Context) (objstore.Store, objstore.Keyspace, error) {
			st, id, err := s.remoteStore(ctx)
			if err != nil {
				return nil, objstore.Keyspace{}, err
			}
			ks, err := objstore.NewKeyspace(id, slug)
			return st, ks, err
		},
		VaultMarker: filepath.Join(nb.Layout.App(), "cache-vault.done"),
		TrashMarker: filepath.Join(nb.Layout.App(), "cache-trash.done"),
	}
}

// startNotebookMove copies the notebook's objects to the prefix dst names
// (#279 rename, #280 archive); dst gets the store id. Without the opt-in it
// makes no store call and returns nil. The copies are made before the local
// step, so a failure here changes nothing; the old objects are removed by
// finishNotebookMove afterwards.
func (s *Server) startNotebookMove(ctx context.Context, from string, dst func(id string) (string, error), requireEmpty bool) (*objstore.Move, error) {
	if !s.noteRemoteEnabled() {
		return nil, nil
	}
	if err := s.storageGate(); err != nil {
		return nil, err
	}
	// leftovers of an earlier move must not meet the objects of this one
	if err := s.runStoreCleanup(ctx); err != nil {
		return nil, err
	}
	st, id, err := s.remoteStore(ctx)
	if err != nil {
		return nil, err
	}
	src, err := objstore.NewKeyspace(id, from)
	if err != nil {
		return nil, err
	}
	to, err := dst(id)
	if err != nil {
		return nil, err
	}
	mv, err := objstore.StartMove(ctx, st, src.Prefix(), to, 0, requireEmpty)
	if err != nil {
		err = storeClass(err)
		s.log.Warn("notebook move: the objects could not be copied", "notebook", from,
			"reason", offsiteReason(err), "request_id", requestIDFrom(ctx))
		return nil, err
	}
	return mv, nil
}

// renamedPrefix is the prefix of a notebook under its new slug.
func renamedPrefix(slug string) func(string) (string, error) {
	return func(id string) (string, error) {
		ks, err := objstore.NewKeyspace(id, slug)
		return ks.Prefix(), err
	}
}

// archivedNotebooks is the reserved segment that holds deleted notebooks in
// the store (#280). A slug has no underscore, so it never names a notebook.
const archivedNotebooks = "archived_notebooks"

// archivedPrefix is where a deleted notebook goes: the store id, the
// reserved segment, then the name of its local archive (slug and unix time).
func archivedPrefix(slug string, stamp int64) func(string) (string, error) {
	return func(id string) (string, error) {
		// id and slug are validated by the caller (NewKeyspace of the source)
		name := slug + "-" + strconv.FormatInt(stamp, 10)
		return id + "/" + archivedNotebooks + "/" + name + "/", nil
	}
}

// storeClass reduces a store error to its class so no endpoint, bucket or
// key reaches a response or a log; ErrTargetNotEmpty is kept as it is.
func storeClass(err error) error {
	if errors.Is(err, objstore.ErrTargetNotEmpty) {
		return objstore.ErrTargetNotEmpty
	}
	return objstore.Typed(err)
}

// abortNotebookMove removes the copies after the local step failed.
func (s *Server) abortNotebookMove(ctx context.Context, mv *objstore.Move, op, slug string) {
	if mv == nil {
		return
	}
	// the request may be the reason it failed: clean up on a fresh context
	cctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 2*objstore.DefaultWriteTimeout)
	defer cancel()
	if err := mv.Abort(cctx); err != nil {
		s.log.Warn("notebook "+op+": copies remain in the object store", "notebook", slug,
			"reason", offsiteReason(objstore.Typed(err)), "request_id", requestIDFrom(ctx))
	}
}

// finishNotebookMove removes the originals after the local step worked. A
// failure is logged, never returned: the notebook already moved. Originals
// that could not be removed (their copies are good) are recorded for a later
// cleanup, so a notebook created under the old slug never reads them back.
// An original that could not be carried over is kept and logged at ERROR:
// it may be the only copy in the store.
func (s *Server) finishNotebookMove(ctx context.Context, mv *objstore.Move, op, slug string) {
	if mv == nil {
		return
	}
	cctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*objstore.DefaultWriteTimeout)
	defer cancel()
	res, err := mv.Finish(cctx)
	switch {
	case err != nil:
		s.log.Warn("notebook "+op+": old objects remain in the object store", "notebook", slug,
			"reason", offsiteReason(storeClass(err)), "request_id", requestIDFrom(ctx))
		s.noteCleanupAdd(mv.From())
	case res.CopyFailed > 0:
		s.log.Error("notebook "+op+": objects could not be carried over and stay under the old prefix",
			"notebook", slug, "objects", res.CopyFailed, "request_id", requestIDFrom(ctx))
	case res.DeleteFailed > 0:
		s.log.Warn("notebook "+op+": old objects remain in the object store", "notebook", slug,
			"left", res.DeleteFailed, "reason", "delete failed", "request_id", requestIDFrom(ctx))
		s.noteCleanupAdd(mv.From())
	}
}
