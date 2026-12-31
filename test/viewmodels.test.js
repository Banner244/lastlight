import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { RIGS, switchTime, createViewmodel } from '../src/viewmodels.js';
import { WEAPONS } from '../src/gameplay.js';
import { loadModel } from './load-model.js';

const rig = loadModel('fps-viewmodel');
const GUNS = RIGS.filter(({ melee }) => !melee);
const worldPosition = (object) => object.getWorldPosition(new THREE.Vector3());
async function armed(index) {
  const gun = createViewmodel(await rig);
  gun.switchTo(index);
  for (let t = 0; t <= switchTime(index) + 0.05; t += 1 / 60) gun.animate(1 / 60);
  return gun;
}

test('reload animation pulls the magazine and seats it again', async () => {
  for (const [index, { name, weapon }] of GUNS.entries()) {
    const gun = await armed(index);
    const body = gun.root.getObjectByName(weapon);
    const seat = () => { gun.root.updateMatrixWorld(true); return body.worldToLocal(worldPosition(gun.magazine)); };
    gun.animate(0);
    const seated = seat();
    let travel = 0;
    for (let progress = 0.05; progress < 1; progress += 0.05) {
      gun.animate(0, { reload: progress });
      travel = Math.max(travel, seat().distanceTo(seated));
    }
    gun.animate(0);
    assert.ok(travel > 0.08, `${name} magazine only moved ${travel.toFixed(3)} m`);
    assert.ok(seat().distanceTo(seated) < 0.002, `${name} magazine did not return`);
    gun.dispose();
  }
});

test('switching weapons keeps the same arms and shows only the drawn gun', async () => {
  const gun = createViewmodel(await rig);
  const visible = (pattern) => { let any = false; gun.root.traverse((object) => { if (object.isMesh && pattern.test(object.name) && object.visible) any = true; }); return any; };
  const arms = gun.root.getObjectByName('Gloves');
  assert.ok(arms.visible && visible(/^P12_/) && !visible(/^AR4_/));
  gun.switchTo(1);
  gun.animate(0.05);
  assert.equal(gun.weapon, 0, 'the old gun is put away first');
  gun.animate(0.2);
  assert.equal(gun.weapon, 1);
  assert.equal(gun.root.getObjectByName('Gloves'), arms);
  assert.ok(arms.visible && visible(/^AR4_/) && !visible(/^P12_/));
  gun.dispose();
});

test('both hands stay on the gun while idle', async () => {
  for (const [index, { name, weapon }] of GUNS.entries()) {
    const gun = await armed(index);
    const grip = worldPosition(gun.root.getObjectByName(weapon));
    for (const hand of ['HandL', 'HandR']) {
      const nearest = Math.min(...['Palm2', 'middle1', 'index1'].map((bone) => worldPosition(gun.root.getObjectByName(bone + hand.at(-1))).distanceTo(grip)));
      assert.ok(nearest < 0.45, `${name} ${hand} is ${nearest.toFixed(2)} m from the gun`);
    }
    gun.dispose();
  }
});

test('wrists stay in line with the forearm and arms never snap in any clip', async () => {
  const gltf = await rig;
  const at = (name) => worldPosition(gltf.scene.getObjectByName(name));
  for (const clip of gltf.animations) {
    const mixer = new THREE.AnimationMixer(gltf.scene);
    mixer.clipAction(clip).play();
    const last = {};
    for (let time = 0; time < clip.duration; time += 1 / 60) {
      mixer.setTime(time); gltf.scene.updateMatrixWorld(true);
      for (const S of ['L', 'R']) {
        const elbow = at(`Forearm${S}`), wrist = at(`Hand${S}`);
        const knuckles = ['index1', 'middle1', 'ring1', 'pinky1'].reduce((sum, name) => sum.add(at(name + S)), new THREE.Vector3()).divideScalar(4);
        const bend = THREE.MathUtils.radToDeg(wrist.clone().sub(elbow).angleTo(knuckles.sub(wrist)));
        assert.ok(bend < 28, `${clip.name} bends wrist ${S} by ${bend.toFixed(0)} degrees at ${time.toFixed(2)} s`);
        for (const bone of ['Forearm', 'ForeTwist', 'Hand']) {
          const turn = gltf.scene.getObjectByName(bone + S).getWorldQuaternion(new THREE.Quaternion());
          const step = last[bone + S] ? THREE.MathUtils.radToDeg(turn.angleTo(last[bone + S])) : 0;
          assert.ok(step < 25, `${clip.name} snaps ${bone}${S} by ${step.toFixed(0)} degrees at ${time.toFixed(2)} s`);
          last[bone + S] = turn;
        }
      }
    }
    mixer.stopAllAction(); mixer.uncacheRoot(gltf.scene);
  }
});

test('teammate viewmodels animate independently', async () => {
  const gltf = await rig, first = createViewmodel(gltf), second = createViewmodel(gltf);
  first.animate(0); second.animate(0);
  const idle = worldPosition(second.magazine);
  first.animate(0, { reload: 0.5 });
  assert.ok(worldPosition(first.magazine).distanceTo(idle) > 0.05);
  assert.ok(worldPosition(second.magazine).distanceTo(idle) < 1e-6);
  first.dispose(); second.dispose();
});

test('aiming levels the gun and lines both sights up with the camera axis', async () => {
  for (const [index, { name, weapon }] of GUNS.entries()) {
    const gun = await armed(index);
    for (let frame = 0; frame < 90; frame++) gun.animate(1 / 60, { aim: true, moving: frame > 30 });
    const [rear, front] = gun.sights();
    for (const point of [rear, front]) assert.ok(Math.hypot(point.x, point.y) < 1e-4, `${name} sight is ${point.x.toFixed(4)}, ${point.y.toFixed(4)} off axis`);
    assert.ok(front.z < rear.z && rear.z < -0.05);
    const up = new THREE.Vector3().setFromMatrixColumn(gun.root.getObjectByName(weapon).matrixWorld, 1).normalize();
    assert.ok(Math.abs(up.x) < 0.01, `${name} is canted while aiming`);
    assert.ok(worldPosition(gun.flash).z < rear.z - 0.1, `${name} muzzle flash is not ahead of the sights`);
    gun.dispose();
  }
});

test('knife blows reach forward when the blade lands and the knife never slips in the fist', async () => {
  const index = RIGS.findIndex(({ melee }) => melee), gun = await armed(index);
  const knife = gun.root.getObjectByName('Knife_Weapon'), hand = gun.root.getObjectByName('HandR');
  const reach = () => { gun.root.updateMatrixWorld(true); return -knife.localToWorld(new THREE.Vector3(0, 0.2, 0)).z; };
  const resting = reach(), grip = worldPosition(knife).distanceTo(worldPosition(hand));
  for (const { hit, clips } of [WEAPONS[index].light, WEAPONS[index].heavy]) for (const clip of clips) {
    gun.fire(clip); gun.animate(hit);
    assert.ok(reach() > resting + 0.05, `${clip} only reaches ${(reach() - resting).toFixed(3)} m further`);
    assert.ok(Math.abs(worldPosition(knife).distanceTo(worldPosition(hand)) - grip) < 0.03);
    gun.animate(1);
  }
  gun.dispose();
});
