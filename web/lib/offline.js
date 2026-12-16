/**
 * Connectivity state for offline/read-only mode (#118).
 *
 * The primary signal is the browser's own `navigator.onLine` plus its
 * `online`/`offline` events (wired in app.js): simple, and good enough
 * for "the network interface is up or down". It is not reachability —
 * a captive portal or a dead upstream can leave `navigator.onLine` true
 * while the server is not actually answering.
 *
 * notes-api.js corrects for that on every note/tree read: the service
 * worker tags a response served from its offline fallback cache with
 * `X-Noteroot-Served-From: offline-cache` (syncOnlineFromResponse
 * below), and a normal response without that header proves the network
 * really did answer. Mutating requests are only *pre-checked* against
 * the current state and never flipped offline by their own failure, so
 * one transient error on a retry-oriented upload can't wrongly declare
 * the whole app offline.
 *
 * This is a v1 stand-in, not a real reachability probe. Revisit with a
 * small heartbeat ping if the event/header heuristic proves too slow
 * or too eager in practice.
 */

let online = navigator.onLine !== false;
const listeners = new Set();

/** Current best guess: true unless we have a reason to believe otherwise. */
export function isOnline() {
  return online;
}

/** Set the connectivity state. Notifies subscribers only on a real change. */
export function setOnline(next) {
  next = !!next;
  if (next === online) return;
  online = next;
  for (const cb of listeners) cb(online);
}

/** Subscribe to connectivity changes. Returns an unsubscribe function. */
export function onOfflineChange(cb) {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

/**
 * Resolves once the app is online: at once when it already is, else on
 * the next change (a change away from offline can only be to online).
 * Long-running work such as a chunked upload (#117) parks here rather
 * than spend its retries on a connection that is known to be down.
 */
export function whenOnline() {
  if (online) return Promise.resolve();
  return new Promise((resolve) => {
    const stop = onOfflineChange(() => {
      stop();
      resolve();
    });
  });
}

/** Shown wherever a mutating action is refused because we're offline. */
export const OFFLINE_WRITE_MESSAGE = "You're offline — notebooks are read-only until you're back online.";

/** Thrown instead of attempting a write while offline. */
export class OfflineError extends Error {
  constructor(message = OFFLINE_WRITE_MESSAGE) {
    super(message);
    this.name = 'OfflineError';
    this.offline = true;
  }
}

/**
 * Cache Storage bucket the service worker keeps opened notes/images in
 * (sw.js, OFFLINE_CACHE). Cache Storage is shared between a page and
 * its service worker on the same origin, so Settings > Offline >
 * "Clear cache" can delete it directly with `caches.delete(...)` — no
 * message round-trip through the worker needed. Keep this in sync
 * with the literal in sw.js; it can't import this module (classic,
 * not module, worker script).
 */
export const OFFLINE_CACHE_NAME = 'noteroot-offline-v1';

/**
 * Drop every offline copy the service worker holds for one notebook:
 * its notes, tree and thumbnails. Called when a content lock is
 * engaged, so nothing read before the lock outlives it in the cache
 * (while a lock exists the server marks what it covers and sw.js never
 * keeps it in the first place). Resolves to the number of entries
 * removed and never rejects — a cache that can't be cleaned must not
 * fail the lock itself.
 */
export async function purgeOfflineNotebook(slug, cacheStorage = globalThis.caches) {
  if (!cacheStorage) return 0;
  const prefix = `/n/${encodeURIComponent(slug)}/`;
  let purged = 0;
  try {
    const cache = await cacheStorage.open(OFFLINE_CACHE_NAME);
    for (const req of await cache.keys()) {
      if (!new URL(req.url).pathname.startsWith(prefix)) continue;
      await cache.delete(req);
      purged++;
    }
  } catch {
    /* best effort */
  }
  return purged;
}

/**
 * Classify a note's offline-cache freshness against the server's
 * current mtime (#119): no cached copy at all is 'uncached'; a cached
 * copy at least as new as the server's mtime is 'fresh'; a cached copy
 * older than it — the note was edited (elsewhere, or just by time
 * passing since it was last opened in this browser) after it was
 * cached — is 'stale'. Equal timestamps count as fresh rather than
 * stale: filesystem mtime resolution can be coarser than a millisecond,
 * so treating a tie as proof of staleness would flicker false alarms
 * from clock/filesystem jitter, not a real edit.
 *
 * @param {number} [modTimeSec] the note's current server mtime, unix
 *   seconds (the tree node's `modTime`); falsy/absent means nothing to
 *   compare against, so a cached copy is trusted as fresh.
 * @param {number|null} cachedAtMs the cached response's Last-Modified
 *   time in ms, or null/undefined when nothing is cached.
 * @returns {'fresh'|'stale'|'uncached'}
 */
export function noteCacheStatus(modTimeSec, cachedAtMs) {
  if (cachedAtMs == null) return 'uncached';
  if (!modTimeSec) return 'fresh';
  return cachedAtMs >= modTimeSec * 1000 ? 'fresh' : 'stale';
}

/**
 * {path: cachedAtMs} for every note of `slug` the service worker's
 * offline cache (sw.js, OFFLINE_CACHE) currently holds a `GET /note`
 * response for, read from that response's Last-Modified header (#119).
 * Best effort, like purgeOfflineNotebook above: any Cache Storage
 * failure (unsupported, denied, a quota error) yields an empty map
 * rather than throwing — no indicator is safer than a crash.
 */
export async function cachedNoteTimestamps(slug, cacheStorage = globalThis.caches) {
  const map = new Map();
  if (!cacheStorage) return map;
  const wantPathname = `/n/${encodeURIComponent(slug)}/note`;
  try {
    const cache = await cacheStorage.open(OFFLINE_CACHE_NAME);
    for (const req of await cache.keys()) {
      const u = new URL(req.url);
      if (u.pathname !== wantPathname) continue;
      const notePath = u.searchParams.get('path');
      if (!notePath) continue;
      const res = await cache.match(req);
      const lastModified = res?.headers?.get?.('Last-Modified');
      const ms = lastModified ? Date.parse(lastModified) : NaN;
      if (!Number.isNaN(ms)) map.set(notePath, ms);
    }
  } catch {
    /* best effort */
  }
  return map;
}

/**
 * Total bytes the service worker's offline cache (sw.js, OFFLINE_CACHE)
 * currently holds — notes, tree/tags/folder-prefs and resized images
 * alike (#126, Settings > Offline). Each entry's size comes from its
 * own Last-Modified-style metadata header, Content-Length; the rare
 * cached response without one (a server that didn't set it) falls back
 * to reading its body as a blob. Best effort, like this module's other
 * Cache Storage helpers: any failure yields 0 rather than throwing.
 */
export async function offlineCacheSize(cacheStorage = globalThis.caches) {
  if (!cacheStorage) return 0;
  try {
    const cache = await cacheStorage.open(OFFLINE_CACHE_NAME);
    let total = 0;
    for (const req of await cache.keys()) {
      const res = await cache.match(req);
      if (!res) continue;
      const raw = res.headers.get('Content-Length');
      const len = raw ? Number(raw) : NaN;
      if (Number.isFinite(len) && len >= 0) {
        total += len;
      } else {
        const blob = await res.clone().blob();
        total += blob.size;
      }
    }
    return total;
  } catch {
    return 0;
  }
}

/**
 * Default interval between heartbeat pings (#127). Deliberately not
 * short: this is a periodic liveness probe on top of navigator.onLine
 * and the offline-cache-tag heuristic above, not a replacement for
 * either — it only needs to catch what those miss (the network
 * interface is up but the server itself is unreachable: a captive
 * portal, a dead upstream, the server down) without adding meaningful
 * request volume or battery/radio chatter of its own.
 */
export const HEARTBEAT_INTERVAL_MS = 30000;

let heartbeatTimer = null;
let heartbeatVisibility = null;

/**
 * One liveness check against the server's own `GET /healthz` —
 * unauthenticated, trivial (internal/httpapi/server.go), and never
 * intercepted by the service worker's cache (sw.js explicitly lets it
 * fall through uncontrolled), so this is always a genuine network
 * round trip, never a cached answer. Updates isOnline() either way —
 * a failure here is as informative as a success — and resolves to
 * whether it succeeded. Never throws.
 */
export async function pingServer(fetchFn = (...a) => fetch(...a)) {
  try {
    const r = await fetchFn('/healthz', { cache: 'no-store' });
    setOnline(r.ok);
    return r.ok;
  } catch {
    setOnline(false);
    return false;
  }
}

/**
 * Start periodically calling pingServer() (#127) so the app notices a
 * dead or recovered connection on its own, rather than only
 * self-correcting whenever some other request happens to expose it.
 * Pings once immediately, then every intervalMs.
 *
 * Idempotent: calling this again (app.js only ever does so once, at
 * boot) replaces any previous timer rather than stacking another one.
 */
export function startHeartbeat(fetchFn = (...a) => fetch(...a), intervalMs = HEARTBEAT_INTERVAL_MS) {
  stopHeartbeat();
  pingServer(fetchFn);
  // A hidden tab has no one watching the status dot, and a periodic
  // request keeps a phone's radio awake, so ticks are skipped while
  // hidden and one ping on return brings the status up to date.
  heartbeatTimer = setInterval(() => { if (!document.hidden) pingServer(fetchFn); }, intervalMs);
  heartbeatVisibility = () => { if (!document.hidden) pingServer(fetchFn); };
  document.addEventListener('visibilitychange', heartbeatVisibility);
}

/** Stop the heartbeat started by startHeartbeat(), if any. Safe to call repeatedly. */
export function stopHeartbeat() {
  clearInterval(heartbeatTimer);
  heartbeatTimer = null;
  if (heartbeatVisibility) document.removeEventListener('visibilitychange', heartbeatVisibility);
  heartbeatVisibility = null;
}

/**
 * Write `response` into the offline cache under `url` directly from
 * the page, bypassing the service worker (#125). A page's very
 * first-ever load is never controlled by the worker it just
 * registered, no matter how fast install/activate/claim finish — so a
 * note opened during that first visit would otherwise never be
 * cached at all, since the worker's own fetch interception (sw.js's
 * networkFirstOffline) never gets a chance to run for it. Only writes
 * when the page genuinely isn't controlled: once a worker is
 * controlling it, that interception already does this, and writing it
 * again here would just be redundant.
 *
 * Callers pass the original, not-yet-consumed response — cloning
 * happens in here, after it's already confirmed there's something to
 * do, so a caller that never ends up caching (already controlled, no
 * Cache Storage) never pays for a clone it would just discard. Best
 * effort, like this module's other Cache Storage helpers: any failure
 * — including `response.clone` not existing, e.g. a test's bare
 * response-like object — is swallowed rather than thrown.
 */
export async function cacheIfUncontrolled(url, response, cacheStorage = globalThis.caches) {
  if (!cacheStorage) return;
  if (navigator.serviceWorker?.controller) return;
  // Content from behind a lock is never kept (#158), same rule as sw.js.
  if (response?.status === 423 || response?.headers?.get?.('X-Noteroot-Offline-Cache') === 'deny') return;
  try {
    const cache = await cacheStorage.open(OFFLINE_CACHE_NAME);
    await cache.put(url, response.clone());
  } catch {
    /* best effort */
  }
}

/** Header the service worker sets on a response served from its offline fallback cache. */
export const OFFLINE_CACHE_HEADER = 'X-Noteroot-Served-From';
export const OFFLINE_CACHE_HEADER_VALUE = 'offline-cache';

/**
 * Update connectivity state from a fetch Response: online unless it
 * carries the service worker's offline-fallback tag.
 */
export function syncOnlineFromResponse(r) {
  setOnline(r?.headers?.get?.(OFFLINE_CACHE_HEADER) !== OFFLINE_CACHE_HEADER_VALUE);
}

/**
 * Fetch every path through `fetchOne` so the service worker (or
 * cacheIfUncontrolled) keeps a copy, a few at a time. A failing note is
 * counted and skipped; it never stops the run. The run ends early when
 * `signal` aborts or the connection drops, and the result says which.
 * Already-cached notes are simply fetched again: a re-run is how a stale
 * copy is refreshed, and it is safe to repeat.
 *
 * @param {string[]} paths
 * @param {(path:string) => Promise<unknown>} fetchOne
 * @param {{concurrency?:number, signal?:AbortSignal, onProgress?:(p:{done:number,failed:number,total:number}) => void}} [o]
 * @returns {Promise<{total:number, done:number, failed:number, cancelled:boolean, offline:boolean}>}
 */
export async function precacheNotes(paths, fetchOne, { concurrency = 3, signal, onProgress } = {}) {
  const total = paths.length;
  const res = { total, done: 0, failed: 0, cancelled: false, offline: false };
  const workers = Math.max(1, Math.min(Math.floor(concurrency) || 1, 8));
  let next = 0;

  const shouldStop = () => {
    if (signal && signal.aborted) { res.cancelled = true; return true; }
    if (!isOnline()) { res.offline = true; return true; }
    return false;
  };

  const worker = async () => {
    while (next < total) {
      if (shouldStop()) return;
      const path = paths[next];
      next += 1;
      try {
        await fetchOne(path);
      } catch {
        res.failed += 1;
      }
      res.done += 1;
      try {
        if (onProgress) onProgress({ done: res.done, failed: res.failed, total });
      } catch { /* a broken progress display must not stop caching */ }
    }
  };

  await Promise.all(Array.from({ length: Math.min(workers, total) }, worker));
  return res;
}
