/**
 * Dock: a bottom tab bar that shows one view of a side sheet at a time
 * (phone layout, ADR 0011).
 *
 * The sidebar drawer and the note panel both stack several sections. On a
 * phone that squeezed the main list (the notebook tree, the table of
 * contents) to a few rows. A dock turns the stack into views: the main one
 * takes the whole sheet and the others are one tap away on the bar.
 *
 * The dock only decides which view is active. Elements of the other views
 * get the `dock-off` class; style.css hides it inside the phone media query
 * only, so on a wide screen nothing changes even though the dock exists.
 *
 * A view is available when its element is not `hidden` and not switched off
 * in Settings (`sidebar-section-off`); the tab of an unavailable view is
 * hidden and, if it was active, the first available view takes over. The
 * bar itself is hidden when fewer than two views are available.
 */

export const OFF_CLASS = 'dock-off';
const SETTINGS_OFF = 'sidebar-section-off';

/**
 * @param {object} o
 * @param {Element} o.root      sheet that owns the dock (gets data-dock-view)
 * @param {Array<{id:string,label:string,icon:string,els:Element[],always?:boolean}>} o.views
 *        first view is the default; `always` keeps it available when empty
 * @param {string} o.label      accessible name of the tab bar
 * @param {(id:string)=>void} [o.onSelect]
 */
export function createDock({ root, views, label, onSelect }) {
  const doc = root.ownerDocument;
  const bar = doc.createElement('div');
  bar.className = 'dock';
  bar.setAttribute('role', 'tablist');
  bar.setAttribute('aria-label', label);

  const tabs = new Map();
  for (const v of views) {
    const b = doc.createElement('button');
    b.type = 'button';
    b.className = 'dock-tab';
    b.setAttribute('role', 'tab');
    b.dataset.dockView = v.id;
    const icon = doc.createElement('span');
    icon.className = 'dock-icon';
    icon.setAttribute('aria-hidden', 'true');
    icon.textContent = v.icon;
    const text = doc.createElement('span');
    text.className = 'dock-label';
    text.textContent = v.label;
    b.append(icon, text);
    b.addEventListener('click', () => select(v.id));
    b.addEventListener('keydown', (e) => onKey(e, v.id));
    const ids = v.els.map((el) => el.id).filter(Boolean);
    if (ids.length) b.setAttribute('aria-controls', ids.join(' '));
    tabs.set(v.id, b);
    bar.append(b);
  }
  root.append(bar);

  let current = views[0].id;

  const isAvailable = (v) => v.always || v.els.some((el) => !el.hidden && !el.classList.contains(SETTINGS_OFF));

  function available() {
    return views.filter(isAvailable).map((v) => v.id);
  }

  function refresh() {
    const avail = available();
    if (!avail.includes(current)) current = avail[0] ?? views[0].id;
    for (const v of views) {
      for (const el of v.els) el.classList.toggle(OFF_CLASS, v.id !== current);
      const tab = tabs.get(v.id);
      const ok = avail.includes(v.id);
      tab.hidden = !ok;
      tab.setAttribute('aria-selected', String(v.id === current));
      tab.tabIndex = v.id === current ? 0 : -1;
    }
    bar.hidden = avail.length < 2;
    root.dataset.dockView = current;
  }

  function select(id) {
    if (!tabs.has(id) || !available().includes(id)) return false;
    const changed = id !== current;
    current = id;
    refresh();
    if (changed) onSelect?.(id);
    return true;
  }

  function onKey(e, id) {
    const avail = available();
    const i = avail.indexOf(id);
    let next = null;
    if (e.key === 'ArrowRight') next = avail[(i + 1) % avail.length];
    else if (e.key === 'ArrowLeft') next = avail[(i - 1 + avail.length) % avail.length];
    else if (e.key === 'Home') next = avail[0];
    else if (e.key === 'End') next = avail[avail.length - 1];
    if (next === null) return;
    e.preventDefault();
    select(next);
    tabs.get(next).focus();
  }

  // Sections show and hide themselves (empty, switched off in Settings):
  // follow them so the bar never offers a view with nothing in it.
  const observer = new MutationObserver(() => refresh());
  for (const v of views) {
    for (const el of v.els) observer.observe(el, { attributes: true, attributeFilter: ['hidden', 'class'] });
  }

  refresh();

  return {
    bar,
    refresh,
    select,
    active: () => current,
    destroy() {
      observer.disconnect();
      bar.remove();
      for (const v of views) for (const el of v.els) el.classList.remove(OFF_CLASS);
      delete root.dataset.dockView;
    },
  };
}
