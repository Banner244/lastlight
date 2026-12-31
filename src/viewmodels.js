import * as THREE from 'three';
import { clone } from 'three/addons/utils/SkeletonUtils.js';

// One pair of arms carries every weapon (built by art/build_fps_rig.mjs, credits in public/assets/LICENSE.txt).
// The knife has neither sights nor muzzle. Points are in view space at the idle pose, looking down -Z. `rear`/`front` are the iron sights used for ADS.
export const RIGS = Object.freeze([
  {
    name: 'P12', weapon: 'P12_Weapon', magazine: 'P12_Magazine', parts: /^P12_/,
    rear: [0.0056, -0.0343, -0.3037], front: [0.0022, -0.0190, -0.4434], muzzle: [0.008, -0.037, -0.455], flash: 0.13, adsPull: 0,
    // The slide snaps back faster than in the source clip, to keep up with quick trigger pulls.
    reloadShift: [0, 0, 0], drawTime: 0.32, fireSpeed: 1.9,
  },
  {
    name: 'AR4', weapon: 'AR4_Main', magazine: 'AR4_Mag1', parts: /^AR4_/,
    rear: [0.0650, -0.0077, -0.149], front: [0.0653, -0.0070, -0.541], muzzle: [0.0653, -0.072, -0.7035], flash: 0.2, adsPull: 0.035,
    // The source clip swaps the magazine below the frame; lift the rifle so the player sees it.
    reloadShift: [-0.03, 0.045, -0.13], drawTime: 0.42,
  },
  {
    name: 'Knife', weapon: 'Knife_Weapon', parts: /^Knife_/, melee: true, drawTime: 0.26,
    clips: ['idle', 'walk', 'run', 'slash', 'slash2', 'stab', 'draw', 'holster'],
  },
]);

const HOLSTER_TIME = 0.16;
/** Seconds until the weapon in this slot is up after switching to it; lighter ones are quicker. */
export const switchTime = (index) => HOLSTER_TIME + RIGS[index].drawTime;
const CLIPS = ['idle', 'walk', 'run', 'fire', 'reload', 'reloadEmpty', 'draw', 'holster'];

// Hot core with uneven spikes, generated once and shared by first- and third-person guns.
export const flashTexture = (() => {
  const size = 64, data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const u = (x + 0.5) / size * 2 - 1, v = (y + 0.5) / size * 2 - 1, r = Math.hypot(u, v), a = Math.atan2(v, u);
    const reach = 0.36 + 0.5 * Math.abs(Math.cos(a * 2.5)) ** 5 * (0.7 + 0.3 * Math.sin(a * 3 + 1));
    const glow = Math.max(0, 1 - r / reach) ** 1.3, core = Math.max(0, 1 - r / 0.28);
    data.set([255, 255 * Math.min(1, 0.55 + core * 0.5), 255 * Math.min(1, 0.2 + core), 255 * Math.min(1, glow * 1.5)], (y * size + x) * 4);
  }
  const texture = new THREE.DataTexture(data, size, size);
  texture.magFilter = texture.minFilter = THREE.LinearFilter;
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
})();
export const flashMaterial = () => new THREE.SpriteMaterial({ map: flashTexture, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false });

function muzzleFlash(position, size) {
  const flash = new THREE.Sprite(flashMaterial());
  flash.scale.setScalar(size);
  flash.position.copy(position);
  flash.position.z -= size * 0.12;
  flash.visible = false;
  flash.name = 'muzzle-flash';
  return flash;
}

const IDENTITY = new THREE.Quaternion();
const back = new THREE.Vector3(), right = new THREE.Vector3(), above = new THREE.Vector3(), aligned = new THREE.Vector3(), basis = new THREE.Matrix4();

// Rotation + offset that level the gun and bring both sights onto the camera axis; `pull` moves the rear sight closer to the eye.
export function sightAlignment(rear, front, up, pull = 0, target = { quaternion: new THREE.Quaternion(), position: new THREE.Vector3() }) {
  back.subVectors(rear, front).normalize();
  right.crossVectors(up, back).normalize();
  target.quaternion.setFromRotationMatrix(basis.makeBasis(right, above.crossVectors(back, right), back)).invert();
  aligned.copy(rear).applyQuaternion(target.quaternion);
  target.position.set(-aligned.x, -aligned.y, pull);
  return target;
}

export function createViewmodel(gltf) {
  const root = new THREE.Group();
  const ads = new THREE.Group();
  const model = clone(gltf.scene);
  root.name = 'viewmodel';
  root.add(ads); ads.add(model);
  model.traverse((object) => {
    if (object.isMesh) { object.frustumCulled = false; object.castShadow = object.receiveShadow = false; }
  });
  const mixer = new THREE.AnimationMixer(model);
  const { smoothstep, damp, clamp } = THREE.MathUtils;

  const guns = RIGS.map((rig) => {
    const actions = {};
    for (const key of rig.clips ?? CLIPS) {
      const clip = THREE.AnimationClip.findByName(gltf.animations, `${rig.name.toLowerCase()}_${key}`);
      if (!clip) throw new Error(`First-person rig is missing ${rig.name} ${key}`);
      const action = mixer.clipAction(clip);
      action.play(); action.paused = true; action.setEffectiveWeight(0);
      actions[key] = action;
    }
    const weapon = model.getObjectByName(rig.weapon), magazine = rig.magazine && model.getObjectByName(rig.magazine);
    if (!weapon || (rig.magazine && !magazine)) throw new Error(`First-person rig is missing the ${rig.name} weapon or magazine bone`);
    const parts = [];
    model.traverse((object) => { if (object.isMesh && rig.parts.test(object.name)) parts.push(object); });
    return { rig, actions, weapon, magazine, parts };
  });

  const state = { weapon: 0, next: 0, clock: 0, stride: 0, walk: 0, run: 0, aim: 0, fire: Infinity, fireClip: 'fire', draw: Infinity, holster: Infinity, reload: 0, empty: false };

  function pose() {
    const { actions, rig } = guns[state.weapon];
    const weights = {};
    let remaining = 1;
    const play = (key, weight, progress) => {
      if (weight <= 0) return;
      actions[key].time = actions[key].getClip().duration * clamp(progress, 0, 1);
      weights[key] = weight * remaining;
      remaining -= weights[key];
    };
    if (state.reload > 0) play(state.empty ? 'reloadEmpty' : 'reload', smoothstep(state.reload, 0, 0.05) * (1 - smoothstep(state.reload, 0.95, 1)), state.reload);
    if (state.holster < HOLSTER_TIME) play('holster', 1, state.holster / HOLSTER_TIME);
    else if (state.draw < rig.drawTime) play('draw', 1, state.draw / rig.drawTime);
    const fireTime = (actions[state.fireClip]?.getClip().duration ?? 0) / (rig.fireSpeed ?? 1);
    if (state.fire < fireTime) play(state.fireClip, 1 - smoothstep(state.fire, fireTime * 0.7, fireTime), state.fire / fireTime);
    const loop = (key) => { const { duration } = actions[key].getClip(); return (state.clock % duration) / duration; };
    // Walking and sprinting follow the footsteps, so gun, camera and sound share one rhythm.
    play('run', state.run, state.stride % 1);
    play('walk', state.walk * (1 - state.aim * 0.75), state.stride % 1);
    play('idle', 1, loop('idle'));
    for (const key of Object.keys(actions)) actions[key].setEffectiveWeight(weights[key] ?? 0);
    mixer.update(0);
  }
  function show(index) {
    for (const action of Object.values(guns[state.weapon].actions)) action.setEffectiveWeight(0);
    state.weapon = index;
    guns.forEach((gun, i) => gun.parts.forEach((part) => { part.visible = i === index; }));
  }

  // Sights and muzzle ride on the weapon bone so they stay aligned while the clips sway the gun.
  guns.forEach((gun, index) => {
    if (gun.rig.melee) return;
    show(index); pose(); root.updateMatrixWorld(true);
    const attach = (object) => { root.add(object); object.updateMatrixWorld(true); gun.weapon.attach(object); return object; };
    gun.flash = attach(muzzleFlash(new THREE.Vector3(...gun.rig.muzzle), gun.rig.flash));
    gun.sights = [gun.rig.rear, gun.rig.front].map((point) => {
      const marker = new THREE.Object3D();
      marker.position.fromArray(point);
      return attach(marker);
    });
  });
  show(0); pose();

  const sightPoints = [new THREE.Vector3(), new THREE.Vector3()], gunUp = new THREE.Vector3(), shift = new THREE.Vector3();
  const alignment = { quaternion: new THREE.Quaternion(), position: new THREE.Vector3() };

  return {
    root,
    get weapon() { return state.weapon; },
    get flash() { return guns[state.weapon].flash; },
    get magazine() { return guns[state.weapon].magazine; },
    fire(clip = 'fire') { state.fire = 0; state.fireClip = clip; },
    // Puts the current weapon away and draws the next one with the same hands.
    switchTo(index) {
      if (index === state.next) return;
      state.next = index; state.fire = Infinity;
      if (index === state.weapon) { state.holster = Infinity; state.draw = 0; } else state.holster = 0;
    },
    // reload: 0 when idle, else 0..1 progress through the reload timer; empty picks the clip that also racks the bolt.
    animate(dt, { reload = 0, empty = false, aim = false, moving = false, sprinting = false, stride = state.clock } = {}) {
      state.stride = stride;
      state.clock += dt; state.fire += dt; state.draw += dt; state.holster += dt;
      if (state.weapon !== state.next && state.holster >= HOLSTER_TIME) {
        if (guns[state.weapon].flash) guns[state.weapon].flash.visible = false;
        state.draw = state.holster - HOLSTER_TIME;
        show(state.next);
      }
      state.reload = reload; state.empty = empty;
      const busy = reload > 0 || state.weapon !== state.next;
      state.walk = damp(state.walk, moving ? 1 : 0, 8, dt);
      state.run = damp(state.run, sprinting && !busy ? 1 : 0, 9, dt);
      state.aim = damp(state.aim, aim && !busy && !guns[state.weapon].rig.melee ? 1 : 0, 16, dt);
      pose();
      const { rig, sights, weapon } = guns[state.weapon];
      const blend = smoothstep(state.aim, 0, 1);
      if (blend > 0 && sights) {
        ads.updateMatrixWorld(true);
        sights.forEach((marker, i) => ads.worldToLocal(marker.getWorldPosition(sightPoints[i])));
        gunUp.setFromMatrixColumn(weapon.matrixWorld, 1).transformDirection(basis.copy(ads.matrixWorld).invert());
        sightAlignment(sightPoints[0], sightPoints[1], gunUp, rig.adsPull, alignment);
      }
      shift.fromArray(rig.reloadShift ?? [0, 0, 0]).multiplyScalar(reload ? smoothstep(reload, 0.02, 0.18) * (1 - smoothstep(reload, 0.7, 0.88)) : 0);
      ads.position.lerpVectors(shift, alignment.position, sights ? blend : 0);
      ads.quaternion.slerpQuaternions(IDENTITY, alignment.quaternion, sights ? blend : 0);
      return sights ? blend : 0;
    },
    // Current rear/front sight positions in camera space.
    sights() {
      root.updateMatrixWorld(true);
      return guns[state.weapon].sights.map((marker) => root.worldToLocal(marker.getWorldPosition(new THREE.Vector3())));
    },
    dispose() {
      mixer.stopAllAction(); mixer.uncacheRoot(model);
      const skeletons = new Set();
      model.traverse((object) => { if (object.isSkinnedMesh) skeletons.add(object.skeleton); });
      skeletons.forEach((skeleton) => skeleton.dispose());
      for (const { flash } of guns) flash?.material.dispose();
      root.removeFromParent();
    },
  };
}
