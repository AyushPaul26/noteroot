// Settings > Top bar (#82, #167): show, hide and reorder the top bar items.
import { TOPBAR_ITEMS, getTopbarLayout, setTopbarLayout, resetTopbarLayout } from '/lib/prefs.js';

function button(cls, text, label) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = `btn small icon-btn ghost ${cls}`;
  b.textContent = text;
  b.setAttribute('aria-label', label);
  b.title = label;
  return b;
}

/**
 * Render the item list into `container`. Every change is persisted,
 * announced with a window `nr:topbar-layout` event (app.js re-applies
 * the layout) and re-rendered, so the list always mirrors storage.
 * `isAvailable(item)` hides rows for items that are not mounted, such as a
 * disabled plugin's button (#168); their saved position is left untouched.
 * Reordering works by drag, by the move buttons, and by Alt+Arrow Up/Down
 * on a focused row.
 */
export function renderTopbarSettings(container, { isAvailable = () => true } = {}) {
  const ITEMS = new Map(TOPBAR_ITEMS.map((i) => [i.id, i]));
  const layout = getTopbarLayout();
  const visible = layout.order.filter((id) => isAvailable(ITEMS.get(id)));
  // Put a new order of the listed rows back into the full order, leaving
  // unlisted items at their positions.
  const merge = (rowsInOrder) => {
    const queue = rowsInOrder.slice();
    return layout.order.map((id) => (visible.includes(id) ? queue.shift() : id));
  };
  let dragId = null;

  const commit = (next, focusId) => {
    if (next === null) resetTopbarLayout();
    else setTopbarLayout(next);
    window.dispatchEvent(new Event('nr:topbar-layout'));
    renderTopbarSettings(container, { isAvailable });
    if (focusId) container.querySelector(`.topbar-row[data-id="${focusId}"]`)?.focus();
  };

  const move = (id, delta, keepFocus) => {
    const rows = visible.slice();
    const from = rows.indexOf(id);
    const to = from + delta;
    if (to < 0 || to >= rows.length) return;
    rows.splice(to, 0, rows.splice(from, 1)[0]);
    commit({ order: merge(rows), hidden: layout.hidden }, keepFocus ? id : null);
  };

  const list = document.createElement('ul');
  list.className = 'topbar-list';
  list.setAttribute('aria-label', 'Top bar items');

  visible.forEach((id, i) => {
    const item = ITEMS.get(id);
    const li = document.createElement('li');
    li.className = 'topbar-row';
    li.dataset.id = id;
    li.tabIndex = 0;
    li.draggable = true;

    const icon = document.createElement('span');
    icon.className = 'topbar-row-icon';
    icon.setAttribute('aria-hidden', 'true');
    icon.textContent = item.icon;

    const name = document.createElement('span');
    name.className = 'topbar-row-name';
    name.textContent = item.label;

    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = !layout.hidden.includes(id);
    cb.setAttribute('aria-label', `Show ${item.label}`);
    cb.addEventListener('change', () => {
      const hidden = cb.checked ? layout.hidden.filter((h) => h !== id) : [...layout.hidden, id];
      commit({ order: layout.order, hidden });
    });

    const up = button('topbar-up', '↑', `Move ${item.label} up`);
    up.disabled = i === 0;
    up.addEventListener('click', () => move(id, -1, false));
    const down = button('topbar-down', '↓', `Move ${item.label} down`);
    down.disabled = i === visible.length - 1;
    down.addEventListener('click', () => move(id, 1, false));

    li.addEventListener('keydown', (e) => {
      if (!e.altKey || e.target !== li) return;
      if (e.key === 'ArrowUp') { e.preventDefault(); move(id, -1, true); }
      if (e.key === 'ArrowDown') { e.preventDefault(); move(id, 1, true); }
    });
    li.addEventListener('dragstart', (e) => {
      dragId = id;
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', id);
      }
    });
    li.addEventListener('dragend', () => { dragId = null; });
    li.addEventListener('dragover', (e) => { if (dragId) e.preventDefault(); });
    li.addEventListener('drop', (e) => {
      if (!dragId || dragId === id) return;
      e.preventDefault();
      const rows = visible.filter((o) => o !== dragId);
      rows.splice(rows.indexOf(id), 0, dragId);
      commit({ order: merge(rows), hidden: layout.hidden });
    });

    li.append(icon, name, cb, up, down);
    list.append(li);
  });

  const reset = document.createElement('button');
  reset.type = 'button';
  reset.className = 'btn small topbar-reset';
  reset.textContent = 'Reset to default';
  reset.addEventListener('click', () => commit(null));

  container.replaceChildren(list, reset);
}
