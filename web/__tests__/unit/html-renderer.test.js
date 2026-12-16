import { htmlRendererPlugin } from '../../plugins/html-renderer/plugin.js';

let handle;
afterEach(() => {
  handle?.destroy();
  handle = null;
  document.body.innerHTML = '';
});

const note = (inner) => {
  document.body.innerHTML = `<div id="note">${inner}</div>`;
};
const block = '<pre><code class="language-html">&lt;b&gt;hi&lt;/b&gt;</code></pre>';

test('init is a no-op without a note element', () => {
  handle = htmlRendererPlugin.init('n');
  expect(document.querySelector('iframe')).toBeNull();
});

test('renders html blocks as sandboxed iframes immediately', () => {
  note(block);
  handle = htmlRendererPlugin.init('n');
  const frame = document.querySelector('iframe.html-plugin-frame');
  expect(frame.srcdoc).toBe('<b>hi</b>');
  expect(String(frame.sandbox)).toBe('allow-scripts');
  expect(frame.getAttribute('title')).toBe('HTML preview');
  expect(document.querySelector('pre').hidden).toBe(true);
  expect(frame.nextElementSibling.textContent).toBe('Show source');
});

test('ignores non-html blocks and bare pre elements', () => {
  note('<pre><code class="language-js">x</code></pre><pre>plain</pre>');
  handle = htmlRendererPlugin.init('n');
  expect(document.querySelector('iframe')).toBeNull();
});

test('an empty html block renders an empty frame', () => {
  note('<pre><code class="language-html"></code></pre>');
  handle = htmlRendererPlugin.init('n');
  expect(document.querySelector('iframe').srcdoc).toBe('');
});

test('toggle swaps between rendered and source', () => {
  note(block);
  handle = htmlRendererPlugin.init('n');
  const frame = document.querySelector('iframe');
  const pre = document.querySelector('pre');
  const btn = document.querySelector('.html-plugin-toggle');
  btn.click();
  expect(frame.hidden).toBe(true);
  expect(pre.hidden).toBe(false);
  expect(btn.textContent).toBe('Show rendered');
  btn.click();
  expect(frame.hidden).toBe(false);
  expect(pre.hidden).toBe(true);
  expect(btn.textContent).toBe('Show source');
});

test('noteread re-applies once per block and destroy stops listening', () => {
  note('');
  handle = htmlRendererPlugin.init('n');
  document.getElementById('note').innerHTML = block;
  document.dispatchEvent(new Event('noteread'));
  document.dispatchEvent(new Event('noteread'));
  expect(document.querySelectorAll('iframe')).toHaveLength(1);
  handle.destroy();
  document.getElementById('note').innerHTML = block;
  document.dispatchEvent(new Event('noteread'));
  expect(document.querySelectorAll('iframe')).toHaveLength(0);
});
