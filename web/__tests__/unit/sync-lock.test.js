/**
 * Which tab may replay the outbox (#153): Web Locks, BroadcastChannel
 * election and the local fallback.
 */
import { jest } from '@jest/globals';
import {
  createRunLock, LOCK_NAME, BEAT_MS, TTL_MS, CLAIM_WAIT_MS,
} from '../../lib/sync-lock.js';
import { createClock, createFakeLocks, createFakeBus, flush } from '../mocks/fake-tabs.js';

function busOf(channel, id) {
  const handlers = new Set();
  channel.onmessage = (ev) => handlers.forEach((h) => h(ev.data));
  return { post: (m) => channel.postMessage(m), subscribe: (cb) => { handlers.add(cb); return () => handlers.delete(cb); }, id };
}

describe('web-locks mode', () => {
  test('runs fn holding the lock, and the lock is visible to any tab until fn ends', async () => {
    const locks = createFakeLocks();
    const a = createRunLock({ locks, id: 'a' });
    const b = createRunLock({ locks, id: 'b' });
    expect(a.mode).toBe('web-locks');
    let release;
    const gate = new Promise((r) => { release = r; });
    const run = a.runExclusive(async () => { await gate; return 7; });
    await flush();
    expect(locks.heldNames()).toEqual([LOCK_NAME]);
    expect(await b.isHeld()).toBe(true);
    release();
    await expect(run).resolves.toEqual({ ran: true, value: 7 });
    expect(await b.isHeld()).toBe(false);
  });

  test('a second tab queues behind the first and runs after it (no steal)', async () => {
    const locks = createFakeLocks();
    const a = createRunLock({ locks, id: 'a' });
    const b = createRunLock({ locks, id: 'b' });
    const order = [];
    let release;
    const gate = new Promise((r) => { release = r; });
    const ra = a.runExclusive(async () => { order.push('a:start'); await gate; order.push('a:end'); });
    await flush();
    const rb = b.runExclusive(async () => { order.push('b'); });
    await flush();
    expect(order).toEqual(['a:start']);
    release();
    await Promise.all([ra, rb]);
    expect(order).toEqual(['a:start', 'a:end', 'b']);
  });

  test('the next waiting tab takes over when the holder vanishes', async () => {
    const locks = createFakeLocks();
    const a = createRunLock({ locks, id: 'a' });
    const b = createRunLock({ locks, id: 'b' });
    a.runExclusive(() => new Promise(() => {})); // never ends: the tab is gone
    await flush();
    const rb = b.runExclusive(async () => 'took over');
    await flush();
    locks.crashHolder(LOCK_NAME);
    await expect(rb).resolves.toEqual({ ran: true, value: 'took over' });
  });

  test('isHeld falls back to this tab when the lock manager cannot be asked', async () => {
    const locks = { request: (n, o, cb) => cb(), query: async () => { throw new Error('nope'); } };
    const a = createRunLock({ locks, id: 'a' });
    expect(await a.isHeld()).toBe(false);
    let during;
    await a.runExclusive(async () => { during = await a.isHeld(); });
    expect(during).toBe(true);
  });

  test('isHeld tolerates a query answer without a held list', async () => {
    const a = createRunLock({ locks: { request: (n, o, cb) => cb(), query: async () => ({}) }, id: 'a' });
    expect(await a.isHeld()).toBe(false);
  });

  test('destroy stops waiting for the lock; later calls resolve as not run', async () => {
    const locks = createFakeLocks();
    const a = createRunLock({ locks, id: 'a' });
    const b = createRunLock({ locks, id: 'b' });
    a.runExclusive(() => new Promise(() => {}));
    await flush();
    const rb = b.runExclusive(async () => 'never');
    await flush();
    b.destroy();
    await expect(rb).resolves.toEqual({ ran: false, reason: 'aborted' });
    await expect(b.runExclusive(async () => 1)).resolves.toEqual({ ran: false, reason: 'aborted' });
  });

  test('a failing fn rejects, releases the lock, and other errors pass through', async () => {
    const locks = createFakeLocks();
    const a = createRunLock({ locks, id: 'a' });
    await expect(a.runExclusive(async () => { throw new Error('boom'); })).rejects.toThrow('boom');
    expect(locks.heldNames()).toEqual([]);
    const broken = createRunLock({ locks: { request: async () => { throw new TypeError('not allowed'); }, query: async () => ({}) }, id: 'x' });
    await expect(broken.runExclusive(async () => 1)).rejects.toThrow('not allowed');
  });
});

describe('local mode (no Web Locks, no channel)', () => {
  test('runs of one tab are serialised, and isHeld is this tab', async () => {
    const a = createRunLock({ id: 'a' });
    expect(a.mode).toBe('local');
    const order = [];
    let release;
    const gate = new Promise((r) => { release = r; });
    const r1 = a.runExclusive(async () => { order.push(1); await gate; order.push(2); });
    const r2 = a.runExclusive(async () => { order.push(3); return 'x'; });
    await flush();
    expect(order).toEqual([1]);
    expect(await a.isHeld()).toBe(true);
    release();
    await r1;
    await expect(r2).resolves.toEqual({ ran: true, value: 'x' });
    expect(order).toEqual([1, 2, 3]);
    expect(await a.isHeld()).toBe(false);
  });

  test('a run queued before destroy does not start', async () => {
    const a = createRunLock({ id: 'a' });
    let release;
    const gate = new Promise((r) => { release = r; });
    a.runExclusive(() => gate);
    const queued = a.runExclusive(async () => 'late');
    a.destroy();
    release();
    await expect(queued).resolves.toEqual({ ran: false, reason: 'aborted' });
  });
});

describe('election mode (BroadcastChannel only)', () => {
  function tabs(n, { randoms = [] } = {}) {
    const clock = createClock();
    const hub = createFakeBus();
    const out = [];
    for (let i = 0; i < n; i += 1) {
      const id = `tab${i}`;
      const bus = busOf(hub.createChannel('c'), id);
      const rnd = randoms[i];
      out.push({
        id,
        channel: bus,
        lock: createRunLock({ bus, id, now: clock.now, setTimer: clock.setTimer, random: rnd === undefined ? () => (i + 1) / 10 : () => rnd }),
      });
    }
    return { clock, hub, tabs: out };
  }

  test('an uncontested tab claims, waits the claim window, then leads and releases', async () => {
    const { clock, tabs: [a] } = tabs(1);
    expect(a.lock.mode).toBe('election');
    const fn = jest.fn(async () => 'done');
    const run = a.lock.runExclusive(fn);
    await clock.advance(CLAIM_WAIT_MS - 1);
    expect(fn).not.toHaveBeenCalled();
    await clock.advance(1);
    await expect(run).resolves.toEqual({ ran: true, value: 'done' });
    expect(await a.lock.isHeld()).toBe(false);
  });

  test('two tabs claiming together: the lower rank leads, the other waits for its release', async () => {
    const { clock, tabs: [a, b] } = tabs(2); // ranks 0.1 and 0.2
    const order = [];
    let release;
    const gate = new Promise((r) => { release = r; });
    const ra = a.lock.runExclusive(async () => { order.push('a:start'); await gate; order.push('a:end'); });
    const rb = b.lock.runExclusive(async () => { order.push('b'); });
    await clock.advance(CLAIM_WAIT_MS + 10);
    expect(order).toEqual(['a:start']);
    expect(await b.lock.isHeld()).toBe(true); // seen through the leader's heartbeat
    await clock.advance(BEAT_MS * 2);
    expect(order).toEqual(['a:start']);
    release();
    await clock.advance(CLAIM_WAIT_MS * 4);
    await Promise.all([ra, rb]);
    expect(order).toEqual(['a:start', 'a:end', 'b']);
  });

  test('equal ranks are decided by the tab id', async () => {
    const { clock, tabs: [a, b] } = tabs(2, { randoms: [0.5, 0.5] });
    const order = [];
    const ra = a.lock.runExclusive(async () => { order.push('a'); });
    const rb = b.lock.runExclusive(async () => { order.push('b'); });
    await clock.advance(CLAIM_WAIT_MS * 6);
    await Promise.all([ra, rb]);
    expect(order[0]).toBe('a'); // tab0 < tab1
  });

  test('a tab that starts while another leads waits for its release, then leads', async () => {
    const { clock, tabs: [a, b] } = tabs(2);
    let release;
    const gate = new Promise((r) => { release = r; });
    const ra = a.lock.runExclusive(() => gate);
    await clock.advance(CLAIM_WAIT_MS + 10);
    const fnB = jest.fn(async () => 'b');
    const rb = b.lock.runExclusive(fnB);
    await clock.advance(CLAIM_WAIT_MS * 2);
    expect(fnB).not.toHaveBeenCalled();
    release();
    await ra;
    await clock.advance(CLAIM_WAIT_MS + 10);
    await expect(rb).resolves.toEqual({ ran: true, value: 'b' });
  });

  test('a claim answered by the leader makes the claimant back off', async () => {
    const { clock, tabs: [a, b] } = tabs(2);
    let release;
    const gate = new Promise((r) => { release = r; });
    const ra = a.lock.runExclusive(() => gate);
    await clock.advance(CLAIM_WAIT_MS + 10);
    const fnB = jest.fn(async () => 'b');
    b.lock.runExclusive(fnB);
    await clock.advance(CLAIM_WAIT_MS * 3);
    expect(fnB).not.toHaveBeenCalled();
    release();
    await ra;
  });

  test('destroy ends the waiting loop; a tab that lost the election keeps waiting', async () => {
    const { clock, tabs: [a, b] } = tabs(2);
    a.lock.runExclusive(() => new Promise(() => {}));
    await clock.advance(CLAIM_WAIT_MS + 10);
    const rb = b.lock.runExclusive(async () => 'b');
    await clock.advance(CLAIM_WAIT_MS * 2);
    b.lock.destroy();
    await clock.advance(CLAIM_WAIT_MS * 2);
    await expect(rb).resolves.toEqual({ ran: false, reason: 'aborted' });
  });

  test('destroy during the claim window aborts too', async () => {
    const { clock, tabs: [a] } = tabs(1);
    const run = a.lock.runExclusive(async () => 'x');
    await flush();
    a.lock.destroy();
    await clock.advance(CLAIM_WAIT_MS + 1);
    await expect(run).resolves.toEqual({ ran: false, reason: 'aborted' });
  });

  test('malformed or own messages are ignored', async () => {
    const { clock, tabs: [a] } = tabs(1);
    const handlers = [];
    const bus = { post: () => {}, subscribe: (cb) => { handlers.push(cb); return () => {}; } };
    const lock = createRunLock({ bus, id: 'solo', now: clock.now, setTimer: clock.setTimer, random: () => 0.3 });
    handlers[0](null);
    handlers[0]({ type: 'lock:beat', from: 'solo' });
    handlers[0]({ type: 'lock:release', from: 'someone-else' }); // not the leader: nothing to clear
    handlers[0]({ type: 'other', from: 'x' });
    handlers[0]({ type: 'lock:claim', from: 'x', rank: 0.5 }); // not leading: no answer
    expect(await lock.isHeld()).toBe(false);
    expect(a.lock.mode).toBe('election');
  });
});

describe('election: answering claims', () => {
  test('a leader answers a claim with a heartbeat; a failing local run does not wedge the queue', async () => {
    const clock = createClock();
    const handlers = [];
    const posted = [];
    const bus = { post: (m) => posted.push(m), subscribe: (cb) => { handlers.push(cb); return () => {}; } };
    const lock = createRunLock({ bus, id: 'lead', now: clock.now, setTimer: clock.setTimer, random: () => 0.1 });
    lock.runExclusive(() => new Promise(() => {}));
    await clock.advance(CLAIM_WAIT_MS + 1);
    posted.length = 0;
    handlers[0]({ type: 'lock:claim', from: 'late', rank: 0.01 });
    expect(posted).toEqual([{ type: 'lock:beat', from: 'lead' }]);

    const local = createRunLock({ id: 'solo' });
    await expect(local.runExclusive(async () => { throw new Error('x'); })).rejects.toThrow('x');
    await expect(local.runExclusive(async () => 'after')).resolves.toEqual({ ran: true, value: 'after' });
  });
});

describe('election: a dead leader', () => {
  test('is replaced once its heartbeat stops for TTL_MS', async () => {
    const clock = createClock();
    const hub = createFakeBus();
    const chB = hub.createChannel('c');
    // B is created with its own timer source, so freezing A's timers models A's death.
    const clockA = createClock(clock.now());
    const chDead = hub.createChannel('c');
    const dead = createRunLock({ bus: busOf(chDead), id: 'dead', now: clock.now, setTimer: clockA.setTimer, random: () => 0.05 });
    const b = createRunLock({ bus: busOf(chB), id: 'b', now: clock.now, setTimer: clock.setTimer, random: () => 0.9 });
    dead.runExclusive(() => new Promise(() => {}));
    await clockA.advance(CLAIM_WAIT_MS + 1); // the dead tab claims and leads: first beat is sent
    await clock.advance(CLAIM_WAIT_MS + 1);
    hub.silence(chDead); // the tab is gone: no more beats, no answers
    const fnB = jest.fn(async () => 'b');
    const rb = b.runExclusive(fnB);
    await clock.advance(TTL_MS - 1000); // beats stopped (clockA never advances again)
    expect(fnB).not.toHaveBeenCalled();
    await clock.advance(TTL_MS + CLAIM_WAIT_MS * 2);
    await expect(rb).resolves.toEqual({ ran: true, value: 'b' });
  });
});

describe('defaults', () => {
  test('real timers, clock and random are used when none are injected', async () => {
    jest.useFakeTimers();
    try {
      const hub = createFakeBus();
      const mk = (id) => createRunLock({ bus: busOf(hub.createChannel('c')), id });
      const a = mk('a');
      const b = mk('b');
      const order = [];
      const ra = a.runExclusive(async () => { order.push('a'); });
      const rb = b.runExclusive(async () => { order.push('b'); });
      await jest.advanceTimersByTimeAsync(CLAIM_WAIT_MS * 8);
      await Promise.all([ra, rb]);
      expect(order.sort()).toEqual(['a', 'b']);
    } finally {
      jest.useRealTimers();
    }
  });
});
