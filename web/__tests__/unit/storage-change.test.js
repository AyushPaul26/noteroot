import { jest } from '@jest/globals';
import {
  checkStorageChange, confirmStorageChange, cancelStorageChange, readStorageChange,
  renderChangeOptions, STATE_TEXT,
} from '../../lib/storage-change.js';

const loc = { endpoint: 'https://s3.example.com/', bucket: 'b', region: 'r', pathStyle: true };

function fakeFetch(status, body) {
  return jest.fn(async () => ({ ok: status < 300, status, json: async () => body }));
}

describe('storage change client (#252)', () => {
  test('check posts the location as JSON with the CSRF header and returns the answer', async () => {
    const f = fakeFetch(200, { state: 'empty', options: [] });
    const out = await checkStorageChange(loc, f);
    expect(out.state).toBe('empty');
    const [url, init] = f.mock.calls[0];
    expect(url).toBe('/api/v1/storage/change');
    expect(init.method).toBe('POST');
    expect(init.headers['X-CSRF-Token']).toBe('1');
    expect(JSON.parse(init.body)).toEqual(loc);
  });

  test('confirm sends the choice; a refusal throws the server message', async () => {
    const ok = fakeFetch(200, { restartRequired: true });
    await confirmStorageChange(loc, 'start_fresh', ok);
    expect(JSON.parse(ok.mock.calls[0][1].body).choice).toBe('start_fresh');
    expect(ok.mock.calls[0][0]).toBe('/api/v1/storage/change/confirm');
    await expect(confirmStorageChange(loc, 'attach', fakeFetch(409, { error: 'attach refused: x' })))
      .rejects.toThrow('attach refused: x');
    await expect(checkStorageChange(loc, fakeFetch(502, {})))
      .rejects.toThrow('502');
  });

  test('read and cancel use GET and DELETE', async () => {
    const g = fakeFetch(200, { pending: true });
    expect((await readStorageChange(g)).pending).toBe(true);
    expect(g.mock.calls[0][0]).toBe('/api/v1/storage/change');
    const d = fakeFetch(200, { pending: false });
    await cancelStorageChange(d);
    expect(d.mock.calls[0][1].method).toBe('DELETE');
  });

  test('options render as text; unavailable ones are disabled and explain why', () => {
    const box = document.createElement('div');
    const onPick = jest.fn();
    renderChangeOptions(box, {
      state: 'other',
      options: [
        { choice: 'migrate', available: false, reason: 'Migration is not available yet (#253).' },
        { choice: 'start_fresh', available: false, reason: 'Start fresh needs an empty location.' },
        { choice: 'attach', available: true },
      ],
    }, onPick);
    expect(box.textContent).toContain(STATE_TEXT.other);
    const btns = [...box.querySelectorAll('button')];
    expect(btns.map((b) => b.disabled)).toEqual([true, true, false]);
    expect(box.textContent).toContain('Start fresh needs an empty location.');
    btns[2].click();
    expect(onPick).toHaveBeenCalledWith('attach');
  });

  test('a missing answer renders nothing', () => {
    const box = document.createElement('div');
    box.textContent = 'old';
    renderChangeOptions(box, null, () => {});
    expect(box.textContent).toBe('');
  });
});
