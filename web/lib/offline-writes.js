/**
 * Offline note updates: the local side of `saveNote` (#151, ADR 0009).
 *
 * notes-api.js calls in here when a note save cannot reach the server
 * (the app is offline, or the request failed with a network error). The
 * edit is written to the local store as a dirty copy and queued as one
 * `update` operation that keeps the `baseSha` the edit started from;
 * further offline saves of the same note change only the copy, so the
 * outbox holds one pending update with the latest text and the original
 * `baseSha`. Replay is #153; creating, renaming and deleting are #152.
 *
 * The module is inert until `configureOfflineWrites` is called (app.js
 * does), so every other user of notes-api.js behaves as before.
 *
 * Protection (#158). Before anything is queued the note is checked
 * against the exclusion list (locked, encrypted and denied scopes are
 * refused) and the notebook must be *known* to be plain: an online check
 * of its lock and encryption state succeeded at some point and left a
 * marker (`nr.offline.plain`, a list of notebook slugs, never a path and
 * never a protected notebook). A notebook that cannot be vouched for
 * fails closed: no offline write, with an explanation. The marker is
 * dropped the moment a notebook-wide exclusion is learned.
 *
 * Logs carry operation ids and flags only, never content or paths.
 */

import { isOnline, OfflineError } from './offline.js';
import {
  assertOfflineEligible, isOfflineEligible, excludeScope, onExclusionChange, storeFetchedNote,
} from './offline-policy.js';

export const PLAIN_MARKER_KEY = 'nr.offline.plain';

/** Shown where an offline edit is refused because the notebook was never checked. */
export const UNKNOWN_PROTECTION_MESSAGE = 'This notebook has not been checked for a lock or encryption on this device yet, so changes cannot be kept offline. Open it again when you are back online.';

/** Result of a save that was kept on this device instead of being sent. */
export const queuedResult = (path) => ({ queued: true, path, sha: null });

let cfg = null;
let unsubscribe = null;
let readyPromise = null;
let readySettled = false;
const dirty = new Set();

const keyOf = (slug, path) => `${slug}\n${path}`;

function newOpId() {
  const b = new Uint8Array(16);
  globalThis.crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}

function defaultLog() {
  return { debug: (...a) => console.debug('[offline-writes]', ...a), warn: (...a) => console.warn('[offline-writes]', ...a) };
}

/**
 * Wire the module: `getStore()` resolves to the open local store or null,
 * `fetchEncryptionStatus(slug)` asks the server for `{enabled}`,
 * `storage` is a localStorage-like object for the plain-notebook marker,
 * `currentUser()` the session user last read (null: no accounts, no check) and
 * `onAccountMismatch()` is told when an edit is refused for another account's
 * unsynced changes, and `onAccountReplaced()` when another account took over an
 * empty store (the app deletes the offline read cache then).
 */
export function configureOfflineWrites(config) {
  unsubscribe?.();
  dirty.clear();
  readyPromise = null;
  readySettled = false;
  cfg = config ? { log: defaultLog(), ...config } : null;
  unsubscribe = cfg
    ? onExclusionChange((c) => { if (c.type === 'exclude' && c.path === '') unmarkPlain(c.slug); })
    : null;
}

// --- the marker for notebooks known to be neither locked nor encrypted ---

function readPlain() {
  try {
    const v = JSON.parse(cfg?.storage?.getItem(PLAIN_MARKER_KEY));
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

function writePlain(list) {
  try {
    cfg?.storage?.setItem(PLAIN_MARKER_KEY, JSON.stringify(list));
  } catch (e) {
    cfg?.log.warn('could not store the checked-notebooks marker', { error: e?.name });
  }
}

/** Whether an online check once found the notebook neither locked nor encrypted. */
export function isVerifiedPlain(slug) {
  return readPlain().includes(slug);
}

function markPlain(slug) {
  const list = readPlain();
  if (!list.includes(slug)) writePlain([...list, slug]);
}

function unmarkPlain(slug) {
  const list = readPlain();
  if (list.includes(slug)) writePlain(list.filter((s) => s !== slug));
}

/**
 * Forget what the marker knows: one notebook (it was locked, encrypted or
 * deleted) or, with `null`, all of them (sign-out). The notebooks are
 * checked again the next time they are opened online (#151, #158).
 */
export function forgetPlain(slug = null) {
  if (slug !== null) {
    unmarkPlain(slug);
    return;
  }
  try {
    cfg?.storage?.removeItem(PLAIN_MARKER_KEY);
  } catch (e) {
    cfg?.log.warn('could not clear the checked-notebooks marker', { error: e?.name });
  }
}

/**
 * Ask the server whether the notebook is encrypted (the lock state is on
 * the exclusion list already, from the notebook list) and remember a
 * plain answer. An unreachable server changes nothing. Resolves to whether
 * the notebook is now known to be plain.
 */
export async function verifyNotebook(slug) {
  if (!cfg) return false;
  if (!isOfflineEligible(slug, '')) {
    unmarkPlain(slug);
    return false;
  }
  try {
    const st = await cfg.fetchEncryptionStatus(slug);
    if (st?.enabled) {
      excludeScope(slug, '', 'encryption');
      unmarkPlain(slug);
      return false;
    }
    markPlain(slug);
    return true;
  } catch (e) {
    cfg.log.debug('notebook protection could not be checked', { status: e?.status });
    return isVerifiedPlain(slug);
  }
}

/**
 * Synchronous answer for the UI: why `path` of `slug` may not be edited
 * while offline, or null when it may. 'excluded' (locked, encrypted,
 * denied) and 'unknown' (never checked here) both refuse.
 */
export function offlineEditBlock(slug, path = '') {
  if (!isOfflineEligible(slug, path)) return 'excluded';
  return isVerifiedPlain(slug) ? null : 'unknown';
}

async function protectionKnown(slug) {
  if (isVerifiedPlain(slug)) return true;
  return isOnline() ? verifyNotebook(slug) : false;
}

// --- the local store ---

/** Open the store once and learn which notes hold unsynced edits. */
function ready() {
  readyPromise ??= (async () => {
    const store = await cfg.getStore();
    if (!store) return null;
    for (const n of await store.listDirty()) dirty.add(keyOf(n.slug, n.path));
    return store;
  })().catch((e) => {
    cfg.log.warn('local store not usable', { error: e?.name });
    return null;
  }).finally(() => { readySettled = true; });
  return readyPromise;
}

/**
 * Cheap, synchronous guard for hot paths: false once the store has been
 * read and holds no unsynced edit of this note, so callers can skip the
 * async lookups (and their extra turns of the event loop) entirely.
 */
export function mayHaveLocalDraft(slug, path) {
  if (!cfg) return false;
  return !readySettled || dirty.has(keyOf(slug, path));
}

/** A save that failed because the network did (not because the server said no). */
export function isNetworkError(e) {
  return e instanceof TypeError && e.status === undefined;
}

/** Shown where an offline edit is refused because another account's unsynced changes are stored here. */
export const ACCOUNT_MISMATCH_MESSAGE = 'Unsynced changes from another account are stored on this device. Resolve them before editing offline.';

/** Another account's unsynced changes are on this device (#153): nothing is queued. */
export class AccountMismatchError extends OfflineError {
  constructor() {
    super(ACCOUNT_MISMATCH_MESSAGE);
    this.name = 'AccountMismatchError';
    this.accountMismatch = true;
  }
}

/**
 * The local data must follow the account that works on this device. With
 * the session user known (`currentUser()`; null where there are no accounts
 * means no check): another account's data without unsynced work is replaced
 * silently (the store clears it and records the new owner); with unsynced
 * work the edit is refused and `onAccountMismatch` lets the app offer to
 * keep or discard it.
 */
async function guardAccount(store, slug) {
  const user = cfg.currentUser?.();
  if (!user) return;
  const claimed = await store.claimAccount(user);
  if (claimed === 'replaced') {
    // Nothing of the previous account may stay: its read cache goes (the app's
    // hook), the in-memory markers are dropped, and the notebook being edited
    // is known plain from the check that just passed.
    dirty.clear();
    await cfg.onAccountReplaced?.();
    forgetPlain(null);
    markPlain(slug);
  }
  if (claimed !== 'foreign') return;
  cfg.log.warn('offline edit refused, unsynced changes of another account are stored here');
  cfg.onAccountMismatch?.();
  throw new AccountMismatchError();
}

/**
 * Keep an update on this device. Resolves to the "queued" result; throws
 * the exclusion error, an {@link OfflineError} (no store, notebook not
 * checked) or the store's own error (quota), and queues nothing then.
 */
export async function queueUpdate(slug, path, content, baseSha) {
  assertOfflineEligible(slug, path);
  if (!cfg) throw new OfflineError();
  const store = await ready();
  if (!store) throw new OfflineError();
  const known = await protectionKnown(slug);
  assertOfflineEligible(slug, path); // the check may just have found a protection
  if (!known) throw new OfflineError(UNKNOWN_PROTECTION_MESSAGE);
  await guardAccount(store, slug);
  const sha = baseSha ? { baseSha } : {};
  let pending = (await store.listOutbox())
    .find((o) => o.type === 'update' && o.slug === slug && o.path === path && o.state === 'pending');
  // An update that was tried before may have reached the server with its
  // response lost. New text under the same Idempotency-Key would be answered
  // 422, so the key changes; the baseSha stays the original one. If the first
  // send had landed, the replay ends in a 412 conflict (never a duplicate).
  // An operation that finished meanwhile (another tab replayed it) is gone:
  // the edit is then queued as a new operation.
  const rotated = pending?.attempts > 0 ? newOpId() : null;
  if (rotated && !(await store.updateOp(pending.seq, { opId: rotated }))) pending = null;
  if (pending) {
    await store.putNote(slug, path, { content, dirty: true });
    cfg.log.debug('update coalesced', { opId: rotated ?? pending.opId, rotated: !!rotated });
  } else {
    const { opId } = await store.enqueue(
      { type: 'update', slug, path, ...sha },
      { note: { path, fields: { content, dirty: true, ...sha } } },
    );
    cfg.log.debug('update queued', { opId });
  }
  dirty.add(keyOf(slug, path));
  return queuedResult(path);
}

/**
 * The unsynced local copy of a note, or null: `{content, baseSha,
 * updatedAt}`. Reads prefer it to any server or cached copy.
 */
export async function getLocalDraft(slug, path) {
  if (!cfg) return null;
  const store = await ready();
  if (!store || !dirty.has(keyOf(slug, path))) return null;
  const n = await store.getNote(slug, path);
  if (!n?.dirty) {
    dirty.delete(keyOf(slug, path));
    return null;
  }
  return { content: n.content, baseSha: n.baseSha ?? null, updatedAt: n.updatedAt };
}

/**
 * Keep a freshly fetched note as a clean local copy so it can be edited
 * and read offline: only for notebooks known to be plain and not excluded
 * (the policy's `storeFetchedNote` does the rest). Resolves to whether a
 * copy was stored.
 */
export async function rememberFetched(slug, path, text, sha) {
  if (!cfg) return false;
  const store = await ready();
  if (!store || !(await protectionKnown(slug))) return false;
  const fields = { content: text };
  if (sha) fields.baseSha = sha;
  return storeFetchedNote(store, slug, path, { ok: true, status: 200 }, fields);
}

/**
 * An online save went through. When the note still had an unsynced local
 * edit, the saved text supersedes it: the queued update would only
 * conflict with what the server holds now, so it is dropped and the local
 * copy becomes a clean copy at the new sha.
 */
export async function settleOnlineSave(slug, path, content, sha) {
  if (!cfg) return;
  const store = await ready();
  if (!store || !dirty.has(keyOf(slug, path))) return;
  const fields = { content, dirty: false };
  if (sha) fields.baseSha = sha;
  const ops = (await store.listOutbox()).filter((o) => o.type === 'update' && o.slug === slug && o.path === path);
  if (!ops.length) {
    await store.putNote(slug, path, fields);
  } else {
    for (const o of ops.slice(0, -1)) await store.completeOp(o.seq);
    await store.completeOp(ops[ops.length - 1].seq, { note: { path, fields } });
  }
  dirty.delete(keyOf(slug, path));
  cfg.log.debug('local edit superseded by an online save', { operations: ops.length });
}

/** Throw away the unsynced edit of one note and its queued updates ("lose mine"). */
export async function discardLocalDraft(slug, path) {
  if (!cfg) return;
  const store = await ready();
  if (!store) return;
  for (const o of await store.listOutbox()) {
    if (o.type === 'update' && o.slug === slug && o.path === path) await store.completeOp(o.seq);
  }
  await store.removeNote(slug, path);
  dirty.delete(keyOf(slug, path));
}
