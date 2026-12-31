import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createSettingsStore } from '../src/settingsStore.js';
import { settingsStore } from '../settings-store.js';

const KEY = 'last-light-settings';
/** A browser's storage of its own, optionally with settings already in it. */
function browser(initial) {
  const items = new Map(initial ? [[KEY, JSON.stringify(initial)]] : []);
  return { getItem: (key) => items.get(key) ?? null, setItem: (key, value) => { items.set(key, value); }, get saved() { return JSON.parse(items.get(KEY) ?? 'null'); } };
}
/** The game server's settings file behind a real HTTP server, mounted the way Vite does it. */
async function gameServer(t) {
  const folder = await mkdtemp(path.join(tmpdir(), 'last-light-')), file = path.join(folder, 'settings.json');
  let handle;
  settingsStore(file).configureServer({ middlewares: { use(route, handler) { assert.equal(route, '/settings'); handle = handler; } } });
  const web = http.createServer((request, response) => {
    const missing = () => { response.writeHead(404).end(); };
    if (!request.url.startsWith('/settings')) { missing(); return; }
    request.url = request.url.slice('/settings'.length) || '/';
    handle(request, response, missing);
  });
  await new Promise((resolve) => { web.listen(0, '127.0.0.1', resolve); });
  t.after(async () => { web.closeAllConnections(); web.close(); await rm(folder, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${web.address().port}`;
  return { base, fetch: (address, options) => fetch(base + address, options), read: async () => JSON.parse(await readFile(file, 'utf8')) };
}

test('settings changed in one browser are there in another, and in the file on disk', async (t) => {
  const server = await gameServer(t), first = createSettingsStore({ storage: browser(), fetch: server.fetch, delay: 0 });
  assert.equal(await first.load(), null);
  assert.equal(first.shared, true);
  assert.equal(first.save({ fov: 95, players: [{ device: 'auto' }] }), true);
  await first.flush();
  const { savedAt, ...stored } = await server.read();
  assert.deepEqual(stored, { fov: 95, players: [{ device: 'auto' }] });
  assert.ok(savedAt > 0);
  const second = await createSettingsStore({ storage: browser(), fetch: server.fetch }).load();
  assert.deepEqual([second.fov, second.players], [95, [{ device: 'auto' }]]);
});

test('the newer of file and browser counts, and a file that is behind catches up', async (t) => {
  const server = await gameServer(t), writer = createSettingsStore({ storage: browser(), fetch: server.fetch, delay: 0 });
  await writer.load(); writer.save({ fov: 70 }); await writer.flush();
  const { savedAt } = await server.read();
  const stale = createSettingsStore({ storage: browser({ fov: 110, savedAt: savedAt - 1000 }), fetch: server.fetch });
  assert.equal((await stale.load()).fov, 70, 'the file is newer');
  // Changed while the server was not running, or kept from before there was a file.
  for (const local of [{ fov: 100, savedAt: savedAt + 1000 }, { fov: 105, savedAt: savedAt + 2000 }]) {
    assert.equal((await createSettingsStore({ storage: browser(local), fetch: server.fetch }).load()).fov, local.fov);
    assert.deepEqual(await server.read(), local);
  }
  const fresh = await gameServer(t), old = { quality: 'low', sensitivity: 1.3 };
  assert.deepEqual(await createSettingsStore({ storage: browser(old), fetch: fresh.fetch }).load(), old);
  assert.deepEqual(await fresh.read(), old, 'settings from before the file are moved into it');
});

test('without the game server the browser keeps the settings on its own', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const page = () => Promise.resolve(new Response('<!doctype html>', { status: 200, headers: { 'content-type': 'text/html' } }));
  for (const fetch of [page, () => Promise.reject(new Error('offline')), () => Promise.resolve(new Response('', { status: 404 }))]) {
    const storage = browser({ fov: 85 }), store = createSettingsStore({ storage, fetch });
    assert.equal((await store.load()).fov, 85);
    assert.equal(store.shared, false);
    assert.equal(store.save({ fov: 90 }), true);
    assert.equal(storage.saved.fov, 90);
  }
  const blocked = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } };
  const nowhere = createSettingsStore({ storage: blocked, fetch: page });
  assert.equal(await nowhere.load(), null);
  assert.equal(nowhere.save({ fov: 90 }), false, 'the caller can tell the player');
});

test('the settings file only accepts settings from the game itself', async (t) => {
  const server = await gameServer(t), put = (body, headers = {}) => server.fetch('/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json', ...headers }, body });
  assert.equal((await put('{"fov":80}', { Origin: 'https://example.com' })).status, 403);
  assert.equal((await put('[1,2]')).status, 400);
  assert.equal((await put('not json')).status, 400);
  assert.equal(await (await server.fetch('/settings')).json(), null, 'nothing was written');
  assert.equal((await put('{"fov":80}', { Origin: server.base })).status, 200);
  assert.deepEqual(await server.read(), { fov: 80 });
  assert.equal((await server.fetch('/settings/other')).status, 404);
});
