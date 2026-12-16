/**
 * Browser-side client for the note, folder, trash and notebook-transfer
 * endpoints.
 *
 * Every mutation sends a JSON, markdown or multipart content type (the
 * server's CSRF layer rejects form-urlencoded) and surfaces failures as
 * Error objects carrying the HTTP `status` and, for 412 responses,
 * `currentSha`.
 */

import { isOnline, syncOnlineFromResponse, OfflineError, purgeOfflineNotebook, cacheIfUncontrolled } from './offline.js';
import { observeResponse } from './offline-policy.js';
import { queueUpdate, isNetworkError, getLocalDraft, settleOnlineSave, mayHaveLocalDraft } from './offline-writes.js';

const enc = encodeURIComponent;

async function failure(r) {
  let data = {};
  try {
    data = await r.json();
  } catch {
    /* empty or non-JSON body */
  }
  const err = new Error(data.error || r.statusText || `request failed (${r.status})`);
  err.status = r.status;
  err.currentSha = data.currentSha;
  err.code = data.code;
  const retryAfter = r.headers?.get?.('Retry-After');
  if (retryAfter) err.retryAfter = retryAfter;
  return err;
}

/**
 * A replayed write (#153) was answered by something that is not the API: a
 * login redirect, a login page, a 401. It is neither success nor conflict;
 * the sync engine pauses and keeps the outbox as it is.
 */
export class AuthRequiredError extends Error {
  constructor(reason) {
    super('Sign in again to send your saved changes.');
    this.name = 'AuthRequiredError';
    this.authRequired = true;
    this.reason = reason;
  }
}

// Whether an answer to a replayed write came from a login wall rather than
// the API. 429 and 5xx are the server (or a proxy) failing, not signing in.
function loginWall(r) {
  if (r.type === 'opaqueredirect' || r.redirected) return 'redirect';
  if (r.status === 401) return 'unauthorized';
  if (r.status === 429 || r.status >= 500) return null;
  const type = r.headers?.get?.('Content-Type') || '';
  return type && !/json/i.test(type) ? 'not-json' : null;
}

/**
 * Single chokepoint for every mutation (#118): a non-GET call is
 * refused outright while offline, before it ever reaches the network,
 * so trash/lock/notebook/import actions all read "offline" from one
 * place. GETs pass through fetchImpl untouched — the service worker
 * decides whether to answer from the network or its offline cache.
 *
 * A request's own failure never flips `isOnline()` to false here: an
 * isolated network error (a flaky connection, a mocked-but-unexpected
 * call in a test) is not proof the whole app is offline, only that
 * this one call failed, and the caller already gets that failure as a
 * normal rejected promise. Going offline is read from the browser's
 * own online/offline events; coming back online is confirmed the
 * moment any request succeeds without the service worker's
 * offline-cache tag (syncOnlineFromResponse).
 *
 * `offlineCache: true` additionally mirrors a successful GET straight
 * into the offline cache from here (#125) — only when the page isn't
 * yet service-worker controlled (see cacheIfUncontrolled), which is
 * exactly the case where sw.js's own fetch interception, which would
 * otherwise do this, never gets a chance to run at all.
 */
async function request(method, url, { body, headers = {}, offlineCache = false, replay = false } = {}, fetchImpl = globalThis.fetch) {
  if (method !== 'GET' && !isOnline()) throw new OfflineError();
  const init = { method, headers: { Accept: 'application/json', ...headers } };
  if (body !== undefined) init.body = body;
  // A replay never follows a redirect: a cross-origin login redirect would
  // fail as an opaque network error, and a followed one answers 200 HTML.
  if (replay) init.redirect = 'manual';
  const r = await fetchImpl(url, init);
  syncOnlineFromResponse(r);
  observeResponse(url, r);
  if (replay) {
    const wall = loginWall(r);
    if (wall) throw new AuthRequiredError(wall);
  }
  if (!r.ok) throw await failure(r);
  // 202 is a progress answer, not content (#222): never mirror it.
  if (offlineCache && r.status !== 202) await cacheIfUncontrolled(url, r);
  try {
    return await r.json();
  } catch {
    if (replay) throw new AuthRequiredError('not-json'); // a 2xx that is not the API's JSON
    return {};
  }
}

const JSON_TYPE = { 'Content-Type': 'application/json' };
const MARKDOWN_TYPE = { 'Content-Type': 'text/markdown; charset=utf-8' };

/**
 * GET the folder/note tree.
 *
 * Deliberately not `{ offlineCache: true }` (#125) unlike getNote/
 * getSource/listTags/getFolderPrefs below: this is the single
 * hottest, most frequently re-fetched endpoint in the app (every
 * tree refresh), and mirroring it directly from the page on an
 * uncontrolled first load isn't worth the risk — once the service
 * worker does take control (almost always well before a human
 * finishes their first click, per #118's own measurements), its own
 * interception covers it anyway. The note itself (what #125 was
 * actually filed about) is what matters most to get right here.
 */
export function getTree(slug, f) {
  return request('GET', `/n/${enc(slug)}/tree`, {}, f);
}

const TAGS_POLL_MS = 1000;

/**
 * Frontmatter tags: {tags: {tag: [note paths]}}.
 *
 * While the server builds the notebook's first index it answers 202 with
 * {building, indexed, total} (#222). This polls until the real answer
 * arrives, handing each progress body to `onProgress`. `cancelled()` is
 * asked before every wait; when it says true the poll ends with an empty
 * tag map, which the caller must treat as discarded.
 */
export async function listTags(slug, f, { onProgress, cancelled, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  for (;;) {
    const data = await request('GET', `/n/${enc(slug)}/tags`, { offlineCache: true }, f);
    if (!data?.building) return data;
    onProgress?.(data);
    if (cancelled?.()) return { tags: {} };
    await sleep(TAGS_POLL_MS);
  }
}

/**
 * Near-duplicate report: {distance, groups: [{size, notes: [{path, title,
 * distance}]}]} (#262). Like listTags it polls the server's 202 build
 * answer, handing each progress body to `onProgress`; when `cancelled()`
 * says true the poll ends with null, which the caller must discard.
 */
export async function listDuplicates(slug, f, { onProgress, cancelled, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  for (;;) {
    const data = await request('GET', `/n/${enc(slug)}/duplicates`, {}, f);
    if (!data?.building) return data;
    onProgress?.(data);
    if (cancelled?.()) return null;
    await sleep(TAGS_POLL_MS);
  }
}

/** Saved searches (#259): {collections: [{id, name, query}]}. */
export function listCollections(slug, f) {
  return request('GET', `/n/${enc(slug)}/collections`, {}, f);
}

/** Create a collection: {id, name, query}. 409 when the name is taken. */
export function createCollection(slug, name, query, f) {
  return request('POST', `/n/${enc(slug)}/collections`, {
    headers: JSON_TYPE,
    body: JSON.stringify({ name, query }),
  }, f);
}

/** Rename and/or change the query; `changes` holds only the fields to change. */
export function updateCollection(slug, id, changes, f) {
  return request('PATCH', `/n/${enc(slug)}/collections/${enc(id)}`, {
    headers: JSON_TYPE,
    body: JSON.stringify(changes),
  }, f);
}

/** Delete a collection; the notes it matched are untouched. */
export function deleteCollection(slug, id, f) {
  return request('DELETE', `/n/${enc(slug)}/collections/${enc(id)}`, {}, f);
}

/** The notes a collection matches now: {collection, query, hits}. */
export function collectionNotes(slug, id, f, limit = 50) {
  return request('GET', `/n/${enc(slug)}/collections/${enc(id)}/notes?limit=${limit}`, {}, f);
}

/** Create a notebook: {slug, name, profile}. Slug is lowercase alnum+dash. */
export function createNotebook(slug, name = '', f) {
  return request('POST', '/api/v1/notebooks', {
    headers: JSON_TYPE,
    body: JSON.stringify({ slug, name }),
  }, f);
}

/** Rename a notebook's slug: {slug, name, profile}. */
export function renameNotebook(slug, newSlug, f) {
  return request('PATCH', `/api/v1/notebooks/${enc(slug)}`, {
    headers: JSON_TYPE,
    body: JSON.stringify({ slug: newSlug }),
  }, f);
}

/** Archive a notebook: {deleted, archived}. Leaves the list; recoverable on the server. */
export function deleteNotebook(slug, f) {
  return request('DELETE', `/api/v1/notebooks/${enc(slug)}`, { headers: JSON_TYPE }, f);
}

/** A note's rendered view: {path, id, title, sha, html, outgoing, backlinks, ...}. */
export function getNote(slug, path, f) {
  return request('GET', `/n/${enc(slug)}/note?path=${enc(path)}`, { offlineCache: true }, f);
}

/** A note's exact source text. */
export async function getRaw(slug, path, f = globalThis.fetch) {
  return (await getSource(slug, path, f)).text;
}

/**
 * A note's source with the version it came from, read from one response
 * so the two always match: {text, sha (ETag, null if absent), modified
 * (Last-Modified in ms, null if absent)}. Guard writes derived from
 * `text` with this `sha`, never with one read separately.
 */
export async function getSource(slug, path, f = globalThis.fetch, { preferLocal = true } = {}) {
  // An unsynced local edit is the newest text there is (#151): `sha` is the
  // version it started from, so writes derived from it stay guarded.
  const local = preferLocal && mayHaveLocalDraft(slug, path) ? await getLocalDraft(slug, path) : null;
  if (local) return { text: local.content, sha: local.baseSha, modified: local.updatedAt, local: true };
  const url = `/n/${enc(slug)}/raw?path=${enc(path)}`;
  const r = await f(url);
  syncOnlineFromResponse(r);
  observeResponse(url, r);
  if (!r.ok) throw await failure(r);
  await cacheIfUncontrolled(url, r);
  const header = (name) => r.headers?.get?.(name) || '';
  const sha = header('ETag').replace(/^W\//, '').replace(/"/g, '') || null;
  const modified = Date.parse(header('Last-Modified')) || null;
  return { text: await r.text(), sha, modified };
}

// Headers of a note save, shared by the online path and the replay of a
// queued one (#153) so both guard the write the same way.
function saveHeaders({ baseSha, createOnly }) {
  const headers = { ...MARKDOWN_TYPE };
  if (baseSha) headers['If-Match'] = `"${baseSha}"`;
  else if (createOnly) headers['If-None-Match'] = '*';
  return headers;
}

const notePutUrl = (slug, path) => `/n/${enc(slug)}/note?path=${enc(path)}`;

/**
 * Send a queued update again (#153): the same PUT, headers and `If-Match`
 * as an online save, plus `Idempotency-Key` (the operation id, so a retry
 * after a lost response has its effect once). It never queues, never
 * touches the local copy (the sync engine settles that) and never follows a
 * redirect: a login redirect, a login page or a 401 throws
 * {@link AuthRequiredError}. Other failures carry `status`, `currentSha`
 * (412) and `retryAfter` like any request.
 */
export function replayUpdate(slug, path, content, { baseSha = null, idempotencyKey }, f) {
  const headers = { ...saveHeaders({ baseSha, createOnly: false }), 'Idempotency-Key': idempotencyKey };
  return request('PUT', notePutUrl(slug, path), { body: content, headers, replay: true }, f);
}

/**
 * Create a note while replaying (#154), e.g. a conflict copy: `If-None-Match:
 * *` so an existing path is a 412, an `Idempotency-Key` so a retry after a
 * lost answer finds the same note, no redirects (a login wall throws
 * {@link AuthRequiredError}) and no queueing.
 */
export function replayCreate(slug, path, content, { idempotencyKey }, f) {
  const headers = { ...saveHeaders({ baseSha: null, createOnly: true }), 'Idempotency-Key': idempotencyKey };
  return request('PUT', notePutUrl(slug, path), { body: content, headers, replay: true }, f);
}

/**
 * Save a note's source: {path, id, sha, mtime}. `baseSha` refuses to
 * overwrite a change made elsewhere (412), `createOnly` refuses an
 * existing path (412), `force` overwrites regardless.
 *
 * An update (neither `createOnly` nor `force`) that cannot reach the
 * server, because the app is offline (nothing is sent) or the request
 * failed with a network error, is kept on this device and queued instead
 * (#151): the result is then `{queued: true, path, sha: null}` and the
 * caller keeps its `baseSha`. A refusal by the server (4xx, 5xx, 412) is
 * never queued, and an excluded notebook is refused with an explanation.
 * `queueOffline: false` opts a background write out of queueing: it then
 * fails offline like any other mutation.
 */
export function saveNote(slug, path, content, { baseSha = null, createOnly = false, force = false, queueOffline = true } = {}, f) {
  const headers = saveHeaders({ baseSha, createOnly });
  const q = force ? '&force=1' : '';
  const queueable = !createOnly && !force && queueOffline;
  if (queueable && !isOnline()) return queueUpdate(slug, path, content, baseSha);
  const sent = request('PUT', `${notePutUrl(slug, path)}${q}`, { body: content, headers }, f);
  // Plain chaining (no async wrapper): the online path adds as few turns
  // of the event loop as possible, and a new note has nothing to reconcile.
  if (createOnly) return sent;
  return sent.then(
    (res) => (mayHaveLocalDraft(slug, path) ? reconcile(slug, path, content, res) : res),
    (e) => {
      if (queueable && isNetworkError(e)) return queueUpdate(slug, path, content, baseSha);
      throw e;
    },
  );
}

// An online save supersedes an unsynced local edit of the same note; a
// failure here must not fail the save that went through.
async function reconcile(slug, path, content, res) {
  try {
    await settleOnlineSave(slug, path, content, res?.sha);
  } catch (e) {
    console.warn('[notes-api] a queued edit could not be reconciled with the saved note', e?.name);
  }
  return res;
}

export { getLocalDraft, discardLocalDraft, mayHaveLocalDraft } from './offline-writes.js';

/** Create a note; fails with 412 when the path already exists. */
export function createNote(slug, path, content, f) {
  return saveNote(slug, path, content, { createOnly: true }, f);
}

/**
 * Soft-delete a note into the trash, guarded by its current sha, or by
 * `baseSha` when the caller knows the version it means to delete (a change
 * since is then a 412).
 */
export async function deleteNote(slug, path, f, { baseSha } = {}) {
  const sha = baseSha ?? (await getNote(slug, path, f)).sha;
  return request('DELETE', `/n/${enc(slug)}/note?path=${enc(path)}`, {
    headers: { ...JSON_TYPE, 'If-Match': `"${sha}"` },
  }, f);
}

export function moveNote(slug, from, to, f) {
  return request('PATCH', `/n/${enc(slug)}/note`, { body: JSON.stringify({ from, to }), headers: JSON_TYPE }, f);
}

export function createFolder(slug, path, f) {
  return request('POST', `/n/${enc(slug)}/folder`, { body: JSON.stringify({ path }), headers: JSON_TYPE }, f);
}

export function moveFolder(slug, from, to, f) {
  return request('PATCH', `/n/${enc(slug)}/folder`, { body: JSON.stringify({ from, to }), headers: JSON_TYPE }, f);
}

/** Trash every note in a folder and remove the folder. */
export function deleteFolder(slug, path, f) {
  return request('DELETE', `/n/${enc(slug)}/folder?path=${enc(path)}`, { headers: JSON_TYPE }, f);
}

/**
 * {folderPath: {emoji, color}} for every folder with a user-assigned
 * icon/color — the notebook's own server-side state, so it follows
 * the user to any browser or device.
 */
export async function getFolderPrefs(slug, f) {
  const data = await request('GET', `/n/${enc(slug)}/folder-prefs`, { offlineCache: true }, f);
  return data.prefs || {};
}

/** Set (or, when both parts are empty, clear) a folder's icon and color. */
export function setFolderPref(slug, path, { emoji = '', color = '' } = {}, f) {
  return request('PUT', `/n/${enc(slug)}/folder-prefs`, {
    headers: JSON_TYPE,
    body: JSON.stringify({ path, emoji, color }),
  }, f);
}

/** Probe the S3 backend again and return {ok, probe} (#236). */
export function probeS3(f) {
  return request('POST', '/api/v1/integrations/s3/probe', { headers: JSON_TYPE, body: '{}' }, f);
}

/** Whether notes are in the object store and whether they are read-only now (#231). */
export async function getStorageStatus(f) {
  const data = await request('GET', '/api/v1/storage/status', {}, f);
  return data.notes || { enabled: false, readOnly: false };
}

/** The sidebar sections this user hid, stored on the server (#277). */
export async function getSidebarHidden(f) {
  const data = await request('GET', '/api/v1/user/sidebar', {}, f);
  return Array.isArray(data.hidden) ? data.hidden : [];
}

/** Replace the hidden list; the server refuses to hide the trash. */
export async function putSidebarHidden(hidden, f) {
  const data = await request('PUT', '/api/v1/user/sidebar', {
    headers: JSON_TYPE,
    body: JSON.stringify({ hidden }),
  }, f);
  return Array.isArray(data.hidden) ? data.hidden : [];
}

/**
 * The trash: `{entries, retentionDays}`. `retentionDays` is 0 when the
 * notebook never purges automatically; each entry then has no
 * `expiresAt`.
 */
export async function listTrash(slug, f) {
  const data = await request('GET', `/n/${enc(slug)}/trash`, {}, f);
  return { entries: data.entries || [], retentionDays: Number(data.retentionDays) || 0 };
}

export function restoreTrash(slug, name, f) {
  return request('POST', `/n/${enc(slug)}/trash/restore?name=${enc(name)}`, { headers: JSON_TYPE }, f);
}

/** Permanently delete one trash entry by its server-side name. */
export function deleteTrashEntry(slug, name, f) {
  return request('DELETE', `/n/${enc(slug)}/trash?name=${enc(name)}`, { headers: JSON_TYPE }, f);
}

/** Restore every trashed note from a folder (`path`) or all (`all`). */
export function restoreTrashFolder(slug, { path = null, all = false } = {}, f) {
  let q = '';
  if (all) q = '?all=1';
  else if (path) q = `?path=${enc(path)}`;
  return request('POST', `/n/${enc(slug)}/trash/restore-folder${q}`, { headers: JSON_TYPE }, f);
}

/** Delete every trashed note from a folder for good. */
export function deleteTrashFolder(slug, path, f) {
  return request('DELETE', `/n/${enc(slug)}/trash/folder?path=${enc(path)}`, { headers: JSON_TYPE }, f);
}


/**
 * Set how long the notebook keeps trashed notes. `days` of 0 means
 * never purge. Returns `{retentionDays, purged}` — shortening retention
 * sweeps straight away, and `purged` says how many went.
 */
export function setTrashRetention(slug, days, f) {
  return request('PUT', `/n/${enc(slug)}/trash/settings`, {
    headers: JSON_TYPE,
    body: JSON.stringify({ retentionDays: Number(days) }),
  }, f);
}

/** Run the retention sweep now, or empty the trash outright. */
export function purgeTrash(slug, { all = false } = {}, f) {
  const q = all ? '?all=1' : '';
  return request('POST', `/n/${enc(slug)}/trash/purge${q}`, { headers: JSON_TYPE }, f);
}

/** The whole notebook (notes + notebook.toml) as a .tar.gz Blob. */
export async function exportNotebook(slug, f = globalThis.fetch) {
  const r = await f(`/n/${enc(slug)}/export`);
  if (!r.ok) throw await failure(r);
  return r.blob();
}

/**
 * A sidebar multi-selection (notes and/or whole folders) as a .zip Blob.
 * `paths` may mix note and folder paths; the server expands folders to
 * every note beneath them. `attachments` adds every referenced resource
 * blob, deduplicated across the selection.
 */
export async function exportSelection(slug, paths, { attachments = false } = {}, f = globalThis.fetch) {
  const q = new URLSearchParams();
  for (const p of paths) q.append('path', p);
  if (attachments) q.set('attachments', '1');
  const r = await f(`/n/${enc(slug)}/export/selection?${q.toString()}`);
  if (!r.ok) throw await failure(r);
  return r.blob();
}

/**
 * Import a .tar.gz of notes: {dryRun, entries: [{path, size, sha, status,
 * message}]} with status created | updated | skipped | error. A dry run
 * only reports what would happen.
 */
export function importNotebook(slug, file, { dryRun = false } = {}, f) {
  const form = new FormData();
  form.append('file', file, file.name || 'import.tar.gz');
  return request('POST', `/n/${enc(slug)}/import${dryRun ? '?dry_run=true' : ''}`, { body: form }, f);
}

// --- resumable notebook import/export (large notebooks) ---
//
// Export builds the archive server-side and resolves once it is ready
// to download; the download itself is left to the browser (a multi-GB
// archive has no business living in a JS Blob), whose own download
// manager already resumes a dropped connection over Range, which the
// download endpoint supports. Import uploads the archive in
// offset-fenced chunks, so a dropped connection or a page left idle
// mid-upload costs at most the in-flight chunk, never the bytes already
// accepted — the same shape as the server's job model in transfer.go.

/** Start a server-side export build: {id, status: "building"}. */
export function createExportJob(slug, f) {
  return request('POST', `/n/${enc(slug)}/export/jobs`, { headers: JSON_TYPE }, f);
}

/** One export job's state: {status, size?, error?}. */
export function exportJobStatus(slug, id, f) {
  return request('GET', `/n/${enc(slug)}/export/jobs/${enc(id)}`, {}, f);
}

/** The browser-downloadable URL for a finished export job. */
export function exportJobDownloadUrl(slug, id) {
  return `/n/${enc(slug)}/export/jobs/${enc(id)}/download`;
}

/** Cancel a build in progress, or discard a finished job's archive. */
export function cancelExportJob(slug, id, f) {
  return request('DELETE', `/n/${enc(slug)}/export/jobs/${enc(id)}`, { headers: JSON_TYPE }, f);
}

async function pollExportJob(slug, id, f, intervalMs) {
  for (;;) {
    const info = await exportJobStatus(slug, id, f);
    if (info.status === 'done') return info;
    if (info.status === 'error') throw new Error(info.error || 'export failed');
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

/**
 * Build a notebook export and resolve once it is ready: {id, url, size}.
 * `url` is a direct link the caller can hand to the browser (anchor
 * click, `window.open`, drop into a download manager) to stream the
 * finished archive without ever holding it in page memory.
 */
export async function exportNotebookReady(slug, f = globalThis.fetch, { intervalMs = 300 } = {}) {
  const created = await createExportJob(slug, f);
  const info = await pollExportJob(slug, created.id, f, intervalMs);
  return { id: created.id, url: exportJobDownloadUrl(slug, created.id), size: info.size };
}

/** Start a resumable import upload session: {id, offset: 0}. */
export function createImportJob(slug, f) {
  return request('POST', `/n/${enc(slug)}/import/jobs`, { headers: JSON_TYPE }, f);
}

/** The offset a resuming upload should continue from: {id, offset}. */
export function importJobStatus(slug, id, f) {
  return request('GET', `/n/${enc(slug)}/import/jobs/${enc(id)}`, {}, f);
}

/** Cancel an upload in progress and discard its staged bytes. */
export function cancelImportJob(slug, id, f) {
  return request('DELETE', `/n/${enc(slug)}/import/jobs/${enc(id)}`, { headers: JSON_TYPE }, f);
}

/**
 * Upload one chunk at `offset`. A 409 (the server disagrees with the
 * caller's offset) resolves as `{conflict: true, offset}` instead of
 * throwing, so importNotebookResumable can resync and retry without
 * treating a stale offset as a hard failure.
 */
async function appendImportChunk(slug, id, offset, chunk, f) {
  if (!isOnline()) throw new OfflineError();
  const r = await f(`/n/${enc(slug)}/import/jobs/${enc(id)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/octet-stream', 'X-Noteroot-Offset': String(offset) },
    body: chunk,
  });
  if (r.status === 409) {
    let data = {};
    try { data = await r.json(); } catch { /* empty or non-JSON body */ }
    return { conflict: true, offset: Number(data.offset) || 0 };
  }
  if (!r.ok) throw await failure(r);
  const data = await r.json();
  return { conflict: false, offset: Number(data.offset) };
}

/**
 * Upload `file` as a notebook import archive in chunks of `chunkSize`
 * bytes, surviving transient failures by resyncing to whatever offset
 * the server reports — via the chunk response on a 409, or a status
 * fetch after any other failure — rather than assuming the client's own
 * count is still correct. Up to `maxRetries` consecutive failures are
 * tolerated per chunk before giving up. Resolves to the job id, not yet
 * applied or even validated — call completeImportJob next.
 */
export async function uploadImportArchive(
  slug, file, { chunkSize = 8 << 20, maxRetries = 5 } = {}, f = globalThis.fetch,
) {
  const { id } = await createImportJob(slug, f);
  let offset = 0;
  let retries = 0;
  while (offset < file.size) {
    const end = Math.min(offset + chunkSize, file.size);
    try {
      const result = await appendImportChunk(slug, id, offset, file.slice(offset, end), f);
      offset = result.offset;
      retries = 0;
    } catch (err) {
      retries += 1;
      if (retries > maxRetries) throw err;
      const status = await importJobStatus(slug, id, f);
      offset = status.offset;
    }
  }
  return id;
}

/**
 * Validate (dry run) or apply an uploaded import job: {dryRun, entries},
 * the same shape as importNotebook. A dry run leaves the job in place —
 * the bytes are already on the server, so confirming afterward calls
 * this again with dryRun: false on the same id, never re-uploading.
 */
export function completeImportJob(slug, id, { dryRun = false } = {}, f) {
  const q = dryRun ? '?dry_run=true' : '';
  return request('POST', `/n/${enc(slug)}/import/jobs/${enc(id)}/complete${q}`, { headers: JSON_TYPE }, f);
}

/**
 * Upload `file` and apply (or dry-run) it in one call: the shape most
 * callers want when there is no separate review step between the
 * upload and the decision to apply it. Resolves to the same {dryRun,
 * entries} shape as importNotebook.
 */
export async function importNotebookResumable(
  slug, file, { dryRun = false, chunkSize = 8 << 20, maxRetries = 5 } = {}, f = globalThis.fetch,
) {
  const id = await uploadImportArchive(slug, file, { chunkSize, maxRetries }, f);
  return completeImportJob(slug, id, { dryRun }, f);
}

/** Server-side backup (git bundle + state snapshot): the backup manifest. */
export function createBackup(slug, f) {
  return request('POST', `/n/${enc(slug)}/backup`, { headers: JSON_TYPE }, f);
}

/** Attachment storage: {backend, usedBytes, reservedBytes, quotaBytes, journal}. */
export function resourceStats(slug, f) {
  return request('GET', `/n/${enc(slug)}/resources/stats`, {}, f);
}

/** List uploaded resources. state defaults to "committed". */
export function listResources(slug, state = 'committed', f) {
  return request('GET', `/n/${enc(slug)}/resources?state=${enc(state)}&limit=500`, {}, f);
}

/** List every Karakeep-archived URL in the notebook and the notes that mention it. */
export function listKarakeepBookmarks(slug, f) {
  return request('GET', `/n/${enc(slug)}/integrations/karakeep/bookmarks`, {}, f);
}

/** Delete an uploaded resource by SHA. */
export function deleteResource(slug, sha, f) {
  return request('DELETE', `/n/${enc(slug)}/resources/${enc(sha)}`, { headers: { Accept: 'application/json' } }, f);
}

/**
 * Re-hash a stored blob and compare it to its sha (the content key):
 * {sha, status: "ok" | "missing" | "corrupted", size}.
 */
export function verifyResource(slug, sha, f) {
  return request('GET', `/n/${enc(slug)}/resources/${enc(sha)}/verify`, {}, f);
}

/**
 * Ask the server to fetch an external URL and store it as a resource
 * (#107 import attachment resolution). Same response shape as a direct
 * upload: {sha, filename, size, mime, created}.
 */
export function fetchResourceFromUrl(slug, url, f) {
  return request('POST', `/n/${enc(slug)}/resources/fetch`, { body: JSON.stringify({ url }), headers: JSON_TYPE }, f);
}

/**
 * Import a zip, tar or tar.gz of notes from another app (#140).
 * Every note lands under `dest` (a folder, "" for the root); attachments
 * are uploaded and their links rewritten. `dryRun` previews without
 * writing. Resolves to {dryRun, format, notes[], summary}.
 */
export function importForeignArchive(slug, file, { dest = '', dryRun = false } = {}, f) {
  const q = new URLSearchParams({ name: file.name || '' });
  if (dest) q.set('dest', dest);
  if (dryRun) q.set('dry_run', 'true');
  return request('POST', `/n/${enc(slug)}/import/archive?${q}`, {
    body: file, headers: { 'Content-Type': 'application/octet-stream' },
  }, f);
}

/** Vault-relative paths of every note that links to a resource. */
export function listResourceRefs(slug, sha, f) {
  return request('GET', `/n/${enc(slug)}/resources/${enc(sha)}/refs`, {}, f);
}

/**
 * Content-lock status for a path: {path, locked, unlocked, locks, exact?,
 * kind?, params}. `locked` is true when any lock covers the path;
 * `unlocked` is true when the current session has opened them all.
 * `kind` is present only when this exact path carries a lock.
 */
export function lockStatus(slug, path = '', kind = '', f) {
  const q = new URLSearchParams();
  if (path) q.set('path', path);
  if (kind) q.set('kind', kind);
  const qs = q.toString();
  return request('GET', `/n/${enc(slug)}/contentlock${qs ? `?${qs}` : ''}`, {}, f);
}

/** Set or change the password on a notebook, folder or note. */
export async function setLock(slug, path, kind, password, f) {
  const reply = await request('PUT', `/n/${enc(slug)}/contentlock`, {
    headers: JSON_TYPE,
    body: JSON.stringify({ path, kind, password }),
  }, f);
  // Whatever was read before the lock existed must not stay readable
  // offline behind it.
  await purgeOfflineNotebook(slug);
  return reply;
}

/** Remove a lock. Requires the path to be unlocked first. */
export function removeLock(slug, path, kind, f) {
  const q = new URLSearchParams({ path, kind });
  return request('DELETE', `/n/${enc(slug)}/contentlock?${q.toString()}`, { headers: JSON_TYPE }, f);
}

/** Enter a password to open a locked path. Sets the unlock cookie. */
export function unlock(slug, path, password, kind = '', f) {
  return request('POST', `/n/${enc(slug)}/contentlock/unlock`, {
    headers: JSON_TYPE,
    body: JSON.stringify({ path, kind, password }),
  }, f);
}

/** Re-lock a path, dropping the session that opened it. */
export async function relock(slug, path, kind = '', f) {
  const reply = await request('POST', `/n/${enc(slug)}/contentlock/lock`, {
    headers: JSON_TYPE,
    body: JSON.stringify({ path, kind }),
  }, f);
  await purgeOfflineNotebook(slug);
  return reply;
}

/** Get note history (git log for a file). */
export function getHistory(slug, path, { limit = 50, before = '' } = {}, f) {
  const q = new URLSearchParams();
  q.set('path', path);
  if (limit !== 50) q.set('limit', String(limit));
  if (before) q.set('before', before);
  return request('GET', `/n/${enc(slug)}/note/history?${q}`, {}, f);
}

/** Get diff between two commits for a note. */
export function getDiff(slug, path, from, to, f) {
  const q = new URLSearchParams();
  q.set('path', path);
  q.set('from', from);
  q.set('to', to);
  return request('GET', `/n/${enc(slug)}/note/diff?${q}`, {}, f);
}

// --- Encryption at rest (Settings → Encryption) ---
// Distinct from the content lock above: this encrypts the files on the
// server's disk. Passwords go in the request body only.

/** `{enabled, locked, pending, job}` for the notebook. */
export function encryptionStatus(slug, f) {
  return request('GET', `/n/${enc(slug)}/encryption`, {}, f);
}

/** What a conversion would touch: file counts, plaintext bytes, seconds. */
export function encryptionEstimate(slug, f) {
  return request('GET', `/n/${enc(slug)}/encryption/estimate`, {}, f);
}

function postPassword(slug, action, extra, f) {
  return request('POST', `/n/${enc(slug)}/encryption/${action}`, {
    headers: JSON_TYPE,
    body: JSON.stringify(extra),
  }, f);
}

/** Start encrypting the notebook with a new password (runs in the background). */
export async function enableEncryption(slug, password, f) {
  const reply = await postPassword(slug, 'enable', { password }, f);
  // Whatever was cached for offline reading before is plaintext.
  await purgeOfflineNotebook(slug);
  return reply;
}

/** Load the key into server memory. A wrong password rejects with status 403. */
export function unlockEncryption(slug, password, f) {
  return postPassword(slug, 'unlock', { password }, f);
}

/** Wipe the key from server memory. */
export async function lockEncryption(slug, f) {
  const reply = await request('POST', `/n/${enc(slug)}/encryption/lock`, {}, f);
  await purgeOfflineNotebook(slug);
  return reply;
}

/** Start decrypting the notebook back to plain files. */
export function disableEncryption(slug, password, f) {
  return postPassword(slug, 'disable', { password, confirm: true }, f);
}

/**
 * Hide the file and folder names of a notebook that was encrypted before
 * names were hidden (runs in the background; the status reports progress).
 */
export function hideNames(slug, password, f) {
  return postPassword(slug, 'hide-names', { password }, f);
}

/**
 * Stop a running or paused conversion (for example one waiting for the object
 * store). The run stays resumable and writes are allowed again.
 */
export function cancelEncryption(slug, f) {
  return request('POST', `/n/${enc(slug)}/encryption/cancel`, {}, f);
}

/** Resume an interrupted or failed conversion. */
export function resumeEncryption(slug, password, f) {
  return postPassword(slug, 'resume', { password }, f);
}

/**
 * A trashed note's read-only preview: `{name, origPath, title, html, deletedAt,
 * expiresAt?}`. `name` is the trash entry name from listTrash(). There is no
 * way to write to a trashed note through this API.
 */
export function getTrashedNote(slug, name, f) {
  return request('GET', `/n/${enc(slug)}/trash/note?name=${enc(name)}`, {}, f);
}
