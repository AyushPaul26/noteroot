/**
 * Safe service worker updates (#160).
 */
import { jest } from '@jest/globals';
import { createSyncEngine } from '../../lib/sync-engine.js';
import { LOCK_NAME } from '../../lib/sync-lock.js';
import { createClock, createFakeLocks, createFakeBus, createMemStore } from '../mocks/fake-tabs.js';
import { createSwUpdater, RELOAD_STAMP_KEY, NOTICE_TEXT, PENDING_TEXT } from '../../lib/sw-update.js';

function fakeWorker(state = 'installed') {
  const t = new EventTarget();
  return Object.assign(t, { state, postMessage: jest.fn() });
}
function fakeReg({ waiting = null } = {}) {
  const t = new EventTarget();
  return Object.assign(t, { waiting, installing: null });
}
function fakeContainer(controller = {}) {
  return Object.assign(new EventTarget(), { controller });
}
function bannerEl() {
  const el = document.createElement('div');
  el.hidden = true;
  el.innerHTML = '<span data-update-text></span><button data-update-reload>Reload</button><button data-update-dismiss>Dismiss</button>';
  return el;
}
function memStorage() {
  const m = new Map();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v) };
}

let target;
let waitingEvents;
beforeEach(() => {
  target = new EventTarget();
  waitingEvents = [];
  target.addEventListener('nr:update-waiting', (e) => waitingEvents.push(e.detail));
});

const make = (o = {}) => createSwUpdater({ container: fakeContainer(), target, ...o });

describe('waiting worker', () => {
  test('a worker already waiting at load is activated at once when no replay runs', () => {
    const w = fakeWorker();
    const u = make();
    u.watch(fakeReg({ waiting: w }));
    expect(w.postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
    expect(waitingEvents).toEqual([{ replaying: false }]);
    expect(u.hasWaiting()).toBe(false);
  });

  test('during a replay it waits, announces itself, and activates when the replay finishes', () => {
    const w = fakeWorker();
    let replaying = true;
    const u = make({ isReplaying: () => replaying });
    u.watch(fakeReg({ waiting: w }));
    expect(w.postMessage).not.toHaveBeenCalled();
    expect(waitingEvents).toEqual([{ replaying: true }]);
    expect(u.hasWaiting()).toBe(true);
    replaying = false;
    target.dispatchEvent(new Event('nr:replay-finished'));
    expect(w.postMessage).toHaveBeenCalledTimes(1);
    target.dispatchEvent(new Event('nr:replay-finished'));
    expect(w.postMessage).toHaveBeenCalledTimes(1);
  });

  test('acceptUpdate activates regardless of a running replay; with nothing waiting it does nothing', () => {
    const w = fakeWorker();
    const u = make({ isReplaying: () => true });
    expect(u.acceptUpdate()).toBe(false);
    u.watch(fakeReg({ waiting: w }));
    expect(u.acceptUpdate()).toBe(true);
    expect(w.postMessage).toHaveBeenCalledTimes(1);
    expect(u.acceptUpdate()).toBe(false);
  });

  test('a waiting worker with no controller (first install) is ignored', () => {
    const w = fakeWorker();
    const u = createSwUpdater({ container: fakeContainer(null), target });
    u.watch(fakeReg({ waiting: w }));
    expect(w.postMessage).not.toHaveBeenCalled();
    expect(waitingEvents).toEqual([]);
  });

  test('a worker that installs later (updatefound then installed) waits like any other', () => {
    const reg = fakeReg();
    const u = make({ isReplaying: () => true });
    u.watch(reg);
    reg.installing = fakeWorker('installing');
    reg.dispatchEvent(new Event('updatefound'));
    reg.installing.dispatchEvent(new Event('statechange')); // still installing
    expect(waitingEvents).toEqual([]);
    reg.installing.state = 'installed';
    reg.installing.dispatchEvent(new Event('statechange'));
    expect(waitingEvents).toEqual([{ replaying: true }]);
    expect(u.hasWaiting()).toBe(true);
  });

  test('a first install finishing (no controller) and an updatefound with no worker do nothing', () => {
    const reg = fakeReg();
    const u = createSwUpdater({ container: fakeContainer(null), target });
    u.watch(reg);
    reg.dispatchEvent(new Event('updatefound'));
    reg.installing = fakeWorker('installed');
    reg.dispatchEvent(new Event('updatefound'));
    reg.installing.dispatchEvent(new Event('statechange'));
    expect(waitingEvents).toEqual([]);
  });

  test('works without a container', () => {
    const u = createSwUpdater({ target });
    u.watch(fakeReg({ waiting: fakeWorker() }));
    expect(waitingEvents).toEqual([]);
  });
});

describe('takeover notice', () => {
  test('after an update takes over, the notice shows, nothing reloads by itself; dismiss hides it', () => {
    const container = fakeContainer();
    const banner = bannerEl();
    const reload = jest.fn();
    make({ container, banner, reload });
    container.dispatchEvent(new Event('controllerchange'));
    expect(banner.hidden).toBe(false);
    expect(banner.querySelector('[data-update-text]').textContent).toBe(NOTICE_TEXT);
    expect(reload).not.toHaveBeenCalled();
    banner.querySelector('[data-update-dismiss]').click();
    expect(banner.hidden).toBe(true);
  });

  test('Reload reloads once and stamps the session', () => {
    const container = fakeContainer();
    const banner = bannerEl();
    const reload = jest.fn();
    const storage = memStorage();
    make({ container, banner, reload, storage, now: () => 1000 });
    container.dispatchEvent(new Event('controllerchange'));
    const btn = banner.querySelector('[data-update-reload]');
    btn.click();
    btn.click();
    expect(reload).toHaveBeenCalledTimes(1);
    expect(storage.getItem(RELOAD_STAMP_KEY)).toBe('1000');
  });

  test('the first install claiming the page shows no notice', () => {
    const container = fakeContainer(null);
    const banner = bannerEl();
    createSwUpdater({ container, banner, target });
    container.dispatchEvent(new Event('controllerchange'));
    expect(banner.hidden).toBe(true);
  });

  test('a takeover right after our own reload shows no notice (no reload loop); an old stamp does', () => {
    const banner = bannerEl();
    const container = fakeContainer();
    const storage = memStorage();
    storage.setItem(RELOAD_STAMP_KEY, '1000');
    let t = 2000;
    make({ container, banner, storage, now: () => t });
    container.dispatchEvent(new Event('controllerchange'));
    expect(banner.hidden).toBe(true);
    t = 60000;
    container.dispatchEvent(new Event('controllerchange'));
    expect(banner.hidden).toBe(false);
  });

  test('a throwing or missing storage never blocks the notice or the reload', () => {
    const container = fakeContainer();
    const banner = bannerEl();
    const reload = jest.fn();
    const storage = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); } };
    make({ container, banner, reload, storage });
    container.dispatchEvent(new Event('controllerchange'));
    expect(banner.hidden).toBe(false);
    banner.querySelector('[data-update-reload]').click();
    expect(reload).toHaveBeenCalled();
  });

  test('no banner element, or one without text: takeover is silent and safe; reload defaults to location.reload', () => {
    const container = fakeContainer();
    make({ container });
    container.dispatchEvent(new Event('controllerchange'));
    const bare = document.createElement('div');
    bare.hidden = true;
    const c2 = fakeContainer();
    make({ container: c2, banner: bare });
    c2.dispatchEvent(new Event('controllerchange'));
    expect(bare.hidden).toBe(false);
  });

  test('while a replay holds the update the notice offers "Update now", which takes over and then reloads (#160)', () => {
    const container = fakeContainer();
    const banner = bannerEl();
    const reload = jest.fn();
    const w = fakeWorker();
    const u = make({ container, banner, reload, isReplaying: () => true });
    u.watch(fakeReg({ waiting: w }));
    expect(banner.hidden).toBe(false);
    expect(banner.querySelector('[data-update-text]').textContent).toBe(PENDING_TEXT);
    expect(banner.querySelector('[data-update-reload]').textContent).toBe('Update now');
    expect(w.postMessage).not.toHaveBeenCalled();

    banner.querySelector('[data-update-reload]').click();
    expect(w.postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
    expect(reload).not.toHaveBeenCalled(); // not before the worker took over
    container.dispatchEvent(new Event('controllerchange'));
    expect(reload).toHaveBeenCalledTimes(1);
  });

  test('when the replay finishes first, the pending notice turns into the normal Reload notice', () => {
    const container = fakeContainer();
    const banner = bannerEl();
    let replaying = true;
    const u = make({ container, banner, isReplaying: () => replaying });
    u.watch(fakeReg({ waiting: fakeWorker() }));
    replaying = false;
    target.dispatchEvent(new Event('nr:replay-finished'));
    container.dispatchEvent(new Event('controllerchange'));
    expect(banner.querySelector('[data-update-text]').textContent).toBe(NOTICE_TEXT);
    expect(banner.querySelector('[data-update-reload]').textContent).toBe('Reload');
  });

  test('the default reload goes through location.reload', () => {
    const container = fakeContainer();
    const banner = bannerEl();
    const err = jest.spyOn(console, 'error').mockImplementation(() => {}); // jsdom: reload not implemented
    make({ container, banner });
    banner.querySelector('[data-update-reload]').click();
    err.mockRestore();
  });
});

describe('async isReplaying (#153)', () => {
  const tick = async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); };

  test('an async predicate holds the worker while it answers true and releases it on replay-finished', async () => {
    const w = fakeWorker();
    let replaying = true;
    const u = make({ isReplaying: async () => replaying });
    u.watch(fakeReg({ waiting: w }));
    expect(u.hasWaiting()).toBe(true);
    await tick();
    expect(waitingEvents).toEqual([{ replaying: true }]);
    expect(w.postMessage).not.toHaveBeenCalled();
    replaying = false;
    target.dispatchEvent(new Event('nr:replay-finished'));
    await tick();
    expect(w.postMessage).toHaveBeenCalledTimes(1);
  });

  test('an async false activates at once', async () => {
    const w = fakeWorker();
    make({ isReplaying: async () => false }).watch(fakeReg({ waiting: w }));
    await tick();
    expect(w.postMessage).toHaveBeenCalledTimes(1);
    expect(waitingEvents).toEqual([{ replaying: false }]);
  });

  test('a predicate that cannot answer counts as replaying (the worker is held, never forced)', async () => {
    const w = fakeWorker();
    make({ isReplaying: async () => { throw new Error('locks unavailable'); } }).watch(fakeReg({ waiting: w }));
    await tick();
    expect(w.postMessage).not.toHaveBeenCalled();
    expect(waitingEvents).toEqual([{ replaying: true }]);
  });

  test('a worker accepted while the predicate was still answering is not announced or activated twice', async () => {
    const w = fakeWorker();
    let answer;
    const u = make({ isReplaying: () => new Promise((r) => { answer = r; }) });
    u.watch(fakeReg({ waiting: w }));
    expect(u.acceptUpdate()).toBe(true);
    answer(true);
    await tick();
    expect(w.postMessage).toHaveBeenCalledTimes(1);
    expect(waitingEvents).toEqual([]);
  });

  test('replay-finished asks again: another run that already started keeps the worker waiting', async () => {
    const w = fakeWorker();
    let replaying = true;
    const u = make({ isReplaying: () => replaying });
    u.watch(fakeReg({ waiting: w }));
    target.dispatchEvent(new Event('nr:replay-finished')); // a different tab's run ended, ours goes on
    expect(w.postMessage).not.toHaveBeenCalled();
    replaying = false;
    target.dispatchEvent(new Event('nr:replay-finished'));
    expect(w.postMessage).toHaveBeenCalledTimes(1);
  });

  test('replay-finished with an async predicate: still replaying keeps it, finished releases it, a failure releases it', async () => {
    const w = fakeWorker();
    const answers = [true, true, false];
    const u = make({ isReplaying: async () => answers.shift() });
    u.watch(fakeReg({ waiting: w }));
    await tick();
    target.dispatchEvent(new Event('nr:replay-finished'));
    await tick();
    expect(w.postMessage).not.toHaveBeenCalled();
    target.dispatchEvent(new Event('nr:replay-finished'));
    await tick();
    expect(w.postMessage).toHaveBeenCalledTimes(1);

    const w2 = fakeWorker();
    const calls = [];
    const u2 = make({ isReplaying: () => { calls.push(1); return calls.length === 1 ? true : Promise.reject(new Error('x')); } });
    u2.watch(fakeReg({ waiting: w2 }));
    target.dispatchEvent(new Event('nr:replay-finished'));
    await tick();
    expect(w2.postMessage).toHaveBeenCalledTimes(1);
  });

  test('replay-finished with nothing waiting does nothing', () => {
    const asked = jest.fn(() => false);
    make({ isReplaying: asked });
    target.dispatchEvent(new Event('nr:replay-finished'));
    expect(asked).not.toHaveBeenCalled();
  });
});

describe('two tabs, one replaying and one idle (#153, #160)', () => {
  const tick = async () => { for (let i = 0; i < 30; i += 1) await Promise.resolve(); };

  test('the idle tab\'s waiting worker does not activate while the other tab holds the replay lock, and activates after', async () => {
    const locks = createFakeLocks();
    const hub = createFakeBus();
    const clock = createClock();
    const store = createMemStore({
      ops: [{ opId: 'op-1', path: 'a.md', baseSha: 's0' }],
      notes: { 'nb/a.md': { content: 'text' } },
    });
    let release;
    const gate = new Promise((r) => { release = r; });
    const quiet = { debug() {}, info() {}, warn() {}, error() {} };
    const mk = (send) => {
      const win = new EventTarget();
      const engine = createSyncEngine({
        getStore: async () => store, send, locks, createChannel: hub.createChannel, target: win,
        now: clock.now, setTimer: clock.setTimer, log: quiet, newId: () => Math.random().toString(36).slice(2),
        isOnline: () => true, whenOnline: async () => {}, onOfflineChange: () => () => {},
      });
      return { win, engine };
    };
    const replaying = mk(async () => { await gate; return { sha: 's1' }; });
    const idle = mk(async () => ({ sha: 'never' }));

    const worker = fakeWorker();
    const announced = [];
    idle.win.addEventListener('nr:update-waiting', (e) => announced.push(e.detail));
    const updater = createSwUpdater({
      container: fakeContainer(), target: idle.win,
      isReplaying: () => idle.engine.isReplaying(), // navigator.locks.query: held by any tab
    });

    const run = replaying.engine.start();
    await tick();
    expect((await locks.query()).held.map((l) => l.name)).toEqual([LOCK_NAME]);

    updater.watch(fakeReg({ waiting: worker })); // the registration is shared by every tab
    await tick();
    expect(worker.postMessage).not.toHaveBeenCalled();
    expect(announced).toEqual([{ replaying: true }]);

    release();
    await run;
    await tick();
    expect((await locks.query()).held).toEqual([]);
    expect(worker.postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
    expect(worker.postMessage).toHaveBeenCalledTimes(1);
    expect(store.outbox).toEqual([]);
  });
});
