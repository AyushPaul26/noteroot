/**
 * Settings tells plugins from integrations (#182, ADR 0010).
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const html = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'index.html'), 'utf8');
const doc = new DOMParser().parseFromString(html, 'text/html');
const section = (id) => doc.getElementById(id);
const text = (el) => el.textContent.replace(/\s+/g, ' ');

test('Plugins and Integrations are separate, labelled areas', () => {
  expect(section('set-plugins').querySelector('h3').textContent).toBe('Plugins');
  expect(section('set-integrations').querySelector('h3').textContent).toBe('Integrations');
  expect(section('set-plugins').contains(section('set-integrations'))).toBe(false);
  const nav = [...doc.querySelectorAll('.settings-nav button')].map((b) => [b.dataset.target, b.textContent]);
  expect(nav).toEqual(expect.arrayContaining([['set-integrations', 'Integrations'], ['set-plugins', 'Plugins']]));
});

test('the per-notebook toggles are under "Front-end plugins", apart from server-side (Lua) plugins', () => {
  const heads = [...section('set-plugins').querySelectorAll('h4')].map((h) => h.textContent);
  expect(heads).toEqual(['Front-end plugins', 'Server-side (Lua) plugins']);
  const kids = [...section('set-plugins').children];
  const at = (sel) => kids.findIndex((k) => k.matches(sel) || k.querySelector(sel));
  const fe = kids.findIndex((k) => k.textContent === 'Front-end plugins');
  const lua = kids.findIndex((k) => k.textContent === 'Server-side (Lua) plugins');
  expect(at('#ui-plugins-list')).toBeGreaterThan(fe);
  expect(at('#ui-plugins-list')).toBeLessThan(lua);
  expect(at('#lua-plugins-list')).toBeGreaterThan(lua);
});

test('every integration setting is labelled as an integration, never as a plugin', () => {
  const integrations = section('set-integrations');
  const intro = text(integrations.querySelector('.help-text'));
  expect(intro).toMatch(/not plugins/);
  for (const row of integrations.querySelectorAll('.setting')) {
    expect(text(row)).not.toMatch(/plugin/i);
  }
  for (const name of ['S3', 'Slink', 'Karakeep']) expect(text(integrations)).toContain(name);
});

test('the plugins area points at integrations for external services', () => {
  expect(text(section('set-plugins').querySelector('.help-text'))).toMatch(/Karakeep, Slink, S3, webhooks.*Integrations/);
});

test('no UI string calls a Lua plugin just a "Lua plugin"', () => {
  const app = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'app.js'), 'utf8');
  expect(app).not.toMatch(/["'`][^"'`\n]*\bLua plugins? (reloaded|found)/);
  expect(html).not.toMatch(/>Reload Lua plugins</);
});
