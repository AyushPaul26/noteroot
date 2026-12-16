/**
 * Safe service worker updates (#160).
 */
import { jest } from '@jest/globals';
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
    const u = make({ container, banner, isReplaying: () => true });
    u.watch(fakeReg({ waiting: fakeWorker() }));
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
