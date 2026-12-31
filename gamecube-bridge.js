// Vite plugin: reads Nintendo's GameCube controller adapter (WUP-028) over USB and streams its reports to the game.
// Windows only hands the adapter to programs using the WinUSB driver (the one installed with Zadig for Dolphin), and
// browsers will not open it themselves, so the game server does. See src/gamecube.js for the page's side.
//
// GET  /gamecube/events            server-sent events: `status` ({ state, detail }) and `report` (37 bytes as hex)
// POST /gamecube/rumble?port=0&ms=200
//
// The adapter is only held while a page is listening, so Dolphin can use it the rest of the time.

const VENDOR = 0x057e, PRODUCT = 0x0337, START = 0x13, RUMBLE = 0x11;
const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

export function gameCubeBridge() {
  const clients = new Set(), rumbleUntil = [0, 0, 0, 0];
  let running = false, device = null, output = 0, status = { state: 'connecting', detail: '' }, lastReport = '', rumbleTimer = null;

  const send = (client, event, data) => client.write(`event: ${event}\ndata: ${data}\n\n`);
  const broadcast = (event, data) => { for (const client of clients) send(client, event, data); };
  function setStatus(state, detail = '') {
    if (status.state === state && status.detail === detail) return;
    status = { state, detail };
    broadcast('status', JSON.stringify(status));
  }

  async function applyRumble() {
    clearTimeout(rumbleTimer);
    if (!device) return;
    const now = Date.now(), on = rumbleUntil.map((until) => Number(until > now));
    try { await device.transferOut(output, new Uint8Array([RUMBLE, ...on])); } catch { return; }
    const next = Math.min(...rumbleUntil.filter((until) => until > now));
    if (Number.isFinite(next)) rumbleTimer = setTimeout(applyRumble, next - now);
  }

  /** Holds the adapter for as long as somebody listens. Returns true when it could not, so the caller tries again later. */
  async function read(usb) {
    const found = await usb.findDeviceByIds(VENDOR, PRODUCT);
    if (!found) { setStatus('missing'); return true; }
    let input;
    try {
      await found.open();
      if (!found.configuration) await found.selectConfiguration(1);
      const [face] = found.configuration.interfaces, { endpoints } = face.alternate;
      await found.claimInterface(face.interfaceNumber);
      input = endpoints.find(({ direction }) => direction === 'in').endpointNumber;
      output = endpoints.find(({ direction }) => direction === 'out').endpointNumber;
      await found.transferOut(output, new Uint8Array([START]));
      device = found;
    } catch (error) {
      // Found but not ours to open: another program holds it.
      setStatus('busy', String(error.message ?? error));
      try { await found.close(); } catch { /* was never open */ }
      return true;
    }
    setStatus('ready');
    let lost = false;
    try {
      while (clients.size) {
        const { data } = await device.transferIn(input, 37);
        if (data?.byteLength !== 37) continue;
        const report = Buffer.from(data.buffer, data.byteOffset, 37).toString('hex');
        if (report !== lastReport) { lastReport = report; broadcast('report', report); }
      }
    } catch (error) {
      lost = true; setStatus('missing', String(error.message ?? error)); // unplugged while playing
    } finally {
      rumbleUntil.fill(0); await applyRumble();
      const closing = device; device = null; lastReport = '';
      try { await closing.close(); } catch { /* already gone */ }
    }
    return lost;
  }

  async function run() {
    if (running) return;
    running = true;
    let usb;
    try { ({ usb } = (await import('usb')).default); } catch (error) { setStatus('unavailable', `The "usb" package could not be loaded: ${error.message}`); }
    while (usb && clients.size) {
      let failed = true;
      try { failed = await read(usb); } catch (error) { setStatus('busy', String(error.message ?? error)); }
      if (failed && clients.size) await wait(1500);
    }
    running = false;
    if (usb) status = { state: 'connecting', detail: '' };
  }

  function handle(request, response, next) {
    const url = new URL(request.url, 'http://localhost');
    if (url.pathname === '/events') {
      response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive' });
      request.socket.setNoDelay(true);
      response.write('retry: 1500\n\n');
      send(response, 'status', JSON.stringify(status));
      if (lastReport) send(response, 'report', lastReport);
      clients.add(response);
      request.on('close', () => clients.delete(response));
      run();
    } else if (url.pathname === '/rumble' && request.method === 'POST') {
      const port = Number(url.searchParams.get('port')), length = Math.min(1000, Number(url.searchParams.get('ms')) || 0);
      if (port >= 0 && port < 4 && length > 0) { rumbleUntil[port] = Date.now() + length; applyRumble(); }
      response.writeHead(204).end();
    } else next();
  }
  const mount = (server) => { server.middlewares.use('/gamecube', handle); };
  return { name: 'gamecube-bridge', configureServer: mount, configurePreviewServer: mount };
}
