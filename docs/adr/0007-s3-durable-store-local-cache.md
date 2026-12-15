# ADR 0007 — S3 as the durable store, local disk as a disposable cache

**Status:** accepted (design; implementation in #226-#233)
**Date:** 2026-12
**Issue:** #225. Decision records: #223, #224. Organizes #105, #108, #46.
Builds on ADR 0002 (rebuildable state), ADR 0003 (local storage; its
"offload to object storage later" note), ADR 0004 and ADR 0006 (sealed,
opaque files).

## Context

Today only attachment blobs can live in S3 (`resources.Store`, `LocalStore`
and `S3Store`). Notes, trash, folder prefs, git history and the three sqlite
databases (`state.db`, `index.db`, `platform.db`) are always local. The goal
behind S3 is to reduce what is kept on the local filesystem. A half-and-half
design has several sources of truth and no failure story: what happens when
S3 is disabled (#223), stops working mid-operation (#224), is switched or
repointed (#105), or when backups go offsite (#46)?

Constraints found in the code: each notebook's `vault/` is a real git working
directory driven by the `git` binary; the sqlite databases run in WAL mode;
writes are tmp-then-rename with in-process locks. None of these can live on
object storage directly. Encrypted notebooks (ADR 0006) already seal every
file independently under an opaque id, so each file is object-shaped.

## Decision

**S3 is the durable source of truth; the local disk is a disposable cache.**
The target is not "no files locally" but "the local disk can be wiped and
nothing is lost". Single instance only for now (multi-instance: #233).

### Rejected alternatives

- **Local primary, S3 replica.** Simple, and S3 failure becomes replication
  lag, but S3 can then never be the only copy, which defeats the purpose.
- **Silent fallback to local storage when S3 fails, sync back later.**
  Creates two sources of truth and needs an ordered, idempotent outbox with
  conflict rules (the offline-editing problem, #148). Rejected for v1.
- **S3 object versioning instead of git.** Diffs and history are user
  facing and work today; versioning is backend dependent and untested here.
- **Requiring conditional writes, versioning or object lock.** Not portable
  across S3-compatible backends.

### Backend portability rules

- Tested backend: **MinIO**. Others are best effort and documented (#232).
- Allowed operations only: PUT, GET, HEAD, DELETE, LIST v2, SigV4, path-style
  or virtual-host addressing chosen by config.
- No reliance on bucket versioning, conditional writes (`If-Match`,
  `If-None-Match`) or object lock. Conditional writes may be used only when a
  startup capability probe shows the backend supports them; code must work
  without them.
- Server-side encryption stays optional (ADR 0004: ciphertext is shipped
  as is for encrypted notebooks).

### Key scheme

```
<store>/<notebook>/vault/<ab>/<id>      note (plain notebooks: vault path)
<store>/<notebook>/trash/<id>           trash entry (+ sealed <id>.json)
<store>/<notebook>/blobs/<sha>          attachment (content addressed)
<store>/<notebook>/git/<seq>-<head>.bundle   incremental git bundle
<store>/<notebook>/git/manifest         ordered list of bundles
<store>/<notebook>/meta/...             folder prefs, notebook.toml
<store>/<notebook>/platform/snapshot-<UTC stamp>.db   sealed platform.db snapshot (#230)
<prefix root>/.noteroot-store           marker object (below; fixed key)
```

`<store>` is the store id (the marker's key is fixed at the root of the
configured prefix, since it holds the id), `<notebook>` the notebook id, `<ab>` the first two
hex characters of `<id>`. This replaces today's bare-sha, bucket-wide keys
and adds the missing per-notebook prefix. Encrypted notebooks use the ADR 0006
ids unchanged. Plain notebooks keep their vault-relative paths as keys:
percent-encoded vault path per segment (`my note.md` -> `my%20note.md`;
injective; `objstore.Keyspace.VaultPath`, #246).

### Write and read path

- **Write-through:** a write is acknowledged only after S3 accepted it, then
  the local cache is updated. Objects are written whole, never patched.
- **Read:** served from the local cache; a miss reads through to S3 and fills
  the cache. The cache may be evicted at will.
- **Ordering:** content first, manifest last, so a crash leaves orphans that
  reconcile removes, never a manifest pointing at a missing object.

### Git history

Git stays (diffs and history are user facing). The repo lives locally as a
cache and is shipped to S3 as incremental `git bundle`s:

- after commits on a debounce of about 30 s and on graceful shutdown, ship a
  bundle of the new commits as `git/<seq>-<head>.bundle`, then update the
  manifest (written last);
- a periodic full bundle replaces the chain; old bundles are deleted only
  after the new manifest is in place;
- restore on an empty disk: clone from the bundles in manifest order, then
  commit the current state if the head is behind the notes;
- encrypted notebooks: the bundle holds sealed blobs, so it is ciphertext;
- a failed ship is retried with backoff; the loss window is the most recent
  history only, notes themselves are already durable (write-through).

### Store identity and configuration changes

- A **store id** is generated once and kept in the marker object
  `.noteroot-store`, whose key is fixed at the root of the configured prefix
  (it cannot contain the id it holds; data lives under `<store id>/...`),
  together with the format version. The key fingerprint (a hash of the
  notebook key id, never key material) is not in the marker of #228 part a:
  keys are per notebook, so it is decided with attach. The server keeps the
  id it expects in a local 0600 file.
- On startup and on config change the marker is read. A different endpoint,
  bucket or prefix, or a marker with another store id or fingerprint, is
  **never** adopted silently. The owner chooses:
  1. **Migrate:** copy everything to the new location, verify, then switch
     (#105).
  2. **Start fresh:** the new location starts empty and the old one is
     left untouched (#228 decided this); nothing is copied.
  3. **Attach:** the location already holds a vault; show a diff and require
     an explicit merge or abort.
- The old location is never deleted automatically; the UI says what remains.
- Divergent histories are never auto-merged.

**Decision for #252 (owner chose option 2, 0.4.0):** the change flow is
env-driven and API-only plus a minimal Settings dialog. Credentials stay in the
environment. A confirmed *start fresh* or *attach* is queued in
`s3-pending.json` and applied by `config.Load` at the next start (no live store
swap). The key fingerprint is per encrypted notebook, kept at
`<store id>/<slug>/.key-fingerprint` (a hash of the public key check) and
checked by attach, so the marker stays write-once. See `docs/api.md`,
"Changing the storage location".

**Decision for #253 (migrate):** the copy runs in the background under a new
store id, only for an empty target and a source that is this server's own
store. Every object is read back and compared (size, sha256); progress is
recorded per object in `s3-migration.json`, so a killed server resumes. Writes
answer 423 (`storage_migrating`, `storage_migration_failed`,
`storage_migrated_restart`) from the start until the owner restarts onto the
new location or cancels, so source and copy cannot drift; a final reconcile
pass carries over objects shipped meanwhile. The destination marker is written
last and the switch is queued (`s3-pending.json`, choice `migrate`) only after
the copy verified. The source is never modified or deleted.

### Rebuildable and non-rebuildable state

| State | Handling |
| --- | --- |
| `index.db`, `state.db` | rebuilt from S3 on a fresh disk (ADR 0002) |
| `.nr-manifest` | rebuilt by header scan (ADR 0006) |
| `platform.db` (plugin KV, secrets, audit, tokens) | not rebuildable; snapshot to S3 (#230) |
| login sessions, keyring | in memory only, unchanged |

### Failure behaviour (answers #224, for the S3-primary mode)

1. **Detection:** per-call errors plus the health re-probe of #193. A
   failing S3 flips to disabled after N consecutive failures and back only
   after M consecutive successes, with exponential backoff, so it does not
   flap. N and M are configurable with sane defaults.
2. **In-flight operations:** fail fast with a typed error and a clear
   message; no local spooling or replay. Idempotent keys (content addressed
   or id keyed) make a client retry safe. Presigned uploads that fail leave
   no journal entry that blocks a retry.
3. **Failover:** none to local storage. The notebook goes **read-only**; the
   cache keeps serving reads. Conversion jobs (ADR 0006) are resumable and
   pause until S3 is back.
4. **Data safety:** content before manifest, so no object is referenced
   before it exists; orphans are listed and removed by reconcile after
   recovery (extends `resources_reconcile.go`); no acknowledged write is ever
   lost.
5. **User feedback:** a visible banner with the reason, error messages
   without presigned URLs or credentials (redacted before logging), log lines
   carry the request id, levels per the logging standard.
6. **Backups (#46):** an offsite backup that fails is retried with backoff,
   reported in the status and the log, and never silently skipped; backups
   reuse the key scheme and marker.

#### Read-only switch as built (#231)

Only with `NOTEROOT_S3_NOTES` (`internal/objstore/health.go`, `Health`, `WithHealth`; without it nothing is probed or gated). Every call to the notes store reports its outcome. Unavailable, timeout and access denied count as failures; not found and bad key do not; the caller's cancellation (`context.Canceled`) is ignored entirely, while a request deadline that the S3 adapter maps to the timeout class counts as a store failure. After `NOTEROOT_S3_FAIL_AFTER` (3) consecutive failures notes go read-only; they return after `NOTEROOT_S3_RECOVER_AFTER` (2) consecutive successes. While read-only a background probe (a one object listing through the same wrapper) runs when due: after `NOTEROOT_S3_PROBE_SECONDS` (5), doubling after each failed call made when a probe is due, up to 5 minutes (failing reads made earlier neither postpone the probe nor double the wait); after a success the next one is due after the base. Zero or negative values take the defaults.

Read-only refuses note writes at once, with no store call: HTTP 423 `{"error", "code": "storage_read_only"}`. Reads keep being served from the cache. Creating an empty folder is local only and not gated. Also not gated: the store cleanup list run (at start and before creating a notebook) and POST on the storage reconcile route; they may answer 503, 504 or 502 and their failures count like any call. Conversion jobs keep their own pause and retry. Calls failing before the switch flips still answer 503, 504 or 502 (ERROR log with `request_id`). Logs: WARN on each flip, DEBUG for each refused write, ERROR for a store write that fails with unavailable, timeout or access denied (a cancelled request or a bad path stays WARN); never an endpoint, bucket or credential. Found by the #282 Playwright check: the S3 adapter's `Put`/`PutIfAbsent` returned an untyped error (`body is 0 bytes, declared N`) when the store was unreachable, so the health tracker never counted the failure and the store never went read-only; an unreachable store is now `ErrUnavailable` (only a body that really ended early stays an untyped caller error). A failure of the caller's own stream (an aborted upload) is a caller error and never counts as a store outage.

#### Failure-injection test approach (#224)

**Fake S3** (`internal/objstore/objstoretest/fakes3.go`, `FakeS3`): an in-process path-style server (PUT, GET, HEAD, DELETE, ListObjectsV2 with continuation tokens) on `httptest`. It refuses unsigned requests with 403 but does not verify signatures. It has three knobs:

- `Inject func(*http.Request) int`: called for every signed request before it is handled. A non-zero return is sent as that status (503, 403, 400, 404 and so on) and the request does nothing, so a failed PUT stores nothing. The hook can match on method or path (for example fail only PUT, or only keys of one notebook) and can count calls to fail the nth. Returning 0 lets the request through. To simulate a timeout it sleeps before returning 0, and the client's own deadline fires. To simulate an outage, close the server (connection refused).
- `IfNoneMatch`: `""` ignores `If-None-Match: *` (a PUT overwrites, like clones without conditional writes), `"honor"` answers 412 when the key exists, `"501"` answers 501.
- `Keys()` and `Object(key)` let a test assert what is, and is not, in the bucket.

In `internal/httpapi`, `withFakeS3(t, srv)` (`offsite_test.go`) starts a fake with bucket `bkt`, points `srv.cfg` S3 settings at it with a known secret, removes the real backoff sleep and closes the fake on cleanup. Tests then set `f.Inject` and assert the HTTP status, the log and that the secret is not in any answer or log.

**Levels:**

- **Unit** (`internal/objstore`, `internal/vault`): `s3_test.go` maps injected statuses to `ErrUnavailable`, access denied and so on with no leaked URL; `TestS3ClientTimeoutIsTimeout` (300 ms sleep against a 50 ms context gives `ErrTimeout`); `TestS3PutMidwayFailureLeavesNothing`; `writethrough_test.go` (failed remote leaves the cache untouched); `health_test.go` for the flip and recovery thresholds; `marker_test.go` for `IfNoneMatch` variants.
- **Component** (`internal/httpapi`): whole servers over the fake, with `Inject` failing stores mid-operation: read-only switch and recovery (`storage_health_test.go`), probe (`storage_probe_test.go`), notebook move, offsite backup shipping and the restore drills (`offsite_test.go`, `offsite_drill_test.go`, built on `drillServer`), git history and `platform.db` shipping.
- **Failure injection for #249** (`internal/vault/failure_injection_test.go`, `failure_injection_convert_test.go`, `internal/httpapi/failure_injection_test.go`, `failure_injection_notebook_test.go`):
  - Vault suite: for plain and opaque layouts and for note and folder rename, delete and restore, every store call is failed in turn (unavailable at every call, timeout and access denied at the first and the last). It asserts a typed error, no note lost, a wholly old or wholly new state (folder delete and restore: only "no note lost", as they move note by note), that every referenced object and manifest id exists in the store, and that reconcile leaves no orphans.
  - Kill suite: fails every store call from call N on, then restarts over the same cache and store. Young objects are untouched inside the grace period; reconcile at grace 0 leaves no orphans and deletes no referenced object.
  - Conversion suite: the same for encrypt and decrypt; the manifest never references a missing object.
  - Ordering: new object put first, then the local rename, the old object retired last; a test asserts it.
  - httpapi sweeps fail every fake-S3 request of the note operations and of notebook rename and delete: typed 503, 504 or 502, the notebook whole and the operation retryable.
  - Bug found and fixed: a failed note `Rename` or folder `RenameDir` left the empty destination folders it had just created. `resolveParentMade` now reports the folders it created and a deferred `unmake` removes them deepest first with a non-recursive `os.Remove` (never a non-empty or pre-existing folder).
  - Known limits: the kill model fails store calls only, local steps still run, so it is not a real process kill. A kill between the header put and the manifest save of an opaque rename leaves the store header name ahead of the manifest name (every referenced object still exists). Decision (#300): the sealed header is the source of truth, because the name index is rebuildable from headers (ADR 0006). Reordering (save first) would only move the gap to the other side, and the store cannot be undone after a kill. So the reconcile pass (`alignHeaders`, run first) reads the sealed header of each indexed object older than the grace period and renames the index entry to the header's name (completing the rename), saves the index and refreshes the cache header; it deletes nothing and logs counts only (a WARN with the failed and aligned counts when a name could not be taken). A header name that is unusable or taken is left alone and counted as failed. Concurrency: opaque note and folder renames hold the per path write locks (the same 64 per notebook as Write) from the header put to the saved index, and the pass takes the locks of the old and the new name and reads the index entry and the header again under them, so a rename in flight is neither undone nor overwritten. Cost: the header is read with a plain Get that stops after the header (`crypt.ReadMeta`, at most `crypt.MaxHeaderLen` bytes, then the body is closed unread; the Store interface has no ranged read), and an object whose size and ModTime equal the version a previous pass already compared is not fetched at all, so a pass over an unchanged notebook makes no Get and a first pass reads a few hundred bytes per note. A new kill test (`aProcessDyingAfterTheResealedHeaderPutIsRepairedByReconcile`) dies after each put of note and folder rename and asserts header name == manifest name, no note lost, no orphan.
- **Integration**: kill-restart tests cut the store at call n and cancel the run's context (`cutStore`, `internal/notebooks/convert_remote_test.go`, also `internal/vault/convert_remote_test.go`), then run again and assert it finishes with no orphans; for every n up to the full run. Against a real backend, `internal/objstore/minio_integration_test.go` (`TestMinIOContract`, `TestMinIOProbe`) runs the shared contract and capability probe on a prefixed store and sweeps after itself. It skips unless `NOTEROOT_S3_TEST_ENDPOINT` is set. `scripts/minio-test.sh` (`make test-minio`) starts a pinned MinIO container with random throwaway credentials, creates the bucket and runs `go test -run TestMinIO ./internal/objstore/`. `TestIntegrationHarnessAgainstFakeS3` runs the same bodies on the fake so the harness is tested without docker. MinIO has no error injection here; failure modes stay on the fake.

### Decision: drafts stay local

Drafts stay local (`.notebook/drafts`), not in the object store, for simplicity
(owner decision, #247 and #227). Revisit if drafts gain a caller.

### Decision for #223

A disabled or failing S3 **gates storage by making the notebook read-only**.
There is no fallback to local. When S3 is not configured, nothing is probed
and nothing is gated.

## Consequences

- Large change: an object-store interface, write-through vault, store
  identity, git bundle shipping and a `platform.db` snapshot. Delivered in
  #226-#232.
- Writes depend on S3 latency and availability; reads do not.
- A local disk loss with S3 intact loses nothing except unshipped git
  history.
- Operators must not point two instances at one store (single instance
  assumption, #233).
- Residual: S3 object names and sizes follow ADR 0006's padding for
  encrypted notebooks; plain notebooks expose vault paths to the bucket
  operator, so use an encrypted notebook or SSE where that matters.
- There is no per-notebook S3 toggle and no acknowledgement (owner decision,
  #269): one bucket per app, each notebook under its own prefix. Instead the
  owner is told that note paths are visible: the encryption status field
  `keysVisible` (true when the opt-in is on and the notebook is not opaque, or
  is encrypted with an unfinished conversion; carried by the status only, not
  by the notebook list); a warning in Settings → Encryption (element
  `encryption-keys-warning`, a polite live region: role `note`, aria-live
  `polite`, aria-label). Plain notebook text: names, folder structure and
  sizes are object keys readable by whoever operates the bucket; encrypting
  hides names and folders, approximate sizes stay visible. Encrypted notebook
  with plain names: use Hide file names to hide names and folders (when
  locked: unlock first); and one WARN log line per such notebook at
  server start (message "note storage: note paths are object keys visible to
  the bucket operator; hide file names to avoid it", field `notebook=<slug>`
  only).

## Downstream tickets and scope changes

| Ticket | Role / change |
| --- | --- |
| #226 | object-store interface (`Put/Get/Head/Delete/List`), per-notebook key prefix; generalizes `resources.Store` |
| #227 | vault, trash and drafts behind it with write-through and cache (#108); drafts stay local, not in the store (decided; may be revisited, see Decision: drafts stay local) |
| #228 | store id, marker, migrate / start fresh / attach (#105) |
| #229 | git bundles, manifest, compaction, restore; failure-injection tests |
| #230 | `platform.db` snapshot |
| #231 | read-only mode and banner (closes #223, and #224 with #229's tests) |
| #232 | capability probe, MinIO fixture, compatibility doc |
| #233 | multi-instance: writer lease, shared cache, sessions, locks (future) |
| #46 | reuse key scheme and marker; shipped in #267 (scheduled backups only, key scheme `<store>/<notebook>/backups/`, marker and `s3-store-id` shared with #251) |

## Status of note writes (#251)

Note writes go to the object store first only with the server-level opt-in
`NOTEROOT_S3_NOTES` (off by default; owner proposal on #251, confirmation
pending). Covered: PUT note, plugin note write, tar import, archive import
(dry runs excluded), at `<store id>/<notebook slug>/vault/<note path>` or the
opaque id key, before the local file changes. The #228 start check runs at the
first note write and refusals answer 423 (`store_mismatch`, `marker_missing`,
`marker_corrupt`, `marker_unsupported`). Start check errors that are not a
refusal (for example an unreadable remembered store id) answer 503, 504 or 502
like any storage failure; the check is bounded by the default write timeout.
Trash (#247) is covered as well: trashing a note (DELETE note, DELETE folder)
stores the entry at `<store id>/<notebook>/trash/<name>` (plain: flattened note
path, percent-encoded; opaque: the note id) and its record at the same key plus
`.json`, removes the vault object, and only then moves the local file. Only
opaque notebooks upload sealed ciphertext with opaque names; in an encrypted
notebook with visible names the entry file is sealed but its JSON record and
the key carry the note path; plain notebooks upload the file and record as
plain text (the path is in the key, as for vault objects). A failure before the
vault object is removed leaves the note and all local files as before (503, 504
or 502), but the store may keep the new trash entry next to the still present
vault object (a retry overwrites it); a folder move that fails partway leaves
the notes already moved in the trash (answered with an error; a retry
continues). Entries trashed twice in one second are named `name-1.md` (counter
before the extension); entries named by older versions (`name.md-1`) stay
listed and removable. Permanent delete, empty trash, trash folder delete and
the retention purge remove the record then the object first; a store failure
keeps the local entry and the next try finishes it; a trash folder delete that
fails partway answers the storage error, not 200. Restore order: vault object
put first, local restore next, then the trash entry is removed from the store;
if that last removal fails the note is restored and a stale trash entry stays
in the store (logged at WARN) until the next purge or the reconcile of
#275. Known limit: writes and renames hold a per path lock across the store call. The locks are kept per notebook (64 per vault root, #273), so a hung store delays only writes and renames in the same notebook whose path hashes to the same lock, for at most the per call timeout (30 s default), never other notebooks. The retention sweep does not touch the store when nothing is due. Drafts
stay local (`.notebook/drafts`) and are not stored in the object store (owner
decision on #227 and #247; may be revisited). Reads and cold cache (#248): the vault directory is a cache of the object store. A warm cache never contacts the store (it is resolved lazily, so not even the start check runs). A note missing locally is fetched once from its key and cached (atomic write); a second read makes no request. A sealed file that cannot be decoded is refetched once and never served wrong; an equally damaged store copy is reported as the error. A note the store lacks is 404; a cold note with an unreachable store is 503, 504 or 502; a warm notebook reads fine while the store is down. When the notebook cache is not marked complete (a fresh disk, or the first start after the opt-in; the marker is written once a listing finishes), the first tree request (and the server at start, in the background) lists the notebook vault prefix with pagination and fetches the missing objects into place (Hydrate), the trash too (entries and records). A failure is returned as 503, 504 or 502, never as an empty notebook, and the next request tries again; files already present are never refetched. Opaque notebooks: objects come back under their ids and an empty manifest marks the layout; the name index is rebuilt from the sealed headers when the notebook is unlocked. The search index and the derived parts of state.db rebuild from the hydrated notes through the usual paths. Keys that do not map to a safe vault path are skipped and counted (Rejected). The cache is unbounded, with no eviction (open question 2 on #227, applied as the default). Rename and move (#274, part of #249): a plain notebook rename puts the new object under the new key first, then renames locally, then deletes the old key. A failed put changes nothing; a failed local rename drops the new key; a failed delete of the old key is logged at WARN ("stale object after rename") and not returned (the reconcile pass of #275 removes it). A folder rename does the same for every note: the cache is warmed first, each file is copied, all new objects are dropped on any failure, and the old ones are removed after the local rename. A single note rename also fills a cache that is not marked complete first (as the folder rename does), so a name taken only in the store is a conflict (409); a cache marked complete is trusted and makes no store request. A note present only in the store is fetched before its rename. Opaque layout: ids do not change so no object moves, but each renamed note's sealed header is re-sealed with the new name and put to the store before the name index saves; a failure restores the previous object. A store failure answers 503, 504 or 502 and the note or folder stays where it was. Reconcile (#275, part of #249; `internal/vault/reconcile.go`, `internal/httpapi/reconcile.go`): removes objects the cache no longer references (leftovers of failed deletes, renames, restores and conversions). It runs at start after the cache fill and on demand (`POST /n/{slug}/storage/reconcile`), and needs a complete cache (both completion markers), else it answers 409 (`ErrCacheIncomplete`). An object is referenced when the cache holds the file it stands for (note, sealed id file, trash entry or its record) and is never touched. An unreferenced object is removed only when a referenced local file holds exactly its bytes (the renamed note, the trashed copy, the restored note); otherwise it is kept and counted as kept, because a file removed from the cache outside the server must not take the only copy. In an opaque notebook an object keyed by a note name (plaintext left by a conversion) is removed when the name index knows the note and kept otherwise; a locked opaque notebook is not judged. Trash entries: the record is removed before the object. Each vault object is judged again under the write lock of its path right before its delete (still unreferenced, copy read again); a trash entry is rechecked (not back in the local trash, copy read again) before removal. An object younger than the grace period (`vault.DefaultReconcileGrace`, 10 minutes) is never judged and is counted as recent, because a write, rename, trash move or restore puts its object before the local file changes; leftovers of a failed delete are therefore removed by a run at least ten minutes later (next start or on demand). An object with no known age counts as young. Keys that map to no vault path are left alone. The deletes are independent, so a kill part way is finished by the next run; the pass is idempotent. A failed delete is counted and retried next run. A restore that failed locally after the store put leaves the note in the local trash; the pass removes the vault object the restore put (the local trash entry stays) and a retry of the restore puts it again. It logs counts only (referenced, deleted, kept, recent, failed); the route answer has the same fields. Not covered: state.db content that cannot be derived from notes, the notebook list and platform.db (#230, backups), cache eviction, drafts (kept local by decision). Conversion (#276, part of #249; `internal/crypt` `ConvertFileHook`, `internal/vault/convert_opaque.go`, `trash_convert.go`, `internal/notebooks/convert.go`): with the opt-in an encryption conversion (enable, decrypt, hide names) keeps the store in step. Before it lists what to convert, a conversion with the store first fills a cache that is not marked complete (vault and trash, as the start fill does), so a note only the store holds is converted and its plaintext object does not stay; this step pauses and retries like any store call. In place conversions (visible names, trash objects, plain vault Convert) put the converted bytes at the same key before the local file is replaced. Opaque encrypt: the sealed id object is put before the id file appears, and the name keyed plaintext object is removed after the manifest is saved and the plain file removed (Flush); opaque decrypt: the plain named object is put first and the id keyed object removed after the flush. Trash entries moving between plain and opaque names: the new entry (object and record) is put, then the old entry removed; a failure keeps both local forms and the retry finds the twin. At the end of a run (Finish) one listing removes leftovers a killed run could not remove: id objects the index does not know, and name keyed objects of notes the index knows that have no plain file; objects of notes still to convert are never touched. Every store call of the run pauses and retries after a pause (1, 2, 4 up to 30 seconds) and progress reports `paused`. An outage (unavailable) pauses without a ceiling and ends when the store returns or the server stops; a store that times out ten times in a row on one step stops the run with that error (job `failed`, resume continues); the owner can stop it with the cancel route (#278: POST encryption/cancel, job state canceled, resumable). A refusal (access denied, bad key) is not waited for and fails the run with the path. `job.paused` is cleared when the job ends in any state. A killed run is resumed by the existing pending marker and ends with the store holding exactly one object per note. A decrypt killed part way and resumed finishes the notes it had already decrypted (the sealed copy is still the source), so no sealed object stays in the store or on disk; a retry after a failed manifest flush does not decrypt twice. Logs: pause WARN lines carry notebook, direction, attempt and reason only; resume logs the pause length; a stop while paused is logged. Not covered: resources blobs (already outside the conversion for remote stores), git history.

Notebook rename and delete (#279, #280, part of #249; `internal/objstore/move.go`, `internal/httpapi/notes_remote.go`; opt-in `NOTEROOT_S3_NOTES` only, without it no notebook route makes a store call). All notebooks of one app share one bucket; each has its own prefix, the store id then the slug, and rename or delete of one notebook never touches another notebook's prefix. Rename (PATCH notebook): every object under the old prefix (vault, trash, blobs, git, backups) is first copied to the new slug prefix (`objstore.StartMove`; there is no server side copy, so each object is read and written), then the registry renames the directory, then the originals are removed (`Move.Finish`). A store failure before the local rename changes nothing: the copies are dropped, the answer is 503, 504 or 502 (or the usual 423 refusal) and the notebook stays under the old slug. Objects already at the new prefix that the source has no counterpart for refuse with 409 (the object store already holds data under that name); leftovers of a killed earlier run with the same relative keys are overwritten, so a retry resumes. Finish copies an original again only when its copy is missing (not found) or older than it (a write made during the move) and keeps a target object that is newer. Any other Head error leaves the original in place and logs ERROR ("objects could not be carried over and stay under the old prefix", with the count, no keys): the original may be the only copy, and there is no automatic cleanup for that prefix. A failed delete of an old object is logged at WARN ("notebook rename: old objects remain in the object store", with the count left, no keys) and not returned, but the old prefix is recorded in `store-cleanup.json` in the data directory (`internal/httpapi/store_cleanup.go`). That list is retried at server start (before the cache fill) and before any notebook is created, renamed or deleted with the opt-in; if the cleanup fails the operation is refused with 503, 504 or 502, so a slug is never reused over leftovers. A prefix whose notebook is registered again is dropped from the list untouched (live data is never cleaned). The list is only ever applied to the whole prefix of one notebook slug under the store id (store id, slug, trailing slash); any other entry (a sub prefix, the store root, the `archived_notebooks` area, another store id) is dropped with a WARN and never deleted. A damaged file is set aside as `store-cleanup.json.damaged` and a new list starts; the file is written with an fsync before the rename. A rename to the same slug makes no store call. Delete: the local directory is archived as before (name `slug-unixtime`). With the opt-in the notebook's objects first move to the archive prefix: store id, the reserved segment `archived_notebooks` (slugs have no underscore, so it never collides), then `slug-unixtime`, the same name as the local archive (`Registry.DeleteAt` gives the caller the stamp). The archive prefix must be empty (`StartMove` with `requireEmpty`), so two deletes of the same slug in one second never overwrite an archive: the second answers 409 and the notebook stays (retry a second later). Nothing is erased, and a notebook created later with the same slug starts empty. Failure rules are those of rename (the notebook stays). Restoring an archived notebook is a manual operator step (rename the local archive back and move the prefix back); there is no route yet. Hydrate and reconcile only walk registered notebooks, so the archive prefix is never listed by them. Accepted limits: no lock covers the window of a move. (a) A note deleted or trashed while the copy runs comes back at the new prefix and is removed by the reconcile pass (older than the grace, unreferenced locally). (b) A request that resolved the old slug just before the local rename may still write one object to the old prefix after Finish listed it; it stays as an orphan under an unused prefix. Finish runs inside the request.

Built: startup probe (#236), the read-only switch and
banner (#231, see below). Without the opt-in S3 holds attachments and offsite backups
only.

### Git bundles (#229)

Built as above, only with `NOTEROOT_S3_NOTES`. The manifest is JSON: `version` 1, `branch`, `bundles[{seq, head, base, size, sha256}]`; `base` is empty for a full bundle. Only HEAD's branch is shipped.

Compaction cadence, decided: a chain holds up to 20 bundles; the next ship uploads one full bundle that replaces the chain, and the replaced and orphan bundles are deleted after the new manifest is written.

Rebase on rewrite, decided: an encryption or decryption replaces the repository, so a marker file `.notebook/git-ship-rebase` is written before the rewrite. The next ship replaces the shipped history with the new one, deletes the old bundles and removes the marker. Without the marker a history that does not continue the shipped one is refused (`diverged`).

Plain notebooks leak vault paths in commit messages and the tree to the bucket operator (accepted; use an encrypted notebook). Encrypted notebooks ship ciphertext, commit messages without a path, and a manifest with only commit ids, sizes and hashes.

## Sealing key for platform.db snapshots (#230)

`platform.db` holds secrets, so snapshots are never stored in plain text. The server-held key is derived (HKDF-SHA256, label `noteroot platform.db snapshot v1`) from `NOTEROOT_BACKUP_SIGNING_KEY`; no new key to manage, but snapshots need S3 and that key. Rotating the signing key makes old snapshots unreadable: restore logs a hint and reports `no_valid_snapshot`. Keep the old key or accept losing the secrets.

## Open points

- Defaults for N, M and the backoff, to be tuned in #231.
- Cache size and eviction policy (#227): decided as unbounded, no eviction, for #248; revisit if caches grow too large.
- Bundle compaction cadence (#229): decided, chain of 20 (see Git bundles).
