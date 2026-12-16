/**
 * The sync engine: replays the offline outbox when the app can reach the
 * server again (#153, ADR 0009 "Sync engine rules" and "Tab safety").
 *
 * It sends each queued `update` through `replayUpdate` (notes-api.js: the
 * same PUT, headers and `If-Match` baseSha as an online save) with the
 * operation id as `Idempotency-Key`, so a retry after a lost response has
 * its effect once. An operation leaves the outbox only after the server
 * answered it (the server's replayed answer counts as that answer), and is
 * never dropped on an error.
 *
 * Triggers: connectivity coming back (`whenOnline`, which the heartbeat
 * #127 and the browser events feed), app start, a retry timer, the manual
 * `replayNow()` and `resume()`. Background Sync is not used: the engine
 * needs the page for its store and auth, and the triggers above cover every
 * open-app case, so a missing API never matters.
 *
 * Order: the outbox is walked in `seq` order. A note whose operation needs
 * attention (conflict, failed, waiting out a backoff) holds back that note's
 * later operations only; other notes continue. Outcomes of one send:
 *
 * - success: removed, local copy made clean (`store.completeUpdate`).
 * - network error: back off, end the run (the connection is likely gone).
 * - 429 / 5xx: back off (`Retry-After` honoured), other notes continue.
 * - login redirect, HTML answer, 401: the engine stops in `needs-sign-in`,
 *   the operation stays as it was; `resume()` continues from it.
 * - 412 on an update (edit-edit) and 404 (the note was deleted or renamed
 *   remotely): the remote stays and the local text is saved as a conflict copy
 *   (`conflicts.js`), a `conflicts` store entry holds both versions and the
 *   note's queued updates are dropped in the same transaction. Nothing is
 *   forced and no text is dropped; the user decides later (#154, ADR 0009
 *   "Conflict handling"). `counts.conflict` counts these entries too, and
 *   `nr:conflicts-changed` fires when they change. Should the copy itself
 *   fail, the operation is handled like any other failure of that kind.
 * - 422 "Idempotency-Key was already used for a different request": the first
 *   send of that key may have landed with other text. The op takes a new
 *   key once and goes again (its unchanged baseSha then yields 412 if it
 *   had landed); a second 422 is `failed`.
 * - other 4xx: state `failed`, the note's queue stops.
 *
 * Accounts: the store records the account (session user) its data belongs
 * to. Before a run with queued ops `getIdentity()` is asked; when it names
 * another account than the recorded one nothing is sent, the engine stops
 * in `account-mismatch` (outbox untouched, finished event fired) until the
 * data is discarded or the owner signs in again. No identity, no check.
 *
 * In-flight recovery rule: an operation is marked `inflight` before its
 * request. Only the tab holding the run lock replays, so an `inflight`
 * operation found at the start of a run belongs to a run that died (closed
 * tab, crash) or lost its answer. It is simply sent again with the same
 * Idempotency-Key: if the first request landed the server answers with the
 * stored result, if not it is applied now. Past the server's retention
 * window the `If-Match` precondition still keeps a second apply from
 * happening (a 412, i.e. a visible conflict, never a duplicate).
 *
 * Tabs: one run at a time, across tabs, through `sync-lock.js` (Web Locks,
 * BroadcastChannel election as fallback). The run lock is held for the whole
 * run, which is what `isReplaying()` reports to the service worker updater
 * (#160). Other tabs follow the state over a BroadcastChannel (counts only,
 * no note content, paths or slugs), and every tab fires `nr:replay-finished`
 * on its window when any tab's run ends.
 *
 * Retry schedule: `attempts` and `nextAttemptAt` are stored on the operation,
 * so a reload keeps them. Delay = min(CAP, BASE * 2^(attempt-1)) with "equal
 * jitter" (half fixed, half random); a longer `Retry-After` wins. A run that
 * only has operations waiting for their time ends and sets one timer; the
 * lock is not held while waiting.
 *
 * Logs carry a run id, operation ids, types, statuses and counts only.
 */

import { isOnline as defaultIsOnline, whenOnline as defaultWhenOnline, onOfflineChange as defaultOnOfflineChange } from './offline.js';
import { replayUpdate, replayCreate, getSource } from './notes-api.js';
import { saveConflictCopy, conflictDate, CONFLICTS_CHANGED_EVENT } from './conflicts.js';
import { createRunLock } from './sync-lock.js';

export const BACKOFF_BASE_MS = 2000;
export const BACKOFF_CAP_MS = 5 * 60 * 1000;
export const RETRY_AFTER_MAX_MS = 60 * 60 * 1000;
export const CHANNEL_NAME = 'noteroot-sync';
export const REPLAY_FINISHED_EVENT = 'nr:replay-finished';
export const STATES = ['idle', 'running', 'paused', 'needs-sign-in', 'account-mismatch', 'offline'];
const SUPPORTED_TYPES = new Set(['update']);
const COUNT_KEYS = ['total', 'pending', 'inflight', 'conflict', 'failed', 'paused'];

/** Delay before attempt number `attempts + 1`, `attempts >= 1` already made. */
export function backoffDelay(attempts, random = Math.random) {
  const ceiling = Math.min(BACKOFF_CAP_MS, BACKOFF_BASE_MS * 2 ** (attempts - 1));
  return Math.round(ceiling / 2 + random() * (ceiling / 2));
}

/** A `Retry-After` header (seconds or an HTTP date) in ms, clamped; null when unusable. */
export function parseRetryAfter(value, nowMs) {
  if (value === undefined || value === null || value === '') return null;
  const secs = Number(value);
  const ms = Number.isFinite(secs) ? secs * 1000 : Date.parse(value) - nowMs;
  if (!Number.isFinite(ms)) return null;
  return Math.min(RETRY_AFTER_MAX_MS, Math.max(0, ms));
}

/** What a failed send means: auth | offline | network | conflict | missing | transient | failed. */
export function classifyFailure(e) {
  if (e?.authRequired || e?.status === 401) return 'auth';
  if (e?.offline) return 'offline';
  if (e?.status === undefined) return 'network';
  if (e?.status === 412) return 'conflict';
  if (e?.status === 404) return 'missing';
  // The server saw this Idempotency-Key with a different request (idempotency.go).
  if (e?.status === 422 && /Idempotency-Key/i.test(e.message)) return 'key-reused';
  if (e.status === 429 || e.status >= 500) return 'transient';
  return 'failed';
}

/**
 * The operations' counts by state; the only thing other tabs and the UI get.
 * `conflicts` (unresolved conflict entries, #154) is added to `conflict`.
 */
export function countOps(ops, conflicts = 0) {
  const c = Object.fromEntries(COUNT_KEYS.map((k) => [k, 0]));
  c.total = ops.length;
  c.conflict = conflicts;
  for (const o of ops) if (o.state in c) c[o.state] += 1;
  return c;
}

const noteKey = (o) => `${o.slug}\n${o.path}`;
const emptyCounts = () => countOps([]);

function cleanCounts(c) {
  const out = emptyCounts();
  if (c && typeof c === 'object') for (const k of COUNT_KEYS) if (Number.isFinite(c[k])) out[k] = c[k];
  return out;
}

function defaultTimer(fn, ms) {
  const t = setTimeout(fn, ms);
  return () => clearTimeout(t);
}

function defaultId() {
  const b = new Uint8Array(8);
  globalThis.crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}

function defaultChannel(name) {
  return typeof BroadcastChannel === 'function' ? new BroadcastChannel(name) : null;
}

const defaultLog = {
  debug: (...a) => console.debug('[sync]', ...a),
  info: (...a) => console.info('[sync]', ...a),
  warn: (...a) => console.warn('[sync]', ...a),
  error: (...a) => console.error('[sync]', ...a),
};

/**
 * @param {object} o
 * @param {() => Promise<object|null>} o.getStore  the open offline store
 * @param {() => Promise<string|null>} [o.getIdentity]  the session user (null: no check)
 * @param {() => Promise<void>} [o.onAccountReplaced]  clears the previous account's other local data
 * @param {(op:object, content:string) => Promise<{sha?:string}>} [o.send]
 * @param {(slug:string, path:string, content:string, key:string) => Promise<{sha?:string}>} [o.createCopy]  create-only PUT of a conflict copy (412: name taken)
 * @param {(slug:string, path:string) => Promise<{text:string, sha:string|null}>} [o.fetchRemote]  the remote text for the conflict entry
 * @param {() => boolean} [o.isOnline]
 * @param {() => Promise<void>} [o.whenOnline]
 * @param {(cb:(online:boolean)=>void) => (()=>void)} [o.onOfflineChange]
 * @param {LockManager|null} [o.locks]            navigator.locks
 * @param {(name:string) => BroadcastChannel|null} [o.createChannel]
 * @param {EventTarget} [o.target]                gets `nr:replay-finished`
 * @param {() => number} [o.now]
 * @param {(fn:()=>void, ms:number) => (()=>void)} [o.setTimer]  returns a canceller
 * @param {() => number} [o.random]
 * @param {() => string} [o.newId]
 * @param {{debug:Function, info:Function, warn:Function, error:Function}} [o.log]
 */
export function createSyncEngine({
  getStore,
  getIdentity = async () => null,
  onAccountReplaced = async () => {},
  send = (op, content) => replayUpdate(op.slug, op.path, content, { baseSha: op.baseSha, idempotencyKey: op.opId }),
  createCopy = (slug, path, content, key) => replayCreate(slug, path, content, { idempotencyKey: key }),
  fetchRemote = (slug, path) => getSource(slug, path, undefined, { preferLocal: false }),
  isOnline = defaultIsOnline,
  whenOnline = defaultWhenOnline,
  onOfflineChange = defaultOnOfflineChange,
  locks = globalThis.navigator?.locks,
  createChannel = defaultChannel,
  target = globalThis,
  now = () => Date.now(),
  setTimer = defaultTimer,
  random = Math.random,
  newId = defaultId,
  log = defaultLog,
}) {
  const id = newId();
  const subscribers = new Set();
  const handlers = new Set();
  const channel = createChannel(CHANNEL_NAME);
  if (channel) channel.onmessage = (ev) => handlers.forEach((h) => h(ev?.data));
  const bus = channel
    ? { post: (m) => channel.postMessage(m), subscribe: (cb) => { handlers.add(cb); return () => handlers.delete(cb); } }
    : null;
  const lock = createRunLock({ locks, bus, id, now, setTimer, random, log });

  let halt = null; // 'paused' | 'needs-sign-in': set by this tab or learnt from another
  let localRunning = false;
  let remoteRunning = false;
  let runId = null;
  let counts = emptyCounts();
  let conflictCount = 0; // unresolved conflict entries in the store (#154)
  let nextAttemptAt = null;
  let active = null; // this tab's pending or running request for a run
  let rerun = null; // a trigger that arrived meanwhile: {force}
  let parked = false;
  let cancelRetry = null;
  let abortGen = 0;
  let identityFailures = 0; // consecutive runs that could not read the session
  let identityPending = false; // a run waits for the session: the next online event retries it
  let cancelIdentityRetry = null;
  let drainPromise = null; // this tab's run in progress, for stop() to wait on
  let destroyed = false;
  let last = '';
  let snapshot = null;

  // --- state ---

  function derive() {
    if (localRunning) return 'running';
    if (halt) return halt;
    if (!isOnline()) return 'offline';
    return remoteRunning ? 'running' : 'idle';
  }

  function read() {
    return Object.freeze({
      state: derive(), leader: localRunning, runId, counts: Object.freeze({ ...counts }), nextAttemptAt,
      coordination: lock.mode,
    });
  }

  /** Recompute the state; tell subscribers when it changed. */
  function refresh() {
    snapshot = read();
    const key = JSON.stringify(snapshot);
    if (key === last) return;
    last = key;
    for (const cb of [...subscribers]) {
      try {
        cb(snapshot);
      } catch (e) {
        log.warn('a state subscriber failed', { error: e?.name });
      }
    }
  }

  /** Tell the other tabs what this one is doing (counts and state only). */
  function announce() {
    bus?.post({ type: 'sync:state', from: id, state: localRunning ? 'running' : (halt || 'idle'), counts, conflicts: conflictCount });
  }

  function setCounts(ops) {
    counts = countOps(ops, conflictCount);
    refresh();
    announce();
  }

  /** Re-read how many conflicts wait (they change outside runs too: resolved by the user). */
  async function refreshConflicts() {
    if (destroyed) return;
    const store = await getStore();
    if (!store) return;
    const n = await store.countConflicts();
    counts = { ...counts, conflict: counts.conflict - conflictCount + n };
    conflictCount = n;
    refresh();
    announce();
  }

  // --- retry timer and connectivity ---

  function scheduleRetry(ops) {
    cancelRetry?.();
    cancelRetry = null;
    const t = now();
    const due = ops
      .filter((o) => (o.state === 'pending' || o.state === 'inflight') && o.nextAttemptAt > t)
      .map((o) => o.nextAttemptAt);
    nextAttemptAt = due.length ? Math.min(...due) : null;
    if (nextAttemptAt === null || destroyed) return;
    cancelRetry = setTimer(() => {
      cancelRetry = null;
      requestRun('retry');
    }, Math.max(0, nextAttemptAt - t));
  }

  /** Wait for connectivity once, then run: the `whenOnline` trigger. */
  function parkUntilOnline() {
    if (parked || destroyed) return;
    parked = true;
    whenOnline().then(() => {
      parked = false;
      requestRun('online', { force: true });
    });
  }

  // --- one send ---

  const patch = async (store, op, fields, result) => ((await store.updateOp(op.seq, fields)) ? result : 'cleared');

  /**
   * Keep the local text of a conflicted update (#154): the remote stays, the
   * text becomes a conflict copy next to it and a store entry records both.
   * `reason` is 'edit-edit' (412) or 'edit-delete' (404). Resolves like
   * `replayOne`: 'conflict' (settled), 'rotated' (the note changed meanwhile:
   * go again), 'cleared', or what the failure of the copy itself means.
   */
  async function keepAsCopy(store, op, e, run, content, reason) {
    let remote = null;
    if (reason === 'edit-edit') {
      try {
        remote = await fetchRemote(op.slug, op.path);
      } catch (err) {
        // The server answers 412 for an update of a note that is gone, so
        // only reading the remote tells the two apart.
        if (err?.status === 404) reason = 'edit-delete';
        else log.debug('the remote text could not be read for a conflict entry', { run, opId: op.opId });
      }
    }
    let copy;
    try {
      copy = await saveConflictCopy({
        path: op.path,
        date: conflictDate(new Date(now())),
        create: (copyPath, n) => createCopy(op.slug, copyPath, content, `${op.opId}:copy:${n}`),
      });
    } catch (err) {
      return handleFailure(store, op, err, run, content, true);
    }
    const sha = remote?.sha ?? e?.currentSha ?? null;
    const remoteSha = sha === '' ? null : sha;
    const entry = {
      slug: op.slug, path: op.path, copyPath: copy.copyPath, kind: reason, remoteSha, localText: content, createdAt: now(),
    };
    if (remote) entry.remoteText = remote.text;
    const settled = await store.settleConflict(op.seq, {
      entry, sentContent: content, remote: remote ? { content: remote.text, sha: remoteSha } : null,
    });
    if (settled === null) return 'cleared';
    if (settled === 'stale') {
      log.warn('the note changed while its conflict was being kept, going again', { run, opId: op.opId });
      return patch(store, op, { state: 'pending' }, 'rotated');
    }
    log.warn('operation conflicted, the local text was kept as a conflict copy', { run, opId: op.opId, type: op.type, kind: reason });
    await refreshConflicts();
    target.dispatchEvent(new CustomEvent(CONFLICTS_CHANGED_EVENT, { detail: { count: conflictCount } }));
    return 'conflict';
  }

  async function handleFailure(store, op, e, run, content, fromCopy = false) {
    let kind = classifyFailure(e);
    // A refusal of the conflict copy itself is not another conflict: it must not loop.
    if (fromCopy && (kind === 'conflict' || kind === 'missing')) kind = 'failed';
    const status = e?.status;
    if (kind === 'auth') {
      log.warn('replay needs a sign-in', { run, opId: op.opId, reason: e?.reason ?? status });
      return patch(store, op, { state: 'pending' }, 'auth');
    }
    // Refused for being offline: wait for connectivity. Should the app think
    // it is online after all, it is an ordinary transient failure (backoff).
    if (kind === 'offline' && !isOnline()) return patch(store, op, { state: 'pending' }, 'offline');
    if (kind === 'conflict') return keepAsCopy(store, op, e, run, content, 'edit-edit');
    if (kind === 'missing') return keepAsCopy(store, op, e, run, content, 'edit-delete');
    // The key was used for different text (a retry after a lost answer, with
    // newer text meanwhile): the first send may have landed. Take a new key once;
    // the unchanged baseSha then makes the server say 412 if it did, never apply twice.
    if (kind === 'key-reused' && op.lastError?.kind !== 'key-reused') {
      log.warn('the server saw this operation id with other text, sending under a new one', { run, opId: op.opId });
      return patch(store, op, { state: 'pending', opId: newId(), lastError: { kind: 'key-reused', status } }, 'rotated');
    }
    if (kind === 'failed' || kind === 'key-reused') {
      log.error('operation was refused by the server and stays queued', { run, opId: op.opId, type: op.type, status });
      return patch(store, op, { state: 'failed', lastError: { kind: 'http', status } }, 'failed');
    }
    const attempts = op.attempts + 1;
    const retryAfter = parseRetryAfter(e?.retryAfter, now());
    const delay = Math.max(backoffDelay(attempts, random), retryAfter ?? 0);
    log.warn('replay will retry', { run, opId: op.opId, type: op.type, kind, status, attempt: attempts, delay_ms: delay });
    return patch(
      store, op,
      { state: 'pending', attempts, nextAttemptAt: now() + delay, lastError: { kind, status } },
      kind === 'transient' ? 'transient' : 'network',
    );
  }

  async function replayOne(store, op, run, gen) {
    if (!(await store.updateOp(op.seq, { state: 'inflight' }))) return 'cleared';
    const note = await store.getNote(op.slug, op.path);
    if (typeof note?.content !== 'string') {
      log.error('the local copy of an operation is missing, it stays queued', { run, opId: op.opId });
      return patch(store, op, { state: 'failed', lastError: { kind: 'local-missing' } }, 'failed');
    }
    // stop() arrived while this operation was being prepared: nothing leaves now.
    if (gen !== abortGen) return patch(store, op, { state: 'pending' }, 'stopped');
    let res;
    try {
      res = await send(op, note.content);
    } catch (e) {
      return handleFailure(store, op, e, run, note.content);
    }
    if (!(await store.completeUpdate(op.seq, { sha: res?.sha, sentContent: note.content }))) return 'cleared';
    log.info('operation replayed', { run, opId: op.opId, type: op.type, attempts: op.attempts });
    return 'sent';
  }

  /** The first operation that may go now, holding back notes that need attention. */
  function pick(ops, blocked, force, unsupported) {
    const t = now();
    for (const op of ops) {
      const key = noteKey(op);
      if (blocked.has(key)) continue;
      if (!SUPPORTED_TYPES.has(op.type)) {
        unsupported.add(op.opId);
        blocked.add(key);
      } else if (op.state === 'conflict' || op.state === 'failed' || op.state === 'paused') {
        blocked.add(key);
      } else if (!force && op.nextAttemptAt > t) {
        blocked.add(key);
      } else {
        return op;
      }
    }
    return null;
  }

  // --- the account the queued edits belong to ---

  /**
   * Make the session's account the owner of the local data (store.claimAccount):
   * 'same' | 'claimed' | 'replaced' (the old owner had nothing unsynced) |
   * 'foreign' (it has: nothing changes). No identity (modes without accounts,
   * signed out) means no check ('skipped'). `getIdentity` failing throws.
   */
  async function claimAccount(store) {
    const user = await getIdentity();
    if (!user) return 'skipped';
    const result = await store.claimAccount(user);
    // Another account took over an empty store: what the previous one left
    // elsewhere on the device (the offline read cache) goes too.
    if (result === 'replaced') await onAccountReplaced();
    return result;
  }

  /** Record the signed-in account as the owner of the local data (the store just opened). */
  async function claimOwner() {
    try {
      const store = await getStore();
      if (store) await claimAccount(store);
    } catch (e) {
      log.warn('could not record the account of the local data', { error: e?.name });
    }
  }

  /**
   * The session could not be read: nothing is sent and nothing is lost. The run
   * is tried again with a backoff timer and at the next online event.
   */
  function waitForIdentity(e, trigger) {
    identityFailures += 1;
    const delay = backoffDelay(identityFailures, random);
    log.warn('the session could not be read, nothing is sent for now', { trigger, error: e?.name, attempt: identityFailures, delay_ms: delay });
    identityPending = true;
    cancelIdentityRetry?.();
    nextAttemptAt = now() + delay;
    cancelIdentityRetry = setTimer(() => {
      cancelIdentityRetry = null;
      requestRun('retry');
    }, delay);
    refresh();
  }

  // --- a run (holds the run lock) ---

  async function drain(trigger, force) {
    const gen = abortGen;
    const store = await getStore();
    if (!store) {
      log.debug('replay skipped, no local store', { trigger });
      return { outcome: 'no-store', sent: 0 };
    }
    let ops = await store.listOutbox();
    conflictCount = await store.countConflicts();
    if (halt) return { outcome: halt, sent: 0 };
    // Queued edits are sent under the account they were made in, never another.
    let account;
    try {
      account = await claimAccount(store);
      identityFailures = 0;
      identityPending = false;
      cancelIdentityRetry?.();
      cancelIdentityRetry = null;
      nextAttemptAt = null;
    } catch (e) {
      setCounts(ops);
      if (!ops.length) return { outcome: 'empty', sent: 0 };
      waitForIdentity(e, trigger);
      return { outcome: 'identity-unknown', sent: 0 };
    }
    if (account === 'replaced') {
      log.info('the local data of another account held nothing unsynced and was replaced', { trigger });
      ops = await store.listOutbox();
    }
    if (account === 'foreign') {
      halt = 'account-mismatch';
      setCounts(ops);
      log.warn('queued changes belong to another account, nothing is sent', { trigger });
      return { outcome: halt, sent: 0 };
    }
    if (!ops.length) {
      setCounts(ops);
      return { outcome: 'empty', sent: 0 };
    }
    const run = newId();
    const sum = { outcome: 'drained', sent: 0, conflicts: 0, failed: 0, retried: 0 };
    const unsupported = new Set();
    const blocked = new Set();
    const started = now();
    runId = run;
    localRunning = true;
    remoteRunning = false;
    setCounts(ops);
    log.info('replay started', { run, trigger, operations: ops.length, recovered: ops.filter((o) => o.state === 'inflight').length });
    try {
      for (;;) {
        if (gen !== abortGen) { sum.outcome = 'stopped'; break; }
        if (halt) { sum.outcome = halt; break; }
        if (!isOnline()) { sum.outcome = 'offline'; break; }
        ops = await store.listOutbox();
        const op = pick(ops, blocked, force, unsupported);
        if (!op) break;
        const result = await replayOne(store, op, run, gen);
        if (result === 'sent') sum.sent += 1;
        else if (result === 'rotated') continue; // the same operation, under a new key
        else if (result === 'stopped') { sum.outcome = 'stopped'; break; }
        else if (result === 'cleared') { sum.outcome = 'cleared'; break; }
        else if (result === 'auth') { halt = 'needs-sign-in'; sum.outcome = halt; break; }
        else if (result === 'offline') { sum.outcome = 'offline'; break; }
        else if (result === 'network') { sum.retried += 1; sum.outcome = 'network'; break; }
        else {
          blocked.add(noteKey(op));
          if (result === 'transient') sum.retried += 1;
          else if (result === 'conflict') sum.conflicts += 1;
          else sum.failed += 1;
        }
        setCounts(await store.listOutbox());
      }
      ops = await store.listOutbox();
    } catch (e) {
      sum.outcome = 'failure';
      log.error('replay failed', { run, error: e?.name });
    } finally {
      localRunning = false;
    }
    if (unsupported.size) log.debug('operations of a type not replayed yet were left queued', { run, count: unsupported.size });
    if (sum.outcome === 'offline' || (sum.outcome === 'network' && !isOnline())) parkUntilOnline();
    if (sum.outcome !== 'stopped') scheduleRetry(ops);
    counts = countOps(ops, conflictCount);
    runId = null;
    refresh();
    announce();
    log.info('replay finished', { run, ...sum, duration_ms: now() - started, ...counts });
    return { ...sum, runId: run };
  }

  async function lockedRun(trigger, force) {
    let detail;
    try {
      const res = await lock.runExclusive(async () => {
        drainPromise = drain(trigger, force);
        try {
          return await drainPromise;
        } finally {
          drainPromise = null;
        }
      });
      if (!res.ran) return;
      detail = { runId: res.value.runId ?? null, outcome: res.value.outcome, sent: res.value.sent };
    } catch (e) {
      log.error('replay could not run', { error: e?.name });
      detail = { runId: null, outcome: 'failure', sent: 0 };
    }
    bus?.post({ type: 'sync:finished', from: id, ...detail });
    target.dispatchEvent(new CustomEvent(REPLAY_FINISHED_EVENT, { detail }));
  }

  /**
   * Ask for a run. Resolves when this tab's run (or the wait behind another
   * tab's) is over. A trigger during a run makes one more run follow.
   */
  function requestRun(trigger, { force = false } = {}) {
    if (destroyed) return Promise.resolve();
    if (halt) {
      log.debug('replay not started, the engine is halted', { trigger, halt });
      return Promise.resolve();
    }
    if (!isOnline()) {
      parkUntilOnline();
      refresh();
      return Promise.resolve();
    }
    if (active) {
      rerun = { trigger, force: force || !!rerun?.force };
      return active;
    }
    active = (async () => {
      let next = { trigger, force };
      while (next && !destroyed && !halt) {
        rerun = null;
        await lockedRun(next.trigger, next.force);
        next = rerun;
      }
    })().finally(() => { active = null; });
    return active;
  }

  // --- control ---

  function applyPause() {
    halt = 'paused';
    refresh();
  }

  function applyResume(trigger) {
    halt = null;
    refresh();
    return requestRun(trigger, { force: true });
  }

  /** Stop replaying after the current operation; `resume()` continues. */
  function pause() {
    applyPause();
    announce();
    bus?.post({ type: 'sync:control', from: id, action: 'pause' });
    log.info('replay paused');
  }

  /** After a sign-in (or to undo `pause()`): continue from the first unsent operation. */
  function resume() {
    log.info('replay resumed');
    bus?.post({ type: 'sync:control', from: id, action: 'resume' });
    return applyResume('resume');
  }

  /** The "replay now" action: also ignores retry schedules; after a sign-in it is `resume()`. */
  function replayNow() {
    return halt === 'needs-sign-in' ? resume() : requestRun('manual', { force: true });
  }

  /**
   * Stop the run in progress after the operation being sent, without
   * halting the engine: for clearing the store (sign-out, lock, delete).
   * What is still queued is simply gone with the store; a send that was
   * already out finds its operation missing and writes nothing. Resolves
   * when this tab's run has ended, so callers can clear right after. The
   * stop covers every notebook: after clearing only one, call `restart()`.
   */
  function stop() {
    abortGen += 1;
    cancelRetry?.();
    cancelRetry = null;
    cancelIdentityRetry?.();
    cancelIdentityRetry = null;
    nextAttemptAt = null;
    log.debug('replay stop requested');
    return (drainPromise ?? Promise.resolve()).then(() => {}, () => {});
  }

  function onMessage(m) {
    if (!m || typeof m !== 'object' || m.from === id) return;
    if (m.type === 'sync:state') {
      remoteRunning = m.state === 'running';
      if (m.state === 'paused' || m.state === 'needs-sign-in' || m.state === 'account-mismatch') halt = m.state;
      else if (m.state === 'running' && halt === 'needs-sign-in') halt = null;
      if (!localRunning) {
        counts = cleanCounts(m.counts);
        if (Number.isFinite(m.conflicts)) conflictCount = m.conflicts; // the entries live in the shared store
      }
      refresh();
    } else if (m.type === 'sync:finished') {
      remoteRunning = false;
      refresh();
      target.dispatchEvent(new CustomEvent(REPLAY_FINISHED_EVENT, {
        detail: { runId: m.runId ?? null, outcome: m.outcome, sent: m.sent, remote: true },
      }));
    } else if (m.type === 'sync:control') {
      if (m.action === 'pause') applyPause();
      else if (m.action === 'resume') applyResume('resume');
    }
  }

  bus?.subscribe(onMessage);
  const onConflictsChanged = () => refreshConflicts().catch((e) => log.warn('could not count conflicts', { error: e?.name }));
  target.addEventListener(CONFLICTS_CHANGED_EVENT, onConflictsChanged);
  const offConnectivity = onOfflineChange((online) => {
    if (!online) parkUntilOnline();
    else if (identityPending) {
      identityPending = false;
      requestRun('online', { force: true });
    }
    refresh();
  });
  refresh();

  return {
    /** Read-only copy of the state: `{state, leader, runId, counts, nextAttemptAt, coordination}`. */
    getState: () => snapshot,
    /** `cb(state)` on every change; returns the unsubscribe function. */
    subscribe(cb) {
      subscribers.add(cb);
      return () => subscribers.delete(cb);
    },
    /** App start: replay what an earlier session left queued. */
    start: () => requestRun('start'),
    replayNow,
    pause,
    resume,
    stop,
    /** A normal run after a scoped clear: the other notebooks' queued edits go on. */
    restart: () => requestRun('restart'),
    /** Re-count unresolved conflicts (after the user resolved one). */
    refreshConflicts,
    /** Record the signed-in account as the owner of the local data (store just opened). */
    claimOwner,
    /** Whether any tab replays now (cross-tab through the run lock; this tab's own state without one). */
    isReplaying: () => lock.isHeld(),
    destroy() {
      destroyed = true;
      cancelRetry?.();
      cancelIdentityRetry?.();
      offConnectivity();
      target.removeEventListener(CONFLICTS_CHANGED_EVENT, onConflictsChanged);
      lock.destroy();
      if (channel) {
        channel.onmessage = null;
        channel.close();
      }
      handlers.clear();
    },
  };
}
