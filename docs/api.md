# HTTP API for other services

How another program reads and writes a notebook's notes. This is the
bearer-token machine API (#70, #91); the browser UI uses the session routes
(forward-auth header or, in login mode, a session cookie), which are not a
stable interface.

## Authentication

1. A person signed in through the proxy creates a token for **one
   notebook**: `POST /n/{slug}/tokens` with
   `{"name": "ci", "scopes": "note:read search:read"}`. The response
   carries the secret (`nrk_...`) **once**; only its SHA-256 hash is stored,
   so a lost token is revoked (`DELETE /n/{slug}/tokens?id=`) and replaced,
   never recovered. `GET /n/{slug}/tokens` lists names, scopes and last use,
   never secrets.
2. The service sends `Authorization: Bearer nrk_...` on every request. There
   is no forward-auth header, cookie or CSRF token on this surface.
3. A missing, unknown or revoked token is `401 invalid token`. A valid token
   without the route's scope is `403` with `{"error":"forbidden","missing":"note:write"}`.

Writes are attributed to the credential (`token:<name>`) in the audit trail
and on the event bus.

## Health and version

`GET /healthz` and `GET /readyz` are unauthenticated and carry a `version`
field: the build version string (#198). A release build reports the bare
`X.Y.Z`; a dev build reports `X.Y.Z+N` (milestone, build counter), e.g.
`0.3.0+2`. The same value appears in
`noteroot --version`, the diagnostics bundle and Settings → About.

## Login-mode session endpoints

Only meaningful with `NOTEROOT_AUTH_MODE=login` (#88, [ADR 0005](adr/0005-login-auth-mode.md)).
They are for the browser UI, not for other services: a service uses an API
token (above), and a bearer token is not accepted as a UI session. In
`forward` and `none` modes `login` and `logout` answer `404 {"error":"login mode is not enabled"}`.

| Method | Path | Auth |
|---|---|---|
| `GET` | `/api/v1/auth/session` | open |
| `POST` | `/api/v1/auth/login` | open, throttled |
| `POST` | `/api/v1/auth/logout` | session cookie |

**`GET /api/v1/auth/session`**: always `200`
`{"mode":"login","authenticated":true,"user":"alice"}`. `mode` is `forward`,
`none` or `login`; `authenticated` is false (and `user` null) when the
request has no live session, which is how the UI decides to show the
sign-in form.

**`POST /api/v1/auth/login`**: body `{"username","password"}` (JSON, max 4 KiB,
no unknown fields).

| Status | Meaning |
|---|---|
| `204` | Signed in. `Set-Cookie: nr_session=...; HttpOnly; SameSite=Strict; Path=/` (plus `Secure` over HTTPS), `Max-Age` = `NOTEROOT_SESSION_MAX`. |
| `400` | Malformed body. |
| `401` | `{"error":"invalid credentials"}`: the same answer for a wrong user and a wrong password. |
| `429` | `{"error":"too many attempts, try again later"}` with `Retry-After` (seconds). 5 failures per minute per client IP, 30 per minute overall; the check happens before the password is verified. |

**`POST /api/v1/auth/logout`**: no body; `204`, the session is removed and the
cookie cleared. Without a valid session it answers `401 {"error":"unauthenticated"}`.

**Cookie writes.** In login mode every other route answers
`401 {"error":"unauthenticated"}` without a valid `nr_session`. A mutating
request authenticated by the cookie must carry `Origin` or `Referer` (browsers
always do); without either it is `403 {"error":"origin required"}`, on top of
the usual content-type and origin checks. The session slides forward on use
(`NOTEROOT_SESSION_IDLE`, default 8h) up to `NOTEROOT_SESSION_MAX` (default 7d).

## Scopes

`resource:action[:qualifier]`, space or comma separated. `*` may replace the
resource or action. A qualifier narrows the grant: `note:read:projects/*`
reads only notes under `projects/`, and the request must then name a path
the qualifier matches. A path qualifier is matched against the normalized
path (`.`, `..`, `//` and `\` resolved), not the raw `?path=` value, so
`?path=projects/../a.md` does not satisfy `note:write:projects/*`. A path that
cannot be normalized matches no qualified grant, so a qualified token cannot
reach outside its subtree. A malformed scope rejects the whole list (a typo can
never widen access).

## Routes

Every route is under `/api/v1/n/{slug}` and uses the same handler, request
and response shapes as its browser counterpart. "Qualifier" is the request
value the scope's qualifier is matched against.

| Method | Path | Scope | Qualifier |
|---|---|---|---|
| `GET` | `/api/v1/n/{slug}/note` | `note:read` | `path` |
| `PUT` | `/api/v1/n/{slug}/note` | `note:write` | `path` |
| `PATCH` | `/api/v1/n/{slug}/note` | `note:write` | `path` |
| `DELETE` | `/api/v1/n/{slug}/note` | `note:write` | `path` |
| `GET` | `/api/v1/n/{slug}/raw` | `note:read` | `path` |
| `GET` | `/api/v1/n/{slug}/search` | `search:read` | — |
| `GET` | `/api/v1/n/{slug}/tree` | `tree:read` | — |
| `GET` | `/api/v1/n/{slug}/trash` | `trash:read` | — |
| `GET` | `/api/v1/n/{slug}/trash/note` | `trash:read` | `name` |
| `POST` | `/api/v1/n/{slug}/trash/restore` | `trash:write` | `name` |
| `GET` | `/api/v1/n/{slug}/resources` | `resources:read` | — |
| `GET` | `/api/v1/n/{slug}/resources/stats` | `resources:read` | — |
| `GET` | `/api/v1/n/{slug}/resources/{sha}` | `resources:read` | `{sha}` |
| `GET` | `/api/v1/n/{slug}/resources/{sha}/thumb` | `resources:read` | `{sha}` |
| `GET` | `/api/v1/n/{slug}/resources/{sha}/poster` | `resources:read` | `{sha}` |
| `GET` | `/api/v1/n/{slug}/resources/{sha}/refs` | `resources:read` | `{sha}` |
| `GET` | `/api/v1/n/{slug}/resources/{sha}/verify` | `resources:read` | `{sha}` |
| `DELETE` | `/api/v1/n/{slug}/resources/{sha}` | `resources:write` | `{sha}` |
| `GET` | `/api/v1/n/{slug}/export` | `export:read` | — |
| `GET` | `/api/v1/n/{slug}/note/export/archive` | `export:read` | `path` |
| `POST` | `/api/v1/n/{slug}/export/jobs` | `export:read` | — |
| `GET` | `/api/v1/n/{slug}/export/jobs/{id}` | `export:read` | — |
| `GET` | `/api/v1/n/{slug}/export/jobs/{id}/download` | `export:read` | — |
| `DELETE` | `/api/v1/n/{slug}/export/jobs/{id}` | `export:read` | — |
| `POST` | `/api/v1/n/{slug}/backup` | `backup:write` | — |
| `POST` | `/api/v1/n/{slug}/storage/reconcile` | `backup:write` | — |
| `GET` | `/api/v1/n/{slug}/backup/drill` | `backup:read` | — |
| `POST` | `/api/v1/n/{slug}/backup/drill` | `backup:write` | — |
| `GET` | `/api/v1/n/{slug}/backup/offsite` | `backup:read` | — |
| `GET` | `/api/v1/n/{slug}/collections` | `collections:read` | — |
| `GET` | `/api/v1/n/{slug}/collections/{id}/notes` | `search:read` | — |
| `POST` | `/api/v1/n/{slug}/collections` | `collections:write` | — |
| `PATCH` | `/api/v1/n/{slug}/collections/{id}` | `collections:write` | — |
| `DELETE` | `/api/v1/n/{slug}/collections/{id}` | `collections:write` | — |
| `POST` | `/api/v1/n/{slug}/encryption/cancel` | `encryption:write` | — |

Not on this surface, by design: folder create/move/delete (a path-qualified
scope cannot describe a whole subtree), notebook create/rename/delete,
token management, plugins and integrations. Those need a signed-in person.

A note on words: **integrations** are connections between noteroot and
external services (webhooks, Karakeep, Slink, S3), configured on the server;
they are not plugins. Their session routes keep the `integrations` name
(`/api/v1/integrations/*`, `/n/{slug}/integrations`, `/hooks/{slug}/{name}`):
the routes were not renamed and there are no aliases. Plugins (front-end
plugins, which run in the browser and have no API, and server-side (Lua)
plugins, under `/n/{slug}/plugins`) are a separate thing; see
[ADR 0010](adr/0010-plugins-vs-integrations.md).

### Idempotent writes (`Idempotency-Key`, #159)

Note `PUT`, `PATCH`, `DELETE` and folder `POST`, `PATCH`, `DELETE` accept an
optional `Idempotency-Key` header (1-128 characters of `A-Z a-z 0-9 . _ : -`,
else `400`). Without it nothing changes. Auth, the CSRF Origin/Referer check
and the notebook breaker run before the key is looked at, so a key never
bypasses them.

- The first request with a key runs normally. When it answers 2xx, the status,
  `Content-Type`, `ETag` and body are stored in the notebook's `state.db`
  (the response only, never the request body; it names the note path, so an encrypted notebook ignores the key and keeps nothing).
- The same key with the same request (method, path and query, user,
  `If-Match`/`If-None-Match`, body) returns the stored answer, adds
  `Idempotent-Replayed: true`, and applies nothing again: no second write, no
  second git commit. This includes a delete replayed after the note is in the
  trash.
- The same key with a different request answers `422` and applies nothing.
- A different key for a create that already happened is a new request: with
  `If-None-Match: *` it answers `412` and overwrites nothing.
- An answer over 64 KiB is not stored (a warning is logged), so its replay is applied again.
- Failures (non-2xx) are not stored, so they can be retried with the same key.
- Keys are kept for 7 days and pruned on write. After that a replay is a normal
  request, which `If-Match` / `If-None-Match` still make safe. Keys are not
  secrets but are never logged with note content. The retention is fixed for
  now.

## Archive import (browser API)

`POST /n/{slug}/import/archive` (#140) imports notes and their attachments
from a foreign archive (`.zip`, `.tar`, `.tar.gz`/`.tgz`; RAR and 7z are disabled for now).
It is a forward-auth route used by the UI (CSRF-protected, not on the bearer
token surface above); a noteroot export goes through `POST /n/{slug}/import`
instead.

Query: `dest=<folder>` (target folder inside the notebook, default the root),
`dry_run=true` (preview, nothing written), `name=<filename>` (original file
name, used to pick the format when the body is raw). The body is the raw
archive or a multipart `file` field.

```json
{"dryRun": true, "format": "zip",
 "notes": [{"source": "a/b.md", "path": "dest/b.md", "status": "created",
            "message": "", "attachments": 2, "skippedRefs": 1}],
 "summary": {"notes": 1, "attachments": 2, "skippedRefs": 1, "errors": 0}}
```

- Notes are `.md`, `.markdown`, `.txt`, `.html`, `.htm`. A non-markdown note
  gets a `# <file title>` header followed by the whole original body.
- Attachment references (markdown links/images and `<img src>`) are resolved
  relative to the note, then the archive root, then by file name anywhere in
  the archive, so the resource folder can have any name. Resolved files are
  uploaded through the normal resource pipeline (policy, quota, dedup,
  journal) and the reference is rewritten to the resource link. A reference
  that cannot be resolved is left as written and counted in `skippedRefs`.
- An existing note is never overwritten: the new note's name gets ` (2)`.
- Attachment name and type (#191): if the archive contains noteroot's
  `resources.json` manifest (written by the zip download below), each
  attachment keeps its original filename and MIME type. Without it the
  filename is the member's own name and the MIME is taken from the
  extension, then content sniffing (`http.DetectContentType`), then
  `application/octet-stream` (logged at Warn, `attachment type unknown`).
  The manifest is only a hint: a malformed one is ignored with a Warn, the
  MIME is still checked against the resource policy and SVG is still
  rejected. Note links to imported attachments are rewritten to the new
  `/n/<slug>/resources/<sha>`.
- Extraction limits: 10000 entries, 50 MiB per entry, 2 GiB total. Path
  traversal, absolute paths and duplicate entries are rejected; symlinks and
  OS metadata (`__MACOSX`, `.DS_Store`) are ignored; password-protected
  archives are rejected. A bad archive writes nothing.
- Errors: `400` corrupt, unsafe, encrypted or no notes found; `413` too
  large; `415` unsupported type; plus `423`/`507` as elsewhere.

## Zip download of notes (browser API)

`GET /n/{slug}/export/selection?attachments=1` (#190) streams the selected
notes as a zip. With `attachments=1`, each referenced resource is written at
exactly the path its note links to: a site-absolute link
`/n/<slug>/resources/<sha>` becomes the entry `n/<slug>/resources/<sha>`, a
relative link is resolved against the note's folder; query and fragment are
dropped and percent-escapes decoded; one entry per distinct path. Path
traversal and entries that collide with a note are rejected (Warn). Notes are
exported unchanged. The legacy `resources/<sha>` entries are no longer
written. `resources.json` (sha, original filename, MIME, size) is still
included and is read back by archive import.

## Notebook tags (browser API)

`GET /n/{slug}/tags` (#222) answers `200` with the tags body once the
notebook's index is up to date. When the first index build is still running
after 500 ms, it answers instead. This holds for plain notebooks and, since
#258, for encrypted notebooks after unlock:

```
202 Accepted
Retry-After: 1
{"building": true, "indexed": 1200, "total": 5100}
```

The build usually already runs by then: opening the notebook (`GET
/n/{slug}/tree`) starts it in the background (#257). Encrypted notebooks are
not warmed that way: their build starts on the first tags request after unlock.

`indexed` is the number of notes read so far and `total` the number found.
It never carries a partial tag list. Repeat the request (the web UI polls
every second); requests join the same build, and the final one answers `200`.
If the build fails, one request gets `500` `{"error":"index update failed"}`
and the next one retries. Locking an encrypted notebook cancels a running
build; unlocking again starts a fresh one. A locked notebook still returns
empty tags. Search and note open are
unchanged and still wait for the index.

## Notebook duplicates (browser API)

`GET /n/{slug}/duplicates` (#262, parent #43) lists groups of near-duplicate
notes found by SimHash fingerprint. It uses the same authentication as the
tags and search endpoints. It is read only: it never writes, merges or
deletes a note.

Query parameters, both optional:

| Parameter  | Range    | Default                   | Meaning |
|------------|----------|---------------------------|---------|
| `distance` | 0 to 16  | 10 (`index.NearDistance`) | Largest Hamming distance between two fingerprints that links two notes |
| `limit`    | 1 to 200 | 50                        | Largest number of groups returned |

A value that is not a whole number or is outside the range answers `400`
`{"error": ...}`.

```
200 OK
{"distance": 10,
 "groups": [
   {"size": 3,
    "notes": [
      {"path": "a/one.md", "title": "One", "distance": 0},
      {"path": "a/two.md", "title": "Two", "distance": 2},
      {"path": "b/three.md", "title": "Three", "distance": 7}]}]}
```

- A group is a set of notes linked by fingerprint distance (single linkage):
  a note joins a group when it is within `distance` of any member, so two
  members of a group can be further apart than `distance`.
- `size` is the real number of notes in the group. `notes` lists at most 20
  of them, in path order, so `size` can be larger than the list.
- `distance` on a note is the Hamming distance to the first note of the
  list, which therefore has distance 0.
- Groups are sorted by size, largest first, then by the path of the first
  note. The answer is fully deterministic for a given index.
- Notes without a fingerprint (under 20 words) are skipped and never appear.

While the first index build is still running, the endpoint answers like the
tags endpoint: `202 Accepted` with `Retry-After: 1` and the body
`{"building": true, "indexed": 1200, "total": 5100}`. Repeat the request
until it answers `200`.

Other answers: `423` `{"error":"encryption_locked"}` for a locked encrypted
notebook (an unlocked encrypted notebook works on its in-memory index), and
`404` for an unknown notebook.

Logging: DEBUG records the notebook slug and counts, WARN records a bad
parameter, ERROR records an index failure. Paths and titles are never
logged.

## Collections (saved searches)

A collection (#259, parent #40) is a saved search: per notebook, `{id, name,
query}`. `id` is 16 hex characters assigned by the server. The same handlers
serve the session routes `/n/{slug}/collections...` and the bearer routes
`/api/v1/n/{slug}/collections...` (see the table above). Scopes: listing needs
`collections:read`; create, patch and delete need `collections:write`;
evaluating needs `search:read`, not `collections:read`, because it returns
note text (titles and snippets).

| Method | Path | Body | Result |
|---|---|---|---|
| `GET` | `/n/{slug}/collections` | — | `200` `{"collections":[{"id","name","query"}]}` |
| `POST` | `/n/{slug}/collections` | `{name, query}` | `201` the collection; `400` invalid; `409` name taken or too many collections |
| `PATCH` | `/n/{slug}/collections/{id}` | `{name}` and/or `{query}` | `200` the collection; `400` when neither is given |
| `DELETE` | `/n/{slug}/collections/{id}` | — | `204`; the notes are untouched |
| `GET` | `/n/{slug}/collections/{id}/notes[?limit=N]` | — | `200` `{"collection":{...},"query":"...","hits":[{"path","title","snippet","rank"}]}` |

Limits:

- `name`: 1 to 80 characters after trimming, unique per notebook ignoring case
  (and after trimming). A duplicate answers `409`.
- `query`: 1 to 500 characters.
- Neither field may contain control characters.
- At most 200 collections per notebook; creating one more answers `409`.
- Unknown JSON fields are rejected with `400`. Request bodies are limited to
  8 KiB.

Errors: `404` for an unknown notebook or collection. `423`
`{"code":"encryption_locked"}` for every collections route while an encrypted
notebook is locked, never an empty list.

**Evaluation.** Membership is by query only. `GET .../{id}/notes` runs the
same search as `GET /n/{slug}/search` with the stored query and the same
`limit` (default 50, maximum 200). Notes in any folder can match. No match
answers `200` with an empty `hits` list. A query that search would reject
answers the same `400` as search. Notes behind a content lock are dropped from
`hits`, as in search.

**Storage.** The list is the file `collections.json` in the notebook's app
directory (`.notebook/`), `{"version":1, ...}`, written atomically. When the
notebook is encrypted the file is sealed with the notebook key, like
`folder-prefs.json`. It is not in `state.db`, so it survives a `state.db` or
index rebuild. A corrupt file, or one with a newer version than the server
knows, is an error (`500`); it is never read as an empty list.

Logging: INFO `collection created`, `collection updated`, `collection deleted`
and `collection evaluated` with the notebook slug, the collection id and
counts only. Names and queries are never logged.

## Hidden sidebar sections (browser API)

The owner can hide sidebar sections (#277). The choice is per user and is
kept on the server, so it follows the user to other devices. These are
session routes only (forward-auth header or, in login mode, a session
cookie; `PUT` also needs the CSRF check like any mutation). They are not on
the bearer-token table and have no scope: a request with an API token is
refused with `401`.

| Method | Path | Body | Result |
|---|---|---|---|
| `GET` | `/api/v1/user/sidebar` | — | `200` `{"hidden":[ids, sorted]}`; empty list when nothing is hidden |
| `PUT` | `/api/v1/user/sidebar` | `{"hidden":[ids]}` | `200` `{"hidden":[ids]}`; replaces the whole list |

The list is a deny list: a section is shown unless its id is in `hidden`, so
a section added to the web registry later is shown by default. Hiding only
removes the sidebar entry; the section's data, routes, search and links keep
working. Ids the web does not know are stored as given and ignored when
drawing.

`400` when:

- the body is not `{"hidden":[...]}` (a missing `hidden` counts);
- an id is not 1 to 32 characters of lowercase letters, digits and hyphens,
  starting with a letter;
- there are more than 32 ids;
- the list names `trash`; the error says the trash section is always visible
  and cannot be hidden.

`500` when the file cannot be read or written; the message is generic and
holds no path.

**Storage.** The file `user-prefs.json` in the data directory
(`internal/userprefs`), keyed by user. Each user sees only their own entry.
With no authentication (`AuthNone`) there is no user, so everyone shares one
entry. Writes to the file are serialized, so concurrent saves do not lose each
other. A file that no longer parses is moved to `user-prefs.json.damaged-<time>` before
the next save and a WARN `user preferences file was unreadable and was set
aside` is logged (file name only). Ids the web does not know are kept as stored
and ignored when drawing.

Logging: INFO `sidebar sections updated` with the count of hidden sections
only; no user name and no ids.

## Notebook rename and delete with the object store (browser API)

`PATCH /api/v1/notebooks/{slug}` (rename) and `DELETE /api/v1/notebooks/{slug}` are session routes, not on the bearer table above. With the S3 notes opt-in (`NOTEROOT_S3_NOTES`, #279, #280) they also move the notebook's objects; without it they make no store call and answer as before.

| Route | Extra answers with the opt-in |
|---|---|
| `PATCH /api/v1/notebooks/{slug}` | `409` the object store already holds data under the new name; `503`, `504`, `502` store unavailable, timed out or failing (also when the retry of leftovers from an earlier rename or delete fails); `423` the usual store refusal. On any of them the notebook keeps its old slug. |
| `DELETE /api/v1/notebooks/{slug}` | `409` the archive prefix is not empty (a second delete of the same slug in the same second; retry a second later); `503`, `504`, `502`, `423` as above; the notebook stays. On success the objects are under `archived_notebooks/<slug>-<unixtime>`; `archived` names the local archive. |

A failed removal of old objects after a successful rename or delete is not an error answer; it is logged at WARN and the old prefix is recorded in `store-cleanup.json` (data directory). The cleanup is retried at server start and before any notebook is created, renamed or deleted; if it fails, that operation answers 503, 504 or 502, so a slug is never reused over leftovers. A prefix whose notebook is registered again is dropped untouched. Accepted limits: no lock covers a move, so a note deleted during the copy comes back at the new prefix (the reconcile pass removes it), and a request that resolved the old slug just before the rename may leave one orphan object under the old prefix. Details: [ADR 0007](adr/0007-s3-durable-store-local-cache.md).

## Locked notebooks

A content lock (notebook, folder or note password) is a person's gate and
has **no token equivalent**: a service cannot unlock, and the lock password
is never a service credential. Every route above answers `423 Locked`
(`{"error":"locked","path":...}`) for locked content, or leaves it out of
the response. `internal/httpapi/api_lock_audit_test.go` asserts this for
every route in the table with a token holding every scope.

## Encrypted notebooks

A notebook can be encrypted at rest (#93, [ADR 0004](adr/0004-encryption-at-rest.md)).
This is not the content lock above. The key comes from a notebook password
that only a person can supply; **a token cannot unlock, lock, enable or
disable encryption**. None of the routes below is on the bearer surface except
one: `POST /api/v1/n/{slug}/encryption/cancel` (#278, scope `encryption:write`,
see below), which can only stop a running conversion. The status route stays
session only.

While an encrypted notebook is **locked**, and while a conversion
(enable/disable) is **running**, every non-GET request to it is refused with
`423` and `Retry-After` on `/n/{slug}/...`, `/api/v1/n/{slug}/...` and
`/hooks/{slug}/{name}`. A locked notebook's reads, including the tree, answer
`423 {"code":"encryption_locked"}`; the content lock also answers 423 but
without that `code`, so clients should branch on it. Search answers 423 while
locked, `GET .../note/diff` answers 409 for an encrypted notebook, and
reference scans and export abort when locked instead of returning empty
results. Attachment and thumbnail GETs answer `423` with code
`encryption_locked`; a manual `POST .../backup` of a locked notebook answers
`423` (scheduled backups still run). Thumbnails/posters of an encrypted
notebook need a RAM-backed temp directory (`/dev/shm`): without one, images
serve the original and video posters answer `503`. Attachment downloads
support `Range`. Importing an archive that carries a git history bundle into
an encrypted notebook imports the notes and skips the history. After a server restart every encrypted notebook is locked until a
person unlocks it, so a service using a token sees 423 until then.

Session routes (forward-auth + CSRF, like other mutations; not behind the
notebook circuit breaker):

| Method | Path | Body | Result |
|---|---|---|---|
| `GET` | `/n/{slug}/encryption` | — | `{enabled, locked, pending, namesHidden, keysVisible, job}`; `namesHidden` is `true` once the notebook uses the opaque layout (ADR 0006); `keysVisible` (#269) is `true` when the S3 notes opt-in is on and the notebook is not opaque, or is encrypted with an unfinished conversion (plain names still on disk), i.e. note paths are object keys visible to the bucket operator; it is carried by this status only (the per-notebook settings read), not by the notebook list `GET /api/v1/notebooks`; every encryption action returns the same shape; `job` is `{state: running\|done\|failed\|canceled, direction, done, total, paused, error}`; `paused` is `true` while the run waits for the object store to return (S3 notes opt-in, #276), cleared when the job ends in any state, absent otherwise |
| `GET` | `/n/{slug}/encryption/estimate` | — | `{noteFiles, notesBytes, resourceFiles, resourcesBytes, estimatedSeconds}` |
| `POST` | `/n/{slug}/encryption/enable` | `{password}` | `202`, runs as a background job; password >= 8 chars; `409` if already encrypted or busy |
| `POST` | `/n/{slug}/encryption/unlock` | `{password}` | `403` wrong password; `429` + `Retry-After: 60` after 5 failures in a minute |
| `POST` | `/n/{slug}/encryption/lock` | — | drops the key from memory |
| `POST` | `/n/{slug}/encryption/disable` | `{password, confirm: true}` | `202`, background job |
| `POST` | `/n/{slug}/encryption/resume` | `{password}` | restarts an interrupted conversion; the password is needed unless already unlocked |
| `POST` | `/n/{slug}/encryption/hide-names` | `{password}` | converts a notebook encrypted before the opaque layout; `202` with the encryption status, runs as a background job |
| `POST` | `/n/{slug}/encryption/cancel` | — | stops a running or paused conversion (#278); see below |

`cancel` (#278, relates to #276) stops a running or paused conversion (enable,
disable, resume, hide names) of the notebook. Session: CSRF like the other
encryption routes. Bearer: `POST /api/v1/n/{slug}/encryption/cancel`, scope
`encryption:write` (a new resource); a token still cannot enable, disable,
unlock or lock, only cancel. The pending marker stays, so
`POST .../encryption/resume` finishes the run later; the job in the status
reads `canceled`. Writes are allowed again once the run has stopped (the write
guard refuses only while a job runs), so notes written after a canceled
encryption sit as plain files until resume converts them. Answers: `200` with
the encryption status once stopped (waits up to 5 seconds); `202` if still
stopping (the file being converted finishes first); `200` with the job state
`done` when the run finishes just as the cancel arrives (nothing was left to
cancel); `404` unknown notebook (bearer: `unknown notebook`); `409` when no
conversion is running (a later cancel after that `done` answer); `401`
without a token; `403` with the wrong scope. A server shutdown while a job is
paused is not a cancel: the job ends `failed` as before.

`hide-names` always requires the password (it unlocks the notebook) and is
throttled like unlock: `403` wrong password, `429` too many attempts. It runs
the same resumable job as enable (progress and errors in the status `job`;
writes answer `423` while it runs; an interrupted run is finished with the
ordinary `POST .../encryption/resume`). `409` when the notebook is not
encrypted, a run is already in progress, an unfinished run is pending, or
`namesHidden` is already `true`; `404` for an unknown notebook. The notebook's
current git history, whose trees list the old plain names, is archived
encrypted to `.notebook/history/pre-opaque-layout.bundle` and the repository
restarts with the commit `noteroot: history before names were hidden
archived`; `pre-encryption.bundle` is never overwritten, and decrypting
restores both as ordinary bundles.

A failed job reports `stopped at <notebook-relative path>: <reason>`; absolute
paths are never in the response. Passwords and keys are never logged. Enable
and disable are recorded in the audit trail as `encryption.enabled` and
`encryption.disabled`, and a cancel that stops a run as `encryption.canceled`. Enabling archives the old git history as an encrypted
bundle; a failure reads `could not move the git history; resume to retry`.

Without the server, `noteroot decrypt <notebook-dir> --out <dir>` writes a
decrypted copy, including `backups/` and `history/` (see [architecture.md](architecture.md) §12a).
`noteroot backup-drill <notebook-dir>` checks that a saved backup restores
(see [architecture.md](architecture.md) §11). Its first output line is
`manifest: signed`, `unauthenticated`, `unverified` or `mismatch`; it reads the
backup signing key from `NOTEROOT_BACKUP_SIGNING_KEY` or
`NOTEROOT_BACKUP_SIGNING_KEY_FILE`. A `mismatch` fails the drill at once with
reason `signature_mismatch`. The backup response is unchanged; the same
manifest is now also saved as `<stamp>-manifest.json` next to the backup files.
With a signing key configured it carries two extra optional fields, `keyId` and
`hmac` (#265); the key itself never appears in a manifest or an API response.

### Scheduled restore drill result

With `NOTEROOT_DRILL_SCHEDULE` set (#266), the server drills the latest saved
backup of every notebook on that interval. `GET /n/{slug}/backup/drill`
(signed-in session) and `GET /api/v1/n/{slug}/backup/drill` (bearer scope
`backup:read`) return the last result of that notebook, held in memory only:
`at`, `status` (`pass`, `fail`, `skipped`, `no_backup` or `not_run`), `reason`,
`backup` (manifest file name), `auth`, `checks`, `failed`, `files` and `millis`.
`auth` is how far the manifest could be trusted: `signed` (HMAC verifies),
`unauthenticated` (no HMAC, an old backup or one taken without a key; only the
sha256 hashes were checked; not a failure), `unverified` (signed but no key is
configured; not a failure) or `mismatch` (HMAC does not verify: the manifest
changed, the HMAC changed or the key is wrong; the drill fails with reason
`signature_mismatch` and runs no further checks). Before the first run, and after a restart, the status is `not_run`. See
[architecture.md](architecture.md) §11 for reasons and limits (15 minutes per
notebook, backups over 2 GiB skipped as `too_large`, locked encrypted
notebooks skipped as `notebook_locked`, a notebook with no saved manifest
`no_backup`).

When the schedule is set, `GET /readyz` also carries a `restore_drill` object
with `status`, `reason` and `at`: the worst status across notebooks, without
notebook names. Without the schedule the field is absent.

### Drill on demand and the offsite copy (#272)

`POST /n/{slug}/backup/drill` (signed-in session, CSRF protected like other
session POSTs) and `POST /api/v1/n/{slug}/backup/drill` (bearer scope
`backup:write`) run a drill now and answer the `DrillResult` JSON (`200`).
Query `source=local` (default) drills the saved local backup; `source=offsite`
drills the copy in the object store. The result is kept as the notebook's last
drill, so `GET backup/drill` shows it. `DrillResult` gains `source` (`local` or
`offsite`); the statuses are unchanged (`pass`, `fail`, `skipped`, `no_backup`,
`not_run`). Errors: `400` bad `source`; `409` when S3 is not configured for
`source=offsite`, or when another drill is running; `423` for a locked
encrypted notebook.

With S3 configured the scheduled sweep alternates the copy per notebook: local
first, then offsite, then local again, so both are exercised over time.
Without S3 it always drills local.

The offsite drill is read only (list, head and get; nothing is written to the
store). It opens the store read only (`objstore.ResolveOptions.ReadOnly`): it
never creates the store marker and never remembers a store id. A server that
never set up a store (no remembered store id) with a bucket without marker
ends as `no_backup` with reason `no_offsite_backup`; a remembered store id
whose marker is gone, a changed store or a refused check ends as `fail` with
the usual reason code (`marker_missing`, `store_mismatch`, ...). It lists the notebook's own backup prefix, takes the newest backup
(complete or not), downloads manifest, bundle and state into a new temporary
directory and checks the manifest signature (`auth`: `signed`,
`unauthenticated`, `unverified`, `mismatch`) and the hashes. It then runs the
same checks as the local drill. For an encrypted notebook the copy is
ciphertext as stored and names are checked with the unlocked key. Temporary
files are removed on every path, including failure and cancel. Manifest names
must belong to the same backup group (stamp) and the notebook's prefix, and a
manifest over 1 MiB is refused. The drill byte limit
(fixed at 2 GiB, not configurable) is enforced while downloading, by
bytes written across bundle and state together, whatever size the remote
reports; a backup over it ends as `skipped` with `too_large` and the temporary
files are removed.

A shipment and an offsite drill never overlap: a gate (one at a time) makes the
drill wait for a running shipment (the manifest is written last, so a drill in
between would see an unfinished backup) and the shipment wait for a running
drill. A drill that waits longer than its timeout (15 minutes by default) ends
as `fail` with reason `timeout`. A shipment waiting for a drill is reported as
failed with reason `canceled` only if the sweep itself is cancelled.

On demand the response write deadline is extended to the drill timeout plus one
minute, because the drill runs synchronously. A client that disconnects cancels
the drill and its result is not recorded. For large backups prefer the
scheduled variant: proxies in front may time out.

Extra reasons: `no_offsite_backup` (status `no_backup`), `offsite_manifest_missing`
(an incomplete shipment, never a pass; a shipment in progress looks the same
until its manifest, written last, appears), `offsite_object_missing`,
`remote_error`, `access_denied`. A refused store start check is reported by its
usual reason code (`store_mismatch` and so on). Results, logs and responses
carry reason classes, counts and timings only, never keys, URLs, endpoints,
bucket names or credentials.

### Note writes with the object store opt-in

With `NOTEROOT_S3_NOTES` (#251) every note write (PUT note, plugin note write,
tar import, archive import; not dry runs) reaches the object store before the
local file changes. The store start check runs at the first note write. A
refusal answers `423` with `code` `store_mismatch`, `marker_missing`,
`marker_corrupt` or `marker_unsupported` and writes nothing; other failures
answer `503` (unavailable), `504` (timeout) or `502` (access denied). No
response names an endpoint or key. A refusal is not cached, so the next write
retries. Start check errors that are not a refusal (for example an unreadable
remembered store id) answer 503, 504 or 502 like any storage failure; the check
is bounded by the default write timeout.

Trash (#247). Trashing a note (`DELETE` note, `DELETE` folder) first stores the
trash entry at `<store id>/<notebook>/trash/<name>` (plain notebook: the
flattened note path, percent-encoded; opaque notebook: the note id) and its
record at the same key plus `.json`, then removes the note's vault object, and
only then moves the local file. Only opaque notebooks upload sealed ciphertext
with opaque names; in an encrypted notebook with visible names the entry file
is sealed but its JSON record and the key carry the note path; plain notebooks
upload the file and record as plain text (the path is in the key, as for vault
objects). A failure before the vault object is removed leaves the note and
every local file as before and answers `503`, `504` or `502`, but the store may
keep the new trash entry next to the still present vault object (a retry
overwrites it); a folder move that fails partway leaves the notes already moved
in the trash (answered with an error; a retry continues). Entries trashed twice
in one second are named `name-1.md` (counter before the extension); entries
named by older versions (`name.md-1`) stay listed and removable. Permanently
deleting a trash entry, emptying the trash, deleting a trash folder and the
retention purge remove the record, then the object, from the store first; a
store failure keeps the local entry and is reported, and the next try finishes
it. A trash folder delete that fails partway answers the storage error, not
`200`. Restore (single and folder): vault object put first, local restore next,
then the trash entry is removed from the store; if that last removal fails the
note is restored and a stale trash entry stays in the store (logged at WARN)
until the next purge or the reconcile pass (#275). Known limit: writes and renames hold a per path lock across the store call. The locks are kept per notebook (64 per vault root, #273), so a hung store delays only writes and renames in the same notebook whose path hashes to the same lock, for at most the per call timeout (30 s default), never other notebooks. The retention sweep looks at local entries
first and does not touch the store when nothing is due. Drafts are not covered:
they stay local by owner decision on #227 and #247 (may be revisited).

Not covered yet: state.db content that cannot be derived from notes, the notebook list and
platform.db (#230), cache eviction. Without the opt-in none of this applies.

### Rename and move with the object store opt-in (#274)

The note rename (PATCH note, session and bearer) and the folder rename (PATCH folder): a plain notebook rename puts the new object under the new key first, then renames locally, then deletes the old key. A failed put changes nothing; a failed local rename drops the new key; a failed delete of the old key is logged at WARN ("stale object after rename") and not returned (the reconcile pass of #275 removes it). A folder rename does the same for every note: the cache is warmed first, each file is copied, all new objects are dropped on any failure, and the old ones are removed after the local rename. A single note rename also fills a cache that is not marked complete first (as the folder rename does), so a name taken only in the store is a conflict (409); a cache marked complete is trusted and makes no store request. A note present only in the store is fetched before its rename. Opaque layout: ids do not change so no object moves, but each renamed note's sealed header is re-sealed with the new name and put to the store before the name index saves; a failure restores the previous object. With the opt-in a store failure answers `503`, `504` or `502` and the note or folder stays where it was.

### Changing the storage location (#252)

Browser API (needs a signed-in person). Credentials are never sent: the candidate location is dialled with the server's `NOTEROOT_S3_ACCESS_KEY` and `NOTEROOT_S3_SECRET_KEY`. A body is `{"endpoint","bucket","region","pathStyle"}`.

| Method | Path | Effect |
|---|---|---|
| `POST` | `/api/v1/storage/change` | Read-only check. Answers `{"state","options":[{"choice","available","reason","plan"}],"location","current"}`; `plan` (`{"objects","bytes","notebooks","estimateSeconds"}`) is present on `migrate` when it is available. `state` is `empty`, `data` (objects, no marker), `same`, `other` (another store), `corrupt` or `unsupported`. Nothing is written or queued. |
| `POST` | `/api/v1/storage/change/confirm` | Body plus `"choice"`: `start_fresh`, `attach` or `migrate`. The first two queue the switch and answer `{"restartRequired":true,"message"}`. `migrate` starts the background copy and answers `202 {"choice","migrating":true,"plan","migration","message"}` (see **Migrate** below). |
| `GET` | `/api/v1/storage/change` | `{"pending","choice","location","current"}`, plus `"migration"` while a migration is recorded. |
| `DELETE` | `/api/v1/storage/change` | Cancels a queued change or a recorded migration (stops the copy, forgets the record); the current location stays. |

- **Start fresh** needs a location with no objects at all. It creates a new store id and marker there; the previous location's objects and marker are not touched, and the answer says so. Otherwise `409`.
- **Attach** adopts the marker already at the location without modifying it. It is refused (`409`, with `problems`) when an encrypted notebook's own key does not match the fingerprint recorded in the location (`<store id>/<slug>/.key-fingerprint`, a hash of the public key check, never key material), or when a notebook that has notes here has none there.
- The switch happens at the next start: `config.Load` applies the queued change (`s3-pending.json` in the data directory) into `s3-location.json` and the expected store id. A broken file stops the start.
- Start-check refusals (`423`, codes `store_mismatch`, `marker_missing`, `marker_corrupt`, `marker_unsupported`) now also carry `"options":["migrate","start_fresh","attach"]` and `"change":"/api/v1/storage/change"`.
- **Migrate (#253, ADR 0007)** copies the whole store to a new, empty location. It is available only when the target is empty (`state` `empty`) and the current location holds this server's own store (its marker matches the remembered store id); otherwise the option carries a `reason`, and a confirm answers `409 migrate_unavailable` (`409 migration_exists` when one is already recorded, `409 change_pending` when a change is queued).
  - The plan counts every object under the store id, every legacy bare-sha attachment blob and a scoped copy of each legacy blob a notebook references: `objects`, `bytes`, `notebooks`, `estimateSeconds` (a rough guide).
  - The copy runs in the background under a **new store id**. Each object is written, read back from the destination and compared (size and sha256) with the source; a mismatch is `verify`. Transient failures are retried 3 times. After the last object the source and destination listings are reconciled (objects shipped to the source meanwhile are carried over), then the destination marker is written last and only then is the switch queued in `s3-pending.json` (choice `migrate`).
  - Progress is recorded after every verified object in `s3-migration.json` in the data directory (plan, unit, cursor, counts, `state` `running`, `failed` or `complete`). A killed server resumes at the next start without copying a verified object again. Confirming `migrate` for the same location after a `failed` state resumes it.
  - **Writes are paused.** While a migration is recorded every write (any method but GET, HEAD, OPTIONS) answers `423` with `code`, a `migration` object (`state`, `objects`, `bytes`, `totalObjects`, `totalBytes`, `unit`, `units`, `reason` on failure), `"change"` and `Retry-After: 30`: `storage_migrating` while it runs, `storage_migration_failed` after a failure (reasons such as `verify`, `source_changed`, `timeout`, `access_denied`, `unavailable`, `not_configured`), `storage_migrated_restart` once it is complete. Exempt: the `storage` routes, the `auth` routes and the notebook encryption and content-lock unlock/lock routes. Reads keep working.
  - The owner then restarts onto the new location (`config.Load` applies the queued change and removes `s3-migration.json`) or cancels with `DELETE` on the change route, which stops the copy and lifts the pause; what was copied stays at the destination.
  - The source is only ever read: nothing in it is modified or deleted, so the old location remains as a copy. Responses, logs and the record carry counts and reason codes only, never keys, endpoints, buckets or credentials.
- **Which endpoints may be dialled.** The candidate is contacted with the server's S3 credentials, so the endpoint must be the configured one (another bucket there) or listed in `NOTEROOT_S3_CHANGE_ENDPOINTS` (comma separated); anything else is `403 endpoint_not_allowed` before any request leaves. Answers never name the current or the candidate endpoint or bucket.
- **Failure leaves nothing behind.** If start fresh cannot record its fingerprints or queue the change, the marker and fingerprints it just wrote are removed again, so the location is empty and the call can be repeated.
- **Undoing a completed switch.** After the restart `s3-location.json` in the data directory overrides the environment's endpoint, bucket and region; remove it (and set the environment) to go back. A notebook encrypted after the store was first opened records no fingerprint, so attach refuses it with a message until one is recorded (a known limit).
- Errors never contain a credential, endpoint or presigned URL: `502`, `503` or `504` with a classified `reason`; `409 storage_not_configured` when no credentials are set; `409 same_location`.

### Storage status and read-only notes (#231)


### S3 capability probe (#236)

Session route `POST /api/v1/integrations/s3/probe` (CSRF protected, not on the bearer table): probes the S3 backend now and answers `{"ok", "probe"}`; `ok` is true when every capability (put, get, head, delete, list-v2, conditional-writes) passed. `probe` holds each capability's result with a classified short `reason` (never transport error text, endpoint, bucket or key) and the probe time. Probes are serialized (a second waits for the running one); a probe whose request was cancelled is not recorded and never replaces an earlier result. Test objects are written under the bucket-root prefix `probe/`, outside the store id prefix. Without S3 it answers 200 `{"ok": false, "error": "S3 not configured"}`. `GET /api/v1/integrations/status` gains `s3Probe` (the last result; omitted without S3 or before the first probe).
Session route `GET /api/v1/storage/status` (not on the bearer table, no store call): `{"notes": {"enabled", "readOnly", "since", "nextProbe"}}`; `since` and `nextProbe` are Unix seconds, `0` when writable. `enabled` is false without `NOTEROOT_S3_NOTES`.

While notes are read-only (`NOTEROOT_S3_FAIL_AFTER` consecutive store failures, until `NOTEROOT_S3_RECOVER_AFTER` successes), every note write is refused without a store call: `423` `{"error": "...", "code": "storage_read_only"}`. Reads still work from the cache. The failing calls before the switch flips answer `503`, `504` or `502`. Not gated: the store cleanup list run (at start and before creating a notebook) and `POST` on the storage reconcile route; they may answer `503`, `504` or `502`, and their failures count like any call.

### Reconcile the object store (#275)

Session route `POST /n/{slug}/storage/reconcile` (bearer: `POST /api/v1/n/{slug}/storage/reconcile`, scope `backup:write`) removes objects the local cache no longer references. It answers `200` with JSON counts `referenced`, `deleted`, `kept`, `recent`, `failed`; `409` when the S3 notes opt-in is off or the local cache is not marked complete yet; `503`, `504` or `502` on a store failure; `404` for an unknown notebook. The pass runs at start after the cache fill and on demand, and needs a complete cache (both completion markers). An object is referenced when the cache holds the file it stands for (note, sealed id file, trash entry or its record) and is never touched. An unreferenced object is removed only when a referenced local file holds exactly its bytes (the renamed note, the trashed copy, the restored note); otherwise it is kept and counted as kept, because a file removed from the cache outside the server must not take the only copy. In an opaque notebook an object keyed by a note name (plaintext left by a conversion) is removed when the name index knows the note and kept otherwise; a locked opaque notebook is not judged. Trash entries: the record is removed before the object. Each vault object is judged again under the write lock of its path right before its delete (still unreferenced, copy read again); a trash entry is rechecked (not back in the local trash, copy read again) before removal. An object younger than the grace period (`vault.DefaultReconcileGrace`, 10 minutes) is never judged and is counted as recent, because a write, rename, trash move or restore puts its object before the local file changes; leftovers of a failed delete are therefore removed by a run at least ten minutes later (next start or on demand). An object with no known age counts as young. Keys that map to no vault path are left alone. The deletes are independent, so a kill part way is finished by the next run; the pass is idempotent. A failed delete is counted and retried next run. A restore that failed locally after the store put leaves the note in the local trash; the pass removes the vault object the restore put (the local trash entry stays) and a retry of the restore puts it again. It logs counts only (referenced, deleted, kept, recent, failed).

### Reads with the object store opt-in (#248)

With `NOTEROOT_S3_NOTES` the vault directory is a cache of the object store.
`GET` note and raw: a warm cache never contacts the store (not even the start
check). A note missing locally is fetched once from its key and cached; a
second read makes no request. A sealed file that cannot be decoded is refetched
once, never served wrong; an equally damaged store copy is answered as the
error. A note the store lacks is `404`; a cold note with an unreachable store
is `503` (unavailable), `504` (timeout) or `502` (access denied). A warm
notebook reads fine while the store is down.

`GET` tree: when the notebook cache is not marked complete (a fresh disk, or the first start after the opt-in), the first tree request lists
the notebook's vault prefix (paginated) and fetches the missing objects into
place, the trash too; the server does the same in the background at start. A
failure is answered `503`, `504` or `502`, never as an empty notebook, and the
next request tries again. Files already present are never refetched. Keys that
do not map to a safe vault path are skipped. The cache is unbounded (no
eviction).

### Offsite backup status

With S3 configured (the existing `NOTEROOT_S3_*` settings) the scheduled backup
sweep (`NOTEROOT_BACKUP_SCHEDULE`) ships each new backup to the bucket (#267).
A manual `POST .../backup` is not shipped. `GET /n/{slug}/backup/offsite`
(signed-in session) and `GET /api/v1/n/{slug}/backup/offsite` (bearer scope
`backup:read`) return the last scheduled shipment of that notebook, held in
memory only:

```json
{
  "at": "2026-03-01T10:00:07Z",
  "status": "ok",
  "backup": "20260301T100000Z-manifest.json",
  "files": 3,
  "kept": 9,
  "pruned": 2
}
```

Fields that are empty or zero (`reason`, `retries`, `kept`, `pruned`,
`prune_failed`) are left out.

- `status`: `ok` (all three files are offsite and read back with the expected
  sha256), `failed`, `skipped` or `not_run`.
- `reason`: empty for `ok`. For `failed` one of `unavailable`, `timeout`,
  `access_denied`, `remote_mismatch`, `bad_key`, `store_mismatch`,
  `marker_missing`, `marker_corrupt`, `marker_unsupported` or
  `manifest_not_saved`. For `skipped`, `not_sealed` (a locked encrypted
  notebook's backup is not sealed, so it is not shipped).
- `backup`: the manifest file name of the backup this result is about.
- `files`: how many files of the backup were stored; `retries`: how many extra
  tries were needed (each file gets up to 3 tries, with waits of 2 and 4
  seconds).
- `kept` and `pruned`: how many remote backups retention kept and removed
  after the upload. `prune_failed` is `true` when listing or deleting failed;
  that never turns an `ok` into a failure, and the next successful upload
  prunes what was left.
- `not_run` is shown until the first scheduled shipment after a start, and
  whenever S3 is off.

The response holds no bucket, endpoint, key, URL or remote error text. See
[architecture.md](architecture.md) §11 for retention and the key layout. Not
done: restoring a backup from S3 (the drill can check the offsite copy, see
above, but nothing is restored into the notebook), a status in `/readyz`, and shipping of manual backups.

## Credentials at rest

Token secrets and lock passwords are verify-only, so they are stored as
hashes (tokens: SHA-256 of a 256-bit random secret; lock passwords: salted
argon2id), not reversibly encrypted. Integration secrets (S3, Karakeep,
Slink, hook HMAC keys) are never returned by any API. The login-mode password is stored
only as an argon2id hash (see [ADR 0005](adr/0005-login-auth-mode.md)).

## Errors and limits

JSON `{"error": "..."}` bodies. `404` unknown notebook or note, `409`
conflict, `423` locked (content lock, or an encrypted notebook that is
locked or converting — see above; or `code: storage_read_only` while notes are read-only), `503` + `Retry-After` while the notebook's circuit
breaker is open, `507` over quota. Every response has an `X-Request-Id`;
quote it when reporting a problem, it ties the response to the server log.

## Example

```sh
curl -H "Authorization: Bearer $NR_TOKEN" \
  "https://notes.example/api/v1/n/work/note?path=inbox/todo.md"
curl -X PUT -H "Authorization: Bearer $NR_TOKEN" --data-binary @todo.md \
  "https://notes.example/api/v1/n/work/note?path=inbox/todo.md"
curl -H "Authorization: Bearer $NR_TOKEN" \
  "https://notes.example/api/v1/n/work/search?q=invoice"
```
