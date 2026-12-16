/**
 * Which tab may replay the outbox (#153, ADR 0009 "Tab safety").
 *
 * Exactly one tab drains the outbox at a time. The lock is an efficiency
 * measure, not the correctness guarantee: every operation carries an
 * Idempotency-Key and is removed only after the server answered, so a
 * double delivery (a leader dying mid-request, an election race) is
 * harmless.
 *
 * Three modes, chosen once:
 *
 * - `web-locks`: `navigator.locks.request(LOCK_NAME, ...)`. The request
 *   *queues* behind the tab that drains (no `ifAvailable`, no `steal`):
 *   when that tab finishes or dies the browser grants the lock to the next
 *   waiting tab, which is the takeover. `steal` is never used because it
 *   would abort a healthy leader mid-request. The lock is held for the
 *   whole run, so `isHeld()` (a `navigator.locks.query`) tells any tab, for
 *   example the service worker updater (#160), that a replay is running.
 * - `election`: Web Locks missing but a bus (BroadcastChannel) present. A
 *   tab announces a claim, waits CLAIM_WAIT_MS, and leads when no other
 *   claim with a lower (rank, id) and no leader heartbeat was seen. The
 *   leader sends a heartbeat every BEAT_MS and a release when done; a
 *   leader silent for TTL_MS (closed or crashed) is replaced.
 * - `local`: neither is available; runs of this tab are serialised.
 *
 * Messages (all `{type, from, ...}`, no note data): `lock:claim`
 * (`rank`), `lock:beat`, `lock:release`.
 */

export const LOCK_NAME = 'noteroot-outbox';
export const BEAT_MS = 2000;
export const TTL_MS = 6000;
export const CLAIM_WAIT_MS = 250;

const quiet = { debug() {} };

function defaultTimer(fn, ms) {
  const t = setTimeout(fn, ms);
  return () => clearTimeout(t);
}

/**
 * @param {object} o
 * @param {LockManager|null} [o.locks]  navigator.locks
 * @param {{post:(m:object)=>void, subscribe:(cb:(m:object)=>void)=>(()=>void)}|null} [o.bus]
 * @param {string} o.id                 unique per tab
 * @param {() => number} [o.now]
 * @param {(fn:()=>void, ms:number)=>(()=>void)} [o.setTimer]  returns a canceller
 * @param {() => number} [o.random]
 * @param {{debug:Function}} [o.log]
 */
export function createRunLock({
  locks = null, bus = null, id, now = () => Date.now(), setTimer = defaultTimer, random = Math.random, log = quiet,
}) {
  const mode = locks ? 'web-locks' : (bus ? 'election' : 'local');
  const abort = new AbortController();
  let destroyed = false;
  let heldHere = false;
  let localTail = Promise.resolve();
  let leader = { id: null, at: 0 };
  const claims = [];
  const wakers = new Set();

  const aborted = () => ({ ran: false, reason: 'aborted' });

  async function hold(fn) {
    heldHere = true;
    try {
      return { ran: true, value: await fn() };
    } finally {
      heldHere = false;
    }
  }

  // --- election (no Web Locks) ---

  const leaderAlive = () => leader.id !== null && now() - leader.at < TTL_MS;

  function nap(ms, wakeable) {
    return new Promise((resolve) => {
      let cancel;
      const done = () => {
        cancel?.();
        wakers.delete(done);
        resolve();
      };
      if (wakeable) wakers.add(done);
      cancel = setTimer(done, ms);
    });
  }

  const wake = () => [...wakers].forEach((w) => w());

  const unsubscribe = mode === 'election'
    ? bus.subscribe((m) => {
      if (!m || m.from === id) return;
      if (m.type === 'lock:beat') {
        leader = { id: m.from, at: now() };
      } else if (m.type === 'lock:release') {
        if (leader.id === m.from) leader = { id: null, at: 0 };
        wake();
      } else if (m.type === 'lock:claim') {
        claims.push({ id: m.from, rank: m.rank });
        if (heldHere) bus.post({ type: 'lock:beat', from: id }); // the claimant backs off
      }
    })
    : () => {};

  async function lead(fn) {
    let cancel;
    const beat = () => {
      bus.post({ type: 'lock:beat', from: id });
      cancel = setTimer(beat, BEAT_MS);
    };
    heldHere = true;
    beat();
    try {
      return { ran: true, value: await fn() };
    } finally {
      cancel?.();
      heldHere = false;
      bus.post({ type: 'lock:release', from: id });
    }
  }

  async function runElection(fn) {
    for (;;) {
      if (destroyed) return aborted();
      if (leaderAlive()) {
        await nap(Math.max(1, leader.at + TTL_MS - now()), true);
        continue;
      }
      claims.length = 0;
      const rank = random();
      bus.post({ type: 'lock:claim', from: id, rank });
      await nap(CLAIM_WAIT_MS, false);
      if (destroyed) return aborted();
      if (leaderAlive()) continue;
      if (claims.some((c) => c.rank < rank || (c.rank === rank && c.id < id))) {
        log.debug('lost the election', { id });
        await nap(CLAIM_WAIT_MS, false);
        continue;
      }
      return lead(fn);
    }
  }

  // --- the other modes ---

  async function runWebLock(fn) {
    try {
      return await locks.request(LOCK_NAME, { signal: abort.signal }, () => hold(fn));
    } catch (e) {
      if (e?.name === 'AbortError') return aborted();
      throw e;
    }
  }

  function runLocal(fn) {
    const p = localTail.then(() => (destroyed ? aborted() : hold(fn)));
    localTail = p.catch(() => {});
    return p;
  }

  return {
    mode,
    /**
     * Run `fn` once this tab may drain; queued behind another tab's run.
     * Resolves `{ran: true, value}` after `fn`, or `{ran: false}` when the
     * lock was destroyed first. A rejection of `fn` is passed on.
     */
    runExclusive(fn) {
      if (destroyed) return Promise.resolve(aborted());
      if (mode === 'web-locks') return runWebLock(fn);
      if (mode === 'election') return runElection(fn);
      return runLocal(fn);
    },
    /** Whether any tab is draining now (this tab's own state if it cannot be asked). */
    async isHeld() {
      if (mode === 'web-locks') {
        try {
          const snapshot = await locks.query();
          return (snapshot?.held || []).some((l) => l.name === LOCK_NAME);
        } catch {
          return heldHere;
        }
      }
      return heldHere || (mode === 'election' && leaderAlive());
    },
    /** Stop waiting for the lock (a run in progress keeps it until it ends). */
    destroy() {
      destroyed = true;
      abort.abort();
      unsubscribe();
      wake();
    },
  };
}
