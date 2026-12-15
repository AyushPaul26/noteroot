package httpapi

import (
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"os"
	"strings"
	"sync"
	"time"

	"noteroot/internal/config"
	"noteroot/internal/crypt"
	"noteroot/internal/git"
	"noteroot/internal/index"
	"noteroot/internal/integrations"
	rlog "noteroot/internal/log"
	"noteroot/internal/login"
	"noteroot/internal/notebooks"
	"noteroot/internal/objstore"
	"noteroot/internal/platform"
	"noteroot/internal/plugins"
	"noteroot/internal/resources"
	"noteroot/internal/state"
	"noteroot/internal/vault"
	"noteroot/internal/version"
	"noteroot/web"
)

type Server struct {
	cfg        config.Config
	log        *slog.Logger
	reg        *notebooks.Registry
	plat       *platform.Manager
	plug       *plugins.Manager
	integ      *integrations.Manager
	breakers   *notebooks.Breakers
	recentLogs *rlog.Recent
	clientErrs *windowLimiter
	// sessions holds the login-mode sessions (nil in other modes).
	sessions *login.Store
	throttle *login.Throttle
	http     *http.Server

	// transport is shared by every outbound request this server makes to
	// another service (Karakeep, Slink, S3-compatible storage): nil
	// unless NOTEROOT_TLS_CA_FILE/NOTEROOT_TLS_CLIENT_CERT_FILE are set,
	// in which case http.Client{Transport: s.transport} trusts the extra
	// CA and/or presents the client certificate. Built once here — cfg
	// already validated the same call in config.Load(), so an error on
	// this second pass would mean the files changed from under the
	// process; fall back to the default transport rather than panic.
	transport http.RoundTripper

	// fetchClient is used by fetchResource (#107) to fetch an
	// attachment URL found in imported note content. Unlike transport
	// above, it is nil in production — guardedFetchClient builds one
	// lazily per request so its SSRF dial guard always runs — and is
	// only ever set directly by tests, which point it at an httptest
	// server the guard would otherwise block (loopback).
	fetchClient *http.Client

	// idxc holds one open search index per plain notebook (#137).
	idxc *indexCache

	gitMu sync.Mutex
	git   map[string]*git.Flusher

	// uploadMu serializes the quota-check + journal-begin reservation
	// window across every upload path (server-side, presign). Held only
	// for those two DB operations — never across blob I/O.
	uploadMu sync.Mutex

	// uploadTimeout is NOTEROOT_UPLOAD_TIMEOUT, parsed once at startup.
	// uploadResource extends its request's read/write deadline to this
	// value via http.ResponseController so a large attachment isn't cut
	// off by the much shorter default ReadTimeout/WriteTimeout (#114).
	uploadTimeout time.Duration

	// uploadLocks serializes the requests of one chunked upload (#117):
	// the offset check and the append it guards must be one step.
	uploadLocks keyedMutex

	stopGC     func()
	stopBackup func()
	stopDrill  func()
	// stopPlatSnap ends the platform.db snapshot loop and takes the final
	// snapshot (#230); platSnap is its bookkeeping.
	stopPlatSnap func(context.Context)
	platSnap     platSnapState
	gitShip      gitShipState
	drills       drillStore
	offsite      offsiteStore
	// reconcileGrace is the age an object needs before the store reconcile
	// may remove it (#275).
	reconcileGrace time.Duration
	// notesRemote is the object store of the S3-primary note mode (#251).
	notesRemote notesRemote
	// migr is the recorded migration to a new store location (#253).
	migr migrationRun
	// storeHealth is the read-only switch of the notes store (#231).
	storeHealth *objstore.Health
	// probe is the last capability probe of the S3 store (#236).
	probe probeStore
	// cleanup is the list of store prefixes to empty later (#279, #280).
	cleanup storeCleanup

	// Encryption at rest (#93): conversion jobs, and the KDF parameter
	// source (swapped for a cheap one in tests).
	enc       *encManager
	encParams func() (crypt.Params, error)
	encCtx    context.Context
	encCancel context.CancelFunc
	encWG     sync.WaitGroup
}

func New(cfg config.Config, log *slog.Logger, reg *notebooks.Registry) *Server {
	// Tee every Warn-or-above record into a bounded in-memory ring, on
	// top of (never instead of) wherever log already writes: the
	// diagnostics bundle (/n/{slug}/diagnostics) reads it back as
	// "recent error logs" without needing a separate log-shipping
	// setup. Wrapping here, before any manager is constructed, means
	// every logger derived from this one (s.plug, s.integ, s.plat, and
	// every s.log.Warn/Error call below) is captured too.
	recentLogs := rlog.NewRecent(rlog.DefaultRecentCapacity)
	// WithRequestIDs sits outermost so a *Context call made on behalf of
	// a request (the index, git, S3 and plugin traces) gains its
	// request_id before the ring and the real handler both see it.
	log = slog.New(rlog.WithRequestIDs(rlog.Tee(log.Handler(), recentLogs)))

	state.SetLogger(log)
	vault.SetLogger(log)
	notebooks.SetLogger(log)
	index.SetLogger(log)
	git.SetLogger(log)
	resources.SetLogger(log)
	s := &Server{cfg: cfg, log: log, reg: reg, recentLogs: recentLogs, plat: platform.NewManager(log)}
	s.idxc = newIndexCache(log)
	s.enc = newEncManager()
	s.encParams = crypt.NewParams
	s.encCtx, s.encCancel = context.WithCancel(context.Background())
	s.clientErrs = &windowLimiter{now: time.Now}
	s.drills = newDrillStore()
	s.storeHealth = objstore.NewHealth(objstore.HealthConfig{
		FailAfter:    cfg.S3FailAfter,
		RecoverAfter: cfg.S3RecoverAfter,
		BackoffBase:  time.Duration(cfg.S3ProbeSeconds) * time.Second,
	}, nil, s.onStorageHealthChange)
	s.offsite = newOffsiteStore()
	s.reconcileGrace = vault.DefaultReconcileGrace
	if cfg.AuthMode == config.AuthLogin {
		s.sessions = login.NewStore(cfg.SessionIdle, cfg.SessionMax)
		s.throttle = login.NewThrottle(loginFailuresPerIP, loginFailuresTotal, time.Minute)
	}
	if tr, err := cfg.BuildTransport(); err != nil {
		log.Error("custom TLS transport failed, falling back to default", "err", err)
	} else {
		s.transport = tr
	}
	s.plug = plugins.NewManager(log, func(slug string) plugins.NoteStore {
		return &pluginNoteStore{s: s, slug: slug}
	})
	s.integ = integrations.NewManager(log, func(slug string) plugins.NoteStore {
		return &pluginNoteStore{s: s, slug: slug}
	})
	breakerCooldown, err := time.ParseDuration(cfg.BreakerCooldown)
	if err != nil {
		log.Warn("invalid breaker cooldown, using default", "value", cfg.BreakerCooldown, "default", notebooks.DefaultBreakerCooldown)
		breakerCooldown = notebooks.DefaultBreakerCooldown
	}
	s.breakers = notebooks.NewBreakers(cfg.BreakerThreshold, breakerCooldown)

	mux := http.NewServeMux()
	authMW := s.authMiddleware()

	// Unauthenticated
	mux.HandleFunc("GET /healthz", s.health)
	mux.HandleFunc("GET /readyz", s.ready)
	mux.Handle("/", StaticHandler(web.FS))
	// Login mode (ADR 0005): the sign-in surface is open by design; logout
	// needs the session it ends.
	mux.Handle("GET /api/v1/auth/session", http.HandlerFunc(s.authSession))
	mux.Handle("POST /api/v1/auth/login", Chain(http.HandlerFunc(s.authLogin), CSRF(cfg.PublicOrigin)))
	mux.Handle("POST /api/v1/auth/logout", Chain(http.HandlerFunc(s.authLogout), authMW, CSRF(cfg.PublicOrigin)))

	// Authenticated
	auth := func(h http.HandlerFunc) http.Handler {
		return Chain(h, authMW)
	}
	// Mutations additionally require a non-form content type and a matching
	// Origin/Referer — see CSRF.
	mutating := func(h http.HandlerFunc) http.Handler {
		return Chain(h, authMW, CSRF(cfg.PublicOrigin))
	}
	// nbAuth and nbMutating are auth/mutating plus the per-notebook
	// circuit breaker: used for every route that actually touches a
	// notebook's vault/db/plugins. Notebook *management* — create,
	// rename, delete — stays on plain auth/mutating below, so a broken
	// notebook whose breaker has tripped can still be fixed or removed.
	nbAuth := func(h http.HandlerFunc) http.Handler {
		return Chain(h, authMW, NotebookBreaker(s.breakers))
	}
	nbMutating := func(h http.HandlerFunc) http.Handler {
		return Chain(h, authMW, CSRF(cfg.PublicOrigin), NotebookBreaker(s.breakers))
	}
	// Listing notebooks needs auth like every other route (#134): slugs,
	// names and lock state describe the user's notes. Behind forward-auth
	// the first-run wizard's request carries the identity already; only
	// /healthz, /readyz and the static shell are open (see route_audit_test.go).
	mux.Handle("GET /api/v1/notebooks", auth(s.listNotebooks))
	mux.Handle("POST /api/v1/client-errors", mutating(s.clientError))
	mux.Handle("GET /api/v1/storage/status", auth(s.storageStatus))
	mux.Handle("GET /api/v1/storage/change", auth(s.storageChangeStatus))
	mux.Handle("POST /api/v1/storage/change", mutating(s.checkStorageChange))
	mux.Handle("DELETE /api/v1/storage/change", mutating(s.cancelStorageChange))
	mux.Handle("POST /api/v1/storage/change/confirm", mutating(s.confirmStorageChange))
	mux.Handle("GET /api/v1/user/sidebar", auth(s.getUserSidebar))
	mux.Handle("PUT /api/v1/user/sidebar", mutating(s.putUserSidebar))
	mux.Handle("POST /api/v1/notebooks", mutating(s.createNotebook))
	mux.Handle("PATCH /api/v1/notebooks/{slug}", mutating(s.renameNotebook))
	mux.Handle("DELETE /api/v1/notebooks/{slug}", mutating(s.deleteNotebook))
	mux.Handle("GET /n/{slug}/", nbAuth(s.notebookRoot))
	mux.Handle("GET /n/{slug}/tree", nbAuth(s.tree))
	mux.Handle("GET /n/{slug}/note", nbAuth(s.note))
	mux.Handle("GET /n/{slug}/raw", nbAuth(s.raw))
	mux.Handle("GET /n/{slug}/note/history", nbAuth(s.noteHistory))
	mux.Handle("GET /n/{slug}/note/diff", nbAuth(s.noteDiff))
	mux.Handle("GET /n/{slug}/tags", nbAuth(s.listTags))
	mux.Handle("GET /n/{slug}/duplicates", nbAuth(s.listDuplicates))
	mux.Handle("GET /n/{slug}/search", nbAuth(s.search))
	mux.Handle("GET /n/{slug}/collections", nbAuth(s.listCollections))
	mux.Handle("GET /n/{slug}/collections/{id}/notes", nbAuth(s.collectionNotes))
	mux.Handle("POST /n/{slug}/collections", nbMutating(s.createCollection))
	mux.Handle("PATCH /n/{slug}/collections/{id}", nbMutating(s.updateCollection))
	mux.Handle("DELETE /n/{slug}/collections/{id}", nbMutating(s.deleteCollection))
	mux.Handle("GET /n/{slug}/trash", nbAuth(s.listTrash))
	mux.Handle("GET /n/{slug}/trash/note", nbAuth(s.trashedNote))
	mux.Handle("PUT /n/{slug}/note", nbMutating(s.idem(s.putNote)))
	mux.Handle("PATCH /n/{slug}/note", nbMutating(s.idem(s.moveNote)))
	mux.Handle("DELETE /n/{slug}/note", nbMutating(s.idem(s.deleteNote)))
	mux.Handle("POST /n/{slug}/folder", nbMutating(s.idem(s.createFolder)))
	mux.Handle("PATCH /n/{slug}/folder", nbMutating(s.idem(s.moveFolder)))
	mux.Handle("DELETE /n/{slug}/folder", nbMutating(s.idem(s.deleteFolder)))
	mux.Handle("GET /n/{slug}/folder-prefs", nbAuth(s.listFolderPrefs))
	mux.Handle("PUT /n/{slug}/folder-prefs", nbMutating(s.setFolderPref))
	mux.Handle("POST /n/{slug}/trash/restore", nbMutating(s.restoreTrash))
	mux.Handle("POST /n/{slug}/trash/restore-folder", nbMutating(s.restoreTrashFolder))
	mux.Handle("DELETE /n/{slug}/trash", nbMutating(s.deleteTrashEntry))
	mux.Handle("DELETE /n/{slug}/trash/folder", nbMutating(s.deleteTrashFolder))
	mux.Handle("PUT /n/{slug}/trash/settings", nbMutating(s.putTrashSettings))
	mux.Handle("POST /n/{slug}/trash/purge", nbMutating(s.purgeTrashNow))
	mux.Handle("PUT /n/{slug}/lock", nbMutating(s.putLock))
	mux.Handle("DELETE /n/{slug}/lock", nbMutating(s.deleteLock))

	// Content locks (advisory UI password gate; distinct from the edit
	// locks above). Status and unlock are reads/mutations on state only.
	// Encryption at rest (#93). Plain auth, not nbAuth: like notebook
	// management, these must stay reachable when the breaker has tripped.
	mux.Handle("GET /n/{slug}/encryption", auth(s.encryptionStatus))
	mux.Handle("GET /n/{slug}/encryption/estimate", auth(s.encryptionEstimate))
	mux.Handle("POST /n/{slug}/encryption/enable", mutating(s.enableEncryption))
	mux.Handle("POST /n/{slug}/encryption/unlock", mutating(s.unlockEncryption))
	mux.Handle("POST /n/{slug}/encryption/lock", mutating(s.lockEncryption))
	mux.Handle("POST /n/{slug}/encryption/disable", mutating(s.disableEncryption))
	mux.Handle("POST /n/{slug}/encryption/hide-names", mutating(s.hideNames))
	mux.Handle("POST /n/{slug}/encryption/resume", mutating(s.resumeEncryption))
	mux.Handle("POST /n/{slug}/encryption/cancel", mutating(s.cancelEncryption))
	mux.Handle("GET /n/{slug}/contentlock", nbAuth(s.contentLockStatus))
	mux.Handle("PUT /n/{slug}/contentlock", nbMutating(s.setContentLock))
	mux.Handle("DELETE /n/{slug}/contentlock", nbMutating(s.deleteContentLock))
	mux.Handle("POST /n/{slug}/contentlock/unlock", nbMutating(s.unlockContentLock))
	mux.Handle("POST /n/{slug}/contentlock/lock", nbMutating(s.relockContentLock))

	// Resources (stage 5) — uploads allow multipart via CSRFAllowMultipart.
	mux.Handle("POST /n/{slug}/resources", Chain(http.HandlerFunc(s.uploadResource), authMW, CSRFAllowMultipart(cfg.PublicOrigin), NotebookBreaker(s.breakers)))
	mux.Handle("POST /n/{slug}/resources/presign", nbMutating(s.presignUpload))
	mux.Handle("POST /n/{slug}/resources/confirm", nbMutating(s.confirmUpload))
	mux.Handle("POST /n/{slug}/resources/gc", nbMutating(s.gcResources))
	mux.Handle("POST /n/{slug}/resources/fetch", nbMutating(s.fetchResource))

	// Diagnostics bundle (#49): version info, DB stats, vault row
	// count, circuit breaker state, global quota snapshot, recent
	// error logs and a goroutine dump, zipped.
	mux.Handle("POST /n/{slug}/diagnostics", nbMutating(s.diagnostics))

	// Stage 8: backup, import/export.
	mux.Handle("POST /n/{slug}/backup", nbMutating(s.createBackup))
	mux.Handle("POST /n/{slug}/storage/reconcile", nbMutating(s.reconcile))
	mux.Handle("GET /n/{slug}/backup/drill", nbAuth(s.drillStatus))
	mux.Handle("POST /n/{slug}/backup/drill", nbMutating(s.runDrillNow))
	mux.Handle("GET /n/{slug}/backup/offsite", nbAuth(s.offsiteStatus))
	mux.Handle("GET /n/{slug}/export", nbAuth(s.exportNotebook))
	mux.Handle("GET /n/{slug}/note/export", nbAuth(s.exportNoteHTML))
	mux.Handle("GET /n/{slug}/note/export/archive", nbAuth(s.exportNoteArchive))
	mux.Handle("GET /n/{slug}/export/html", nbAuth(s.exportNotebookHTML))
	mux.Handle("GET /n/{slug}/export/selection", nbAuth(s.exportSelection))
	mux.Handle("POST /n/{slug}/import", Chain(http.HandlerFunc(s.importNotebook), authMW, CSRFAllowMultipart(cfg.PublicOrigin), NotebookBreaker(s.breakers)))
	mux.Handle("POST /n/{slug}/import/archive", Chain(http.HandlerFunc(s.importForeignArchive), authMW, CSRFAllowMultipart(cfg.PublicOrigin), NotebookBreaker(s.breakers)))
	mux.Handle("POST /n/{slug}/note/import", Chain(http.HandlerFunc(s.importNoteArchive), authMW, CSRFAllowMultipart(cfg.PublicOrigin), NotebookBreaker(s.breakers)))

	// Resumable import/export jobs: large notebooks (many GB of
	// resources) transfer without holding one HTTP connection open for
	// the whole duration — export builds to a file and downloads with
	// Range support, import accepts the archive in offset-fenced chunks.
	mux.Handle("POST /n/{slug}/export/jobs", nbMutating(s.createExportJob))
	mux.Handle("GET /n/{slug}/export/jobs/{id}", nbAuth(s.exportJobStatus))
	mux.Handle("GET /n/{slug}/export/jobs/{id}/download", nbAuth(s.downloadExportJob))
	mux.Handle("DELETE /n/{slug}/export/jobs/{id}", nbMutating(s.deleteExportJob))
	mux.Handle("POST /n/{slug}/import/jobs", nbMutating(s.createImportJob))
	mux.Handle("PATCH /n/{slug}/import/jobs/{id}", nbMutating(s.appendImportJob))
	mux.Handle("GET /n/{slug}/import/jobs/{id}", nbAuth(s.importJobStatus))
	mux.Handle("POST /n/{slug}/import/jobs/{id}/complete", nbMutating(s.completeImportJob))
	mux.Handle("DELETE /n/{slug}/import/jobs/{id}", nbMutating(s.deleteImportJob))
	// Resumable attachment uploads (#117): the same offset-fenced chunk
	// protocol as the import jobs above, ending in an ordinary resource.
	mux.Handle("POST /n/{slug}/uploads", nbMutating(s.beginUpload))
	mux.Handle("PATCH /n/{slug}/uploads/{id}", nbMutating(s.appendUpload))
	mux.Handle("GET /n/{slug}/uploads/{id}", nbAuth(s.uploadStatus))
	mux.Handle("POST /n/{slug}/uploads/{id}/complete", nbMutating(s.completeUpload))
	mux.Handle("DELETE /n/{slug}/uploads/{id}", nbMutating(s.deleteUpload))
	mux.Handle("GET /n/{slug}/resources", nbAuth(s.listResources))
	mux.Handle("GET /n/{slug}/resources/stats", nbAuth(s.resourceStats))
	mux.Handle("GET /n/{slug}/resources/{sha}", nbAuth(s.getResource))
	mux.Handle("GET /n/{slug}/resources/{sha}/thumb", nbAuth(s.thumbResource))
	mux.Handle("GET /n/{slug}/resources/{sha}/poster", nbAuth(s.posterResource))
	mux.Handle("GET /n/{slug}/resources/{sha}/presign-read", nbAuth(s.presignRead))
	mux.Handle("GET /n/{slug}/resources/{sha}/refs", nbAuth(s.listResourceRefs))
	mux.Handle("GET /n/{slug}/resources/{sha}/verify", nbAuth(s.verifyResource))
	mux.Handle("DELETE /n/{slug}/resources/{sha}", nbMutating(s.deleteResource))
	mux.Handle("GET /n/{slug}/integrations/karakeep/bookmarks", nbAuth(s.listKarakeepBookmarks))

	// Stage 9 phase 2: scoped API tokens (human-managed under the
	// forward-auth surface) and the token-authenticated machine API.
	mux.Handle("GET /n/{slug}/tokens", nbAuth(s.listTokens))
	mux.Handle("POST /n/{slug}/tokens", nbMutating(s.createToken))
	mux.Handle("DELETE /n/{slug}/tokens", nbMutating(s.revokeToken))

	// Stage 9 phase 3: plugin management and command dispatch.
	mux.Handle("GET /n/{slug}/plugins", nbAuth(s.listPlugins))
	mux.Handle("GET /n/{slug}/plugins/panels", nbAuth(s.pluginPanels))
	mux.Handle("POST /n/{slug}/plugins/reload", nbMutating(s.reloadPlugins))
	mux.Handle("POST /n/{slug}/plugins/{name}/commands/{command}", nbMutating(s.runPluginCommand))

	// Stage 9 phase 4: integration and hook management (human) plus
	// the inbound webhook endpoint (HMAC-authenticated machine).
	mux.Handle("GET /n/{slug}/integrations", nbAuth(s.listIntegrations))
	mux.Handle("GET /n/{slug}/hooks", nbAuth(s.listHooks))
	mux.Handle("POST /n/{slug}/integrations/reload", nbMutating(s.reloadIntegrations))
	mux.Handle("POST /n/{slug}/integrations/{name}/secret", nbMutating(s.setIntegrationSecret))
	mux.Handle("POST /n/{slug}/hooks/{name}/secret", nbMutating(s.setHookSecret))
	mux.Handle("POST /hooks/{slug}/{name}", NotebookBreaker(s.breakers)(http.HandlerFunc(s.handleWebhook)))

	// /api/v1: bearer tokens with resource:action[:qualifier] scopes.
	// No forward-auth and no CSRF here — the Authorization header
	// cannot be attached cross-site without a CORS grant the server
	// never issues. Handlers are reused verbatim; the middleware
	// decides who the actor is and whether the scope allows.
	qpath := func(r *http.Request) string { return r.URL.Query().Get("path") }
	qnone := func(*http.Request) string { return "" }
	qname := func(r *http.Request) string { return r.URL.Query().Get("name") }
	qsha := func(r *http.Request) string { return r.PathValue("sha") }
	mux.Handle("GET /api/v1/n/{slug}/note", s.bearer("note", "read", qpath, s.note))
	mux.Handle("PUT /api/v1/n/{slug}/note", s.bearer("note", "write", qpath, s.idem(s.putNote)))
	mux.Handle("PATCH /api/v1/n/{slug}/note", s.bearer("note", "write", qpath, s.idem(s.moveNote)))
	mux.Handle("DELETE /api/v1/n/{slug}/note", s.bearer("note", "write", qpath, s.idem(s.deleteNote)))
	mux.Handle("GET /api/v1/n/{slug}/raw", s.bearer("note", "read", qpath, s.raw))
	mux.Handle("GET /api/v1/n/{slug}/search", s.bearer("search", "read", qnone, s.search))
	mux.Handle("GET /api/v1/n/{slug}/collections", s.bearer("collections", "read", qnone, s.listCollections))
	mux.Handle("GET /api/v1/n/{slug}/collections/{id}/notes", s.bearer("search", "read", qnone, s.collectionNotes))
	mux.Handle("POST /api/v1/n/{slug}/collections", s.bearer("collections", "write", qnone, s.createCollection))
	mux.Handle("PATCH /api/v1/n/{slug}/collections/{id}", s.bearer("collections", "write", qnone, s.updateCollection))
	mux.Handle("DELETE /api/v1/n/{slug}/collections/{id}", s.bearer("collections", "write", qnone, s.deleteCollection))
	mux.Handle("GET /api/v1/n/{slug}/tree", s.bearer("tree", "read", qnone, s.tree))
	mux.Handle("GET /api/v1/n/{slug}/trash", s.bearer("trash", "read", qnone, s.listTrash))
	mux.Handle("GET /api/v1/n/{slug}/trash/note", s.bearer("trash", "read", qname, s.trashedNote))
	mux.Handle("POST /api/v1/n/{slug}/trash/restore", s.bearer("trash", "write", qname, s.restoreTrash))
	mux.Handle("GET /api/v1/n/{slug}/resources", s.bearer("resources", "read", qnone, s.listResources))
	mux.Handle("GET /api/v1/n/{slug}/resources/stats", s.bearer("resources", "read", qnone, s.resourceStats))
	mux.Handle("GET /api/v1/n/{slug}/resources/{sha}", s.bearer("resources", "read", qsha, s.getResource))
	mux.Handle("GET /api/v1/n/{slug}/resources/{sha}/thumb", s.bearer("resources", "read", qsha, s.thumbResource))
	mux.Handle("GET /api/v1/n/{slug}/resources/{sha}/poster", s.bearer("resources", "read", qsha, s.posterResource))
	mux.Handle("GET /api/v1/n/{slug}/resources/{sha}/refs", s.bearer("resources", "read", qsha, s.listResourceRefs))
	mux.Handle("GET /api/v1/n/{slug}/resources/{sha}/verify", s.bearer("resources", "read", qsha, s.verifyResource))
	mux.Handle("DELETE /api/v1/n/{slug}/resources/{sha}", s.bearer("resources", "write", qsha, s.deleteResource))
	mux.Handle("GET /api/v1/n/{slug}/export", s.bearer("export", "read", qnone, s.exportNotebook))
	mux.Handle("GET /api/v1/n/{slug}/note/export/archive", s.bearer("export", "read", qpath, s.exportNoteArchive))
	mux.Handle("POST /api/v1/n/{slug}/export/jobs", s.bearer("export", "read", qnone, s.createExportJob))
	mux.Handle("GET /api/v1/n/{slug}/export/jobs/{id}", s.bearer("export", "read", qnone, s.exportJobStatus))
	mux.Handle("GET /api/v1/n/{slug}/export/jobs/{id}/download", s.bearer("export", "read", qnone, s.downloadExportJob))
	mux.Handle("DELETE /api/v1/n/{slug}/export/jobs/{id}", s.bearer("export", "read", qnone, s.deleteExportJob))
	mux.Handle("POST /api/v1/n/{slug}/backup", s.bearer("backup", "write", qnone, s.createBackup))
	mux.Handle("POST /api/v1/n/{slug}/storage/reconcile", s.bearer("backup", "write", qnone, s.reconcile))
	mux.Handle("GET /api/v1/n/{slug}/backup/drill", s.bearer("backup", "read", qnone, s.drillStatus))
	mux.Handle("POST /api/v1/n/{slug}/encryption/cancel", s.bearer("encryption", "write", qnone, s.cancelEncryption))
	mux.Handle("POST /api/v1/n/{slug}/backup/drill", s.bearer("backup", "write", qnone, s.runDrillNow))
	mux.Handle("GET /api/v1/n/{slug}/backup/offsite", s.bearer("backup", "read", qnone, s.offsiteStatus))

	// External integration proxies — no per-notebook scope, auth only.
	mux.Handle("GET /api/v1/integrations/status", auth(s.integrationStatus))
	mux.Handle("GET /api/v1/integrations/s3/test", auth(s.testS3))
	mux.Handle("POST /api/v1/integrations/s3/probe", mutating(s.reprobeS3))
	mux.Handle("GET /api/v1/integrations/slink/test", auth(s.testSlink))
	mux.Handle("GET /api/v1/integrations/karakeep/test", auth(s.testKarakeep))
	mux.Handle("POST /api/v1/integrations/karakeep/archive", mutating(s.archiveWithKarakeep))
	mux.Handle("POST /api/v1/integrations/slink/upload",
		Chain(http.HandlerFunc(s.uploadToSlink), authMW, CSRFAllowMultipart(cfg.PublicOrigin)))

	// Admin health page (#49): a per-notebook summary across every
	// notebook at once — breaker state, resource usage, global quota.
	// Not notebook-scoped, so it sits outside the per-notebook breaker.
	mux.Handle("GET /admin/health", auth(s.adminHealth))

	parseDuration := func(s, name string, fallback time.Duration) time.Duration {
		if s == "" {
			return fallback
		}
		d, err := time.ParseDuration(s)
		if err != nil {
			log.Warn("invalid timeout config, using default", "name", name, "value", s, "default", fallback)
			return fallback
		}
		return d
	}
	readTimeout := parseDuration(cfg.ReadTimeout, "ReadTimeout", 10*time.Second)
	writeTimeout := parseDuration(cfg.WriteTimeout, "WriteTimeout", 10*time.Second)
	idleTimeout := parseDuration(cfg.IdleTimeout, "IdleTimeout", 60*time.Second)
	s.uploadTimeout = parseDuration(cfg.UploadTimeout, "UploadTimeout", 5*time.Minute)

	// Build dynamic connect-src: add S3 and Slink endpoints so the browser
	// can send presigned PUTs to S3 and file uploads to Slink without the
	// static 'self' CSP blocking those cross-origin fetches.
	var extraConnect []string
	if o := connectOriginFor(cfg.S3Endpoint); o != "" {
		extraConnect = append(extraConnect, o)
	}
	if o := connectOriginFor(cfg.SlinkURL); o != "" {
		extraConnect = append(extraConnect, o)
	}
	secHdrs := SecurityHeadersFor(strings.Join(extraConnect, " "))
	h := Chain(mux, RequestID, TrustProxies(cfg.TrustedProxies), Recover(log), Log(log), s.conversionGuard, s.migrationGuard, SharedArrayBuffer, secHdrs, Gzip)
	s.http = &http.Server{
		Addr:           cfg.ListenAddr,
		Handler:        h,
		ReadTimeout:    readTimeout,
		WriteTimeout:   writeTimeout,
		IdleTimeout:    idleTimeout,
		MaxHeaderBytes: cfg.MaxHeaderBytes,
	}
	s.git = map[string]*git.Flusher{}
	s.purgeTrash()
	s.warnVisibleKeys()
	s.initMigration()
	s.startStorageProbe() // first: the store marker waits for its result
	if s.noteRemoteEnabled() {
		// A fresh disk with an intact store comes back in the background; the
		// server answers meanwhile (a cold read fetches what it needs).
		s.encWG.Add(1)
		go func() {
			defer s.encWG.Done()
			_ = s.runStoreCleanup(s.encCtx) // logged; kept for the next try
			s.hydrateCold(s.encCtx)
			s.restoreGitHistories(s.encCtx)
			s.reconcileStore(s.encCtx)
		}()
	}
	if s.noteRemoteEnabled() {
		s.encWG.Add(1)
		go func() {
			defer s.encWG.Done()
			s.storageProbeLoop(s.encCtx)
		}()
	}
	s.stopGC = s.startGC()
	s.stopBackup = s.startBackupScheduler()
	s.stopDrill = s.startDrillScheduler()
	// A notebook without platform.db (a fresh disk) gets its last snapshot
	// back before anything opens the file.
	s.warnPlatSnapNoKey()
	if s.platSnapUsable() {
		rctx, rcancel := context.WithTimeout(context.Background(), platRestoreBudget)
		s.restorePlatformDBs(rctx)
		rcancel()
	}
	// After the restore, whose sweep of leftover temporary copies must not
	// meet a snapshot in progress.
	s.stopPlatSnap = s.startPlatformSnapshotScheduler()
	// Load every notebook's extensions at boot so hooks and
	// integrations are live before the first mutation reaches them.
	// Failures log and continue: extensions degrade, notebooks do not.
	for _, nb := range s.reg.List() {
		slug := nb.Manifest.Slug
		if err := s.plug.Ensure(slug, nb.Layout, s.plat.Bus(slug)); err != nil {
			s.log.Error("plugin load failed", "notebook", slug, "err", err)
		}
		if err := s.integ.Ensure(slug, nb.Layout, s.plat.Bus(slug)); err != nil {
			s.log.Error("integration load failed", "notebook", slug, "err", err)
		}
	}
	return s
}

// purgeTrash removes trash entries past retention in every notebook.
// Failures are logged; a stuck purge must never block boot or a sweep.
func (s *Server) purgeTrash() {
	for _, nb := range s.reg.List() {
		s.purgeNotebookTrash(context.Background(), nb)
	}
}

// purgeNotebookTrash applies one notebook's retention and reports how
// many entries went. A notebook set to "never" is left alone, and a
// failure is logged rather than surfaced: losing a purge only costs
// disk, while failing the caller would cost the user their action.
func (s *Server) purgeNotebookTrash(ctx context.Context, nb *notebooks.Notebook) int {
	cutoff, ok := nb.Manifest.TrashCutoff(time.Now())
	if !ok {
		return 0
	}
	// With the object store the purge also removes the entries there. Look
	// at the local entries first: a sweep with nothing due must not wait on
	// (or even touch) the store.
	if !s.anyTrashDue(nb, cutoff) {
		return 0
	}
	v, err := s.vaultForWrite(ctx, nb)
	if err != nil {
		s.log.Warn("trash purge skipped: storage not available", "notebook", nb.Manifest.Slug,
			"reason", offsiteReason(err))
		return 0
	}
	tr := vault.OpenTrash(v, nb.Layout.Trash())
	n, err := tr.Purge(cutoff)
	if err != nil {
		s.log.Warn("trash purge failed", "notebook", nb.Manifest.Slug, "err", err)
	} else if n > 0 {
		s.log.Info("trash purged", "notebook", nb.Manifest.Slug, "entries", n)
	}
	return n
}

// anyTrashDue reports whether a local trash entry is older than cutoff.
func (s *Server) anyTrashDue(nb *notebooks.Notebook, cutoff time.Time) bool {
	entries, err := vault.OpenTrash(vault.Open(nb.Layout.Vault()), nb.Layout.Trash()).List()
	if err != nil {
		return true // let the purge itself report it
	}
	for _, e := range entries {
		if e.DeletedAt.Before(cutoff) {
			return true
		}
	}
	return false
}

func (s *Server) ListenAndServe() error { return s.http.ListenAndServe() }
func (s *Server) Shutdown(ctx context.Context) error {
	err := s.http.Shutdown(ctx)
	// Stop conversions between files; the manifest's pending marker lets
	// the next start resume them.
	s.encCancel()
	s.encWG.Wait()
	s.flushGit()
	// The last commits are in: ship them within the shutdown context.
	s.stopGitShip(ctx)
	s.idxc.closeAll()
	if s.stopGC != nil {
		s.stopGC()
	}
	if s.stopBackup != nil {
		s.stopBackup()
	}
	if s.stopDrill != nil {
		s.stopDrill()
	}
	// Extensions first: their hooks and deliveries may still be
	// draining into the bus.
	if s.integ != nil {
		s.integ.Close()
	}
	if s.plug != nil {
		s.plug.Close()
	}
	if s.plat != nil {
		s.plat.Close()
	}
	// Last: nothing writes platform.db any more.
	if s.stopPlatSnap != nil {
		s.stopPlatSnap(ctx)
	}
	return err
}

// redactedPath stands in for a note path in log lines about an encrypted
// notebook: the log may outlive the key and is not under its protection.
const redactedPath = "<redacted>"

// logPath returns p, or redactedPath when nb is encrypted.
func (s *Server) logPath(nb *notebooks.Notebook, p string) string {
	if nb != nil && nb.Manifest.Encrypted() {
		return redactedPath
	}
	return p
}

// logPathSlug is logPath for call sites that only have the slug. A slug
// that names no notebook has nothing encrypted to protect.
func (s *Server) logPathSlug(slug, p string) string {
	nb, ok := s.reg.Get(slug)
	if !ok {
		return p
	}
	return s.logPath(nb, p)
}

// markGitDirty records a mutation for coalesced autocommit. It never fails:
// the write already succeeded, git is recovery.
//
// An encrypted notebook's commit messages carry the action and actor only:
// `git log` is readable on disk, so a path there would leak the very names
// the encryption is meant to hide (#206).
func (s *Server) markGitDirty(nb *notebooks.Notebook, op git.Op) {
	if nb.Manifest.Encrypted() {
		op.Path = ""
	}
	s.gitMu.Lock()
	defer s.gitMu.Unlock()
	f, ok := s.git[nb.Manifest.Slug]
	if !ok {
		f = git.New(nb.Layout.Vault(), s.log)
		if s.gitShipEnabled() {
			slug := nb.Manifest.Slug
			f.SetGate(func() bool { return s.gitCommitAllowed(nb) })
			f.SetOnCommit(func() { s.kickGitShip(slug) })
			// An empty repository's first commit waits for the check against
			// the store, which this starts.
			s.kickGitShip(slug)
		}
		s.git[nb.Manifest.Slug] = f
	}
	f.MarkDirty(op)
}

func (s *Server) flushGit() {
	s.gitMu.Lock()
	defer s.gitMu.Unlock()
	for slug, f := range s.git {
		// Close, not Flush: it sets closed so a failing commit cannot
		// re-arm the window timer and leak a goroutine (or write) past
		// shutdown. Shutdown is the only caller.
		if err := f.Close(); err != nil {
			s.log.Warn("git flush failed", "notebook", slug, "err", err)
		}
	}
}

// resolveWikilink finds the vault-relative path for a wikilink target.
// Returns (path, true) if found, ("", false) otherwise.
func (s *Server) resolveWikilink(nb *notebooks.Notebook, target string) (string, bool) {
	ctx := context.Background()
	h, err := s.idxc.open(ctx, nb)
	if err != nil {
		return "", false
	}
	defer func() { _ = h.Close() }() // read-only handle: nothing to lose on close
	// Search the identity map for the target
	links, err := h.Index().Outgoing(ctx, "")
	if err != nil {
		return "", false
	}
	for _, link := range links {
		if strings.EqualFold(link.Target, target) && link.Path != "" {
			return link.Path, true
		}
	}
	return "", false
}

func (s *Server) health(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok", "version": version.String(), "timezone": serverTimezone()})
}

// serverTimezone reports the IANA zone name the server itself runs in, so
// the client's timezone preference can offer "server default" as a real,
// named option rather than a silent guess. TZ, when set, is already that
// name; otherwise time.Local resolves it from the container's zoneinfo
// (the image ships tzdata for exactly this). "Local" is what Go reports
// when it cannot name the zone at all (no TZ, no zoneinfo) — fall back to
// UTC rather than surface that internal placeholder to users.
func serverTimezone() string {
	if tz := os.Getenv("TZ"); tz != "" {
		return tz
	}
	if name := time.Local.String(); name != "" && name != "Local" {
		return name
	}
	return "UTC"
}

func (s *Server) ready(w http.ResponseWriter, _ *http.Request) {
	out := map[string]any{
		"status":    "ready",
		"version":   version.String(),
		"notebooks": len(s.reg.List()),
	}
	if d := s.cfg.DrillSchedule; d != "" && d != "0" {
		// The worst last result across notebooks, without naming any: this
		// endpoint is unauthenticated.
		out["restore_drill"] = s.drills.worst()
	}
	writeJSON(w, http.StatusOK, out)
}

func (s *Server) listNotebooks(w http.ResponseWriter, r *http.Request) {
	type item struct {
		Slug    string `json:"slug"`
		Name    string `json:"name"`
		Profile string `json:"profile"`
		Locked  bool   `json:"locked"`
	}
	out := make([]item, 0)
	for _, nb := range s.reg.List() {
		out = append(out, item{nb.Manifest.Slug, nb.Manifest.Name, nb.Manifest.Profile, s.notebookLocked(r, nb.Manifest.Slug)})
	}
	writeJSON(w, http.StatusOK, map[string]any{"notebooks": out})
}

func (s *Server) notebookRoot(w http.ResponseWriter, r *http.Request) {
	nb, ok := s.reg.Get(r.PathValue("slug"))
	if !ok {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "no such notebook"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{
		"slug": nb.Manifest.Slug,
		"name": nb.Manifest.Name,
	})
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", mutableCacheControl)
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}
