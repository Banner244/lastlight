import * as THREE from 'three';
import './style.css';
import { createWorld } from './world.js';
import { switchTime, createViewmodel } from './viewmodels.js';
import { createInfectedFactory, createSurvivorFactory } from './characters.js';
import { loadArtAssets } from './assets.js';
import { loadProps, loadSurfaces } from './props.js';
import { createPresentation } from './presentation.js';
import { createReflectionProbe } from './weaponLook.js';
import { createImpactDecals } from './impacts.js';
import { createGore } from './gore.js';
import { createExplosions } from './explosion.js';
import { SCALE } from './scale.js';
import { SPAWNS, floorAt } from './town.js';
import { createAudio, loadSamples } from './audio.js';
import { MAX_PLAYERS, KEYBOARD_PLAYERS, cleanPlayers, createPadManager, bindingsFor, bindingLabel, padKey, padName, readPad } from './gamepads.js';
import { createGameCubeLink } from './gamecube.js';
import { createPadSettings } from './padSettings.js';
import { createSettingsScreen } from './settingsScreen.js';
import { createSettingsStore } from './settingsStore.js';
import { aimAssist } from './aimAssist.js';
import { BLAST_RADIUS, LOCK_RANGE, blastDamage, blastWounds, createZombieAbility, setsOffVest, stepZombieAbility, zombieRole } from './zombieBehavior.js';
import { WEAPONS, HEADSHOT, HEADSHOT_SCORE, killPoints, zombieHealth, blowDamage, createInventory, reloadWeapon, createRecoil, kickRecoil, settleRecoil, counterRecoil, moveBody, stepMovement, collides, walkable, findPath, findSpawn, groundHeight, waveSize, crowdSize, splitScreen } from './gameplay.js';

const $ = (selector) => document.querySelector(selector);
const canvas = $('#world');
const notice = $('#notice');
let noticeTimer;
function notify(text) {
  notice.textContent = text; notice.hidden = false;
  clearTimeout(noticeTimer); noticeTimer = setTimeout(() => { notice.hidden = true; }, 6500);
}

async function boot() {
  // Apex-style granular graphics options; a preset fills them in, any manual change switches to "custom".
  const GRAPHICS = {
    aa: ['off', 'msaa'], texture: ['bilinear', 'trilinear', 'aniso4', 'aniso8', 'aniso16'], ao: ['off', 'low', 'high'],
    shadowCoverage: ['low', 'high'], shadowDetail: ['off', 'low', 'high', 'ultra'], volumetric: ['off', 'on'],
    mapDetail: ['low', 'high'], effects: ['low', 'medium', 'high'],
  };
  const PRESETS = {
    low: { aa: 'off', texture: 'trilinear', ao: 'off', shadowCoverage: 'low', shadowDetail: 'off', volumetric: 'off', mapDetail: 'low', effects: 'low', postfx: false },
    medium: { aa: 'msaa', texture: 'aniso4', ao: 'low', shadowCoverage: 'low', shadowDetail: 'low', volumetric: 'off', mapDetail: 'high', effects: 'medium', postfx: true },
    high: { aa: 'msaa', texture: 'aniso8', ao: 'high', shadowCoverage: 'high', shadowDetail: 'high', volumetric: 'on', mapDetail: 'high', effects: 'high', postfx: true },
    ultra: { aa: 'msaa', texture: 'aniso16', ao: 'high', shadowCoverage: 'high', shadowDetail: 'ultra', volumetric: 'on', mapDetail: 'high', effects: 'high', postfx: true },
  };
  const defaults = { quality: 'high', scale: 1, fov: 80, sound: true, volume: 1, effectsVolume: 1, ambienceVolume: 1, fullscreen: true, gamecube: true, squad: 2, players: cleanPlayers(), ...PRESETS.high };
  const store = createSettingsStore();
  let settings = { ...defaults };
  try {
    const saved = await store.load() ?? {};
    if (Number.isInteger(saved.squad) && saved.squad >= 1 && saved.squad <= MAX_PLAYERS) settings.squad = saved.squad;
    for (const key of ['postfx', 'sound', 'fullscreen', 'gamecube']) {
      if (typeof saved?.[key] === typeof defaults[key]) settings[key] = saved[key];
    }
    if (typeof saved?.pad?.gamecube === 'boolean') settings.gamecube = saved.pad.gamecube; // stored there by earlier versions
    settings.players = cleanPlayers(saved);
    if (['low', 'medium', 'high', 'ultra', 'custom'].includes(saved?.quality)) settings.quality = saved.quality;
    if (settings.quality !== 'custom') Object.assign(settings, PRESETS[settings.quality]);
    else for (const [key, values] of Object.entries(GRAPHICS)) if (values.includes(saved?.[key])) settings[key] = saved[key];
    for (const [key, min, max] of [['scale', 0.5, 1.5], ['fov', 65, 110], ['volume', 0, 1], ['effectsVolume', 0, 1], ['ambienceVolume', 0, 1]]) {
      if (Number.isFinite(saved?.[key])) settings[key] = THREE.MathUtils.clamp(saved[key], min, max);
    }
  } catch (error) {
    console.warn('Could not load the saved settings:', error);
    notify('Saved settings could not be read. Default graphics settings are active.');
  }

  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  } catch (error) {
    $('#deploy').disabled = true;
    notify('WebGL could not start. Enable hardware acceleration or try a WebGL-capable browser.');
    throw error;
  }
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  // Not PCFSoftShadowMap: r182 deprecates it and its fallback skips the filtering, which leaves blocky edges.
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.shadowMap.autoUpdate = false;
  renderer.shadowMap.needsUpdate = true;
  renderer.autoClear = false;
  const scene = new THREE.Scene();
  $('#deploy').disabled = true;
  const art = await loadArtAssets(renderer, (text) => { $('#deploy').textContent = text; });
  const scanManager = new THREE.LoadingManager(), scanAnisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  let samples;
  [art.props, art.surfaces, samples] = await Promise.all([
    loadProps(scanManager, scanAnisotropy), loadSurfaces(scanManager, scanAnisotropy, ['flagstone', 'dust']), loadSamples(),
  ]);
  scene.environment = art.environment.texture;
  scene.environmentIntensity = 0.075;
  const world = createWorld(scene, art);
  const createInfected = createInfectedFactory(art.infected);
  const createSurvivor = createSurvivorFactory(art.survivors, art.viewmodel);
  const presentation = createPresentation(renderer);
  $('#deploy').innerHTML = 'DEPLOY TO THE ISLAND <span>↗</span>';
  $('#deploy').disabled = false;
  const menuCamera = new THREE.PerspectiveCamera(51, 1, 0.1, 700);
  const raycaster = new THREE.Raycaster();
  const impacts = createImpactDecals(scene);
  const gore = createGore(scene, {
    groundAt: (x, z, y) => groundHeight(x, z, 0.02, world.obstacles, y, 0),
    blocked: (x, z, radius, y) => collides(x, z, radius, world.obstacles, y, 0.05),
  });
  const explosions = createExplosions(scene, (x, z, y) => groundHeight(x, z, 0.02, world.obstacles, y, 0));
  const clock = new THREE.Clock();
  let elapsed = 0, mode = 'menu', players = [], zombies = [], corpses = [], effects = [];
  let wave = 0, countdown = 5, toSpawn = 0, spawnTimer = 0, totalKills = 0, gameTime = 0;
  const keys = new Set(), pressed = new Set();
  let mouseDown = false, aimDown = false, audioContext, soundOn;
  const audio = createAudio(samples);
  let fpsFrames = 0, fpsTime = 0;
  const fps = document.createElement('div'); fps.className = 'fps-label'; document.body.append(fps);
  const up = new THREE.Vector3(0, 1, 0);

  let appliedTexture;
  function applyTextureFiltering() {
    if (appliedTexture === settings.texture) return;
    appliedTexture = settings.texture;
    const anisotropy = Math.min(renderer.capabilities.getMaxAnisotropy(), { aniso4: 4, aniso8: 8, aniso16: 16 }[settings.texture] ?? 1);
    const minFilter = settings.texture === 'bilinear' ? THREE.LinearMipmapNearestFilter : THREE.LinearMipmapLinearFilter;
    const textures = new Set();
    scene.traverse((object) => {
      for (const material of [object.material].flat()) {
        if (!material) continue;
        for (const value of Object.values(material)) if (value?.isTexture && !value.isRenderTargetTexture && value.generateMipmaps) textures.add(value);
      }
    });
    for (const texture of textures) {
      if (texture.anisotropy === anisotropy && texture.minFilter === minFilter) continue;
      texture.anisotropy = anisotropy; texture.minFilter = minFilter; texture.needsUpdate = true;
    }
  }

  function applySettings() {
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2) * settings.scale);
    renderer.setSize(innerWidth, innerHeight, false);
    presentation.resize();
    presentation.setAntialiasing(settings.aa === 'msaa');
    presentation.setAmbientOcclusion(settings.ao);
    renderer.shadowMap.enabled = settings.shadowDetail !== 'off';
    renderer.shadowMap.needsUpdate = true;
    const size = Math.min({ low: 1024, high: 2048, ultra: 4096 }[settings.shadowDetail] ?? 1024, renderer.capabilities.maxTextureSize);
    const extent = settings.shadowCoverage === 'high' ? 48 : 32;
    const shadowCamera = world.moon.shadow.camera;
    if (world.moon.shadow.mapSize.x !== size || shadowCamera.right !== extent) {
      world.moon.shadow.mapSize.set(size, size);
      Object.assign(shadowCamera, { left: -extent, right: extent, top: extent, bottom: -extent });
      shadowCamera.updateProjectionMatrix();
      world.moon.shadow.map?.dispose(); world.moon.shadow.map = null;
    }
    applyTextureFiltering();
    for (const mesh of world.detailMeshes) mesh.visible = settings.mapDetail === 'high';
    world.ash.visible = settings.effects === 'high';
    world.smoke.visible = settings.effects !== 'low';
    world.fireLight.userData.lit = settings.effects !== 'low';
    audio.setVolume({ master: settings.volume, effects: settings.effectsVolume, ambience: settings.ambienceVolume });
    for (const [id, key] of [['scale', 'scale'], ['volume', 'volume'], ['volume-effects', 'effectsVolume'], ['volume-ambience', 'ambienceVolume']]) $(`#${id}-value`).value = `${Math.round(settings[key] * 100)}%`;
    $('#fov-value').value = `${settings.fov}\u00b0`;
  }
  /** After every change: into the file next to the game where the game server offers that, and into the browser. */
  function saveSettings() {
    if (!store.save(settings)) notify('Settings applied, but they could not be stored. They will not persist after closing.');
  }
  addEventListener('pagehide', () => { store.flush(); });
  $('#settings-kept').textContent = store.shared ? 'Changes apply immediately and are saved on this computer, for every browser.' : 'Changes apply immediately and are saved in this browser.';

  // Controllers: any pad the browser knows plus the ports of the GameCube adapter.
  const gamecube = createGameCubeLink();
  gamecube.enable(settings.gamecube);
  const pads = createPadManager(() => {
    let list = [];
    try { list = [...(navigator.getGamepads?.() ?? [])].filter((pad) => pad?.connected); } catch { /* blocked by the browser */ }
    return [...list, ...gamecube.pads.filter((pad) => pad.connected)];
  });
  let padRevision = 0, assignedPads = [];
  const padSetups = [];
  const padUi = createPadSettings({ players: settings.players, manager: pads, gamecube, changed() { padRevision++; saveSettings(); } });
  const settingsScreen = createSettingsScreen({ onTab(tab) { padUi.show(tab === 'controls'); if (tab === 'sound') unlockAudio(); } });
  const squadSize = () => Number(document.querySelector('input[name=squad]:checked').value);
  for (const choice of document.querySelectorAll('input[name=squad]')) {
    choice.checked = Number(choice.value) === settings.squad;
    choice.addEventListener('change', () => { settings.squad = squadSize(); saveSettings(); });
  }
  /** Once per frame: who has which controller. Only those who play count, plus whoever is being set up. */
  function assignPads() {
    const count = mode === 'menu' ? squadSize() : players.length;
    assignedPads = pads.assign(settings.players.map(({ device }, index) => index < count || index === padUi.player ? device : 'keyboard'));
  }
  /** Layout and button names of a player's pad, rebuilt only when the pad or its bindings change. */
  function setupFor(index, pad) {
    const key = padKey(pad);
    if (padSetups[index]?.key !== key || padSetups[index].revision !== padRevision) {
      const layout = bindingsFor(pad, settings.players[index]);
      padSetups[index] = { key, revision: padRevision, layout, name: padName(pad).toUpperCase(), hints: Object.fromEntries(['fire', 'aim', 'reload', 'switch', 'interact'].map((action) => [action, bindingLabel(pad, layout[action])])) };
    }
    return padSetups[index];
  }
  function rumble(player, milliseconds, strength = 1) {
    const { pad } = player;
    if (!pad || !settings.players[player.index].rumble || strength <= 0) return;
    if (pad.mapping === 'gamecube') gamecube.rumble(pad.port, milliseconds);
    else pad.vibrationActuator?.playEffect?.('dual-rumble', { duration: milliseconds, strongMagnitude: Math.min(1, strength), weakMagnitude: Math.min(1, strength) * 0.6 })?.catch?.(() => {});
  }

  const controls = [['quality', 'quality'], ['render-scale', 'scale'], ['fov', 'fov'], ['postfx', 'postfx'], ['fullscreen', 'fullscreen'], ['pad-gamecube', 'gamecube'],
    ['sound', 'sound'], ['volume', 'volume'], ['volume-effects', 'effectsVolume'], ['volume-ambience', 'ambienceVolume'],
    ['gfx-aa', 'aa'], ['gfx-texture', 'texture'], ['gfx-ao', 'ao'], ['gfx-shadow-coverage', 'shadowCoverage'], ['gfx-shadow-detail', 'shadowDetail'],
    ['gfx-volumetric', 'volumetric'], ['gfx-map-detail', 'mapDetail'], ['gfx-effects', 'effects']];
  function syncControls() {
    for (const [id, key] of controls) {
      const element = $(`#${id}`);
      if (element.type === 'checkbox') element.checked = settings[key];
      else element.value = settings[key];
    }
  }
  for (const [id, key] of controls) {
    const element = $(`#${id}`);
    element.addEventListener('input', () => {
      settings[key] = element.type === 'checkbox' ? element.checked : element.type === 'range' ? Number(element.value) : element.value;
      if (key === 'quality' && PRESETS[settings.quality]) Object.assign(settings, PRESETS[settings.quality]);
      else if (key in GRAPHICS || key === 'postfx') settings.quality = 'custom';
      syncControls(); applySettings(); saveSettings();
      if (key === 'fullscreen' && mode !== 'menu') settings.fullscreen ? enterFullscreen() : leaveFullscreen();
      if (key === 'gamecube') gamecube.enable(settings.gamecube);
      if (key === 'sound') unlockAudio();
    });
  }
  for (const id of ['volume', 'volume-effects']) $(`#${id}`).addEventListener('change', () => audio.gunshot(0));
  syncControls();
  applySettings();
  addEventListener('resize', applySettings);
  canvas.addEventListener('webglcontextlost', (event) => {
    event.preventDefault(); pause();
    notify('Graphics context lost. Reload the page to restore the game.');
  });

  function unlockAudio() {
    if (!settings.sound) return;
    const Audio = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!Audio) { notify('This browser does not support game audio. You can still play.'); return; }
    if (!audioContext) audioContext = new Audio();
    audio.attach(audioContext); audio.fire(world.fireLight.position);
    audioContext.resume().catch((error) => { console.warn('Audio could not resume:', error); notify('Audio is blocked by the browser. Enable site audio to hear effects.'); });
  }

  function captureMouse() {
    if (document.pointerLockElement === canvas || !canvas.requestPointerLock) return;
    try {
      const request = canvas.requestPointerLock();
      request?.catch((error) => { console.warn('Mouse capture denied:', error); notify('Mouse capture unavailable. Hold left mouse and drag to aim, or allow pointer lock for this site.'); });
    } catch (error) { console.warn('Mouse capture failed:', error); notify('Mouse capture unavailable. Hold left mouse and drag to aim.'); }
  }
  // Only real fullscreen with Keyboard Lock (Chrome, Edge) lets a page keep Ctrl+W, Ctrl+T and Ctrl+N from the browser.
  // Escape stays unlocked so it still leaves fullscreen and pauses.
  const LOCKED_KEYS = ['KeyW', 'KeyT', 'KeyN', 'KeyR', 'KeyA', 'KeyQ', 'KeyS', 'KeyD', 'KeyF', 'KeyP', 'KeyE', 'Tab', 'F5'];
  function enterFullscreen() {
    if (!settings.fullscreen || !document.documentElement.requestFullscreen) return;
    const lock = () => navigator.keyboard?.lock?.(LOCKED_KEYS).catch((error) => console.warn('Keyboard lock denied:', error));
    if (document.fullscreenElement) { lock(); return; }
    document.documentElement.requestFullscreen({ navigationUI: 'hide' }).then(lock)
      .catch((error) => console.warn('Fullscreen denied:', error));
  }
  function leaveFullscreen() {
    navigator.keyboard?.unlock?.();
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  }
  function releaseInput() { keys.clear(); pressed.clear(); mouseDown = false; aimDown = false; }
  function pause() {
    if (mode !== 'playing') return;
    mode = 'paused'; $('#pause').hidden = false; releaseInput();
    if (document.pointerLockElement) document.exitPointerLock();
  }
  function resume() {
    $('#pause').hidden = true; mode = 'playing'; releaseInput(); unlockAudio(); enterFullscreen(); captureMouse();
  }
  const typing = (target) => target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));
  // Browser shortcuts (select all, reload, save, find, print, ...) have no place in a running round.
  addEventListener('keydown', (event) => {
    if (typing(event.target)) return;
    const devtools = event.code === 'F12' || (event.ctrlKey && event.shiftKey && ['KeyI', 'KeyJ', 'KeyC'].includes(event.code));
    if (devtools) return;
    const shortcut = event.ctrlKey || event.metaKey || event.altKey;
    if ((shortcut && event.code === 'KeyA') || (mode !== 'menu' && (shortcut || event.code === 'F5'))) event.preventDefault();
  }, { capture: true });
  addEventListener('beforeunload', (event) => {
    if (mode === 'menu') return;
    event.preventDefault(); event.returnValue = '';
  });
  addEventListener('keydown', (event) => {
    if (event.code === 'Escape' && !document.querySelector('dialog[open]')) {
      if (mode === 'playing') pause();
      return;
    }
    if (mode !== 'playing' || document.querySelector('dialog[open]')) return;
    if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space', 'Enter', 'ControlRight', 'ShiftRight', 'Tab'].includes(event.code)) event.preventDefault();
    if (!keys.has(event.code)) pressed.add(event.code);
    keys.add(event.code);
  });
  addEventListener('keyup', (event) => { keys.delete(event.code); });
  addEventListener('blur', () => { releaseInput(); pause(); });
  document.addEventListener('visibilitychange', () => { if (document.hidden) pause(); });
  document.addEventListener('pointerlockchange', () => {
    if (!document.pointerLockElement && mode === 'playing') pause();
  });
  canvas.addEventListener('contextmenu', (event) => event.preventDefault());
  canvas.addEventListener('mousedown', (event) => {
    if (mode !== 'playing') return;
    captureMouse();
    if (event.button === 0) { mouseDown = true; pressed.add('Fire'); }
    if (event.button === 2) aimDown = true;
  });
  addEventListener('mouseup', (event) => { if (event.button === 0) mouseDown = false; if (event.button === 2) aimDown = false; });
  addEventListener('mousemove', (event) => {
    if (mode !== 'playing' || (!document.pointerLockElement && !mouseDown) || !players[0]) return;
    const { look } = settings.players[0];
    turnAim(players[0], -event.movementX * 0.002 * look, -event.movementY * 0.002 * look);
  });
  function turnAim(player, yaw, pitch) {
    const turn = counterRecoil(player.kick, { yaw, pitch });
    player.yaw += turn.yaw; player.pitch = THREE.MathUtils.clamp(player.pitch + turn.pitch, -1.35, 1.35);
  }

  // Draws all weapons and their muzzle flashes into a single pixel, so the first weapon switch or shot does not wait for a shader.
  function warmGuns(gunScene, gunCamera) {
    const hidden = [];
    gunScene.traverse((object) => { if (!object.visible) { hidden.push(object); object.visible = true; } });
    renderer.setRenderTarget(null);
    renderer.setScissorTest(true); renderer.setViewport(0, 0, 1, 1); renderer.setScissor(0, 0, 1, 1);
    renderer.render(gunScene, gunCamera);
    renderer.setScissorTest(false);
    for (const object of hidden) object.visible = false;
  }

  const PLAYER_NAMES = ['Echo', 'Ember', 'Onyx', 'Iris'];
  /** view: the player's part of the screen, see splitScreen(). */
  function createPlayer(index, view) {
    const camera = new THREE.PerspectiveCamera(settings.fov, innerWidth / innerHeight, 0.06, 500);
    camera.rotation.order = 'YXZ';
    const gunScene = new THREE.Scene();
    gunScene.environment = scene.environment;
    gunScene.environmentIntensity = 0.7;
    gunScene.add(new THREE.HemisphereLight('#8fabd4', '#3a4048', 0.42));
    const moonGlint = new THREE.DirectionalLight('#a9c4ee', 0.5); moonGlint.position.set(2, 3, 1); gunScene.add(moonGlint);
    // Follows the street lamps around the player and the muzzle flash, see updateGunLight().
    const gunLight = new THREE.DirectionalLight('#ffbe7d', 0); gunLight.position.set(-2, 4, 1); gunScene.add(gunLight);
    const gunCamera = new THREE.PerspectiveCamera(65, 1, 0.01, 10);
    const viewmodel = createViewmodel(art.viewmodel);
    gunScene.add(viewmodel.root);
    warmGuns(gunScene, gunCamera);
    const probe = createReflectionProbe(renderer);
    const avatar = createSurvivor(index);
    scene.add(avatar.root);
    const hud = document.createElement('div'); hud.className = 'player-hud';
    hud.innerHTML = `<div class="damage-overlay"></div><div class="hud-top"><span class="player-tag">0${index + 1}</span> ${PLAYER_NAMES[index].toUpperCase()} <span class="input-name"></span></div><div class="hud-score">POINTS <b class="score-number">0</b></div><div class="crosshair"></div><div class="point-popups"></div><div class="hitmarker">×</div><div class="interact-prompt" hidden></div><div class="down-message" hidden>DOWNED — YOUR PARTNER CAN REVIVE YOU</div><div class="hud-health"><div class="health-label">+ <span class="health-number">100</span> <span>VITALS</span></div><div class="health-track"><div class="health-fill"></div></div><div class="sprint-track"></div><div class="movement-readout"></div></div><div class="hud-ammo"><div class="weapon-name"></div><div><span class="ammo-count"></span><span class="ammo-reserve"></span></div><div class="weapon-keys"></div></div>`;
    $('#player-huds').append(hud);
    const elements = {};
    for (const name of ['health-number', 'health-fill', 'sprint-track', 'movement-readout', 'weapon-name', 'ammo-count', 'ammo-reserve', 'weapon-keys', 'interact-prompt', 'damage-overlay', 'hitmarker', 'down-message', 'crosshair', 'input-name', 'score-number', 'point-popups']) elements[name] = hud.querySelector(`.${name}`);
    return {
      index, view, x: [-1.4, 1.4, -3.6, 3.6][index], y: 0, z: 3.4, vx: 0, vy: 0, vz: 0, grounded: true,
      yaw: 0, pitch: 0, health: 100, stamina: 1,
      inventory: createInventory(), weapon: 0, reload: 0, stopReloadSound: null, shotDelay: 0, shotLatch: false, trigger: 0, kick: createRecoil(), cant: 0, swing: null, swings: 0,
      recoil: 0, flash: 0, hit: 0, damageFlash: 0, shake: 0, bob: 0, dip: 0, dipSpeed: 0, float: 0, aim: false, moving: false, sprinting: false, reloadEmpty: false,
      revive: 0, stationCooldown: { health: 0, ammo: 0 }, pad: null, padPrevious: {}, hints: KEY_HINTS[index] ?? PAD_HINTS, padSprint: false, sight: { zombie: null, time: 0, clear: false }, avatar,
      camera, gunScene, gunCamera, gunLight, lampLight: 0, viewmodel, hud, elements, kills: 0, score: 0, gains: [], probe, probeAt: new THREE.Vector3(Infinity, 0, 0), probeTime: -Infinity,
    };
  }

  // Sparks and tracers come from fixed pools. Disposing their materials would also drop the compiled shader and stall the next shot.
  const sparkGeometry = new THREE.IcosahedronGeometry(1, 0);
  const pools = {
    spark: Array.from({ length: 90 }, () => new THREE.Mesh(sparkGeometry, new THREE.MeshBasicMaterial({ transparent: true }))),
    tracer: Array.from({ length: 10 }, () => {
      const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]), new THREE.LineBasicMaterial({ color: '#ffd49a', transparent: true }));
      line.frustumCulled = false;
      return line;
    }),
  };
  for (const [name, meshes] of Object.entries(pools)) for (const mesh of meshes) { mesh.visible = false; mesh.userData.pool = name; scene.add(mesh); }
  // Shots and blasts light up the street. The lights always exist and only change intensity (see createLamps in night.js).
  // Two of them serve every muzzle, the brightest flashes first: each further light would cost every pixel of the village.
  const flashes = [0, 1].map(() => { const light = new THREE.PointLight('#ffc27a', 0, 14, 2); scene.add(light); return light; });
  function updateGunLight(player, dt) {
    player.lampLight = THREE.MathUtils.damp(player.lampLight, world.lamps.lightAt(player.camera.position), 6, dt);
    player.flash = player.recoil > 0.55 && player.viewmodel.flash ? (player.recoil - 0.55) / 0.45 : 0;
    player.gunLight.intensity = player.lampLight * 1.7 + player.flash * 3.2;
  }
  function updateFlashLights() {
    const firing = players.filter(({ flash }) => flash > 0).sort((a, b) => b.flash - a.flash);
    flashes.forEach((light, i) => {
      light.intensity = (firing[i]?.flash ?? 0) * 34;
      if (firing[i]) light.position.set(0.15, -0.05, -0.9).applyMatrix4(firing[i].camera.matrixWorld);
    });
  }
  /** A player's part of the window in CSS pixels; y counts from the bottom, as WebGL does. */
  function viewport({ view }) {
    const left = Math.round(view.x * innerWidth), right = Math.round((view.x + view.width) * innerWidth);
    const top = Math.round(view.y * innerHeight), bottom = Math.round((view.y + view.height) * innerHeight);
    return { x: left, y: innerHeight - bottom, width: right - left, height: bottom - top };
  }
  function release(effect) { effect.mesh.visible = false; pools[effect.mesh.userData.pool].push(effect.mesh); }
  function clearMatch() {
    for (const player of players) {
      player.avatar.dispose(); player.viewmodel.dispose(); player.probe.dispose();
    }
    for (const zombie of [...zombies, ...corpses]) zombie.dispose();
    effects.forEach(release);
    impacts.clear(); gore.clear(); explosions.clear();
    players = []; zombies = []; corpses = []; effects = []; $('#player-huds').replaceChildren();
    updateFlashLights();
  }

  function start() {
    clearMatch(); releaseInput(); unlockAudio();
    const count = squadSize(), views = splitScreen(count);
    for (let i = 0; i < count; i++) players.push(createPlayer(i, views[i]));
    wave = 0; countdown = 5; toSpawn = 0; totalKills = 0; gameTime = 0;
    $('#menu').hidden = true; $('#pause').hidden = true; $('#gameover').hidden = true;
    $('#hud').hidden = false; $('#hud').dataset.players = count; $('#vignette').hidden = true;
    for (const { hud, view } of players) Object.assign(hud.style, { left: `${view.x * 100}%`, top: `${view.y * 100}%`, width: `${view.width * 100}%`, height: `${view.height * 100}%` });
    mode = 'playing'; enterFullscreen(); captureMouse();
    assignPads();
    const how = players.map(({ index }) => {
      const pad = assignedPads[index], keys = ['WASD + mouse, Space jumps', 'arrows + IJKL, N jumps, P fires'][index];
      return `${PLAYER_NAMES[index]}: ${pad ? padName(pad) : settings.players[index].device === 'keyboard' ? keys : keys ? `press a button on the controller, or ${keys}` : 'press a button on a controller'}`;
    });
    notify(count === 1 && !assignedPads[0] && settings.players[0].device === 'keyboard' ? 'WASD + mouse · Space jump / air-strafe · R reload · 1/2/3 weapons · E stations · Esc pause and settings' : `${how.join('. ')}. Esc: pause and settings.`);
  }
  if (import.meta.env.DEV) window.__lastLight = { get players() { return players; }, get zombies() { return zombies; }, get corpses() { return corpses; }, gore, audio, spawnZombie, pads, gamecube, obstacles: world.obstacles, world, scene, renderer, settings, explosions, burstZombie };
  function returnToMenu() {
    mode = 'menu'; releaseInput();
    if (document.pointerLockElement) document.exitPointerLock();
    $('#hud').hidden = true; $('#pause').hidden = true; $('#gameover').hidden = true;
    $('#menu').hidden = false; $('#vignette').hidden = false; clearMatch();
  }
  $('#deploy').addEventListener('click', start);
  $('#retry').addEventListener('click', start);
  $('#resume').addEventListener('click', resume);
  $('#quit').addEventListener('click', returnToMenu);
  $('#over-menu').addEventListener('click', returnToMenu);
  for (const id of ['settings-open', 'pause-settings']) $(`#${id}`).addEventListener('click', () => settingsScreen.open());
  $('#controls-open').addEventListener('click', () => $('#controls').showModal());

  function reload(player) {
    const slot = player.inventory[player.weapon];
    if (player.health <= 0 || player.reload || slot.ammo === WEAPONS[player.weapon].capacity || !slot.reserve) return;
    player.reload = WEAPONS[player.weapon].reload; player.reloadEmpty = !slot.ammo;
    player.stopReloadSound = audio.reload(player.weapon, player.reload, player.reloadEmpty);
  }
  function cancelReload(player) {
    if (player.reload) player.stopReloadSound?.();
    player.reload = 0;
  }
  function switchWeapon(player, index = (player.weapon + 1) % WEAPONS.length) {
    if (player.health <= 0 || player.weapon === index) return;
    cancelReload(player);
    player.weapon = index; player.swing = null; player.trigger = 0; player.kick.shot = 0; player.shotDelay = switchTime(index) * 0.9;
    player.viewmodel.switchTo(index);
    audio.weaponSwitch(index);
  }

  const KEY_HINTS = [
    { fire: 'LEFT', aim: 'RIGHT', reload: 'R', switch: '1 / 2 / 3', interact: 'E' },
    { fire: 'P', aim: 'R-SHIFT', reload: 'U', switch: 'O', interact: 'ENTER' },
  ];
  // What the HUD names while a player without keys is still waiting for a controller.
  const PAD_HINTS = { fire: 'RT', aim: 'LT', reload: 'X', switch: 'Y', interact: 'LB' };
  const NO_KEYS = new Set();
  function inputFor(player, dt) {
    // Only the first two have keys of their own on the keyboard.
    const first = player.index === 0, keyed = player.index < KEYBOARD_PLAYERS, down = keyed ? keys : NO_KEYS, hit = keyed ? pressed : NO_KEYS;
    let forward = Number(down.has(first ? 'KeyW' : 'ArrowUp')) - Number(down.has(first ? 'KeyS' : 'ArrowDown'));
    let strafe = Number(down.has(first ? 'KeyD' : 'ArrowRight')) - Number(down.has(first ? 'KeyA' : 'ArrowLeft'));
    let fire = first ? mouseDown : down.has('KeyP');
    let tapped = hit.has(first ? 'Fire' : 'KeyP'); // also catches a click that is over before the next frame
    let aim = first ? aimDown : down.has('ShiftRight');
    let sprint = first && down.has('ShiftLeft');
    let interact = down.has(first ? 'KeyE' : 'Enter');
    let usePressed = hit.has(first ? 'KeyE' : 'Enter');
    let jump = hit.has(first ? 'Space' : 'KeyN');
    if (hit.has(first ? 'KeyR' : 'KeyU')) reload(player);
    if (first) {
      if (hit.has('Digit1')) switchWeapon(player, 0);
      if (hit.has('Digit2')) switchWeapon(player, 1);
      if (hit.has('Digit3')) switchWeapon(player, 2);
    } else if (keyed) {
      if (hit.has('KeyO')) switchWeapon(player);
      const { look } = settings.players[player.index];
      turnAim(player, (Number(down.has('KeyJ')) - Number(down.has('KeyL'))) * dt * 1.9 * look, (Number(down.has('KeyI')) - Number(down.has('KeyK'))) * dt * 1.6 * look);
    }
    // The keys keep working next to a controller, so nobody is stuck when its battery dies.
    const pad = player.pad = assignedPads[player.index] ?? null, setup = pad && setupFor(player.index, pad), label = `/ ${setup?.name ?? (first ? 'KEYBOARD + MOUSE' : keyed ? 'ARROWS + IJKL' : 'NO CONTROLLER')}`;
    if (player.elements['input-name'].textContent !== label) player.elements['input-name'].textContent = label;
    player.hints = setup?.hints ?? KEY_HINTS[player.index] ?? PAD_HINTS;
    if (pad) {
      const options = settings.players[player.index], { moveX, moveY, lookX, lookY, held } = readPad(pad, setup.layout, options), was = player.padPrevious;
      forward += moveY; strafe += moveX;
      const eye = player.camera.position;
      const assist = aimAssist(
        { x: eye.x, y: eye.y, z: eye.z, yaw: player.yaw + player.kick.yaw, pitch: player.pitch + player.kick.pitch },
        options.assist === 'off' || player.health <= 0 ? [] : assistTargets(), options.assist, dt, Boolean(moveX || moveY || lookX || lookY), (zombie) => inSight(player, zombie),
      );
      const speed = (player.aim ? options.aim : 1) * assist.slow * dt;
      turnAim(player, -lookX * 3.2 * options.horizontal * speed + assist.yaw, lookY * 2.3 * options.vertical * speed + assist.pitch);
      // Sprint is a click, as on consoles: it lasts until the stick is let go or the button is pressed again.
      if (held.sprint && !was.sprint) player.padSprint = !player.padSprint;
      if (moveY < 0.5) player.padSprint = false;
      fire ||= held.fire; aim ||= held.aim; sprint ||= player.padSprint; interact ||= held.interact;
      usePressed ||= held.interact && !was.interact;
      jump ||= held.jump && !was.jump;
      if (held.reload && !was.reload) reload(player);
      if (held.switch && !was.switch) switchWeapon(player);
      player.padPrevious = held;
    } else { player.padPrevious = {}; player.padSprint = false; }
    const length = Math.hypot(forward, strafe);
    if (length > 1) { forward /= length; strafe /= length; }
    tapped ||= fire && !player.shotLatch;
    return { forward, strafe, fire, tapped, aim, sprint, interact, usePressed, jump };
  }

  /** The infected as aim assist sees them: a line from the hips to the head. Partners are never in this list. */
  function assistTargets() {
    return zombies.map((zombie) => {
      const head = zombie.parts.find((part) => part.userData.head)?.matrixWorld.elements;
      const placed = head && Math.hypot(head[12] - zombie.x, head[14] - zombie.z) < 1.5; // a figure spawned this frame has no pose yet
      return {
        ref: zombie, low: { x: zombie.x, y: zombie.y + (zombie.crawling ? 0.12 : 0.62), z: zombie.z },
        high: placed ? { x: head[12], y: head[13], z: head[14] } : { x: zombie.x, y: zombie.y + (zombie.crawling ? 0.4 : 1.5), z: zombie.z },
      };
    });
  }
  /** Whether a player has a free line to an infected. Asked for the same one every frame, so the answer is kept for a moment. */
  function inSight(player, zombie) {
    const memo = player.sight;
    if (memo.zombie !== zombie || elapsed - memo.time > 0.15) {
      const eye = player.camera.position;
      sightDirection.set(zombie.x - eye.x, zombie.y + (zombie.crawling ? 0.3 : 1.1) - eye.y, zombie.z - eye.z);
      sightRay.far = sightDirection.length();
      sightRay.set(eye, sightDirection.normalize());
      Object.assign(memo, { zombie, time: elapsed, clear: !sightRay.intersectObjects(world.occluders, false).length });
    }
    return memo.clear;
  }

  function particle(position, color, size = 0.06, lifetime = 0.3) {
    const mesh = pools.spark.pop();
    if (!mesh) return;
    mesh.material.color.set(color); mesh.scale.setScalar(size); mesh.position.copy(position); mesh.visible = true;
    effects.push({ mesh, life: lifetime, maxLife: lifetime, velocity: new THREE.Vector3((Math.random() - 0.5) * 2, Math.random() * 2, (Math.random() - 0.5) * 2) });
  }
  gore.onThud = (point) => audio.thud(point, 0.6);
  // force: 1 for a bullet, more for a blast, which also drowns out the sound of it.
  function loseLimb(zombie, lost, away, force = 1) {
    const wound = lost.group.position, blast = force > 1;
    gore.burst(wound, away, blast ? 22 : 48, 3.4, 0.015); gore.burst(wound, null, blast ? 10 : 26, 2.4, 0.013);
    gore.throwLimb(lost, new THREE.Vector3(away.x * (1.6 + Math.random()) + (Math.random() - 0.5) * 1.6, 1.6 + Math.random() * 1.4, away.z * (1.6 + Math.random()) + (Math.random() - 0.5) * 1.6).multiplyScalar(force));
    gore.bleed(lost.stump);
    if (!blast) { audio.sever(wound); audio.zombieVoice(zombie, 'attack'); }
    if (lost.interrupted) { zombie.strike = 0; zombie.attack = Math.max(zombie.attack, 0.7); }
    if (zombie.falling) { zombie.strike = 0; zombie.attack = Math.max(zombie.attack, 1.3); }
  }
  // A rifle round through the skull: the head comes apart in a fountain of blood.
  function burstHead(zombie, away) {
    const burst = zombie.burstHead();
    if (!burst) return;
    const { at, stump, pieces } = burst, up = new THREE.Vector3(0, 1, 0);
    gore.burst(at, away, 120, 3.6, 0.024); gore.burst(at, up, 60, 2.2, 0.018); gore.burst(at, null, 70, 1.8, 0.016);
    for (let i = 0; i < 10; i++) particle(at.clone().addScaledVector(away, Math.random() * 0.4), i % 2 ? '#7a0c08' : '#4f0604', 0.09 + Math.random() * 0.1, 0.25 + Math.random() * 0.2);
    gore.bleed(stump, 7);
    for (const piece of pieces) {
      const spread = new THREE.Vector3(Math.random() - 0.5, Math.random() * 0.8 + 0.4, Math.random() - 0.5).multiplyScalar(2.4);
      gore.throwLimb(piece, spread.addScaledVector(away, 2 + Math.random() * 2.5));
    }
    // The body falls along `away`, so the pool goes where the neck lands and the spray trail runs on past it.
    gore.splat(at.x, at.y - 1.2, at.z, 0.9);
    gore.splat(at.x + away.x * 1.5, at.y - 1.2, at.z + away.z * 1.5, 1.6);
    for (let i = 0; i < 7; i++) {
      const d = 1.9 + i * 0.4 + Math.random() * 0.3;
      gore.splat(at.x + away.x * d + (Math.random() - 0.5) * 0.6, at.y - 1.2, at.z + away.z * d + (Math.random() - 0.5) * 0.6, 1 - i * 0.1);
    }
    audio.headBurst(at);
  }
  const detonating = []; // bursters whose vest was hit, until updateZombies() sets them off in the same frame
  /** A kill for this player. Its points are shown and counted once the frame is over, see showPoints(). */
  function award(player, zombie, head = false) {
    player.kills++; player.gains.push({ points: killPoints(zombie.role), head });
  }
  /** Everything a player scored this frame as one line above the crosshair; a blast that takes several is a single sum. */
  function showPoints(player) {
    const { gains } = player;
    if (!gains.length) return;
    const base = gains.reduce((sum, { points }) => sum + points, 0), doubled = gains.every(({ head }) => head);
    const total = gains.reduce((sum, { points, head }) => sum + points * (head ? HEADSHOT_SCORE : 1), 0);
    const popup = document.createElement('div');
    popup.className = 'point-popup'; popup.textContent = `+${doubled ? base : total}`;
    if (doubled) popup.append(Object.assign(document.createElement('b'), { textContent: `×${HEADSHOT_SCORE}` }));
    popup.addEventListener('animationend', () => popup.remove());
    // The newest line sits right above the crosshair and pushes the ones still fading upwards.
    player.elements['point-popups'].prepend(popup);
    player.score += total; player.elements['score-number'].textContent = player.score;
    gains.length = 0;
  }
  function hurtZombie(player, hit, away, damage) {
    const { zombie, head, limb, segment } = hit.object.userData;
    player.hit = 0.14;
    const facing = zombie.root.rotation.y, fromFront = away.x * Math.sin(facing) + away.z * Math.cos(facing) < 0.15;
    zombie.stagger = Math.max(zombie.stagger, 0.12 + damage * 0.005);
    zombie.flinch(Math.min(1, damage / 40) * (head ? 1.4 : limb ? 0.6 : 1), THREE.MathUtils.clamp((hit.point.x - zombie.x) * Math.cos(facing) - (hit.point.z - zombie.z) * Math.sin(facing), -0.25, 0.25) * 4);
    const back = away.clone().negate();
    gore.burst(hit.point, away, 9, 2.4); gore.burst(hit.point, back, 6, 1.2);
    // What tells the shooter from afar that the bullet landed: a cloud of blood thrown back towards them.
    gore.mist(hit.point.clone().addScaledVector(back, 0.12), back, head ? 0.32 : limb ? 0.21 : 0.29, 0.65 + 0.35 * Math.min(1, world.lamps.lightAt(hit.point)));
    // Arms and legs do not cost it its life, they come off.
    const lost = limb ? zombie.hurtLimb(limb, segment, damage) : null;
    if (!limb) zombie.health -= damage * (head ? HEADSHOT : 1);
    // A rifle headshot always takes the head off, and nothing walks on without one.
    const burst = head && WEAPONS[player.weapon].headBurst;
    if (burst) zombie.health = Math.min(zombie.health, 0);
    if (lost) loseLimb(zombie, lost, away);
    const killed = zombie.health <= 0 || zombie.helpless;
    audio.hit(hit.point, head, killed);
    if (!killed) return;
    if (burst) burstHead(zombie, away);
    award(player, zombie, head);
    if (setsOffVest(zombie.role, { head, limb })) {
      totalKills++; zombie.setOffBy = player;
      zombies.splice(zombies.indexOf(zombie), 1); detonating.push(zombie);
    } else killZombie(zombie, fromFront);
  }
  function killZombie(zombie, fromFront) {
    totalKills++;
    zombies.splice(zombies.indexOf(zombie), 1);
    zombie.life = 9; corpses.push(zombie); zombie.die(fromFront);
    // The oldest bodies make room, however many fall at once.
    for (let i = 0; i < corpses.length - 14; i++) corpses[i].life = Math.min(corpses[i].life, 1);
    audio.zombieVoice(zombie, 'death');
  }

  function swingKnife(player, heavy) {
    if (player.shotDelay > 0 || player.health <= 0) return;
    const attack = WEAPONS[player.weapon][heavy ? 'heavy' : 'light'];
    player.shotDelay = attack.interval; player.trigger = 0;
    player.swing = { attack, heavy, wait: attack.hit };
    player.viewmodel.fire(attack.clips[player.swings++ % attack.clips.length]); player.avatar.fire();
    audio.swing(heavy);
  }
  // Fan of rays the blade sweeps, [right, up] in radians; the middle one decides if it finds something.
  const SWEEP = [[0, 0], [0, -0.13], [0.12, -0.04], [-0.12, -0.04], [0.25, -0.06], [-0.25, -0.06]];
  /** The moment the blade lands. */
  function landKnife(player, { attack, heavy }) {
    player.camera.updateMatrixWorld(true);
    const near = zombies.filter((zombie) => Math.hypot(zombie.x - player.x, zombie.z - player.z) < attack.reach + 1.5);
    const targets = [...near.flatMap((zombie) => zombie.parts), ...world.occluders], origin = player.camera.position;
    let wall = null;
    raycaster.far = attack.reach;
    for (const [side, rise] of SWEEP) {
      const direction = new THREE.Vector3(side, rise, -1).normalize().transformDirection(player.camera.matrixWorld);
      raycaster.set(origin, direction);
      const hits = raycaster.intersectObjects(targets, false), blocked = hits.findIndex((hit) => !hit.object.userData.zombie);
      const flesh = blocked < 0 ? hits : hits.slice(0, blocked), { zombie } = flesh[0]?.object.userData ?? {};
      if (!side && !rise && blocked >= 0) wall = hits[blocked];
      if (!zombie) continue;
      // Infected hold their arms out: a blow aimed at the chest goes past them, a limb only takes it when nothing else is behind.
      const own = flesh.filter((hit) => hit.object.userData.zombie === zombie);
      const hit = own.find((item) => item.object.userData.head) ?? own.find((item) => !item.object.userData.limb) ?? own[0];
      audio.stab(hit.point, heavy);
      hurtZombie(player, hit, direction, attack.damage);
      wall = null;
      break;
    }
    raycaster.far = Infinity;
    if (!wall) return;
    audio.clank(wall.point);
    for (let i = 0; i < 7; i++) particle(wall.point, i % 2 ? '#ffd9a0' : '#e1c89d', 0.018, 0.22);
  }

  function shoot(player) {
    const weapon = WEAPONS[player.weapon], slot = player.inventory[player.weapon];
    if (player.shotDelay > 0 || player.reload || player.health <= 0) return;
    player.trigger = 0;
    if (!slot.ammo) { audio.dryFire(); reload(player); player.shotDelay = 0.2; return; }
    slot.ammo--; player.shotDelay += weapon.interval; player.recoil = 1;
    audio.gunshot(player.weapon);
    player.camera.updateMatrixWorld(true);
    const spread = weapon.spread * (player.aim ? 0.22 : 1);
    raycaster.setFromCamera(new THREE.Vector2((Math.random() - 0.5) * spread, (Math.random() - 0.5) * spread), player.camera);
    const targets = zombies.flatMap((zombie) => zombie.parts);
    const hits = raycaster.intersectObjects([...targets, ...world.occluders], false);
    const hit = hits[0];
    if (hit) {
      if (hit.object.userData.zombie) hurtZombie(player, hit, raycaster.ray.direction, weapon.damage);
      else {
        impacts.add(hit); audio.impact(hit.point);
        for (let i = 0; i < 3; i++) particle(hit.point, '#e1c89d', 0.035);
      }
    }
    // This bullet left on the current aim; its recoil moves the next one.
    kickRecoil(player.kick, weapon, player.aim);
    player.cant = (Math.random() - 0.5) * 2;
    const gun = player.viewmodel;
    gun.fire(); player.avatar.fire();
    gun.root.updateMatrixWorld(true);
    const start = gun.flash.getWorldPosition(new THREE.Vector3()).applyMatrix4(player.camera.matrixWorld);
    const end = hit ? hit.point : raycaster.ray.at(50, new THREE.Vector3());
    const tracer = pools.tracer.pop();
    if (tracer) {
      const points = tracer.geometry.attributes.position;
      points.setXYZ(0, start.x, start.y, start.z); points.setXYZ(1, end.x, end.y, end.z); points.needsUpdate = true;
      tracer.visible = true;
      effects.push({ mesh: tracer, life: 0.055, maxLife: 0.055, opacity: 0.6 });
    }
  }

  function updateCamera(player, dt) {
    player.camera.position.set(player.x, player.y + (player.health > 0 ? SCALE.eyeHeight + player.dip + Math.sin(player.bob * 2) * 0.018 * Number(player.moving && player.grounded) : 0.65), player.z);
    player.camera.rotation.set(THREE.MathUtils.clamp(player.pitch + player.kick.pitch + player.dip * 0.3, -1.5, 1.5), player.yaw + player.kick.yaw, player.recoil * player.cant * 0.004, 'YXZ');
    if (player.shake > 0) {
      const force = player.shake ** 2, wave = (rate, phase) => Math.sin(elapsed * rate + phase) * 0.6 + Math.sin(elapsed * rate * 1.7 + phase * 2) * 0.4;
      player.camera.rotation.x += wave(41, 0) * force * 0.045; player.camera.rotation.y += wave(37, 2) * force * 0.04; player.camera.rotation.z += wave(33, 4) * force * 0.05;
      player.camera.position.y += wave(47, 1) * force * 0.05;
      player.shake = Math.max(0, player.shake - dt * 1.1);
    }
    const { width, height } = viewport(player), aspect = width / height;
    const referenceFov = settings.fov - (player.aim ? 16 : 0);
    const targetFov = THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(referenceFov) / 2) * (16 / 9) / aspect));
    player.camera.fov = THREE.MathUtils.lerp(player.camera.fov, targetFov, 1 - Math.exp(-dt * 14));
    player.camera.aspect = aspect; player.camera.updateProjectionMatrix(); player.camera.updateMatrixWorld(true);
    player.gunCamera.aspect = aspect;
    // Narrow viewmodel FOV renders hands and weapon large like Apex; capped so wide split-screen keeps the magazine in frame.
    player.gunCamera.fov = THREE.MathUtils.radToDeg(2 * Math.atan(0.8 / Math.min(aspect, 16 / 9)));
    player.gunCamera.updateProjectionMatrix();
    updateGunLight(player, dt);
    const gun = player.viewmodel, walking = player.moving && player.grounded;
    gun.root.visible = player.health > 0;
    if (!gun.root.visible) return;
    const reloadProgress = player.reload ? Math.max(1e-3, 1 - player.reload / WEAPONS[player.weapon].reload) : 0;
    const aimed = gun.animate(dt, { reload: reloadProgress, empty: player.reloadEmpty, aim: player.aim, moving: walking, sprinting: player.sprinting && walking && !player.recoil, stride: player.bob / (Math.PI * 2) });
    // Weapon weight: it lags behind take-off and fall and sinks into the arms on landing.
    const loose = 1 - aimed * 0.75, weight = (player.float + player.dip * 0.32) * loose;
    gun.root.position.set(0, weight, player.recoil * (0.035 - aimed * 0.015) - player.dip * 0.12 * loose);
    const jolt = player.recoil * player.cant * (1 - aimed * 0.8);
    gun.root.rotation.set(player.recoil * (0.06 - aimed * 0.035) + weight * 1.1, jolt * 0.014, player.dip * 0.35 * loose + jolt * 0.03);
    if (!gun.flash) return;
    gun.flash.visible = player.recoil > 0.72;
    gun.flash.material.rotation = Math.random() * Math.PI;
  }

  /** Knees and arms as springs: a quick crouch at take-off, a deeper one on landing. */
  function updateSuspension(player, dt, jumped, impact) {
    if (jumped) player.dipSpeed -= 0.75;
    if (impact > 1.5) player.dipSpeed -= Math.min(impact, 10) * 0.42;
    for (let left = dt; left > 0; left -= 0.008) {
      const step = Math.min(left, 0.008);
      player.dipSpeed += (-player.dip * 175 - player.dipSpeed * 17) * step;
      player.dip = THREE.MathUtils.clamp(player.dip + player.dipSpeed * step, -0.28, 0.05);
    }
    player.float = THREE.MathUtils.damp(player.float, player.grounded ? 0 : THREE.MathUtils.clamp(-player.vy * 0.0055, -0.032, 0.034), 13, dt);
  }

  function updatePlayers(dt) {
    for (const player of players) {
      let jumped = false, impact = 0;
      const input = inputFor(player, dt), weapon = WEAPONS[player.weapon];
      // While the trigger is held, the part of a frame a shot was overdue counts towards the next one, so the rate of fire does not depend on the frame rate.
      player.shotDelay = Math.max(player.shotLatch ? -dt : 0, player.shotDelay - dt);
      player.recoil = Math.max(0, player.recoil - dt * 12);
      settleRecoil(player.kick, weapon, dt);
      // A click shortly before the weapon is ready again still counts, so quick tapping never loses a shot.
      player.trigger = input.tapped ? 0.14 : Math.max(0, player.trigger - dt);
      player.hit = Math.max(0, player.hit - dt);
      player.damageFlash = Math.max(0, player.damageFlash - dt * 1.6);
      for (const type of ['health', 'ammo']) player.stationCooldown[type] = Math.max(0, player.stationCooldown[type] - dt);
      if (player.reload) {
        player.reload = Math.max(0, player.reload - dt);
        if (!player.reload) reloadWeapon(player.inventory, player.weapon);
      }
      player.elements['interact-prompt'].hidden = true;
      if (player.health > 0) {
        player.aim = input.aim && !weapon.melee;
        player.moving = Math.hypot(input.forward, input.strafe) > 0.1;
        const sprinting = input.sprint && player.moving && player.stamina > 0.05 && !player.aim;
        player.stamina = THREE.MathUtils.clamp(player.stamina + dt * (sprinting && player.grounded ? -0.23 : 0.16), 0, 1);
        player.sprinting = sprinting && !input.fire && !player.swing;
        const speed = (sprinting ? 6.7 : player.aim ? 2.2 : 4) * weapon.mobility;
        jumped = stepMovement(player, { ...input, yaw: player.yaw, speed }, dt, world.obstacles);
        if (jumped) audio.jump();
        impact = player.landed ?? 0;
        if (player.landed) { if (player.landed > 3) audio.land(player.landed); else audio.footstep(0.9); player.landed = 0; }
        player.moving = Math.hypot(player.vx, player.vz) > 0.2;
        const stride = Math.floor(player.bob / Math.PI);
        player.bob += dt * (sprinting ? 12 : 8) * weapon.mobility * Number(player.moving);
        if (player.grounded && Math.floor(player.bob / Math.PI) !== stride) audio.footstep(sprinting ? 1.25 : player.aim ? 0.45 : 0.85);
        if (weapon.melee) {
          if (input.aim) swingKnife(player, true);
          else if (input.fire || player.trigger) swingKnife(player, false);
          if (player.swing && (player.swing.wait -= dt) <= 0) {
            updateCamera(player, 0); landKnife(player, player.swing);
            player.swing = null;
          }
        } else if (player.trigger || (weapon.automatic && input.fire)) {
          updateCamera(player, 0); shoot(player);
        }
        interactWithWorld(player, input, dt);
      } else {
        player.moving = player.sprinting = player.aim = false; player.swing = null;
        stepMovement(player, { forward: 0, strafe: 0, yaw: player.yaw, speed: 0, jump: false }, dt, world.obstacles);
        player.landed = 0;
      }
      if (!player.pad && player.index >= KEYBOARD_PLAYERS) prompt(player, 'NO CONTROLLER · PRESS A BUTTON ON ONE TO PLAY');
      updateSuspension(player, dt, jumped, impact);
      player.shotLatch = input.fire;
      updateCamera(player, dt);
      player.avatar.root.position.set(player.x, player.y, player.z);
      player.avatar.root.rotation.y = player.yaw + Math.PI;
      const sin = Math.sin(player.yaw), cos = Math.cos(player.yaw), alive = Number(player.health > 0);
      player.avatar.updateAnimation(dt, {
        forward: -(player.vx * sin + player.vz * cos) * alive, strafe: (player.vx * cos - player.vz * sin) * alive,
        pitch: player.pitch, weapon: player.weapon, down: player.health <= 0, sprint: player.sprinting,
        airborne: !player.grounded && player.health > 0, vy: player.vy, landed: impact,
      });
      if (players.length > 1) player.avatar.setViewDistance(Math.min(...players.filter((other) => other !== player).map((other) => Math.hypot(other.x - player.x, other.z - player.z))));
      updateHud(player);
    }
    updateFlashLights();
  }

  function prompt(player, text) {
    player.elements['interact-prompt'].hidden = false;
    player.elements['interact-prompt'].textContent = text;
  }
  function interactWithWorld(player, input, dt) {
    const key = player.hints.interact;
    const partner = players.find((other) => other !== player && other.health <= 0 && Math.hypot(other.x - player.x, other.z - player.z, other.y - player.y) < 2.2);
    if (partner) {
      player.revive = input.interact ? player.revive + dt : 0;
      prompt(player, `HOLD ${key} · REVIVE ${Math.min(100, Math.round(player.revive / 3 * 100))}%`);
      if (player.revive >= 3) { partner.health = 60; player.revive = 0; audio.revive(); }
      return;
    }
    player.revive = 0;
    const station = world.stations.find((item) => Math.hypot(item.x - player.x, item.z - player.z, player.y) < 2.5);
    if (!station) return;
    const cooldown = player.stationCooldown[station.type];
    prompt(player, cooldown ? `${station.type === 'health' ? 'MED' : 'AMMO'} STATION · READY IN ${Math.ceil(cooldown)}s` : `${key} · ${station.type === 'health' ? 'RESTORE HEALTH' : 'REFILL AMMO'} / FREE`);
    if (!input.usePressed || cooldown) return;
    if (station.type === 'health') player.health = 100;
    else player.inventory = createInventory();
    cancelReload(player);
    player.stationCooldown[station.type] = station.type === 'health' ? 20 : 15;
    audio.station(station.type);
  }

  function updateHud(player) {
    const el = player.elements, slot = player.inventory[player.weapon], { melee, name } = WEAPONS[player.weapon], { hints } = player;
    el['health-number'].textContent = Math.ceil(player.health);
    el['health-fill'].style.width = `${player.health}%`;
    el['health-fill'].style.background = player.health < 30 ? '#ef9069' : '#b4d2b0';
    el['sprint-track'].style.width = `${player.stamina * 100}%`;
    el['movement-readout'].textContent = `${Math.hypot(player.vx, player.vz).toFixed(1)} M/S · ${player.grounded ? 'GROUNDED' : 'AIRBORNE'}`;
    el['weapon-name'].textContent = name;
    el['ammo-count'].textContent = melee ? '—' : player.reload ? '···' : String(slot.ammo).padStart(2, '0');
    el['ammo-reserve'].textContent = melee ? '' : ` / ${slot.reserve}`;
    el['weapon-keys'].textContent = player.reload ? 'RELOADING' : melee ? `${hints.fire} SLASH · ${hints.aim} STAB · ${hints.switch} SWITCH` : `${hints.reload} RELOAD · ${hints.switch} SWITCH`;
    el['damage-overlay'].style.opacity = player.damageFlash * 0.6 + (player.health <= 0 ? 0.4 : 0);
    el.hitmarker.style.opacity = player.hit ? 1 : 0;
    el['down-message'].hidden = player.health > 0;
    el.crosshair.style.opacity = player.health <= 0 ? 0 : player.aim ? 0.3 : 0.8;
  }

  function spawnZombie(role = 'walker') {
    // Never right in front of somebody, and not at the far end of the village if a closer gateway will do.
    const spawn = findSpawn(SPAWNS, world.obstacles, floorAt, { avoid: players.filter((player) => player.health > 0), clear: 11, far: 34 });
    // The clerk's longer running stride matches the speed of the brief charges.
    const zombie = createInfected(role === 'sprinter' || role === 'burster' ? 1 : undefined, role);
    // Wrench carriers jog: the swing only scares if they can actually close in.
    const pace = role === 'tool' ? THREE.MathUtils.clamp(zombie.runSpeed * (1.95 + Math.random() * 0.3), 3.1, 3.9)
      : role === 'runner'
      ? THREE.MathUtils.clamp(zombie.runSpeed * (1.85 + Math.min(0.18, wave * 0.02)), 3.1, 4.35)
      : THREE.MathUtils.clamp(zombie.walkSpeed * (1.5 + Math.random() * 0.16), 1.15, 1.65);
    Object.assign(zombie, { ...spawn, ability: createZombieAbility(), idle: 0, idleX: spawn.x, idleZ: spawn.z, health: zombieHealth(role, wave), speed: pace, velocity: 0, stagger: 0, trail: 0, wasFalling: false, attack: 0.5, strike: 0, hits: [], strikeClock: 0, chargeWait: 2 + Math.random() * 3, path: [], repath: 0, voice: 0.5 + Math.random() * 4 });
    zombie.parts.forEach((part) => { part.userData.zombie = zombie; });
    zombie.root.position.set(zombie.x, zombie.y, zombie.z); scene.add(zombie.root); zombies.push(zombie);
    return zombie;
  }
  function damage(player, amount) {
    player.health = Math.max(0, player.health - amount); player.damageFlash = 1;
    audio.hurt(); rumble(player, 160, 0.35 + amount / 40);
    if (!player.health) { cancelReload(player); player.revive = 0; }
  }
  const sightRay = new THREE.Raycaster(), sightOrigin = new THREE.Vector3(), sightDirection = new THREE.Vector3();
  /** Nothing solid between an infected and its prey, at the height it strikes from (or a blast goes off). */
  function canReach(zombie, target, height = zombie.crawling ? 0.4 : 1.2) {
    sightOrigin.set(zombie.x, zombie.y + height, zombie.z);
    sightDirection.set(target.x - zombie.x, target.y - zombie.y, target.z - zombie.z);
    sightRay.far = sightDirection.length();
    sightRay.set(sightOrigin, sightDirection.normalize());
    return !sightRay.intersectObjects(world.occluders, false).length;
  }
  function burstZombie(zombie, living) {
    const point = new THREE.Vector3(zombie.x, zombie.y + 1.15, zombie.z);
    explosions.burst(point, { low: 0.4, medium: 0.7 }[settings.effects] ?? 1);
    // Whoever wears the charge is torn apart: every limb flies its own way, the rest is rain.
    const outwards = (speed) => new THREE.Vector3(Math.random() - 0.5, 0.35 + Math.random() * 0.7, Math.random() - 0.5).normalize().multiplyScalar(speed);
    for (const limb of ['arm_l', 'arm_r', 'leg_l', 'leg_r']) {
      const lost = zombie.hurtLimb(limb, 0, 999);
      if (lost) gore.throwLimb(lost, outwards(5 + Math.random() * 5));
    }
    for (const piece of zombie.burstHead()?.pieces ?? []) gore.throwLimb(piece, outwards(4 + Math.random() * 6));
    gore.burst(point, null, 150, 9, 0.022); gore.burst(point, new THREE.Vector3(0, 1, 0), 60, 6, 0.018);
    for (let i = 0; i < 16; i++) {
      const a = Math.random() * Math.PI * 2, d = 0.8 + Math.random() * 3.2, x = point.x + Math.cos(a) * d, z = point.z + Math.sin(a) * d;
      if (!collides(x, z, 0.2, world.obstacles, zombie.y, 0.05)) gore.splat(x, zombie.y, z, 0.25 + Math.random() * 0.7);
    }
    const closest = Math.min(...players.map((player) => Math.hypot(player.x - zombie.x, player.z - zombie.z)));
    audio.explosion(point, closest < BLAST_RADIUS * 1.6);
    for (const player of players) {
      const force = THREE.MathUtils.clamp(1.25 - Math.hypot(player.x - zombie.x, player.z - zombie.z) / 16, 0, 1);
      player.shake = Math.max(player.shake, force); rumble(player, 380, force);
    }
    for (const player of living) {
      const distance = Math.hypot(player.x - zombie.x, player.y - zombie.y, player.z - zombie.z);
      const amount = blastDamage(distance, distance < BLAST_RADIUS && canReach(zombie, player, 1.15));
      if (amount) damage(player, amount);
    }
    // The other infected are not spared: close ones die, the ones further out are torn up and keep crawling.
    for (const other of [...zombies]) {
      if (other === zombie) continue;
      const dx = other.x - zombie.x, dz = other.z - zombie.z, distance = Math.hypot(dx, other.y - zombie.y, dz);
      if (distance >= BLAST_RADIUS || !canReach(zombie, other, 1.15)) continue;
      const { damage: hurt, limbs } = blastWounds(distance, other.levels), flat = Math.hypot(dx, dz) || 1, away = new THREE.Vector3(dx / flat, 0, dz / flat);
      for (const [limb, segment] of limbs) {
        const lost = other.hurtLimb(limb, segment, 999);
        if (lost) loseLimb(other, lost, away, 2.4 - distance / BLAST_RADIUS);
      }
      other.health -= hurt; other.stagger = Math.max(other.stagger, 0.9);
      other.flinch(1.6 - distance / BLAST_RADIUS, Math.random() * 2 - 1);
      const facing = other.root.rotation.y;
      if (other.health <= 0 || other.helpless) {
        // Whoever shot the vest gets the infected it takes along.
        if (zombie.setOffBy) award(zombie.setOffBy, other);
        killZombie(other, away.x * Math.sin(facing) + away.z * Math.cos(facing) < 0);
      }
    }
    zombie.dispose();
  }
  const wrenchHead = new THREE.Vector3();
  /** A blow lands: a wrench has to come down on the body, bare hands only need the target in reach. */
  function blowLands(zombie, target, reach) {
    if (target.health <= 0 || !canReach(zombie, target)) return false;
    const tip = zombie.toolTip(wrenchHead);
    if (!tip) return Math.hypot(target.x - zombie.x, target.y - zombie.y, target.z - zombie.z) < reach;
    return Math.hypot(tip.x - target.x, tip.z - target.z) < 0.85 && tip.y > target.y + 0.2 && tip.y < target.y + 2.1;
  }
  const smooth = (t, { start, end }) => { const u = THREE.MathUtils.clamp((t - start) / (end - start), 0, 1); return u * u * (3 - 2 * u); };
  /** Distance to the closest player; split-screen views are half as high or smaller, so detail can drop sooner. */
  function viewDistance(body) {
    return Math.min(...players.map((player) => Math.hypot(player.x - body.x, player.z - body.z))) * (players.length > 2 ? 2 : players.length > 1 ? 1.5 : 1);
  }
  function updateZombies(dt) {
    const living = players.filter((player) => player.health > 0);
    if (!living.length) {
      mode = 'over'; releaseInput();
      if (document.pointerLockElement) document.exitPointerLock();
      $('#gameover').hidden = false;
      $('#results').textContent = `Wave ${wave || 1} · ${players.reduce((sum, { score }) => sum + score, 0)} points · ${totalKills} infected eliminated · ${Math.floor(gameTime / 60)}m ${Math.floor(gameTime % 60)}s survived${players.length > 1 ? ` · ${players.map(({ index, score, kills }) => `${PLAYER_NAMES[index]} ${score} points, ${kills} kills`).join(' / ')}` : ''}`;
      return;
    }
    const spent = new Set(detonating.splice(0));
    for (const zombie of zombies) {
      const oldX = zombie.x, oldZ = zombie.z;
      const nearest = living.reduce((best, player) => Math.hypot(player.x - zombie.x, player.z - zombie.z) < Math.hypot(best.x - zombie.x, best.z - zombie.z) ? player : best);
      const { role, ability, crawling, falling } = zombie;
      const special = role === 'burster' || role === 'sprinter';
      const oldPhase = ability.phase, committed = oldPhase === 'charge' || oldPhase === 'fuse';
      const target = role === 'burster' && committed && ability.target?.health > 0 ? ability.target : nearest;
      const dx = target.x - zombie.x, dz = target.z - zombie.z, distance = Math.hypot(dx, dz);
      const gap = Math.hypot(distance, target.y - zombie.y);
      const facing = distance < 0.01 || (Math.sin(zombie.root.rotation.y) * dx + Math.cos(zombie.root.rotation.y) * dz) / distance > 0.82;
      const visible = special && gap < (role === 'burster' ? LOCK_RANGE : 10) + 0.1 && !crawling && !falling && canReach(zombie, target);
      if (special) {
        stepZombieAbility(role, ability, dt, {
          target: committed && oldPhase === 'charge' && target !== ability.target ? null : target,
          distance: gap, visible, facing, able: !crawling && !falling && !zombie.strike,
        });
        zombie.signal(ability.phase, elapsed);
        if (ability.phase === 'spent') { spent.add(zombie); continue; }
        if (ability.phase !== oldPhase) {
          if (ability.phase === 'charge' || ability.phase === 'fuse') audio.reactorCue(zombie, ability.phase);
          if (ability.phase === 'burst') audio.zombieVoice(zombie, 'attack');
        }
      }
      zombie.repath -= dt; zombie.attack -= dt; zombie.voice -= dt;
      if (zombie.voice <= 0) { zombie.voice = 3 + Math.random() * 6; audio.zombieVoice(zombie, 'groan'); }
      if (zombie.repath <= 0) {
        zombie.path = findPath(zombie, target, world.obstacles); zombie.repath = 0.8 + Math.random() * 0.4;
      }
      const charging = ability.phase === 'charge', rushing = charging || ability.phase === 'burst';
      const stationary = ability.phase === 'lock' || ability.phase === 'fuse';
      const direct = (special ? visible && (rushing || distance < 2.2) : distance < 2.2) && walkable(zombie, target, world.obstacles);
      const waypoint = direct ? target : zombie.path[0];
      const { reach, power, stand, swing, charge } = zombie.threat;
      zombie.chargeWait -= dt;
      zombie.stagger = Math.max(0, zombie.stagger - dt);
      if (zombie.wasFalling && !falling) audio.thud(zombie, 1);
      zombie.wasFalling = falling;
      let wanted = 0;
      if (stationary) {
        const turn = Math.atan2(dx, dz) - zombie.root.rotation.y;
        zombie.root.rotation.y += Math.atan2(Math.sin(turn), Math.cos(turn)) * (1 - Math.exp(-dt * 8));
      } else if (waypoint && distance > (charging ? 0.5 : stand) && !zombie.strike && !falling) {
        const dx = waypoint.x - zombie.x, dz = waypoint.z - zombie.z, length = Math.hypot(dx, dz);
        if (length > 0.08) {
          let vx = dx / length, vz = dz / length;
          for (const other of zombies) {
            if (other === zombie) continue;
            const ox = zombie.x - other.x, oz = zombie.z - other.z, dist = Math.hypot(ox, oz);
            if (dist > 0.01 && dist < 0.95) { const push = (0.95 - dist) * 2.2; vx += ox / dist * push; vz += oz / dist * push; }
          }
          const offset = Math.atan2(dx, dz) - zombie.root.rotation.y, turn = Math.atan2(Math.sin(offset), Math.cos(offset));
          zombie.root.rotation.y += turn * (1 - Math.exp(-dt * (crawling ? 2.4 : 4.5)));
          // Turn first, then go: nobody glides sideways. Being hit breaks the stride.
          wanted = (crawling ? zombie.crawlSpeed * 1.2 : charging ? 5.9 : rushing ? 4.9 : zombie.speed) * Math.max(0.15, Math.cos(turn)) * (zombie.stagger ? 0.3 : 1);
          zombie.velocity = THREE.MathUtils.damp(zombie.velocity, wanted, zombie.stagger ? 14 : rushing ? 14 : role === 'tool' ? 10 : 4, dt);
          const step = zombie.velocity * dt / Math.max(1, Math.hypot(vx, vz));
          moveBody(zombie, vx * step, vz * step, world.obstacles, 0.32);
          zombie.y = groundHeight(zombie.x, zombie.z, 0.25, world.obstacles, zombie.y);
        }
        if (length < 0.35 && waypoint === zombie.path[0]) zombie.path.shift();
      }
      if (!wanted) zombie.velocity = THREE.MathUtils.damp(zombie.velocity, 0, 10, dt);
      // A wrench carrier a couple of strides out rushes in and swings on each step.
      const rush = Boolean(charge) && zombie.chargeWait <= 0 && gap > charge[0] && gap < charge[1] && facing;
      if (!charging && !stationary && (role !== 'burster' || crawling) && (gap < swing || rush) && zombie.attack <= 0 && !falling && target.health > 0) {
        // Check cover before allowing melee through a wall or supply station.
        if (canReach(zombie, target)) {
          audio.zombieVoice(zombie, 'attack');
          zombie.attackAnimation(rush);
          zombie.hits = [...zombie.strikeTimes]; zombie.strikeClock = 0; zombie.strike = Math.max(zombie.hits.at(-1), zombie.lunge?.end ?? 0);
          if (zombie.armed) for (const hit of zombie.hits) audio.toolSwing(zombie, hit - 0.22);
          if (rush) zombie.chargeWait = 2.5 + Math.random() * 1.5;
        }
        zombie.attack = crawling ? 1.5 : 1.35;
      }
      // The blow lands when the hand does, so stepping back in time avoids it.
      if (zombie.strike) {
        const offset = Math.atan2(target.x - zombie.x, target.z - zombie.z) - zombie.root.rotation.y;
        const { lunge } = zombie, before = zombie.strikeClock;
        zombie.root.rotation.y += Math.atan2(Math.sin(offset), Math.cos(offset)) * (1 - Math.exp(-dt * (lunge ? 5 : 9)));
        zombie.strikeClock += dt;
        zombie.strike = Math.max(0, zombie.strike - dt);
        // The charge clip plays in place; the body covers its strides here, and stops short of walking into the prey.
        if (lunge && gap > 0.85) {
          const step = lunge.distance * (smooth(zombie.strikeClock, lunge) - smooth(before, lunge)), yaw = zombie.root.rotation.y;
          moveBody(zombie, Math.sin(yaw) * step, Math.cos(yaw) * step, world.obstacles, 0.32);
          zombie.y = groundHeight(zombie.x, zombie.z, 0.25, world.obstacles, zombie.y);
        }
        while (zombie.hits.length && (!zombie.strike || zombie.strikeClock >= zombie.hits[0])) {
          zombie.hits.shift();
          if (!blowLands(zombie, target, reach)) continue;
          if (zombie.armed) audio.clank(target);
          damage(target, blowDamage(wave, power, zombie.armed));
        }
      }
      zombie.root.position.y = THREE.MathUtils.lerp(zombie.root.position.y, zombie.y, 1 - Math.exp(-dt * 14));
      zombie.root.position.x = zombie.x; zombie.root.position.z = zombie.z;
      zombie.setViewDistance(viewDistance(zombie));
      const moved = Math.hypot(zombie.x - oldX, zombie.z - oldZ);
      // Safety net: whoever makes no headway for a long time starts over elsewhere, so a wave can always be finished.
      zombie.idle += dt;
      if (distance < 3 || Math.hypot(zombie.x - zombie.idleX, zombie.z - zombie.idleZ) > 0.8) { zombie.idle = 0; zombie.idleX = zombie.x; zombie.idleZ = zombie.z; }
      if (zombie.idle > 14) { Object.assign(zombie, findSpawn(SPAWNS, world.obstacles, floorAt, { avoid: living, clear: 14 }), { idle: 0, path: [], repath: 0, ability: createZombieAbility() }); zombie.root.position.set(zombie.x, zombie.y, zombie.z); }
      if (crawling && !falling) {
        zombie.trail += moved;
        if (zombie.trail > 0.42) {
          zombie.trail = 0; audio.drag(zombie);
          const yaw = zombie.root.rotation.y;
          gore.smear(zombie.x - Math.sin(yaw) * 0.55, zombie.y, zombie.z - Math.cos(yaw) * 0.55, yaw);
        }
      }
      zombie.updateAnimation(dt, dt > 0 ? moved / dt : 0, rushing ? 0 : THREE.MathUtils.clamp((4.4 - distance) / 2.2, 0, 1), rushing);
    }
    // Blasts wait until everybody has moved: they take other infected out of the list this loop runs over.
    if (spent.size) {
      zombies = zombies.filter((zombie) => !spent.has(zombie));
      for (const zombie of spent) burstZombie(zombie, living);
    }
  }

  function updateWave(dt) {
    if (countdown > 0) {
      countdown -= dt;
      $('#wave-state').textContent = `NEXT WAVE IN ${Math.max(1, Math.ceil(countdown))} · RESUPPLY`;
      if (countdown <= 0) {
        wave++; toSpawn = waveSize(wave, players.length); spawnTimer = 0;
        for (const player of players) if (player.health <= 0) { player.health = 60; player.inventory = createInventory(); }
        audio.bell(3);
      }
    } else {
      spawnTimer -= dt;
      // The village only holds so many at once; the rest of the wave follows as they fall.
      if (toSpawn > 0 && spawnTimer <= 0 && zombies.length < crowdSize(wave, players.length)) {
        const count = waveSize(wave, players.length);
        spawnZombie(zombieRole(wave, count - toSpawn, count)); toSpawn--; spawnTimer = 0.65;
      }
      $('#wave-state').textContent = `${zombies.length + toSpawn} INFECTED REMAINING`;
      if (toSpawn === 0 && zombies.length === 0) { countdown = 10; audio.waveClear(); }
    }
    $('#wave-number').textContent = String(Math.max(1, wave)).padStart(2, '0');
  }
  function updateEffects(dt) {
    gore.setAmount({ low: 0.35, medium: 0.7 }[settings.effects] ?? 1); gore.update(dt); explosions.update(dt, players[0]?.camera.position);
    for (let i = effects.length - 1; i >= 0; i--) {
      const effect = effects[i]; effect.life -= dt;
      if (effect.life <= 0) { release(effect); effects.splice(i, 1); continue; }
      effect.mesh.material.opacity = effect.life / effect.maxLife * (effect.opacity ?? 1);
      if (effect.velocity) { effect.mesh.position.addScaledVector(effect.velocity, dt); effect.velocity.y -= dt * 5; }
    }
    for (let i = corpses.length - 1; i >= 0; i--) {
      const corpse = corpses[i]; corpse.life -= dt;
      if (!corpse.settled) corpse.updateAnimation(dt);
      corpse.setViewDistance(viewDistance(corpse) * 1.4);
      corpse.root.position.y = corpse.y + Math.min(0, corpse.life - 1) * 0.5;
      if (corpse.life <= 0) { corpse.dispose(); corpses.splice(i, 1); }
    }
  }

  const sunPoint = new THREE.Vector3(), viewDirection = new THREE.Vector3();
  /** view: the camera's part of the screen as [left, bottom, right, top] in shares of it. */
  function updateSunShaft(index, [left, bottom, right, top], camera) {
    const direction = world.moon.position.clone().normalize();
    camera.getWorldDirection(viewDirection);
    sunPoint.copy(camera.position).addScaledVector(direction, 300).project(camera);
    const facing = THREE.MathUtils.smoothstep(viewDirection.dot(direction), .05, .45);
    const onScreen = 1 - THREE.MathUtils.smoothstep(Math.max(Math.abs(sunPoint.x), Math.abs(sunPoint.y)), 1, 1.8);
    presentation.setSun(index, left + (sunPoint.x + 1) / 2 * (right - left), bottom + (sunPoint.y + 1) / 2 * (top - bottom), facing * onScreen);
  }

  let probeCursor = 0;
  // Gun metal reflects the street around each player: one cube face per frame, refreshed after moving or every few seconds.
  function updateReflectionProbes() {
    if (settings.effects === 'low' || !players.length) return;
    const player = players[probeCursor % players.length];
    if (!player.probe.busy) {
      const moved = player.probeAt.distanceToSquared(player.camera.position) > 1.5;
      if (!moved && elapsed - player.probeTime < 3) { probeCursor++; return; }
      player.probeAt.copy(player.camera.position); player.probeTime = elapsed;
      player.probe.begin(player.camera.position);
    }
    if (player.probe.step(scene, players.map((other) => other.avatar.root))) {
      const first = player.gunScene.environment !== player.probe.texture;
      player.gunScene.environment = player.probe.texture;
      player.gunScene.environmentIntensity = 1;
      if (first) warmGuns(player.gunScene, player.gunCamera);
      probeCursor++;
    }
  }

  // All views, shadows and the reflection probe share one matrix update per frame; hit tests use what was last on screen.
  scene.matrixWorldAutoUpdate = false;
  function render() {
    scene.updateMatrixWorld();
    if (mode === 'playing') { renderer.shadowMap.needsUpdate = true; updateReflectionProbes(); }
    const postprocess = settings.postfx;
    if (postprocess) {
      presentation.target.viewport.set(0, 0, presentation.target.width, presentation.target.height);
      presentation.target.scissor.copy(presentation.target.viewport); presentation.target.scissorTest = false;
    }
    renderer.setRenderTarget(postprocess ? presentation.target : null);
    renderer.setScissorTest(false);
    renderer.setViewport(0, 0, innerWidth, innerHeight); renderer.clear();
    const views = mode === 'menu' ? [{ x: 0, y: 0, width: innerWidth, height: innerHeight }] : players.map(viewport);
    const shares = views.map(({ x, y, width, height }) => [x / innerWidth, y / innerHeight, (x + width) / innerWidth, (y + height) / innerHeight]);
    if (mode === 'menu') {
      menuCamera.aspect = innerWidth / innerHeight; menuCamera.updateProjectionMatrix();
      menuCamera.position.set(24.4 + Math.sin(elapsed * 0.09) * 0.7, 3.1, 15.5);
      menuCamera.lookAt(0, 13.5, 38); renderer.render(scene, menuCamera);
      updateSunShaft(0, shares[0], menuCamera);
    } else {
      renderer.setScissorTest(true);
      for (const player of players) {
        const { x, y, width, height } = views[player.index];
        if (postprocess) {
          // Shadow rendering restores the target's own viewport and scissor.
          const ratio = renderer.getPixelRatio();
          presentation.target.viewport.set(x * ratio, y * ratio, width * ratio, height * ratio);
          presentation.target.scissor.copy(presentation.target.viewport); presentation.target.scissorTest = true;
        }
        renderer.setViewport(x, y, width, height); renderer.setScissor(x, y, width, height);
        player.avatar.root.visible = false;
        if (import.meta.env.DEV && window.__lastLight.view) {
          const { from, to, fov = 70 } = window.__lastLight.view;
          player.camera.position.set(...from); player.camera.lookAt(...to); player.camera.fov = fov; player.camera.updateProjectionMatrix(); player.camera.updateMatrixWorld(true);
        }
        renderer.render(scene, player.camera);
        player.avatar.root.visible = true;
        updateSunShaft(player.index, shares[player.index], player.camera);
      }
      renderer.setScissorTest(false);
    }
    if (postprocess) {
      presentation.setViews(shares);
      presentation.draw(mode === 'menu' ? 0.1 : 0.06, mode === 'menu' ? 700 : 500, settings.ao === 'off' ? .65 : 1, settings.volumetric === 'on');
    }
    if (mode !== 'menu') {
      renderer.setScissorTest(true);
      for (const player of players) {
        const { x, y, width, height } = views[player.index];
        renderer.setViewport(x, y, width, height); renderer.setScissor(x, y, width, height);
        renderer.clearDepth(); renderer.render(player.gunScene, player.gunCamera);
      }
      renderer.setScissorTest(false);
    }
  }
  function animate() {
    requestAnimationFrame(animate);
    const frameDelta = clock.getDelta();
    const dt = Math.min(frameDelta, 0.05); elapsed += dt;
    if (mode === 'menu' || mode === 'playing') world.update(elapsed, dt);
    assignPads();
    if (mode === 'playing') {
      gameTime += dt;
      updateWave(dt); updatePlayers(dt); updateZombies(dt); updateEffects(dt);
      players.forEach(showPoints);
      audio.setListener(players[0].camera.position, players[0].yaw); audio.update(dt, world.fireLight.position);
    }
    const audible = settings.sound && (mode === 'playing' || settingsScreen.tab === 'sound');
    if (soundOn !== audible) { soundOn = audible; audio.setEnabled(soundOn); }
    pressed.clear();
    padUi.update(assignedPads);
    render();
    fpsFrames++; fpsTime += frameDelta;
    if (fpsTime >= 1) { fps.textContent = `${Math.round(fpsFrames / fpsTime)} FPS · ${settings.quality.toUpperCase()} · ${Math.round(settings.scale * 100)}%`; fpsFrames = 0; fpsTime = 0; }
  }
  // Draw every figure once behind the loading screen: shaders and textures are ready before the first wave.
  {
    // Bursters are always clerks (see spawnZombie), so that is the body whose vest has to be tailored here.
    const cast = [...art.infected.map((_, kind) => createInfected(kind, ['walker', 'burster', 'tool'][kind])),
      ...art.survivors.map((_, index) => createSurvivor(index))];
    const wound = cast[0].hurtLimb('arm_l', 1, 999);
    cast.forEach(({ root }, i) => { root.position.set(i * 0.9 - 2, 0, 4); scene.add(root); });
    scene.add(wound.group);
    // The same for a blast: fire, smoke, scorch mark and what is left of whoever carried the charge.
    const remains = [...['arm_l', 'arm_r', 'leg_l', 'leg_r'].map((limb) => cast[1].hurtLimb(limb, 0, 999).group), ...cast[2].burstHead().pieces.map(({ group }) => group)];
    for (const group of remains) scene.add(group);
    // A camera of its own: the menu looks at the windmill, and what is out of view is not uploaded.
    const warmCamera = new THREE.PerspectiveCamera(75, 1.6, 0.1, 300);
    warmCamera.position.set(0, 1.6, 8); warmCamera.lookAt(0, 0.8, 0); warmCamera.updateMatrixWorld();
    explosions.burst(new THREE.Vector3(0, 1.2, 2)); explosions.update(0.03, warmCamera.position);
    renderer.setRenderTarget(settings.postfx ? presentation.target : null);
    renderer.compile(scene, menuCamera);
    renderer.shadowMap.needsUpdate = true;
    scene.updateMatrixWorld(); renderer.render(scene, warmCamera);
    render();
    for (const group of [wound.group, ...remains]) group.removeFromParent();
    explosions.clear(); explosions.update(0, null);
    cast.forEach((figure) => figure.dispose());
    renderer.shadowMap.needsUpdate = true;
  }
  animate();
}

boot().catch((error) => {
  console.error('Game initialization failed:', error);
  $('#deploy').disabled = true;
  $('#deploy').textContent = 'ART LOADING FAILED — RELOAD TO RETRY';
  notify(`The game could not start: ${error.message}. Check that the local assets are available, then reload.`);
});
