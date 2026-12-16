/**
 * Front-end plugin contract and registry (#179).
 */
import { jest } from '@jest/globals';
import { createRegistry, validateManifest, CONTRIBUTION_TYPES } from '../../lib/plugin-registry.js';
import { TOPBAR_ITEMS, addTopbarItem, removeTopbarItem, getTopbarLayout, setTopbarLayout } from '../../lib/prefs.js';
import { renderTopbarSettings } from '../../lib/topbar-settings.js';
import { calendarPlugin } from '../../plugins/calendar/plugin.js';
import { pomodoroPlugin } from '../../plugins/pomodoro/plugin.js';
import { htmlRendererPlugin } from '../../plugins/html-renderer/plugin.js';

const manifest = (over = {}) => ({
  id: 'demo', name: 'Demo', description: 'A demo plugin', kind: 'ui',
  contributes: { topbarItem: { id: 'demo', elementId: 'demo-btn', label: 'Demo', icon: 'D' } },
  init() {},
  ...over,
});

let log;
let registry;
beforeEach(() => {
  window.localStorage.clear();
  log = { warn: jest.fn() };
  registry = createRegistry({ log, topbar: { add: addTopbarItem, remove: removeTopbarItem } });
});
afterEach(() => removeTopbarItem('demo'));

describe('validateManifest', () => {
  test.each([
    ['not an object', null, /not an object/],
    ['an array', [], /not an object/],
    ['a bad id', manifest({ id: 'Bad Id' }), /id must be/],
    ['no name', manifest({ name: ' ' }), /name is required/],
    ['no description', manifest({ description: undefined }), /description is required/],
    ['an unknown kind', manifest({ kind: 'lua' }), /kind must be/],
    ['no init', manifest({ init: undefined }), /init/],
    ['a destroy that is not a function', manifest({ destroy: 1 }), /destroy/],
    ['no contributes', manifest({ contributes: undefined }), /contributes is required/],
    ['a sidebar section', manifest({ contributes: { sidebarSection: { id: 'x' } } }), /"sidebarSection" is not allowed/],
    ['a status-bar field', manifest({ contributes: { statusBarField: { id: 'x' } } }), /"statusBarField" is not allowed/],
    ['a contribution that is not an object', manifest({ contributes: { panel: 'x' } }), /must be an object/],
    ['an incomplete top bar item', manifest({ contributes: { topbarItem: { id: 'a' } } }), /topbarItem needs/],
    ['capabilities that are not an object', manifest({ capabilities: 'x' }), /capabilities must be an object/],
    ['an integration that is not a name', manifest({ capabilities: { integration: 3 } }), /integration/],
  ])('rejects %s', (_n, m, re) => {
    expect(validateManifest(m)).toMatch(re);
  });

  test('accepts a valid manifest, with or without contributions and capabilities', () => {
    expect(validateManifest(manifest())).toBeNull();
    expect(validateManifest(manifest({ contributes: {} }))).toBeNull();
    expect(validateManifest(manifest({ contributes: { panel: { id: 'p' }, floatingWidget: { id: 'w' } }, capabilities: { integration: 'karakeep' }, destroy() {} }))).toBeNull();
    expect(CONTRIBUTION_TYPES).toEqual(['topbarItem', 'panel', 'floatingWidget']);
  });
});

describe('registry', () => {
  test('a valid plugin is listed with its contributions and gets its top bar item', () => {
    expect(registry.register(manifest())).toEqual({ ok: true });
    expect(registry.list().map((p) => p.id)).toEqual(['demo']);
    expect(registry.get('demo').contributes.topbarItem.elementId).toBe('demo-btn');
    expect(TOPBAR_ITEMS.map((i) => i.id)).toContain('demo');
    expect(registry.pluginForTopbarItem('demo').id).toBe('demo');
    expect(registry.pluginForTopbarItem('theme')).toBeUndefined();
  });

  test('an invalid or disallowed manifest is rejected with a logged reason and others still load', () => {
    const bad = registry.register(manifest({ id: 'side', contributes: { sidebarSection: { id: 's' } } }));
    expect(bad.ok).toBe(false);
    expect(log.warn).toHaveBeenCalledWith('[plugin-registry] manifest rejected', { id: 'side', reason: expect.stringContaining('not allowed') });
    expect(registry.register(manifest()).ok).toBe(true);
    expect(registry.list().map((p) => p.id)).toEqual(['demo']);
    expect(registry.register(null).ok).toBe(false);
    expect(log.warn).toHaveBeenLastCalledWith('[plugin-registry] manifest rejected', { id: undefined, reason: expect.any(String) });
  });

  test('a second plugin with the same id, or the same top bar id, is rejected', () => {
    registry.register(manifest());
    expect(registry.register(manifest()).reason).toMatch(/already registered/);
    const clash = manifest({ id: 'other' }); // same top bar item id "demo"
    expect(registry.register(clash).reason).toMatch(/top bar item id is already in use/);
    expect(registry.list()).toHaveLength(1);
  });

  test('without a top bar adapter the item is simply not added', () => {
    const bare = createRegistry({ log });
    expect(bare.register(manifest()).ok).toBe(true);
    expect(bare.unregister('demo')).toBe(true);
  });

  test('unregistering removes the top bar item and Settings row; others keep their saved order', () => {
    addTopbarItem({ id: 'calendar', elementId: 'cal-toggle', label: 'Calendar', icon: 'C' });
    registry.register(manifest());
    setTopbarLayout({ order: ['help', 'demo', 'theme', 'calendar'], hidden: ['theme'] });
    const box = document.createElement('div');
    renderTopbarSettings(box);
    expect(box.querySelector('.topbar-row[data-id="demo"]')).not.toBeNull();

    const events = [];
    const withEvents = createRegistry({ log, topbar: { add: addTopbarItem, remove: removeTopbarItem }, onChange: (e) => events.push(e) });
    withEvents.register(manifest({ id: 'demo2', contributes: {} }));
    expect(withEvents.unregister('demo2')).toBe(true);
    expect(events).toEqual([{ type: 'register', id: 'demo2' }, { type: 'unregister', id: 'demo2' }]);

    expect(registry.unregister('demo')).toBe(true);
    expect(registry.unregister('demo')).toBe(false);
    renderTopbarSettings(box);
    expect(box.querySelector('.topbar-row[data-id="demo"]')).toBeNull();
    expect(getTopbarLayout()).toEqual({ order: ['help', 'theme', 'calendar'], hidden: ['theme'] });
    removeTopbarItem('calendar');
  });
});

describe('built-in plugins satisfy the contract', () => {
  test.each([calendarPlugin, pomodoroPlugin, htmlRendererPlugin])('$id', (p) => {
    expect(validateManifest(p)).toBeNull();
  });

  test('calendar and pomodoro contribute their top bar items, the renderer none', () => {
    expect(calendarPlugin.contributes.topbarItem.elementId).toBe('cal-toggle');
    expect(pomodoroPlugin.contributes.topbarItem.elementId).toBe('pomo-toggle');
    expect(Object.keys(htmlRendererPlugin.contributes)).toEqual([]);
  });
});

describe('saved state under the old storage keys still applies (#181)', () => {
  test('enablement per notebook and per-user preferences survive the move onto the contract', async () => {
    const { getUiPluginEnabled, getUiPluginPrefs, syncUiPlugins, destroyAllUiPlugins } = await import('../../lib/ui-plugins.js');
    window.localStorage.setItem('noteroot_uiplugins_nb', JSON.stringify({ demo: true }));
    window.localStorage.setItem('noteroot_uipluginprefs', JSON.stringify({ pomodoro: { workMinutes: 30 } }));
    expect(getUiPluginPrefs('pomodoro')).toEqual({ workMinutes: 30 });
    expect(getUiPluginEnabled('nb', 'demo')).toBe(true);
    expect(getUiPluginEnabled('nb', 'calendar')).toBe(false);

    const init = jest.fn(() => ({ destroy() {} }));
    registry.register(manifest({ init }));
    registry.register(manifest({ id: 'off', contributes: {}, init: jest.fn() }));
    await syncUiPlugins('nb', registry.list());
    expect(init).toHaveBeenCalledWith('nb');
    expect(registry.get('off').init).not.toHaveBeenCalled();
    destroyAllUiPlugins();
  });
});
