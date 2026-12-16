/**
 * @jest-environment node
 */
// The plugin index and the precache block of sw.js are generated from web/plugins/ (#180).
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { pluginIds, renderIndex, renderSwBlock, expected } from '../../../scripts/gen-plugins.mjs';

const webDir = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const script = join(webDir, '..', 'scripts', 'gen-plugins.mjs');

function fixture(files) {
  const dir = mkdtempSync(join(tmpdir(), 'nr-genplug-'));
  mkdirSync(join(dir, 'plugins'), { recursive: true });
  writeFileSync(join(dir, 'sw.js'), 'a\n// BEGIN generated:plugins (scripts/gen-plugins.mjs, do not edit by hand)\nold\n// END generated:plugins\nb\n');
  for (const [name, body] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), body);
  }
  return dir;
}

test('the checked-in index.js and sw.js are in sync with web/plugins/', () => {
  const want = expected(webDir);
  expect(readFileSync(join(webDir, 'plugins/index.js'), 'utf8')).toBe(want.index);
  expect(readFileSync(join(webDir, 'sw.js'), 'utf8')).toBe(want.sw);
  expect(() => execFileSync('node', [script, '--check'], { stdio: 'pipe' })).not.toThrow();
});

test('every shipped plugin directory is registered and precached', () => {
  const ids = pluginIds(webDir);
  expect(ids).toEqual(expect.arrayContaining(['calendar', 'html-renderer', 'pomodoro']));
  const sw = readFileSync(join(webDir, 'sw.js'), 'utf8');
  for (const id of ids) expect(sw).toContain(`"/plugins/${id}/plugin.js"`);
  expect(renderIndex(ids)).toContain("from './pomodoro/plugin.js'");
});

describe('a new plugin directory', () => {
  let dir;
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  test('is listed, precached with its other files, and ignored when it has no plugin.js', () => {
    dir = fixture({ 'plugins/zed/plugin.js': 'export default {};', 'plugins/zed/zed.css': 'x', 'plugins/empty/readme.txt': 'x' });
    expect(pluginIds(dir)).toEqual(['zed']);
    const block = renderSwBlock(dir, ['zed']);
    expect(block).toContain('"/plugins/zed/plugin.js"');
    expect(block).toContain('"/plugins/zed/zed.css"');
    expect(block).not.toContain('empty');
    expect(renderIndex(['zed'])).toContain('export const UI_PLUGINS = [plugin_zed];');
  });

  test('a changed plugin file changes the cache version, an unchanged tree does not', () => {
    dir = fixture({ 'plugins/zed/plugin.js': 'export default {};' });
    const v = () => renderSwBlock(dir, ['zed']).match(/PLUGIN_VERSION = "(\w+)"/)[1];
    const before = v();
    expect(v()).toBe(before);
    writeFileSync(join(dir, 'plugins/zed/plugin.js'), 'export default { id: 1 };');
    expect(v()).not.toBe(before);
  });

  test('the expected sw.js lists the new plugin inside the markers and keeps the rest', () => {
    dir = fixture({ 'plugins/zed/plugin.js': 'export default {};' });
    const sw = expected(dir).sw;
    expect(sw).toContain('"/plugins/zed/plugin.js"');
    expect(sw.startsWith('a\n')).toBe(true);
    expect(sw.endsWith('\nb\n')).toBe(true);
  });

  test('a plugin.js without a default export is refused', () => {
    dir = fixture({ 'plugins/zed/plugin.js': 'export const zed = {};' });
    expect(() => pluginIds(dir)).toThrow(/default export/);
  });

  test('sw.js without the markers is an error', () => {
    dir = fixture({ 'plugins/zed/plugin.js': 'export default {};' });
    writeFileSync(join(dir, 'sw.js'), 'no markers');
    expect(() => expected(dir)).toThrow(/generated:plugins/);
  });
});
