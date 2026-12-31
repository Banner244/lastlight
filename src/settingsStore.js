// Where the settings are kept. A browser only remembers them for one address: another port or a second browser starts
// from scratch. The local game server therefore also keeps them in a file (settings-store.js), and the newer of the two
// counts. Without that server, on a plain web host, the browser's own storage is all there is.

const KEY = 'last-light-settings', ADDRESS = '/settings';
const record = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : null);
const savedAt = (saved) => Number(saved?.savedAt) || 0;

/** storage: the browser's localStorage; fetch: reaches the game server; delay: milliseconds changes are collected before the file is written. */
export function createSettingsStore({ storage = globalThis.localStorage, fetch = globalThis.fetch?.bind(globalThis), delay = 400 } = {}) {
  let shared = false, pending = null, timer = null;
  const write = (text) => fetch(ADDRESS, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: text, keepalive: true })
    .then((response) => { if (!response.ok) throw new Error(`the game server answered ${response.status}`); })
    .catch((error) => console.warn('Could not write the settings file:', error));
  function flush() {
    clearTimeout(timer); timer = null;
    if (pending === null) return Promise.resolve();
    const text = pending;
    pending = null;
    return write(text);
  }

  return {
    /** True when the settings also go into the file on this computer. Known after load(). */
    get shared() { return shared; },
    /** The settings saved last, as they were stored, or null. */
    async load() {
      let local = null, file = null;
      try { local = record(JSON.parse(storage.getItem(KEY))); } catch (error) { console.warn('Could not read the browser settings:', error); }
      try {
        const response = await fetch(ADDRESS, { cache: 'no-store' });
        // Any other server answers with an error or with its start page.
        shared = Boolean(response.ok && response.headers.get('content-type')?.includes('application/json'));
        if (shared) file = record(await response.json().catch(() => null));
      } catch { shared = false; }
      if (file && savedAt(file) >= savedAt(local)) return file;
      // From before there was a file, or changed while the server was away: the file catches up.
      if (local && shared) await write(JSON.stringify(local));
      return local;
    },
    /** Stores the settings. Returns false when they could be kept nowhere. */
    save(settings) {
      const text = JSON.stringify({ ...settings, savedAt: Date.now() });
      let kept = shared;
      try { storage.setItem(KEY, text); kept = true; } catch (error) { console.warn('Could not persist the browser settings:', error); }
      if (shared) { pending = text; timer ??= setTimeout(flush, delay); }
      return kept;
    },
    /** Writes what is still waiting, for when the page is about to close. */
    flush,
  };
}
