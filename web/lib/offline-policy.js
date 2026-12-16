/**
 * What may be kept in the browser, and when it must go (#158, ADR 0009).
 *
 * Pure policy plus small helpers; the IndexedDB store (offline-store.js)
 * is always passed in, never imported, so this module is on app.js's
 * static import graph without dragging the store along.
 *
 * Exclusions. A notebook, folder or note is *excluded* from local
 * storage while the server says it is protected: a 423, a response with
 * `X-Noteroot-Offline-Cache: deny` (the header sw.js honours for Cache
 * Storage), a content lock set or reopened here, or an encrypted
 * notebook. Excluded scopes are never written to the local note store,
 * never queued, and refuse an offline edit with an explanation
 * (`isOfflineEligible`, `assertOfflineEligible`; #151 calls these before
 * it queues anything). The state is in memory only: paths of protected
 * items must not be written to localStorage in clear, and an excluded
 * scope has no local copy to protect after a reload (it was never
 * stored, or was cleared when the lock took effect). It is rebuilt from
 * the notebook list, the lock and encryption status and every response.
 *
 * Clearing. `clearScope` and `clearAll` empty the store for a notebook,
 * a folder or note, or everything (sign-out). `confirmDiscard` first
 * counts unsynced work and, when there is some, asks through the
 * caller's `ask` function; declining means nothing is cleared.
 */

export const NO_OFFLINE_HEADER = 'X-Noteroot-Offline-Cache';
export const NO_OFFLINE_VALUE = 'deny';

/** Shown where an offline edit of an excluded scope is refused. */
export const EXCLUDED_WRITE_MESSAGE = 'This notebook is locked or encrypted, so it is not kept on this device and cannot be edited offline. Open it again when you are back online.';

/** Thrown instead of queuing a write for an excluded scope. */
export class OfflineExcludedError extends Error {
  constructor(slug, path = '') {
    super(EXCLUDED_WRITE_MESSAGE);
    this.name = 'OfflineExcludedError';
    this.excluded = true;
    this.status = 423;
    this.slug = slug;
    this.path = path;
  }
}

// key `${slug}\n${path}` -> Set of reasons ('response' | 'lock' | 'encryption')
const excluded = new Map();

const keyOf = (slug, path) => `${slug}\n${path}`;

/** A response the server marked as not for local keeping. */
export function isDeniedResponse(r) {
  return r?.status === 423 || r?.headers?.get?.(NO_OFFLINE_HEADER) === NO_OFFLINE_VALUE;
}

const changeListeners = new Set();
const announce = (change) => { for (const cb of changeListeners) cb(change); };

/**
 * Be told when the list changes: `{type: 'exclude' | 'release', slug, path,
 * reason}` or `{type: 'reset'}`. Used to keep other tabs in step (#151);
 * the list itself stays memory-only. Returns an unsubscribe function.
 */
export function onExclusionChange(cb) {
  changeListeners.add(cb);
  return () => changeListeners.delete(cb);
}

/** The current list as `[{slug, path, reasons}]`, for a tab that just opened. */
export function listExclusions() {
  return [...excluded].map(([k, reasons]) => {
    const i = k.indexOf('\n');
    return { slug: k.slice(0, i), path: k.slice(i + 1), reasons: [...reasons] };
  });
}

/** Exclude `path` ('' is the whole notebook) and everything under it. */
export function excludeScope(slug, path = '', reason = 'response') {
  const k = keyOf(slug, path);
  if (!excluded.has(k)) excluded.set(k, new Set());
  const reasons = excluded.get(k);
  if (reasons.has(reason)) return;
  reasons.add(reason);
  announce({ type: 'exclude', slug, path, reason });
}

/** Drop one reason for a scope; the scope stays excluded while others remain. */
export function releaseScope(slug, path = '', reason = 'response') {
  const k = keyOf(slug, path);
  const reasons = excluded.get(k);
  if (!reasons?.delete(reason)) return;
  if (!reasons.size) excluded.delete(k);
  announce({ type: 'release', slug, path, reason });
}

/** Forget every exclusion (sign-out, tests). */
export function resetExclusions() {
  excluded.clear();
  announce({ type: 'reset' });
}

const within = (p, dir) => dir === '' || p === dir || p.startsWith(`${dir}/`);

/**
 * May this notebook (or this note or folder in it) be kept locally and
 * edited offline? False while it, or a folder above it, is excluded.
 */
export function isOfflineEligible(slug, path = '') {
  const prefix = `${slug}\n`;
  for (const k of excluded.keys()) {
    if (k.startsWith(prefix) && within(path, k.slice(prefix.length))) return false;
  }
  return true;
}

/** Throws {@link OfflineExcludedError} when the scope is excluded. */
export function assertOfflineEligible(slug, path = '') {
  if (!isOfflineEligible(slug, path)) throw new OfflineExcludedError(slug, path);
}

/**
 * Learn from a response to `url` (`/n/<slug>/...`, note path in the
 * `path` query parameter): a denied one excludes that scope, a normal
 * success lifts a 'response' exclusion of the same scope. Other URLs and
 * failures change nothing. Returns 'denied', 'allowed' or null.
 */
export function observeResponse(url, r) {
  const m = /^\/n\/([^/?#]+)\/[^?#]*(?:\?([^#]*))?/.exec(String(url));
  if (!m) return null;
  const slug = decodeURIComponent(m[1]);
  const path = new URLSearchParams(m[2] || '').get('path') || '';
  if (isDeniedResponse(r)) {
    excludeScope(slug, path);
    return 'denied';
  }
  if (r?.ok) {
    releaseScope(slug, path);
    return 'allowed';
  }
  return null;
}

/**
 * Keep a freshly fetched note as a clean local copy, unless the response
 * or the scope forbids it. A denied response also evicts an earlier
 * clean copy (a dirty one is kept: it is unsynced work and the lock
 * flow warns before clearing). Resolves to whether a copy was stored.
 */
export async function storeFetchedNote(store, slug, path, response, fields) {
  if (isDeniedResponse(response)) {
    excludeScope(slug, path);
    const prev = await store.getNote(slug, path);
    if (prev && !prev.dirty) await store.removeNote(slug, path);
    return false;
  }
  if (!response.ok || !isOfflineEligible(slug, path)) return false;
  // Unsynced work is never overwritten by a fetched server copy (#151).
  if ((await store.getNote(slug, path))?.dirty) return false;
  await store.putNote(slug, path, { ...fields, dirty: false });
  return true;
}

/** Unsynced work in a scope: {dirtyNotes, outbox, conflicts, total}. */
export async function unsyncedIn(store, slug, path = '') {
  let u;
  if (path === '') {
    u = await store.countUnsynced(slug);
  } else {
    const notes = (await store.listNotes(slug)).filter((n) => n.dirty && within(n.path, path));
    const ops = (await store.listOutbox()).filter((o) => o.slug === slug && within(o.path || '', path));
    u = { dirtyNotes: notes.length, outbox: ops.length, conflicts: 0 };
  }
  return { ...u, total: u.dirtyNotes + u.outbox + u.conflicts };
}

/** Unsynced work across all notebooks. */
export async function unsyncedAll(store) {
  const u = await store.countUnsynced();
  return { ...u, total: u.dirtyNotes + u.outbox + u.conflicts };
}

/** "3 unsynced changes" style text for a warning. */
export function describeUnsynced(u) {
  const parts = [];
  if (u.dirtyNotes) parts.push(`${u.dirtyNotes} unsaved note ${u.dirtyNotes === 1 ? 'copy' : 'copies'}`);
  if (u.outbox) parts.push(`${u.outbox} queued ${u.outbox === 1 ? 'change' : 'changes'}`);
  if (u.conflicts) parts.push(`${u.conflicts} unresolved ${u.conflicts === 1 ? 'conflict' : 'conflicts'}`);
  return parts.join(', ');
}

/**
 * Warn before local data is dropped. No store, or nothing unsynced,
 * needs no question. Otherwise `ask(message)` decides; it resolves to
 * true to go ahead. `count` yields the counts for the scope.
 */
export async function confirmDiscard(store, count, ask, { action }) {
  if (!store) return true;
  const u = await count();
  if (!u.total) return true;
  return !!(await ask(`${action} Changes made offline that have not reached the server yet will be lost: ${describeUnsynced(u)}.`));
}

/** Remove the local records of a notebook, or of a folder or note in it. */
export async function clearScope(store, slug, path = '') {
  if (!store) return;
  if (path === '') {
    await store.clear(slug);
    return;
  }
  for (const n of await store.listNotes(slug)) if (within(n.path, path)) await store.removeNote(slug, n.path);
  for (const o of await store.listOutbox()) if (o.slug === slug && within(o.path || '', path)) await store.completeOp(o.seq);
}

/** Remove every local record (sign-out). */
export async function clearAll(store) {
  if (store) await store.clear();
}
