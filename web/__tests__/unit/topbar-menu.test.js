import { jest } from '@jest/globals';
import { collapsedEntries, collapsedMenuItems, COLLAPSIBLE } from '../../lib/topbar-menu.js';
import { addTopbarItem } from '../../lib/prefs.js';

// the plugin registry adds these two in the app (#179, #181)
addTopbarItem({ id: 'calendar', elementId: 'cal-toggle', label: 'Calendar', icon: '📅' });
addTopbarItem({ id: 'pomodoro', elementId: 'pomo-toggle', label: 'Pomodoro', icon: '🍅' });
const ALL = [...COLLAPSIBLE, { elementId: 'cal-toggle' }, { elementId: 'pomo-toggle' }];

const ICONS = { notemenu: '⋯', readpanebtn: '▤', themebtn: '◐', helpbtn: '?', settingsbtn: '⚙', 'cal-toggle': '📅', 'pomo-toggle': '🍅' };

function build(skip = []) {
  document.body.innerHTML = '<header class="topbar">'
    + ALL.filter((c) => !skip.includes(c.elementId))
      .map((c) => `<button id="${c.elementId}">${ICONS[c.elementId]}</button>`).join('')
    + '</header>';
}

describe('collapsed top bar menu (#82, #172)', () => {
  test('offers every visible right-aligned icon with its icon and name', () => {
    build();
    expect(collapsedMenuItems().map((i) => i.label)).toEqual([
      '⋯ Note actions', '▤ Note panel', '◐ Theme', '? Help', '⚙ Settings', '📅 Calendar', '🍅 Pomodoro',
    ]);
  });

  test('an icon hidden in Settings is not listed', () => {
    build();
    document.getElementById('helpbtn').classList.add('topbar-hidden');
    expect(collapsedEntries().map((e) => e.elementId)).not.toContain('helpbtn');
  });

  test('an icon the app has hidden (no note open) is not listed', () => {
    build();
    document.getElementById('notemenu').hidden = true;
    expect(collapsedEntries().map((e) => e.elementId)).not.toContain('notemenu');
  });

  test('a plugin that is not running has no button, so no entry', () => {
    build(['cal-toggle', 'pomo-toggle']);
    expect(collapsedEntries().map((e) => e.elementId)).toEqual(['notemenu', 'readpanebtn', 'themebtn', 'helpbtn', 'settingsbtn']);
  });

  test('the order follows the top bar, so a reordered layout shows through', () => {
    build();
    const bar = document.querySelector('header');
    bar.append(document.getElementById('themebtn'));
    expect(collapsedEntries().map((e) => e.elementId).at(-1)).toBe('themebtn');
    bar.prepend(document.getElementById('settingsbtn'));
    expect(collapsedEntries()[0].elementId).toBe('settingsbtn');
  });

  test('choosing an entry clicks the icon it stands for', () => {
    build();
    const fn = jest.fn();
    document.getElementById('settingsbtn').addEventListener('click', fn);
    collapsedMenuItems().find((i) => i.label.endsWith('Settings')).onSelect();
    expect(fn).toHaveBeenCalledTimes(1);
  });

  test('the theme entry shows the icon the button currently has', () => {
    build();
    document.getElementById('themebtn').textContent = '☀';
    expect(collapsedMenuItems().find((i) => i.label.endsWith('Theme')).label).toBe('☀ Theme');
  });
});

describe('the phone menu lists only enabled, non-hidden plugins (#181)', () => {
  test('a disabled plugin has no button, a layout-hidden one carries the hidden class', () => {
    build(['cal-toggle']); // calendar disabled: its button is not mounted
    document.getElementById('pomo-toggle').classList.add('topbar-hidden');
    const ids = collapsedEntries().map((e) => e.elementId);
    expect(ids).not.toContain('cal-toggle');
    expect(ids).not.toContain('pomo-toggle');
    expect(ids).toContain('settingsbtn');
    document.getElementById('pomo-toggle').classList.remove('topbar-hidden');
    expect(collapsedEntries().map((e) => e.elementId)).toContain('pomo-toggle');
  });
});

describe('plugin items in the menu (#179)', () => {
  test('a registered plugin item is offered once its button is visible', async () => {
    const { addTopbarItem, removeTopbarItem } = await import('../../lib/prefs.js');
    addTopbarItem({ id: 'zed', elementId: 'zed-btn', label: 'Zed', icon: 'Z' });
    document.body.innerHTML = '<header class="topbar"><button id="zed-btn">Z</button></header>';
    expect(collapsedEntries().map((e) => e.elementId)).toEqual(['zed-btn']);
    removeTopbarItem('zed');
    expect(collapsedEntries()).toEqual([]);
  });
});
