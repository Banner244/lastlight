// Weapons and bullet hits are real recordings (public/assets/audio, cut by art/build_sounds.py); everything else is synthesised at runtime.
const SAMPLES = [
  'pistol-1', 'pistol-2', 'pistol-3', 'rifle-1', 'rifle-2', 'rifle-3', 'rifle-4', 'pistol-out', 'pistol-in', 'pistol-slide', 'pistol-draw',
  'rifle-out', 'rifle-in', 'rifle-bolt', 'rifle-draw', 'dry-fire', 'casing-1', 'casing-2', 'knife-draw', 'knife-clank-1', 'knife-clank-2',
  'hit-body-1', 'hit-body-2', 'hit-body-3', 'hit-head-1', 'hit-head-2', 'head-burst', 'explosion',
];
export async function loadSamples() {
  const Offline = globalThis.OfflineAudioContext || globalThis.webkitOfflineAudioContext;
  if (!Offline) return {}; // no game audio at all in this browser; unlockAudio tells the player
  const decoder = new Offline(2, 1, 44100);
  return Object.fromEntries(await Promise.all(SAMPLES.map(async (name) => {
    const response = await fetch(`/assets/audio/${name}.flac`);
    // Vite answers with the start page for files that were added to public/ after it started.
    if (!response.ok || response.headers.get('content-type')?.includes('text/html')) throw new Error(`Sound ${name}.flac was not found, restart the dev server`);
    return [name, await decoder.decodeAudioData(await response.arrayBuffer())];
  })));
}

// Moments of the reload clips (share of their length) at which the hand does something you can hear, measured on the magazine and slide bones.
const RELOADS = [
  { chambered: { 'pistol-out': 0.14, 'pistol-in': 0.545 }, empty: { 'pistol-out': 0.11, 'pistol-in': 0.42, 'pistol-slide': 0.8 } },
  { chambered: { 'rifle-out': 0.245, 'rifle-in': 0.57 }, empty: { 'rifle-out': 0.22, 'rifle-in': 0.545, 'rifle-bolt': 0.7 } },
];
// Seconds from the start of a recording to its loudest click.
const LEAD = { 'pistol-out': 0.03, 'pistol-in': 0.1, 'pistol-slide': 0.03, 'rifle-out': 0.15, 'rifle-in': 0.055, 'rifle-bolt': 0.03 };
// Active sources above which background (ambient) and secondary (detail) sounds are skipped. Weapons, hits and alerts always play.
const LIMIT = { ambient: 40, detail: 70 };

export function createAudio(samples = {}) {
  let ctx = null, master, effects, dry, reverb, noiseBuffer, ambience = null, enabled = true;
  let volume = { master: 1, effects: 1, ambience: 1 };
  let fireSource = null, crackleTimer = 0, distantTimer = 6, lastShot = null, lastTake = 0;
  const random = (min, max) => min + Math.random() * (max - min);

  function attach(context) {
    if (ctx === context || !context) return;
    ctx = context;
    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.value = -16; compressor.knee.value = 12; compressor.ratio.value = 4;
    master = ctx.createGain(); master.gain.value = enabled ? 0.9 * volume.master : 0;
    master.connect(compressor); compressor.connect(ctx.destination);
    effects = ctx.createGain(); effects.gain.value = volume.effects; effects.connect(master);
    dry = ctx.createGain(); dry.connect(effects);
    noiseBuffer = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const data = noiseBuffer.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    // Short stone-alley slapback: dense early reflections and a 1.4 s tail.
    const length = Math.floor(ctx.sampleRate * 1.4);
    const impulse = ctx.createBuffer(2, length, ctx.sampleRate);
    for (let channel = 0; channel < 2; channel++) {
      const samples = impulse.getChannelData(channel);
      for (let i = 0; i < length; i++) {
        const t = i / ctx.sampleRate;
        const slap = (Math.abs(t - 0.09 - channel * 0.017) < 0.004 || Math.abs(t - 0.21 + channel * 0.02) < 0.005) ? 0.6 : 0;
        samples[i] = (Math.random() * 2 - 1) * (Math.exp(-t * 4.2) * 0.5 + slap);
      }
    }
    reverb = ctx.createConvolver(); reverb.buffer = impulse;
    const wet = ctx.createGain(); wet.gain.value = 0.32;
    reverb.connect(wet); wet.connect(effects);
    startAmbience();
  }

  function setEnabled(value) {
    enabled = value;
    if (master) master.gain.setTargetAtTime(value ? 0.9 * volume.master : 0, ctx.currentTime, 0.05);
  }
  /** levels: master, effects (everything but the wind and the sea) and ambience, each from 0 to 1. */
  function setVolume(levels) {
    volume = { ...levels };
    if (!ctx) return;
    setEnabled(enabled);
    effects.gain.setTargetAtTime(volume.effects, ctx.currentTime, 0.05);
    ambience.gain.setTargetAtTime(volume.ambience, ctx.currentTime, 0.05);
  }

  // Routes a voice either straight to the mix or through a 3D panner, with an optional reverb send.
  function output(position, send = 0.25) {
    const input = ctx.createGain();
    let tail = input;
    if (position) {
      const panner = ctx.createPanner();
      // HRTF convolves every voice twice; dozens of them overloaded the audio thread until the mix fell silent.
      panner.panningModel = 'equalpower'; panner.distanceModel = 'inverse';
      panner.refDistance = 2.2; panner.rolloffFactor = 1.3; panner.maxDistance = 80;
      setParam(panner, 'position', position.x, position.y ?? 0, position.z);
      input.connect(panner); tail = panner;
    }
    tail.connect(dry);
    if (send) { const gain = ctx.createGain(); gain.gain.value = send; tail.connect(gain); gain.connect(reverb); }
    return input;
  }
  function setParam(node, name, x, y, z) {
    if (node[`${name}X`]) { node[`${name}X`].value = x; node[`${name}Y`].value = y; node[`${name}Z`].value = z; }
    else node[name === 'position' ? 'setPosition' : 'setOrientation'](x, y, z);
  }

  function envelope(gain, t, peak, attack, decay, hold = 0) {
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), t + attack);
    if (hold) gain.gain.setValueAtTime(Math.max(0.0002, peak), t + attack + hold);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + attack + hold + decay);
    return t + attack + hold + decay;
  }
  // Sources still playing or waiting to play; details are dropped first when the mix gets crowded.
  let voicesActive = 0, headroom = 1, clockMark = null;
  function track(source) { voicesActive++; source.onended = () => { voicesActive--; }; return source; }
  const crowded = (limit) => voicesActive > limit * headroom;
  // A slow machine shows itself in an audio clock that falls behind the wall clock; give it less to do until it catches up.
  function watchClock() {
    const wall = performance.now() / 1000, audio = ctx.currentTime;
    if (!clockMark || wall - clockMark.wall > 2) { clockMark = { wall, audio }; return; }
    if (wall - clockMark.wall < 0.5) return;
    const rate = (audio - clockMark.audio) / (wall - clockMark.wall);
    headroom = rate < 0.93 ? Math.max(0.25, headroom * 0.7) : Math.min(1, headroom + 0.05);
    clockMark = { wall, audio };
  }
  function noise(destination, t, { type = 'bandpass', freq = 1000, endFreq, q = 0.8, peak = 0.3, attack = 0.002, decay = 0.1, hold = 0, rate = 1 }) {
    const source = track(ctx.createBufferSource()), filter = ctx.createBiquadFilter(), gain = ctx.createGain();
    source.buffer = noiseBuffer; source.playbackRate.value = rate;
    filter.type = type; filter.Q.value = q; filter.frequency.setValueAtTime(freq, t);
    if (endFreq) filter.frequency.exponentialRampToValueAtTime(endFreq, t + attack + hold + decay);
    source.connect(filter); filter.connect(gain); gain.connect(destination);
    const end = envelope(gain, t, peak, attack, decay, hold);
    source.start(t, Math.random() * Math.max(0, 1.9 - (end - t))); source.stop(end + 0.02);
    return filter;
  }
  function tone(destination, t, { type = 'sine', freq = 200, endFreq, peak = 0.3, attack = 0.002, decay = 0.1, hold = 0 }) {
    const oscillator = track(ctx.createOscillator()), gain = ctx.createGain();
    oscillator.type = type; oscillator.frequency.setValueAtTime(freq, t);
    if (endFreq) oscillator.frequency.exponentialRampToValueAtTime(endFreq, t + attack + hold + decay);
    oscillator.connect(gain); gain.connect(destination);
    const end = envelope(gain, t, peak, attack, decay, hold);
    oscillator.start(t); oscillator.stop(end + 0.02);
    return oscillator;
  }
  function sample(destination, t, name, { gain = 1, rate = 1 } = {}) {
    const source = track(ctx.createBufferSource()), level = ctx.createGain();
    source.buffer = samples[name]; source.playbackRate.value = rate; level.gain.value = gain;
    source.connect(level); level.connect(destination); source.start(Math.max(t, ctx.currentTime));
    return level;
  }
  // An empty case hits the street: the recorded tick plus the ring of thin brass, bouncing twice.
  function casing(t, pitch) {
    if (crowded(LIMIT.detail)) return;
    const out = output(null, 0.12);
    for (const [delay, level] of [[0, 1], [random(0.09, 0.13), 0.55], [random(0.17, 0.22), 0.3]]) {
      sample(out, t + delay, Math.random() < 0.5 ? 'casing-1' : 'casing-2', { gain: 0.16 * level, rate: random(0.95, 1.1) });
    }
    for (const [partial, share] of [[1, 1], [1.62, 0.6]]) tone(out, t, { freq: 3900 * pitch * partial, peak: 0.011 * share, attack: 0.001, decay: 0.09 });
  }
  const ready = () => ctx && enabled && ctx.state === 'running';
  const now = () => ctx.currentTime + 0.005;

  function click(out, t, freq = 3200, peak = 0.12) {
    noise(out, t, { freq, q: 1.6, peak: peak * 1.6, decay: 0.018 });
    tone(out, t, { type: 'square', freq: freq * 0.35, endFreq: freq * 0.2, peak: peak * 0.25, decay: 0.012 });
  }

  const voices = {
    setListener(position, yaw) {
      if (!ctx) return;
      const listener = ctx.listener;
      setParam(listener, 'position', position.x, position.y, position.z);
      if (listener.forwardX) {
        listener.forwardX.value = -Math.sin(yaw); listener.forwardY.value = 0; listener.forwardZ.value = -Math.cos(yaw);
        listener.upX.value = 0; listener.upY.value = 1; listener.upZ.value = 0;
      } else listener.setOrientation(-Math.sin(yaw), 0, -Math.cos(yaw), 0, 1, 0);
    },
    gunshot(weapon) {
      if (!ready()) return;
      const t = now(), out = output(null, 0.22), rifle = weapon === 1, takes = rifle ? 4 : 3;
      // Never the same take twice in a row; the echo of the previous shot steps back so that bursts stay crisp.
      lastTake = (lastTake + 1 + Math.floor(Math.random() * (takes - 1))) % takes;
      lastShot?.gain.setTargetAtTime(0.4, t, 0.04);
      lastShot = sample(out, t, `${rifle ? 'rifle' : 'pistol'}-${lastTake + 1}`, { gain: rifle ? 1.15 : 1.05, rate: random(0.985, 1.015) });
      casing(t + random(0.42, 0.55), (rifle ? 0.88 : 1.08) * random(0.95, 1.05));
    },
    dryFire() { if (ready()) sample(output(null, 0.05), now(), 'dry-fire', { gain: 0.5 }); },
    /** Returns a function that silences the rest, for a reload that is broken off. */
    reload(weapon, duration, empty) {
      if (!ready()) return () => {};
      const t = now(), out = output(null, 0.1);
      out.gain.value = 0.7;
      const moments = RELOADS[weapon][empty ? 'empty' : 'chambered'];
      for (const [name, at] of Object.entries(moments)) sample(out, t + at * duration - LEAD[name], name, { rate: random(0.98, 1.02) });
      // The hand fetches the fresh magazine from the vest.
      noise(out, t + duration * 0.3, { freq: 900, endFreq: 1700, q: 0.7, peak: 0.12, attack: 0.05, decay: 0.16 });
      return () => out.gain.setTargetAtTime(0, ctx.currentTime, 0.015);
    },
    weaponSwitch(weapon) {
      if (!ready()) return;
      const t = now(), out = output(null, 0.08);
      noise(out, t, { freq: 700, endFreq: 1500, q: 0.7, peak: 0.2, attack: 0.03, decay: 0.15 });
      sample(out, t + 0.16, ['pistol-draw', 'rifle-draw', 'knife-draw'][weapon], { gain: 0.5 });
    },
    // A blade cutting air: a narrow rush that rises and falls with the speed of the hand.
    swing(heavy) {
      if (!ready()) return;
      const t = now() + (heavy ? 0.13 : 0.05), out = output(null, 0.06), length = heavy ? 0.16 : 0.13;
      noise(out, t, { freq: 650, endFreq: 1900, q: 1.4, peak: heavy ? 0.6 : 0.5, attack: length * 0.6, decay: length });
      noise(out, t + 0.02, { freq: 3800, endFreq: 5200, q: 2.5, peak: 0.12, attack: length * 0.5, decay: length * 0.7 });
    },
    // Steel into flesh: the cut, the wet body behind it and a dull knock.
    stab(position, heavy) {
      if (!ready()) return;
      const t = now(), out = output(position, 0.06);
      out.gain.value = heavy ? 1.8 : 1.4;
      noise(out, t, { freq: 4200, endFreq: 1800, q: 1, peak: 0.45, attack: 0.003, decay: 0.06 });
      noise(out, t + 0.012, { type: 'lowpass', freq: 1500, endFreq: 280, q: 3, peak: 0.8, attack: 0.006, decay: heavy ? 0.2 : 0.13 });
      tone(out, t, { freq: 130, endFreq: 52, peak: 0.5, decay: 0.09 });
    },
    clank(position) {
      if (!ready()) return;
      sample(output(position, 0.2), now(), Math.random() < 0.5 ? 'knife-clank-1' : 'knife-clank-2', { gain: 0.7, rate: random(0.94, 1.06) });
    },
    footstep(intensity = 1, position = null) {
      if (!ready() || (position && crowded(LIMIT.detail))) return;
      const t = now(), out = output(position, 0.08), level = Math.min(1.4, intensity) * 1.7;
      noise(out, t, { freq: random(320, 520), q: 1.2, peak: 0.4 * level, attack: 0.004, decay: 0.075 });
      noise(out, t + 0.01, { type: 'highpass', freq: random(2800, 4200), q: 0.7, peak: 0.035 * level, decay: 0.04 });
      tone(out, t, { freq: random(80, 100), endFreq: 45, peak: 0.25 * level, decay: 0.06 });
    },
    jump() {
      if (!ready()) return;
      const t = now(), out = output(null, 0.05);
      noise(out, t, { freq: 800, endFreq: 1800, q: 0.8, peak: 0.35, attack: 0.03, decay: 0.12 });
      click(out, t + 0.03, 1900, 0.05);
    },
    land(speed) {
      if (!ready()) return;
      const t = now(), out = output(null, 0.12), level = Math.min(1.6, 0.5 + speed / 6) * 2;
      noise(out, t, { type: 'lowpass', freq: 700, q: 0.7, peak: 0.28 * level, decay: 0.12 });
      tone(out, t, { freq: 95, endFreq: 40, peak: 0.3 * level, decay: 0.12 });
      noise(out, t + 0.02, { type: 'highpass', freq: 3500, peak: 0.05 * level, decay: 0.06 });
    },
    hurt() {
      if (!ready()) return;
      const t = now(), out = output(null, 0.1);
      tone(out, t, { freq: 90, endFreq: 38, peak: 0.6, decay: 0.22 });
      noise(out, t, { type: 'lowpass', freq: 600, q: 1, peak: 0.45, decay: 0.16 });
      tone(out, t + 0.02, { type: 'sawtooth', freq: 190, endFreq: 120, peak: 0.06, attack: 0.02, decay: 0.18 });
    },
    hit(position, head, killed) {
      if (!ready()) return;
      const t = now(), out = output(position, 0.08), marker = ctx.createGain();
      marker.gain.value = 1.8; marker.connect(dry);
      // Recorded flesh: a wet slap for the body, cracking bone for the head.
      const name = head ? `hit-head-${1 + Math.floor(Math.random() * 2)}` : `hit-body-${1 + Math.floor(Math.random() * 3)}`, rate = random(0.94, 1.06);
      sample(out, t, name, { gain: head ? 1.5 : 1.25, rate });
      // Hitmarker in the listener's head, a moment after the crack of the shot so that it is not buried under it: the same
      // impact at a level that does not fall off with distance, then a knock for the body or a bright two-note ping for the head.
      const at = t + 0.05;
      // The tail of the shot steps back for it.
      lastShot?.gain.setTargetAtTime(0.5, at - 0.015, 0.012);
      sample(marker, at, name, { gain: 0.15, rate });
      if (head) {
        tone(marker, at, { type: 'triangle', freq: 2900, peak: 0.2, decay: 0.05 });
        tone(marker, at + 0.035, { type: 'sine', freq: 4300, peak: 0.14, decay: 0.12 });
      } else {
        // A low, dry knock, where the handgun has little to say, and a short high tick that also cuts through the rifle.
        tone(marker, at, { type: 'triangle', freq: 620, endFreq: 330, peak: 0.2, attack: 0.002, decay: 0.07 });
        tone(marker, at, { type: 'triangle', freq: 3400, peak: 0.28, attack: 0.001, decay: 0.028 });
        noise(marker, at, { freq: 1900, q: 1.2, peak: 0.18, attack: 0.001, decay: 0.02 });
      }
      if (killed) tone(marker, at + 0.04, { type: 'sine', freq: 900, endFreq: 1500, peak: 0.12, attack: 0.01, decay: 0.16 });
    },
    headBurst(position) {
      if (!ready()) return;
      sample(output(position, 0.16), now(), 'head-burst', { gain: 1.9, rate: random(0.95, 1.04) });
    },
    // A limb comes off: bone crack, wet tear, splatter.
    sever(position) {
      if (!ready()) return;
      const t = now(), out = output(position, 0.14);
      out.gain.value = 1.7;
      for (const delay of [0, 0.018, 0.041]) noise(out, t + delay, { freq: random(1500, 2800), q: 3, peak: 0.9, attack: 0.001, decay: 0.03 });
      tone(out, t, { type: 'square', freq: random(210, 260), endFreq: 70, peak: 0.16, decay: 0.06 });
      noise(out, t + 0.03, { type: 'lowpass', freq: 1900, endFreq: 260, q: 4, peak: 0.75, attack: 0.02, decay: 0.24 });
      for (let i = 0; i < 5; i++) noise(out, t + 0.16 + i * random(0.05, 0.09), { freq: random(500, 1300), q: 5, peak: random(0.1, 0.28), attack: 0.004, decay: 0.05 });
    },
    // Something heavy and soft hits the street.
    thud(position, level = 1) {
      if (!ready() || crowded(LIMIT.detail)) return;
      const t = now(), out = output(position, 0.12);
      noise(out, t, { type: 'lowpass', freq: 420, q: 0.8, peak: 0.9 * level, decay: 0.13 });
      tone(out, t, { freq: 88, endFreq: 38, peak: 0.7 * level, decay: 0.12 });
      noise(out, t + 0.02, { freq: 1500, q: 0.8, peak: 0.16 * level, decay: 0.07 });
    },
    // Cloth and flesh dragged over stone.
    drag(position) {
      if (!ready() || crowded(LIMIT.ambient)) return;
      const t = now(), out = output(position, 0.08);
      noise(out, t, { freq: random(380, 620), endFreq: random(700, 1000), q: 0.9, peak: 0.42, attack: 0.09, hold: 0.1, decay: 0.22 });
      noise(out, t + 0.05, { type: 'highpass', freq: 3200, peak: 0.05, attack: 0.08, decay: 0.2 });
    },
    impact(position) {
      if (!ready() || crowded(LIMIT.detail)) return;
      const t = now(), out = output(position, 0.15);
      out.gain.value = 1.8;
      noise(out, t, { freq: random(2200, 3600), q: 0.9, peak: 1.3, decay: 0.05 });
      noise(out, t, { type: 'lowpass', freq: 900, peak: 0.2, decay: 0.06 });
      if (Math.random() < 0.22) tone(out, t + 0.01, { type: 'sine', freq: random(2600, 3600), endFreq: random(900, 1400), peak: 0.07, attack: 0.01, decay: random(0.2, 0.35) });
    },
    // Formant-filtered growl: a rasping sawtooth glottis through two vocal-tract resonances.
    toolSwing(position, delay = 0.15) {
      if (!ready()) return;
      const t = now() + Math.max(0, delay), out = output({ x: position.x, y: position.y + 1.2, z: position.z }, 0.08);
      noise(out, t, { freq: 650, endFreq: 1500, peak: 0.5, attack: 0.16, decay: 0.12 });
    },
    reactorCue(position, phase) {
      if (!ready()) return;
      const t = now(), out = output({ x: position.x, y: position.y + 1.2, z: position.z }, 0.13);
      const notes = phase === 'fuse' ? [820, 1040, 1310] : [480, 670];
      notes.forEach((freq, i) => tone(out, t + i * 0.12, { type: 'triangle', freq, peak: 0.44, decay: 0.16 }));
    },
    /** close: near enough to leave a ringing in the ears. */
    explosion(point, close) {
      if (!ready()) return;
      const t = now(), out = output(point, 0.5);
      sample(out, t, 'explosion', { gain: 2.6, rate: random(0.95, 1.04) });
      tone(out, t, { freq: 72, endFreq: 26, peak: 1.2, attack: 0.004, decay: 0.7 });
      if (close) for (const [freq, peak] of [[5200, 0.035], [5320, 0.022]]) tone(dry, t + 0.12, { freq, peak, attack: 0.08, hold: 0.25, decay: 2.2 });
    },
    zombieVoice(position, kind = 'groan') {
      if (!ready() || crowded(kind === 'groan' ? LIMIT.ambient : LIMIT.detail)) return;
      const t = now(), out = output({ x: position.x, y: (position.y ?? 0) + 1.5, z: position.z }, 0.3);
      const settings = {
        groan: { f0: random(68, 105), end: random(50, 70), length: random(0.7, 1.5), level: 0.32, rasp: 0.14 },
        attack: { f0: random(150, 200), end: random(85, 110), length: random(0.32, 0.45), level: 0.48, rasp: 0.3 },
        death: { f0: random(95, 120), end: 34, length: random(0.9, 1.3), level: 0.42, rasp: 0.2 },
      }[kind];
      const voice = ctx.createGain();
      const shaper = ctx.createWaveShaper();
      const curve = new Float32Array(256);
      for (let i = 0; i < 256; i++) { const x = i / 128 - 1; curve[i] = Math.tanh(x * 3.2); }
      shaper.curve = curve;
      voice.connect(shaper);
      for (const [freq, q, gain] of [[random(450, 650), 5, 1], [random(950, 1300), 6, 0.6], [random(2300, 2700), 8, 0.22]]) {
        const formant = ctx.createBiquadFilter(), level = ctx.createGain();
        formant.type = 'bandpass'; formant.frequency.value = freq; formant.Q.value = q; level.gain.value = gain;
        shaper.connect(formant); formant.connect(level); level.connect(out);
      }
      const amp = ctx.createGain(); amp.connect(voice);
      const glottis = tone(amp, t, { type: 'sawtooth', freq: settings.f0, endFreq: settings.end, peak: settings.level, attack: kind === 'attack' ? 0.03 : 0.14, hold: settings.length * 0.45, decay: settings.length * 0.55 });
      const vibrato = track(ctx.createOscillator()), depth = ctx.createGain();
      vibrato.frequency.value = kind === 'death' ? 17 : random(5, 9); depth.gain.value = settings.f0 * 0.09;
      vibrato.connect(depth); depth.connect(glottis.frequency);
      vibrato.start(t); vibrato.stop(t + settings.length + 0.2);
      noise(voice, t, { freq: 1400, q: 0.6, peak: settings.rasp, attack: 0.05, hold: settings.length * 0.4, decay: settings.length * 0.6 });
    },
    station(type) {
      if (!ready()) return;
      const t = now(), out = output(null, 0.2);
      if (type === 'health') {
        for (const [i, freq] of [523, 659, 784].entries()) tone(out, t + i * 0.07, { freq, peak: 0.1, attack: 0.01, decay: 0.35 });
        noise(out, t, { type: 'highpass', freq: 5000, peak: 0.05, attack: 0.05, hold: 0.2, decay: 0.2 });
      } else {
        for (let i = 0; i < 4; i++) click(out, t + i * 0.09 + random(0, 0.02), random(1600, 2600), 0.18);
        tone(out, t + 0.4, { type: 'triangle', freq: 330, endFreq: 440, peak: 0.08, attack: 0.01, decay: 0.2 });
      }
    },
    revive() {
      if (!ready()) return;
      const t = now(), out = output(null, 0.3);
      for (const [i, freq] of [392, 494, 587, 784].entries()) tone(out, t + i * 0.09, { type: 'triangle', freq, peak: 0.1, attack: 0.01, decay: 0.5 });
    },
    // The campanile bell rings a wave in; inharmonic partials give a cast-bronze timbre.
    bell(strikes = 3, base = 196) {
      if (!ready()) return;
      const out = output({ x: -7, y: 11, z: -13 }, 0.6);
      out.gain.value = 2.6;
      for (let s = 0; s < strikes; s++) {
        const t = now() + s * 1.05;
        for (const [ratio, level, decay] of [[0.5, 0.35, 3.5], [1, 0.5, 2.6], [1.183, 0.3, 2], [1.506, 0.22, 1.6], [2, 0.28, 1.3], [2.74, 0.12, 0.9], [3.76, 0.08, 0.6]]) {
          tone(out, t, { freq: base * ratio, peak: level * 0.5, attack: 0.004, decay });
        }
        noise(out, t, { freq: 3000, q: 1, peak: 0.15, decay: 0.04 });
      }
    },
    waveClear() {
      if (!ready()) return;
      const t = now(), out = output(null, 0.35);
      for (const [i, freq] of [440, 554, 659].entries()) tone(out, t + i * 0.12, { freq, peak: 0.12, attack: 0.02, decay: 0.9 });
    },
    update(dt, firePosition) {
      if (!ready()) return;
      watchClock();
      crackleTimer -= dt;
      if (firePosition && crackleTimer <= 0) {
        crackleTimer = random(0.03, 0.16);
        if (!crowded(LIMIT.ambient)) noise(output(firePosition, 0.05), now(), { type: 'highpass', freq: random(1500, 4500), peak: random(0.04, 0.2), decay: random(0.008, 0.03) });
      }
      distantTimer -= dt;
      if (distantTimer <= 0) {
        distantTimer = random(9, 20);
        const angle = Math.random() * Math.PI * 2;
        voices.zombieVoice({ x: Math.cos(angle) * 45, y: 0, z: Math.sin(angle) * 45 }, Math.random() < 0.7 ? 'groan' : 'attack');
      }
    },
  };

  function loop(destination, { type, freq, q = 0.7, level }) {
    const source = ctx.createBufferSource(), filter = ctx.createBiquadFilter(), gain = ctx.createGain();
    source.buffer = noiseBuffer; source.loop = true; source.playbackRate.value = 0.5;
    filter.type = type; filter.frequency.value = freq; filter.Q.value = q; gain.gain.value = level;
    source.connect(filter); filter.connect(gain); gain.connect(destination); source.start();
    return { filter, gain };
  }
  function lfo(param, rate, depth) {
    const oscillator = ctx.createOscillator(), gain = ctx.createGain();
    oscillator.frequency.value = rate; gain.gain.value = depth;
    oscillator.connect(gain); gain.connect(param); oscillator.start();
  }
  function startAmbience() {
    if (ambience) return;
    ambience = ctx.createGain(); ambience.gain.value = volume.ambience; ambience.connect(master);
    const wind = loop(ambience, { type: 'lowpass', freq: 520, level: 0.03 });
    lfo(wind.filter.frequency, 0.06, 260); lfo(wind.gain.gain, 0.11, 0.016);
    const sea = loop(ambience, { type: 'lowpass', freq: 330, level: 0.035 });
    lfo(sea.gain.gain, 0.13, 0.024);
    const gust = loop(ambience, { type: 'bandpass', freq: 1500, q: 3, level: 0.008 });
    lfo(gust.filter.frequency, 0.045, 600);
  }
  voices.fire = (position) => {
    if (!ctx || fireSource) return;
    const out = output(position, 0.1);
    fireSource = loop(out, { type: 'lowpass', freq: 380, level: 0.18 });
    lfo(fireSource.gain.gain, 1.7, 0.05);
  };

  return { attach, setEnabled, setVolume, ...voices, get context() { return ctx; }, get load() { return { voices: voicesActive, headroom }; } };
}
