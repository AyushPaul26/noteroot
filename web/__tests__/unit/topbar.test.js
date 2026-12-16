import { jest } from '@jest/globals';
import { applyTopbarLayout, TOPBAR_HIDDEN_CLASS } from '../../lib/topbar.js';
import { TOPBAR_ITEMS, addTopbarItem } from '../../lib/prefs.js';

// the plugin registry adds these two in the app (#179)
addTopbarItem({ id: 'calendar', elementId: 'cal-toggle', label: 'Calendar', icon: '📅' });
addTopbarItem({ id: 'pomodoro', elementId: 'pomo-toggle', label: 'Pomodoro', icon: '🍅' });

const DEFAULT_IDS = TOPBAR_ITEMS.map((i) => i.id);

function buildHeader() {
  const header = document.createElement('header');
  header.className = 'topbar';
  // Mirror index.html: items interleaved with non-registry nodes.
  const parts = TOPBAR_ITEMS.map((i) => `<button id="${i.elementId}"></button>`);
  parts.splice(2, 0, '<span class="spacer" id="spacer"></span>');
  header.innerHTML = parts.join('');
  document.body.append(header);
  return header;
}

const ids = (header) => [...header.children].map((c) => c.id).filter((id) => id !== 'spacer');
const elOf = (id) => TOPBAR_ITEMS.find((i) => i.id === id).elementId;

describe('applyTopbarLayout (#82, #166)', () => {
  let header;
  beforeEach(() => { document.body.innerHTML = ''; header = buildHeader(); });

  test('the default layout leaves DOM order and visibility untouched', () => {
    const before = [...header.children].map((c) => c.id);
    applyTopbarLayout({ order: DEFAULT_IDS, hidden: [] }, header);
    expect([...header.children].map((c) => c.id)).toEqual(before);
    expect(header.querySelector(`.${TOPBAR_HIDDEN_CLASS}`)).toBeNull();
  });

  test('reorders items in the DOM, keeping non-registry nodes in place', () => {
    const order = [...DEFAULT_IDS].reverse();
    applyTopbarLayout({ order, hidden: [] }, header);
    expect(ids(header)).toEqual(order.map(elOf));
    expect(header.children[2].id).toBe('spacer');
  });

  test('hidden items get the hidden class', () => {
    applyTopbarLayout({ order: DEFAULT_IDS, hidden: ['help', 'theme'] }, header);
    expect(document.getElementById('helpbtn').classList.contains(TOPBAR_HIDDEN_CLASS)).toBe(true);
    expect(document.getElementById('themebtn').classList.contains(TOPBAR_HIDDEN_CLASS)).toBe(true);
    expect(document.getElementById('cal-toggle').classList.contains(TOPBAR_HIDDEN_CLASS)).toBe(false);
  });

  test('un-hiding removes the class again', () => {
    applyTopbarLayout({ order: DEFAULT_IDS, hidden: ['help'] }, header);
    applyTopbarLayout({ order: DEFAULT_IDS, hidden: [] }, header);
    expect(document.getElementById('helpbtn').classList.contains(TOPBAR_HIDDEN_CLASS)).toBe(false);
  });

  test('a hidden item still reacts to programmatic clicks (shortcuts keep working)', () => {
    const fn = jest.fn();
    document.getElementById('helpbtn').addEventListener('click', fn);
    applyTopbarLayout({ order: DEFAULT_IDS, hidden: ['help'] }, header);
    document.getElementById('helpbtn').click();
    expect(fn).toHaveBeenCalledTimes(1);
  });

  test('items relocated out of the header (phone view) are not pulled back', () => {
    const side = document.createElement('div');
    document.body.append(side);
    side.append(document.getElementById('themebtn'));
    applyTopbarLayout({ order: [...DEFAULT_IDS].reverse(), hidden: [] }, header);
    expect(document.getElementById('themebtn').parentElement).toBe(side);
  });

  test('missing elements and a missing header are tolerated', () => {
    document.getElementById('helpbtn').remove();
    expect(() => applyTopbarLayout({ order: DEFAULT_IDS, hidden: ['help'] }, header)).not.toThrow();
    expect(() => applyTopbarLayout({ order: DEFAULT_IDS, hidden: [] }, null)).not.toThrow();
  });

  test('defaults to the page header', () => {
    applyTopbarLayout({ order: DEFAULT_IDS, hidden: ['help'] });
    expect(document.getElementById('helpbtn').classList.contains(TOPBAR_HIDDEN_CLASS)).toBe(true);
  });
});
