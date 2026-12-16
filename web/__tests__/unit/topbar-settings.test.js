import { jest } from '@jest/globals';
import { renderTopbarSettings } from '../../lib/topbar-settings.js';
import { TOPBAR_ITEMS, addTopbarItem, getTopbarLayout, setTopbarLayout } from '../../lib/prefs.js';

addTopbarItem({ id: 'calendar', elementId: 'cal-toggle', label: 'Calendar', icon: '📅' });
addTopbarItem({ id: 'pomodoro', elementId: 'pomo-toggle', label: 'Pomodoro', icon: '🍅' });

const DEFAULT_IDS = TOPBAR_ITEMS.map((i) => i.id);

describe('renderTopbarSettings (#82, #167)', () => {
  let box;
  let changed;
  const rows = () => [...box.querySelectorAll('.topbar-row')];
  const rowIds = () => rows().map((r) => r.dataset.id);
  const row = (id) => box.querySelector(`.topbar-row[data-id="${id}"]`);

  beforeEach(() => {
    window.localStorage.clear();
    box = document.createElement('div');
    document.body.replaceChildren(box);
    changed = jest.fn();
    window.addEventListener('nr:topbar-layout', changed);
    renderTopbarSettings(box);
  });
  afterEach(() => window.removeEventListener('nr:topbar-layout', changed));

  test('lists every item with its icon and name, in the saved order', () => {
    expect(rowIds()).toEqual(DEFAULT_IDS);
    expect(row('theme').textContent).toContain('Theme');
    expect(row('theme').textContent).toContain('◐');
  });

  test('renders the saved order and visibility', () => {
    setTopbarLayout({ order: [...DEFAULT_IDS].reverse(), hidden: ['help'] });
    renderTopbarSettings(box);
    expect(rowIds()).toEqual([...DEFAULT_IDS].reverse());
    expect(row('help').querySelector('input[type=checkbox]').checked).toBe(false);
    expect(row('theme').querySelector('input[type=checkbox]').checked).toBe(true);
  });

  test('toggling visibility persists, applies immediately and re-renders', () => {
    const cb = row('help').querySelector('input[type=checkbox]');
    cb.checked = false;
    cb.dispatchEvent(new Event('change'));
    expect(getTopbarLayout().hidden).toEqual(['help']);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(row('help').querySelector('input[type=checkbox]').checked).toBe(false);
  });

  test('move buttons reorder and persist; the ends are disabled', () => {
    row('help').querySelector('.topbar-up').click();
    const order = DEFAULT_IDS.slice();
    [order[0], order[1]] = [order[1], order[0]];
    expect(getTopbarLayout().order).toEqual(order);
    expect(rowIds()).toEqual(order);
    expect(changed).toHaveBeenCalledTimes(1);
    row('help').querySelector('.topbar-down').click();
    expect(rowIds()).toEqual(DEFAULT_IDS);
    expect(rows()[0].querySelector('.topbar-up').disabled).toBe(true);
    expect(rows().at(-1).querySelector('.topbar-down').disabled).toBe(true);
  });

  test('Alt+Arrow on a row moves it and keeps focus on it', () => {
    row('theme').focus();
    row('theme').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', altKey: true, bubbles: true }));
    const order = DEFAULT_IDS.slice();
    const i = order.indexOf('theme');
    [order[i], order[i + 1]] = [order[i + 1], order[i]];
    expect(rowIds()).toEqual(order);
    expect(document.activeElement).toBe(row('theme'));
    row('theme').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', altKey: true, bubbles: true }));
    expect(rowIds()).toEqual(DEFAULT_IDS);
  });

  test('plain arrows and moving past an end do nothing', () => {
    row('theme').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    rows()[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', altKey: true, bubbles: true }));
    expect(rowIds()).toEqual(DEFAULT_IDS);
    expect(changed).not.toHaveBeenCalled();
  });

  test('drag and drop moves a row before its target', () => {
    const dt = { setData() {}, effectAllowed: '' };
    row('help').dispatchEvent(Object.assign(new Event('dragstart', { bubbles: true }), { dataTransfer: dt }));
    const target = row('theme');
    const over = new Event('dragover', { bubbles: true, cancelable: true });
    target.dispatchEvent(over);
    expect(over.defaultPrevented).toBe(true);
    target.dispatchEvent(new Event('drop', { bubbles: true, cancelable: true }));
    const order = DEFAULT_IDS.filter((id) => id !== 'help');
    order.splice(order.indexOf('theme'), 0, 'help');
    expect(getTopbarLayout().order).toEqual(order);
    expect(changed).toHaveBeenCalledTimes(1);
  });

  test('dropping on itself or without a drag in progress changes nothing', () => {
    row('help').dispatchEvent(new Event('drop', { bubbles: true, cancelable: true }));
    row('help').dispatchEvent(Object.assign(new Event('dragstart', { bubbles: true }), { dataTransfer: null }));
    row('help').dispatchEvent(new Event('drop', { bubbles: true, cancelable: true }));
    row('help').dispatchEvent(new Event('dragend', { bubbles: true }));
    row('theme').dispatchEvent(new Event('drop', { bubbles: true, cancelable: true }));
    expect(changed).not.toHaveBeenCalled();
  });

  describe('plugin items (#168)', () => {
    const only = (...ids) => (item) => !['calendar', 'pomodoro'].includes(item.id) || ids.includes(item.id);

    test('a disabled plugin has no row, an enabled one does', () => {
      renderTopbarSettings(box, { isAvailable: only('calendar') });
      expect(rowIds()).toContain('calendar');
      expect(rowIds()).not.toContain('pomodoro');
      renderTopbarSettings(box, { isAvailable: only() });
      expect(rowIds()).toEqual(DEFAULT_IDS.filter((id) => id !== 'calendar' && id !== 'pomodoro'));
    });

    test('moving a row keeps the hidden-from-list plugins where they were', () => {
      renderTopbarSettings(box, { isAvailable: only('pomodoro') });
      row('help').querySelector('.topbar-up').click();
      const order = getTopbarLayout().order;
      expect(order.indexOf('pomodoro')).toBe(DEFAULT_IDS.indexOf('pomodoro'));
      expect(order.indexOf('help')).toBe(DEFAULT_IDS.indexOf('help') - 1);
      expect(order.indexOf('calendar')).toBe(DEFAULT_IDS.indexOf('calendar'));
    });

    test('toggling and dropping work with filtered rows', () => {
      renderTopbarSettings(box, { isAvailable: only('calendar') });
      const cb = row('calendar').querySelector('input[type=checkbox]');
      cb.checked = false;
      cb.dispatchEvent(new Event('change'));
      expect(getTopbarLayout().hidden).toEqual(['calendar']);
    });
  });

  test('Reset to default restores order and visibility', () => {
    setTopbarLayout({ order: [...DEFAULT_IDS].reverse(), hidden: ['help'] });
    renderTopbarSettings(box);
    box.querySelector('.topbar-reset').click();
    expect(rowIds()).toEqual(DEFAULT_IDS);
    expect(getTopbarLayout()).toEqual({ order: DEFAULT_IDS, hidden: [] });
    expect(window.localStorage.getItem('nr.topbarLayout')).toBeNull();
    expect(changed).toHaveBeenCalledTimes(1);
  });
});
