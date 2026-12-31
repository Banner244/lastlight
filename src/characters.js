import * as THREE from 'three';
import { clone } from 'three/addons/utils/SkeletonUtils.js';
import { LIMBS, LIMB_NAMES, bakeSkinned, createDismemberment } from './dismember.js';
import { RIGS, flashMaterial } from './viewmodels.js';
import { wearVest } from './bomb.js';

// Characters are built by art/build_characters.py: metres, +Z forward, two detail levels on one skeleton.
export const INFECTED = Object.freeze(['infected-worker', 'infected-clerk', 'infected-local', 'infected-tourist']);
export const SURVIVORS = Object.freeze(['survivor-echo', 'survivor-ember']);
export const STRIKE_TIME = 0.36; // seconds from the start of an attack clip until the hand lands
const LOD_DISTANCE = 13;

const { clamp, damp, smoothstep } = THREE.MathUtils;
const X_AXIS = new THREE.Vector3(1, 0, 0), Y_AXIS = new THREE.Vector3(0, 1, 0), Z_AXIS = new THREE.Vector3(0, 0, 1);
const hitMaterial = new THREE.MeshBasicMaterial();
const scratch = new THREE.Quaternion();

/** Shared, per-model data: clips with their ground speed, bind pose and detail meshes. */
function prepare(gltf, clipNames) {
  let info, skeleton;
  gltf.scene.traverse((object) => {
    if (object.userData.clips) info = JSON.parse(object.userData.clips);
    if (!object.isMesh) return;
    object.castShadow = object.receiveShadow = true;
    if (object.isSkinnedMesh) {
      skeleton ??= object.skeleton;
      // Covers every clip, including a body lying on the ground, without per-frame bounds.
      object.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0.8, 0), 2.1);
    }
  });
  if (!info || !skeleton) throw new Error('Character model is missing its skeleton or clip data');
  const clips = {};
  for (const name of clipNames) {
    const clip = THREE.AnimationClip.findByName(gltf.animations, name);
    if (!clip || clip.duration <= 0) throw new Error(`Missing character animation: ${name}`);
    clips[name] = { clip, speed: info[name]?.speed ?? 0, marks: info[name]?.marks, lunge: info[name]?.lunge };
  }
  const bind = new Map(skeleton.bones.map((bone, i) => [bone.name, skeleton.boneInverses[i].clone().invert()]));
  const bindPosition = (name) => new THREE.Vector3().setFromMatrixPosition(bind.get(name));
  // Character-space axis expressed in a bone's own frame, for procedural motion on top of the clips.
  const localAxis = (name, axis) => axis.clone().transformDirection(bind.get(name).clone().invert());
  return { gltf, clips, bind, bindPosition, localAxis };
}

function instantiate({ gltf, clips }) {
  const root = new THREE.Group();
  const model = clone(gltf.scene);
  root.add(model);
  const mixer = new THREE.AnimationMixer(model);
  const actions = {};
  for (const [name, { clip }] of Object.entries(clips)) actions[name] = mixer.clipAction(clip);
  const levels = [[], []];
  model.traverse((object) => {
    if (object.isSkinnedMesh) levels[object.name.includes('LOD1') ? 1 : 0].push(object);
  });
  let level = -1;
  function setDetail(next) {
    if (next === level) return;
    level = next;
    levels.forEach((meshes, i) => meshes.forEach((mesh) => { mesh.visible = i === level; }));
  }
  setDetail(0);
  return {
    root, model, mixer, actions,
    get detail() { return level; },
    // A little hysteresis keeps a figure from flickering between levels at the border.
    setViewDistance(distance) { setDetail(distance > LOD_DISTANCE + (level ? -1 : 1) ? 1 : 0); },
    dispose() {
      mixer.stopAllAction(); mixer.uncacheRoot(model);
      const skeletons = new Set();
      model.traverse((object) => { if (object.isSkinnedMesh) skeletons.add(object.skeleton); });
      skeletons.forEach((skeleton) => skeleton.dispose());
      root.removeFromParent();
    },
  };
}

// Capsules that follow the skeleton; far cheaper to hit-test than the skinned render mesh.
function hitRegions({ bind, bindPosition }) {
  const specs = [];
  function region(bone, from, to, radius, depth = 1, { head = false, limb = null, segment = 0 } = {}) {
    const direction = to.clone().sub(from), length = Math.max(direction.length(), 1e-4);
    const geometry = new THREE.CapsuleGeometry(radius, length, 4, 8);
    geometry.scale(1, 1, depth);
    const rotation = new THREE.Quaternion().setFromUnitVectors(Y_AXIS, direction.divideScalar(length));
    const world = new THREE.Matrix4().compose(from.clone().lerp(to, 0.5), rotation, new THREE.Vector3(1, 1, 1));
    specs.push({ bone, geometry, matrix: bind.get(bone).clone().invert().multiply(world), head, limb, segment });
  }
  const at = (bone, x = 0, y = 0, z = 0) => bindPosition(bone).add(new THREE.Vector3(x, y, z));
  region('head', at('head', 0, 0.045, 0.028), at('head', 0, 0.115, 0.022), 0.093, 1.1, { head: true });
  region('neck_01', at('neck_01', 0, -0.01, 0), at('head'), 0.062);
  region('spine_03', at('spine_03', 0, 0, 0.01), at('neck_01', 0, -0.10, 0.02), 0.165, 0.78);
  region('spine_01', at('spine_01'), at('spine_03'), 0.15, 0.82);
  region('pelvis', at('thigh_l'), at('thigh_r'), 0.12, 0.95);
  for (const side of ['l', 'r']) {
    for (const [limb, segment, from, to, radius] of [
      ['arm', 0, 'upperarm', 'lowerarm', 0.062], ['arm', 1, 'lowerarm', 'hand', 0.052], ['arm', 1, 'hand', 'middle_02', 0.045],
      ['leg', 0, 'thigh', 'calf', 0.086], ['leg', 1, 'calf', 'foot', 0.066], ['leg', 1, 'foot', 'ball', 0.055],
    ]) region(`${from}_${side}`, at(`${from}_${side}`), at(`${to}_${side}`), radius, 1, { limb: `${limb}_${side}`, segment });
  }
  return specs;
}

const CLIPS = ['Idle', 'Walk', 'Run', 'WalkReach', 'RunReach', 'AttackR', 'AttackL', 'AttackTool', 'AttackCharge', 'Grab', 'Bite', 'Crawl', 'CrawlL', 'CrawlR', 'CrawlN',
  'CrawlAttackL', 'CrawlAttackR', 'CrawlBite', 'DeathBack', 'DeathFront', 'Fall', 'CrawlDeath'];
const CLOTH_LIGHT = [1.7, 3.6, 2.6, 2]; // per entry of INFECTED
// What it takes to shoot a part off: [upper arm or thigh, forearm or shin]. The body's own health is not touched.
const LIMB_HEALTH = { arm: [64, 42], leg: [92, 60] };

/**
 * Plays named states on one mixer with explicit weights. A state may spread over two clips (plain and reaching gait)
 * that share their phase, which crossFadeTo cannot do.
 */
// Wrench blows play faster than authored: the mocap timing reads as sluggish next to a player at full sprint.
const TEMPO = { AttackTool: 1.3, AttackCharge: 1.5 };

function createStates(mixer, actions, clips) {
  const states = new Map();
  for (const action of Object.values(actions)) { action.play(); action.paused = true; action.enabled = false; action.setEffectiveWeight(0); }
  let active = null;
  function play(name, { fade = 0.2, once = false, phase = 0, restart = false } = {}) {
    if (active?.name === name && !restart) return active;
    const state = states.get(name) ?? { name, weight: 0 };
    Object.assign(state, { once, time: phase * clips[name].clip.duration, rate: 1, done: false });
    state.fade = fade;
    states.set(name, state);
    active = state;
    return state;
  }
  function update(dt, reach) {
    let sum = 0;
    for (const state of states.values()) {
      const step = active.fade > 0 ? dt / active.fade : 1;
      state.weight = clamp(state.weight + (state === active ? step : -step), 0, 1);
      if (!state.weight && state !== active) {
        states.delete(state.name); setWeight(state.name, 0, 0);
        if (clips[`${state.name}Reach`]) setWeight(`${state.name}Reach`, 0, 0);
        continue;
      }
      const { duration } = clips[state.name].clip;
      state.time += dt * state.rate;
      if (state.once) { state.done = state.time >= duration; state.time = Math.min(state.time, duration - 1e-4); } else state.time %= duration;
      sum += smoothstep(state.weight, 0, 1);
    }
    for (const state of states.values()) {
      const weight = smoothstep(state.weight, 0, 1) / (sum || 1), split = clips[`${state.name}Reach`] ? reach : 0;
      setWeight(state.name, weight * (1 - split), state.time);
      if (clips[`${state.name}Reach`]) setWeight(`${state.name}Reach`, weight * split, state.time);
    }
    mixer.update(0);
  }
  function setWeight(name, weight, time) {
    const action = actions[name];
    action.enabled = weight > 0; action.setEffectiveWeight(weight); action.time = time;
  }
  return { play, update, get active() { return active; }, get phase() { return active.time / clips[active.name].clip.duration; } };
}

function infectedGear() {
  const steel = new THREE.MeshStandardMaterial({ color: '#8c8780', metalness: 0.75, roughness: 0.42 });
  const grip = new THREE.MeshStandardMaterial({ color: '#922d21', roughness: 0.75 });
  function piece(group, geometry, material, x, y, z = 0, roll = 0) {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(x, y, z); mesh.rotation.z = roll;
    mesh.castShadow = mesh.receiveShadow = true;
    group.add(mesh);
    return mesh;
  }
  // Pipe wrench, origin in the fist: the red handle runs down past the little finger, the jaws sit half a metre out.
  const tool = new THREE.Group(); tool.name = 'infected-wrench';
  const dark = new THREE.MeshStandardMaterial({ color: '#4d4a46', metalness: 0.8, roughness: 0.5 });
  piece(tool, new THREE.CylinderGeometry(0.019, 0.02, 0.2, 10), grip, 0, 0.0);
  piece(tool, new THREE.CylinderGeometry(0.022, 0.022, 0.012, 10), grip, 0, -0.104);
  piece(tool, new THREE.BoxGeometry(0.026, 0.27, 0.017), grip, 0, 0.23);
  piece(tool, new THREE.BoxGeometry(0.056, 0.075, 0.04), steel, 0.004, 0.395);
  piece(tool, new THREE.BoxGeometry(0.05, 0.03, 0.038), steel, 0.034, 0.445);
  piece(tool, new THREE.BoxGeometry(0.02, 0.18, 0.024), steel, -0.022, 0.45);
  piece(tool, new THREE.BoxGeometry(0.085, 0.032, 0.036), steel, 0.012, 0.54);
  const nut = piece(tool, new THREE.CylinderGeometry(0.025, 0.025, 0.034, 12), dark, -0.018, 0.47);
  nut.rotation.y = 0.4;
  for (const y of [0.448, 0.523]) piece(tool, new THREE.BoxGeometry(0.044, 0.006, 0.04), dark, 0.03, y);

  return { tool };
}

// A thin moonlit edge keeps the infected readable against dark lanes without lighting them up.
function moonRim(material) {
  if (material.userData.rim) return;
  material.userData.rim = true;
  material.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
      float rimLight = 1. - saturate(dot(normalize(vViewPosition), normal));
      totalEmissiveRadiance += vec3(.42, .56, .82) * (pow(rimLight, 3.5) * .045 + .006);`);
  };
  material.customProgramCacheKey = () => 'infected-rim';
}

export function createInfectedFactory(gltfs) {
  const gear = infectedGear();
  const kinds = gltfs.map((gltf, index) => {
    const kind = prepare(gltf, CLIPS), parts = createDismemberment(gltf.scene, kind.bind);
    // Resting on the ground is the first frame of a crawling bite; a copy lets both blend.
    kind.clips.CrawlIdle = { clip: kind.clips.CrawlBite.clip.clone(), speed: 0 };
    // A second clothing tint per model keeps a horde from looking cloned; textures stay shared.
    const tinted = new Map();
    gltf.scene.traverse((object) => {
      if (object.isMesh && object.material.name === 'Skin' && !object.material.userData.lifted) { object.material.userData.lifted = true; object.material.color.multiplyScalar(1.5); }
      if (object.isMesh && object.material.name === 'Outfit' && !tinted.has(object.material)) {
        object.material.color.setScalar(CLOTH_LIGHT[index]); // very dark suits would read as holes in the bright street
        const material = object.material.clone(); material.userData = {};
        material.color.multiply(new THREE.Color('#b59a80'));
        tinted.set(object.material, material);
      }
    });
    gltf.scene.traverse((object) => { if (object.isMesh) moonRim(object.material); });
    for (const material of tinted.values()) moonRim(material);
    return { ...kind, tinted, regions: hitRegions(kind), parts };
  });
  let last = -1;

  return function createInfected(variant, role = 'walker') {
    let index = variant;
    if (index === undefined) {
      // Never the same body twice in a row.
      const repeatable = last < 0 || kinds.length === 1;
      index = Math.floor(Math.random() * (kinds.length - (repeatable ? 0 : 1)));
      if (!repeatable && index >= last) index++;
    }
    last = index;
    const kind = kinds[index];
    const figure = instantiate(kind);
    const { root, model, mixer, actions } = figure;
    const meshes = [];
    const tint = Math.random() < 0.5;
    model.traverse((object) => {
      if (!object.isSkinnedMesh) return;
      meshes.push({ object, source: object.geometry });
      if (tint) object.material = kind.tinted.get(object.material) ?? object.material;
    });
    const scale = 0.96 + Math.random() * 0.08;
    model.scale.setScalar(scale);
    const bone = (name) => model.getObjectByName(name);
    const rand = (amount) => (Math.random() * 2 - 1) * amount;
    let wrench, vest, fist = [];
    if (role === 'tool') {
      wrench = gear.tool.clone();
      const palm = kind.bindPosition('hand_r').lerp(kind.bindPosition('middle_02_r'), 0.58);
      const across = kind.bindPosition('index_02_r').sub(kind.bindPosition('pinky_02_r')).normalize();
      const gripPose = new THREE.Matrix4().makeRotationFromQuaternion(new THREE.Quaternion().setFromUnitVectors(Y_AXIS, across)).setPosition(palm);
      kind.bind.get('hand_r').clone().invert().multiply(gripPose).decompose(wrench.position, wrench.quaternion, wrench.scale);
      bone('hand_r').add(wrench);
      // Every other clip has clawing fingers; the swing's closed fist holds the handle all the time.
      fist = kind.clips.AttackTool.clip.tracks
        .filter((track) => /^(thumb|index|middle|ring|pinky)_0\d_r\.quaternion$/.test(track.name))
        .map((track) => [bone(track.name.split('.')[0]), new THREE.Quaternion().fromArray(track.values, 0)]);
    } else if (role === 'burster') {
      vest = wearVest(kind, model);
    }

    const parts = kind.regions.map(({ bone: name, geometry, matrix, head, limb, segment }) => {
      const mesh = new THREE.Mesh(geometry, hitMaterial);
      matrix.decompose(mesh.position, mesh.quaternion, mesh.scale);
      mesh.visible = false;
      Object.assign(mesh.userData, { head, limb, segment });
      bone(name).add(mesh);
      return mesh;
    });

    // The captures carry each body's character; these only keep two of a kind from being identical.
    const offsets = [['spine_02', X_AXIS, 0.05], ['spine_02', Z_AXIS, 0.04], ['neck_01', Z_AXIS, 0.09], ['head', Y_AXIS, 0.10]]
      .map(([name, axis, range]) => [bone(name), new THREE.Quaternion().setFromAxisAngle(kind.localAxis(name, axis), rand(range))]);
    const jaw = { bone: bone('jaw'), rest: bone('jaw').quaternion.clone(), axis: kind.localAxis('jaw', X_AXIS), open: 0.1, phase: Math.random() * 9 };
    const flinch = { value: 0, velocity: 0, side: 0, bones: ['spine_02', 'spine_03', 'neck_01'].map((name) => [bone(name), kind.localAxis(name, X_AXIS), kind.localAxis(name, Y_AXIS)]) };
    const twitch = { wait: Math.random() * 3, strength: 0, bone: bone('head'), axis: kind.localAxis('head', Z_AXIS) };

    const { clips } = kind, states = createStates(mixer, actions, clips);
    const levels = [0, 0, 0, 0], health = LIMB_NAMES.map((name) => [...LIMB_HEALTH[name.slice(0, 3)]]), stumps = [];
    let attack = 0, striking = [], strikeTimes = [STRIKE_TIME], lunge = null, dead = false, headless = false, crawling = false, reach = 0, clock = Math.random() * 10, pending = 0, skip = false;
    states.play('Idle', { phase: Math.random() });
    states.update(0, 0);

    const arm = (side) => levels[side === 'l' ? 0 : 1];
    const armed = () => Boolean(wrench && !arm('r') && !crawling);
    const crawlClip = () => (arm('l') < 2 ? (arm('r') < 2 ? 'Crawl' : 'CrawlL') : arm('r') < 2 ? 'CrawlR' : 'CrawlN');

    function sever(limb, level) {
      const before = levels[limb];
      const [upper] = kind.parts.cuts[limb], cut = level === 2 ? upper : kind.parts.cuts[limb][1];
      const stump = kind.parts.stump(limb, level);
      bone(cut.bone).add(stump);
      root.updateMatrixWorld(true);
      const full = new Map(meshes.filter(({ object }) => object.name.includes('LOD0')).map(({ object, source }) => [source, object]));
      const piece = kind.parts.detach(limb, before, level, full, stump, bone(before ? LIMBS[LIMB_NAMES[limb]].lower : LIMBS[LIMB_NAMES[limb]].tip));
      stumps[limb]?.removeFromParent();
      stumps[limb] = stump;
      levels[limb] = level;
      if (limb === 1) { wrench?.removeFromParent(); fist = []; }
      for (const { object, source } of meshes) object.geometry = kind.parts.without(source, levels);
      for (let i = parts.length - 1; i >= 0; i--) {
        const { limb: name, segment } = parts[i].userData;
        if (name !== LIMB_NAMES[limb] || (level === 1 && segment === 0)) continue;
        parts[i].removeFromParent(); parts.splice(i, 1);
      }
      if (limb >= 2 && !crawling) {
        crawling = true; attack = 0;
        states.play('Fall', { fade: 0.12, once: true }).rate = 1.15;
      }
      // The arm that was swinging is gone, and the blow with it.
      const interrupted = attack > 0 && striking.includes(limb);
      if (interrupted) attack = 0;
      return { ...piece, stump, interrupted };
    }

    return {
      root, parts,
      role,
      get armed() { return armed(); },
      signal(phase, time) {
        vest?.signal(phase, time);
      },
      walkSpeed: clips.Walk.speed * scale, runSpeed: clips.Run.speed * scale,
      get detail() { return figure.detail; },
      // Dead and at rest: the pose no longer changes.
      get settled() { return dead && states.active.done && Math.abs(flinch.value) < 1e-3 && Math.abs(jaw.open - 0.22) < 0.01; },
      get crawling() { return crawling; },
      get levels() { return Object.fromEntries(LIMB_NAMES.map((name, i) => [name, levels[i]])); },
      get falling() { return states.active.name === 'Fall' && !states.active.done; },
      get crawlSpeed() { return clips[crawlClip()].speed * scale; },
      // Nothing left to move with: both legs gone and no arm to pull.
      get helpless() { return levels[2] > 0 && levels[3] > 0 && levels[0] === 2 && levels[1] === 2; },
      /**
       * How this body can still hurt someone: reach in metres and share of the full damage, plus where it stops
       * walking (stand) and starts its blow (swing). A wrench carrier also rushes in with two blows (AttackCharge)
       * from anywhere between the two charge distances; its hits are judged by where the wrench head is (toolTip)
       * and always cost the same (WRENCH_DAMAGE in gameplay.js).
       */
      get threat() {
        if (armed()) return { reach: 2.2, stand: 1.35, swing: 2.0, charge: [2.0, 3.4] };
        const best = Math.min(levels[0], levels[1]);
        const power = [1, 0.5, 0.6][best] * (crawling ? 0.75 : 1);
        const reach = (crawling ? [1.55, 1.25, 1.2] : [1.75, 1.4, 1.35])[best];
        return { reach, power, stand: reach - 0.7, swing: reach - 0.25 };
      },
      /** Seconds from the start of the last attack until it lands (the first blow of a charge). */
      get strikeTime() { return strikeTimes[0]; },
      /** Every moment the last attack lands, in seconds from its start. */
      get strikeTimes() { return strikeTimes; },
      /** Ground the last attack covers: the body moves distance metres forwards along a smoothstep from start to end. */
      get lunge() { return lunge; },
      /** World position of the wrench head, or null without one. */
      toolTip(target) {
        if (!wrench?.parent) return null;
        root.updateMatrixWorld(true);
        return wrench.localToWorld(target.set(0, 0.47, 0));
      },
      setViewDistance: figure.setViewDistance,
      attackAnimation(charge = false) {
        const usable = ['l', 'r'].filter((side) => arm(side) < 2);
        const whole = usable.filter((side) => !arm(side)), side = armed() ? 'r' : (whole.length ? whole : usable)[Math.floor(Math.random() * (whole.length || usable.length))];
        const name = crawling ? (side ? `CrawlAttack${side.toUpperCase()}` : 'CrawlBite')
          : armed() ? (charge ? 'AttackCharge' : 'AttackTool') : !side ? 'Bite' : whole.length === 2 && Math.random() < 0.35 ? 'Grab' : `Attack${side.toUpperCase()}`;
        const tempo = TEMPO[name] ?? 1, travel = clips[name].lunge;
        attack = clips[name].clip.duration / tempo;
        strikeTimes = (clips[name].marks ?? [STRIKE_TIME]).map((time) => time / tempo);
        lunge = travel ? { start: travel.start / tempo, end: travel.end / tempo, distance: travel.distance * scale } : null;
        striking = name === 'Grab' ? [0, 1] : side ? [side === 'l' ? 0 : 1] : [];
        states.play(name, { fade: 0.1, once: true, restart: true }).rate = tempo;
        return name;
      },
      /**
       * Bullet damage to an arm or leg. Returns the lost part (see detach in dismember.js) when it comes off, else null.
       * segment: 0 = upper arm or thigh, 1 = forearm or shin.
       */
      hurtLimb(name, segment, amount) {
        const limb = LIMB_NAMES.indexOf(name);
        if (dead || levels[limb] === 2 || (segment === 1 && levels[limb])) return null;
        health[limb][segment] -= amount;
        return health[limb][segment] > 0 ? null : sever(limb, segment ? 1 : 2);
      },
      get headless() { return headless; },
      /**
       * The head bursts: it shrinks to nothing, the neck gets a bleeding stump (+Y out of the wound).
       * Returns the stump, the world position of the head and loose pieces ready for gore.throwLimb.
       */
      burstHead() {
        if (headless) return null;
        headless = true;
        const head = bone('head'), neck = bone('neck_01');
        root.updateMatrixWorld(true);
        const at = kind.bindPosition('head').add(new THREE.Vector3(0, 0.09, 0.02)).applyMatrix4(kind.bind.get('head').clone().invert()).applyMatrix4(head.matrixWorld);
        const stump = new THREE.Mesh(CHUNK_GEOMETRY, NECK_MATERIAL);
        stump.position.copy(head.position); stump.scale.set(0.05, 0.03, 0.05).divideScalar(neck.getWorldScale(new THREE.Vector3()).x);
        stump.quaternion.setFromUnitVectors(Y_AXIS, head.position.clone().normalize());
        neck.add(stump);
        head.scale.setScalar(0.001);
        for (let i = parts.length - 1; i >= 0; i--) if (parts[i].userData.head) { parts[i].removeFromParent(); parts.splice(i, 1); }
        root.updateMatrixWorld(true);
        const pieces = Array.from({ length: 7 }, (_, i) => {
          const piece = skullChunk(i, 0.025 + Math.random() * 0.035);
          piece.group.position.copy(at).add(new THREE.Vector3(rand(0.06), rand(0.06), rand(0.06)));
          piece.group.quaternion.random();
          return piece;
        });
        return { stump, at, pieces };
      },
      // Bullet impact: strength 0..1, side -1..1 (which shoulder is pushed back).
      flinch(strength, side = 0) { flinch.velocity += 5.5 * strength; flinch.side = side; },
      // fromFront: the killing shot came from the direction the figure faces.
      die(fromFront) {
        dead = true;
        states.play(crawling ? 'CrawlDeath' : fromFront ? 'DeathBack' : 'DeathFront', { fade: 0.12, once: true }).rate = 1.1 + Math.random() * 0.2;
      },
      /** speed: ground speed in m/s; near: 0..1, how close the prey is (raises the arms). */
      updateAnimation(dt, speed = 0, near = 0, rushing = false) {
        // Distant figures animate at half rate.
        pending += dt; skip = !skip;
        if (figure.detail && skip && !dead) return;
        dt = pending; pending = 0; clock += dt;
        attack = Math.max(0, attack - dt);
        reach = damp(reach, near, 3, dt);
        if (!dead && !attack && crawling) {
          if (states.active.name !== 'Fall' || states.active.done) {
            const name = speed > 0.06 ? crawlClip() : 'CrawlIdle';
            states.play(name, { fade: 0.22 }).rate = name === 'CrawlIdle' ? 0 : clamp(speed / (clips[name].speed * scale), 0.5, 1.7);
          }
        } else if (!dead && !attack) {
          const { Walk, Run } = clips, was = states.active.name;
          const running = speed > Math.sqrt(Walk.speed * Run.speed) * 1.12 * scale * (was === 'Run' ? 0.88 : 1);
          const name = speed < 0.12 ? 'Idle' : running ? 'Run' : 'Walk';
          const state = states.play(name, { fade: rushing ? 0.14 : 0.32, phase: was === 'Walk' || was === 'Run' ? states.phase : Math.random() });
          if (name !== 'Idle') state.rate = clamp(speed / (clips[name].speed * scale), 0.7, name === 'Run' ? 2.7 : 1.7);
        }
        states.update(dt, reach);
        for (const [target, rotation] of fist) target.quaternion.copy(rotation);
        if (headless) twitch.bone.scale.setScalar(0.001);

        // Clips rewrite these bones every frame, so the offsets never accumulate.
        if (!dead) for (const [target, offset] of offsets) target.quaternion.multiply(offset);
        const steps = Math.ceil(dt / 0.02);
        for (let i = 0; i < steps; i++) {
          flinch.velocity += (-flinch.value * 190 - flinch.velocity * 17) * dt / steps;
          flinch.value += flinch.velocity * dt / steps;
        }
        if (Math.abs(flinch.value) > 1e-3) {
          for (const [target, pitch, yaw] of flinch.bones) {
            target.quaternion.multiply(scratch.setFromAxisAngle(pitch, -flinch.value * 0.8));
            target.quaternion.multiply(scratch.setFromAxisAngle(yaw, flinch.value * flinch.side));
          }
        }
        twitch.wait -= dt;
        if (twitch.wait <= 0) { twitch.wait = 1.5 + Math.random() * 4; twitch.strength = rand(0.16); }
        if (!dead && twitch.wait < 0.2) twitch.bone.quaternion.multiply(scratch.setFromAxisAngle(twitch.axis, twitch.strength * Math.sin(twitch.wait / 0.2 * Math.PI)));
        const bite = attack ? 0.5 : dead ? 0.22 : 0.10 + 0.09 * Math.sin(clock * 1.7 + jaw.phase) + 0.05 * Math.sin(clock * 5.3);
        jaw.open = damp(jaw.open, bite, attack ? 14 : 6, dt);
        jaw.bone.quaternion.copy(jaw.rest).multiply(scratch.setFromAxisAngle(jaw.axis, jaw.open));
      },
      dispose: figure.dispose,
    };
  };
}
// What is left after a rifle round takes the head off: a wet neck stump and loose pieces of skull and scalp.
const NECK_MATERIAL = new THREE.MeshStandardMaterial({ color: '#5c0907', roughness: 0.35 });
const CHUNK_MATERIALS = [NECK_MATERIAL, new THREE.MeshStandardMaterial({ color: '#8d6f5e', roughness: 0.7 }), new THREE.MeshStandardMaterial({ color: '#d8c8b2', roughness: 0.55 })];
const CHUNK_GEOMETRY = new THREE.IcosahedronGeometry(1, 0);
function skullChunk(index, size) {
  const group = new THREE.Group(), mesh = new THREE.Mesh(CHUNK_GEOMETRY, CHUNK_MATERIALS[index % CHUNK_MATERIALS.length]);
  mesh.scale.set(size * (0.7 + Math.random() * 0.6), size * (0.35 + Math.random() * 0.3), size * (0.6 + Math.random() * 0.5));
  mesh.position.y = size * 0.5; mesh.castShadow = true;
  group.add(mesh);
  return { group, length: size, radius: size * 0.4 };
}

const WRIST_TO_GRIP = new THREE.Vector3(-0.036, -0.012, -0.075); // matches hold() in art/mocap.py

/** Right-handed grip frame of a posed first-person gun: +Z along the barrel, +Y up. */
function gunFrame(model, rig) {
  const forward = new THREE.Vector3(...rig.front).sub(new THREE.Vector3(...rig.rear)).normalize();
  // The weapon-bone axis closest to vertical is the gun's "up", which undoes a canted idle pose.
  const bone = model.getObjectByName(rig.weapon).matrixWorld;
  const up = [X_AXIS, Y_AXIS, Z_AXIS].map((axis) => axis.clone().transformDirection(bone)).sort((a, b) => Math.abs(b.y) - Math.abs(a.y))[0];
  if (up.y < 0) up.negate();
  const left = new THREE.Vector3().crossVectors(up, forward).normalize();
  const frame = new THREE.Matrix4().makeBasis(left, new THREE.Vector3().crossVectors(forward, left), forward);
  const wrist = model.getObjectByName('HandR').getWorldPosition(new THREE.Vector3());
  frame.setPosition(wrist.sub(WRIST_TO_GRIP.clone().applyMatrix4(frame)));
  return frame;
}

/** Static copies of the first-person guns, origin at the pistol grip, +Z along the barrel. */
export function createWorldWeapons(viewmodel) {
  const pistol = {}; // hand and grip frame of the pistol: the figure holds the knife in the same fist
  return RIGS.map((rig) => {
    const model = clone(viewmodel.scene), mixer = new THREE.AnimationMixer(model);
    mixer.clipAction(THREE.AnimationClip.findByName(viewmodel.animations, `${rig.name.toLowerCase()}_idle`)).play();
    mixer.update(0); model.updateMatrixWorld(true);
    const hand = model.getObjectByName('HandR').matrixWorld;
    const frame = rig.melee ? hand.clone().multiply(pistol.hand.clone().invert()).multiply(pistol.frame) : gunFrame(model, rig);
    if (!pistol.frame) { pistol.frame = frame.clone(); pistol.hand = hand.clone(); }
    const inverse = frame.clone().invert();
    const group = new THREE.Group();
    group.name = `${rig.name}-world`;
    model.traverse((object) => {
      if (!object.isMesh || !rig.parts.test(object.name)) return;
      const { index } = object.geometry, geometry = bakeSkinned(object, Array.from(index.array), inverse), { position } = geometry.attributes;
      // The spare magazine waits behind the camera at idle; it is not part of the carried gun.
      const kept = [], baked = geometry.index.array;
      for (let i = 0; i < baked.length; i += 3) {
        const corners = [baked[i], baked[i + 1], baked[i + 2]];
        if (corners.every((v) => position.getZ(v) > -0.42 && Math.abs(position.getX(v)) < 0.12)) kept.push(...corners);
      }
      if (!kept.length) return;
      geometry.setIndex(kept);
      const mesh = new THREE.Mesh(geometry, object.material);
      mesh.castShadow = mesh.receiveShadow = true;
      group.add(mesh);
    });
    mixer.uncacheRoot(model);
    return { group, muzzle: rig.muzzle && new THREE.Vector3(...rig.muzzle).applyMatrix4(inverse) };
  });
}

const HOLDS = ['pistol', 'rifle'], WEAPON_HOLDS = ['pistol', 'rifle', 'pistol'], GAITS = ['Idle', 'Walk', 'Back', 'Left', 'Right', 'Jog', 'Run', 'Jump'];
const JUMP_SPEED = 6.2; // take-off speed in gameplay.js; maps the flight onto the jump clip

export function createSurvivorFactory(gltfs, viewmodel) {
  const names = [...HOLDS.flatMap((hold) => GAITS.map((gait) => `${gait}_${hold}`)), 'Down'];
  const kinds = gltfs.map((gltf) => prepare(gltf, names));
  const weapons = createWorldWeapons(viewmodel);
  const muzzleMaterial = flashMaterial();

  return function createSurvivor(index) {
    const kind = kinds[index % kinds.length];
    const figure = instantiate(kind);
    const { root, model, mixer, actions } = figure;
    for (const action of Object.values(actions)) { action.play(); action.paused = true; action.setEffectiveWeight(0); }
    const socket = model.getObjectByName('weapon');
    if (!socket) throw new Error('Survivor model is missing its weapon socket');
    const guns = weapons.map(({ group, muzzle }) => {
      const gun = group.clone();
      if (muzzle) {
        const flash = new THREE.Sprite(muzzleMaterial);
        flash.scale.setScalar(0.32); flash.position.copy(muzzle); flash.visible = false;
        gun.add(flash); gun.userData.flash = flash;
      }
      // The socket keeps Blender's bone axes; undo its bind rotation so +Z is the barrel.
      gun.quaternion.setFromRotationMatrix(new THREE.Matrix4().extractRotation(kind.bind.get('weapon'))).invert();
      socket.add(gun);
      return gun;
    });
    const spine = ['spine_01', 'spine_02', 'spine_03'].map((name) => [model.getObjectByName(name), kind.localAxis(name, X_AXIS), kind.localAxis(name, Y_AXIS)]);
    const state = { phase: 0, clock: 0, moving: 0, forward: 1, strafe: 0, jog: 0, run: 0, twist: 0, down: 0, flash: 0, weapon: 0, pitch: 0, air: 0, flight: 0, blade: 0, swing: Infinity, landing: Infinity, impact: 0, leap: 0 };
    const downTime = kind.clips.Down.clip.duration;
    const arms = { left: model.getObjectByName('upperarm_l'), right: model.getObjectByName('upperarm_r') }, posed = [arms.left.quaternion.clone(), arms.right.quaternion.clone()], turned = new THREE.Quaternion(), above = new THREE.Quaternion(), facing = new THREE.Quaternion();
    // Turns a posed bone about an axis of the figure (+X its left, +Y up), whatever pose the clips left it in.
    function turnBone(bone, axis, angle) {
      bone.parent.getWorldQuaternion(above).premultiply(model.getWorldQuaternion(facing).invert());
      bone.quaternion.premultiply(turned.copy(above).invert().multiply(scratch.setFromAxisAngle(axis, angle)).multiply(above));
    }

    // forward/strafe: ground velocity in the figure's own frame (m/s, strafe positive to its right).
    // airborne/vy: flight as the physics sees it; landed: impact speed in the frame the feet touch down.
    function updateAnimation(dt, { forward = 0, strafe = 0, pitch = 0, weapon = 0, down = false, sprint = false, airborne = false, vy = 0, landed = 0 } = {}) {
      const speed = Math.hypot(forward, strafe);
      state.clock += dt;
      state.moving = damp(state.moving, Math.min(1, speed / 1.2), 12, dt);
      if (speed > 0.1) {
        state.forward = damp(state.forward, forward / speed, 10, dt);
        state.strafe = damp(state.strafe, strafe / speed, 10, dt);
      }
      state.jog = damp(state.jog, smoothstep(speed, 1.7, 3.2), 9, dt);
      state.run = damp(state.run, sprint && !airborne ? smoothstep(speed, 4, 5.5) : 0, 7, dt);
      state.down = down ? state.down + dt : Math.max(0, Math.min(state.down, downTime) - dt * 1.6);
      state.pitch = damp(state.pitch, down ? 0 : clamp(pitch, -0.9, 0.9), 14, dt);
      state.weapon = weapon;
      const hold = WEAPON_HOLDS[weapon];
      // At speed nobody side-steps: the hips turn into the run while the chest keeps facing the target. Backwards runs the clip in reverse.
      const backwards = state.forward < -0.25;
      const heading = Math.atan2(-state.strafe, backwards ? -state.forward : Math.max(state.forward, 0)) * (backwards ? -1 : 1);
      state.twist = damp(state.twist, down ? 0 : clamp(heading, -1.15, 1.15) * state.jog, 9, dt);
      const gaits = { Walk: Math.max(0, state.forward), Back: Math.max(0, -state.forward), Left: Math.max(0, -state.strafe), Right: Math.max(0, state.strafe) };
      const sum = Object.values(gaits).reduce((a, b) => a + b, 0) || 1;
      for (const key of Object.keys(gaits)) gaits[key] *= (1 - state.jog) / sum;
      gaits.Jog = state.jog * (1 - state.run);
      gaits.Run = state.jog * state.run;
      // One shared phase for all gaits, advanced by the ground covered per cycle, keeps the feet planted.
      let stride = 0;
      for (const [key, weight] of Object.entries(gaits)) {
        const { clip, speed: pace } = kind.clips[`${key}_${hold}`];
        stride += weight * pace * clip.duration;
      }
      const cadence = airborne ? 0.4 : Math.min(speed / Math.max(stride, 0.6), 2.3);
      state.phase = (state.phase + dt * cadence * (backwards && state.jog > 0.5 ? -1 : 1) + 1) % 1;

      // Jump: push off, follow the flight by vertical speed, then absorb the landing.
      const jump = kind.clips[`Jump_${hold}`], [squat, off, touch, deep] = jump.marks;
      if (airborne) {
        if (!state.flight) state.leap = vy > 1 ? 0 : 1; // walking off a ledge skips the push
        state.flight += dt; state.landing = Infinity;
        state.leap = Math.min(1, state.leap + dt / 0.13);
      } else {
        if (landed > 1.5) { state.landing = 0; state.impact = clamp(landed / 6.5, 0.35, 1) * (speed > 2 ? 0.7 : 1); }
        state.flight = 0; state.landing += dt;
      }
      const flying = off + (touch - off) * clamp((JUMP_SPEED - vy) / (2 * JUMP_SPEED), 0, 1);
      const absorb = airborne ? 0 : state.impact * (1 - smoothstep(state.landing, deep - touch + 0.10, deep - touch + 0.42));
      state.air = airborne ? damp(state.air, 1, 26, dt) : absorb;
      const jumpTime = airborne ? THREE.MathUtils.lerp(squat, flying, smoothstep(state.leap, 0, 1)) : touch + Math.min(state.landing, 0.6);

      const upright = 1 - smoothstep(state.down, 0, 0.16), standing = upright * (1 - state.air);
      for (const name of names) actions[name].setEffectiveWeight(0);
      for (const [key, weight] of Object.entries(gaits)) {
        const action = actions[`${key}_${hold}`];
        action.time = state.phase * action.getClip().duration;
        action.setEffectiveWeight(weight * state.moving * standing);
      }
      const idle = actions[`Idle_${hold}`], leap = actions[`Jump_${hold}`];
      idle.time = state.clock % idle.getClip().duration;
      idle.setEffectiveWeight((1 - state.moving) * standing);
      leap.time = Math.min(jumpTime, jump.clip.duration - 1e-3);
      leap.setEffectiveWeight(state.air * upright);
      actions.Down.time = Math.min(state.down, downTime * 0.999);
      actions.Down.setEffectiveWeight(1 - upright);
      // The mixer skips values that did not change, so last frame's extra turn has to go first.
      arms.left.quaternion.copy(posed[0]); arms.right.quaternion.copy(posed[1]);
      mixer.update(0);
      posed[0].copy(arms.left.quaternion); posed[1].copy(arms.right.quaternion);
      model.rotation.y = state.twist;
      for (const [bone, pitchAxis, yawAxis] of spine) {
        bone.quaternion.multiply(scratch.setFromAxisAngle(yawAxis, -state.twist / spine.length));
        bone.quaternion.multiply(scratch.setFromAxisAngle(pitchAxis, -state.pitch / spine.length));
      }
      // The knife has no clips of its own: from the pistol stance the free hand drops and the armed one swings from right to left.
      state.swing += dt;
      state.blade = damp(state.blade, RIGS[weapon].melee && !down ? 1 : 0, 12, dt);
      if (state.blade > 0.01) {
        const { swing } = state, sweep = -0.75 * smoothstep(swing, 0, 0.09) + 1.5 * smoothstep(swing, 0.09, 0.24) - 0.75 * smoothstep(swing, 0.26, 0.48);
        turnBone(arms.left, X_AXIS, 0.95 * state.blade);
        if (sweep) turnBone(arms.right, Y_AXIS, sweep * state.blade);
      }
      state.flash = Math.max(0, state.flash - dt);
      guns.forEach((gun, i) => { gun.visible = i === weapon; if (gun.userData.flash) gun.userData.flash.visible = i === weapon && state.flash > 0; });
    }
    updateAnimation(0);
    return {
      root, updateAnimation, setViewDistance: figure.setViewDistance, dispose: figure.dispose,
      fire() { if (RIGS[state.weapon].melee) { state.swing = 0; return; } state.flash = 0.04; muzzleMaterial.rotation = Math.random() * Math.PI; },
      get weapon() { return guns[state.weapon]; },
    };
  };
}
