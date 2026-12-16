![noteroot](docs/icon.svg)

# noteroot

Plain markdown notes on your own server. Real vim. Nothing you can't `grep`.

`noteroot` is a self-hosted notebook for one person who wants their notes to be *files* — readable, portable, versioned, and never locked inside a database you can't open.

---

## See it in action

<table>
  <tr>
    <td><img src="docs/screenshots/notes.png" alt="A rendered note beside the sidebar tree, tags and note panel on desktop" width="480"><br><sub>Rendered note with the notebook tree, tags and note panel.</sub></td>
    <td><img src="docs/screenshots/editor.png" alt="Editing a note in real Vim in the browser" width="480"><br><sub>Real Vim editing a note.</sub></td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/search.png" alt="Full-text search results" width="480"><br><sub>Full-text search results.</sub></td>
    <td align="center"><img src="docs/screenshots/mobile.png" alt="Phone layout with the slide-in sidebar drawer" width="200"><br><sub>Phone layout with slide-in drawer.</sub></td>
  </tr>
</table>

Regenerate them from `web/` with `node screenshots/capture.mjs` (needs a built `bin/noteroot` via `make build` and Playwright chromium; it seeds a demo notebook and writes `docs/screenshots/*.png`).

---

## Table of contents

- [See it in action](#see-it-in-action)
- [What it is](#what-it-is)
- [What it is not](#what-it-is-not)
- [Design principles](#design-principles)
- [Features](#features)
- [Encryption at rest](#encryption-at-rest)
- [Architecture](#architecture)
- [Data layout](#data-layout)
- [Tech stack](#tech-stack)
- [Quick start](#quick-start)
- [Development](#development)
- [Configuration](#configuration)
- [Extensibility](#extensibility)
- [Roadmap](#roadmap)
- [Non-goals](#non-goals)
- [Decisions](#decisions)
- [License](#license)

---

## What it is

A single-user, self-hosted notebook built around a few uncompromising ideas:

- **Your notes are plain `.md` files.** Not rows, not blocks, not a proprietary format. You can `cat`, `grep`, `rsync`, and `git` them without the app.
- **Real vim, not a vim emulator.** Editing happens in an actual Vim binary running in your browser, so motions, text objects, registers, macros, and `.` repeat behave the way they should.
- **Notebooks are isolation units.** A corrupt index in one notebook cannot damage another. Separate vaults, separate repos, separate databases, separate failure domains.
- **Nothing important is unrecoverable.** Atomic writes, git history, trash, and a supported rebuild path for every derived database.
- **It is a platform, not just an app.** A small frozen core with plugins and integrations on top.

## What it is not

- Not multi-user. No sharing, no ACLs, no permissions between people.
- Not a Notion clone. No block editor, no databases-in-notes.
- Not real-time collaborative. No CRDT, no live cursors.
- Not a mobile app. The web UI is responsive; there is no native client.
- Not a hosted service. You run it.

## Design principles

1. Plain markdown files are the source of truth. Everything else is derived or cached.
2. No failure may produce a partial file that looks valid.
3. Classify failures before responding: client → transport → data.
4. If a feature can live in an extension, it should. The core stays small and frozen.
5. Isolation is enforced by boundaries, not convention.
6. No database holds primary data. Every row is reconstructible from disk, git, or object storage.

## Features

### Core infrastructure

- Notebook registry discovered from disk; **one broken notebook never takes down the app**
- `/healthz` (unauthenticated) and `/readyz` (unauthenticated, returns notebook count, and a `restore_drill` summary when `NOTEROOT_DRILL_SCHEDULE` is set); `GET /api/v1/notebooks` is authenticated like every other API route (see the route table under Authentication)
- Forward-auth integration via Traefik
- Structured JSON logging on stdout, panic recovery; every `req` line has `request_id` (also returned as the `X-Request-Id` response header) and `bytes`, with level by status (5xx Error, 4xx Warn, otherwise Info; health probes and static assets Debug), a `response` excerpt on 5xx, and a 500 line plus stack even when a handler panics; `user` is only an identity that was actually authenticated (the forward-auth user, or `token:<name>` on the token API), `ip` is the client claimed by `X-Forwarded-For`/`X-Real-IP` (honoured only from peers listed in `NOTEROOT_TRUSTED_PROXIES`; otherwise it is the peer address) and `remote_addr` the peer that connected; 4xx lines (429 included) are limited to 20 Warn lines per minute per connecting peer, the excess dropping to Debug with one `request warnings rate limited` Warn and a `suppressed=N` count on the next window's first line (401, 403 and 5xx are never limited); data-risking failures (autocommit, journal commit, export, GC, DB quarantine, a rollback that itself failed) log at Error, and failed best-effort cleanup steps at Warn; a fatal startup error is one JSON line (`msg` `fatal`) with exit status 1; `NOTEROOT_LOG_LEVEL=debug` traces index passes, searches (length only), git commands, S3 requests and plugin invocations, each carrying the `request_id` of the request that caused it (background work such as autocommit flushes, GC and backups has none); the browser logs uncaught errors and unhandled rejections to the console tagged `[global]` and reports them to the server log through `POST /api/v1/client-errors` (size-bounded and rate-limited), so they also show up in the diagnostics bundle — see "Logging" in [architecture.md](docs/architecture.md)
- Server-side failures answer with a generic message (`store failed`, `backup failed`, …, plus `: no space left on device` or `: timed out` when that is the cause) instead of the raw error; the detail is in the log line carrying the response's `X-Request-Id`. URLs inside errors — presigned S3 links, webhook and fetch targets — are cut to `scheme://host` in both logs and responses
- Embedded, forward-only, idempotent migrations, run automatically at open
- Corrupt databases quarantined rather than repaired
- Graceful shutdown with a drain timeout

### Safe path handling

- Safe path validation: traversal guards, NFC normalization, reserved-name and control-character checks, cross-platform filename rules

### Vault and notes

- Vault read path: tree walk, note read with frontmatter parse, raw markdown, strict sanitized HTML rendering
- Write path: atomic `PUT` with `If-Match`/`If-None-Match` (412 + force flow), soft-delete trash with restore, advisory TTL locks, coalesced git autocommit, CSRF-gated mutations, phone editor with autosave and crash pad
- Note rename/move: `PATCH /n/{slug}/note` moves the file atomically; the ULID identity travels so links never break
- Wikilinks with backlinks: `[[target|label]]` resolves through the identity map (aliases, titles, renames); the note view shows outgoing and backlink panels; clicking a wikilink navigates to the target note (not a raw JSON endpoint)
- **Interactive task-list checkboxes** in read mode: toggling a checkbox immediately patches the underlying markdown source and saves, no editor required

### Organisation

- Folders: `POST` / `PATCH` / `DELETE /n/{slug}/folder` create an empty folder, rename or move a folder with everything in it (identity map follows), or move its notes to the trash and remove it. Session surface only — not exposed on the token API
- **Drag-and-drop notes and folders** in the sidebar: grab any note or folder row (click-and-hold on touch/mouse works the same way) and drop it onto another folder, or the root zone, to move it — dropping a folder takes everything under it along in one atomic server-side rename
- **New folder** lets you pick the destination folder right in the dialog, same as New note, instead of only defaulting to whatever was selected
- **Folder icon picker** with 10 named categories (Files, Docs, Work, Tech, Creative, Life, Fitness, Travel, Nature, Symbols — ~300 icons) and a filter input above the grid
- **Source URL**: a note's `url:` frontmatter field shows as a clickable "Source" link in the note panel. "New note from URL…" (+ menu / a folder's ⋯ menu) creates one from a URL and a name, optionally archiving it via Karakeep when configured; a note's own ⋯ menu can set, change or clear the field on any existing note afterward

### Search

- Per-notebook FTS5 search index with incremental updates, ranked snippets, and a search box in the UI (a search dialog on phones)
- Saved-search collections (#259, parent #40): a notebook keeps named saved searches (`GET`/`POST /n/{slug}/collections`, `PATCH`/`DELETE .../{id}`, `GET .../{id}/notes`; bearer scopes `collections:read`/`collections:write`, and `search:read` to evaluate). A collection is only a name and a query; its notes are whatever the query finds now, from any folder. Stored in `.notebook/collections.json`, outside `state.db`, so it survives an index rebuild; sealed with the notebook key when the notebook is encrypted. See [api.md](docs/api.md)

### Editor

- Vim mode: real Vim (WASM) running in-page, with circuit-breaker fallback to a plain textarea; buffer model with draft autosave and swap files (desktop)
- **Editor mode switch** visible whenever a note is open for editing; switches between Vim and the plain textarea; disabled with an explanatory tooltip when Vim is not yet enabled in Settings

### Resources and storage

- Resources: drag-and-drop upload into content-addressed storage, upload journal with verification and crash recovery, dedup by SHA-256, strict size policy
- Transforms: automatic image resize and video poster frames
- S3-compatible object storage: presigned direct-to-S3 upload URLs (AWS SigV4, stdlib-only — no SDK dependency) with journal confirm, plus authenticated presigned read URLs
- Per-notebook quota (`NOTEROOT_QUOTA_BYTES`, HTTP 507 on exceed) and background GC (`NOTEROOT_GC_INTERVAL`) with a manual `POST /n/{slug}/resources/gc` trigger
- S3 reconciliation after a `state.db` rebuild: when a corrupted `state.db` is rebuilt (ADR 0002) and the resource store is S3-backed, the notebook's vault is scanned for `/n/{slug}/resources/{sha}` links and each referenced blob still present in the bucket is re-adopted into the upload journal as committed, rather than left to look orphaned and later get swept by GC. Ownership is established via the vault's own note links, not a bucket-wide listing — every notebook shares one S3 bucket, so a raw listing can't attribute an object to one notebook
- Global quota (`NOTEROOT_GLOBAL_QUOTA_BYTES`, HTTP 507 on exceed): a ceiling on resource storage — committed plus in-flight-reservation bytes, the same thing `NOTEROOT_QUOTA_BYTES` tracks per notebook — summed across every notebook, on top of each notebook's own quota; `GET /n/{slug}/resources/stats` reports `globalUsedBytes`/`globalReservedBytes`/`globalQuotaBytes` when enabled
- Resumable uploads for large files: a file over 4 MiB that isn't going straight to S3 goes up in sequential 4 MiB chunks (`/n/{slug}/uploads`, each chunk fenced by the offset it starts at) instead of one request, so a dropped connection costs a chunk rather than the whole file. Policy and quota are checked — and the size reserved — before the first byte is sent, and the assembled file is checked against its SHA-256 before it is stored. The web client retries with backoff, asks the server how much it holds before resending, waits out an offline spell, and — when it could hash the file (a secure origin) — continues the same upload if the file is picked again after a reload; the editor shows *Uploading name… NN%* meanwhile. Uploads left idle for 48 h are swept by GC. The 50 MiB size limit, the single-request `POST /n/{slug}/resources` (still used up to 4 MiB) and S3 presigned direct uploads are unchanged
- Integrity check: `GET /n/{slug}/resources/{sha}/verify` re-hashes a stored blob against its sha, reporting `ok`/`missing`/`corrupted`; Settings → Attachments → **Verify…** runs it across every attachment with a live progress bar and feeds the manager's per-row status icons (unverified/ok/missing-or-corrupted/check-failed)
- Attachment manager ([guide](docs/ui-guide.md)): a full-width, scrollable row list (Insert/Open/Copy URL/References/**Replace…**/Delete per row), deduplicated to one row per sha even though the upload journal it's read from can record more than one row for the same attachment (a re-upload of identical bytes), paginated 50 rows at a time with Prev/**Page X of Y**/Next controls below the list (nothing renders there when everything fits on one page) so a vault with hundreds of committed attachments doesn't build hundreds of rows' worth of thumbnails, buttons and listeners in one render; the page resets to 1 on search/filter change or reopening the manager, and is clamped back into range — rather than reset — if a filter or a row deletion leaves it past the new last page; **References** expands every linking note as its own link with no truncation; **Replace…** uploads a new file, repoints every note across the vault that links to the old sha (via `GET /n/{slug}/resources/{sha}/refs`), and deletes the old attachment once every referencing note was rewritten — a note whose save conflicts (edited elsewhere, 412) is skipped and reported in the summary toast instead of clobbered, which also leaves the old attachment undeleted since it's still referenced; the new file need not be the same type (an image can be swapped for a non-image or vice versa, since the embed markup is rewritten to match); uploading a replacement that hashes to the same sha as the original (e.g. re-uploading it to repair a missing/corrupted blob) is reported as a no-op, not a failure, and still restores the blob; a rendered note's broken `<img>` (missing/corrupted resource) gets an inline recovery card offering the manager (pre-filtered to that sha) or its own **Replace…**, which shares the same vault-wide rewrite (and no-op/conflict handling) as the manager's button above — resources are content-addressed, so there's no in-place replace at the old URL
- Import attachment resolution: importing a plain `.md`/`.txt` note resolves any attachment it references (markdown image/link syntax or a raw `<img src>`) that isn't already one of this notebook's own resource links — a same-named file dropped alongside the note is uploaded automatically, an external `http(s)` URL is fetched server-side (`POST /n/{slug}/resources/fetch`, through the same policy/quota/journal pipeline as a direct upload, SSRF-guarded and redirect-refusing — see [threat model](docs/threat-model.md)), and anything else prompts for a URL or a file to upload, or can be left untouched

### Workspace UI

- Web UI: notebook picker, sidebar, rendered note view
- Workspace UI ([guide](docs/ui-guide.md)): create, rename/move and delete notes **and folders** from the sidebar (right-click or the ⋯ button), a **Collections section** in the sidebar (saved searches: create, edit and delete them, and open one to list the notes its query matches now; [guide](docs/ui-guide.md#collections)), an always-visible **Trash section** in the sidebar (sibling of Daily Notes and Tags) listing every trashed note as a flat row with its days-until-delete, sortable by title (numeric-aware) or days left, with restore/delete-forever per row and a one-click empty-trash, click a trashed note to read it in a read-only view (banner with Restore / Delete permanently; no editing or write request possible), Daily Notes entries with the same cache dot and ⋯ / right-click note menu as tree notes, collapsible folders with `[note count]` badges and a notes/folders total at the foot of the sidebar, per-folder emoji and name color stored server-side per notebook (`GET`/`PUT /n/{slug}/folder-prefs`, in `.notebook/folder-prefs.json`; follows a folder's rename/move, dropped on delete — session surface only, same as folder CRUD), sidebar on the left, right or hidden, per-user hideable sidebar sections (Daily Notes, Tags, Collections; Trash always shown; stored server-side in `user-prefs.json`, `GET`/`PUT /api/v1/user/sidebar`, session routes only), dark/light/auto theme, a status bar (mode, line:column, total and selected words, characters, paragraphs, reading time, file size), and a phone layout with a slide-in sidebar drawer, a search dialog plus a live search box in the sidebar, the notebook picker in the sidebar, a single ⋯ note-actions menu and no split view
- Settings → Localization: a timezone override (any IANA zone, defaulting to the server's own, reported once over `/healthz`) applied to every date/time the UI displays; a language preference (English today, saved like every other setting, ready for translations later)
- Settings → Plugins lists both kinds of plugin: front-end plugins (with per-notebook toggles) and the notebook's server-side (Lua) plugins (with status and a Reload button); Settings → Integrations (external services, configured on the server) is a separate section — see [Plugins vs integrations](docs/architecture.md#plugins-vs-integrations)
- **Offline reading** ([guide](docs/ui-guide.md#offline-mode)): a service worker keeps the app shell plus every note, folder tree and resized image (never the original file) you have opened in this browser, so they still open without a connection — **read-only**. While offline the top bar shows an *Offline — read-only* badge and every write is refused until the connection is back; nothing is edited or queued offline, so this is not a local replica (offline editing is designed in [ADR 0009](docs/adr/0009-offline-editing-and-sync.md), which supersedes ADR 0001; not built yet). A note's **⟳ Reload** button refreshes its saved copy and Settings → Offline → **Clear cache** deletes them all; the service worker's cache write is awaited before a note's `fetch()` resolves, so the page is never racing its own write when it reads the cache right back. A persistent dot by the app title shows connectivity at a glance (green/red — unlike the badge above, it's always visible, not just while offline, and is backed by a small heartbeat pinging the server every 30s — paused in background tabs, with one ping on return — on top of the browser's own online/offline events), and each note's sidebar row carries its own cache-status dot — fresh (cached and at least as new as the server), stale (cached, but the server's copy has changed since) or uncached (never opened in this browser) — in the same fresh/stale/missing spirit as the attachment manager's own status icons above, though tracking the note's offline copy rather than an attachment's integrity. Settings → Offline also reports the offline cache's total size next to **Clear cache**. The notebook root row's ⋯ / right-click menu has **Cache all notes for offline** (every note's rendered view and source, three at a time, cancellable, disabled while offline or locked) so the dots turn green without opening each note; Daily Notes entries carry the same dots

### Plugins and integrations

**Plugins** are internal extensions of the app, geared toward the front end; they may or may not use an integration. **Integrations** are connections with external services, configured on the server. Today's plugins are the browser-side front-end plugins and the server-side (Lua) plugins; the core UI (status bar, sidebar sections, note panel) is not a plugin; "widget" is not a separate concept (Calendar and Pomodoro are plugins that show a floating widget). Front-end plugins follow one manifest contract and register into a registry (`web/lib/plugin-registry.js`, [ADR 0010](docs/adr/0010-plugins-vs-integrations.md)); their code lives in `web/plugins/<id>/plugin.js` and the service worker's plugin precache list is generated (`make plugins`). Server-side (Lua) plugins stay in the notebook (`.notebook/plugins/`) and are listed in Settings → Plugins under their own subheading. Details: [Plugins vs integrations](docs/architecture.md#plugins-vs-integrations), [UI guide](docs/ui-guide.md#plugins); to write one, see [Writing a front-end plugin](docs/writing-a-plugin.md).

- **Front-end plugins** (browser-side; optional extensions shipped with noteroot, not part of the core): enable/disable per notebook from Settings → Extensions → Plugins; three first-party plugins:
  - **HTML renderer** — `\`\`\`html` fenced blocks render as sandboxed `<iframe>` previews with a source/rendered toggle
  - **Calendar widget** — floating draggable monthly calendar, toggled from the top bar (📅)
  - **Pomodoro timer** — floating three-row timer (Work/Short/Long buttons, SVG ring, Start/Reset) with a session count (🍅); phase lengths (1–180 min each) and the sound / widget-flash notifications are configurable (⚙ in the widget) and saved to your plugin preferences, so they survive a restart. The countdown keeps running when the widget is hidden — the 🍅 button shows a running indicator and pops a "Time is up" dialog if a phase ends unseen
- **Server-side (Lua) plugins** (sandboxed, gopher-lua) that can publish status panels to the UI: per-notebook `.notebook/plugins/<dir>/{plugin.toml,plugin.lua}`; commands, event hooks, kv, panels, frontmatter helpers; permission-checked capabilities, per-plugin VM behind one mutex, context timeouts, panic recovery, circuit breaker; a slow plugin delays itself and nothing else
- Per-notebook event bus: coalesced bursts, actor/origin self-suppression, depth-limited chains — plugin and integration writes can never loop the app
- **Integrations** (external services; server-configured via environment variables, `.notebook/integrations/` and `.notebook/hooks/` TOML files, secrets in platform.db; Karakeep, Slink and S3 are shown under Settings → Integrations, a configured one gets a Checking…/Enabled/Disabled: <reason> status badge probed at app start and on every Settings open or Test connection, a not-configured one shows only "Not configured"; a configured service whose last check failed is treated as disabled: Slink uploads fall back to the notebook's own storage, Karakeep paste-archiving and the New-note-from-URL archive option are blocked with an error toast, and the matching Settings toggles are disabled with the reason as hover title; S3 is display-only and its status changes no storage behaviour): outbound signed webhooks from `.notebook/integrations/<name>.toml` (HMAC-SHA256, breaker, redirects refused); inbound HMAC-authenticated webhooks to `/hooks/{slug}/{name}` writing notes with `hook:` attribution; secrets in platform.db, rotation without reload; delivery depth carried across the HTTP round trip so an echo terminates
- Per-notebook server-side circuit breaker: every `/n/{slug}/...` route, bearer-token `/api/v1/n/{slug}/...` route, and inbound `/hooks/{slug}/{name}` webhook trips after `NOTEROOT_BREAKER_THRESHOLD` consecutive 5xx responses, fails fast with `503` + `Retry-After` while open, half-opens for one probe after `NOTEROOT_BREAKER_COOLDOWN`, and closes on success; notebook create/rename/delete stay exempt so a tripped notebook can still be fixed or removed
- Scoped API tokens: hashed at rest, `resource:action[:qualifier]` grants, minted over the forward-auth surface, used against the bearer-authenticated `/api/v1` machine API (no CSRF — Authorization can't ride a cross-site request); see [docs/api.md](docs/api.md) for the route/scope reference, locked-notebook behaviour and credential handling
- Proof server-side (Lua) plugins in `plugins/` (copy into the notebook, hit reload): frontmatter tagger, status-bar word count, theme preference — rendered by the UI's plugin panel strip

### Encryption at rest

Opt-in per notebook from Settings → Encryption ([ADR 0004](docs/adr/0004-encryption-at-rest.md), [architecture §12a](docs/architecture.md), [threat model](docs/threat-model.md); #93). This is **not** the content lock: the lock (a notebook, folder or note password) is a UI gate and leaves the bytes plaintext on disk, in git and in backups, while this encrypts the files themselves.

- Notes (vault and trash) and local attachments are stored as XChaCha20-Poly1305 ciphertext in 64 KiB chunks (`NRENC\0` header; reorder, truncation and cross-file moves are detected). The key is derived with argon2id from a per-notebook password (minimum 8 characters); no password or key is ever written to disk, only an HMAC key check in `notebook.toml`'s `[encryption]` table.
- Enabling converts existing files in a background job (per-file atomic rewrite, resumable after a restart or failure; plaintext files stay readable meanwhile, so an interrupted run loses nothing). Settings shows an estimate first and live progress. Disabling decrypts the same way.
- Unlocked keys live in server memory only; **a restart locks every encrypted notebook**. While locked, or while a conversion runs, writes answer `423` with `Retry-After` (reads of encrypted content answer `423` with code `encryption_locked`), search answers `423`, and the browser's offline copies are purged. Wrong passwords are throttled (5 failures per minute).
- **A forgotten password is unrecoverable**; there is no key rotation or password change yet.
- Offline recovery without the server: `noteroot decrypt <notebook-dir> --out <dir> [--password-file f]` writes a decrypted copy of `vault/`, `trash/` and `resources/` (password also from `NOTEROOT_ENCRYPTION_PASSWORD`, typed at a hidden prompt on a terminal, or one line on stdin; give the notebook's own folder, the one holding `notebook.toml`, not the data directory); it never modifies the source and refuses a non-empty output directory or one inside the notebook.
- **Git history.** On enable, the old history is bundled (`git bundle --all`), written encrypted to `.notebook/history/pre-encryption.bundle`, and `vault/.git` is replaced by a fresh repository whose single commit ("noteroot: history before encryption archived") holds the encrypted files. Converting a notebook that was encrypted before the opaque layout (see below) archives its then-current history, whose trees list the old plain names, the same way into a second file, `.notebook/history/pre-opaque-layout.bundle`, and restarts the repository with the commit "noteroot: history before names were hidden archived"; the first archive is never overwritten. Decrypting restores both archives as ordinary bundles at their paths (recover with `git clone`/`git fetch` from them). Commits made while encrypted contain ciphertext, so note diff stays unavailable. Importing an archive that carries a git bundle into an encrypted notebook skips the history (the notes are still imported and encrypted).
- **Search index, caches, staged data.** The search index of an encrypted notebook is never written to disk (an in-memory index, rebuilt after unlock, dropped on lock; any `index.db` is removed on enable and at startup). Thumbnails and video posters are cached as ciphertext, and the cache is wiped on enable and on lock; ffmpeg sources are only materialised in RAM-backed `/dev/shm` (without it, images serve the original and posters answer `503`). Staged transfers (`.notebook/transfers`: chunked uploads, import data, built exports) are wiped on enable and on lock.
- **Backups.** Enabling converts existing files in `.notebook/backups`; new backups of an unlocked encrypted notebook are sealed (bundle and state snapshot encrypted, so an offsite shipment leaves as ciphertext; a locked notebook's backup is not sealed and is not shipped). A manual backup of a locked notebook answers `423`; the scheduler still backs up a locked notebook, whose bundle holds ciphertext commits only. `noteroot decrypt` also writes decrypted `backups/` and `history/` to the output directory. Backup manifests (`<stamp>-manifest.json`) stay readable through conversion and their recorded hashes are refreshed; check a saved backup with `noteroot backup-drill`. With a backup signing key configured a converted manifest is signed again when the key is the one that signed it; otherwise its signature is dropped and it reads as unauthenticated rather than as a forgery (see Authenticated backup manifests below).
- **Opaque names on disk** ([ADR 0006](docs/adr/0006-opaque-names-on-disk.md), #192). An encrypted notebook stores notes as random ids at `vault/<ab>/<id>` (no extension, no folders) with an encrypted manifest `vault/.nr-manifest` that is only a cache rebuilt from each file's sealed header (original path and mtime; content padded to size buckets). Trash entries are `trash/<id>` plus a sealed `<id>.json`. `state.db` paths and upload names are sealed, the audit log keeps only event and notebook, log lines print `<redacted>` for note paths, and git commit messages carry action and actor only. Note history follows the id file, so it survives renames. A locked notebook lists nothing (`423 encryption_locked`). Enabling converts crash-safely and resumably; decrypting, and `noteroot decrypt` even without the manifest, restore names, folders and mtimes (duplicate paths keep `<name>.conflict-<id8>`). Exports and attachment scans see both layouts. Notebooks encrypted before the opaque layout keep plain names until you convert them on request from Settings → Encryption → "Hide file names…" (password required; the same resumable background job as enabling, #218).
- **Still visible, by design.** The number of notes, bucketed sizes, coarse write/commit timing, and equal names being visibly equal inside `state.db` (metadata only: content-lock hashes and salts, identity map, sealed paths; no note text); plugin/integration config and `platform.db` (audit log without paths, webhook secrets). The unlocked server holds plaintext and the key in memory (the in-memory index is freed, not zeroed, on lock) and an unlocked browser session caches notes (offline cache); exporting an unlocked notebook is plaintext by your choice; S3-backend attachment blobs are not converted (use S3 SSE); freed disk blocks of deleted plaintext files are not securely wiped (filesystem/SSD dependent); there is no password change or key rotation. The manifest is rewritten in full on each create/rename. It protects against theft of the disk, a snapshot or a backup — not against a compromised running server while unlocked.

### Operations

- Backups: `POST /n/{slug}/backup` writes a git bundle (`<stamp>-vault.bundle`) and a `VACUUM INTO` state snapshot (`<stamp>-state.db`) into `.notebook/backups/`; the run manifest (paths, SHAs, partial-failure notes) is the HTTP response body. The manual endpoint and the scheduled sweep also save it as `<stamp>-manifest.json` (mode 0600, file names and sha256 values; never encrypted). With S3 configured (the existing `NOTEROOT_S3_*` settings, no new setting) the scheduled sweep (`NOTEROOT_BACKUP_SCHEDULE`) also ships each backup offsite (#267, parent #46): bundle, state snapshot and, last, the manifest, under `<store id>/<notebook slug>/backups/`, each read back and checked against its sha256, with up to 3 tries per file (waits of 2 s then 4 s), and a status at `GET /n/{slug}/backup/offsite` and `GET /api/v1/n/{slug}/backup/offsite` (scope `backup:read`; `ok`, `failed`, `skipped` or `not_run`, with a reason code). After a verified upload old remote backups are pruned: the newest of each of the last 7 days (UTC) and of each of the last 4 ISO weeks are kept. A failure is logged and shown in the status, never silent, and the local backup is unaffected. Manual backups are not shipped, and restoring into the live notebook from S3 is not done (the restore drill can check the offsite copy, see below). The older uploader that wrote under one shared `backups/` prefix is gone; objects it already wrote are left alone
- Restore drill: `noteroot backup-drill <notebook-dir> [--manifest <file>] [--password-file <file>]` restores a saved backup into a temporary directory (always removed) and prints each check as pass or fail with a reason code and timing: bundle file, hash, decrypt, `git bundle verify`, clone, `git fsck --full`, recovered note names count (opaque-layout encrypted notebooks), state file, hash, decrypt and SQLite `integrity_check`. Exit 0 all passed, 1 a failure or cannot run, 2 usage. Without `--manifest` the newest manifest is used (a bare name is looked up in the notebook's backups). For an encrypted notebook the password comes from `--password-file`, else `NOTEROOT_ENCRYPTION_PASSWORD`, else one line of stdin; a wrong one prints `wrong password` and exits 1. It only reads the backup, and its output has counts, timings and reason codes only — see [architecture.md](docs/architecture.md) §11 (#264)
- Authenticated backup manifests (#265): with `NOTEROOT_BACKUP_SIGNING_KEY` (at least 32 bytes, e.g. `openssl rand -hex 32`) or `NOTEROOT_BACKUP_SIGNING_KEY_FILE` set, each backup manifest is signed with HMAC-SHA256 under a dedicated key, separate from note encryption keys and authentication secrets. The manifest gains `keyId` (a short fingerprint, never key material) and `hmac`; for an encrypted notebook the signature covers the ciphertext hashes. Without a key backups still run, unsigned, with one warning logged per backup run. `noteroot backup-drill` prints `manifest: signed`, `unauthenticated` (no HMAC, hashes only, not a failure), `unverified` (signed but no key configured, not a failure) or `mismatch` (the drill fails at once with `signature_mismatch` and runs no further checks); the scheduled drill result carries the same value as `auth`. Someone who can write the backup directory without the key cannot forge a manifest that verifies; someone holding the key can. After a key rotation, older backups read as `mismatch` under the new key, so keep the old key to verify them. The key is never logged, written to a backup or returned by an API
- Scheduled restore drills (#266): with `NOTEROOT_DRILL_SCHEDULE` set, a background goroutine runs the restore drill against the latest saved manifest of every notebook each interval. It never blocks requests, sweeps never overlap, and shutdown cancels a drill in flight without recording a failure. Each notebook is limited to 15 minutes (failure reason `timeout`); a backup whose bundle plus state files exceed 2 GiB is skipped with reason `too_large`. A restore needs a few times that size free in the temporary directory, which is removed afterwards. The last result of each notebook is kept in memory only, so after a restart it shows `not_run` until the next run. Statuses: `pass`, `fail`, `skipped`, `no_backup` (reason `no_saved_backup`: no saved manifest yet, never counted as a pass), `not_run`. An encrypted notebook that is locked is skipped with reason `notebook_locked`, because no password is stored; its drill runs once it is unlocked. Read the result with `GET /n/{slug}/backup/drill` (signed in) or `GET /api/v1/n/{slug}/backup/drill` (bearer scope `backup:read`). When the schedule is set, `/readyz` also carries a `restore_drill` object with the worst status across notebooks. Logs hold the notebook slug, status, reason, counts and timings only. With S3 configured, `POST /n/{slug}/backup/drill?source=offsite` (bearer scope `backup:write` on `/api/v1`) drills the offsite copy read only (it never creates the store marker nor remembers a store id; no store set up and no marker is `no_backup`), and the scheduled sweep alternates local and offsite per notebook (#272). A shipment and an offsite drill never overlap (a drill waiting past its timeout ends as `fail` / `timeout`), the 2 GiB limit is enforced while downloading, and the on-demand call extends its write deadline to the drill timeout plus one minute (a disconnecting client cancels the drill; prefer the scheduled variant for large backups); see [api.md](docs/api.md)
- `platform.db` snapshots (#230): with S3 and `NOTEROOT_BACKUP_SIGNING_KEY` set, each notebook's `platform.db` (plugin KV, secrets, audit, tokens) is snapshotted hourly and at shutdown, sealed, to `STORE/NOTEBOOK/platform/`, and restored at boot when the file is missing. Rotating the signing key makes old snapshots unreadable. See `docs/architecture.md` section 12b.
- Git history in S3 (#229): with `NOTEROOT_S3_NOTES` on (no new setting), each notebook's git history is shipped to the store as incremental bundles (30 s after a commit, at shutdown and at boot) and restored on a fresh disk. Encrypted notebooks ship ciphertext; plain ones expose vault paths to the bucket operator. See [storage-compatibility.md](docs/storage-compatibility.md) for the runbook.
- Import/export: streaming tar.gz export; staged import with dry-run, per-item isolation, and SHA-256 idempotency
- Archive import (#140): import notes and attachments from `.zip`, `.tar` and `.tar.gz` files (RAR and 7z are disabled for now) made by other apps (`POST /n/{slug}/import/archive`, preview then confirm). Notes are `.md`/`.markdown`/`.txt`/`.html`/`.htm` (non-markdown ones get a `# <title>` header over the original body); attachments are resolved relative to the note, then the archive root, then by file name anywhere, and uploaded through the normal resource pipeline; existing notes are never overwritten (` (2)` suffix), unresolvable links are left as written, and unsafe, corrupt or password-protected archives are rejected with nothing written (limits: 10000 entries, 50 MiB per entry, 2 GiB total). If the archive carries noteroot's `resources.json` manifest, each attachment gets its original filename and MIME type back (the manifest is only a hint: a malformed one is ignored with a warning, and the MIME is still checked against the resource policy, SVG still rejected); otherwise the filename is the member's own name and the MIME falls back to the extension, then content sniffing, then `application/octet-stream` (#191). The sidebar's **Import file…** (⋮ menu next to +) accepts these archives as well as `.md`/`.markdown`/`.txt`, through the same pipeline as Settings → Import and drag-and-drop; unsupported files and failed imports always show a toast — see [api.md](docs/api.md)
- Zip download of notes (#190): **Download as zip…** (`GET /n/{slug}/export/selection?attachments=1`) writes each referenced attachment into the zip at exactly the path its note links to (`/n/<slug>/resources/<sha>` becomes the entry `n/<slug>/resources/<sha>`; relative links resolve against the note's folder), so the notes are exported unchanged and their links keep working; unsafe paths or entries colliding with a note are rejected with a warning. A `resources.json` manifest (sha, original filename, MIME, size) is still included
- Diagnostics bundle: `POST /n/{slug}/diagnostics` returns a zip (`<slug>-diagnostics.zip`) with version/runtime info, per-notebook DB file sizes, vault row count, quota usage, circuit breaker state, a full goroutine dump, and recent warn/error log lines (`recent-errors.log`, with each line's attrs such as `err`, `notebook`, `path`, `request_id`; values capped at 1024 chars) — gated by the same per-notebook circuit breaker as other mutating routes, so a tripped notebook's request also fails fast with 503; a notebook whose state DB can't currently be opened still gets a 200 with a degraded report instead
- Health page: `GET /admin/health` is a session-authenticated (not notebook-scoped) HTML page listing every notebook's breaker status (open/closed + strike/trip counts) and resource usage against its quota, plus a global quota summary line when `NOTEROOT_GLOBAL_QUOTA_BYTES` is enabled

## Architecture

```
Client → reverse proxy (TLS, forward-auth) → noteroot
                                            │
                    ────────────────────────────────────────────
                    │                       │                   │
                  vault/               .notebook/      object store (stage 7, optional)
              (markdown, git)     (resources, db, cache)
```

Every layer below HTTP is instantiated **per notebook**. Nothing is shared except a registry that rebuilds from disk.

Key components:

- **`vault`** — the single write path. Serialized per path, atomic, actor-tagged, `If-Match` guarded.
- **`index`** — disposable FTS and refs. Deletable; rebuilt from a full vault pass.
- **`state`** — durable but rebuildable: identity map, resources, locks.
- **`resources`** — pure policy, then pipeline, then store and transformer. No policy in the store.
- **`editor`** — swappable backend behind one interface, isolated from the shell.
- **`platform`** — the shared plugin/integration substrate (stage 9).

## Data layout

Two separate things live in two separate repositories:

- **The app repo** (`noteroot/`) — Go source. Has a `.gitignore`.
- **Each notebook** — user data on disk. Needs **no `.gitignore`**, because `vault/` contains only markdown and nothing app-managed lives inside it.

```
noteroot-data/                       # NOTEROOT_DATA_DIR
└── notebooks/
    └── work/                        # one notebook = one isolation unit
        ├── notebook.toml            # manifest (+ [encryption] table if enabled; never a key)
        ├── vault/                   # your notes. git repo root. markdown only.
        │   ├── index.md
        │   └── projects/
        │       └── plan.md
        └── .notebook/               # app-managed. never edit by hand.
            ├── resources/           # content-addressed blobs
            ├── cache/               # disposable
            ├── drafts/              # buffer drafts and swap
            ├── trash/               # soft deletes
            ├── backups/             # git bundles + state snapshots
            ├── plugins/             # Lua plugins (plugin.toml + plugin.lua)
            ├── integrations/        # outbound webhook configs
            ├── hooks/               # inbound webhook configs
            ├── collections.json     # saved-search collections (sealed if encrypted)
            ├── state.db
            ├── index.db
            └── platform.db          # kv, secrets, audit, API tokens (secrets live only here)
```

Three stores per notebook (state, index, platform) plus the vault. One rule: never touch `.notebook/`.

With [encryption at rest](#encryption-at-rest) enabled, notes and attachment blobs are ciphertext under opaque ids on disk, so the "`cat`/`grep` them without the app" property holds only after `noteroot decrypt` (or while you have the notebook unlocked in the app).

## Tech stack

### Runtime

| Component | Version | Why |
|---|---|---|
| Go | 1.27+ | Single static binary, no runtime deps |
| SQLite | via `modernc.org/sqlite` | Pure Go, **no cgo** |
| Docker | any | Alpine image (`git` included), non-root |
| Traefik | any | TLS termination and forward-auth |

### Libraries

**Present in the code**

| Library | Purpose | Wired up |
|---|---|---|
| `modernc.org/sqlite` | Pure-Go SQLite driver (FTS5 search index) | yes |
| `github.com/BurntSushi/toml` | `notebook.toml` parsing | yes |
| `github.com/yuin/goldmark` | Markdown rendering (GFM + footnotes) | yes |
| `github.com/microcosm-cc/bluemonday` | HTML sanitization | yes |
| `gopkg.in/yaml.v3` | Frontmatter YAML parsing | yes |
| `golang.org/x/text/unicode/norm` | NFC path normalization | yes |
| `net/http` (stdlib) | Router, using 1.22+ method patterns | yes |
| `log/slog` (stdlib) | Structured logging | yes |
| ULID identity (stdlib) | `crypto/rand` + CRC32 checksum, homegrown in `frontmatter` | yes |
| `ffmpeg` / `ffprobe` (external binary) | Image resize and video poster frames | yes (optional at runtime) |
| vim.wasm + xterm.js (vendored JS) | Real Vim running in-page | yes |
| `yuin/gopher-lua` | Sandboxed Lua plugin runtime (stage 9) | yes |
| `golang.org/x/crypto` | argon2id key derivation and XChaCha20-Poly1305 for encryption at rest | yes |

**Planned**

| Library / tool | Purpose |
|---|---|
| `fsnotify/fsnotify` | Vault watching (hint only; mtime scan is truth) |
| `golang.org/x/sync/singleflight` | Cache stampede protection |
| `hashicorp/golang-lru` | In-process cache |
| `libvips` (`vipsthumbnail`) | Higher-fidelity stills than ffmpeg (EXIF/ICC/HEIC/AVIF) |
| `restic` / `rclone` | Not used: offsite backups are shipped by the server itself over the S3 client (#267) |

### Why these

- **Pure Go, no cgo** — cross-compiles cleanly, static binaries, trivial containers. `modernc.org/sqlite` over `mattn/go-sqlite3` specifically for this; FTS5 is enabled and in use since stage 2.
- **One external tool (`ffmpeg`) for both stills and video** — ships resize and posters with zero extra build deps; the narrow `Transformer` interface lets libvips replace it later if EXIF/ICC/HEIC/AVIF fidelity becomes a need.
- **WASM Vim over embedding Neovim** — no subprocess, no RPC, no session manager; typing latency stays local. Failures fall back to a plain textarea via the circuit breaker.

## Quick start

### Requirements

- Go 1.27+
- Docker and Docker Compose (container path only)
- A reverse proxy that sets `X-Auth-User` (forward-auth) if you expose the container beyond localhost — noteroot ships no proxy of its own — or `NOTEROOT_AUTH_MODE=login` for the built-in single-user sign-in (still put TLS in front of it)

### Local

```bash
git clone git@gitlab.com:YOUR_USERNAME/noteroot.git
cd noteroot

go mod tidy
go build -o bin/noteroot ./cmd/noteroot
```

**Production-ish run** — uses your real data directory:

```bash
export NOTEROOT_DATA_DIR="$HOME/.local/share/noteroot"
NOTEROOT_AUTH_MODE=none ./bin/noteroot
# Open http://localhost:8080 — click "Create notebook…" on the welcome screen.
# Or pre-create a notebook from the command line: ./scripts/new-notebook.sh work
```

**Development run** — uses throwaway data in the project:

```bash
export NOTEROOT_DATA_DIR="$PWD/.devdata"
NOTEROOT_AUTH_MODE=none ./bin/noteroot
# Open http://localhost:8080 — click "Create notebook…" on the welcome screen.
```

Then:

```bash
curl localhost:8080/healthz
curl localhost:8080/readyz
```

### Container

```bash
mkdir -p data
NOTEROOT_AUTH_MODE=none PUID=$(id -u) PGID=$(id -g) \
  docker compose -f deploy/compose.yaml up -d --build
```

Open `http://localhost:8080` in a browser. On the first visit with no data, a **"Create notebook"** button appears — click it, give the notebook a slug (e.g. `work`), and you are ready to write.

`PUID`/`PGID` match the container's process uid/gid to your host user so the bind-mounted `data/` directory is writable without manual `chown`.

The image is Alpine with `git` (vault autocommits and backup bundles shell out to it) and `ffmpeg`/`ffprobe` (image, video and audio transforms), runs as non-root uid 1000, and publishes `127.0.0.1:8080` only. `data/` is bind-mounted to `/data` — create it with `mkdir -p data` before the first start so Docker doesn't create it root-owned. Every variable in [Configuration](#configuration) is declared as an `ENV` with its documented default, so `docker inspect` shows the whole surface; the health check follows `NOTEROOT_LISTEN` rather than a hardcoded port.

Auth defaults to `forward`: everything except `/healthz`, `/readyz`, the static shell and the HMAC-signed `/hooks/...` receiver returns 401 until a proxy sets `X-Auth-User` (that includes `GET /api/v1/notebooks`). Set `NOTEROOT_TRUSTED_PROXIES` to your proxy's address so a client that reaches the port directly cannot supply that header itself. For a local look without a proxy, set `NOTEROOT_AUTH_MODE=none`. With no forward-auth proxy but a network you do not fully trust, use `NOTEROOT_AUTH_MODE=login` (see **Authentication** under [Configuration](#configuration)); `Dockerfile` and `deploy/compose.yaml` list the `NOTEROOT_LOGIN_*` and `NOTEROOT_SESSION_*` variables, and a comment in the compose file shows how to make the hash with `docker run --rm -i noteroot noteroot hash-password`. A containerized reverse proxy should attach to the `noteroot_default` network instead of going through the published port; TLS stays your proxy's job.

#### Docker Compose examples

**Minimal local install (no authentication, localhost only):**
```yaml
# deploy/compose.yaml or your own compose file
services:
  noteroot:
    image: noteroot:${NOTEROOT_IMAGE_TAG:-latest}    # or ghcr.io/cforqol/noteroot:latest
    restart: unless-stopped
    ports:
      - "127.0.0.1:8080:8080"
    environment:
      NOTEROOT_DATA_DIR: /data
      NOTEROOT_AUTH_MODE: none   # no login required — only use behind a firewall
    volumes:
      - ./data:/data
```

**With Traefik forward-auth (production):**
```yaml
services:
  noteroot:
    image: ghcr.io/cforqol/noteroot:latest
    restart: unless-stopped
    # Do NOT publish the port directly; let Traefik reach it over the internal network.
    environment:
      NOTEROOT_DATA_DIR: /data
      # AUTH_MODE defaults to "forward" — no need to set it explicitly with Traefik.
      # PUBLIC_ORIGIN can be left unset when Traefik uses passHostHeader: true (the
      # default); noteroot derives the CSRF allowlist from the forwarded Host header.
      # Only set PUBLIC_ORIGIN if your Traefik config rewrites the Host header to an
      # internal value (e.g. "noteroot:8080"), which would cause 403 on every mutation.
      # NOTEROOT_PUBLIC_ORIGIN: https://notes.example.com
    volumes:
      - ./data:/data
    labels:
      - "traefik.enable=true"
      - "traefik.http.routers.noteroot.rule=Host(`notes.example.com`)"
      - "traefik.http.routers.noteroot.middlewares=my-forward-auth@file"
```

CI (`.github/workflows/ci.yml`) runs the Go and web suites, lints the Dockerfile, smoke-tests the image — anonymous calls must 401 under `forward`, `/healthz`, `/readyz` and the shell must answer under `forward` and `none` alike, and `/api/v1/notebooks` must answer under `none` — then publishes to `ghcr.io/cforqol/noteroot`, tagged by branch, semver and sha.

### Install as an app and offline use

noteroot is an installable web app; it must be served over HTTPS or `localhost`.

- **Desktop Chrome/Edge**: Settings → Offline → **Install…** (appears when the browser offers it) or the browser's install icon.
- **Android Chrome**: the same button, or browser menu → *Install app*.
- **iOS Safari**: Share → *Add to Home Screen* (the app shows a hint, with **Dismiss**). The service worker needs HTTPS or `localhost` on iOS too.
- **Works offline now**: the app shell loads, and notes, folder trees, tags and resized images you already opened are readable **read-only**. Writing needs a connection. Settings → Offline → **Clear cache** removes the saved copies. Locked and encrypted notebooks are never kept in the browser's local note store, and signing out, locking or deleting a notebook clears its local copies after asking when there are unsynced changes (#158). Details: [Offline mode](docs/ui-guide.md#offline-mode), [threat model](docs/threat-model.md).
- **Planned, not yet available**: offline editing and sync ([ADR 0009](docs/adr/0009-offline-editing-and-sync.md), epic #148).

## Development

Development uses [direnv](https://direnv.net/). `.envrc` is committed; `.envrc.local` is not. Dev data lives in `./.devdata` and is gitignored, so a dev run can never scribble on your real notes — `make guard` requires `NOTEROOT_DATA_DIR` to be set and warns if you point at production.

```bash
direnv allow
make setup     # air, staticcheck, govulncheck, golangci-lint
make dev       # hot reload
make check     # fmt, vet, lint, test, vuln
make help      # list targets
```

### Testing

```bash
go test ./...                  # Go (add -race for the race detector)
golangci-lint run ./...        # lint
cd web && npm run test:unit    # jest unit; use -- --maxWorkers=2 if suites time out
cd web && npm run test:integration
make build && cd web && npm run test:e2e   # Playwright against the real binary
```

The end-to-end suite runs the real `bin/noteroot`, so run `make build` first; a stale binary silently tests old code. Encrypted notebooks are covered by a name-leak sweep that fails if any path, file content, git object or database exposes a note name. Commands, single-spec runs and how to extend the sweep: [docs/testing.md](docs/testing.md). `make test-minio` (needs docker; not yet run) exercises the object-store contract and capability probe against MinIO; which S3-compatible backends are tested or expected to work: [docs/storage-compatibility.md](docs/storage-compatibility.md).

### Versioning

The version is build metadata with a single source of truth, `internal/version/VERSION` (e.g. `0.3.0+2`): the milestone `X.Y.Z` plus a build counter `N` that is bumped in each behaviour-changing commit and never reset. The final `chore(release)` commit strips `+N`, so release builds carry the bare `X.Y.Z`. Dev builds report `X.Y.Z+N` (e.g. `0.3.0+2`), the same string as the `VERSION` file, stamped by `make build`, `make docker-build` and `make docker-up` via `-ldflags` into `version.V`; an empty `V` falls back to the `VERSION` file. (It no longer comes from `git describe`.)

- The Makefile exports `APP_VERSION` (full string) and `APP_BUILD_NUMBER` (`N`); the server also exports both to its own environment at startup and logs a `version` line (`version`, `build`).
- Shown in `noteroot --version`, the `version` field of `/healthz` and `/readyz`, the diagnostics bundle and Settings → About.
- Docker: build arg `VERSION`, image label `org.opencontainers.image.version`, and compose image tag `noteroot:<version with + written as _>` (`NOTEROOT_IMAGE_TAG`, default `latest`).

## Command line

`noteroot` with no arguments runs the server. Any other command does its work and exits without starting it: `serve` (the explicit form of the default), `decrypt`, `backup-drill`, `hash-password`, `version` and `help`. `noteroot help` and `noteroot <command> --help` print usage; an unknown command or flag prints usage and exits 2 instead of starting the server. On a terminal the commands that need a password prompt for it without echo.

## Configuration

All configuration is environment variables.

| Variable | Default | Notes |
|---|---|---|
| `NOTEROOT_DATA_DIR` | `$XDG_DATA_HOME/noteroot` | Absolute path. Holds all notebooks. |
| `NOTEROOT_LISTEN` | `:8080` | Listen address. |
| `NOTEROOT_LOG_LEVEL` | `info` | `debug`, `info`, `warn`, `error`. An invalid value logs a warning and falls back to `info`. `debug` adds one trace line per index build/update/search, git command, S3 request and plugin invocation, plus the request lines for health probes and static assets. |
| `NOTEROOT_AUTH_MODE` | `forward` | Authentication mode. `forward` — a reverse proxy (e.g. Traefik) authenticates the user and sets the `X-Auth-User` request header; noteroot trusts that header. This is the right mode for Traefik/step-ca and similar setups — **you do not need to set this explicitly**, the default is already correct. `none` — no authentication at all; use only on localhost or behind a firewall you control. `login` — built-in single-user sign-in, no proxy needed (see the `NOTEROOT_LOGIN_*` rows and **Authentication** below); `X-Auth-User` is ignored in this mode. An unrecognised value fails startup. |
| `NOTEROOT_LOGIN_USER` | `` | *(login mode only)* The one user name, 1-64 printable characters. Required when `NOTEROOT_AUTH_MODE=login`; boot fails without it. |
| `NOTEROOT_LOGIN_PASSWORD_HASH` | `` | *(login mode only)* The argon2id hash (`argon2id$<salt>$<hash>`) from `noteroot hash-password`. Set exactly one of this and `NOTEROOT_LOGIN_PASSWORD_HASH_FILE`; boot fails if neither or both are set or the hash is malformed. Error messages never echo the hash. There is deliberately no plain-password variable. |
| `NOTEROOT_LOGIN_PASSWORD_HASH_FILE` | `` | *(login mode only)* Path to a file holding the hash (Docker/Kubernetes secret). Alternative to `NOTEROOT_LOGIN_PASSWORD_HASH`. |
| `NOTEROOT_SESSION_IDLE` | `8h` | *(login mode only)* Sliding idle timeout of a session (Go duration, positive). Must not exceed `NOTEROOT_SESSION_MAX`. |
| `NOTEROOT_SESSION_MAX` | `168h` (7d) | *(login mode only)* Absolute session lifetime (Go duration, positive). There is no remember-me. |
| `NOTEROOT_TRUSTED_PROXIES` | `` (unset: every peer trusted) | Comma-separated IPs/CIDRs (IPv4 or IPv6), or `none`, naming the peers allowed to supply `X-Forwarded-For`, `X-Real-IP` and `X-Auth-User`. **Unset keeps the legacy behaviour: every connecting peer is trusted.** When set, those headers are honoured only when the connecting peer (`remote_addr`) is listed; from any other peer they are ignored — `ip` falls back to the peer address, and an `X-Auth-User` identity is not accepted (401, the request line is Warn with `forwarded_identity_ignored=true`). `X-Forwarded-For` is then read right to left, skipping trusted hops; the first untrusted hop is the client. `none` trusts no peer. A malformed value fails startup; the `started` log line reports `trusted_proxies`. **Recommended in `forward` mode**, set to the proxy's address or network. |
| `NOTEROOT_PUBLIC_ORIGIN` | `` (same host) | The exact `scheme://host[:port]` that the browser uses to reach noteroot, e.g. `https://notes.example.com`. Used to validate the `Origin`/`Referer` header on every mutating request (CSRF protection). **With standard Traefik settings (`passHostHeader: true`, the default) you do not need to set this** — Traefik forwards the original `Host` header unchanged, so noteroot derives the allowed origin from the request itself. Only set it if your proxy rewrites or strips the `Host` header to an internal value (e.g. `noteroot:8080`); in that case the browser's `Origin: https://notes.example.com` would no longer match, and every save/create/delete would return 403 until you set this variable. |
| `NOTEROOT_S3_ENDPOINT` | `` (disabled) | S3-compatible endpoint URL. S3 config is all-or-nothing: all five `NOTEROOT_S3_*` required together. |
| `NOTEROOT_S3_BUCKET` | `` | Bucket name. |
| `NOTEROOT_S3_REGION` | `` | Region (part of the SigV4 scope; any value works for MinIO). |
| `NOTEROOT_S3_ACCESS_KEY` | `` | Access key ID. |
| `NOTEROOT_S3_SECRET_KEY` | `` | Secret access key. |
| `NOTEROOT_S3_PATH_STYLE` | `false` | `true` = path-style URLs (MinIO), `false` = virtual-hosted (AWS). |
| `NOTEROOT_S3_CHANGE_ENDPOINTS` | `` | Extra S3 endpoints the storage change flow (#252; migrating the store to the new location is #253, with writes paused until you restart or cancel; Settings → Server) may check or switch to, comma separated. The configured endpoint is always allowed (another bucket on it). The candidate is contacted with the server's S3 credentials, so nothing else is accepted (`403 endpoint_not_allowed`). |
| `NOTEROOT_S3_NOTES` | `false` | Opt-in (#251): with S3 configured, every note write (PUT note, plugin note write, tar import, archive import; dry runs excluded) goes to the object store first, before the local file changes; the local vault is the cache. Refused at start without the `NOTEROOT_S3_*` settings. Off: S3 holds attachments and offsite backups only and no note causes an object store call. Start check errors that are not a refusal (for example an unreadable remembered store id) answer 503, 504 or 502 like any storage failure; the check is bounded by the default write timeout. Trash goes through the store too (#247): trashing a note (DELETE note, DELETE folder) stores the trash entry and its record at `<store id>/<notebook>/trash/<name>`, removes the note's vault object, and only then moves the local file. Only opaque notebooks upload sealed ciphertext with opaque names; in an encrypted notebook with visible names the entry file is sealed but its JSON record and the key carry the note path; plain notebooks upload the file and record as plain text (the path is in the key, as for vault objects). A failure before the vault object is removed leaves the note and all local files as before (503, 504 or 502), but the store may keep the new trash entry next to the still present vault object (a retry overwrites it); a folder move that fails partway leaves the notes already moved in the trash (answered with an error; a retry continues). Entries trashed twice in one second are named `name-1.md` (counter before the extension); entries named by older versions (`name.md-1`) stay listed and removable. Permanent delete, empty trash, trash folder delete and the retention purge remove the store copy first (a store failure keeps the local entry, the next try finishes it); a trash folder delete that fails partway answers the storage error, not 200. Restore order: vault object put first, local restore next, then the trash entry is removed from the store; if that last removal fails the note is restored and a stale trash entry stays in the store (logged at WARN) until the next purge or the reconcile pass (#275). Known limit: writes and renames hold a per path lock across the store call. The locks are kept per notebook (64 per vault root, #273), so a hung store delays only writes in the same notebook whose path hashes to the same lock, for at most the per call timeout (30 s default), never other notebooks. Drafts: no caller, wire-or-drop is an open owner decision on #227 and #247. Reads and cold cache (#248): the vault directory is a cache of the object store. A warm cache never contacts the store (it is resolved lazily, so not even the start check runs). A note missing locally is fetched once from its key and cached (atomic write); a second read makes no request. A sealed file that cannot be decoded is refetched once and never served wrong; an equally damaged store copy is reported as the error. A note the store lacks is 404; a cold note with an unreachable store is 503, 504 or 502; a warm notebook reads fine while the store is down. When the local vault holds no notes, the first tree request (and the server at start, in the background) lists the notebook vault prefix with pagination and fetches the missing objects into place (Hydrate), the trash too (entries and records). A failure is returned as 503, 504 or 502, never as an empty notebook, and the next request tries again; files already present are never refetched. Opaque notebooks: objects come back under their ids and an empty manifest marks the layout; the name index is rebuilt from the sealed headers when the notebook is unlocked. The search index and the derived parts of state.db rebuild from the hydrated notes through the usual paths. Keys that do not map to a safe vault path are skipped and counted (Rejected). The cache is unbounded, with no eviction (open question 2 on #227, applied as the default). Rename and move (#274, part of #249): a plain notebook rename puts the new object under the new key first, then renames locally, then deletes the old key. A failed put changes nothing; a failed local rename drops the new key; a failed delete of the old key is logged at WARN ("stale object after rename") and not returned (the reconcile pass of #275 removes it). A note rename also fills a cache that is not marked complete first (the fill runs when a completion marker is missing), so a name taken only in the store is a conflict (409); a cache marked complete is trusted and makes no store request. A folder rename does the same for every note: the cache is warmed first, each file is copied, all new objects are dropped on any failure, and the old ones are removed after the local rename. A note present only in the store is fetched before its rename. Opaque layout: ids do not change so no object moves, but each renamed note's sealed header is re-sealed with the new name and put to the store before the name index saves; a failure restores the previous object. A store failure answers 503, 504 or 502 and the note or folder stays where it was. Reconcile (#275, part of #249; `internal/vault/reconcile.go`, `internal/httpapi/reconcile.go`): removes objects the cache no longer references (leftovers of failed deletes, renames, restores and conversions). It runs at start after the cache fill and on demand (`POST /n/{slug}/storage/reconcile`), and needs a complete cache (both completion markers), else it answers 409 (`ErrCacheIncomplete`). An object is referenced when the cache holds the file it stands for (note, sealed id file, trash entry or its record) and is never touched. An unreferenced object is removed only when a referenced local file holds exactly its bytes (the renamed note, the trashed copy, the restored note); otherwise it is kept and counted as kept, because a file removed from the cache outside the server must not take the only copy. In an opaque notebook an object keyed by a note name (plaintext left by a conversion) is removed when the name index knows the note and kept otherwise; a locked opaque notebook is not judged. Trash entries: the record is removed before the object. Each vault object is judged again under the write lock of its path right before its delete (still unreferenced, copy read again); a trash entry is rechecked (not back in the local trash, copy read again) before removal. An object younger than the grace period (`vault.DefaultReconcileGrace`, 10 minutes) is never judged and is counted as recent, because a write, rename, trash move or restore puts its object before the local file changes; leftovers of a failed delete are therefore removed by a run at least ten minutes later (next start or on demand). An object with no known age counts as young. Keys that map to no vault path are left alone. The deletes are independent, so a kill part way is finished by the next run; the pass is idempotent. A failed delete is counted and retried next run. A restore that failed locally after the store put leaves the note in the local trash; the pass removes the vault object the restore put (the local trash entry stays) and a retry of the restore puts it again. It logs counts only (referenced, deleted, kept, recent, failed); the route answer has the same fields. Not covered: state.db content that cannot be derived from notes, the notebook list and platform.db (#230, backups), cache eviction, drafts. Conversion (#276, part of #249; `internal/crypt` `ConvertFileHook`, `internal/vault/convert_opaque.go`, `trash_convert.go`, `internal/notebooks/convert.go`): with the opt-in an encryption conversion (enable, decrypt, hide names) keeps the store in step. Before it lists what to convert, a conversion with the store first fills a cache that is not marked complete (vault and trash, as the start fill does), so a note only the store holds is converted and its plaintext object does not stay; this step pauses and retries like any store call. In place conversions (visible names, trash objects, plain vault Convert) put the converted bytes at the same key before the local file is replaced. Opaque encrypt: the sealed id object is put before the id file appears, and the name keyed plaintext object is removed after the manifest is saved and the plain file removed (Flush); opaque decrypt: the plain named object is put first and the id keyed object removed after the flush. Trash entries moving between plain and opaque names: the new entry (object and record) is put, then the old entry removed; a failure keeps both local forms and the retry finds the twin. At the end of a run (Finish) one listing removes leftovers a killed run could not remove: id objects the index does not know, and name keyed objects of notes the index knows that have no plain file; objects of notes still to convert are never touched. Every store call of the run pauses and retries after a pause (1, 2, 4 up to 30 seconds) and progress reports `paused`. An outage (unavailable) pauses without a ceiling and ends when the store returns or the server stops; a store that times out ten times in a row on one step stops the run with that error (job `failed`, resume continues); the owner can stop it with the cancel route (#278: POST encryption/cancel, job state canceled, resumable). A refusal (access denied, bad key) is not waited for and fails the run with the path. `job.paused` is cleared when the job ends in any state. A killed run is resumed by the existing pending marker and ends with the store holding exactly one object per note. A decrypt killed part way and resumed finishes the notes it had already decrypted (the sealed copy is still the source), so no sealed object stays in the store or on disk; a retry after a failed manifest flush does not decrypt twice. Logs: pause WARN lines carry notebook, direction, attempt and reason only; resume logs the pause length; a stop while paused is logged. Not covered: resources blobs (already outside the conversion for remote stores), git history. Notebook rename and delete (#279, #280): all notebooks share one bucket, each under `<store id>/<slug>`. Rename copies every object to the new slug prefix, renames the directory, then removes the originals; a store failure before the local rename changes nothing (503, 504, 502 or 423) and a name already used in the store answers 409. A failed delete of an old object is logged (WARN) and its old prefix is recorded in `store-cleanup.json` (data directory); it is retried at start and before any notebook is created, renamed or deleted, and a failed cleanup refuses that operation (503, 504, 502) so a slug is never reused over leftovers; a prefix whose notebook is registered again is dropped untouched. The list is only ever applied to the whole prefix of one notebook slug under the store id (store id, slug, trailing slash); any other entry (a sub prefix, the store root, the `archived_notebooks` area, another store id) is dropped with a WARN and never deleted. A damaged file is set aside as `store-cleanup.json.damaged` and a new list starts; the file is written with an fsync before the rename. An original that cannot be carried over is kept and logged at ERROR (it may be the only copy; no automatic cleanup). The archive prefix must be empty: a second delete of the same slug in one second answers 409 and the notebook stays. Accepted limits: no lock covers a move, so a note deleted during the copy comes back at the new prefix (reconcile removes it) and a request that resolved the old slug just before the rename may leave one orphan object under the old prefix. Delete moves the objects to `<store id>/archived_notebooks/<slug>-<unixtime>` (nothing is erased; restoring is a manual operator step). Details in `docs/architecture.md` section 12b. Startup capability probe: built (#236; see the S3 settings in docs/storage-compatibility.md). Read-only switch and banner: see the rows below (#231). With the opt-in, note paths are object keys visible to the bucket operator (#269): Settings → Encryption shows a polite live warning (from the encryption status field `keysVisible`, not carried by the notebook list) and the server logs one WARN per notebook with plain names at start; hide file names to avoid it. |
| `NOTEROOT_S3_FAIL_AFTER` | `3` | Only with `NOTEROOT_S3_NOTES` (#231): consecutive notes-store failures (unavailable, timeout, access denied) after which notes go read-only. Zero or negative takes the default. |
| `NOTEROOT_S3_RECOVER_AFTER` | `2` | Only with `NOTEROOT_S3_NOTES` (#231): consecutive successes needed before notes are writable again. Zero or negative takes the default. |
| `NOTEROOT_S3_PROBE_SECONDS` | `5` | Only with `NOTEROOT_S3_NOTES` (#231): base delay in seconds of the background probe while read-only; doubles after each failed call made when a probe is due, up to 5 minutes. Zero or negative takes the default. |
| `NOTEROOT_S3_PRESIGN_TTL` | `` (empty = 15m) | Presigned upload/read URL lifetime (Go duration, capped at 168h). |
| `NOTEROOT_QUOTA_BYTES` | `0` (unlimited) | Per-notebook storage quota in bytes; uploads past the quota fail with 507. |
| `NOTEROOT_GLOBAL_QUOTA_BYTES` | `0` (unlimited) | Ceiling on resource storage (committed + in-flight reservations) summed across every notebook, on top of each notebook's own `NOTEROOT_QUOTA_BYTES`; uploads past it fail with 507. Covers the same resource/blob bytes `NOTEROOT_QUOTA_BYTES` already tracks — not a filesystem total of `NOTEROOT_DATA_DIR` (vault markdown, git history, and database files aren't counted). Must be >= 0. |
| `NOTEROOT_GC_INTERVAL` | `24h` | How often the background resource GC sweep runs (Go duration). |
| `NOTEROOT_BREAKER_THRESHOLD` | `5` | Consecutive 5xx responses on a notebook's routes before its circuit breaker trips open. Must be >= 1. |
| `NOTEROOT_BREAKER_COOLDOWN` | `30s` | How long a tripped notebook circuit breaker stays open before half-opening for one probe request (Go duration). Must be positive. |
| `NOTEROOT_BACKUP_SCHEDULE` | `` (disabled) | Interval between automatic backups of every notebook (Go duration, e.g. `24h`). Empty or `0` disables the scheduler; an invalid value fails startup. |
| `NOTEROOT_BACKUP_SIGNING_KEY` | `` (unset) | Key text for signing each backup manifest with HMAC-SHA256, at least 32 bytes (create one with `openssl rand -hex 32`). Separate from note encryption keys and authentication secrets. Unset: backups still run, the manifest has no HMAC and a warning is logged once per backup run. A shorter key is refused at startup with an error naming this variable, never the key. Setting this and `NOTEROOT_BACKUP_SIGNING_KEY_FILE` together is an error. Also read by `noteroot backup-drill`. See [architecture.md](docs/architecture.md) §11 (#265). |
| `NOTEROOT_BACKUP_SIGNING_KEY_FILE` | `` (unset) | Path to a file holding the backup signing key (for a secret store mount); a trailing newline is trimmed. Same rules as `NOTEROOT_BACKUP_SIGNING_KEY`. |
| `NOTEROOT_PLATFORM_SNAPSHOT_SCHEDULE` | `1h` | Interval between sealed `platform.db` snapshots to S3 (#230; Go duration). `0` disables the schedule and the final snapshot at shutdown; restore at boot still runs when S3 and the signing key exist. Needs S3 and `NOTEROOT_BACKUP_SIGNING_KEY` (boot warning when missing). |
| `NOTEROOT_PLATFORM_SNAPSHOT_KEEP` | `8` | Number of `platform.db` snapshots kept per notebook (minimum 1); pruned only after a verified upload. |
| `NOTEROOT_DRILL_SCHEDULE` | `` (disabled) | Interval between scheduled restore drills (Go duration, e.g. `168h`). Empty or `0` disables them; an invalid or non-positive value fails startup, like `NOTEROOT_BACKUP_SCHEDULE`. Each run drills the latest saved backup manifest of every notebook in the background, 15 minutes at most per notebook, skipping backups over 2 GiB. See **Scheduled restore drills** under Backups below and [architecture.md](docs/architecture.md) §11 (#266). |
| `NOTEROOT_TLS_CA_FILE` | `` (disabled) | Path to a PEM file of extra CA certificate(s) to trust for every outbound request this server makes to another service (Karakeep, Slink, S3-compatible storage). Added to the system trust pool, not a replacement for it — only needed behind a private/internal CA. |
| `NOTEROOT_TLS_CLIENT_CERT_FILE` | `` (disabled) | Path to a PEM client certificate presented for mTLS on the same outbound requests. Must be set together with `NOTEROOT_TLS_CLIENT_KEY_FILE`. |
| `NOTEROOT_TLS_CLIENT_KEY_FILE` | `` (disabled) | Path to the PEM private key matching `NOTEROOT_TLS_CLIENT_CERT_FILE`. |
| `NOTEROOT_ENCRYPTION_PASSWORD` | `` (unset) | Read only by the offline `noteroot decrypt` and `noteroot backup-drill` commands (see [Encryption at rest](#encryption-at-rest)) as the notebook password, after `--password-file` and before one line on stdin. The server never reads it; encryption itself is configured per notebook in Settings → Encryption, not through the environment. |
| `PUID` | `1000` | *(Docker only)* uid the server process runs as inside the container. Set to your host user's uid (`id -u`) so the container can write to a bind-mounted data directory. |
| `PGID` | `1000` | *(Docker only)* gid the server process runs as inside the container. Set to your host user's gid (`id -g`). |

**Authentication.** There are three modes. `forward` (default) and `none` are described further down; `login` is a built-in single-user sign-in for setups without a forward-auth proxy ([ADR 0005](docs/adr/0005-login-auth-mode.md)).

*Login mode* (`NOTEROOT_AUTH_MODE=login`) is separate from `forward`, not a hybrid: `X-Auth-User` is ignored, so a mis-set proxy header can never sign anyone in. It needs `NOTEROOT_LOGIN_USER` and exactly one of `NOTEROOT_LOGIN_PASSWORD_HASH` / `NOTEROOT_LOGIN_PASSWORD_HASH_FILE`; startup fails (exit 1, a `fatal` line) when the user or hash is missing or malformed, or when both hash sources are set, and the error never contains the hash. Make the hash with `noteroot hash-password`: it reads the password from **stdin only** (never argv, so it stays out of shell history and process lists), requires at least 12 characters, and prints `argon2id$<salt>$<hash>`:

```bash
noteroot hash-password            # type the password, press Enter
docker run --rm -i noteroot noteroot hash-password
```

The server never holds the clear password. A lost password is fixed by setting a new hash and restarting: there is no email reset and no first-run setup page. Sessions are server-side and in memory, so a restart signs everyone out; only the SHA-256 of each token is kept. The cookie `nr_session` is `HttpOnly`, `SameSite=Strict`, `Path=/`, and `Secure` when the request is HTTPS (TLS terminated by noteroot, an `https://` `NOTEROOT_PUBLIC_ORIGIN`, or `X-Forwarded-Proto: https` from a trusted proxy). Sessions expire after `NOTEROOT_SESSION_IDLE` without use (default 8h, sliding) or `NOTEROOT_SESSION_MAX` in total (default 7d). Failed sign-ins are throttled to 5 per minute per client IP and 30 per minute overall, checked before the password is verified. Scoped API tokens (`Authorization: Bearer nrk_...`) are unchanged and are not accepted as a UI session. Endpoints are in [docs/api.md](docs/api.md#login-mode-session-endpoints). Security notes: TLS is your job (a password sent over plain HTTP is readable on the network); one user only, no roles; `X-Forwarded-For` is trusted for the throttle only per `NOTEROOT_TRUSTED_PROXIES`.

*Forward and none.* In these modes noteroot does not manage user passwords. It relies on an external reverse proxy (e.g. Traefik, Caddy, nginx) to perform authentication and set the `X-Auth-User` request header on success; noteroot trusts that header as it arrives — it does not strip a client-supplied value itself, so the proxy must — and with `NOTEROOT_TRUSTED_PROXIES` set to the proxy's address, noteroot also refuses the header from any other peer, so a client that bypasses the proxy gets 401 instead of choosing its own identity (unset, every peer is trusted, as before). Set `NOTEROOT_AUTH_MODE=none` for local development or trusted-LAN deployments where no proxy is involved. Mutations are CSRF-gated server-side (content-type gate + Origin/Referer allowlist; no CORS is ever granted; the only session cookie is the login-mode `nr_session`, and there a cookie-authenticated write without `Origin` or `Referer` is refused with 403). Only `/healthz`, `/readyz`, the static shell and, for the sign-in UI, `GET /api/v1/auth/session` and `POST /api/v1/auth/login` are deliberately **unauthenticated**, so orchestrators can reach them. `GET /api/v1/notebooks` requires authentication like every other API route (slugs, names and lock state are metadata about notes; behind forward-auth the browser request carries the identity anyway), so unauthenticated callers such as monitoring get 401 — probe `/readyz` instead. The route table is enforced by `internal/httpapi/route_audit_test.go`, which parses `server.go`:

| Routes | Access |
|---|---|
| `GET /healthz`, `GET /readyz`, static shell `/`, `GET /api/v1/auth/session`, `POST /api/v1/auth/login` | open (login is throttled; outside login mode it answers 404) |
| `POST /hooks/{slug}/{name}` | open to the network, HMAC-signed: a bad or missing signature is rejected, an unknown hook is 404 |
| `/api/v1/n/{slug}/...` | bearer token with scopes (no forward-auth, no CSRF) |
| everything else, including `GET /api/v1/notebooks` and `POST /api/v1/auth/logout` | `forward`: `X-Auth-User`; `login`: a valid `nr_session` cookie; plus CSRF checks on mutations |

A browser that loads the shell without an authenticated identity shows "Could not start" under `forward`; under `login` it shows the sign-in form.

**With Traefik (and most standard reverse proxies), you typically need zero noteroot-specific configuration** — `AUTH_MODE=forward` is the default, and `PUBLIC_ORIGIN` can be left unset as long as Traefik forwards the original `Host` header (`passHostHeader: true`, which is Traefik's default). noteroot then derives the CSRF allowlist from the request's own `Host` header, which already matches what the browser sends as `Origin`.

## Extensibility

Plugins and integrations are different things ([glossary](docs/architecture.md#plugins-vs-integrations)): plugins extend the app itself (mostly front end), integrations connect it to external services. Plugins come in two kinds, integrations in one; all share one substrate.

| | Front-end plugins | Server-side (Lua) plugins | Integrations |
|---|---|---|---|
| What | Internal extension, front end | Internal extension, server-side | Connection with an external service |
| Examples | Calendar, Pomodoro timer, HTML renderer | Tagger, word count, theme (`plugins/`) | Webhooks (outbound/inbound), Karakeep, Slink, S3 |
| Runs | In the browser (ES modules in `web/plugins/<id>/plugin.js`) | In-process, sandboxed Lua | Server calls the service (or is called by it) |
| Configured by | Per-notebook toggle in Settings → Plugins (browser-local) | `.notebook/plugins/<dir>/` | Environment variables, `.notebook/integrations/` and `.notebook/hooks/` TOML, secrets in platform.db |
| Talks via | DOM and browser storage | Capabilities and events | HTTP and signed webhooks |
| Can touch UI | Yes (it is UI) | Yes, status panels | No |
| Identity | None needed (runs as the signed-in user) | Declared permissions | Scoped API token / HMAC secret |

Front-end plugins follow one manifest contract and register into a registry (`web/lib/plugin-registry.js`, [ADR 0010](docs/adr/0010-plugins-vs-integrations.md)); their code lives in `web/plugins/<id>/plugin.js` and the service worker's plugin precache list is generated (`make plugins`). Guide: [Writing a front-end plugin](docs/writing-a-plugin.md).

**Server-side (Lua) plugins** live in `.notebook/plugins/<dir>/` with a `plugin.toml` manifest (name, version, entry, permissions) and a `plugin.lua` entry point — both git-friendly, neither containing a secret. Capabilities (`note:read`/`write`, `kv`, `ui.set_panel`, `fm.parse`/`build`) are permission-checked at call time with the same `resource:action[:qualifier]` grammar as API tokens; plugins are **read-only by default** and grouped by risk at approval. Commands are human-triggered over `POST /n/{slug}/plugins/{name}/commands/{command}`; hooks subscribe to the notebook's event bus (coalesced, actor-suppressed, depth-limited); panels land in platform.db and render in the UI's status strip. Everything runs async with a timeout and a circuit breaker, so no plugin can block a save. `POST /n/{slug}/plugins/reload` picks up an edited directory without a restart.

**Integrations** come in two halves, configured by files under `.notebook/integrations/` (outbound) and `.notebook/hooks/` (inbound). Outbound deliveries are signed POSTs (`X-Noteroot-Signature: sha256=` + HMAC) carrying the event's hop depth; inbound webhooks verify the same signature (GitHub's `X-Hub-Signature-256` works too) and write through the real write path with `hook:` attribution, continuing the chain one hop deeper — a service that echoes deliveries back terminates at the depth limit. Secrets live in platform.db, set over the authenticated API, rotated in place.

The three proof plugins — frontmatter **tagger**, status-bar **word count**, **theme** — ship in the repo's `plugins/` directory: copy one into a notebook, reload, done.

## Roadmap

Stages 0–8 are the app. Stage 9 is a menu, not a queue.

- **1** — vault walk, markdown rendering, sanitizer, read-only UI
- **2** — FTS5 index and search
- **3** — write path, buffer/lock, crash pad, phone editor, git autocommit
- **4** — vim mode running in-page, with circuit-breaker failover
- **5** — resources: policy, local store, upload journal
- **6** — transforms: image resize, video posters
- **7** — object storage with presigned upload and authenticated reads
- **8** — dedup, rename/move, quota, backups, import/export (restore drills: manual in #264, scheduled in #266)
- **9** — plugins and integrations ✓ shipped: server-side (Lua) plugins (sandbox, tokens, bus), webhook integrations, and front-end plugins. The front-end plugin contract and registry are in (#179, umbrella #177, milestone 0.4.0); the plugin directory layout and generated precache are in (#180); Settings rows follow (#181, #182); documentation and the plugin guide (#183)
- **Encryption at rest** (#93) — phases 1 and 2 ✓ shipped: per-notebook, opt-in, notes/trash/local attachments, git history archived encrypted, in-memory search index, encrypted transform cache and backups, opaque names on disk (#192, including converting older encrypted notebooks on request, #218), offline `noteroot decrypt`. Open: S3 blobs, password change and key rotation

### Deferred

Everything below is deliberately out of scope until the core is good:

- End-to-end (zero-knowledge) encryption — the server must read notes to render, index and commit them, so `zk` would roughly double the code paths. Per-notebook [encryption at rest](#encryption-at-rest) covers the stolen-disk/backup case instead; it does not defend against a compromised running server
- Note sharing and a public wiki view
- AI features, embeddings, and vector search — the grounded assistant is designed but not built: [design](docs/design/ai-assistant.md), [ADR 0008](docs/adr/0008-ai-assistant-sidecar.md) (#237)
- Local-first replication — a crash pad covers the realistic loss cases
- Plugin updates and a marketplace (for server-side (Lua) plugins and front-end plugins); user-installed front-end plugins

## Non-goals

- Multi-user and per-user isolation
- Real-time collaborative editing
- A block-based editor
- Native desktop or mobile clients
- Absorbing other tools — Karakeep stays Karakeep, it just syncs in
- Recovering a forgotten encryption password — no escrow, no reset; keep the password (or a `noteroot decrypt` copy) safe

## Decisions

Architecture decisions live in `docs/adr/`:

- `0001` — no local-first (superseded by 0009)
- `0002` — `state.db` is rebuildable
- `0003` — local storage and the consolidated app directory
- `0004` — per-notebook encryption at rest
- `0005` — single-user `login` auth mode (#88)
- `0006` — opaque names, sizes and metadata for encrypted notebooks (#192)
- `0007` — S3 as the durable store, local disk as a disposable cache (#225; implementation #226-#233)
- `0008` — grounded AI assistant as an out-of-process sidecar (#237; implementation #238-#244, proposed)
- `0009` — offline editing with an IndexedDB store and outbox, superseding 0001 (#149; implementation #150-#162; conflict handling and at-rest mechanism proposed)
- `0010` — plugins vs integrations and the front-end plugin model (#178; implementation #179-#183; guide: [writing-a-plugin](docs/writing-a-plugin.md))
- `0011` — phone sheets show one view at a time, switched from a bottom dock (sidebar: Notes, Daily, Tags, Collections, Trash; note panel: Contents, Links, Tags, Info)

Full reference: `docs/architecture.md`. Also `docs/design/ai-assistant.md`, `docs/storage-compatibility.md`, `docs/threat-model.md` and `docs/schema/frontmatter.json`.

## Contributing

Single-maintainer project.

Expect strict review on two things in particular: **atomic writes** and **failure containment**. Those are the properties the whole design rests on.

## License

MIT + Commons Clause — see [LICENSE](LICENSE).
