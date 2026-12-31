// Vite plugin: keeps the game's settings in a file next to the game. A browser only remembers them for one address, so
// another port, "localhost" instead of "127.0.0.1" or a second browser would each start from scratch.
// See src/settingsStore.js for the page's side.
//
// GET /settings   the stored settings as JSON, null as long as nothing was saved
// PUT /settings   stores the JSON object in the body

import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const LIMIT = 256 * 1024;

export function settingsStore(file = fileURLToPath(new URL('./settings.local.json', import.meta.url))) {
  let writing = Promise.resolve();
  async function body(request) {
    const chunks = [];
    let size = 0;
    for await (const chunk of request) {
      size += chunk.length;
      if (size > LIMIT) return null;
      chunks.push(chunk);
    }
    return Buffer.concat(chunks).toString('utf8');
  }
  const sameSite = ({ origin, host }) => {
    if (!origin) return true;
    try { return new URL(origin).host === host; } catch { return false; }
  };

  async function handle(request, response, next) {
    if (new URL(request.url, 'http://localhost').pathname !== '/') { next(); return; }
    const send = (status, text) => {
      response.writeHead(status, { 'Cache-Control': 'no-store', ...(text ? { 'Content-Type': 'application/json' } : {}) });
      response.end(text);
    };
    if (request.method === 'GET') {
      await writing;
      try { send(200, await readFile(file, 'utf8')); } catch { send(200, 'null'); }
    } else if (request.method === 'PUT') {
      // Only the game's own page may write; other sites open in the browser are turned away.
      if (!sameSite(request.headers)) { send(403); return; }
      let value;
      try { value = JSON.parse(await body(request)); } catch { send(400); return; }
      if (!value || typeof value !== 'object' || Array.isArray(value)) { send(400); return; }
      const write = writing.then(() => writeFile(file, `${JSON.stringify(value, null, 2)}\n`));
      writing = write.catch(() => {});
      try { await write; send(200, 'true'); } catch (error) { console.warn('Could not write the settings file:', error.message); send(500); }
    } else send(405);
  }
  const mount = (server) => { server.middlewares.use('/settings', handle); };
  return { name: 'settings-store', configureServer: mount, configurePreviewServer: mount };
}
