/**
 * The sync engine (#153): ordered, idempotent replay of the outbox, retries,
 * the sign-in pause, conflicts, tabs and the service worker hand-off.
 * The store is an in-memory stand-in (mocks/fake-tabs.js); the real store is
 * exercised in sync-engine-store.test.js.
 */
import { jest } from '@jest/globals';
import {
  createSyncEngine, backoffDelay, parseRetryAfter, classifyFailure, countOps,
  BACKOFF_BASE_MS, BACKOFF_CAP_MS, RETRY_AFTER_MAX_MS, REPLAY_FINISHED_EVENT,
} from '../../lib/sync-engine.js';
import { LOCK_NAME } from '../../lib/sync-lock.js';
import {
  createClock, createFakeLocks, createFakeBus, createMemStore, flush,
} from '../mocks/fake-tabs.js';

const log = () => ({ debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() });
const httpError = (status, extra = {}) => Object.assign(new Error(`http ${status}`), { status, ...extra });
let opCounter = 0;
const op = (path, extra = {}) => ({ opId: `op-${++opCounter}`, path, baseSha: 's0', ...extra });
const note = (path, content = `text of ${path}`) => [`nb/${path}`, { content }];

function connectivity(initial = true) {
  let online = initial;
  const listeners = new Set();
  const waiters = [];
  return {
    isOnline: () => online,
    onOfflineChange: (cb) => { listeners.add(cb); return () => listeners.delete(cb); },
    whenOnline: () => (online ? Promise.resolve() : new Promise((r) => waiters.push(r))),
    set(v) {
      online = v;
      listeners.forEach((cb) => cb(v));
      if (v) waiters.splice(0).forEach((r) => r());
    },
  };
}

function setup({ ops = [], notes, send, online = true, locks = null, hub = null, clock = createClock(), random = () => 0, ...rest } = {}) {
  const store = rest.store || createMemStore({ ops, notes: notes || Object.fromEntries(ops.map((o) => note(o.path))) });
  const net = rest.net || connectivity(online);
  const target = new EventTarget();
  const events = [];
  target.addEventListener(REPLAY_FINISHED_EVENT, (e) => events.push(e.detail));
  const sends = [];
  const copies = [];
  const doSend = send || (async (o) => ({ sha: `sha-${o.seq}` }));
  const lg = log();
  const engine = createSyncEngine({
    getStore: rest.getStore || (async () => store),
    getIdentity: rest.getIdentity,
    onAccountReplaced: rest.onAccountReplaced,
    send: async (o, content) => {
      sends.push({ opId: o.opId, path: o.path, baseSha: o.baseSha, content, outboxSize: store.outbox.length, state: store.outbox.find((x) => x.seq === o.seq)?.state });
      return doSend(o, content);
    },
    createCopy: async (slug, path, content, key) => {
      copies.push({ slug, path, content, key });
      return (rest.createCopy || (async () => ({ sha: 'copy-sha' })))(slug, path, content, key);
    },
    fetchRemote: rest.fetchRemote || (async () => ({ text: 'remote text', sha: 'remote-sha' })),
    ...net,
    locks,
    createChannel: hub ? hub.createChannel : () => null,
    target,
    now: clock.now,
    setTimer: clock.setTimer,
    random,
    newId: rest.newId || (() => `id-${Math.random().toString(36).slice(2, 10)}`),
    log: lg,
  });
  return { engine, store, net, target, events, sends, copies, clock, log: lg };
}

describe('pure helpers', () => {
  test('backoffDelay doubles per attempt, is jittered between half and full, and is capped', () => {
    expect(backoffDelay(1, () => 0)).toBe(BACKOFF_BASE_MS / 2);
    expect(backoffDelay(1, () => 1)).toBe(BACKOFF_BASE_MS);
    expect(backoffDelay(2, () => 1)).toBe(BACKOFF_BASE_MS * 2);
    expect(backoffDelay(3, () => 1)).toBe(BACKOFF_BASE_MS * 4);
    expect(backoffDelay(3, () => 0)).toBe(BACKOFF_BASE_MS * 2);
    expect(backoffDelay(40, () => 1)).toBe(BACKOFF_CAP_MS);
    expect(backoffDelay(40, () => 0)).toBe(BACKOFF_CAP_MS / 2);
    const d = backoffDelay(4);
    expect(d).toBeGreaterThanOrEqual(BACKOFF_BASE_MS * 4);
    expect(d).toBeLessThanOrEqual(BACKOFF_BASE_MS * 8);
  });

  test('parseRetryAfter reads seconds and dates, clamps, and rejects junk', () => {
    expect(parseRetryAfter('30', 0)).toBe(30000);
    expect(parseRetryAfter(5, 0)).toBe(5000);
    expect(parseRetryAfter('0', 0)).toBe(0);
    expect(parseRetryAfter('-4', 0)).toBe(0);
    expect(parseRetryAfter('999999', 0)).toBe(RETRY_AFTER_MAX_MS);
    const now = Date.parse('2026-01-01T00:00:00Z');
    expect(parseRetryAfter('Thu, 01 Jan 2026 00:00:10 GMT', now)).toBe(10000);
    expect(parseRetryAfter('Wed, 31 Dec 2025 00:00:00 GMT', now)).toBe(0);
    expect(parseRetryAfter('soon', now)).toBeNull();
    expect(parseRetryAfter('', now)).toBeNull();
    expect(parseRetryAfter(undefined, now)).toBeNull();
    expect(parseRetryAfter(null, now)).toBeNull();
  });

  test('classifyFailure sorts errors into what the engine does about them', () => {
    expect(classifyFailure({ authRequired: true })).toBe('auth');
    expect(classifyFailure(httpError(401))).toBe('auth');
    expect(classifyFailure({ offline: true })).toBe('offline');
    expect(classifyFailure(new TypeError('Failed to fetch'))).toBe('network');
    expect(classifyFailure(undefined)).toBe('network');
    expect(classifyFailure(httpError(412))).toBe('conflict');
    expect(classifyFailure(httpError(429))).toBe('transient');
    expect(classifyFailure(httpError(503))).toBe('transient');
    expect(classifyFailure(httpError(500))).toBe('transient');
    expect(classifyFailure(httpError(403))).toBe('failed');
    expect(classifyFailure(httpError(404))).toBe('missing');
    expect(classifyFailure(httpError(422))).toBe('failed');
  });

  test('countOps counts by state and ignores states it does not know', () => {
    expect(countOps([{ state: 'pending' }, { state: 'pending' }, { state: 'conflict' }, { state: 'weird' }]))
      .toEqual({ total: 4, pending: 2, inflight: 0, conflict: 1, failed: 0, paused: 0 });
    // Unresolved conflict entries (#154) count as conflicts too.
    expect(countOps([{ state: 'conflict' }], 2)).toEqual({ total: 1, pending: 0, inflight: 0, conflict: 3, failed: 0, paused: 0 });
  });
});

describe('ordered replay', () => {
  test('three operations are sent in order and each leaves the outbox only after its success', async () => {
    const { engine, store, sends, events } = setup({ ops: [op('a.md'), op('b.md'), op('c.md')] });
    const ids = store.outbox.map((o) => o.opId);
    await engine.start();
    expect(sends.map((s) => s.opId)).toEqual(ids);
    // While each was being sent it was still queued, marked in flight.
    expect(sends.map((s) => s.outboxSize)).toEqual([3, 2, 1]);
    expect(sends.map((s) => s.state)).toEqual(['inflight', 'inflight', 'inflight']);
    expect(sends.map((s) => s.content)).toEqual(['text of a.md', 'text of b.md', 'text of c.md']);
    expect(sends.map((s) => s.baseSha)).toEqual(['s0', 's0', 's0']);
    expect(store.outbox).toEqual([]);
    expect(store.completed).toMatchObject({ sha: 'sha-3', sentContent: 'text of c.md' });
    expect(events).toEqual([expect.objectContaining({ outcome: 'drained', sent: 3 })]);
    expect(engine.getState()).toMatchObject({ state: 'idle', leader: false, counts: { total: 0 } });
  });

  test('a response that lacks a sha still completes the operation', async () => {
    const { engine, store } = setup({ ops: [op('a.md')], send: async () => undefined });
    await engine.start();
    expect(store.outbox).toEqual([]);
    expect(store.completed.sha).toBeUndefined();
  });

  test('nothing queued: no running state, no log noise, the finished event still fires', async () => {
    const { engine, events, log: lg } = setup();
    const seen = [];
    engine.subscribe((s) => seen.push(s.state));
    await engine.start();
    expect(seen).toEqual([]);
    expect(events).toEqual([{ runId: null, outcome: 'empty', sent: 0 }]);
    expect(lg.info).not.toHaveBeenCalled();
  });

  test('no local store: the run ends quietly', async () => {
    const { engine, events } = setup({ getStore: async () => null });
    await engine.start();
    expect(events).toEqual([{ runId: null, outcome: 'no-store', sent: 0 }]);
  });

  test('operations of a type the engine does not replay yet stay queued and hold back their note only', async () => {
    const { engine, store, sends } = setup({
      ops: [op('a.md', { type: 'rename' }), op('a.md'), op('b.md')],
      notes: Object.fromEntries([note('a.md'), note('b.md')]),
    });
    await engine.start();
    expect(sends.map((s) => s.path)).toEqual(['b.md']);
    expect(store.outbox.map((o) => o.type)).toEqual(['rename', 'update']);
  });

  test('a local copy that is gone fails that operation without touching the others', async () => {
    const { engine, store, sends, log: lg } = setup({ ops: [op('a.md'), op('b.md')], notes: Object.fromEntries([note('b.md')]) });
    await engine.start();
    expect(sends.map((s) => s.path)).toEqual(['b.md']);
    expect(store.outbox).toHaveLength(1);
    expect(store.outbox[0]).toMatchObject({ path: 'a.md', state: 'failed', lastError: { kind: 'local-missing' } });
    expect(lg.error).toHaveBeenCalledWith('the local copy of an operation is missing, it stays queued', expect.any(Object));
  });
});

describe('retries and backoff', () => {
  test('a 5xx keeps the operation queued, backs off exponentially, and a timer retries it', async () => {
    let calls = 0;
    const { engine, store, clock, sends } = setup({
      ops: [op('a.md')],
      random: () => 0,
      send: async () => { calls += 1; if (calls <= 2) throw httpError(503); return { sha: 'ok' }; },
    });
    const t0 = clock.now();
    await engine.start();
    expect(store.outbox[0]).toMatchObject({ state: 'pending', attempts: 1, nextAttemptAt: t0 + 1000, lastError: { kind: 'transient', status: 503 } });
    expect(engine.getState().nextAttemptAt).toBe(t0 + 1000);
    expect(clock.pending()).toBe(1);

    await clock.advance(999);
    expect(sends).toHaveLength(1);
    await clock.advance(1);
    expect(sends).toHaveLength(2);
    expect(store.outbox[0]).toMatchObject({ attempts: 2, nextAttemptAt: clock.now() + 2000 }); // exponential

    await clock.advance(2000);
    expect(sends).toHaveLength(3);
    expect(store.outbox).toEqual([]);
    expect(engine.getState().nextAttemptAt).toBeNull();
    expect(sends.map((s) => s.opId)).toEqual([sends[0].opId, sends[0].opId, sends[0].opId]); // same Idempotency-Key
  });

  test('jitter comes from the injected random source', async () => {
    const { engine, store, clock } = setup({ ops: [op('a.md')], random: () => 1, send: async () => { throw httpError(500); } });
    const t0 = clock.now();
    await engine.start();
    expect(store.outbox[0].nextAttemptAt).toBe(t0 + BACKOFF_BASE_MS);
  });

  test('429 honours Retry-After when it is longer than the backoff', async () => {
    const { engine, store, clock } = setup({ ops: [op('a.md')], send: async () => { throw httpError(429, { retryAfter: '30' }); } });
    const t0 = clock.now();
    await engine.start();
    expect(store.outbox[0].nextAttemptAt).toBe(t0 + 30000);
    expect(store.outbox[0].lastError).toEqual({ kind: 'transient', status: 429 });
  });

  test('a short Retry-After does not shorten the backoff', async () => {
    const { engine, store, clock } = setup({ ops: [op('a.md', { attempts: 5 })], send: async () => { throw httpError(503, { retryAfter: '1' }); } });
    const t0 = clock.now();
    await engine.start();
    expect(store.outbox[0].nextAttemptAt).toBe(t0 + backoffDelay(6, () => 0));
  });

  test('a network error ends the run, leaves the other operations untouched, and retries later', async () => {
    let fail = true;
    const { engine, store, clock, sends } = setup({
      ops: [op('a.md'), op('b.md')],
      send: async () => { if (fail) throw new TypeError('Failed to fetch'); return { sha: 'ok' }; },
    });
    await engine.start();
    expect(sends).toHaveLength(1);
    expect(store.outbox.map((o) => [o.attempts, o.state])).toEqual([[1, 'pending'], [0, 'pending']]);
    expect(store.outbox[0].lastError).toEqual({ kind: 'network', status: undefined });
    fail = false;
    await clock.advance(1000);
    expect(store.outbox).toEqual([]);
  });

  test('a note waiting out a backoff holds back its later operations; other notes go on', async () => {
    const { engine, store, sends } = setup({
      ops: [op('a.md'), op('a.md'), op('b.md')],
      notes: Object.fromEntries([note('a.md'), note('b.md')]),
      send: async (o) => { if (o.path === 'a.md') throw httpError(503); return { sha: 'ok' }; },
    });
    await engine.start();
    expect(sends.map((s) => s.path)).toEqual(['a.md', 'b.md']);
    expect(store.outbox.map((o) => o.path)).toEqual(['a.md', 'a.md']);
    expect(store.outbox.map((o) => o.attempts)).toEqual([1, 0]);
  });

  test('the retry schedule is stored: a start before the time is up sends nothing, replayNow sends', async () => {
    const future = 1_000_000 + 60000;
    const { engine, sends, store } = setup({ ops: [op('a.md', { attempts: 2, nextAttemptAt: future })] });
    await engine.start();
    expect(sends).toHaveLength(0);
    expect(engine.getState().nextAttemptAt).toBe(future);
    await engine.replayNow();
    expect(sends).toHaveLength(1);
    expect(store.outbox).toEqual([]);
  });

  test('the retry timer fires early work for a due operation and respects halting', async () => {
    const { engine, clock, sends } = setup({ ops: [op('a.md', { attempts: 1, nextAttemptAt: 1_000_000 + 5000 })] });
    await engine.start();
    engine.pause();
    await clock.advance(6000);
    expect(sends).toHaveLength(0);
    await engine.resume();
    expect(sends).toHaveLength(1);
  });

  test('an OfflineError at send time puts the operation back and waits for connectivity', async () => {
    let calls = 0;
    const { engine, store, net, sends } = setup({
      ops: [op('a.md')],
      send: async () => {
        if (calls++ === 0) { net.set(false); throw Object.assign(new Error('offline'), { offline: true }); }
        return { sha: 'ok' };
      },
    });
    await engine.start();
    expect(store.outbox[0]).toMatchObject({ state: 'pending', attempts: 0 });
    expect(sends).toHaveLength(1);
    expect(engine.getState().state).toBe('offline');
    net.set(true);
    await flush();
    expect(sends).toHaveLength(2); // the online trigger ran it again
    expect(store.outbox).toEqual([]);
  });

  test('an OfflineError while the app believes it is online is an ordinary retry', async () => {
    const { engine, store } = setup({
      ops: [op('a.md')],
      send: async () => { throw Object.assign(new Error('offline'), { offline: true }); },
    });
    await engine.start();
    expect(store.outbox[0]).toMatchObject({ state: 'pending', attempts: 1, lastError: { kind: 'offline' } });
  });
});

describe('offline and connectivity triggers', () => {
  test('offline at start: state offline, nothing sent; coming online runs the queue (whenOnline trigger)', async () => {
    const { engine, store, net, sends } = setup({ ops: [op('a.md'), op('b.md')], online: false });
    await engine.start();
    expect(engine.getState().state).toBe('offline');
    expect(sends).toHaveLength(0);
    net.set(true);
    await flush();
    expect(sends).toHaveLength(2);
    expect(store.outbox).toEqual([]);
    expect(engine.getState().state).toBe('idle');
  });

  test('going offline while idle shows offline; back online replays what was queued meanwhile', async () => {
    const { engine, store, net, sends } = setup();
    const seen = [];
    engine.subscribe((s) => seen.push(s.state));
    net.set(false);
    expect(engine.getState().state).toBe('offline');
    store.outbox.push({ seq: 99, opId: 'late', type: 'update', slug: 'nb', path: 'z.md', state: 'pending', attempts: 0, nextAttemptAt: 0, baseSha: 's0' });
    store.copies.set('nb/z.md', { content: 'z' });
    net.set(true);
    await flush();
    expect(sends.map((s) => s.opId)).toEqual(['late']);
    expect(seen).toEqual(expect.arrayContaining(['offline', 'running', 'idle']));
  });

  test('connectivity lost in the middle of a run ends it with the rest untouched', async () => {
    const { engine, store, net, sends } = setup({
      ops: [op('a.md'), op('b.md')],
      send: async () => { net.set(false); return { sha: 'ok' }; },
    });
    await engine.start();
    expect(sends).toHaveLength(1);
    expect(store.outbox).toHaveLength(1);
    expect(engine.getState().state).toBe('offline');
    net.set(true);
    await flush();
    expect(store.outbox).toEqual([]);
  });

  test('a trigger during a run makes exactly one more run follow', async () => {
    let release;
    const gate = new Promise((r) => { release = r; });
    let first = true;
    const { engine, store, sends } = setup({
      ops: [op('a.md')],
      send: async () => { if (first) { first = false; await gate; } return { sha: 'ok' }; },
    });
    const run = engine.start();
    await flush();
    store.outbox.push({ seq: 50, opId: 'second', type: 'update', slug: 'nb', path: 'b.md', state: 'pending', attempts: 0, nextAttemptAt: 0 });
    store.copies.set('nb/b.md', { content: 'b' });
    const again = engine.replayNow();
    const third = engine.start(); // not forced: the follow-up run keeps the forced flag
    expect(again).toBe(run);
    expect(third).toBe(run);
    release();
    await run;
    expect(sends.map((s) => s.path)).toEqual(['a.md', 'b.md']);
  });
});

describe('auth expiry', () => {
  const authError = () => Object.assign(new Error('sign in'), { authRequired: true, reason: 'redirect' });

  test('a login redirect pauses the engine in needs-sign-in with the outbox unchanged; resume continues from the first unsent', async () => {
    let signedIn = false;
    const { engine, store, sends, events, log: lg } = setup({
      ops: [op('a.md'), op('b.md'), op('c.md')],
      send: async (o) => { if (o.path !== 'a.md' && !signedIn) throw authError(); return { sha: 'ok' }; },
    });
    await engine.start();
    expect(sends.map((s) => s.path)).toEqual(['a.md', 'b.md']);
    expect(engine.getState().state).toBe('needs-sign-in');
    expect(store.outbox.map((o) => [o.path, o.state, o.attempts])).toEqual([['b.md', 'pending', 0], ['c.md', 'pending', 0]]);
    expect(store.outbox.some((o) => o.state === 'conflict' || o.state === 'failed')).toBe(false);
    expect(events.at(-1)).toMatchObject({ outcome: 'needs-sign-in', sent: 1 });
    expect(lg.warn).toHaveBeenCalledWith('replay needs a sign-in', expect.objectContaining({ reason: 'redirect' }));

    await engine.replayNow().catch(() => {}); // still signed out: tries once, pauses again
    expect(sends.map((s) => s.path)).toEqual(['a.md', 'b.md', 'b.md']);

    signedIn = true;
    await engine.resume();
    expect(sends.map((s) => s.path)).toEqual(['a.md', 'b.md', 'b.md', 'b.md', 'c.md']);
    expect(store.outbox).toEqual([]);
    expect(engine.getState().state).toBe('idle');
  });

  test('while needs-sign-in, triggers (online, retry, start) do not send; a 401 is the same as a redirect', async () => {
    const { engine, sends, net } = setup({ ops: [op('a.md')], send: async () => { throw httpError(401); } });
    await engine.start();
    expect(engine.getState().state).toBe('needs-sign-in');
    expect(sends).toHaveLength(1);
    await engine.start();
    net.set(false);
    net.set(true);
    await flush();
    expect(sends).toHaveLength(1);
    expect(engine.getState().state).toBe('needs-sign-in');
  });
});

describe('412 conflicts and other refusals', () => {
  test('a 412 keeps the note unsent: its text goes to a conflict copy, an entry records both, others continue (#154)', async () => {
    const { engine, store, sends, copies, log: lg } = setup({
      ops: [op('a.md'), op('a.md'), op('b.md')],
      notes: Object.fromEntries([note('a.md'), note('b.md')]),
      send: async (o) => { if (o.path === 'a.md') throw httpError(412, { currentSha: 'remote1' }); return { sha: 'ok' }; },
    });
    await engine.start();
    expect(sends.map((s) => s.path)).toEqual(['a.md', 'b.md']);
    expect(copies).toHaveLength(1);
    expect(copies[0]).toMatchObject({ slug: 'nb', content: 'text of a.md' });
    expect(copies[0].path).toMatch(/^a \(conflict \d{4}-\d{2}-\d{2}\)\.md$/);
    expect(copies[0].key).toBe(`${sends[0].opId}:copy:1`);
    // Both queued updates of the note went with the settled conflict; b.md was sent.
    expect(store.outbox).toEqual([]);
    expect(store.conflicts).toHaveLength(1);
    expect(store.conflicts[0]).toMatchObject({
      slug: 'nb', path: 'a.md', copyPath: copies[0].path, kind: 'edit-edit', remoteSha: 'remote-sha',
      localText: 'text of a.md', remoteText: 'remote text',
    });
    expect(store.copies.get('nb/a.md')).toMatchObject({ content: 'remote text', baseSha: 'remote-sha', dirty: false });
    expect(engine.getState().counts).toMatchObject({ conflict: 1, total: 0 });
    expect(JSON.stringify(lg.warn.mock.calls)).not.toContain('text of a.md');
    expect(lg.warn).toHaveBeenCalledWith(expect.stringContaining('conflict copy'), expect.objectContaining({ type: 'update', kind: 'edit-edit' }));

    // A later run does not send the conflicted note again.
    await engine.replayNow();
    expect(sends.map((s) => s.path)).toEqual(['a.md', 'b.md']);
    expect(engine.getState().counts.conflict).toBe(1);
  });

  test('the conflict event fires with the count, and another change of the store is picked up by refreshConflicts', async () => {
    const { engine, store, target } = setup({
      ops: [op('a.md')],
      send: async () => { throw httpError(412); },
    });
    const counts = [];
    target.addEventListener('nr:conflicts-changed', (e) => counts.push(e.detail.count));
    await engine.start();
    expect(counts).toContain(1);
    expect(store.conflicts[0].remoteSha).toBe('remote-sha');
    // The user resolved it elsewhere: the event makes the engine count again.
    store.conflicts.length = 0;
    target.dispatchEvent(new CustomEvent('nr:conflicts-changed', { detail: { count: 0 } }));
    await flush();
    expect(engine.getState().counts.conflict).toBe(0);
    await engine.refreshConflicts();
    expect(engine.getState().counts.conflict).toBe(0);
  });

  test('another tab\'s conflict count is followed, and a later local recount is relative to it', async () => {
    const hub = createFakeBus();
    const { engine, store } = setup({ hub });
    const raw = hub.createChannel('noteroot-sync');
    raw.postMessage({ type: 'sync:state', from: 'x', state: 'idle', counts: { total: 0, conflict: 2 }, conflicts: 2 });
    await flush();
    expect(engine.getState().counts.conflict).toBe(2);
    store.conflicts.push({ id: 'only' });
    await engine.refreshConflicts();
    expect(engine.getState().counts.conflict).toBe(1);
  });

  test('a run announces its conflict count to the other tabs', async () => {
    const hub = createFakeBus();
    const { engine, store } = setup({ hub, locks: createFakeLocks(), ops: [op('a.md')], send: async () => { throw httpError(412); } });
    const raw = hub.createChannel('noteroot-sync');
    const seen = [];
    raw.onmessage = (ev) => seen.push(ev.data);
    await engine.start();
    await flush();
    expect(store.conflicts).toHaveLength(1);
    expect(seen.filter((m) => m.type === 'sync:state').map((m) => m.conflicts)).toContain(1);
  });

  test('stored conflicts count at the start even with an empty outbox', async () => {
    const store = createMemStore({});
    store.conflicts.push({ id: 'c1' }, { id: 'c2' });
    const { engine } = setup({ store });
    await engine.start();
    expect(engine.getState().counts).toMatchObject({ conflict: 2, total: 0 });
  });

  test('without the remote text (fetch fails) the entry has no remoteText and falls back to currentSha; the local copy goes', async () => {
    const { engine, store } = setup({
      ops: [op('a.md')],
      send: async () => { throw httpError(412, { currentSha: 'cur1' }); },
      fetchRemote: async () => { throw httpError(500); },
    });
    await engine.start();
    expect(store.conflicts[0]).toMatchObject({ kind: 'edit-edit', remoteSha: 'cur1' });
    expect('remoteText' in store.conflicts[0]).toBe(false);
    expect(store.copies.has('nb/a.md')).toBe(false);
  });

  test.each([undefined, ''])('with currentSha %p the entry records null', async (currentSha) => {
    const { engine, store, copies } = setup({
      ops: [op('a.md')],
      send: async () => { throw httpError(412, { currentSha }); },
      fetchRemote: async () => { throw new Error('offline'); },
    });
    await engine.start();
    expect(store.conflicts[0]).toMatchObject({ remoteSha: null, localText: 'text of a.md' });
    expect(copies).toHaveLength(1);
  });

  test('a 404 (remote deleted or renamed) recreates the local text as a conflict copy and records edit-delete without a fetch', async () => {
    const fetchRemote = jest.fn();
    const { engine, store, copies } = setup({ ops: [op('a.md')], send: async () => { throw httpError(404); }, fetchRemote });
    await engine.start();
    expect(fetchRemote).not.toHaveBeenCalled();
    expect(copies).toHaveLength(1);
    expect(store.conflicts[0]).toMatchObject({ kind: 'edit-delete', path: 'a.md', copyPath: copies[0].path, localText: 'text of a.md', remoteSha: null });
    expect('remoteText' in store.conflicts[0]).toBe(false);
    expect(store.outbox).toEqual([]);
    expect(store.copies.has('nb/a.md')).toBe(false);
  });

  test('a 412 whose remote is gone (the server never answers 404 for an update) is an edit-delete: text recreated as a copy', async () => {
    const { engine, store, copies } = setup({
      ops: [op('a.md')],
      send: async () => { throw httpError(412); },
      fetchRemote: async () => { throw httpError(404); },
    });
    await engine.start();
    expect(copies).toHaveLength(1);
    expect(store.conflicts[0]).toMatchObject({ kind: 'edit-delete', path: 'a.md', copyPath: copies[0].path, localText: 'text of a.md', remoteSha: null });
    expect('remoteText' in store.conflicts[0]).toBe(false);
    expect(store.outbox).toEqual([]);
    expect(store.copies.has('nb/a.md')).toBe(false);
  });

  test('a taken copy name (412 on create) moves on to the next suffix', async () => {
    let n = 0;
    const { engine, store, copies } = setup({
      ops: [op('dir/a.md')],
      send: async () => { throw httpError(412); },
      createCopy: async () => { if (n++ < 2) throw httpError(412); return { sha: 'c' }; },
    });
    await engine.start();
    expect(copies.map((c) => c.path.replace(/\d{4}-\d{2}-\d{2}/, 'D'))).toEqual([
      'dir/a (conflict D).md', 'dir/a (conflict D) 2.md', 'dir/a (conflict D) 3.md',
    ]);
    expect(copies.map((c) => c.key.split(':copy:')[1])).toEqual(['1', '2', '3']);
    expect(store.conflicts[0].copyPath).toBe(copies[2].path);
  });

  test('text typed while the conflict was being kept is never dropped: the operation goes again', async () => {
    const { engine, store, copies } = setup({
      ops: [op('a.md')],
      send: async () => { if (!store.retried) throw httpError(412); return { sha: 'ok' }; },
      createCopy: async () => { store.settleOutcome = 'stale'; store.retried = true; return { sha: 'c' }; },
    });
    await engine.start();
    expect(copies).toHaveLength(1);
    expect(store.conflicts).toEqual([]);
    expect(store.outbox).toEqual([]); // the second send went through
    expect(store.completed.sentContent).toBe('text of a.md');
  });

  test('a store cleared while the conflict is kept ends the run as cleared', async () => {
    const { engine, store, events } = setup({
      ops: [op('a.md')],
      send: async () => { throw httpError(412); },
      createCopy: async () => { store.clearAll(); return { sha: 'c' }; },
    });
    await engine.start();
    expect(store.conflicts).toEqual([]);
    expect(events[0].outcome).toBe('cleared');
  });

  test('a copy refused by the server is a failure of the operation, which stays queued; no loop on 412/404', async () => {
    const a = setup({ ops: [op('a.md')], send: async () => { throw httpError(412); }, createCopy: async () => { throw httpError(403); } });
    await a.engine.start();
    expect(a.store.outbox[0]).toMatchObject({ state: 'failed', lastError: { kind: 'http', status: 403 } });
    expect(a.store.conflicts).toEqual([]);

    const b = setup({ ops: [op('a.md')], send: async () => { throw httpError(404); }, createCopy: async () => { throw httpError(404); } });
    await b.engine.start();
    expect(b.store.outbox[0]).toMatchObject({ state: 'failed', lastError: { kind: 'http', status: 404 } });
    expect(b.copies).toHaveLength(1);
  });

  test('a copy that fails on the network backs the operation off; nothing is lost', async () => {
    const { engine, store } = setup({
      ops: [op('a.md')],
      send: async () => { throw httpError(412); },
      createCopy: async () => { throw new TypeError('Failed to fetch'); },
    });
    await engine.start();
    expect(store.outbox[0]).toMatchObject({ state: 'pending', attempts: 1 });
    expect(store.conflicts).toEqual([]);
  });

  test('a store that cannot count conflicts at refresh time is logged, not thrown', async () => {
    const { engine, store, target, log: lg } = setup({ ops: [] });
    await engine.start();
    store.countConflicts = async () => { throw new Error('closed'); };
    target.dispatchEvent(new CustomEvent('nr:conflicts-changed', { detail: {} }));
    await flush();
    expect(lg.warn).toHaveBeenCalledWith('could not count conflicts', { error: 'Error' });
  });

  test('refreshConflicts does nothing without a store or after destroy', async () => {
    const a = setup({ getStore: async () => null });
    await a.engine.refreshConflicts();
    const b = setup({});
    b.engine.destroy();
    await b.engine.refreshConflicts();
    b.target.dispatchEvent(new CustomEvent('nr:conflicts-changed', { detail: {} }));
    expect(b.engine.getState().counts.conflict).toBe(0);
  });

  test('an operation parked as `conflict` before #154 stays untouched and holds back its note only', async () => {
    const { engine, store, sends } = setup({
      ops: [op('a.md', { state: 'conflict', currentSha: 'old' }), op('b.md')],
    });
    await engine.start();
    expect(sends.map((s) => s.path)).toEqual(['b.md']);
    expect(store.outbox).toHaveLength(1);
    expect(store.outbox[0]).toMatchObject({ path: 'a.md', state: 'conflict' });
    expect(engine.getState().counts.conflict).toBe(1);
  });

  test('any other 4xx marks the operation failed, keeps it queued, stops that note, and does not retry', async () => {
    const { engine, store, sends, clock } = setup({
      ops: [op('a.md'), op('a.md'), op('b.md')],
      notes: Object.fromEntries([note('a.md'), note('b.md')]),
      send: async (o) => { if (o.path === 'a.md') throw httpError(403); return { sha: 'ok' }; },
    });
    await engine.start();
    expect(store.outbox[0]).toMatchObject({ state: 'failed', lastError: { kind: 'http', status: 403 } });
    expect(sends.map((s) => s.path)).toEqual(['a.md', 'b.md']);
    expect(clock.pending()).toBe(0);
    expect(engine.getState().counts.failed).toBe(1);
  });
});

describe('in-flight recovery and idempotency', () => {
  test('an operation left in flight by a dead run is sent again with the same Idempotency-Key and then removed', async () => {
    const { engine, store, sends } = setup({ ops: [op('a.md', { state: 'inflight', attempts: 1 })] });
    const id = store.outbox[0].opId;
    await engine.start();
    expect(sends).toEqual([expect.objectContaining({ opId: id })]);
    expect(store.outbox).toEqual([]);
  });

  test('a lost response: the first send throws a network error, the retry carries the same key and is accepted as success', async () => {
    const applied = new Set();
    let calls = 0;
    const { engine, store, clock, sends } = setup({
      ops: [op('a.md')],
      send: async (o) => {
        calls += 1;
        applied.add(o.opId); // the server de-duplicates on the key
        if (calls === 1) throw new TypeError('Failed to fetch'); // the answer was lost
        return { sha: 'replayed' };
      },
    });
    await engine.start();
    await clock.advance(5000);
    expect(applied.size).toBe(1);
    expect(sends.map((s) => s.opId)).toEqual([sends[0].opId, sends[0].opId]);
    expect(store.outbox).toEqual([]);
  });
});

describe('pause, resume, stop', () => {
  test('pause ends the run after the current operation; resume continues from the next', async () => {
    let engineRef;
    const { engine, store, sends, events } = setup({
      ops: [op('a.md'), op('b.md')],
      send: async (o) => { if (o.path === 'a.md') engineRef.pause(); return { sha: 'ok' }; },
    });
    engineRef = engine;
    await engine.start();
    expect(sends.map((s) => s.path)).toEqual(['a.md']);
    expect(engine.getState().state).toBe('paused');
    expect(store.outbox).toHaveLength(1);
    expect(events.at(-1).outcome).toBe('paused');
    await engine.start();
    await engine.replayNow(); // a manual replay does not override a pause
    expect(sends).toHaveLength(1);
    await engine.resume();
    expect(sends.map((s) => s.path)).toEqual(['a.md', 'b.md']);
    expect(engine.getState().state).toBe('idle');
  });

  test('stop() ends a run in progress after the operation being sent and schedules nothing', async () => {
    let engineRef;
    const { engine, store, sends, clock } = setup({
      ops: [op('a.md'), op('b.md', { attempts: 1, nextAttemptAt: 1_000_000 + 9000 })],
      send: async () => { engineRef.stop(); return { sha: 'ok' }; },
    });
    engineRef = engine;
    await engine.start();
    expect(sends).toHaveLength(1);
    expect(store.outbox).toHaveLength(1);
    expect(clock.pending()).toBe(0);
    expect(engine.getState().state).toBe('idle');
    await engine.replayNow(); // not halted: later runs work
    expect(sends).toHaveLength(2);
  });

  test('the store cleared during a send: the run stops cleanly and writes nothing', async () => {
    const { engine, store, events } = setup({
      ops: [op('a.md'), op('b.md')],
      send: async () => { store.clearAll(); return { sha: 'ok' }; },
    });
    await engine.start();
    expect(store.outbox).toEqual([]);
    expect(events.at(-1).outcome).toBe('cleared');
    expect(engine.getState()).toMatchObject({ state: 'idle', counts: { total: 0 } });
  });

  test('the operation vanishing before it is marked in flight also stops the run', async () => {
    const store = createMemStore({ ops: [op('a.md')], notes: Object.fromEntries([note('a.md')]) });
    const original = store.listOutbox;
    let first = true;
    store.listOutbox = async () => {
      const r = await original();
      if (!first) store.clearAll();
      first = false;
      return r;
    };
    const { engine, events } = setup({ store });
    await engine.start();
    expect(events.at(-1).outcome).toBe('cleared');
  });

  test('a conflict, failure or retry whose operation has vanished also ends as cleared', async () => {
    for (const err of [httpError(412, { currentSha: 'x' }), httpError(403), httpError(503)]) {
      const { engine, store, events } = setup({ ops: [op('a.md')], send: async () => { store.clearAll(); throw err; } });
      await engine.start();
      expect(events.at(-1).outcome).toBe('cleared');
    }
  });
});

describe('failures of the run itself', () => {
  test('a store error mid-run ends it as failure, keeps state sane and still fires the finished event', async () => {
    const store = createMemStore({ ops: [op('a.md'), op('b.md')], notes: Object.fromEntries([note('a.md'), note('b.md')]) });
    const { engine, events, log: lg } = setup({ store, send: async () => { store.failNext = 'listOutbox'; return { sha: 'ok' }; } });
    await engine.start();
    expect(events.at(-1)).toMatchObject({ outcome: 'failure' });
    expect(engine.getState().state).toBe('idle');
    expect(lg.error).toHaveBeenCalledWith('replay failed', expect.objectContaining({ error: 'Error' }));
  });

  test('opening the store failing is a failure event, not an unhandled rejection', async () => {
    const { engine, events, log: lg } = setup({ getStore: async () => { throw new Error('idb broke'); } });
    await engine.start();
    expect(events).toEqual([{ runId: null, outcome: 'failure', sent: 0 }]);
    expect(lg.error).toHaveBeenCalledWith('replay could not run', expect.any(Object));
  });
});

describe('state, subscription and logging', () => {
  test('state moves idle -> running -> idle, is frozen, and carries counts only', async () => {
    const { engine } = setup({ ops: [op('a.md'), op('b.md')] });
    const seen = [];
    const off = engine.subscribe((s) => seen.push({ state: s.state, leader: s.leader, total: s.counts.total, run: s.runId }));
    expect(engine.getState()).toMatchObject({ state: 'idle', coordination: 'local' });
    await engine.start();
    expect(seen[0]).toMatchObject({ state: 'running', leader: true, total: 2 });
    expect(seen[0].run).toEqual(expect.any(String));
    expect(seen.at(-1)).toMatchObject({ state: 'idle', leader: false, total: 0, run: null });
    const s = engine.getState();
    expect(Object.isFrozen(s)).toBe(true);
    expect(Object.isFrozen(s.counts)).toBe(true);
    expect(Object.keys(s).sort()).toEqual(['coordination', 'counts', 'leader', 'nextAttemptAt', 'runId', 'state']);
    off();
    const n = seen.length;
    await engine.replayNow();
    expect(seen).toHaveLength(n);
  });

  test('a subscriber that throws does not break the engine or the others', async () => {
    const { engine, store, log: lg } = setup({ ops: [op('a.md')] });
    const other = jest.fn();
    engine.subscribe(() => { throw new Error('ui bug'); });
    engine.subscribe(other);
    await engine.start();
    expect(store.outbox).toEqual([]);
    expect(other).toHaveBeenCalled();
    expect(lg.warn).toHaveBeenCalledWith('a state subscriber failed', { error: 'Error' });
  });

  test('every log line of a run carries the run id and never note content, paths or slugs', async () => {
    const secret = 'PRIVATE-NOTE-TEXT';
    const { engine, log: lg } = setup({
      ops: [op('secret-path.md')],
      notes: { 'nb/secret-path.md': { content: secret } },
      send: async () => { throw httpError(412, { currentSha: 'x' }); },
    });
    await engine.start();
    const all = JSON.stringify(['debug', 'info', 'warn', 'error'].map((k) => lg[k].mock.calls));
    expect(all).not.toContain(secret);
    expect(all).not.toContain('secret-path');
    expect(all).not.toContain('"nb"');
    const started = lg.info.mock.calls.find((c) => c[0] === 'replay started')[1];
    const finished = lg.info.mock.calls.find((c) => c[0] === 'replay finished')[1];
    expect(started.run).toBe(finished.run);
    expect(started).toMatchObject({ trigger: 'start', operations: 1 });
    expect(finished).toMatchObject({ outcome: 'drained', conflicts: 1, sent: 0 });
    expect(all).not.toContain('remote text');
  });

  test('destroy stops everything: no more runs, timers or events', async () => {
    const { engine, clock, sends } = setup({ ops: [op('a.md')], send: async () => { throw httpError(503); } });
    await engine.start();
    expect(clock.pending()).toBe(1);
    engine.destroy();
    await clock.advance(10 * 60 * 1000);
    expect(sends).toHaveLength(1);
    await engine.start();
    expect(sends).toHaveLength(1);
  });

  test('a replay started again right after destroy resolves at once', async () => {
    const { engine } = setup();
    engine.destroy();
    await expect(engine.replayNow()).resolves.toBeUndefined();
  });
});

describe('isReplaying and the finished event (#160)', () => {
  test('without locks, isReplaying is this tab; with them it asks the lock manager', async () => {
    let engineRef;
    let during;
    const { engine } = setup({ ops: [op('a.md')], send: async () => { during = await engineRef.isReplaying(); return {}; } });
    engineRef = engine;
    expect(await engine.isReplaying()).toBe(false);
    await engine.start();
    expect(during).toBe(true);
    expect(await engine.isReplaying()).toBe(false);
  });

  test('the finished event fires on success, on pause for sign-in, and on failure, with the outcome', async () => {
    const ok = setup({ ops: [op('a.md')] });
    await ok.engine.start();
    expect(ok.events).toEqual([expect.objectContaining({ outcome: 'drained', sent: 1, runId: expect.any(String) })]);

    const auth = setup({ ops: [op('a.md')], send: async () => { throw Object.assign(new Error(), { authRequired: true }); } });
    await auth.engine.start();
    expect(auth.events).toEqual([expect.objectContaining({ outcome: 'needs-sign-in', sent: 0 })]);

    const bad = setup({ getStore: async () => { throw new Error('x'); } });
    await bad.engine.start();
    expect(bad.events).toEqual([expect.objectContaining({ outcome: 'failure' })]);
  });
});

describe('several tabs', () => {
  function twoTabs({ withLocks = true, ops = [op('a.md'), op('b.md'), op('c.md')], sendFor } = {}) {
    const locks = withLocks ? createFakeLocks() : null;
    const hub = createFakeBus();
    const clock = createClock();
    const store = createMemStore({ ops, notes: Object.fromEntries(ops.map((o) => note(o.path))) });
    const mk = (name, extra = {}) => setup({ store, locks, hub, clock, send: sendFor?.(name), newId: () => `${name}-${Math.random().toString(36).slice(2, 8)}`, ...extra });
    return { locks, hub, clock, store, a: mk('A'), b: mk('B') };
  }

  test('exactly one tab replays; the other observes the run and gets the finished event', async () => {
    const { a, b, store } = twoTabs();
    const bSeen = [];
    b.engine.subscribe((s) => bSeen.push({ state: s.state, total: s.counts.total }));
    await Promise.all([a.engine.start(), b.engine.start()]);
    await flush();
    const sent = [...a.sends, ...b.sends].map((s) => s.opId);
    expect(new Set(sent).size).toBe(3);
    expect(sent).toHaveLength(3); // each operation exactly once
    expect(a.sends).toHaveLength(3); // the tab that asked first held the lock
    expect(b.sends).toHaveLength(0);
    expect(store.outbox).toEqual([]);
    expect(bSeen).toEqual(expect.arrayContaining([{ state: 'running', total: 3 }]));
    expect(b.engine.getState()).toMatchObject({ state: 'idle', counts: { total: 0 }, leader: false });
    expect(a.events[0]).toMatchObject({ outcome: 'drained', sent: 3 });
    expect(b.events.some((e) => e.remote && e.sent === 3)).toBe(true); // the other tab hears about it
  });

  test('the same holds with BroadcastChannel election when Web Locks is missing', async () => {
    const { a, b, store, clock } = twoTabs({ withLocks: false });
    a.engine.start();
    b.engine.start();
    await clock.advance(10000);
    expect([...a.sends, ...b.sends]).toHaveLength(3);
    expect(store.outbox).toEqual([]);
    expect(a.engine.getState().coordination).toBe('election');
  });

  test('while one tab replays, isReplaying is true in the other, and false afterwards', async () => {
    let release;
    const gate = new Promise((r) => { release = r; });
    const { a, b } = twoTabs({ ops: [op('a.md')], sendFor: (n) => async () => { if (n === 'A') await gate; return { sha: 'ok' }; } });
    const run = a.engine.start();
    await flush();
    expect(await b.engine.isReplaying()).toBe(true);
    expect(a.engine.getState().state).toBe('running');
    expect(b.engine.getState().state).toBe('running'); // observed
    release();
    await run;
    await flush();
    expect(await b.engine.isReplaying()).toBe(false);
    expect(b.engine.getState().state).toBe('idle');
  });

  test('the leader closed mid-replay: the other tab takes over, re-sending the in-flight operation with the same key, losing and duplicating nothing', async () => {
    const hang = new Promise(() => {});
    const { a, b, store, locks } = twoTabs({
      sendFor: (name) => async (o) => { if (name === 'A' && o.path === 'b.md') await hang; return { sha: `${name}-ok` }; },
    });
    a.engine.start();
    await flush();
    b.engine.start(); // opened or triggered while A replays: queued behind it
    await flush();
    expect(a.sends.map((s) => s.path)).toEqual(['a.md', 'b.md']);
    expect(store.outbox.map((o) => [o.path, o.state])).toEqual([['b.md', 'inflight'], ['c.md', 'pending']]);
    expect(b.sends).toHaveLength(0);

    locks.crashHolder(LOCK_NAME); // A's tab is closed
    await flush();
    expect(b.sends.map((s) => s.path)).toEqual(['b.md', 'c.md']);
    const inflightId = a.sends[1].opId;
    expect(b.sends[0].opId).toBe(inflightId); // same Idempotency-Key: the server de-duplicates
    expect(store.outbox).toEqual([]);
    const applied = [...new Set([...a.sends, ...b.sends].map((s) => s.opId))];
    expect(applied).toHaveLength(3); // nothing lost
  });

  test('needs-sign-in in one tab halts the other too, and resume() anywhere continues', async () => {
    let signedIn = false;
    const { a, b, store } = twoTabs({
      ops: [op('a.md'), op('b.md')],
      sendFor: () => async (o) => { if (!signedIn && o.path === 'b.md') throw Object.assign(new Error(), { authRequired: true }); return { sha: 'ok' }; },
    });
    await a.engine.start();
    await flush();
    expect(a.engine.getState().state).toBe('needs-sign-in');
    expect(b.engine.getState().state).toBe('needs-sign-in');
    await b.engine.start();
    expect(b.sends).toHaveLength(0);
    signedIn = true;
    await b.engine.resume();
    await flush();
    expect(store.outbox).toEqual([]);
    expect(a.engine.getState().state).toBe('idle');
    expect(b.engine.getState().state).toBe('idle');
  });

  test('pause in one tab pauses the other; resume releases both', async () => {
    const { a, b, store } = twoTabs({ ops: [op('a.md')] });
    a.engine.pause();
    await flush();
    expect(b.engine.getState().state).toBe('paused');
    await b.engine.start();
    expect(b.sends).toHaveLength(0);
    await a.engine.resume();
    await flush();
    expect(store.outbox).toEqual([]);
    expect(b.engine.getState().state).toBe('idle');
  });

  test('messages that are not for this engine, or are malformed, are ignored', async () => {
    const hub = createFakeBus();
    const { engine } = setup({ hub });
    const raw = hub.createChannel('noteroot-sync');
    raw.postMessage(null);
    raw.postMessage('text');
    raw.postMessage({ type: 'sync:state', from: 'x', state: 'running', counts: { total: 'many', pending: 4, bogus: 1 } });
    raw.postMessage({ type: 'sync:control', from: 'x', action: 'dance' });
    raw.postMessage({ type: 'sync:unknown', from: 'x' });
    raw.postMessage({ type: 'sync:state', from: 'x', state: 'idle' });
    await flush();
    expect(engine.getState()).toMatchObject({ state: 'idle', counts: { total: 0, pending: 0 } });
  });

  test('a remote running state is shown with its counts, and cleared by its finish message', async () => {
    const hub = createFakeBus();
    const { engine } = setup({ hub });
    const raw = hub.createChannel('noteroot-sync');
    raw.postMessage({ type: 'sync:state', from: 'x', state: 'running', counts: { total: 5, pending: 4, conflict: 1 } });
    await flush();
    expect(engine.getState()).toMatchObject({ state: 'running', leader: false, counts: { total: 5, pending: 4, conflict: 1 } });
    raw.postMessage({ type: 'sync:finished', from: 'x' });
    await flush();
    expect(engine.getState().state).toBe('idle');
  });
});

describe('several tabs, edge cases', () => {
  test('a tab queued behind a run that ends in needs-sign-in does not start its own run', async () => {
    const locks = createFakeLocks();
    const hub = createFakeBus();
    const clock = createClock();
    const ops = [op('a.md')];
    const store = createMemStore({ ops, notes: Object.fromEntries(ops.map((o) => note(o.path))) });
    let release;
    const gate = new Promise((r) => { release = r; });
    const a = setup({ store, locks, hub, clock, send: async () => { await gate; throw Object.assign(new Error(), { authRequired: true }); } });
    const b = setup({ store, locks, hub, clock });
    a.engine.start();
    await flush();
    b.engine.start();
    await flush();
    release();
    await flush();
    expect(b.sends).toHaveLength(0);
    expect(b.events.at(-1)).toMatchObject({ outcome: 'needs-sign-in', sent: 0 });
    expect(store.outbox).toHaveLength(1);
  });

  test('a tab destroyed while queued for the lock ends without running, and closes its channel', async () => {
    const locks = createFakeLocks();
    const hub = createFakeBus();
    const clock = createClock();
    const ops = [op('a.md')];
    const store = createMemStore({ ops, notes: Object.fromEntries(ops.map((o) => note(o.path))) });
    const a = setup({ store, locks, hub, clock, send: () => new Promise(() => {}) });
    const b = setup({ store, locks, hub, clock });
    a.engine.start();
    await flush();
    const queued = b.engine.start();
    await flush();
    b.engine.destroy();
    await queued;
    expect(b.sends).toHaveLength(0);
    expect(b.events).toEqual([]);
    a.engine.destroy();
  });

  test('election mode: destroying the engines stops their coordination', async () => {
    const hub = createFakeBus();
    const clock = createClock();
    const t = setup({ hub, clock });
    const run = t.engine.start();
    await clock.advance(1000);
    await run;
    t.engine.destroy();
    await clock.advance(10000);
    expect(clock.pending()).toBe(0);
  });

  test('a remote tab that resumed (its state is running) lifts our needs-sign-in', async () => {
    const hub = createFakeBus();
    const { engine } = setup({ hub });
    const raw = hub.createChannel('noteroot-sync');
    raw.postMessage({ type: 'sync:state', from: 'x', state: 'needs-sign-in' });
    await flush();
    expect(engine.getState().state).toBe('needs-sign-in');
    raw.postMessage({ type: 'sync:state', from: 'x', state: 'running', counts: { total: 1, pending: 1 } });
    await flush();
    expect(engine.getState().state).toBe('running');
    raw.postMessage({ type: 'sync:state', from: 'x', state: 'idle' });
    await flush();
    expect(engine.getState().state).toBe('idle');
  });
});

describe('defaults', () => {
  afterEach(() => { delete globalThis.fetch; jest.restoreAllMocks(); });

  test('built with only a store getter it replays through notes-api with the Idempotency-Key and If-Match', async () => {
    jest.spyOn(console, 'info').mockImplementation(() => {});
    const store = createMemStore({ ops: [{ opId: 'op-default', path: 'a.md', baseSha: 'base1' }], notes: Object.fromEntries([note('a.md', 'body')]) });
    globalThis.fetch = jest.fn(async () => ({
      ok: true, status: 200, redirected: false, headers: { get: () => 'application/json' }, json: async () => ({ sha: 'fromserver' }),
    }));
    const engine = createSyncEngine({ getStore: async () => store });
    await engine.start();
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    const [url, init] = globalThis.fetch.mock.calls[0];
    expect(url).toBe('/n/nb/note?path=a.md');
    expect(init).toMatchObject({ method: 'PUT', body: 'body', redirect: 'manual' });
    expect(init.headers).toMatchObject({ 'If-Match': '"base1"', 'Idempotency-Key': 'op-default', 'Content-Type': 'text/markdown; charset=utf-8' });
    expect(store.outbox).toEqual([]);
    expect(engine.getState().state).toBe('idle');
    engine.destroy();
  });

  test('the default logger writes to the console under [sync]', async () => {
    const spies = ['debug', 'info', 'warn', 'error'].map((k) => jest.spyOn(console, k).mockImplementation(() => {}));
    try {
      const store = createMemStore({ ops: [op('a.md')], notes: Object.fromEntries([note('a.md')]) });
      globalThis.fetch = jest.fn(async () => ({ ok: false, status: 403, redirected: false, headers: { get: () => 'application/json' }, json: async () => ({ error: 'no' }) }));
      const engine = createSyncEngine({ getStore: async () => store });
      await engine.start();
      await createSyncEngine({ getStore: async () => null }).start(); // debug line
      await engine.stop();
      expect(console.info).toHaveBeenCalledWith('[sync]', 'replay started', expect.any(Object));
      expect(console.error).toHaveBeenCalledWith('[sync]', expect.any(String), expect.any(Object));
      expect(console.debug).toHaveBeenCalledWith('[sync]', expect.any(String), expect.any(Object));
      engine.destroy();
    } finally {
      spies.forEach((s) => s.mockRestore());
    }
  });

  test('the real BroadcastChannel is used when the browser has one, and closed on destroy', async () => {
    const made = [];
    globalThis.BroadcastChannel = class {
      constructor(name) { this.name = name; this.closed = false; this.posted = []; made.push(this); }
      postMessage(m) { this.posted.push(m); }
      close() { this.closed = true; }
    };
    try {
      const engine = createSyncEngine({ getStore: async () => null });
      expect(made).toHaveLength(1);
      expect(made[0].name).toBe('noteroot-sync');
      engine.destroy();
      expect(made[0].closed).toBe(true);
      expect(made[0].onmessage).toBeNull();
    } finally {
      delete globalThis.BroadcastChannel;
    }
  });

  test('the default logger covers warn too', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const info = jest.spyOn(console, 'info').mockImplementation(() => {});
    try {
      const store = createMemStore({ ops: [op('a.md')], notes: Object.fromEntries([note('a.md')]) });
      globalThis.fetch = jest.fn(async () => ({ ok: false, status: 503, redirected: false, headers: { get: () => '' }, json: async () => ({}) }));
      const engine = createSyncEngine({ getStore: async () => store });
      await engine.start();
      expect(warn).toHaveBeenCalledWith('[sync]', 'replay will retry', expect.any(Object));
      engine.destroy();
    } finally {
      warn.mockRestore();
      info.mockRestore();
    }
  });
});

describe('a key that was used for other text (#153 QA-1.1)', () => {
  const keyReused = () => httpError(422, { message: 'Idempotency-Key was already used for a different request' });

  test('classified on its own, other 422s stay plain failures', () => {
    expect(classifyFailure(keyReused())).toBe('key-reused');
    expect(classifyFailure(httpError(422, { message: 'invalid path' }))).toBe('failed');
  });

  test('the operation takes a new key once and goes again at once; the base sha is unchanged', async () => {
    const { engine, store, sends } = setup({
      ops: [op('a.md')],
      send: async (o) => { if (sends.length === 1) throw keyReused(); return { sha: 'ok' }; },
    });
    const first = store.outbox[0].opId;
    await engine.start();
    expect(sends).toHaveLength(2);
    expect(sends[1].opId).not.toBe(first);
    expect(sends[1].baseSha).toBe('s0');
    expect(store.outbox).toEqual([]);
  });

  test('after a rotation that lands as a 412 the note waits for a decision: a conflict, never a failure', async () => {
    const { engine, store } = setup({
      ops: [op('a.md')],
      send: async (o, c) => { if (!store.rotated) { store.rotated = true; throw keyReused(); } throw httpError(412, { currentSha: 'landed' }); },
    });
    await engine.start();
    expect(store.outbox).toEqual([]);
    expect(store.conflicts[0]).toMatchObject({ kind: 'edit-edit', localText: 'text of a.md' });
  });

  test('a second 422 for the rotated key is a failure, so nothing loops', async () => {
    const { engine, store, sends } = setup({ ops: [op('a.md')], send: async () => { throw keyReused(); } });
    await engine.start();
    expect(sends).toHaveLength(2);
    expect(store.outbox[0]).toMatchObject({ state: 'failed', lastError: { kind: 'http', status: 422 } });
  });
});

describe('stop() and restart() (#153 QA-1.2, QA-1.7)', () => {
  test('stop() resolves once the run has ended, and a send that has not left yet does not leave', async () => {
    let engineRef;
    const store = createMemStore({ ops: [op('a.md'), op('b.md')], notes: Object.fromEntries([note('a.md'), note('b.md')]) });
    const original = store.getNote;
    let first = true;
    store.getNote = async (...a) => { // stop() arrives while the operation is being prepared
      if (first) { first = false; engineRef.stop(); }
      return original(...a);
    };
    const { engine, sends, events } = setup({ store });
    engineRef = engine;
    await engine.start();
    expect(sends).toHaveLength(0);
    expect(store.outbox.map((o) => o.state)).toEqual(['pending', 'pending']);
    expect(events.at(-1).outcome).toBe('stopped');
  });

  test('stop() waits for the run in progress', async () => {
    let release;
    const gate = new Promise((r) => { release = r; });
    const { engine, store } = setup({ ops: [op('a.md')], send: async () => { await gate; return { sha: 'x' }; } });
    const run = engine.start();
    await flush();
    let stopped = false;
    const waiting = engine.stop().then(() => { stopped = true; });
    await flush();
    expect(stopped).toBe(false);
    release();
    await waiting;
    await run;
    expect(stopped).toBe(true);
    expect(store.outbox).toEqual([]);
    await expect(engine.stop()).resolves.toBeUndefined(); // nothing running
  });

  test('after clearing one notebook, restart() sends the other notebook\'s queued edits without any connectivity event', async () => {
    let engineRef;
    const ops = [op('a.md', { slug: 'locked' }), op('b.md', { slug: 'other' })];
    const store = createMemStore({ ops, notes: { 'locked/a.md': { content: 'a' }, 'other/b.md': { content: 'b' } } });
    const { engine, sends } = setup({ store, send: async (o) => { if (o.slug === 'locked') engineRef.stop(); return { sha: 'ok' }; } });
    engineRef = engine;
    await engine.start(); // the run is stopped while a send of the locked notebook is out
    // the app clears that notebook, then restarts
    store.outbox.splice(0, store.outbox.length, ...store.outbox.filter((o) => o.slug !== 'locked'));
    expect(store.outbox.map((o) => o.slug)).toEqual(['other']);
    await engine.restart();
    expect(sends.map((s) => s.path)).toEqual(['a.md', 'b.md']);
    expect(store.outbox).toEqual([]);
  });
});

describe('the account the edits belong to (#153 QA-1.3)', () => {
  test('the first identity is recorded and the same user replays', async () => {
    const { engine, store, sends } = setup({ ops: [op('a.md')], getIdentity: async () => 'alice' });
    await engine.start();
    expect(store.owner).toBe('alice');
    expect(sends).toHaveLength(1);
  });

  test('another user: nothing is sent, the outbox is untouched, state account-mismatch, the finished event fires', async () => {
    const { engine, store, sends, events, log: lg } = setup({ ops: [op('a.md'), op('b.md')], getIdentity: async () => 'bob' });
    store.owner = 'alice';
    const seen = [];
    engine.subscribe((s) => seen.push(s.state));
    await engine.start();
    expect(sends).toHaveLength(0);
    expect(store.outbox.map((o) => [o.state, o.attempts])).toEqual([['pending', 0], ['pending', 0]]);
    expect(engine.getState()).toMatchObject({ state: 'account-mismatch', counts: { total: 2 } });
    expect(seen).toContain('account-mismatch');
    expect(events).toEqual([{ runId: null, outcome: 'account-mismatch', sent: 0 }]);
    expect(store.owner).toBe('alice');
    expect(JSON.stringify(lg.warn.mock.calls)).not.toContain('alice');
    await engine.start();
    await engine.replayNow();
    expect(sends).toHaveLength(0); // no trigger sends under another account
  });

  test('resuming from needs-sign-in checks the owner too: signing in as someone else sends nothing', async () => {
    let user = 'alice';
    let wall = true;
    const { engine, store, sends } = setup({
      ops: [op('a.md')],
      getIdentity: async () => user,
      send: async () => { if (wall) throw Object.assign(new Error(), { authRequired: true }); return { sha: 'ok' }; },
    });
    await engine.start();
    expect(engine.getState().state).toBe('needs-sign-in');
    user = 'bob';
    wall = false;
    await engine.resume();
    expect(engine.getState().state).toBe('account-mismatch');
    expect(sends).toHaveLength(1); // only alice's own attempt
    expect(store.outbox).toHaveLength(1);
  });

  test('the owner signing in again is accepted; a user without a name (no accounts, signed out) is not checked', async () => {
    let user = null;
    const { engine, store, sends } = setup({ ops: [op('a.md'), op('b.md')], getIdentity: async () => user, send: async () => ({ sha: 'x' }) });
    store.owner = 'alice';
    await engine.start();
    expect(sends).toHaveLength(2);
    store.outbox.push({ seq: 70, opId: 'late', type: 'update', slug: 'nb', path: 'z.md', state: 'pending', attempts: 0, nextAttemptAt: 0 });
    store.copies.set('nb/z.md', { content: 'z' });
    user = 'alice';
    await engine.replayNow();
    expect(sends).toHaveLength(3);
  });

  test('discarding (the app clears the store and resumes) lets the new user in with a fresh owner', async () => {
    const { engine, store, sends } = setup({ ops: [op('a.md')], getIdentity: async () => 'bob' });
    store.owner = 'alice';
    await engine.start();
    expect(engine.getState().state).toBe('account-mismatch');
    store.clearAll();
    store.owner = null;
    await engine.resume();
    expect(engine.getState().state).toBe('idle');
    expect(sends).toHaveLength(0);
    await engine.claimOwner();
    expect(store.owner).toBe('bob');
  });

  test('an identity that cannot be read sends nothing and keeps the operations (QA-2.2)', async () => {
    const { engine, sends, events, store } = setup({ ops: [op('a.md')], getIdentity: async () => { throw new Error('session unknown'); } });
    await engine.start();
    expect(sends).toHaveLength(0);
    expect(store.outbox).toHaveLength(1);
    expect(events.at(-1).outcome).toBe('identity-unknown');
  });

  test('another tab learning of the mismatch halts this one too', async () => {
    const hub = createFakeBus();
    const { engine } = setup({ hub });
    const raw = hub.createChannel('noteroot-sync');
    raw.postMessage({ type: 'sync:state', from: 'x', state: 'account-mismatch', counts: { total: 1, pending: 1 } });
    await flush();
    expect(engine.getState()).toMatchObject({ state: 'account-mismatch', counts: { total: 1 } });
  });

  test('claimOwner records the account once, keeps an existing owner, and never throws', async () => {
    const a = setup({ getIdentity: async () => 'alice' });
    await a.engine.claimOwner();
    expect(a.store.owner).toBe('alice');
    const b = setup({ getIdentity: async () => 'bob' });
    b.store.owner = 'alice';
    await b.engine.claimOwner();
    expect(b.store.owner).toBe('bob'); // alice left nothing unsynced: the account follows the user
    const held = setup({ ops: [op('a.md')], getIdentity: async () => 'bob' });
    held.store.owner = 'alice';
    await held.engine.claimOwner();
    expect(held.store.owner).toBe('alice'); // unsynced work of alice: not replaced
    const none = setup({ getIdentity: async () => null });
    await none.engine.claimOwner();
    expect(none.store.owner).toBeNull();
    const noStore = setup({ getStore: async () => null, getIdentity: async () => 'x' });
    await expect(noStore.engine.claimOwner()).resolves.toBeUndefined();
    const broken = setup({ getIdentity: async () => { throw new Error('no session'); } });
    await expect(broken.engine.claimOwner()).resolves.toBeUndefined();
    expect(broken.log.warn).toHaveBeenCalledWith('could not record the account of the local data', { error: 'Error' });
  });
});

describe('stop() when the run itself fails', () => {
  test('still resolves', async () => {
    let fail;
    const gate = new Promise((_r, rej) => { fail = rej; });
    const { engine } = setup({ getStore: () => gate });
    const run = engine.start();
    await flush();
    const stopped = engine.stop();
    fail(new Error('store broke'));
    await expect(stopped).resolves.toBeUndefined();
    await run;
  });
});

describe('the owner follows the account (#153 QA-2.1)', () => {
  test('another owner without unsynced work is replaced and the edits then go out as the new user', async () => {
    const { engine, store, sends } = setup({ getIdentity: async () => 'bob' });
    store.owner = 'alice';
    store.copies.set('nb/clean.md', { content: 'alice clean' });
    store.outbox.push({ seq: 80, opId: 'b-edit', type: 'update', slug: 'nb', path: 'z.md', state: 'pending', attempts: 0, nextAttemptAt: 0 });
    store.owner = 'bob'; // queueUpdate's guard re-claimed it for bob before the edit was queued
    store.copies.set('nb/z.md', { content: 'bob edit' });
    await engine.start();
    expect(sends.map((x) => x.opId)).toEqual(['b-edit']);
    expect(store.owner).toBe('bob');
  });

  test('an empty run replaces a stale owner and drops the old account\'s clean copies', async () => {
    const { engine, store } = setup({ getIdentity: async () => 'bob' });
    store.owner = 'alice';
    store.copies.set('nb/clean.md', { content: 'alice clean' });
    await engine.start();
    expect(store.owner).toBe('bob');
    expect(store.copies.size).toBe(0);
    expect(engine.getState().state).toBe('idle');
  });

  test('an empty run with an unreadable session is quiet: no retry, no event of trouble', async () => {
    const { engine, clock, events } = setup({ getIdentity: async () => { throw new Error('x'); } });
    await engine.start();
    expect(clock.pending()).toBe(0);
    expect(events.at(-1).outcome).toBe('empty');
  });
});

describe('an unreadable session parks the run (#153 QA-2.2)', () => {
  test('one failed session call while online is retried after the backoff, then everything is sent', async () => {
    let calls = 0;
    const { engine, store, sends, clock, events } = setup({
      ops: [op('a.md'), op('b.md')],
      getIdentity: async () => { calls += 1; if (calls === 1) throw new Error('503'); return 'alice'; },
    });
    const t0 = clock.now();
    await engine.start();
    expect(sends).toHaveLength(0);
    expect(store.outbox).toHaveLength(2);
    expect(events.at(-1).outcome).toBe('identity-unknown');
    expect(engine.getState()).toMatchObject({ state: 'idle', nextAttemptAt: t0 + 1000, counts: { total: 2 } });
    await clock.advance(999);
    expect(sends).toHaveLength(0);
    await clock.advance(1);
    expect(sends).toHaveLength(2);
    expect(store.outbox).toEqual([]);
    expect(engine.getState().nextAttemptAt).toBeNull();
  });

  test('the next online event retries at once, and repeated failures back off further', async () => {
    let ok = false;
    const { engine, store, sends, net, clock } = setup({
      ops: [op('a.md')],
      getIdentity: async () => { if (!ok) throw new Error('down'); return 'alice'; },
    });
    await engine.start();
    await clock.advance(1000);
    expect(engine.getState().nextAttemptAt).toBe(clock.now() + 2000); // second failure: longer wait
    ok = true;
    net.set(false);
    net.set(true); // the online trigger does not wait for the timer
    await flush();
    expect(sends).toHaveLength(1);
    expect(store.outbox).toEqual([]);
    expect(clock.pending()).toBe(0); // the timer was cancelled by the success
  });

  test('a session that stays unreadable never sends and never drops; stop() and destroy() cancel the timer', async () => {
    const { engine, store, sends, clock } = setup({ ops: [op('a.md')], getIdentity: async () => { throw new Error('down'); } });
    await engine.start();
    await clock.advance(60000);
    expect(sends).toHaveLength(0);
    expect(store.outbox).toHaveLength(1);
    await engine.stop();
    expect(clock.pending()).toBe(0);
    await engine.start();
    expect(clock.pending()).toBe(1);
    engine.destroy();
    expect(clock.pending()).toBe(0);
  });
});

describe('the previous account\'s other local data (#153 QA-3.1)', () => {
  test('a replaced store tells the app once, per run and at store open; same, claimed and foreign do not', async () => {
    const replaced = jest.fn(async () => {});
    const a = setup({ getIdentity: async () => 'bob', onAccountReplaced: replaced });
    a.store.owner = 'alice';
    await a.engine.start();
    expect(replaced).toHaveBeenCalledTimes(1);
    await a.engine.replayNow(); // same owner now
    expect(replaced).toHaveBeenCalledTimes(1);

    const b = setup({ getIdentity: async () => 'bob', onAccountReplaced: replaced });
    b.store.owner = 'alice';
    await b.engine.claimOwner();
    expect(replaced).toHaveBeenCalledTimes(2);

    const c = setup({ getIdentity: async () => 'bob', onAccountReplaced: replaced });
    await c.engine.claimOwner(); // claimed
    const d = setup({ ops: [op('a.md')], getIdentity: async () => 'bob', onAccountReplaced: replaced });
    d.store.owner = 'alice';
    await d.engine.start(); // foreign
    expect(replaced).toHaveBeenCalledTimes(2);
  });

  test('the hook runs before anything is sent as the new account', async () => {
    const order = [];
    const { engine, store } = setup({
      getIdentity: async () => 'bob',
      onAccountReplaced: async () => { order.push('cache cleared'); },
      send: async () => { order.push('sent'); return { sha: 'x' }; },
    });
    store.owner = 'alice';
    store.outbox.push({ seq: 90, opId: 'k', type: 'update', slug: 'nb', path: 'z.md', state: 'pending', attempts: 0, nextAttemptAt: 0 });
    store.copies.set('nb/z.md', { content: 'z' });
    store.owner = 'alice';
    store.claimAccount = async (u) => { store.owner = u; return 'replaced'; }; // the old account held nothing; the new one's edit is queued
    await engine.start();
    expect(order).toEqual(['cache cleared', 'sent']);
  });
});
