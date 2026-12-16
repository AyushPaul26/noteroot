/**
 * Safe service worker updates (#160, ADR 0009).
 *
 * A new worker waits (sw.js no longer calls skipWaiting by itself). This
 * module activates it with a SKIP_WAITING message once no replay is running
 * (or at once when the user accepts), and when the new worker has taken
 * over it shows a dismissible notice with a Reload button. It never reloads
 * the page by itself: the page keeps working on its old assets until then.
 *
 * Events on `target`: `nr:update-waiting` (detail `{replaying}`) when a
 * worker is waiting, so the UI can offer "Reload now" while a long replay
 * runs; `nr:replay-finished` (fired by the sync engine in every tab when any
 * tab's replay ends, #153) releases a waiting worker.
 */

export const RELOAD_STAMP_KEY = 'nr.swReloadAt';
export const RELOAD_GUARD_MS = 10000;
export const NOTICE_TEXT = 'A new version is ready. Reload to use it.';
export const PENDING_TEXT = 'A new version is ready. It installs when syncing has finished.';

/**
 * @param {object} o
 * @param {ServiceWorkerContainer} o.container  navigator.serviceWorker
 * @param {() => (boolean|Promise<boolean>)} [o.isReplaying]  true while a
 *   replay runs in any tab (sync or async; a rejection counts as true)
 * @param {HTMLElement|null} [o.banner]         notice element with
 *   `[data-update-reload]` and `[data-update-dismiss]` buttons
 * @param {EventTarget} o.target                window
 * @param {() => void} [o.reload]
 * @param {Storage|null} [o.storage]            session storage for the reload guard
 * @param {() => number} [o.now]
 */
export function createSwUpdater({
  container,
  isReplaying = () => false,
  banner = null,
  target,
  reload = () => globalThis.location.reload(),
  storage = null,
  now = () => Date.now(),
}) {
  let waiting = null;
  let reloading = false;
  let reloadOnTakeover = false;
  // Only a takeover from an earlier worker is an update; the first
  // install claiming the page is not.
  const hadController = Boolean(container?.controller);

  function acceptUpdate() {
    if (!waiting) return false;
    const w = waiting;
    waiting = null;
    w.postMessage({ type: 'SKIP_WAITING' });
    return true;
  }

  function decide(worker, verdict) {
    // The replay may have finished, or the user accepted, while the
    // predicate was being answered.
    if (waiting !== worker) return;
    const replaying = Boolean(verdict);
    target.dispatchEvent(new CustomEvent('nr:update-waiting', { detail: { replaying } }));
    if (!replaying) acceptUpdate();
    else showNotice(PENDING_TEXT, 'Update now');
  }

  function onWaiting(worker) {
    waiting = worker;
    const verdict = isReplaying();
    if (typeof verdict?.then !== 'function') {
      decide(worker, verdict);
      return;
    }
    // An answer that cannot be had counts as "replaying": holding the worker
    // is safe, and the replay-finished event or the user releases it.
    verdict.then((v) => decide(worker, v), () => decide(worker, true));
  }

  // Another run may already have started by the time the event arrives
  // (tabs replay one after the other), so the predicate is asked again.
  function release() {
    if (!waiting) return;
    const worker = waiting;
    const verdict = isReplaying();
    if (typeof verdict?.then !== 'function') {
      if (!verdict) acceptUpdate();
      return;
    }
    verdict.then((v) => v, () => false).then((v) => {
      if (!v && waiting === worker) acceptUpdate();
    });
  }

  target.addEventListener('nr:replay-finished', release);

  function recentlyReloaded() {
    try {
      const at = Number(storage?.getItem(RELOAD_STAMP_KEY));
      return at > 0 && now() - at < RELOAD_GUARD_MS;
    } catch {
      return false;
    }
  }

  function showNotice(message = NOTICE_TEXT, action = 'Reload') {
    if (!banner) return;
    const text = banner.querySelector('[data-update-text]');
    if (text) text.textContent = message;
    const button = banner.querySelector('[data-update-reload]');
    if (button) button.textContent = action;
    banner.hidden = false;
  }

  function doReload() {
    if (reloading) return;
    reloading = true;
    try {
      storage?.setItem(RELOAD_STAMP_KEY, String(now()));
    } catch { /* the guard is best effort */ }
    reload();
  }

  // While a worker waits behind a replay the button reads "Update now": it
  // accepts the update at the user's request and reloads once it took over.
  banner?.querySelector('[data-update-reload]')?.addEventListener('click', () => {
    if (waiting) {
      reloadOnTakeover = true;
      acceptUpdate();
      return;
    }
    doReload();
  });
  banner?.querySelector('[data-update-dismiss]')?.addEventListener('click', () => { banner.hidden = true; });

  container?.addEventListener('controllerchange', () => {
    if (reloadOnTakeover) { doReload(); return; }
    if (!hadController || reloading || recentlyReloaded()) return;
    showNotice();
  });

  /** Wire a registration: a worker already waiting, or one that installs later. */
  function watch(reg) {
    if (reg.waiting && container?.controller) onWaiting(reg.waiting);
    reg.addEventListener('updatefound', () => {
      const w = reg.installing;
      if (!w) return;
      w.addEventListener('statechange', () => {
        if (w.state === 'installed' && container?.controller) onWaiting(w);
      });
    });
  }

  return { watch, acceptUpdate, hasWaiting: () => waiting !== null };
}
