/**
 * Test doubles for several "tabs" of one browser (#153): a shared
 * `navigator.locks`, a BroadcastChannel hub, a manual clock and an
 * in-memory stand-in for the offline store. Everything settles on
 * microtasks, so `await flush()` is enough to let it run.
 */

export const flush = async (n = 40) => {
  for (let i = 0; i < n; i += 1) await Promise.resolve();
};

/** Manual clock: `setTimer` returns a canceller, `advance` runs due timers in order. */
export function createClock(start = 1_000_000) {
  let t = start;
  let seq = 0;
  const timers = [];
  return {
    now: () => t,
    setTimer(fn, ms) {
      const e = { at: t + ms, fn, seq: seq++ };
      timers.push(e);
      return () => {
        const i = timers.indexOf(e);
        if (i >= 0) timers.splice(i, 1);
      };
    },
    async advance(ms) {
      const end = t + ms;
      for (;;) {
        await flush();
        const due = timers.filter((e) => e.at <= end).sort((a, b) => a.at - b.at || a.seq - b.seq)[0];
        if (!due) break;
        timers.splice(timers.indexOf(due), 1);
        t = Math.max(t, due.at);
        due.fn();
      }
      t = end;
      await flush();
    },
    pending: () => timers.length,
  };
}

/** A LockManager shared by every tab that is given it (exclusive locks, FIFO, AbortSignal). */
export function createFakeLocks() {
  const held = new Map();
  const queues = new Map();
  const abortError = () => Object.assign(new Error('aborted'), { name: 'AbortError' });

  function pump(name) {
    if (held.has(name)) return;
    const next = (queues.get(name) || []).shift();
    if (!next) return;
    held.set(name, next);
    next.granted = true;
    Promise.resolve()
      .then(() => next.cb({ name, mode: 'exclusive' }))
      .then(
        (v) => { if (held.get(name) === next) { held.delete(name); pump(name); next.resolve(v); } },
        (e) => { if (held.get(name) === next) { held.delete(name); pump(name); next.reject(e); } },
      );
  }

  return {
    request(name, opts, cb) {
      const callback = typeof opts === 'function' ? opts : cb;
      const signal = typeof opts === 'function' ? undefined : opts?.signal;
      return new Promise((resolve, reject) => {
        if (signal?.aborted) { reject(abortError()); return; }
        const entry = { name, cb: callback, resolve, reject, granted: false };
        if (!queues.has(name)) queues.set(name, []);
        queues.get(name).push(entry);
        signal?.addEventListener('abort', () => {
          if (entry.granted) return;
          const q = queues.get(name);
          q.splice(q.indexOf(entry), 1);
          reject(abortError());
        });
        pump(name);
      });
    },
    async query() {
      return {
        held: [...held.keys()].map((name) => ({ name, mode: 'exclusive' })),
        pending: [...queues.entries()].flatMap(([name, q]) => q.map(() => ({ name, mode: 'exclusive' }))),
      };
    },
    /** The tab holding `name` vanished: the browser releases it, its callback never settles. */
    crashHolder(name) {
      held.delete(name);
      pump(name);
    },
    heldNames: () => [...held.keys()],
  };
}

/** BroadcastChannel hub: a message reaches every *other* channel of the same name. */
export function createFakeBus() {
  const channels = [];
  return {
    createChannel(name) {
      const ch = {
        name,
        onmessage: null,
        closed: false,
        postMessage(m) {
          const copy = JSON.parse(JSON.stringify(m));
          for (const other of channels) {
            if (other === ch || other.closed || other.name !== name) continue;
            Promise.resolve().then(() => other.onmessage?.({ data: copy }));
          }
        },
        close() { ch.closed = true; },
      };
      channels.push(ch);
      return ch;
    },
    /** Messages are lost to this tab from now on (it was closed or froze). */
    silence(ch) { ch.closed = true; },
  };
}

/**
 * In-memory store with the calls the sync engine makes. `ops` are outbox
 * records (`seq` assigned); `notes` maps "slug/path" to `{content}`.
 */
export function createMemStore({ ops = [], notes = {} } = {}) {
  let seq = 0;
  const outbox = ops.map((o) => ({ state: 'pending', attempts: 0, nextAttemptAt: 0, type: 'update', slug: 'nb', ...o, seq: ++seq }));
  const copies = new Map(Object.entries(notes).map(([k, v]) => [k, { ...v }]));
  const calls = [];
  const store = {
    calls,
    outbox,
    copies,
    failNext: null,
    async listOutbox() {
      calls.push('listOutbox');
      if (store.failNext === 'listOutbox') { store.failNext = null; throw new Error('closed'); }
      return outbox.map((o) => ({ ...o }));
    },
    async updateOp(s, patch) {
      const o = outbox.find((x) => x.seq === s);
      if (!o) return null;
      Object.assign(o, patch);
      calls.push(`updateOp:${patch.state ?? ''}`);
      return { ...o };
    },
    async getNote(slug, path) {
      return copies.get(`${slug}/${path}`) || null;
    },
    async completeUpdate(s, { sha, sentContent }) {
      const i = outbox.findIndex((x) => x.seq === s);
      if (i < 0) return null;
      outbox.splice(i, 1);
      store.completed = { seq: s, sha, sentContent };
      calls.push('completeUpdate');
      return { requeued: false };
    },
    conflicts: [],
    settleOutcome: null, // 'stale' | null to force what settleConflict answers
    async countConflicts() { return store.conflicts.length; },
    async settleConflict(s, { entry, sentContent, remote }) {
      const o = outbox.find((x) => x.seq === s);
      if (!o) return null;
      const copy = copies.get(`${o.slug}/${o.path}`);
      if (store.settleOutcome === 'stale') { store.settleOutcome = null; return 'stale'; }
      if (copy && copy.content !== sentContent) return 'stale';
      for (let i = outbox.length - 1; i >= 0; i--) if (outbox[i].slug === o.slug && outbox[i].path === o.path) outbox.splice(i, 1);
      if (copy && remote) copies.set(`${o.slug}/${o.path}`, { content: remote.content, baseSha: remote.sha, dirty: false });
      else copies.delete(`${o.slug}/${o.path}`);
      const id = `c${store.conflicts.length + 1}`;
      store.conflicts.push({ id, ...entry });
      calls.push('settleConflict');
      return id;
    },
    clearAll() { outbox.length = 0; },
    owner: null,
    async getOwner() { return store.owner; },
    async setOwner(user) { store.owner = user; },
    async claimAccount(user) {
      if (store.owner === user) return 'same';
      if (!store.owner) { store.owner = user; return 'claimed'; }
      if (outbox.length || [...copies.values()].some((c) => c.dirty)) return 'foreign';
      copies.clear();
      store.owner = user;
      return 'replaced';
    },
  };
  return store;
}
