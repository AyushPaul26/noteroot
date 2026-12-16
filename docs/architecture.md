# Architecture

Reference document. Decisions live in `docs/adr/`; this describes the system.

## 0. Principles

See README. The load-bearing ones: files are truth, no partial-valid writes,
classify failures first, extensions over core, isolation by boundary, no
database holds primary data.

## 1. Topology

Single Go binary in Docker behind Traefik (TLS, forward-auth). Vault on a bind
mount. Optional S3-compatible object storage with presigned URLs (stage 7).
In-process backups (git bundle + state snapshot; scheduled backups ship offsite to S3 when it is configured, §11).
Everything below HTTP is instantiated per notebook.

**Container** — `Dockerfile` (two-stage: `golang:1.27-alpine` build, runtime
`alpine:3.22` + `git`, non-root uid 1000) and `deploy/compose.yaml` (single
service, `127.0.0.1:8080`, `data/` → `/data`). `git` ships in the image
because vault autocommit and backup bundles shell out to it — that is why
the image is Alpine rather than distroless. The compose file publishes
localhost only and bundles no reverse proxy; a proxy terminates TLS and
sets `X-Auth-User` outside it (or attach to the compose network);
`NOTEROOT_TRUSTED_PROXIES` should name it (see §2).

## 2. Auth

Three modes (`NOTEROOT_AUTH_MODE`): `forward` (default), `none` and `login`.

**Login mode** (#88, [ADR 0005](adr/0005-login-auth-mode.md)) is a single
user with a built-in sign-in. Code: `internal/login` (argon2id hash
parse/verify, `noteroot hash-password` format, in-memory session store, failure
throttle), `internal/config/login.go` (env validation: `NOTEROOT_LOGIN_USER`,
exactly one of `NOTEROOT_LOGIN_PASSWORD_HASH` / `_HASH_FILE`,
`NOTEROOT_SESSION_IDLE` default 8h sliding, `NOTEROOT_SESSION_MAX` default 7d,
idle not above max; errors name the variable, never the hash),
`internal/httpapi/login.go` (the `sessionAuth` middleware replacing `Auth`,
and the three endpoints), `cmd/noteroot/hashpassword.go` (stdin-only, 12
character minimum, prints `argon2id$<salt>$<hash>`) and `web/lib/auth.js`
(client). `X-Auth-User` is never consulted in this mode. A session is a
256-bit random token in the `nr_session` cookie (`HttpOnly`, `SameSite=Strict`,
`Secure` when TLS, an `https://` public origin, or `X-Forwarded-Proto` from a
trusted proxy); the server keeps only its SHA-256 in a map, so sessions live
in memory and a restart signs everyone out. `sessionAuth` also refuses a
cookie-authenticated write with neither `Origin` nor `Referer` (403). Login
checks the throttle first (5 failures/min per client IP, 30/min overall, `429`
+ `Retry-After`), then verifies the password, burning a dummy hash for an
unknown user so timing does not reveal it. Unauthenticated routes in this
mode: `/healthz`, `/readyz`, the static shell, `GET /api/v1/auth/session` and
`POST /api/v1/auth/login`. Bearer API tokens keep working on their own
`/api/v1/n/{slug}/...` routes and are not a UI session. On the client,
`createAuthFetch` wraps `fetch`: a `401 unauthenticated` opens the sign-in
form over the page and, after a successful sign-in, resends the failed
request once, so an edit in progress is saved instead of lost. Sign out
(Settings → About) clears this browser's offline cache.

**Forward mode.** Forward-auth sets `X-Auth-User`; Traefik strips client-supplied values.
`NOTEROOT_TRUSTED_PROXIES` (`config.ProxyTrust`, `internal/config/proxytrust.go`;
comma list of IPs/CIDRs or `none`; unset trusts every peer, the legacy
behaviour) makes the `TrustProxies` middleware (`internal/httpapi/middleware.go`)
honour `X-Forwarded-For`/`X-Real-IP`/`X-Auth-User` only from a listed peer; an
unlisted peer's `X-Auth-User` is not accepted (401). Only `/healthz`,
`/readyz`, the static shell and (login mode) `auth/session` and `auth/login` are unauthenticated; `POST /hooks/{slug}/{name}`
is open but HMAC-signed; `/api/v1/n/{slug}/...` is bearer-only; everything
else, `GET /api/v1/notebooks` included (#134), is forward-auth (or a login session). The split is
enforced by `route_audit_test.go`, which parses `server.go`. CSRF is enforced on mutating
routes: form content types rejected, Origin/Referer allowlist checked, no
CORS granted, no application session cookie outside login mode. Scoped API tokens on
`/api/v1`: SHA-256-hashed at rest, plaintext shown once, `resource:action
[:qualifier]` grants, revocable; bearer middleware is the only auth there
(no forward-auth, no CSRF — Authorization cannot ride a cross-site
request), and `X-Auth-User` is not a credential on those routes.

## 3. Data model

**Hierarchy** — user → notebook → folders → notes. Notebook is the isolation
unit. Folders are path segments. Depth cap 3–5. Collections are virtual, via
frontmatter, notebook-scoped.

**Identity** — ULID+checksum in frontmatter `id`, reserved. Assigned at
creation, and on first scan for externally-created files. Durable map in
`state.db`. Repair order: map → git → re-mint.

**Frontmatter** — see `docs/schema/frontmatter.json`. Parse defensively; a
malformed note must never fail to open.

**Resources** — content-addressed. `blob_sha` is the hash of stored bytes.
Immutable after promotion. Filename is the checksum.

**Databases** — `index.db` disposable; `state.db` rebuildable (ADR 0002);
`platform.db` rebuildable except secrets.

## 4. Write path

All writes through `vault.Write(path, content, opts{BaseSha, Actor})`.
Serialized per path. `BaseSha` mismatch → 412. Forced writes emit
`note.external_change`; the editor reloads if clean, banners if dirty.

**Git autocommit** — per-notebook flusher coalesces
write/delete/restore/rename/import marks into at most one commit per 60 s
window. Commit failures restore the pending ops and retry on the next
window; they never fail the HTTP write.

**Buffer/lock** — desktop buffer with draft autosave and swap file ships
with vim mode (stage 4). Phone autosaves directly (`If-Match` on every
save) plus the crash pad. Locks are advisory and TTL'd; `If-Match` is the
correctness backstop.

**Crash pad** — `localStorage` (quota-guarded), keyed per notebook+path,
stores base sha; cleared only on HTTP 200/201. Restorable from any tab.

**Bulk ops** — rename/move (`PATCH /n/{slug}/note`) is an atomic per-path
`vault.Rename` with a matching identity-map update; with ULIDs no link
rewriting is needed. A failed `Rename` or `RenameDir` removes the empty
destination folders it had just created (deepest first, non-recursive, so a
pre-existing or non-empty folder is never removed). With an object store the
order is: new object put, local rename, old object retired last (ADR 0007,
failure-injection tests). Imports use staged validation with per-item isolation
and batched writes.

**Folders** — folders are real directories, so `Tree()` lists empty ones
too. `POST /n/{slug}/folder` is `vault.Mkdir` (parents created, hidden or
`*.md` names refused); `PATCH` is `vault.RenameDir`, one atomic directory
rename that refuses to move a folder into itself or onto an existing path,
followed by `RenameIdentityPrefix` so every note's uid row follows; `DELETE`
sends each note to the trash through the existing `Trash.Put` directory path
(restorable one by one), then `vault.RemoveDir` prunes the now-empty
skeleton. A folder that still holds a file (even an ignored one) is left in
place — nothing is deleted silently. Folder routes are on the session
(forward-auth) surface only: bulk moves/deletes are not offered to path-scoped
tokens, whose qualifier is a single path. Each notebook has a trash‑retention
setting (default 30 days, never = 0) stored in `notebook.toml`; the GC sweep
removes entries past their expiry.

## 5. Read path

Scanner with mtime as truth, walking `vault/` only (fsnotify as a change
hint is planned). One scanner feeds FTS, refs, and identity. Caches:
per-notebook disk with content-hash keys (transform outputs), ETags on note
reads; a general in-process LRU and singleflight are still planned, but one
in-process cache exists today: the open-index cache below.

**Identity backfill** (#255, `Index.syncIdentity`) — `Index.Update` runs the
full identity pass (`SyncIdentityFromVault`, which reads every note) only
when a marker is missing: `identity_synced` in `index.db` (first Update after
an upgrade or an index rebuild) or the one row of the `identity_pass` table in
`state.db` (migration 8; `IdentityPassDone` / `MarkIdentityPass`). Both are
set after the pass, and by `Build`. A recreated `state.db` loses its marker
together with the map, so recovery still backfills. An empty map alone is not
a trigger: a vault where no note carries an id legitimately has an empty map,
and the old rule re-read every note on every Update there (benchmark
`BenchmarkUpdate_oneNoteEditNoIDs_3000`, one edit, 20 iterations: 328 ms
before, 34 ms after). Ids gained later go through the incremental
`SyncIdentityPaths` for changed and gone paths. After upgrading, each existing
`state.db` has no marker row yet and runs the full pass once.
`state.NeedsRebuild` flags an empty identity map while notes exist only
when the identity-pass marker is also missing (#256), so a vault without ids
is not reported as lost rows.

**Open-index cache and throttled refresh** (#137, refs #26; freshness check
#221) — `internal/httpapi/indexcache.go` keeps one open `index.Index`
(`index.db` + `state.db`) per *plain* notebook for the life of the process,
keyed by the notebook slug, so a request no longer re-opens both databases.
Note `GET`, `GET /n/{slug}/tags` and the duplicates report use a *throttled*
refresh. Search and every mutation (`Server.reindex`) force a full `Update`,
unchanged. API mutations are never stale. Encrypted notebooks bypass the
cache — their index is a volatile in-memory database freed on lock, which a
cached handle would outlive. The cached handle is dropped on notebook
rename/delete (`dropNotebookRuntime`) and on every `SetEncryption` call, and
everything is closed in `Server.Shutdown`.

Since #137 a throttled refresh skipped the vault walk whenever the last
successful refresh was younger than `indexRefreshTTL` (2 s), so edits made
outside the server (files changed on disk directly) could stay invisible for
up to 2 s. That window applied to note open and to the tags endpoint (and the
duplicates report), not to note open only as an earlier version of this
section said. #221 narrows it without a file watcher:

- *Directory mtimes.* Inside the TTL a throttled refresh compares the
  directory mtimes of the notebook with a snapshot taken just before the last
  scan (one `lstat` per directory; folders named with a leading dot and
  ignored folders are excluded) and scans only when one differs. This catches
  notes added, removed, renamed, moved or replaced by an atomic rename
  outside the server, within the same request. The code is in
  `internal/httpapi/indexprobe.go`.
- *Opened note.* A note open also compares the opened note's size and mtime
  with its `docs` row (`index.NoteChanged`, `internal/index/notechanged.go`:
  one `stat`, one row read) and forces a refresh when they differ, so an
  in-place edit of the note being opened is served fresh.
- *Failure handling.* If there is no snapshot (unreadable root) the refresh
  scans. A failed scan keeps the old snapshot, so the change is retried on the
  next request.

Limits that remain:

- An in-place content edit of a note that is not the one being opened, and
  any tag change it causes, is still picked up only at the TTL, on search or
  on any mutation, because directory mtimes do not move for in-place edits.
- On filesystems with coarse mtime granularity, a change made within the same
  tick as the snapshot can stay hidden until the TTL.
- Encrypted notebooks (volatile in-memory index, no cache) and locked
  notebooks are unchanged. S3 primary notebooks are out of scope and
  unchanged: the local file is a cache there, so "outside the server" does
  not apply.

Decision (#221, owner): check file mtimes on open; no file watcher.

| Option | Cost | Freshness | Why |
| --- | --- | --- | --- |
| Accept the 2 s window | zero | stale up to 2 s | Rejected: out-of-server edits were visibly missing on open. |
| Directory and note mtime check (chosen) | small, one `lstat` per directory plus one `stat` and one row read on note open | immediate for add, remove, rename, move, atomic replace and the opened note; limits above | No new moving parts. |
| File watcher | low per request | immediate | Rejected: one watcher per notebook, platform quirks, and lost events on network or synced folders. |

Benchmarks (3000 notes, `BenchmarkIndexRefresh_*`): a full rescan per
request cost ~803 ms in the original #137 measurement (AMD A10-7850K) and
~47 ms in the #221 measurement; within the TTL the plain skip was 283 ns. With
the check, on the dev machine with 3000 notes in 30 folders, a throttled
refresh costs about 137 µs and a note open about 320 to 490 µs (it adds one
`stat` and one row read). The cost is one `lstat` per directory, so it grows
with the number of folders, not notes. The bound set by the ticket is at most
1 ms per request at 3000 notes in 30 folders.

**Link reconcile touches only affected rows** (#220) — `Index.Update` no
longer re-resolves every stored link row. Only rows whose `target` is a key
derived from an old or new version of a changed or removed note, or whose
`to_path` points at such a note, are examined and rewritten (chunks of 500
bound variables); migration 7 adds the `links_target` and `links_to_path`
indexes (forward-only, no data change; `Backlinks` benefits too). The
examined-row count is flat in the number of links. Measured with
`BenchmarkUpdate_oneNoteEdit_3000` and `_6000` (one edited note, three links
per note, 20 iterations): 3000 notes 47.3 ms to 40.1 ms; 6000 notes 95.2 ms
to 74.7 ms. `Update` still scales with the number of notes, because listing
and stat-ing files, `known()`, `loadAllDocs` and `buildResolver` are O(docs);
that is out of scope here and remains a follow-up to the #137 refresh
throttle, which only skips the whole walk within its 2 s TTL (and, since
#221, only when no directory mtime moved). No API
response changes; encrypted/locked behaviour is unchanged.

**Near-duplicate fingerprints in the index** (#261, refs #43) — index schema
migration 8 (in `index.db`, not the `state.db` migration of the same number)
adds `docs.simhash INTEGER`, which is NULL when the note is too short to
fingerprint. Like migration 5 it is forward-only and clears `docs` and
`docs_fts`, so the next `Update` re-reads every note and backfills the column.
See section 7 for what is computed.

**Tags from the index** (#138, refs #26) — `GET /n/{slug}/tags` no longer
scans note files. The index has a `doc_tags(path, tag)` table (migration 5,
which clears `docs`/`docs_fts` so the next `Update` re-reads every note and
backfills it), read through `Index.Tags(ctx)`. Tags are normalized (trimmed,
leading `#` stripped, de-duplicated). The old 5000-file cap and 3 s timeout
are gone, so results are complete. The one-off index build of a large,
never-indexed vault (~17 s measured for 5100 tiny notes on one machine) no
longer blocks the first request; see #222 below. A locked encrypted notebook still returns `{"tags":{}}`. Index failures
return `500` (`index unavailable` / `index update failed`). Benchmark, 3000
notes: 252 ms → 23 ms.

**Tags without blocking on the first build** (#222) — for a plain notebook,
`GET /n/{slug}/tags` no longer waits for the first index build. The refresh
runs in a background goroutine per cached index (`internal/httpapi/indexcache.go`:
`RefreshWithin`, `buildRun`), detached from the request context and cancelled
when the cache drops that notebook (rename, delete, encryption change,
shutdown). The request waits up to 500 ms (`indexCache.wait`); if the build is
still running it answers `202` with `Retry-After: 1` and
`{building, indexed, total}` (notes read so far and found, never a partial tag
list). Later requests join the same run; when it finishes they get `200` with
the normal body. A failed build returns the existing `500` `index update
failed` once (the error text stays in the log) and the next request retries.
Mutations and search call the blocking `Refresh`, so they wait behind a running
build and nothing is lost; search and note open stay blocking by decision.
Encrypted notebooks get the same non-blocking build after unlock (#258, see
below); locked ones still return empty tags. The build commits in a single transaction, so stopping
mid-build leaves no partial rows and the next start re-indexes everything.
`internal/index` gained `WithProgress(ctx, ProgressFunc)`, called per note by
`Build` and `Update`. Logs carry the slug and counts only, never note names:
DEBUG `index build started`, DEBUG `index build progress` at each quarter,
INFO `index build continuing in background` when the wait expires, INFO
`index build finished` when it took longer than the wait (else DEBUG), ERROR
`index build failed`. In the web UI, `listTags` (`web/lib/notes-api.js`) polls
every second on `202` and the tags panel shows "Indexing notes... X of Y";
`202` answers are never cached by the page or by `web/sw.js`. Measured with
5100 tiny notes on one machine: before, the first request blocked 36.5 s and
returned `200`; after, it answers `202` in 0.6 s and `200` follows at about
25.7 s total (timings are noisy; the earlier ~17 s figure came from another
machine). Build speed itself is unchanged.

**Index warm-up on notebook open** (#257) — for a plain notebook, the first
index build now starts when the notebook is opened, not on the first tags
request. After answering `GET /n/{slug}/tree`, the handler calls
`indexCache.warm` (`internal/httpapi/indexcache.go`), which opens the cached
index and starts the same background build as the tags endpoint (the #222
`RefreshWithin` machinery) without waiting for it. It runs once per cached
index (`cachedIndex.warmed`); if that build fails, the flag is cleared, so the
next tree request reports and forgets the failure and then retries. A notebook
nobody opens is never indexed. Encrypted notebooks, locked or unlocked, are not
warmed; #258 gave them the non-blocking build on the tags request only (see
below). Search, tags and note open therefore usually find a warm
index; a search issued during the build still waits behind it (blocking
refresh), as decided in #222. Logs carry the slug only: DEBUG `index warm
requested`, WARN `index warm: open failed` and `index warm: previous build had
failed`. No API response changes.

**Non-blocking first index build for encrypted notebooks** (#258, refs #222) —
after unlock, `GET /n/{slug}/tags` of an encrypted notebook answers like a
plain one: `202` with `Retry-After: 1` and `{building, indexed, total}` while
the first build runs, then `200` with the complete tags. A failed build is
reported once as the `500` `index update failed` and retried by the next
request. An encrypted notebook still has no cached index handle, because its
index is a process-wide in-memory database. `indexCache`
(`internal/httpapi/indexcache.go`) instead keeps a per-slug session entry
(`indexCache.enc`) that holds the build serialization lock and the background
run. The run opens its own handle on the in-memory database, so it outlives
the request. Mutation and search refreshes of an encrypted notebook wait
behind a running build through the same lock. Locking
(`POST /n/{slug}/encryption/lock`) calls `indexCache.drop` before the key and
the in-memory index are wiped: it cancels the running build and waits for it
to stop, so nothing keeps reading notes after the lock. A cancelled build logs
DEBUG `index build cancelled` (no longer ERROR; this also applies to plain
notebooks dropped mid-build) and leaves no partial rows, because the build
commits in one transaction. Unlock, lock, unlock therefore starts a fresh build
equal to a vault scan. Locked notebooks still return empty tags, and the
tree-open warm-up (#257) still skips encrypted notebooks. Logs carry the slug
and counts only.

**Static assets and compression** (#26) — `StaticHandler`
(`internal/httpapi/static.go`, mounted on `/` in `server.go`) serves the
embedded web UI. `embed.FS` has a zero modtime, so the stock file server never
emitted `Last-Modified`/`ETag` and every revalidation was a full download.
`StaticHandler` instead computes a content-hash ETag per file (SHA-256,
first 32 hex chars, computed once and memoised — the embedded content is
immutable for the life of the process) and sends `Cache-Control: no-cache`:
browsers always revalidate, so a new deploy is picked up at once, while an
unchanged file costs a `304`. That is what makes the service worker's
per-load refresh of cached assets (`app.js`, the ~881 KB `vim.wasm`) cheap.
`If-None-Match` uses weak comparison. `/index.html` (which the file server
redirects) and directory paths are passed through untagged.

The `Gzip` middleware (same file; innermost wrapper in the chain built in `server.go`, so the
request-ID, logging and security-header layers see the response around it) compresses
text types, `+json`/`+xml`, JSON, JavaScript, `application/wasm` and
`image/svg+xml` for clients sending `Accept-Encoding: gzip`, and always adds
`Vary: Accept-Encoding`. It leaves alone `HEAD` and `Range` requests, SSE
(`text/event-stream`), `204`/`304`/`206` and `1xx` statuses, responses that
already carry a `Content-Encoding`, and binary/already-compressed types. A
strong ETag on a compressed response is sent as weak (`W/"…"`), since the
bytes differ from the stored representation.

## 6. Resources

Pure `Policy` → `Pipeline` → `ResourceStore` / `Transformer`. `LocalStore` in
v1. Upload journal with resume, verification, dedup, GC with grace.
`ffmpeg`/`ffprobe` produce stills and video posters; the narrow `Transformer`
interface allows a vips-backed swap later.

**Quota** — `NOTEROOT_QUOTA_BYTES` per notebook (0 = unlimited), enforced at
every upload entry point (direct, chunked, presign, and server-side URL
fetch) with HTTP 507. Stats expose `usedBytes`/`quotaBytes`; usage is
dedup-aware (content-addressed bytes counted once).

**Import attachment fetch** — `POST /n/{slug}/resources/fetch` (#107) lets
plain-markdown note import resolve an attachment that is only an external
URL in the source, not a bundled file: the server fetches it and runs it
through the same `Policy.Validate` → quota reserve → `store.Put` → journal
commit pipeline as a direct upload, rejecting the result on a short read
or a declared/actual size mismatch rather than storing a truncated blob.
This is the only outbound request in the codebase whose target comes from
note content rather than admin config (Karakeep/Slink/S3/webhooks all dial
addresses an operator typed into config), so it runs through a dedicated
SSRF guard (`guardedFetchClient`) instead of the shared `transport`: a
`net.Dialer.Control` hook checks the DNS-resolved IP — not the hostname —
immediately before `connect(2)`, rejecting loopback/private/link-local
(including the `169.254.169.254` cloud metadata address)/unspecified/
multicast ranges, and redirects are never followed. See
[threat-model.md](threat-model.md).

**Resumable upload** — `/n/{slug}/uploads` (#117) takes one attachment in
pieces, with the same offset-fenced chunk protocol as the notebook import
jobs (`/n/{slug}/import/jobs`), so a dropped connection costs a chunk
rather than the whole file. `POST /n/{slug}/uploads` (`{filename,size,mime}`,
size required) runs `Policy.Validate` and reserves quota before any byte is
sent — 413/415/507 up front — and returns the upload id, which is the
pending upload-journal entry's id. `PATCH .../{id}` appends one chunk (at
most 16 MiB) at the offset named in `X-Noteroot-Offset`; a stale offset is
answered 409 with the true one, and `GET .../{id}` reports it. The staged
bytes live in `.notebook/transfers/upload/{id}/upload.part` and the offset
is that file's size, never a separate counter; offset check and append run
under a per-upload lock, so two racing chunks cannot both land.
`POST .../{id}/complete` hashes the staged bytes, compares them with the
optional `X-Content-SHA256` (422 on a mismatch — nothing stored, the upload
discarded), then goes through the same `store.Put` → journal commit as a
direct upload and answers with the same body; it is retry-safe (a repeat
after a lost reply returns 200 with `created: false`), and a store failure
leaves the upload intact to complete again. `DELETE .../{id}` cancels and
releases the reservation. Each chunk refreshes the journal entry
(`Journal.Touch`) so the reservation lasts as long as the upload makes
progress; one that sat idle past the reservation window is re-checked
against both quotas on the next chunk or complete, 507 if the space has
gone. Chunk and complete requests get `NOTEROOT_UPLOAD_TIMEOUT`, like the
single-request upload. The routes work with either store — with S3 the
server assembles locally and puts the blob in the bucket at complete — but
the web client only takes them for files over 4 MiB (`UPLOAD_CHUNK_SIZE`)
that are not going straight to S3 by presigned URL; the single-request
`POST /n/{slug}/resources`, the 50 MiB size limit and S3 presigned uploads
are unchanged. Not under `/n/{slug}/resources/`: that would collide with
the `/n/{slug}/resources/{sha}/...` patterns in `ServeMux`.

**Global quota** — `NOTEROOT_GLOBAL_QUOTA_BYTES` (0 = unlimited) is a
second ceiling on top of (not instead of) each notebook's own quota: the
same committed + in-flight-reservation bytes `NOTEROOT_QUOTA_BYTES` tracks
per notebook, summed across every notebook's own upload journal. Enforced
at the same two entry points — the atomic reserve-then-begin check (now
serialized across all notebooks via the shared `uploadMu`, since two
different notebooks can race against one global ceiling) and the advisory
presign check — returning the same `ErrQuotaExceeded`/507. A notebook
whose state DB can't be opened when summing is skipped and logged rather
than failing the request, same best-effort posture as the per-notebook
check. Stats expose `globalUsedBytes`/`globalReservedBytes`/
`globalQuotaBytes` when the global quota is enabled. Scope: this is a
resource/blob storage budget, not a filesystem total — it does not count
vault markdown, git history, state/index/platform DB files, or backups.

**GC** — background sweep every `NOTEROOT_GC_INTERVAL` (default 24h) plus a
manual trigger `POST /n/{slug}/resources/gc`; deletes unreferenced blobs
past their grace period and returns removal counts. The background sweep
also removes resumable uploads nobody has sent a chunk to for 48 h (the
same `transferTTL` as import/export jobs) and aborts their journal entries.

**Verify** — `GET /n/{slug}/resources/{sha}/verify` streams the stored blob
through SHA-256 and compares the result to `sha` (the content-addressed
store key), returning `{sha,status,size}` with `status` one of
`ok`/`missing`/`corrupted`. Catches truncation and bit-rot that a bare
existence check (the journal, or a 404 on `GET .../{sha}`) would miss. The
attachment manager calls this once per committed attachment, sequentially,
rather than trusting the journal alone; it does not run automatically.

**Rebuild reconciliation (S3)** — `state.Open`'s rebuild of a corrupted
`state.db` (ADR 0002) wipes the upload journal, the only local record of
which blobs a notebook owns. When the resource store is S3-backed,
`openResources` detects a rebuild just happened and runs
`reconcileAfterRebuild`: scan the notebook's own vault markdown for
`/n/{slug}/resources/{sha}` links (`referencedSHAs`), and for each
referenced sha not already live in the journal, `HEAD` it against the
bucket (`S3Store.Size`) and re-adopt it as a committed `upload_journal` row
(`Journal.AdoptRecovered`) if the bucket still has it — otherwise a blob
confirmed via presigned upload before the rebuild would look orphaned and
be swept by the next GC pass despite still being linked from a note.
Deliberately not a bucket-wide listing: every notebook shares one S3
bucket via server-wide config, so a listing can't attribute an object to
one notebook — the vault's own note links are the ownership signal
instead. Runs at most meaningfully once per `state.db` rebuild.

## 7. Dedup

Media: exact by `blob_sha`, notebook-scoped. Text: SimHash fingerprints,
detect and report only. Notes are never merged, rewritten or deleted
automatically; canonicalization is explicit and keeps originals in git.

### Near-duplicate notes (#261, parent #43)

What exists now is the fingerprint layer in `internal/index`
(`simhash.go`), the grouping and endpoint on top of it (#262), and a
read-only report view in the web UI (#263, see docs/ui-guide.md,
"Near-duplicate notes"). Merging is not implemented; it is a possible
separate future ticket.

- `SimHash(text)` returns a 64-bit SimHash. The text is lowercased and split
  into words made of letters and digits; the features are 3-word shingles,
  each hashed with FNV-1a 64. A text with fewer than `MinWords` (20) words
  has no fingerprint (reported as none), because short notes give noisy
  matches.
- `Hamming(a, b)` is the number of differing bits. `NearDistance` is 10: two
  notes are near-duplicates when their distance is at most this. The
  threshold rests on the distribution: unrelated texts sit near 32 of 64
  bits, while a few edited words stay well under 10.
- `Index.Fingerprints(ctx)` returns a map from note path to fingerprint,
  read from the `docs.simhash` column (see "Near-duplicate
  fingerprints in the index" above; NULL rows are left out).
- `readOne` computes the fingerprint from the frontmatter-stripped body, so
  metadata edits do not change it. `Update` recomputes only changed notes,
  and a full `Build` yields the same fingerprints as incremental `Update`;
  both properties are tested.
- Cost: about 0.27 ms per 400-word note. The one-note `Update` benchmark on
  3000 notes is about 38 ms in total, so fingerprinting does not change the
  refresh cost noticeably.
- Encrypted notebooks use the same code on their in-memory index, which is
  freed on lock. No note text or note names are logged.

#### Grouping and endpoint (#262)

- `index.NearDuplicates` groups notes whose fingerprints are within a given
  Hamming distance, by single linkage: a note joins a group when it is
  close to any member. Notes without a fingerprint are skipped.
- It does not compare all pairs. The 64 bits are cut into `distance+1`
  blocks; two fingerprints within `distance` differing bits must agree on at
  least one whole block (pigeonhole), so only notes sharing a block are
  compared. Measured about 104 ms for 3000 random fingerprints at distance
  10 on the development machine (`BenchmarkNearDuplicates_3000`).
- The browser endpoint `GET /n/{slug}/duplicates` takes `distance` (0 to 16,
  default 10) and `limit` (1 to 200 groups, default 50). Output is
  deterministic: groups by size descending then first path, at most 20
  notes per group in path order (`size` is the real count), each note's
  distance measured to the first note. It behaves like the tags endpoint
  while the first build runs (202 with progress), answers 423 for a locked
  encrypted notebook and 404 for an unknown one. See docs/api.md, "Notebook
  duplicates".
- The endpoint is read only. It reports candidates and never writes, merges
  or deletes. Logs carry the slug and counts only, no paths or titles.

The review view (#263) only reports candidates and has no merge or delete
action; the user decides what to do with them.

## 8. Editor

Two modes. Desktop vim mode runs vim.wasm in-page (xterm.js;
textarea fallback via circuit breaker), source view (stage 4). Phone/shell
mode is a plain textarea with debounced autosave, crash pad, and advisory
locks (shipped in stage 3).

### Frontend structure

A framework-free ES-module SPA embedded in the binary (`web/embed.go`).
`web/app.js` is the DOM glue; everything with logic lives in `web/lib/` and
is held to 100 % Jest coverage:

| Module | Role |
|---|---|
| `lib/stats.js` | word/char/paragraph/reading-time counts, row:col, human sizes, `describeStatus` |
| `lib/tree.js` | counts per folder, tree status text, path validation (`cleanRelPath`, `resolveChild`) |
| `lib/tree-view.js` | collapsible tree renderer: icons, colors, `[n]` badges, row actions, drag-and-drop note → folder; `renderTree` takes an opt-in `ctx.cacheTimestamps` map (#119) that, when given, adds a fresh/stale/uncached offline-cache dot to each note row — omitted entirely otherwise, so existing callers are unaffected |
| `lib/scratchpad.js` | pure helpers for the scratchpad (#22): `SCRATCH_PATH` (`.scratchpad`, the local crash-pad key, never a valid note path), the `# ` starter text, first-H1 title, word count and the save-as name/body/frontmatter-title handling. The browser-only session itself (no file, commit, tree entry, autosave or edit lock) is wired in `app.js` (`actionNewScratch`, `flushScratch`, `saveScratch`) |
| `lib/prefs.js` | browser-local theme, tree placement, collapsed state, and the top bar layout (`TOPBAR_ITEMS` live array: core items theme and help, plus the items of registered plugins via `addTopbarItem`/`removeTopbarItem`; `getTopbarLayout`/`setTopbarLayout`/`resetTopbarLayout`, `nr.topbarLayout`, sanitized on read, ids of now-fixed items ignored; #165, #172); plugin items (calendar `#cal-toggle`, pomodoro `#pomo-toggle`) come from the plugin manifest through the registry, not from a `plugin` field (#168, #179) |
| `lib/topbar-settings.js` | `renderTopbarSettings(container, {isAvailable})`: Settings → Top bar UI, a flat list of the configurable items only (visibility, up/down, drag-and-drop, Alt+Arrow reorder, reset); plugin items are listed only while `isAvailable` (unlisted items keep their saved position); persists via `prefs.js` and dispatches `nr:topbar-layout` (#167, #168, #172) |
| `lib/topbar-menu.js` | phone-width (≤720px) ⋮ More button (`#morebtn`): all right-aligned icons (note options, note panel, theme, help, settings, plugin buttons) collapse into one dropdown listing the currently visible ones with icon + name; choosing one activates it; split pane is not offered (#172, replaces the Plugins-only `plugin-menu.js` of #168). `app.js` `syncPlugins()` starts/stops plugins, re-applies the layout and refreshes the Settings list and this menu |
| `lib/topbar.js` | `applyTopbarLayout(layout, header)` reorders/hides registry items in `header.topbar` via the `topbar-hidden` class (`TOPBAR_HIDDEN_CLASS`); called from `app.js` at boot, after `syncPhoneLayout()` and on the `nr:topbar-layout` event (#166) |
| `lib/notes-api.js` | note/folder/trash HTTP client (CSRF-safe JSON types), plus the server-side per-folder emoji/color (`getFolderPrefs`/`setFolderPref`); the single chokepoint that refuses every non-GET call with `OfflineError` while offline (#118), except `saveNote` of an update (neither `createOnly` nor `force`; not opted out with `queueOffline: false`): offline, or after a network `TypeError`, it goes to `queueUpdate` and resolves `{queued: true, path, sha: null}`; 4xx/5xx/412 are never queued and online requests are unchanged; `replayCreate` and `deleteNote(..., {baseSha})` serve conflict replay and resolution (#154); `getSource` prefers an unsynced local copy (`{local: true}`, `preferLocal: false` to read the server); the shared `request()` helper takes an opt-in `offlineCache: true` that mirrors a successful GET into the offline cache itself via `cacheIfUncontrolled` (#125 reopened) — set on `getNote`, `getSource`/`getRaw`, `listTags` and `getFolderPrefs`, deliberately not `getTree` (see the comment on it there) |
| `lib/offline.js` | connectivity state for offline/read-only mode (#118): `isOnline`/`setOnline`/`onOfflineChange`, `whenOnline` (resolves once the app is back online — where a chunked upload waits), `OfflineError`, and `syncOnlineFromResponse`, which reads the service worker's offline-cache tag off a response; also (#119) `noteCacheStatus` (classifies a note's cached copy as fresh/stale/uncached against the tree's `modTime`) and `cachedNoteTimestamps` (reads every cached note's `Last-Modified` out of `noteroot-offline-v1`), which feed the sidebar's per-note cache-status dots; also (#126) `offlineCacheSize`, which sums every entry in `noteroot-offline-v1` from its `Content-Length` header, falling back to reading the body as a blob when that header is missing — same best-effort posture as the rest of the module, 0 on any failure; also (#127) `pingServer` (one `GET /healthz` liveness check, updating `isOnline()` either way and never throwing) and `startHeartbeat`/`stopHeartbeat` (a `setInterval` wrapper around it, `HEARTBEAT_INTERVAL_MS` = 30 s, idempotent — restarting replaces rather than stacks a timer; per #26 ticks are skipped while `document.hidden`, and a `visibilitychange` listener pings once when the tab becomes visible again, so a background tab makes no periodic requests yet the status is current on return — `stopHeartbeat` removes the listener); also (#125 reopened) `cacheIfUncontrolled` (writes a response straight into `noteroot-offline-v1` from the page itself, for the window before the service worker has claimed control of it — a no-op once it has, since the worker's own interception already covers it then) |
| `lib/offline-writes.js` | offline note updates, the local side of `saveNote` (#151, [ADR 0009](adr/0009-offline-editing-and-sync.md)); inert until `configureOfflineWrites({getStore, storage, fetchEncryptionStatus})` is called (app.js does). `queueUpdate(slug, path, content, baseSha)` runs `assertOfflineEligible`, requires the notebook to be *known plain* and then writes a dirty local copy and one `update` outbox op that keeps the original `baseSha`; a later save of a note with a pending update only changes the copy (coalescing); an in-flight op is never edited, a successor is queued. Result `{queued: true, path, sha: null}`. Known plain = an online `verifyNotebook` found the notebook neither locked (notebook list, `lock` exclusion) nor encrypted (`encryptionStatus`), and left the marker `nr.offline.plain` in localStorage (a list of notebook slugs; no paths, never a protected notebook; dropped when a notebook-wide exclusion is learned). Unknown fails closed: `OfflineError` with an explanation, nothing queued. Also `getLocalDraft` (dirty copy of a note), `mayHaveLocalDraft` (synchronous guard so hot paths skip the async lookup), `rememberFetched` (stores a clean copy through `storeFetchedNote` for notes the user opens), `settleOnlineSave` (an online save supersedes queued updates of that note), `discardLocalDraft` ("Reload, lose mine"), `offlineEditBlock`. Logs carry operation ids only |
| `lib/exclusion-sync.js` | keeps the memory-only exclusion list the same in every tab over a `BroadcastChannel` (`noteroot-offline-exclusions`): `exclude` and `release` changes are broadcast, a new tab says `hello` and the others answer with their list; a reset (sign-out) is not shared; nothing is written to storage; no-op without BroadcastChannel (#151) |
| `lib/offline-policy.js` | what may be kept in the browser and when it must go (#158, [ADR 0009](adr/0009-offline-editing-and-sync.md)); pure policy, the store is passed in rather than imported. An in-memory exclusion list of notebooks, folders and notes (reasons `response`, `lock`, `encryption`; never persisted, since protected paths must not sit in clear in localStorage): `excludeScope`/`releaseScope`/`resetExclusions`, `isOfflineEligible`, and `assertOfflineEligible`, which throws `OfflineExcludedError` (status 423), the guard #151 calls before queuing a write; `isDeniedResponse` (a 423 or `X-Noteroot-Offline-Cache: deny`), `observeResponse` (called from `notes-api.js` for every `/n/<slug>/…` response) and `storeFetchedNote` (keeps a clean local copy unless the response or scope forbids it; a denied response evicts an earlier clean copy). Clearing: `unsyncedIn`/`unsyncedAll`, `describeUnsynced`, `confirmDiscard` (counts unsynced work and asks through the caller's function; declining clears nothing), `clearScope`, `clearAll`. `app.js` clears the local store and outbox on sign-out, content lock and re-lock, encryption enable and lock, and notebook delete, after the server has accepted the action |
| `lib/sync-engine.js` | the sync engine (#153, [ADR 0009](adr/0009-offline-editing-and-sync.md)): `createSyncEngine({getStore, send, locks, createChannel, target, now, setTimer, random, newId, log, ...})` replays the outbox when the app is online. Triggers: `whenOnline` (fed by the browser events and the #127 heartbeat), app start (`start()`, after the store has opened), a retry timer, `replayNow()`, `resume()`; no Background Sync (see ADR). Sends each `update` through `notes-api.replayUpdate` (same PUT, headers and `If-Match` baseSha as an online save, plus `Idempotency-Key` = opId, `redirect: 'manual'`); removes it only after the answer (`store.completeUpdate`, which also makes the local copy clean at the new sha). Outcomes: 5xx/429/network back off (`attempts`/`nextAttemptAt` stored, `Retry-After` honoured), a login redirect/HTML/401 stops the engine in `needs-sign-in` (outbox untouched), 412 is settled as a conflict (#154, `lib/conflicts.js`: the remote stays, the local text becomes a conflict copy plus a `conflicts` entry, and the op is removed in the same transaction; a remote 404 recreates the text as a conflict copy; `counts.conflict` includes unresolved entries), other 4xx mark it `failed`. State `idle | running | paused | needs-sign-in | offline` plus counts, `getState()`/`subscribe(cb)`, `pause()`/`resume()`/`stop()`, `isReplaying()` (cross-tab, for `sw-update`); `stop()` (awaitable, all notebooks) and `restart()` after a scoped clear; account guard: `getIdentity()` against the owner kept in the store's `meta` (`getOwner`/`setOwner`, `claimOwner()`), the owner follows the user (`store.claimAccount`, one atomic readwrite transaction: replaced when the old owner has nothing unsynced, else `foreign` and the run halts in `account-mismatch`, nothing sent; a replace calls the injected `onAccountReplaced`, which in `app.js` deletes `noteroot-offline-v1` and resets the plain-notebook marker); an unreadable session parks the run (backoff timer and next online event, state `idle` with `nextAttemptAt`, outcome `identity-unknown`); `offline-writes` refuses to queue under another account's unsynced work (`AccountMismatchError`) and `app.js` offers Keep/Discard (Discard also deletes `noteroot-offline-v1`); a 422 "key reused" rotates the opId once; fires `nr:replay-finished` on `window` in every tab whenever a run ends. Logs: run id, op ids, counts, no content or paths |
| `lib/sync-lock.js` | which tab replays (#153): `createRunLock({locks, bus, id, ...})`. Web Locks `noteroot-outbox` held for the whole run (requests queue, no steal, so a closed leader is replaced by the next waiting tab and `isHeld()` is a `navigator.locks.query`); without Web Locks a BroadcastChannel election (claim, heartbeat every 2 s, 6 s timeout); without both a per-tab queue |
| `lib/conflicts.js` | offline conflicts (#154, [ADR 0009](adr/0009-offline-editing-and-sync.md)): `conflictCopyPath`/`pickCopyPath`/`saveConflictCopy` name and create `<name> (conflict YYYY-MM-DD).md` (numbered when taken, never overwrites), and `createConflictApi({getStore, ...})` resolves entries: `keepBoth`, `useLocal`, `useRemote`, `deleteAnyway`, `dismiss`. Destructive choices need `confirmed: true` and are guarded by the entry's `remoteSha` (a remote that moved since is not overwritten). Each resolution fires `nr:conflicts-changed` on `window`. Kinds: `edit-edit`, `edit-delete` (replayed by the engine), `create-create`, `delete-edit` (API only until #152). No dialog yet (#155) |
| `lib/sw-update.js` | `createSwUpdater({container, target, banner, storage, isReplaying, reload})` (#160): safe service worker updates. `watch(reg)` handles a worker already waiting or installing later (only when a controller exists, so a first install is not an update); with no replay running (`isReplaying()`, default `() => false`, sync or async; app.js passes the engine's cross-tab predicate, #153; a rejected answer counts as replaying, and `nr:replay-finished` asks the predicate again before activating) it posts `{type:'SKIP_WAITING'}`, otherwise it waits for the `nr:replay-finished` window event; it always fires `nr:update-waiting` (detail `{replaying}`) so the UI can offer "Reload now", and `acceptUpdate()` posts SKIP_WAITING regardless. When the new worker takes over (`controllerchange`) it shows the dismissible `#update-banner` ("A new version is ready. Reload to use it.") and never reloads by itself; a reload stamp in `sessionStorage` suppresses the notice for 10 s after our own reload (no reload loop). Listed in `sw.js` `STATIC_ASSETS` |
| `lib/offline-store.js` | local note store and outbox in IndexedDB for offline editing (#150, [ADR 0009](adr/0009-offline-editing-and-sync.md)); data layer only: no network, no editing UI (replay is #153, the chokepoint #151, the UI #155); today only `app.js` opens it, to count and clear local records (#158). Database `noteroot-offline` v1 with stores `notes` (indexes `slug`, `dirty`), `tree`, `outbox` (autoincrement `seq`, index `state`), `conflicts` and `meta`; versioned by one `MIGRATIONS[n]` step per schema version, run from the stored version up, and `meta` holds `schemaVersion` only for now. Records keep only what lookups need in the clear (random id, slug, dirty flag, state, timestamps); path, content, shas and names sit in a `sealed` field produced by an injectable codec (identity until #158 supplies an encrypting one; sealing runs before a transaction opens, since an IDB transaction commits once the event loop turns on anything else). API: `openOfflineStore` / `tryOpenOfflineStore` (returns `null` after one `onUnavailable` callback when IndexedDB is missing, blocked, or holds a newer schema than this code, so the app keeps today's online-only behaviour), `putNote`/`getNote`/`listNotes`/`removeNote`, `enqueue` (optionally with the note copy in the same transaction), `listOutbox`, `updateOp`, `completeOp` (drops the op and stores its result note together), conflict entries (`listConflicts`/`getConflict`/`addConflict`/`removeConflict`/`countConflicts`, and `settleConflict`, which stores the entry and its copy note and removes the op in one transaction; #154), `countUnsynced(slug?)` (dirty note copies, queued operations and unresolved conflicts, counted without decoding; one notebook or the whole store), `clear(slug?)` (removes a notebook's notes, tree snapshot, outbox and conflicts, or everything, in one transaction; asks nothing, #158), and `importCrashPad`, which runs on open and moves `nr.pad.<slug>.<path>` drafts (`lib/prefs.js`) into the store as dirty copies, removing a key only after the copy reads back equal. Every write is one transaction; a quota error is a typed `OfflineStoreQuotaError` with nothing partly stored, and an unusable store is `OfflineStoreUnavailableError` (both extend `OfflineStoreError`). v1 does not create the note `baseContent` field (provisional #175 decision: conflict copy first, diff3 later); it arrives with a schema upgrade if diff3 ships. Logs carry operation ids, types and counts only |
| `lib/frame.js` | `coalesceFrame(fn[, schedule, cancel])` (#26): collapses a burst of calls (one per keystroke) into a single run per animation frame (`requestAnimationFrame`, falling back to a 16 ms timeout), run with the latest call's arguments; the returned function has `flush()` to run a pending call immediately. The plain-text editor uses it so the gutter layout and whitespace-overlay rebuild happen once per frame rather than per input event — the line count itself stays synchronous. Listed in `sw.js` `STATIC_ASSETS` |
| `lib/error-log.js` | `installGlobalErrorLogging` (#132): logs uncaught errors and unhandled promise rejections to `console.error` tagged `[global]`, rate-limited, and hands each one it prints to an optional `send` callback; `serverReporter` is the callback `app.js` passes — it posts the report to `POST /api/v1/client-errors` (text cut to 2000 characters, at most 20 reports per page load, delivery failures dropped silently; see "Logging", §13–15). Listed in `sw.js` `STATIC_ASSETS` |
| `lib/sidebar-nav.js` | sidebar keyboard navigation (#185): roving tabindex making the sidebar one tab stop, Up/Down/Home/End/Left/Right/Enter/Space over visible rows across sections, focus restored after redraw; also the `switch-focus` (default `Tab`, #10) target logic, active only while reading |
| `lib/sheet-dock.js` | `createDock({root, views, label, onSelect})` (ADR 0011): the phone layout's bottom tab bar that shows one view of a sheet at a time. Appends a `tablist` of `.dock-tab` buttons (icon + label) to `root`; elements of inactive views get the `dock-off` class and `root.dataset.dockView` names the active view. `style.css` acts on `dock-off` and the bar only inside the ≤ 720 px media query, so on wide screens it is inert. A view is available when one of its `els` is not `hidden` and lacks `sidebar-section-off` (`always` keeps it available when empty); a `MutationObserver` keeps the tabs in step, the first available view takes over when the active one goes away, and the bar hides below two views. Arrow keys wrap, Home/End jump. Returns `{bar, refresh, select, active, destroy}`. `app.js` makes two docks (`dockBySheet`): sidebar (Notes, Daily, Tags, Collections, Trash) and note panel (Contents, Links, Tags, Info); on phones the four sidebar fold states are ignored (`isPhone()` in the `draw*Collapsed` functions). Listed in `sw.js` `STATIC_ASSETS` |
| `lib/dialog.js` | promise-based form/confirm dialogs and context menu (no `window.prompt`); a menu item may be `disabled` |
| `lib/daily-notes.js` | sidebar Daily Notes list renderer (#143): rows carry the same cache-status dot (`buildCacheDot` from `tree-view.js`) and a ⋯ button / right-click hook as tree notes; the menu itself is built by `app.js` |
| `lib/plugin-registry.js` | front-end plugin contract and registry (#179, [ADR 0010](adr/0010-plugins-vs-integrations.md)): `validateManifest(p)` (reason or null), `createRegistry({log, topbar: {add, remove}, onChange})` with `register` / `unregister` / `get` / `list` / `pluginForTopbarItem`; `kind` is `'ui'`, `contributes` only `topbarItem` / `panel` / `floatingWidget`, `capabilities.integration` a name only. A rejected manifest is logged with its reason and never stops other plugins; registering adds the plugin's top bar item to `prefs.js` `TOPBAR_ITEMS`, unregistering removes it. Listed in `sw.js` `STATIC_ASSETS` |
| `lib/ui-plugins.js` | front-end plugin lifecycle: per-notebook localStorage enable state and per-user prefs, `syncUiPlugins` / `stopUiPlugin` (one plugin, on unregister) / `destroyAllUiPlugins`; the plugin list itself lives in `lib/plugin-registry.js` |
| `lib/lua-plugins.js` | Settings → Plugins server-side (Lua) plugin list (#176): renders each plugin from the API's real fields with a badge — `loaded` (loaded), `error` (problem set, shown as `Error: <problem>`) or `disabled` (not loaded, no problem); a broken plugin without a name shows `(unnamed plugin)` |
| `plugins/index.js` | generated by `scripts/gen-plugins.mjs` (`make plugins`, #180): `UI_PLUGINS`, the default export of every `plugins/<id>/plugin.js`; `app.js` registers this list. Do not edit by hand |
| `plugins/html-renderer/plugin.js` | HTML renderer plugin: replaces ` ```html ` fenced blocks with sandboxed iframes on each `noteread` event |
| `plugins/calendar/plugin.js` | Calendar widget plugin: floating draggable monthly calendar toggled from the top bar |
| `plugins/pomodoro/plugin.js` | Pomodoro timer plugin: floating three-row timer (phase buttons / SVG ring countdown / Start-Reset), configurable sound + widget-flash notifications, background running indicator on the top-bar button; lengths and notification flags read from / written to the plugin preference store |
| `lib/upload.js` | Upload helpers: presigned direct-to-S3 request/confirm flow, the resumable chunked upload for files over `UPLOAD_CHUNK_SIZE` (4 MiB) (#117: `uploadChunked` — sequential offset-fenced chunks, up to 5 retries in a row with backoff that ask the server for its offset before resending, the upload id remembered in `localStorage` under `noteroot_upload_{slug}_{sha}` so re-picking the file resumes — plus `uploadsURL`/`uploadJobURL`/`uploadProgressText`), video-resource extraction from rendered HTML, and recovery of the real filename for images pasted/dragged from a web page (`resolveAttachmentFilename`, from the paste/drop HTML's `<img src>`) when the browser only hands over a generic placeholder name |
| `lib/import-attachments.js` | Plain-markdown import attachment resolution (#107): finds markdown/`<img>` references in imported note text, classifies each as an already-resolved resource link, an external URL, a local companion-file path, or unresolvable, and rewrites a resolved reference to the new `/n/{slug}/resources/{sha}` link |
| `lib/mobile.js` | Phone-layout helpers (#83): `noteActionItems` (the Copy/History/Edit items of the note bar's ⋯ dropdown), `renderSearchResults` (fills the search dialog's and the sidebar's (`#sidebar-q` / `#sidebar-results`, #146) results boxes; snippets keep only `<b>`) and `debounce`. `app.js`'s `isPhone()` (≤ 720 px) drives `syncPhoneLayout`, which moves the notebook picker into the sidebar and closes split view on phones |
| `lib/tables.js` | Pipe-table editing model (#169, refs #86): `findTables`, `tableAtLine`, `editTable(src, {op, line, col})` (ops `add-row-above`/`add-row-below`/`add-col-before`/`add-col-after`/`delete-row`/`delete-col`/`delete-table`; the header row and the last column can't be deleted and no row can be added above the header) and `replaceTable`. Tables inside fences or frontmatter are ignored; output is formatted like format-on-save and the source's EOL style is preserved |
| `lib/table-tools.js` | Toolbar **▦ Table** button `#tablebtn` (#170): in the plain editor a menu with the seven `editTable` ops (enabled only while the cursor is inside a pipe table) plus **Edit table…**; in Vim only **Edit table…**. Each op is applied with `execCommand('insertText')`, so it is a single undo step |
| `lib/table-dialog.js` | `editTableAid` (#171): grid dialog for a pipe table — cell editing, per-column alignment, + Row / + Column, delete row/column. Targets the table under the cursor, or a picker when the note has several (Vim exposes no cursor, so it always shows the picker). **Apply** writes the formatted table back; in Vim that goes through `editor.replace`, which restarts Vim on the edited note (cursor and undo history reset). **Cancel** changes nothing |

Most preferences are per browser (`localStorage`), never server state — the
exceptions are the hidden sidebar sections (#277), kept per user in the data
directory file `user-prefs.json` (`internal/userprefs`, `GET`/`PUT
/api/v1/user/sidebar`, session routes only; the browser keeps a copy under
`nr.sidebarHidden` only to avoid a flash at load), and per-folder emoji/color, which lives in `.notebook/folder-prefs.json`
(notebook-scoped, not `state.db` — see ADR 0002), so it's consistent across
browsers. Saved-search collections (#259) are likewise notebook-scoped in
`.notebook/collections.json` (`internal/collections`): `{"version":1,...}`,
written atomically, sealed with the notebook key when the notebook is
encrypted, and outside `state.db` so a `state.db` or index rebuild keeps them.
A corrupt or newer-version file is an error (HTTP 500), never an empty list.
A collection is `{id, name, query}` and holds no note list: its notes come from
running the query through search (see [api.md](api.md)). Layout is
CSS-only: `body[data-tree=left|right|hidden]` selects the grid, and below
720 px the tree becomes an off-canvas drawer (`body.tree-open`). The status
bar reads the textarea live; vim.wasm exposes no buffer, cursor or selection
API, so Vim mode shows the last synced buffer (open and each save) and no
row:col. See [ui-guide.md](ui-guide.md).

**Service worker and offline mode** — `web/sw.js` (#118) handles same-origin
GETs only and keeps two Cache Storage buckets. `noteroot-static-v8-<hash>` is the
app shell, cache-first: the root page, `style.css`, the whole static
`import` graph of `app.js`, the manifest and the four icons under `/icons`
are precached at install (`cache.addAll` is all-or-nothing, so the list
must name every statically imported module; `/index.html` is left out
because the server redirects it). An offline navigation that is not cached
(deep link, unknown route) gets the cached shell with HTTP 200; an uncached
sub-resource fails as a network error (#293).
`noteroot-offline-v1` is the read-only note cache, network-first: a
successful `GET` of `/n/{slug}/{note,raw,tree,tags,folder-prefs}`,
`/n/{slug}/resources/{sha}/{thumb,poster}` or `/api/v1/notebooks` is stored
(query string included in the key) and served back only when the network
fails, tagged `X-Noteroot-Served-From: offline-cache`. Every other `/n/` or
`/api/` GET — originals, exports, backups, search — is network-only, and
mutations are never intercepted. `/healthz` is also explicitly left
uncontrolled (no `event.respondWith`) rather than falling into the
static-shell branch below — it has nothing to do with the app shell, and
the heartbeat below needs every ping to be a genuine round trip, not the
first one cached and replayed forever after (#127). Upgrade safety (#160): `install` no longer calls `skipWaiting()`; a new worker waits until the page posts `SKIP_WAITING` (see `lib/sw-update.js`), so an update never swaps assets under a running replay. A response that is `redirected` (the auth redirect to the login page) or `text/html` for a note, tree, tags or notebook URL is returned to the page but never stored in `noteroot-offline-v1`, and never evicts the good copy; a redirected static response is not stored either. POST, PUT, PATCH and DELETE are never intercepted. `activate` only deletes Cache Storage keys and never touches IndexedDB. `lib/offline-store.js` (dynamically imported for sign-out and lock clearing) is precached. Database schema upgrades must stay backward compatible within a page lifetime (a page on old assets keeps working until reloaded); the store closes its connection on `versionchange`. The cache write
(`cache.put`) is `await`ed before `networkFirstOffline` returns the response (#125; previously
fire-and-forget), so the write has deterministically already landed by the
time the page's own `fetch()` resolves — the page never has to race the
worker to read back what it just caused to be cached, which is what lets
the #119 per-note cache-status dot and the #126 cached-size readout trust a
read right after a note opens or reloads.

That fix still leaves a gap the service worker alone can never close: a
page's very first-ever load is never controlled by the worker it registers
during that same load — the browser only hands control to a worker starting
with the *next* navigation — so `networkFirstOffline` never runs at all for
anything fetched before then, regardless of the `await` above. #125,
reopened, closes that gap from the page's side instead: `lib/notes-api.js`'s
shared `request()` helper takes an opt-in `offlineCache: true` that, after a
successful GET, calls `lib/offline.js`'s `cacheIfUncontrolled(url, response)`
to write the response into `noteroot-offline-v1` directly, bypassing the
worker. It checks `navigator.serviceWorker.controller` and does nothing once
a worker is controlling the page, so there's no double-caching once
`networkFirstOffline` takes over — in practice that's almost always well
before a human's first click. It's set on `getNote`, `getSource`/`getRaw`,
`listTags` and `getFolderPrefs`; deliberately not on `getTree`, the hottest,
most frequently re-fetched endpoint, where mirroring from the page wasn't
worth the overhead given the worker catches up on its own.

Connectivity lives in `lib/offline.js`. The signal is `navigator.onLine`
plus the window `online`/`offline` events (wired in `app.js`). It
self-corrects on reads: `notes-api.js` passes each response to
`syncOnlineFromResponse`, so a cache-tagged response flips the app offline
and an untagged one flips it back online. A failed request never flips the
state by itself. On top of those event-driven heuristics, `app.js` also
calls `startHeartbeat()` once at boot (#127): `pingServer` does one `GET
/healthz` — unauthenticated, trivial, and never served from the service
worker's cache (see above) — every `HEARTBEAT_INTERVAL_MS` (30 s,
deliberately conservative to avoid meaningful request volume or
battery/radio impact; paused while the tab is hidden, with one ping on
return), and calls the same `setOnline` either way. This is
what catches the case the events and read self-correction can't: the
network interface staying up while the server itself is unreachable (a
captive portal, a dead upstream, the server down), with nothing else to
read until the next request happens to be made.

While offline, `notes-api.js` throws
`OfflineError` for any non-GET before it reaches the network (resumable
import chunks, which bypass `request()`, carry the same check), and
`app.js` shows the top-bar badge, disables the entry points that start a
write (`OFFLINE_GATED_IDS`: new note, today's note, split edit; not Edit, #151) and opens the editor only for notes that may be kept offline (`offlineEditBlock`). The few
mutating calls made with a bare `fetch()` outside `notes-api.js`
(attachment upload, the advisory edit lock, Lua plugin reload, the
Karakeep/Slink calls in `lib/services.js`) are not pre-checked; they simply
fail on the network. The one exception is a chunked upload already under
way (`uploadChunked`, #117): while the app is offline its retry loop waits
on `whenOnline()` instead of spending its retries, and carries on from the
server's offset when the connection returns. Settings → Offline → *Clear
cache* is `caches.delete('noteroot-offline-v1')` from the page — Cache
Storage is shared with the worker, so no message round-trip is needed.
Cross-origin requests (the CDN-loaded highlight.js and Mermaid) are not
handled by the worker at all. This is a read cache, not a replica.
[ADR 0009](adr/0009-offline-editing-and-sync.md) supersedes ADR 0001 and
designs offline editing (#149; implementation #150-#162). Landed so far: the
local store (`lib/offline-store.js`, #150), the retention policy
(`lib/offline-policy.js`, #158) and offline note updates (#151,
`lib/offline-writes.js`, see the module table); replay (#153, `lib/sync-engine.js`), structural
operations (#152) and conflicts (#154) are described here once they land.

**Connectivity and cache-status indicators (#119)** — two read-only UI
additions on top of the above, no server changes. A persistent dot by the
app title (`#online-dot`) is CSS-only, off `body.offline` (unlike the
top-bar badge, it never hides); `app.js`'s `updateOnlineDot` just keeps its
`aria-label`/`title` in sync. Each note's sidebar row gets its own
fresh/stale/uncached dot: `cachedNoteTimestamps` reads every cached `GET
/n/{slug}/note` response's `Last-Modified` header out of
`noteroot-offline-v1` (best-effort — any Cache Storage error yields an
empty map, never a throw), and `noteCacheStatus` compares that timestamp
against the tree node's own `modTime` (already in `GET /n/{slug}/tree`,
so no backend change was needed) — a tie counts as fresh, since filesystem
mtime resolution is coarser than the cache's millisecond timestamp.
`app.js` refreshes the map after the tree loads, after a notebook switch,
after opening a note (which just cached it), and after *Clear cache*, and
passes it to `tree-view.js`'s `renderTree` as `ctx.cacheTimestamps`.

**Cached size (#126)** — Settings → Offline also reports the total size of
`noteroot-offline-v1` next to *Clear cache*, via `lib/offline.js`'s
`offlineCacheSize` (see the module table above). `app.js`'s
`syncSettingsForm` — run every time the Settings modal opens — calls
`updateOfflineCacheSize()`, which renders the total through the same
`humanBytes` formatter the status bar uses; *Clear cache*'s handler calls
it again afterward so the readout drops to `0 B` without reopening the
modal.

## 9. Extensibility

Shipped substrate. Every notebook gets `.notebook/platform.db`
(kv, secrets, audit, api_tokens, ui panels) via the same
quarantine-and-rebuild open as state.db, and a bus that coalesces bursts
(500 ms), suppresses self-delivery by actor/origin, and drops chains past
depth 5. Mutations publish through `emitAs(ctx, actor, origin, depth)`;
plugin and hook writes reuse the real write path (identity, index, git,
audit, bus) with their own attribution.

### Plugins vs integrations

Two different things, kept apart on purpose:

- **Integrations** are connections with *external services*. They are
  backend and server-configured: environment variables, the
  `.notebook/integrations/` and `.notebook/hooks/` TOML files, and secrets in
  platform.db. Today: outbound and inbound HMAC webhooks, Karakeep, Slink and
  S3 (routes `/api/v1/integrations/*`, `/n/{slug}/integrations`,
  `/hooks/{slug}/{name}`). Settings → Integrations reports status and tests
  the connection; nothing is configured there. A configured service gets a
  Checking…/Enabled/Disabled badge from `probeIntegration` in
  `web/lib/services.js` (a not-configured one shows only "Not configured",
  with no check); the check runs once at app start and on each Settings open
  or Test connection, and the last result is remembered per service. A
  configured service whose last check failed is treated as disabled (#197):
  Slink uploads fall back to the notebook's own resource storage, Karakeep
  paste-archiving and the New-note-from-URL archive option are blocked, and
  the matching Settings toggles and Bookmarks button are disabled, each block
  logged as `[integrations] blocked`. A pending check never blocks. S3 is
  display-only: its status does not change storage behaviour (open question
  on #193).
- **Plugins** are *internal extensions of the application*, geared toward the
  front end. A plugin may or may not use an integration with an external
  service. Today there are two kinds: **front-end plugins** (browser-side ES
  modules: Calendar, Pomodoro timer, HTML renderer) and **server-side (Lua) plugins**
  (`.notebook/plugins/`, which can publish status panels to the
  UI). Both are managed in Settings → Plugins.

The **core UI is not a plugin**: the status bar, the sidebar sections (Daily
Notes, Tags, Trash), the note panel, the network indicator and the rest of the
application chrome are part of noteroot itself, always present, and cannot be
switched off per notebook. Plugins are the optional extensions layered on top.

"Widget" is not a third concept: Calendar and Pomodoro are plugins that happen
to show a floating widget. The word is informal only; it is not a type in
manifests, docs or labels.

Definitions (ADR 0010):

- **Front-end plugin**: an optional, mostly front-end extension with a manifest
  and a lifecycle, enabled per notebook, not part of the core UI. It may declare
  that it needs a server integration. Code in `web/plugins/<id>/plugin.js`.
- **Server-side (Lua) plugin**: a sandboxed Lua extension that runs in the
  server, per notebook; the server-side kind of plugin. Files in
  `.notebook/plugins/<dir>/` (`plugin.toml`, `plugin.lua`), runtime in
  `internal/plugins`. It is a plugin, not an integration, and is listed in
  Settings → Plugins under its own subheading, apart from front-end plugins.
  Not renamed and unchanged by ADR 0010.
- **Integration**: a backend, server-configured connection with an external
  service (webhooks, Karakeep, Slink, S3). Not an extension of the UI and never a
  plugin; the routes keep their `integrations` names (no rename, no aliases).
  A plugin may use an integration, never the reverse.
- **Core UI**: status bar, sidebar sections, note panel, network indicator and
  similar. Not a plugin and permanently out of scope as a contribution type.

How to write a front-end plugin: [writing-a-plugin.md](writing-a-plugin.md).

Front-end plugins follow one contract (#179, [ADR 0010](adr/0010-plugins-vs-integrations.md)):
a manifest `{id, name, description, kind: 'ui', contributes, capabilities?,
init(slug), destroy?()}` validated by `lib/plugin-registry.js`. `contributes`
allows only a top bar item, a panel or a floating widget; anything else (a
sidebar section, a status-bar field) is rejected with a logged reason, and the
other plugins still load.

Plugin code lives in `web/plugins/<id>/plugin.js` (default export: the plugin
object; #180). Two files are generated from those directories by
`node scripts/gen-plugins.mjs` (`make plugins`; `--check` only verifies):
`web/plugins/index.js` (`UI_PLUGINS`) and the `generated:plugins` block of
`web/sw.js` (`PLUGIN_ASSETS` and `PLUGIN_VERSION`, an 8-hex hash of the plugin
files). `STATIC_CACHE` is `noteroot-static-v8-${PLUGIN_VERSION}`: a changed
plugin file gets a new cache name and `activate` removes the old caches, so
plugins load offline after one online visit. A jest test fails when the
generated files are stale. Adding a shipped plugin is a new directory plus
`make plugins`; `app.js` and `sw.js` are not edited by hand. Other static files
still rely on the manual version bump in `sw.js` (`v5` since #158). Plugin files ship same-origin,
with no inline or remote script (CSP).

**Front-end plugins** — the browser-side kind of plugin, separate from the server-side (Lua) layer. They are optional extensions enabled per notebook, not part of the core UI, and ship with noteroot today (first-party).
Each plugin is a plain ES-module object carrying that manifest, `{id, name, description, kind, contributes, capabilities?, init(slug), destroy?()}`.
`lib/ui-plugins.js` keeps two kinds of `localStorage` state: enabled state per
notebook (`noteroot_uiplugins_<slug>`) and plugin preferences per user
(`noteroot_uipluginprefs`, one object keyed by plugin id), and `syncUiPlugins` /
`destroyAllUiPlugins` are called from `loadTree` on notebook open/switch. Three
first-party plugins ship: HTML renderer (sandboxed iframe for ` ```html ` blocks),
Calendar widget (floating monthly calendar), and Pomodoro timer (SVG ring timer
whose phase lengths and sound/flash notifications are editable in-widget and
persist across restarts via `getUiPluginPrefs`/`setUiPluginPrefs`). The timer
keeps ticking while its widget is hidden — the top-bar button marks that with a
`running` class, and a phase ending in that state opens a `body`-level
"Time is up" dialog instead of flashing the hidden widget.
Settings → Plugins shows both kinds: front-end plugins (with per-notebook toggles) and
server-side (Lua) plugins (fetched from `GET /n/{slug}/plugins`) with a *Reload server-side plugins* button.

**Server-side (Lua) plugins** — the server-side kind of plugin, `.notebook/plugins/<dir>/{plugin.toml,plugin.lua}`.
Manifest validation is strict (name must match the directory, entry
cannot escape, permissions via the shared grant grammar); a bad or
disabled plugin is listed with its problem and never fails boot. One
gopher-lua VM per plugin behind one mutex; the bus only enqueues
(bounded, drop-on-full). Every invocation (entry, hook, command) takes
the same path: context deadline (load 10 s, command/hook 5 s), panic
recovery, teardown-and-rebuild on timeout, consecutive-failure breaker.
Capabilities (`note`, `kv`, `ui.set_panel`, `fm`, `register_command`,
`on`) check grants at call time; qualifiers are path/key/panel globs.
Panels land in `ui.panels` kv and render in the frontend status strip.

**Tokens** — `api_tokens` table, `nrk_` prefix, hashed. Bearer middleware
maps a scope miss to 403 and an unknown/revoked hash to the same 401;
corrupt stored scopes fail closed.

**Integrations** — connections with external services (see *Plugins vs
integrations* above); the webhook halves are outbound configs in `.notebook/integrations/*.toml`
(url, events, enabled), secrets in platform.db set over the API and
rotated in place. Deliveries are signed POSTs with the event's depth in
`X-Noteroot-Depth`; redirects are failures. Inbound hooks in
`.notebook/hooks/*.toml` (path, mode) receive `POST /hooks/{slug}/{name}`
authenticated by HMAC over the raw body (GitHub-compatible header
accepted), write with `hook:` attribution at depth+1, and reject a
delivery already at the bus limit with 409 — an echoing service
terminates in a handful of hops.

## 10. Error handling

Failure matrix with classification. Atomic writes, reconcile on boot,
quarantine, trash, `state.db` rebuild via the rebuildability guard; the
editor's circuit breaker falls back to a plain textarea. Server-side
per-notebook circuit breakers are shipped: `NotebookBreaker` middleware
wraps every `/n/{slug}/...`, bearer `/api/v1/n/{slug}/...`, and inbound
`/hooks/{slug}/{name}` route, tripping open after `NOTEROOT_BREAKER_THRESHOLD`
consecutive 5xx (4xx is neutral; 2xx/3xx closes) and fast-failing with
503 + `Retry-After` until a half-open probe after `NOTEROOT_BREAKER_COOLDOWN`
succeeds — the same strikes/cooldown/half-open shape as the per-plugin and
per-integration breakers (§9), kept as a separate implementation. Notebook
create/rename/delete stay exempt so a tripped notebook is still reachable
for repair.

## 11. Backups

Per notebook: git bundle + `VACUUM INTO` (v1, local). `POST /n/{slug}/backup`
writes timestamped `<stamp>-vault.bundle` and `<stamp>-state.db` (with a
`-N` suffix if two backups land in the same second) in `.notebook/backups/`.
The run manifest (paths, SHAs, partial failures in `Errors`) is the HTTP
response body, unchanged. Partial failures (non-git vault, state.db absent)
still return 200 with the partial manifest. Scheduled backups are also shipped
to S3 when it is configured (*Offsite shipping* below, #267); there is no restic
or rclone and no extra binary. In an encrypted notebook (§12a) a backup of an unlocked notebook is
sealed (bundle and state snapshot encrypted); the scheduler's backup of a
locked one holds ciphertext commits only.

*Saved manifest* (`internal/backup/manifest.go`, #264). After sealing, the
manual backup endpoint and the scheduled sweep also save the manifest next to
the files: `backup.SaveManifest` writes `<stamp>-manifest.json` (mode 0600)
listing the names of the backup files and their sha256 values, so the hashes
describe what is on disk (ciphertext for a sealed backup). `LoadManifest`
reads one and `LatestManifest` finds the newest in a backups directory. The
manifest itself is never encrypted: enabling or disabling notebook encryption
converts the backup files in place, leaves manifest files readable, and calls
`backup.RefreshManifestFor` to update the recorded hashes of every converted
backup file. Shipping the manifest and backup files to S3 is described under
*Offsite shipping* below (#267); scheduled drills are described below (#266),
and manifest signing in the next paragraph (#265).

*Authenticated manifest* (`internal/backup/sign.go`, `internal/config/signingkey.go`,
#265). The sha256 values in a manifest only catch accidental damage: someone
who can write the backup directory can change a file and rewrite its hash. A
dedicated backup signing key closes that. Each manifest is signed with
HMAC-SHA256 using a key that is separate from the note encryption keys and from
the authentication secrets. The key comes from `NOTEROOT_BACKUP_SIGNING_KEY`
(the key text, at least 32 bytes; create one with `openssl rand -hex 32`) or
`NOTEROOT_BACKUP_SIGNING_KEY_FILE` (a path to a file holding the key, for a
secret store mount; one trailing newline is trimmed). Setting both is an
error, and a key shorter than 32 bytes is refused at startup with an error that
names the variable and never the key. The key is read from config into process
memory like the S3 secret; each use makes a private copy that is zeroed after
use. It is never logged, never written to a backup or manifest, and never
returned by an API.

Without a key, backups still run and none is refused: the manifest is written
without an HMAC and the server logs one warning per backup run (a manual backup
or a scheduled sweep).

The manifest JSON gains two optional fields:

- `keyId`: the first 8 bytes of a domain-separated sha256 of the key, in hex.
  It is never key material and tells a rotated key apart.
- `hmac`: hex HMAC-SHA256 over the canonical manifest JSON with the `hmac`
  field empty, behind a fixed domain prefix. It covers the file names, both
  sha256 hashes, `createdAt`, the errors and `keyId`.

For an encrypted notebook the manifest is signed after the files are sealed, so
the HMAC covers the ciphertext hashes. Encryption convert and decrypt rewrite
backup files and so update their manifests: a signed manifest is signed again
when the configured key is the one that signed it; otherwise (no key, or
another key) the signature is dropped and the manifest reads as
`unauthenticated` rather than as a forgery.

What it does not do: the HMAC authenticates the manifest, so an attacker who
can write the backup directory but does not hold the key cannot forge a
manifest that verifies. An attacker who holds the key can. Rotating the key
makes backups signed with the old key read as `mismatch` under the new one (the
key id differs, but the report deliberately does not reveal it); keep the old
key to verify older backups, or accept that they read as `mismatch`.

*Restore drill* (`internal/backup/drill.go`, #264). `noteroot backup-drill
<notebook-dir> [--manifest <file>] [--password-file <file>]` proves a saved
backup can be restored. It restores into a new temporary directory, removed on
every path including failure, and runs these checks in order, printing each as
pass or fail with a reason code and its timing:

- `manifest-signature` (first; runs only for a signed manifest when a key is
  configured): verifies the HMAC. See the authentication states below.
- `bundle-file`: the bundle named by the manifest exists.
- `bundle-hash`: its sha256 matches the manifest.
- `bundle-decrypt` (sealed backups only).
- `bundle-verify`: `git bundle verify`.
- `clone`: the bundle clones into the temporary directory.
- `fsck`: `git fsck --full` on the clone.
- `names` (encrypted notebook in the opaque layout only): recovers the note
  names from the sealed manifest with the key and counts them.
- `state-file`, `state-hash`, `state-decrypt` (sealed only): the same three
  steps for the state snapshot.
- `state-integrity`: SQLite `PRAGMA integrity_check`.

Failure reason codes: `file_missing`, `manifest_incomplete` (also a manifest
path that leaves the backup directory), `hash_mismatch`, `needs_key`,
`decrypt_failed`, `bundle_invalid`, `clone_failed`, `fsck_failed`,
`names_unrecoverable`, `state_invalid`, `signature_mismatch`. A failed bundle
check does not hide a state failure: the state checks still run. A
`signature_mismatch` is the exception: the drill fails at once, runs no
further checks and reveals nothing else. A forged hash in the manifest is a
`signature_mismatch`; a changed backup file under an honest manifest stays
`hash_mismatch`.

The report states how far the manifest can be trusted, one of:

- `signed`: the HMAC verifies.
- `unauthenticated`: no HMAC (an old backup, or one taken without a key). Only
  the sha256 hashes were checked. Reported, not a failure.
- `unverified`: signed, but no key is configured. Reported, not a failure; a
  warning is logged.
- `mismatch`: the HMAC does not verify (the manifest changed, the HMAC
  changed, or the key is wrong). The drill fails.

`noteroot backup-drill` prints this as its first line, `manifest: signed`,
`unauthenticated`, `unverified` or `mismatch`, and reads the key from the same
two variables as the server. Exit status is 0 when every check
passes, 1 on a failure or when the drill cannot run, 2 on a usage error.
Without `--manifest` the newest manifest in the notebook's backups is used; a
bare file name is looked up in that directory. For an encrypted notebook the
password comes from `--password-file`, else `NOTEROOT_ENCRYPTION_PASSWORD`,
else one line of stdin, and is never printed or logged; a wrong password
prints `wrong password` and exits 1. The source backup is only read (a test
hashes the directory before and after). The report and the logs hold counts,
timings and reason codes only: no note names, paths of user content,
passwords or keys (asserted by tests).

*Scheduled restore drills* (`internal/httpapi/drill_scheduler.go`, #266).
`NOTEROOT_DRILL_SCHEDULE` is a Go duration such as `168h`. Empty or `0`
disables it; an invalid or non-positive value is rejected at start, the same
way as `NOTEROOT_BACKUP_SCHEDULE`. Each interval a background goroutine runs
the restore drill above against the latest saved manifest of every notebook.
It never blocks requests, sweeps never overlap, and shutdown cancels a drill
in flight without recording a failure. Bounds:

- 15 minutes per notebook; going over fails with reason `timeout`.
- A backup whose bundle plus state files exceed 2 GiB is skipped with reason
  `too_large`. A restore needs a few times that size free in the temporary
  directory, which is removed afterwards.

The result per notebook is kept in memory only, so a restart shows `not_run`
until the next run. Fields: `at`, `status`, `reason`, `backup` (the manifest
file name), `auth` (`signed`, `unauthenticated`, `unverified` or `mismatch`),
`checks`, `failed`, `files`, `millis`. Statuses:

- `pass`: every check passed.
- `fail`: the reason is the first failing check's reason code, or
  `manifest_unreadable`, `timeout` or `drill_error`. Logged at ERROR.
- `skipped`: reason `notebook_locked` (an encrypted notebook that is locked;
  no password is stored, so the drill runs once it is unlocked) or
  `too_large`.
- `no_backup`: reason `no_saved_backup`, no saved manifest exists yet. It is
  never a pass. Logged at WARN.
- `not_run`: no drill has finished since the server started.

Read surfaces: `GET /n/{slug}/backup/drill` (session auth) and
`GET /api/v1/n/{slug}/backup/drill` (bearer scope `backup:read`) return the
last result of that notebook, `not_run` before the first run. `GET /readyz`
gains a `restore_drill` object (`status`, `reason`, `at`) only when the
schedule is set; it reports the worst status across notebooks and names no
notebook. Logs carry the notebook slug, status, reason, counts and timings
only.

*Offsite drill* (`internal/backup/offsite_drill.go`, #272). `POST
/n/{slug}/backup/drill?source=offsite` (and the bearer route, scope
`backup:write`) drills the copy in the object store; `source=local` is the
default. Errors: `400` bad source, `409` S3 not configured or a drill already
running, `423` locked encrypted notebook. The result is kept as the notebook's
last drill and carries `source` (`local` or `offsite`). With S3 configured the
scheduled sweep alternates per notebook: local, offsite, local, so both copies
get exercised (the ticket's open question 1, not yet answered by the owner);
without S3 it is always local. The drill is read only (list, head, get): the
store is opened with `objstore.ResolveOptions.ReadOnly` (`openOffsiteReadOnly`),
so it never creates the store marker nor remembers a store id. No remembered
store id and no marker: `no_backup` / `no_offsite_backup`; a remembered store id
whose marker is gone, a changed store or a refused check: `fail` with the usual
code (`marker_missing`, `store_mismatch`, ...). A gate (one at a time) keeps a
shipment and an offsite drill from overlapping: the drill waits for a running
shipment (the manifest is written last, so a drill in between would see an
unfinished backup) and the shipment waits for a running drill. A drill waiting
longer than its timeout (15 minutes by default) ends as `fail` / `timeout`; a
shipment is reported failed with `canceled` only if the sweep is cancelled. On
demand, the response write deadline is extended to the drill timeout plus one
minute (the drill runs synchronously); a client that disconnects cancels the
drill and its result is not recorded; for large backups prefer the scheduled
variant, since proxies may time out. It takes the newest backup under the notebook's own prefix, complete or not,
fetches manifest, bundle and state into a new temporary directory (removed on
every path, including failure and cancel), checks the manifest signature and
hashes, then runs the local checks (bundle verify, clone, fsck, state
integrity, recovered names for an encrypted notebook with the unlocked key; the
copy stays ciphertext as stored). Manifest names must be files of the same
backup stamp under that prefix; a manifest over 1 MiB is refused. The byte
limit (fixed at 2 GiB, not configurable) is enforced while
downloading, by bytes written across bundle and state together, whatever size
the remote reports; a backup over it is `skipped` / `too_large` and the
temporary files are removed.
Added reasons: `no_offsite_backup` (`no_backup`), `offsite_manifest_missing`
(incomplete shipment, never a pass; a shipment in progress looks the same until
its manifest, written last, appears), `offsite_object_missing`, `remote_error`,
`access_denied`; a refused store start check keeps its own code
(`store_mismatch` and so on). Output and logs hold reason classes, counts and
timings only, never keys, URLs, endpoints, bucket names or credentials.

*Notes in the object store* (`internal/httpapi/notes_remote.go`, #251). Opt-in
by `NOTEROOT_S3_NOTES` (server config `S3Notes`, off by default; refused at
start without the `NOTEROOT_S3_*` settings; owner proposal on #251,
confirmation pending). With it, every note write (PUT note, plugin note
write, tar import, archive import; dry runs excluded) goes to the object store
first, at `<store id>/<notebook slug>/vault/<note path>` (plain notebook) or
the opaque id key, and only then changes the local file; the local vault is
the cache. Without it S3 holds attachments and offsite backups only and no
note causes an object store call. The start check (`objstore.Resolve`, #228)
runs at the first note write; the store id is the data directory file
`s3-store-id`, shared with offsite backups. A refusal answers 423 with code
`store_mismatch`, `marker_missing`, `marker_corrupt` or `marker_unsupported`
and writes nothing; unavailable is 503, timeout 504, access denied 502, with
no endpoint or key in the response. A refusal is not cached. Start check errors
that are not a refusal (for example an unreadable remembered store id) answer
503, 504 or 502 like any storage failure; the check is bounded by the default
write timeout. Trash goes through the store too (#247; `TrashObject` and
`TrashRecord` in `internal/objstore/keys.go`, `internal/vault/trash.go`,
`trash_opaque.go`, `remote.go`). Trashing a note (DELETE note, DELETE folder)
stores the entry at `<store id>/<notebook>/trash/<name>` (plain: the flattened
note path, percent-encoded; opaque: the note id) and its record at the same key
plus `.json`, removes the note's vault object, and only then moves the local
file. Only opaque notebooks upload sealed ciphertext with opaque names; in an
encrypted notebook with visible names the entry file is sealed but its JSON
record and the key carry the note path; plain notebooks upload the file and
record as plain text (the path is in the key, as for vault objects). A failure
before the vault object is removed leaves the note and every local file as
before (503, 504 or 502), but the store may keep the new trash entry next to
the still present vault object (a retry overwrites it); a folder move that
fails partway leaves the notes already moved in the trash (answered with an
error; a retry continues). Entries trashed twice in one second are named
`name-1.md` (counter before the extension); entries named by older versions
(`name.md-1`) stay listed and removable. Permanent delete, empty trash, trash
folder delete and the retention purge remove the record then the object first;
a store failure keeps the local entry and is reported, the next try finishes
it, and a trash folder delete that fails partway answers the storage error, not
200. Restore (single and folder): vault object put first, local restore next,
then the trash entry is removed from the store; if that last removal fails the
note is restored and a stale trash entry stays in the store (logged at WARN)
until the next purge or the reconcile pass (#275). In the opaque layout a kill between the re-sealed header put and the name index save of a rename leaves the store header name ahead of the index; the sealed header is the source of truth, so the reconcile pass first renames the index entry to the header's name (#300, ADR 0007). Known limit: writes and renames hold a per path lock across the store call. The locks are kept per notebook (64 per vault root, #273), so a hung store delays only writes and renames in the same notebook whose path hashes to the same lock, for at most the per call timeout (30 s default), never other notebooks. The retention sweep checks local entries first and does not touch
the store when nothing is due. Drafts stay local (`.notebook/drafts`) and are not stored in
the object store (owner decision on #227 and #247; may be revisited if drafts gain a caller). Reads and cold cache (#248; `internal/vault/hydrate.go`, `remote.go`, `internal/httpapi/notes_remote.go`): the vault directory is a cache of the object store. A warm cache never contacts the store (it is resolved lazily, so not even the start check runs). A note missing locally is fetched once from its key and cached (atomic write); a second read makes no request. A sealed file that cannot be decoded is refetched once and never served wrong; an equally damaged store copy is reported as the error. A note the store lacks is 404; a cold note with an unreachable store is 503, 504 or 502; a warm notebook reads fine while the store is down. When the notebook cache is not marked complete (a fresh disk, or the first start after the opt-in; the marker is written once a listing finishes), the first tree request (and the server at start, in the background) lists the notebook vault prefix with pagination and fetches the missing objects into place (Hydrate), the trash too (entries and records). A failure is returned as 503, 504 or 502, never as an empty notebook, and the next request tries again; files already present are never refetched. Opaque notebooks: objects come back under their ids and an empty manifest marks the layout; the name index is rebuilt from the sealed headers when the notebook is unlocked. The search index and the derived parts of state.db rebuild from the hydrated notes through the usual paths. Keys that do not map to a safe vault path are skipped and counted (Rejected). The cache is unbounded, with no eviction (open question 2 on #227, applied as the default). Rename and move (#274, part of #249): a plain notebook rename puts the new object under the new key first, then renames locally, then deletes the old key. A failed put changes nothing; a failed local rename drops the new key; a failed delete of the old key is logged at WARN ("stale object after rename") and not returned (the reconcile pass of #275 removes it). A folder rename does the same for every note: the cache is warmed first, each file is copied, all new objects are dropped on any failure, and the old ones are removed after the local rename. A single note rename also fills a cache that is not marked complete first (as the folder rename does), so a name taken only in the store is a conflict (409); a cache marked complete is trusted and makes no store request. A note present only in the store is fetched before its rename. Opaque layout: ids do not change so no object moves, but each renamed note's sealed header is re-sealed with the new name and put to the store before the name index saves; a failure restores the previous object. A store failure answers 503, 504 or 502 and the note or folder stays where it was. Reconcile (#275, part of #249; `internal/vault/reconcile.go`, `internal/httpapi/reconcile.go`): removes objects the cache no longer references (leftovers of failed deletes, renames, restores and conversions). It runs at start after the cache fill and on demand (`POST /n/{slug}/storage/reconcile`), and needs a complete cache (both completion markers), else it answers 409 (`ErrCacheIncomplete`). An object is referenced when the cache holds the file it stands for (note, sealed id file, trash entry or its record) and is never touched. An unreferenced object is removed only when a referenced local file holds exactly its bytes (the renamed note, the trashed copy, the restored note); otherwise it is kept and counted as kept, because a file removed from the cache outside the server must not take the only copy. In an opaque notebook an object keyed by a note name (plaintext left by a conversion) is removed when the name index knows the note and kept otherwise; a locked opaque notebook is not judged. Trash entries: the record is removed before the object. Each vault object is judged again under the write lock of its path right before its delete (still unreferenced, copy read again); a trash entry is rechecked (not back in the local trash, copy read again) before removal. An object younger than the grace period (`vault.DefaultReconcileGrace`, 10 minutes) is never judged and is counted as recent, because a write, rename, trash move or restore puts its object before the local file changes; leftovers of a failed delete are therefore removed by a run at least ten minutes later (next start or on demand). An object with no known age counts as young. Keys that map to no vault path are left alone. The deletes are independent, so a kill part way is finished by the next run; the pass is idempotent. A failed delete is counted and retried next run. A restore that failed locally after the store put leaves the note in the local trash; the pass removes the vault object the restore put (the local trash entry stays) and a retry of the restore puts it again. It logs counts only (referenced, deleted, kept, recent, failed); the route answer has the same fields. Not covered: state.db content that cannot be derived from notes, the notebook list and platform.db (#230, backups), cache eviction, drafts (kept local by decision). Conversion (#276, part of #249; `internal/crypt` `ConvertFileHook`, `internal/vault/convert_opaque.go`, `trash_convert.go`, `internal/notebooks/convert.go`): with the opt-in an encryption conversion (enable, decrypt, hide names) keeps the store in step. Before it lists what to convert, a conversion with the store first fills a cache that is not marked complete (vault and trash, as the start fill does), so a note only the store holds is converted and its plaintext object does not stay; this step pauses and retries like any store call. In place conversions (visible names, trash objects, plain vault Convert) put the converted bytes at the same key before the local file is replaced. Opaque encrypt: the sealed id object is put before the id file appears, and the name keyed plaintext object is removed after the manifest is saved and the plain file removed (Flush); opaque decrypt: the plain named object is put first and the id keyed object removed after the flush. Trash entries moving between plain and opaque names: the new entry (object and record) is put, then the old entry removed; a failure keeps both local forms and the retry finds the twin. At the end of a run (Finish) one listing removes leftovers a killed run could not remove: id objects the index does not know, and name keyed objects of notes the index knows that have no plain file; objects of notes still to convert are never touched. Every store call of the run pauses and retries after a pause (1, 2, 4 up to 30 seconds) and progress reports `paused`. An outage (unavailable) pauses without a ceiling and ends when the store returns or the server stops; a store that times out ten times in a row on one step stops the run with that error (job `failed`, resume continues); the owner can stop it with the cancel route (#278: POST encryption/cancel, job state canceled, resumable). A refusal (access denied, bad key) is not waited for and fails the run with the path. `job.paused` is cleared when the job ends in any state. A killed run is resumed by the existing pending marker and ends with the store holding exactly one object per note. A decrypt killed part way and resumed finishes the notes it had already decrypted (the sealed copy is still the source), so no sealed object stays in the store or on disk; a retry after a failed manifest flush does not decrypt twice. Logs: pause WARN lines carry notebook, direction, attempt and reason only; resume logs the pause length; a stop while paused is logged. Not covered: resources blobs (already outside the conversion for remote stores), git history.

Notebook rename and delete (#279, #280, part of #249; `internal/objstore/move.go`, `internal/httpapi/notes_remote.go`; opt-in `NOTEROOT_S3_NOTES` only, without it no notebook route makes a store call). All notebooks of one app share one bucket; each has its own prefix, the store id then the slug, and rename or delete of one notebook never touches another notebook's prefix. Rename (PATCH notebook): every object under the old prefix (vault, trash, blobs, git, backups) is first copied to the new slug prefix (`objstore.StartMove`; there is no server side copy, so each object is read and written), then the registry renames the directory, then the originals are removed (`Move.Finish`). A store failure before the local rename changes nothing: the copies are dropped, the answer is 503, 504 or 502 (or the usual 423 refusal) and the notebook stays under the old slug. Objects already at the new prefix that the source has no counterpart for refuse with 409 (the object store already holds data under that name); leftovers of a killed earlier run with the same relative keys are overwritten, so a retry resumes. Finish copies an original again only when its copy is missing (not found) or older than it (a write made during the move) and keeps a target object that is newer. Any other Head error leaves the original in place and logs ERROR ("objects could not be carried over and stay under the old prefix", with the count, no keys): the original may be the only copy, and there is no automatic cleanup for that prefix. A failed delete of an old object is logged at WARN ("notebook rename: old objects remain in the object store", with the count left, no keys) and not returned, but the old prefix is recorded in `store-cleanup.json` in the data directory (`internal/httpapi/store_cleanup.go`). That list is retried at server start (before the cache fill) and before any notebook is created, renamed or deleted with the opt-in; if the cleanup fails the operation is refused with 503, 504 or 502, so a slug is never reused over leftovers. A prefix whose notebook is registered again is dropped from the list untouched (live data is never cleaned). The list is only ever applied to the whole prefix of one notebook slug under the store id (store id, slug, trailing slash); any other entry (a sub prefix, the store root, the `archived_notebooks` area, another store id) is dropped with a WARN and never deleted. A damaged file is set aside as `store-cleanup.json.damaged` and a new list starts; the file is written with an fsync before the rename. A rename to the same slug makes no store call. Delete: the local directory is archived as before (name `slug-unixtime`). With the opt-in the notebook's objects first move to the archive prefix: store id, the reserved segment `archived_notebooks` (slugs have no underscore, so it never collides), then `slug-unixtime`, the same name as the local archive (`Registry.DeleteAt` gives the caller the stamp). The archive prefix must be empty (`StartMove` with `requireEmpty`), so two deletes of the same slug in one second never overwrite an archive: the second answers 409 and the notebook stays (retry a second later). Nothing is erased, and a notebook created later with the same slug starts empty. Failure rules are those of rename (the notebook stays). Restoring an archived notebook is a manual operator step (rename the local archive back and move the prefix back); there is no route yet. Hydrate and reconcile only walk registered notebooks, so the archive prefix is never listed by them. Accepted limits: no lock covers the window of a move. (a) A note deleted or trashed while the copy runs comes back at the new prefix and is removed by the reconcile pass (older than the grace, unreferenced locally). (b) A request that resolved the old slug just before the local rename may still write one object to the old prefix after Finish listed it; it stays as an orphan under an unused prefix. Finish runs inside the request.

Built: the startup probe (#236, see below), the read-only switch
and banner (#231, see below).

*Offsite shipping* (`internal/backup/offsite.go`, `internal/httpapi/offsite.go`,
#267, parent #46). When S3 is configured (the existing `NOTEROOT_S3_*`
settings; no new setting), the scheduled sweep (`NOTEROOT_BACKUP_SCHEDULE`)
ships each notebook's new backup to the bucket. A manual `POST
/n/{slug}/backup` is not shipped; only the scheduled sweep ships. The
earlier behaviour, uploading files under one shared `backups/` key prefix for
all notebooks without verification, is removed. Objects that older versions
already uploaded under that prefix are never read, changed or deleted by the
current code; an operator who wants them gone removes them by hand.

- *Keys.* `<store id>/<notebook slug>/backups/<name>` from the S3 key scheme
  (§12b): `Keyspace.BackupPrefix` and `Keyspace.Backup(name)`. The names are
  `<stamp>-manifest.json`, `<stamp>-vault.bundle` and `<stamp>-state.db`, with
  the stamp such as `20260301T100000Z` (and a dash plus a number for a second
  backup in the same second).
- *Store identity.* At the first shipment the server runs the store start
  check of #228 (`objstore.Resolve`, §12b). With no marker and no remembered id
  it creates the marker object at the root key `.noteroot-store` once and
  remembers the store id in the file `s3-store-id` in the data directory (mode
  0600). The note storage wiring (#251) must read the same file. A marker that
  does not match the remembered id (`store_mismatch`), a remembered id whose
  marker is gone (`marker_missing`), and a corrupt or unsupported marker
  (`marker_corrupt`, `marker_unsupported`) are refused: nothing is written and
  the status is `failed` with that reason code.
- *Upload and verification.* For each backup the bundle, the state snapshot
  and, last, the manifest are written exactly as they sit on disk, so an
  encrypted notebook's backup leaves as ciphertext. Each remote object is read
  back and its sha256 is compared with the hash in the manifest (the manifest
  object is compared with the local manifest file). A backup exists offsite
  only when its manifest object does. A locked encrypted notebook's backup is
  not sealed and is skipped, with status `skipped` and reason `not_sealed`.
- *Retries and failure.* Each file is tried up to 3 times, waiting 2 seconds
  and then 4 seconds. A retry follows `unavailable`, `timeout` or a read back
  that does not match; it does not follow `access_denied` or `bad_key`, and a
  cancelled context stops at once. After the last try the status is `failed`
  with a reason code (`unavailable`, `timeout`, `access_denied`,
  `remote_mismatch`, `bad_key`, `store_mismatch`, `marker_missing`,
  `marker_corrupt`, `marker_unsupported` or `manifest_not_saved`), an ERROR is
  logged and nothing is pruned. The local backup is unaffected, and a failed
  shipment is never silently skipped.
- *Retention.* After a successful, verified upload the notebook's remote
  backups are pruned (the owner's decision; the assumptions are flagged on
  the ticket). Kept: the newest backup of each of the last 7 calendar days
  (UTC) that have a backup, and the newest backup of each of the last 4
  calendar weeks (ISO weeks, Monday first) that have a backup. A backup that
  is both counts once. Everything else under this notebook's backup prefix
  that is named like a backup object is removed, manifest object first. An
  incomplete older backup (files without a manifest, such as an upload that
  died) is removed as a leftover. Objects not named like backup objects,
  other notebooks, other stores, note data and anything outside this
  notebook's backup prefix are never touched.
- *Prune failure.* A failed list or delete is logged at WARN and shown as
  `prune_failed` on the status. It never fails the upload; the next
  successful upload prunes what was left.
- *Status.* `GET /n/{slug}/backup/offsite` (session) and `GET
  /api/v1/n/{slug}/backup/offsite` (bearer scope `backup:read`) return the
  last scheduled shipment of the notebook, held in memory only: `at`,
  `status` (`ok`, `failed`, `skipped` or `not_run`), `reason`, `backup` (the
  manifest file name), `files`, `retries`, `kept`, `pruned` and `prune_failed`.
  It reads `not_run` until the first shipment after a start, and when S3 is
  off. Fields are in [api.md](api.md).
- *Logs.* Reason classes only: never the remote error text, URL, signature,
  credential, bucket or key.

Not done: restoring a backup from S3 into a notebook (the drill can check the
offsite copy, see below), a status in `/readyz`, and shipping of manual backups.

## 12. Import/export

`GET /n/{slug}/export` streams a tar.gz of all vault `.md` files and
`notebook.toml`. `POST /n/{slug}/import` accepts raw gzip or multipart
`file` field. Staged: all entries validated before any writes. Per-item
isolation: one bad entry (bad path, non-.md, escaping vault) is recorded as
`"error"` without aborting others. Idempotent by SHA-256: identical content
returns `"skipped"`. `?dry_run=true` classifies without writing. Exporting an
unlocked encrypted notebook (§12a) yields plaintext; a locked one aborts.
Importing an archive's git bundle into an encrypted notebook skips the history.

**Foreign archive import** (#140) — `POST /n/{slug}/import/archive` imports
notes and attachments from `.zip`/`.tar`/`.tar.gz` (RAR and 7z readers exist but are switched off via `DisabledFormats`) files that are
not noteroot exports. `internal/archiveimport/extract.go` extracts safely into
a scratch dir (limits 10000 entries / 50 MiB per entry / 2 GiB total; rejects
path traversal, absolute paths, duplicates and password-protected archives;
ignores symlinks and `__MACOSX`/`.DS_Store`) using `archive/zip`,
`archive/tar`, `github.com/bodgit/sevenzip` and
`github.com/nwaples/rardecode/v2`. `plan.go` detects notes
(`.md .markdown .txt .html .htm`), prefixes non-markdown ones with
`# <file title>`, and extracts/rewrites attachment references (markdown
links/images, `<img src>`), resolving relative to the note, then the archive
root, then by file name anywhere. `internal/httpapi/archive_import.go` runs the
plan: attachments go through the resource pipeline (policy, quota, dedup,
journal), existing notes are never overwritten (` (2)` suffix), unresolvable
links stay as written, and `dry_run=true` previews. Attachment metadata
(#191): `resources.json`, when present, supplies each attachment's original
filename and MIME; otherwise filename = member name and MIME falls back
manifest → extension → `http.DetectContentType` → `application/octet-stream`.
The manifest is only a hint (malformed ones are ignored; policy and the SVG
rejection still apply). Note links are rewritten to the new
`/n/<slug>/resources/<sha>`. Log events (all prefixed
`import archive:`): `start`, `rejected`, `no notes`, `note failed`,
`attachment skipped`, `attachment stored` (filename, mime, size),
`attachment type unknown` (Warn), `link rewritten`, `manifest loaded` /
`manifest ignored`, `store failed`, `journal commit failed`, `done` (with
`links_rewritten`).
Client side: `lib/transfer.js` (`isForeignArchive`, `looksLikeNoterootExport`,
`archiveEntries`, `describeArchiveImport`), `lib/notes-api.js`
`importForeignArchive`, and the `importForeignArchive` dialog in `app.js`
(preview, then confirm; a `.tar.gz` that is not a noteroot export falls back
to it). The sidebar's **Import file…**, Settings → Import and drag-and-drop
share one `importFiles` pipeline; `lib/transfer.js` provides `IMPORT_ACCEPT`,
`classifyImport` and `describeImportFiles`. Unsupported files, no open
notebook and failed imports always toast and log to the console with an
`[import]` prefix; an archive import before the tree has loaded loads it
first. See [api.md](api.md).

**Zip download of notes** (#190) — `GET /n/{slug}/export/selection`
(`exportSelection` in `internal/httpapi/importexport.go`, path mapping in
`export_paths.go`). With `attachments=1` every referenced resource is written
at the path its note links to (site-absolute `/n/<slug>/resources/<sha>` →
entry `n/<slug>/resources/<sha>`; relative links resolve against the note's
folder; query/fragment dropped, percent-escapes decoded; one entry per
distinct path), so notes are exported unchanged. Traversal and note
collisions are rejected at Warn. `resources.json` is still included. Log
events (`selection export:`): `start`, `resource added`, `resource path
rejected`, `resource path collides with a note`, `done` (fields `notebook`,
`request_id`, counts).

## 12a. Encryption at rest

Optional, per notebook (#93, [ADR 0004](adr/0004-encryption-at-rest.md)).
Not the content lock (`internal/state/contentlock.go`), which is a UI-only
gate and leaves the bytes plaintext.

*Packages.* `internal/crypt` holds the file format, the argon2id key
derivation, the key check and the in-memory keyring (`crypt.Keys`).
`internal/vault` (`crypt.go`) and `internal/resources` (`LocalStore`) call it
on their read and write paths. `internal/notebooks` owns the manifest table,
conversion (`convert.go`), enable/unlock (`encryption.go`) and offline decrypt
(`decrypt.go`). `internal/httpapi/encryption.go` is the HTTP surface.
Frontend: `web/lib/encryption.js`, `web/lib/notes-api.js`, Settings →
Encryption (`#set-encryption`).

*File format.* `NRENC\0` magic, version byte `1` (`2` since ADR 0006), a 16-byte nonce prefix,
then 64 KiB plaintext chunks sealed with XChaCha20-Poly1305. Nonce = prefix ||
chunk counter; AAD = header plus a final-chunk flag, so reorder, truncation
and cross-file moves fail authentication.

*Key.* argon2id from the notebook password (defaults t=3, 64 MiB, 4 threads,
16-byte salt; `MinPasswordLen` 8). `notebook.toml` gains an `[encryption]`
table: `enabled`, `pending` (`"encrypt"`/`"decrypt"` while a run is
unfinished), `salt`, `kdf_time`, `kdf_memory_kib`, `kdf_threads` and
`key_check` (base64 HMAC-SHA256), which separates a wrong password from
corruption. Neither password nor key is on disk. The keyring is keyed by
vault root and resources root and lives in memory only; a restart locks every
notebook.

*Transparent layer.* `vault.Vault` and `resources.LocalStore` seal on write and
open on read when their root is in the keyring; otherwise they return
`crypt.ErrLocked` (HTTP 423, code `encryption_locked`). Covered: vault notes,
trash notes (`.md`), resource blobs. Plaintext files inside an enabled
notebook stay readable, so an interrupted conversion loses nothing. The
resource sha is that of the plaintext, so dedup is unchanged. S3-backed blobs
are not converted.

*Conversion.* `crypt.ConvertFile` rewrites one file atomically (temp, fsync,
rename; mode and mtime kept; idempotent). `notebooks.ConvertNotebook` repeats
passes until a pass changes nothing (max 5), honours cancel (server shutdown)
and resume, and reports failure as `stopped at <relative path>: <reason>`.
The manifest `pending` marker survives a restart; `POST .../resume` finishes
the run. Non-GET requests to the notebook are refused with 423 +
`Retry-After` while it converts and while an encrypted notebook is locked, on
`/n/`, `/api/v1/n/` and `/hooks/`. Search answers 423 while locked; note diff
answers 409 for encrypted notebooks; reference scans and export abort when
locked rather than returning empty results. Routes: see [api.md](api.md).
Unlock is throttled to 5 failures per minute (429, `Retry-After: 60`).

*Offline recovery.* `noteroot decrypt <notebook-dir> --out <dir>
[--password-file f]` (password also from `$NOTEROOT_ENCRYPTION_PASSWORD` or
one line on stdin) writes a decrypted copy of `vault/`, `trash/`,
`resources/`, `backups/` and `history/` without the server and without touching the source; it refuses
a non-empty output directory or one inside the notebook.

*Logging.* Info: `encryption enable started`, `encryption disable started`,
`encryption resume started`, `encryption conversion finished`, `encryption
cancel requested` and `encryption conversion canceled` (#278; notebook slug,
direction, duration and request id only), `notebook
unlocked`, `notebook locked`. Warn: `encryption unlock rejected`, `encryption
unlock throttled`. Error: `encryption conversion failed`, `encryption enable
failed`, … Debug: each pass and each refused write. Fields: `notebook`,
`request_id`, `direction`, `files_changed`, `duration_ms`. Passwords and keys
are never logged (asserted by tests). Audit events: `encryption.enabled`,
`encryption.disabled`, `encryption.canceled`.

*Git history.* `internal/notebooks/history.go` and `internal/git/history.go`.
After conversion the old history is bundled (`git bundle --all`), written
encrypted to `.notebook/history/pre-encryption.bundle` (0600, temp file read
back through the decryptor and hash-checked before rename); then `vault/.git`
is removed and a fresh repository gets one commit (`noteroot: history before
encryption archived`) of the encrypted files. Resumable and idempotent; a
failed archive leaves the old repository intact (job error `could not move
the git history; resume to retry`). The autocommit flusher is closed around
the swap and git runs with `GIT_CEILING_DIRECTORIES`. Decrypt writes the
archive back as a plain bundle at the same path. Later commits hold
ciphertext, so note diff stays 409. Converting an older encrypted notebook to
the opaque layout (`POST .../encryption/hide-names`, #218) repeats the swap:
the current history, whose trees list the old plain names, is archived
encrypted to `.notebook/history/pre-opaque-layout.bundle` and the repository
restarts with the commit `noteroot: history before names were hidden
archived`. `pre-encryption.bundle` is never overwritten, and decrypt restores
both archives as plain bundles.

*Search index.* `internal/index/volatile.go`, wired from
`notebooks/encryption.go`: an encrypted notebook's `index.db` is never written;
a shared in-memory SQLite is rebuilt lazily by the next search or update after
unlock, dropped on lock, deleted from disk on enable and at startup, and
switched back to disk on decrypt. `state.db` is not encrypted as a file; it holds only
metadata (content-lock hashes and salts, identity map; paths and upload
filenames sealed by `crypt.PathCodec`, `nrn1:` prefix), no note text.

*Transform cache and downloads.* `internal/httpapi/transform.go`: thumbnails
and posters of an encrypted notebook are stored as ciphertext, plaintext
leftovers are never served, and the cache directory is wiped on enable and on
lock. ffmpeg sources are materialised only under `/dev/shm`; with none, images
serve the original and posters answer 503. Attachment downloads are served
from memory (no temp file) with Range support; while locked, attachment and
thumbnail GETs answer 423 `encryption_locked`.

*Backups and staged transfers.* Enable converts existing files under
`.notebook/backups`; `backup.Seal` encrypts new bundles and state snapshots of
an unlocked encrypted notebook and refreshes the manifest sha256 values to the
ciphertext hashes (so an offsite shipment, §11, leaves as ciphertext). Enable and disable
convert backup files in place but leave `<stamp>-manifest.json` readable,
updating its hashes through `backup.RefreshManifestFor` (§11). Manual backup of a locked
notebook answers 423; the scheduler still runs, producing a bundle of
ciphertext commits and a plain metadata snapshot. Decrypt converts backups
back. `.notebook/transfers` (chunked uploads, import data, built exports) is
wiped on enable and on lock.

*Opaque names (ADR 0006).* An encrypted notebook stores notes as
`vault/<ab>/<id>` (random 128-bit hex id, no extension, no folders); the
encrypted manifest `vault/.nr-manifest` is a cache rebuilt from each file's
sealed header (format v2: sealed meta with original path and mtime, content
padded to power-of-two buckets, whole MiB above 1 MiB; v1 stays readable).
Trash entries are `trash/<id>` with a sealed `<id>.json`. Attachment blobs
keep their ids, get a normalized disk mtime, and the GC reads the sealed
upload time (locked or unreadable blobs are never swept). `state.db` paths
and upload names are sealed with `crypt.PathCodec` (`state.OpenFor`), and
converted on enable and decrypt followed by `VACUUM`. The audit log has event
and notebook only, log lines print `<redacted>` for note paths, commit
messages carry action and actor only, and note history follows the id file.
A locked notebook lists nothing (tree answers 423). Enable converts
crash-safely (copy, save manifest, remove the plain copy; orphans swept);
decrypt restores names, folders and mtimes, and `noteroot decrypt` does so
from the headers without the manifest (duplicates become
`<name>.conflict-<id8>`). Exports and reference scans use
`vault.WalkNotes`/`ReadNote`, which see both layouts. The per-folder
emoji/color preferences file (`.notebook/folder-prefs.json`, `internal/folderprefs`)
names folders, so in an encrypted notebook it is sealed with the notebook
key: a locked notebook answers 423 for it, never an empty list; enable seals
an existing file and decrypt restores it (found by the #211 sweep). The saved-search
collections file (`.notebook/collections.json`, `internal/collections`, #259) is
sealed the same way, because names and queries can hold note words: locked
means 423, never an empty list. Plugin KV
values and integration config can hold whatever a plugin or integration
stores, including paths; that is out of scope, as is the offline cache of an
unlocked browser (see the [threat model](threat-model.md), browser data at rest). The name-leak sweep that guards all this is described in
[testing](testing.md).

*Still visible / limits.* The number of notes, bucketed sizes, coarse
write and commit timing, equal names being visibly equal inside `state.db`;
plugin and integration config and `platform.db` (webhook secrets). Notebooks
encrypted before ADR 0006 keep plain names until converted on request
(#218, `hide-names`; status `namesHidden`); the manifest is rewritten in full on each create and rename. While
unlocked, plaintext and the key are in
server memory (the in-memory index is freed, not zeroed, on lock). The
browser's offline cache is purged on enable and on lock, but an unlocked
session caches notes. Exporting an unlocked notebook yields plaintext by the
user's choice. S3-backend blobs are not converted (use S3 SSE). Freed blocks of
deleted plaintext files are not securely wiped. A forgotten password is
unrecoverable; there is no key rotation or password change.

*Tests.* Go unit, component and integration tests in `crypt`, `vault`,
`resources`, `notebooks`, `httpapi`, `git`, `index`, `backup` and `cmd/noteroot`
(history fault injection uses a fake git on PATH;
`TestEncryption_noPlaintextAnywhereInTheNotebookAfterEnable` plants a marker in
a note, attachment, git history, search index, backup, cached thumbnail and
staged data, enables encryption and asserts no file or git object contains
it); jest unit tests in
`web/__tests__/unit/encryption.test.js`.

## 12b. Planned: S3 as durable store

Design only, not implemented yet (except that scheduled backups ship offsite
with this key scheme and marker, #267, §11): S3 becomes the durable source of truth and
the local disk a disposable cache (write-through, read-only when S3 fails, git
history shipped as bundles, store identity marker). See
[ADR 0007](adr/0007-s3-durable-store-local-cache.md) (#225); implementation
in #226-#233. Today only attachment blobs can be S3-backed (§6).

Changing the location (#252): `internal/objstore/change.go` (`Inspect`,
`StartFresh`, `Attach`), `internal/storecfg` (pending and active location files)
and `internal/httpapi/storage_change.go`. A check reads only; a confirmed choice
is queued and applied by `config.Load` at the next start. The old location is
never modified. See `docs/api.md`.

Migrating the store (#253): `internal/storemigrate` (`BuildPlan`, `Start`,
`Run`: resumable copy with per-object read-back sha256 verification, a
reconcile pass, the destination marker last, then the pending change),
`storecfg.Migration` (`s3-migration.json`) and
`internal/httpapi/storage_migrate.go` (the `migrationGuard` middleware that
answers 423 to writes, resume at start in `initMigration`, cancel through the
change route's `DELETE`). The source is only read. See `docs/api.md` and
ADR 0007.

**Object-store interface (#226, `internal/objstore`).** `objstore.Store` is the
portable S3 subset: `Put` (atomic, exact size), `Get`, `Head`, `Delete`
(missing is not an error) and a paged `List(prefix, token, limit)`. Keys are
slash separated with no empty, `.` or `..` segment (`ErrBadKey`). Backends:
`FS` (local files), `Mem` (tests) and `s3.Store` (`internal/objstore/s3`,
built with `s3.New(*resources.S3Store)`: the stdlib SigV4 client of
`resources.S3Store`; path-style or virtual-host by config; only PUT, GET, HEAD,
DELETE and ListObjectsV2). The adapter is its own package so the core
`internal/objstore` does not import `internal/resources`; that keeps the vault
free to depend on objstore without an import cycle (vault -> objstore, while
resources tests import state -> vault). Errors are typed (`ErrNotFound`, `ErrAccessDenied`,
`ErrUnavailable`, `ErrTimeout`) and carry no URL, signature, credential or
response body. All backends pass one contract suite
(`internal/objstore/objstoretest`), and `FakeS3` there injects failures.

**Key scheme.** `Keyspace` builds `<store>/<notebook>/blobs/<sha>`, exposes the `VaultPrefix` and
`TrashPrefix` listing prefixes, `BackupPrefix` and
`Backup(name)` (`<store>/<notebook>/backups/<name>`, used by offsite backup
shipping, #46/#267), and reserves
`vault/<ab>/<id>`, `trash/<id>`, `git/<seq>-<head>.bundle` and `git/manifest`.
The store marker is not under `<store>`: its key is the constant
`objstore.MarkerKey` (`.noteroot-store`) at the root of the configured prefix,
because the marker holds the store id and so its key cannot contain it. Plain notebooks: percent-encoded vault
path per segment, `Keyspace.VaultPath(rel)` = vault prefix + each segment
encoded (`my note.md` -> `my%20note.md`; injective). `Scoped(store, keyspace)` refuses any key
outside the notebook's prefix (the prefix ends in a slash, so notebook `a`
never covers `a2`). `Blobs` writes only scoped keys and reads fall back to the
old bare-sha key, so deployments written before this change keep working;
nothing is written to or deleted from a legacy key (migration: #228). The
running attachment path (`resources.Store`) still uses bare keys until #227
switches it over.

**Capability probe (#232, `internal/objstore/probe.go`).**
`objstore.Probe(ctx, store, ProbeOptions{Addressing, Prefix, Timeout})` returns
`Result{Addressing, ProbedAt, Caps map[Capability]CapResult{OK, Reason}}` for
`put`, `get`, `head`, `delete`, `list-v2` (the portable subset, all must pass)
and the optional `conditional-writes`. It writes tiny objects under
`<prefix>/<random>/` and always deletes them (cleanup context survives
cancellation). Reasons are classifications (`access denied`, `unavailable`,
`timeout`, `unexpected response`), never transport error text, so no URL,
signature or credential reaches a result or log. Conditional writes pass only
if the first `PutIfAbsent` succeeds and the second is refused (412); a backend
that ignores `If-None-Match` and overwrites, or answers 501, fails.
`Result.Require(cap, feature)` returns an error wrapping `ErrCapability` naming
both: this is how a feature stays off with a clear message. No feature may rely
on versioning, conditional writes or object lock unless the probe passed, and
versioning and object lock are never used. `ConditionalPutter` (`PutIfAbsent`)
is optional, implemented by `s3.Store` (signed `If-None-Match: *` via
`resources.S3Store.PutObjectIfAbsent`) and `Mem`; new errors `ErrExists`,
`ErrUnsupported`, `ErrCapability`. The result records the configured
addressing style (path or virtual-host) and the probe uses it, so a wrong
style shows as failed capabilities; it is not auto-detected. Logs: INFO
`objstore probe finished`, WARN per missing capability, DEBUG per ok one.
**Not wired yet:** running the probe at server start and on settings save
needs the S3 store built for durable storage, which arrives with #227
(follow-up ticket to be filed). Backend status and the MinIO fixture
(`make test-minio`, not yet run): [storage-compatibility.md](storage-compatibility.md).

**Store identity and start check (#228 part a, `internal/objstore/marker.go`).**
`objstore.Marker{store_id, format_version, created_at}` is the object at
`MarkerKey`, written once: `store_id` is 32 hex characters (random 128 bit),
`format_version` is 1. It holds no credentials and no key material; the key
fingerprint of ADR 0007 is not part of it yet (per-notebook keys; open question
on #228, decided with attach). `objstore.Resolve(ctx, store, Identity,
ResolveOptions{Conditional, ...})` is the start check; the expected id is
remembered by `objstore.FileIdentity(path)` (mode 0600, atomic write).

- No marker and no remembered id: a new store. The marker is created once
  (`PutIfAbsent` when the probe showed conditional writes, else Get, HEAD, PUT
  and a read-back; a lost race uses the winner's marker), then the id is
  remembered.
- Marker and remembered id agree: nothing is written.
- Anything else is refused with a typed error, and nothing is written, read
  from other keys or repaired: `ErrStoreMismatch` (another store, or a marker
  but no remembered id), `ErrMarkerMissing` (id remembered, marker gone; never
  recreated), `ErrMarkerCorrupt`, `ErrMarkerUnsupported` (newer format).
- Legacy bare-sha blobs do not count as a marker and are never touched. A
  crash between creating the marker and saving the id leaves a marker without
  an id, which is refused as a mismatch.

HTTP: these refusals answer `423` with `{"error", "code"}`, `code` being
`store_mismatch`, `marker_missing`, `marker_corrupt` or `marker_unsupported`
(`storeRefusal` in `internal/httpapi/notes.go`); the response names no bucket,
endpoint or key. WARN log `storage refused` with `code` and `request_id`.
The server calls `Resolve` today only for offsite backup shipping (#267, §11),
which remembers the id in `s3-store-id` in the data directory; the note storage
wiring (#251, opt-in) reads the same file. The config-change flow is #252 (start fresh, attach) and #253 (migrate);
see "Changing the location" above.

**Vault write path (#246, `internal/vault/remote.go`).** `vault.Remote{Store,
Keys objstore.Keyspace, Timeout}` and `(*Vault).WithRemote(ctx, *Remote) *Vault`
(a nil Remote returns the same vault, so with S3 unset behaviour is unchanged).
`Vault.Write` puts the already sealed bytes to the object store before touching
local files or the manifest: opaque notes use `<store>/<nb>/vault/<ab>/<id>`
(byte-identical to the local sealed file, reveals no name); plain notebooks use
`Keyspace.VaultPath(rel)`. A failed put returns a typed error
(`ErrUnavailable`, `ErrTimeout`, `ErrAccessDenied` via `objstore.Typed`, or
`context.Canceled`) and changes nothing locally: the old version stays readable,
no manifest entry is added, and folders the write created are removed. If S3
accepted the put but the local step then fails, the object of a freshly minted
id is deleted best-effort so a retry does not duplicate. A `BaseSha` conflict
never reaches S3. The manifest `.nr-manifest` is not stored in S3 (it is a cache
rebuilt by header scan, ADR 0006/0007); the order is S3 content, then local
file, then local manifest save. HTTP (`internal/httpapi/notes.go`):
`ErrUnavailable` -> 503 `storage unavailable`, `ErrTimeout` -> 504 `storage timed
out`, `ErrAccessDenied` -> 502 `storage access denied`. Logs (vault logger): WARN
`vault: durable put failed` (reason), DEBUG `vault: durable put` (bytes), WARN
`vault: durable cleanup failed`; never the note path, key or remote error text.
The Server calls `WithRemote` only with the opt-in `NOTEROOT_S3_NOTES` (#251), once the store id
is resolved (#228); without it no note causes a store call.
Still to come: hard delete (none exists; deletion is trash, #247); convert is done in #276; rename and `RenameDir` are done in #274, read-through and rebuild from S3 (done in #248: `Lazy`, `get`, `list`, `Hydrate`).

**Write-through layer (#245, `internal/objstore/writethrough.go`).**
`WriteThrough` implements `objstore.Store` with the remote S3 store as source of
truth and a local store as cache. `NewWriteThrough(remote, cache,
WriteThroughOptions{Timeout})` bounds every remote call (default 30s,
`DefaultWriteTimeout`). `NewDurable(remote, local, opts)` returns `local`
unchanged when `remote` is nil: with S3 unset nothing is probed and behaviour is
identical to today. `Put` and `Delete` go to the remote first and the cache is
updated only after the remote accepts, so the cache is never ahead of S3. If the
cache write fails after the remote succeeded, that is a WARN, the stale cache
entry is dropped and the write still succeeds. `Get` and `Head` are served from
the cache; a miss reads through the remote and fills the cache. `List` always
reads the remote. Remote failures are typed: `ErrUnavailable`, `ErrTimeout` (the
per-call deadline) and `ErrAccessDenied`; a caller cancel passes through as
`context.Canceled`, and any untyped error becomes `ErrUnavailable` with the
original text dropped, so no URL or signature surfaces. There is no spooling or
replay of failed writes. Logs: WARN `objstore write-through <op> failed` with a
`reason` classification, DEBUG per success; keys and secrets are never logged.
Vault and trash go through the write-through layer (#246, #247) when the
notes opt-in is on. Drafts stay local by owner decision (may be revisited).

*Read-only switch (#231; `internal/objstore/health.go`, `internal/httpapi/storage_health.go`; only with `NOTEROOT_S3_NOTES`).* `objstore.WithHealth` wraps the notes store and reports every call's outcome to a `Health`. Unavailable, timeout and access denied are failures; not found and bad key are not; the caller's cancellation (`context.Canceled`) is ignored, while a request deadline that the S3 adapter maps to the timeout class counts as a store failure. `NOTEROOT_S3_FAIL_AFTER` (3) consecutive failures flip notes read-only, `NOTEROOT_S3_RECOVER_AFTER` (2) consecutive successes flip them back. While read-only a background probe (a one object listing through the same wrapper) runs when due: after `NOTEROOT_S3_PROBE_SECONDS` (5), doubling per failed call made when a probe is due, up to 5 minutes (failing reads made earlier neither postpone the probe nor double the wait), after a success due after the base; zero or negative values take the defaults. Note write routes (PUT, move, delete, trash restore/delete/purge, folder move/delete, imports, plugin note writes, notebook rename/delete) are refused before any store call with 423 `{error, code: storage_read_only}`; reads come from the cache; empty folder creation is local and not gated; also not gated: the store cleanup list run (at start and before creating a notebook) and POST on the storage reconcile route, which may answer 503, 504 or 502 and whose failures count like any call; conversion jobs keep their own pause and retry. Logs: WARN per flip, DEBUG per refused write, ERROR for a store write failing with unavailable, timeout or access denied (a cancelled request or bad path stays WARN), no endpoint, bucket or credential. Found by the #282 Playwright check: the S3 adapter's `Put`/`PutIfAbsent` returned an untyped error (`body is 0 bytes, declared N`) when the store was unreachable, so the health tracker never counted the failure and the store never went read-only; an unreachable store is now `ErrUnavailable` (only a body that really ended early stays an untyped caller error). `GET /api/v1/storage/status` reports the state without a store call.

*Git history shipping (#229; `internal/gitship`, `internal/httpapi/git_ship.go`; only with `NOTEROOT_S3_NOTES`, no new setting).* The history of HEAD's branch (other refs are not shipped) goes to `<store>/<notebook>/git/` as incremental bundles `<seq 6 digits>-<head>.bundle` plus a JSON `git/manifest` (version 1, branch, `bundles[{seq, head, base, size, sha256}]`) written last, after the bundle was uploaded and read back with its sha256. `git.Flusher.SetOnCommit` arms a 30 s debounce (one bundle holds every commit since the last head); a ship also runs at boot for every ready notebook and at the end of graceful shutdown after the autocommit flush, within a 5 s share of the shutdown deadline, split equally per notebook. A chain holds up to 20 bundles; the next ship then uploads one full bundle that replaces it, and replaced or orphan bundles are deleted only after the new manifest is in place. An upload is tried 3 times with doubling backoff from 2 s; then a background retry waits longer each time (60 s, then doubling, cap 5 min). While the store is read-only (#231) nothing is sent and local history keeps growing. Restore runs only on a repository with no commit: the notes cache is completed first, the bundles are applied in manifest order (size and sha256 checked, head must equal the manifest), then notes newer than the history are committed (actor `system`, action `restore`); a local history is never replaced. `Flusher.SetGate` holds an empty repository's first autocommit until the notebook was checked against the store, so the histories can join. Encryption or decryption replaces the repository: `<notebook>/.notebook/git-ship-rebase` is written before the rewrite, the next ship replaces the shipped history and deletes the old bundles (old plaintext history leaves the store), then removes the marker. Logs: `git history shipped`, `git history ship failed` (reason codes only), `git history restored`, `git history restore deferred`; never paths, commit messages or error text.

*Startup probe (#236; `internal/httpapi/storage_probe.go`; only with the `NOTEROOT_S3_*` settings).* At start the server runs `objstore.Probe` first, in the background (never delaying start, bounded to 20 s; the first use of the store, the marker check on the first note write or the cold start fill, waits for it to end; probes are serialized, a second waits for the running one). The objects it writes go under the bucket-root prefix `probe/<random id>/<name>`, outside the store id prefix (never colliding with a 32 hex character store id or a notebook), and are removed; a bucket policy allowing only other prefixes makes it report capabilities as missing although the app works, and without delete permission up to two small objects per probe stay, logged at WARN (`test objects could not be removed`, with the prefix) for removal by hand. A cancelled probe (client left, server stopping) is not recorded and never replaces an earlier result; an outage at start records all capabilities as failing (reason `unavailable`) until the next successful probe. It keeps the result in memory: put, get, head, delete, list-v2 and the optional conditional-writes, each pass or fail with a classified short reason (never transport error text, endpoint, bucket or key). INFO `storage capability probe passed` when all pass; WARN when one is missing or the store cannot be opened, with a one line summary such as `put=ok ... conditional-writes=FAIL(reason)`. The route to probe again (`POST /api/v1/integrations/s3/probe`) and the `s3Probe` field of `GET /api/v1/integrations/status` are in api.md. Gating: the store marker (store id) is created with a conditional write (`If-None-Match: *`) only when the recorded probe saw conditional-writes pass; with no probe or a failed one it uses the HEAD, PUT and read back path as before. This applies to the notes store and the offsite backup store; `requireCapability` returns `objstore.ErrCapability` naming the feature that stays off. Without S3 nothing is probed.

**platform.db snapshots (#230, `internal/platsnap`, `internal/httpapi/platform_snapshot.go`).** `platform.db` is per notebook and not rebuildable. A snapshot is made with `VACUUM INTO` (consistent for a live WAL db), sealed (crypt format) with a key derived by HKDF-SHA256 from `NOTEROOT_BACKUP_SIGNING_KEY` (label `noteroot platform.db snapshot v1`) and stored at `STORE/NOTEBOOK/platform/snapshot-<UTC stamp>.db`. It needs S3 and the signing key (boot warning when missing). A db whose file mtime and size (db and `-wal`) are unchanged is not shipped again. The upload is streamed, read back and sha256 verified, 3 attempts with doubling backoff from 2 s (retry only on unavailable, timeout or verify failure); pruning to `NOTEROOT_PLATFORM_SNAPSHOT_KEEP` (default 8) happens only after a verified upload and never removes the one just written, so a failed upload leaves older snapshots untouched. Schedule: `NOTEROOT_PLATFORM_SNAPSHOT_SCHEDULE` (default 1h; `0` disables schedule and shutdown snapshot). Wiring in `httpapi/server.go`: restore at boot before plugin load, the scheduler starts after the restore, a final snapshot runs at the end of `Shutdown` within the shutdown context. Restore runs only when `platform.db` is missing (never overwrites local data), takes the newest snapshot that decrypts and passes `PRAGMA integrity_check`, and skips corrupt or foreign ones with a warning. It needs the local `s3-store-id`: a wiped data dir gets `store_mismatch` with a message to attach the store first (#252); a store without marker is quiet (Info). Leftover `.platsnap-*` and `.platrestore-*` temp dirs are removed at boot. Logs carry reason codes only (`platform snapshot uploaded`/`failed`/`restored`). Rotating the signing key makes old snapshots unreadable (restore logs a hint and reports `no_valid_snapshot`): keep the old key or accept losing the secrets.

## 13–15. Security, operations, future

Strict sanitizer, CSRF enforcement, path/Origin allowlists, and
COOP/COEP headers for SharedArrayBuffer isolation (ship). Every mutation is recorded in platform.db's audit
trail (actor, action, resource, detail) — HTTP writes say who, plugin and
hook writes say which extension. A Content-Security-Policy ships on every
response (`SecurityHeaders`, `internal/httpapi/middleware.go`):
`default-src 'none'`; `script-src 'self' 'wasm-unsafe-eval'
https://cdn.jsdelivr.net`; `style-src 'self'`; `img-src 'self' data: https:
blob:`; `media-src 'self' blob:`; `connect-src 'self'` plus the configured
S3/Slink origins; `font-src 'self'`; `worker-src`, `object-src` and
`frame-src` `'self' blob:`; `frame-ancestors 'self'`; `base-uri 'self'`;
`form-action 'self'` — alongside `X-Content-Type-Options: nosniff`,
`X-Frame-Options: SAMEORIGIN` and `Referrer-Policy:
strict-origin-when-cross-origin`. `'wasm-unsafe-eval'` exists only so the
browser may compile vim.wasm (without it the Vim editor never starts); it
does not permit JavaScript `eval`, and inline scripts stay blocked.
Because `style-src` has no `'unsafe-inline'`, `web/index.html` must not carry
inline `style=` attributes (the browser blocks them and logs a CSP violation):
put the rule in `web/style.css` as a class instead (e.g.
`.settings-subheading--spaced`, `.setting--spaced`). The integration test
`web/__tests__/integration/csp-inline-style.test.js` guards this (GH #130).
`frame-ancestors`/`X-Frame-Options` allow same-origin framing only — a
note's own PDF embed (`<iframe class="embed-pdf">`, rewritten from a PDF
resource link by `embedMedia` in `internal/httpapi/media.go`) relies on
this to render in Firefox's built-in PDF viewer; a third-party site
embedding noteroot in an iframe is still blocked (#121). The iframe is
followed by an "Open in new tab" fallback link
(`div.embed-pdf-fallback`) so the document is still reachable if framing
is ever blocked again. Structured
logs and forward-only migrations ship. Stage 9 shipped: plugin substrate,
scoped API tokens, integrations. Diagnostics and health visibility shipped
(#49): `POST /n/{slug}/diagnostics` returns a zip (version/runtime info,
per-notebook DB file sizes, vault row count, quota usage, circuit breaker
state — §6, §10 — a full goroutine dump, and recent warn/error log lines
with their attributes, see "Logging" below),
gated by the same per-notebook circuit breaker as other mutating routes; a
notebook whose state DB can't currently be opened still gets a 200 with a
degraded report rather than failing. `GET /admin/health` is a
session-authenticated, not notebook-scoped, HTML page listing every
notebook's breaker status (open/closed plus strike/trip counts — half-open
is a transient one-probe window entered only by an actual request, not a
readable third state) and quota usage, plus a global quota summary line
(§6) when enabled. Also planned: alerts. Offsite backup to S3 is described in §11.

**Versioning** (#198) — build metadata, not `git describe`. The single
source of truth is `internal/version/VERSION` (e.g. `0.3.0+2`: milestone
`X.Y.Z` plus a build counter `N`, bumped in each behaviour-changing commit and
never reset; the final `chore(release)` commit strips `+N`). `version.V` is
stamped by `make build`, `make docker-build` and `make docker-up` through
`-ldflags` with the same `X.Y.Z+N` string as the `VERSION` file; when
`V` is empty the package falls back to the `VERSION` file. The Makefile exports
`APP_VERSION` (full string) and `APP_BUILD_NUMBER` (`N`); at startup the server
exports both to its own environment too and logs a `version` line (attrs
`version`, `build`). The value is shown by `noteroot --version`, the `version`
field of `/healthz` and `/readyz`, the diagnostics bundle and Settings → About.
Docker: build arg `VERSION`, label `org.opencontainers.image.version`, and the
compose image tag `noteroot:<version with + written as _>`
(`NOTEROOT_IMAGE_TAG`, default `latest`). Release builds carry the bare
`X.Y.Z`.

**Logging** (#132) — structured JSON via `log/slog`, one line per record on
stdout; `NOTEROOT_LOG_LEVEL` (`debug`/`info`/`warn`/`error`) sets the
threshold, and an invalid value logs a Warn and falls back to `info` rather
than doing so silently. The error that ends the process (configuration that
won't load, a listener that won't start, a failed shutdown) is written the
same way — one JSON line on stdout, level `ERROR`, msg `fatal`, attr `err`
(`fatal`, `cmd/noteroot/main.go`) — rather than as plain text on stderr; the
exit status is still 1.

*Request log* (`internal/httpapi/middleware.go`) — every `req` line carries
`request_id` and `bytes`. The level follows the status: 5xx Error, 4xx Warn,
anything else Info; `/healthz`, `/readyz` and static-asset hits are Debug so
probes and asset loads don't drown the log. A 5xx line also carries a
`response` field with the first 256 bytes of the client-facing error body.
The line is emitted from a `defer`, so a handler panic still produces a 500
`req` line; the separate `panic` line carries `method`, `request_id` and the
stack. `request_id` is also sent back as the `X-Request-Id` response header.

Who and where: `user` is present only when an authenticating middleware
accepted an identity — the forward-auth `X-Auth-User` once `Auth` has let the
request through (auth mode `forward`), the configured user name (auth mode `login`, after a valid session), or `token:<name>` once the bearer
middleware on `/api/v1/n/{slug}/...` has accepted the token and its scope.
The raw `X-Auth-User` header is never logged on its own: not on routes
nothing authenticates (`/healthz`, `/readyz`, the static shell,
`/hooks/...`) and not in auth mode `none`, where any
client can set it. `ip` is the client the forwarding headers claim. With
`NOTEROOT_TRUSTED_PROXIES` unset every peer is trusted: first
`X-Forwarded-For` entry, else `X-Real-IP`, else the peer — unverified. When
set, the headers count only if the connecting peer is listed;
`X-Forwarded-For` is then read right to left skipping trusted hops (the first
untrusted hop is the client), and an unlisted peer's headers are ignored, so
`ip` is the peer and a forwarded `X-Auth-User` is rejected with 401 (request
line Warn, `forwarded_identity_ignored=true`). `remote_addr` is the peer that
actually connected, which behind a reverse proxy is the proxy. The `started`
line reports `trusted_proxies`. All three are clipped
to 128 characters before they are logged.

Warn volume (`internal/httpapi/warn_limit.go`): 4xx lines (429 included) are
limited per connecting peer to 20 Warn lines per minute. The excess is logged
at Debug, one Warn `request warnings rate limited` (`peer`, `limit`,
`window`) marks the first drop, and the next window's first line carries
`suppressed=N`. 401, 403 and 5xx are never limited; the peer table is bounded
at 1024.

*Error responses* (`internal/httpapi/errors.go`) — a server-side failure
answers with a fixed message and keeps the detail in the log, because an
arbitrary Go error's text carries filesystem paths and upstream URLs.
`serverError` writes `{"error": "<msg>"}` and logs the full error at Error
under the same msg with `err`, `method`, `path` and `request_id` (plus
`notebook` and, where it applies, `upload`, `job` or `sha`), so the
`X-Request-Id` header of a failed response leads to its line. It covers
`backup failed`, `store failed` (direct upload, resumable-upload complete,
URL fetch), `write failed` (a resumable-upload or import-job chunk),
`presign failed` and `transform failed` (thumb/poster). `publicCause` appends
the only two causes a client can act on: `: no space left on device`
(`ENOSPC`) and `: timed out` (deadline exceeded). The same rule holds where
the failure is not the HTTP status: a notebook or note import reports a
per-entry `write failed` / `read failed` / `store failed` (plus public cause)
and logs the detail at Error as `import: note failed` / `import: store
failed`; and the export-job error marker — the text
`GET /n/{slug}/export/jobs/{id}` answers with — is `export failed` (plus
public cause), the detail being in the `export job failed` line. A failed
plugin command answers a fixed `plugin command failed` (plus public cause:
`timed out` / `no space`); the full Lua error is logged at Error with
`plugin`, `command`, `notebook` and `request_id` — plugin error text is not
part of the API contract (`internal/httpapi/pluginapi.go`). Import archive
read errors: format errors (gzip, tar, flate, unexpected EOF, body too large)
keep the library text; I/O errors answer `read failed` (plus public cause)
and the detail is logged at Warn as `import: archive read failed` with
`request_id`; an import-job chunk read failure answers 500 `read failed` and
logs Error. Unchanged on purpose: 4xx validation messages and the vault
sentinels behind `publicError`.

*URL redaction* (`internal/log/redact.go`) — `net/http` wraps every client
failure in a `*url.Error` whose text is the whole request URL. `RedactURLs`
cuts that URL to `scheme://host` (`[redacted url]` if it has no host) while
still unwrapping to the original error. It is applied to every S3 request
(`S3Store.do` — a presigned URL's query holds `X-Amz-Signature` and
`X-Amz-Credential` with the access key id, which used to reach the log and
`store failed: …` responses); to the import attachment fetch (§6: logged at
Warn as `fetch resource: upstream error`, and the 502 `fetch failed: …` body
names only the origin); to the Karakeep and Slink proxies (`… proxy: upstream
error`, with `request_id`) and the S3/Slink/Karakeep `test` endpoints; and to
outbound integration deliveries (`integration delivery failed`,
`integration request build failed`), whose hook URL is itself a credential.

*Recent errors* — the ring behind `recent-errors.log` in the diagnostics
bundle, and `log.Entry`, keep each record's attrs (typically `err`,
`notebook`, `path`, `request_id`), flattened with group prefixes
(`group.key=value`) and with values capped at 1024 characters.

*What gets logged where*
- `vaultError` (`internal/httpapi/notes.go`): an unexpected (non-sentinel)
  vault failure is logged at Warn with `notebook`, `path` and `request_id`;
  the client still gets only the generic `publicError`.
- `state.SetLogger`: a corrupt `state.db`/`index.db` that is quarantined and
  rebuilt (ADR 0002) logs at Error with `db` and `quarantined_to`.
- `openResources` failures log at Error with `notebook`. A failed streamed
  export, a failed write of the export-job error marker (whose own text is
  the generic `export failed`, see "Error responses" above), and a failed GC
  journal sweep are logged rather than dropped.
- Error level is used for failures that lose or risk data: git autocommit
  failed, backup sweep partial error, index update failed, journal commit
  failed (3 sites), export job failed, export blob unreadable/copy failed
  (4 sites), import journal commit failed, trash retention save/empty failed,
  GC store failed. A successful `git autocommit` is Debug.
- `undo` (`internal/httpapi/errors.go`): a best-effort follow-up step whose
  own failure used to vanish — aborting a journal entry or deleting a
  just-written blob after a failed or cancelled upload, import or URL fetch,
  aborting the entry of a swept idle upload, soft-marking the journal after
  a resource delete — is logged at Warn as `resource cleanup failed` with
  `step` (`journal abort`, `blob delete`, `journal mark deleted`),
  `notebook`, `entry` or `sha`, `err` and, inside a request, `request_id`.
  An entry left pending holds quota and a blob left behind is an orphan,
  both until GC. An abort that finds the entry already settled or gone
  (`ErrBadState`, `ErrEntryNotFound`) is expected and not logged.
- `vault.SetLogger` / `notebooks.SetLogger` (installed by `httpapi.New`,
  like `state.SetLogger`) report best-effort steps that have no error to
  return. Warn `vault: directory sync failed` (`dir`): the parent-directory
  fsync after a write, rename, mkdir or folder removal. Error `vault:
  rollback failed` (`after`, `stranded_at`, `belongs_at`): a note moved into
  the trash could not be moved back after its sidecar write failed. Warn
  `trash: sidecar not removed` (`sidecar`) and `trash: unreadable sidecar`
  (`name`). Error `notebook rename rollback failed; directory and manifest
  disagree` (`notebook`, `renamed_to`, `stranded_at`, `belongs_at`): the
  notebook directory could not be renamed back after its manifest rewrite
  failed.
- Plugin `print` (`internal/plugins/capabilities.go`) logs at Info, msg
  `print`, with the output in attr `text` (not `msg`, which is slog's own
  message key) beside the plugin logger's `plugin` and `notebook`. It is
  bounded both ways: one call is cut at 4096 bytes (`truncated_bytes` says
  by how much), and a plugin gets at most 50 prints per second — the rest
  are dropped, with one Warn `print output dropped: rate limit reached` per
  window.

*Debug tracing* — at `NOTEROOT_LOG_LEVEL=debug`, the package loggers
`httpapi.New` installs (`index.SetLogger`, `git.SetLogger`,
`resources.SetLogger`) and the plugin runtime add one line per operation,
each with `dur_ms` and, on failure, `err`:
- `index: build` / `index: update` — `vault` (its root path), `files`,
  `updated`, `deleted`, `skipped`; `update` also carries `links_examined`
  (link rows looked at by the reconcile; no note names) and
  `identity_full_pass` (bool: this round re-read the whole vault for the
  identity backfill, see section 5).
- `index: search` — `query_len` and `hits`; never the query text.
- `git` — one line per git command: `dir`, `args` (without `-C` and the
  identity flags; clipped at 512 bytes, since a commit message is an
  argument) and `exit` (-1 when git never ran).
- `s3 request` — `method`, `host`, `key` (the URL path) and `status` or
  `err`; never the query string, which on a presigned request is the
  signature and the access key id.
- `plugin invocation` — `what` (`command <name>` or `hook <event>`), beside
  the plugin logger's `plugin` and `notebook`.

*Request id propagation* (`internal/log/reqid.go`, #135) — the request id
travels in the context: `WithRequestID`/`RequestIDFrom`, and the
`WithRequestIDs` slog handler adds `request_id` from the context to any record
that does not set it explicitly (and none when the context has none). So the
Debug traces above carry it: index passes, git (`Init`, `LogFile`, `DiffFile`,
`GetCommit`, `Bundle`, `Unbundle` take a `ctx`), S3 (`resources.BindRequest(store,
ctx)`), and plugin invocations (command and hook; `platform.Event` has a
`RequestID`, and a coalesced burst keeps the first). The id is carried as a
value only (`context.WithoutCancel`/`bounded()`): git, S3 and plugin
invocations do not inherit request cancellation, as before. Background work —
the git autocommit flusher, GC, backups, startup — has no `request_id`.

*Client error reports* (`internal/httpapi/client_errors.go`) —
`POST /api/v1/client-errors` lets the browser leave a trace of an uncaught
error on the server, so a page that "just stopped working" can be diagnosed
from the server side. Access is that of any mutation (`Auth` + `CSRF`: the
forward-auth user in auth mode `forward`, a non-form content type and a
matching `Origin`/`Referer`); it is not on the bearer-token surface. The body
is `{"kind": "error" | "unhandledrejection", "message": "…", "page": "…"}`:
unknown fields, trailing data, any other `kind` or an empty `message` are
400, a body over 8 KiB is 413. An accepted report is answered 204 and logged
at Warn as `client error` with `kind`, `message` (clipped to 2048 bytes),
`page` (256), `user_agent` (128), `request_id` and, when authenticated,
`user` — and, being Warn, it also lands in the recent-errors ring and so in
the diagnostics bundle. Everything in a report is the browser's word, so the
volume is bounded as well: 30 requests per minute for the whole server, the
rest answered 429 without their text being logged, with one Warn `client
error reports dropped: rate limit reached` per window.

*Frontend* — `web/lib/error-log.js` `installGlobalErrorLogging` writes
uncaught errors and unhandled promise rejections to `console.error`, tagged
`[global]`, with rate limiting (an identical report is printed five times,
then suppressed) so a render loop can't flood the console. `app.js` installs
it with `serverReporter()` as its `send` callback, so every report that is
printed is also posted to `POST /api/v1/client-errors` (above) with `page`
set to `location.pathname`: the text is cut to 2000 characters, one page
load sends at most 20 reports, and a report that cannot be delivered is
dropped silently — reporting that failure would loop.
Failures that were previously swallowed (mermaid load, split-pane refresh,
integration status, service-worker registration) now emit `console.warn`.
The module is listed in `sw.js` `STATIC_ASSETS`.
