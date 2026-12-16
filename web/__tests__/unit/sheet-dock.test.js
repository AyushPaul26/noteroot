/**
 * Phone dock: one view of a side sheet at a time (ADR 0011).
 */
import { jest } from '@jest/globals';
import { createDock, OFF_CLASS } from '../../lib/sheet-dock.js';

function setup({ hiddenTags = false } = {}) {
  document.body.innerHTML = `
    <aside id="root">
      <nav id="tree"></nav>
      <div id="tags" ${hiddenTags ? 'hidden' : ''}></div>
      <div id="trash"></div>
    </aside>`;
  const root = document.getElementById('root');
  const el = (id) => document.getElementById(id);
  const onSelect = jest.fn();
  const dock = createDock({
    root,
    label: 'Sidebar views',
    onSelect,
    views: [
      { id: 'notes', label: 'Notes', icon: 'N', els: [el('tree')], always: true },
      { id: 'tags', label: 'Tags', icon: 'T', els: [el('tags')] },
      { id: 'trash', label: 'Trash', icon: 'X', els: [el('trash')] },
    ],
  });
  return { root, dock, onSelect, el };
}

const tick = () => new Promise((r) => setTimeout(r, 0));
const tab = (root, id) => root.querySelector(`.dock-tab[data-dock-view="${id}"]`);

test('the first view is active and the others are switched off', () => {
  const { root, dock, el } = setup();
  expect(dock.active()).toBe('notes');
  expect(root.dataset.dockView).toBe('notes');
  expect(el('tree').classList.contains(OFF_CLASS)).toBe(false);
  expect(el('tags').classList.contains(OFF_CLASS)).toBe(true);
  expect(el('trash').classList.contains(OFF_CLASS)).toBe(true);
});

test('the bar is an accessible tablist with one selected tab', () => {
  const { root } = setup();
  const bar = root.querySelector('.dock');
  expect(bar.getAttribute('role')).toBe('tablist');
  expect(bar.getAttribute('aria-label')).toBe('Sidebar views');
  expect(tab(root, 'notes').getAttribute('aria-selected')).toBe('true');
  expect(tab(root, 'tags').getAttribute('aria-selected')).toBe('false');
  expect(tab(root, 'tags').tabIndex).toBe(-1);
  expect(tab(root, 'notes').textContent).toBe('NNotes');
});

test('tapping a tab shows that view and tells the caller once', () => {
  const { root, dock, onSelect, el } = setup();
  tab(root, 'trash').click();
  expect(dock.active()).toBe('trash');
  expect(el('trash').classList.contains(OFF_CLASS)).toBe(false);
  expect(el('tree').classList.contains(OFF_CLASS)).toBe(true);
  tab(root, 'trash').click();
  expect(onSelect).toHaveBeenCalledTimes(1);
  expect(onSelect).toHaveBeenCalledWith('trash');
});

test('selecting an unknown or unavailable view does nothing', () => {
  const { dock } = setup({ hiddenTags: true });
  expect(dock.select('nope')).toBe(false);
  expect(dock.select('tags')).toBe(false);
  expect(dock.active()).toBe('notes');
});

test('a hidden section has no tab, and the bar hides when only one view is left', async () => {
  const { root, el } = setup({ hiddenTags: true });
  expect(tab(root, 'tags').hidden).toBe(true);
  expect(root.querySelector('.dock').hidden).toBe(false);
  el('trash').hidden = true;
  await tick();
  expect(root.querySelector('.dock').hidden).toBe(true);
});

test('a section that appears gets its tab; one switched off in Settings loses it', async () => {
  const { root, el } = setup({ hiddenTags: true });
  el('tags').hidden = false;
  await tick();
  expect(tab(root, 'tags').hidden).toBe(false);
  el('tags').classList.add('sidebar-section-off');
  await tick();
  expect(tab(root, 'tags').hidden).toBe(true);
});

test('when the active view disappears the first available one takes over', async () => {
  const { root, dock, el } = setup();
  dock.select('tags');
  el('tags').hidden = true;
  await tick();
  expect(dock.active()).toBe('notes');
  expect(root.dataset.dockView).toBe('notes');
});

test('without an always-on view the first available one is used', () => {
  document.body.innerHTML = '<aside id="r"><div id="a" hidden></div><div id="b"></div></aside>';
  const r = document.getElementById('r');
  const dock = createDock({
    root: r,
    label: 'Panel views',
    views: [
      { id: 'a', label: 'A', icon: 'a', els: [document.getElementById('a')] },
      { id: 'b', label: 'B', icon: 'b', els: [document.getElementById('b')] },
    ],
  });
  expect(dock.active()).toBe('b');
  expect(r.querySelector('.dock').hidden).toBe(true);
});

test('arrow keys, Home and End move between the available tabs', () => {
  const { root, dock } = setup({ hiddenTags: true });
  const key = (id, k) => tab(root, id).dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
  key('notes', 'ArrowRight');
  expect(dock.active()).toBe('trash');
  expect(document.activeElement).toBe(tab(root, 'trash'));
  key('trash', 'ArrowRight');
  expect(dock.active()).toBe('notes');
  key('notes', 'ArrowLeft');
  expect(dock.active()).toBe('trash');
  key('trash', 'Home');
  expect(dock.active()).toBe('notes');
  key('notes', 'End');
  expect(dock.active()).toBe('trash');
  key('trash', 'a');
  expect(dock.active()).toBe('trash');
});

test('destroy removes the bar and gives every element back', () => {
  const { root, dock, el } = setup();
  dock.destroy();
  expect(root.querySelector('.dock')).toBeNull();
  expect(root.dataset.dockView).toBeUndefined();
  expect(el('tags').classList.contains(OFF_CLASS)).toBe(false);
});

test('with nothing available the default view stays current and the bar is hidden', () => {
  document.body.innerHTML = '<aside id="r"><div id="a" hidden></div><div id="b" hidden></div></aside>';
  const r = document.getElementById('r');
  const dock = createDock({
    root: r,
    label: 'x',
    views: [
      { id: 'a', label: 'A', icon: 'a', els: [document.getElementById('a')] },
      { id: 'b', label: 'B', icon: 'b', els: [document.getElementById('b')] },
    ],
  });
  expect(dock.active()).toBe('a');
  expect(r.querySelector('.dock').hidden).toBe(true);
});

test('each tab points at the ids of its view elements', () => {
  const { root } = setup();
  expect(tab(root, 'notes').getAttribute('aria-controls')).toBe('tree');
  expect(tab(root, 'tags').getAttribute('aria-controls')).toBe('tags');
});

test('a view whose elements have no ids gets no aria-controls', () => {
  document.body.innerHTML = '<aside id="r"><div></div><div></div></aside>';
  const r = document.getElementById('r');
  const [a, b] = r.querySelectorAll('div');
  createDock({ root: r, label: 'x', views: [
    { id: 'a', label: 'A', icon: 'a', els: [a], always: true },
    { id: 'b', label: 'B', icon: 'b', els: [b], always: true },
  ] });
  expect(tab(r, 'a').hasAttribute('aria-controls')).toBe(false);
});
