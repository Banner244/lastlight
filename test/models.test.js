import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { INFECTED, STRIKE_TIME, SURVIVORS, createInfectedFactory, createSurvivorFactory } from '../src/characters.js';
import { SCALE } from '../src/scale.js';
import { loadModel } from './load-model.js';

const infected = Promise.all(INFECTED.map(loadModel));
const survivors = Promise.all([...SURVIVORS, 'fps-viewmodel'].map(loadModel)).then((all) => createSurvivorFactory(all.slice(0, -1), all.at(-1)));
const worldPosition = (object) => object.getWorldPosition(new THREE.Vector3());
function run(figure, seconds, ...state) {
  for (let t = 0; t < seconds; t += 1 / 60) figure.updateAnimation(1 / 60, ...state);
  figure.root.updateMatrixWorld(true);
}
function bounds(root) {
  const box = new THREE.Box3();
  root.traverse((object) => {
    if (!object.isSkinnedMesh || !object.visible) return;
    object.computeBoundingBox();
    box.union(object.boundingBox.clone().applyMatrix4(object.matrixWorld));
  });
  return box;
}

test('infected hit regions follow their own skeleton through an attack', async () => {
  const createInfected = createInfectedFactory(await infected);
  for (let kind = 0; kind < INFECTED.length; kind++) {
    const zombie = createInfected(kind), other = createInfected(kind);
    run(zombie, 0.1, 0); run(other, 0.1, 0);
    const chest = worldPosition(zombie.root.getObjectByName('spine_03'));
    const body = new THREE.Raycaster(chest.clone().add(new THREE.Vector3(0, 0, 3)), new THREE.Vector3(0, 0, -1)).intersectObjects(zombie.parts, false)[0];
    assert.equal(body?.object.userData.head, false);
    const head = zombie.parts.find((part) => part.userData.head), otherHead = other.parts.find((part) => part.userData.head);
    const otherStart = worldPosition(otherHead);
    zombie.attackAnimation();
    run(zombie, STRIKE_TIME, 0);
    const reach = Math.max(...['hand_l', 'hand_r'].map((name) => worldPosition(zombie.root.getObjectByName(name)).z));
    assert.ok(reach > 0.4, `${INFECTED[kind]} only reaches ${reach.toFixed(2)} m when the blow lands`);
    const ray = new THREE.Raycaster(worldPosition(head).add(new THREE.Vector3(0, 2, 0)), new THREE.Vector3(0, -1, 0));
    assert.equal(ray.intersectObjects(zombie.parts, false)[0]?.object, head);
    assert.ok(otherStart.distanceTo(worldPosition(otherHead)) < 0.001);
    zombie.dispose(); other.dispose();
  }
});

test('killed infected end up lying on the ground', async () => {
  const createInfected = createInfectedFactory(await infected);
  for (const fromFront of [true, false]) {
    const zombie = createInfected(0);
    run(zombie, 0.3, 1);
    zombie.die(fromFront);
    run(zombie, 2.5);
    const box = bounds(zombie.root);
    assert.ok(box.max.y < 0.75, `body still reaches ${box.max.y.toFixed(2)} m`);
    assert.ok(box.min.y > -0.2, `body sinks to ${box.min.y.toFixed(2)} m`);
    zombie.dispose();
  }
});

test('a burst head is gone from the mesh and the hit regions and leaves a stump bleeding out of the neck', async () => {
  const createInfected = createInfectedFactory(await infected);
  for (let kind = 0; kind < INFECTED.length; kind++) {
    const zombie = createInfected(kind);
    run(zombie, 0.2, 0);
    const top = bounds(zombie.root).max.y, skull = worldPosition(zombie.root.getObjectByName('head'));
    const outwards = skull.clone().sub(worldPosition(zombie.root.getObjectByName('neck_01'))).normalize();
    const { stump, at, pieces } = zombie.burstHead();
    assert.equal(zombie.burstHead(), null);
    // Only a few frames: the idle sway starts anywhere and may lift the shoulders by more than the head is tall.
    run(zombie, 0.05, 0);
    assert.ok(top - bounds(zombie.root).max.y > 0.05, `${INFECTED[kind]} keeps its head`);
    assert.ok(!zombie.parts.some((part) => part.userData.head));
    assert.ok(at.distanceTo(skull) < 0.2 && at.y > skull.y, 'the burst starts inside the skull');
    assert.ok(new THREE.Vector3().setFromMatrixColumn(stump.matrixWorld, 1).normalize().dot(outwards) > 0.9, 'the neck bleeds where the head was');
    assert.ok(pieces.length >= 5);
    zombie.dispose();
  }
});

test('a tool carrier swings the wrench far ahead and loses its extra reach when disarmed', async () => {
  const createInfected = createInfectedFactory(await infected);
  for (const kind of INFECTED.keys()) {
    const zombie = createInfected(kind, 'tool');
    const wrench = zombie.root.getObjectByName('infected-wrench');
    assert.equal(wrench.parent.name, 'hand_r');
    const reach = zombie.threat.reach;
    run(zombie, 0.1, 0);
    assert.equal(zombie.attackAnimation(), 'AttackTool');
    assert.ok(zombie.strikeTime > STRIKE_TIME);
    run(zombie, zombie.strikeTime, 0);
    const head = wrench.localToWorld(new THREE.Vector3(0, 0.47, 0));
    assert.ok(head.z > 1.1 && head.y > 0.9 && head.y < 1.6, `${INFECTED[kind]} lands the wrench at ${head.toArray().map((v) => v.toFixed(2))}`);
    assert.equal(zombie.toolTip(new THREE.Vector3()).distanceTo(head), 0);
    assert.ok(zombie.hurtLimb('arm_r', 1, 100).interrupted);
    assert.equal(wrench.parent, null);
    assert.equal(zombie.toolTip(new THREE.Vector3()), null);
    assert.ok(zombie.threat.reach < reach && zombie.threat.stand < 1.1);
    assert.equal(zombie.attackAnimation(), 'AttackL');
    assert.equal(zombie.strikeTime, STRIKE_TIME);
    zombie.dispose();
  }
});

test('the wrench never rolls over in the fist, and the charge lands two blows while covering ground', async () => {
  const createInfected = createInfectedFactory(await infected);
  for (const kind of INFECTED.keys()) {
    const zombie = createInfected(kind, 'tool');
    const wrench = zombie.root.getObjectByName('infected-wrench');
    const side = (axis) => new THREE.Vector3().setFromMatrixColumn(wrench.matrixWorld, axis).x;
    for (const charge of [false, true]) {
      run(zombie, 0.1, 0);
      zombie.attackAnimation(charge);
      zombie.root.updateMatrixWorld(true);
      // The column that points sideways at the start must keep pointing that way through the whole swing.
      const axis = Math.abs(side(0)) > Math.abs(side(2)) ? 0 : 2, sign = Math.sign(side(axis));
      const tips = [];
      for (let t = 0, hits = [...zombie.strikeTimes]; t < 1.4; t += 1 / 60) {
        run(zombie, 1 / 60, 0);
        assert.ok(side(axis) * sign > 0.05, `${INFECTED[kind]} ${charge ? 'charge' : 'swing'} rolls the wrench at ${t.toFixed(2)} s`);
        if (hits.length && t + 1 / 60 >= hits[0]) { hits.shift(); tips.push(zombie.toolTip(new THREE.Vector3())); }
      }
      if (!charge) continue;
      const { lunge } = zombie;
      assert.equal(zombie.strikeTimes.length, 2);
      assert.ok(lunge.distance > 1.8 && lunge.distance < 2.2);
      // Measured from where the charge started: the body travels with the smoothstep the game applies.
      const ahead = zombie.strikeTimes.map((time, i) => {
        const u = THREE.MathUtils.clamp((time - lunge.start) / (lunge.end - lunge.start), 0, 1);
        return tips[i].z + lunge.distance * u * u * (3 - 2 * u);
      });
      assert.ok(ahead[0] > 1.2 && ahead[1] > ahead[0] + 0.4 && ahead[1] < 3.0, `${INFECTED[kind]} charge lands at ${ahead.map((v) => v.toFixed(2))}`);
      for (const tip of tips) assert.ok(tip.y > 0.9 && tip.y < 1.7, `charge blow at height ${tip.y.toFixed(2)}`);
    }
    zombie.dispose();
  }
});

test('characters stand on the ground at human scale in both detail levels', async () => {
  const createInfected = createInfectedFactory(await infected), createSurvivor = await survivors;
  const figures = [...INFECTED.map((_, i) => createInfected(i)), ...SURVIVORS.map((_, i) => createSurvivor(i))];
  for (const [i, figure] of figures.entries()) {
    for (const distance of [2, 40]) {
      figure.setViewDistance(distance);
      run(figure, 0.5);
      const box = bounds(figure.root);
      assert.ok(Math.abs(box.min.y) < 0.06, `feet at ${box.min.y.toFixed(3)}`);
      // The infected walk with a stoop; survivors stand upright.
      assert.ok(box.max.y > (i < INFECTED.length ? 1.35 : 1.5) && box.max.y < SCALE.doorHeight - 0.2, `height ${box.max.y.toFixed(2)}`);
    }
    figure.dispose();
  }
});

test('survivors carry the selected gun in the right hand and point it where they look', async () => {
  const createSurvivor = await survivors;
  for (const weapon of [0, 1]) {
    const figure = createSurvivor(0);
    const barrel = () => new THREE.Vector3(0, 0, 1).transformDirection(figure.weapon.matrixWorld);
    run(figure, 1, { weapon });
    assert.ok(barrel().z > 0.9, 'the gun points forward');
    assert.ok(worldPosition(figure.weapon).distanceTo(worldPosition(figure.root.getObjectByName('hand_r'))) < 0.14);
    const level = barrel().y;
    run(figure, 1, { weapon, pitch: 0.6 });
    assert.ok(barrel().y > level + 0.35, 'looking up raises the gun');
    figure.dispose();
  }
  const figure = createSurvivor(0);
  run(figure, 1, { weapon: 2 });
  assert.ok(worldPosition(figure.weapon).distanceTo(worldPosition(figure.root.getObjectByName('hand_r'))) < 0.14, 'the knife is in the fist');
  figure.dispose();
});

test('survivors crouch into a landing and stand up again', async () => {
  const figure = (await survivors)(0), hips = () => { figure.root.updateMatrixWorld(true); return worldPosition(figure.root.getObjectByName('pelvis')).y; };
  run(figure, 0.5, { weapon: 1 });
  const standing = hips();
  for (let vy = 6.2; vy > -6.2; vy -= 18 / 60) figure.updateAnimation(1 / 60, { weapon: 1, airborne: true, vy });
  figure.updateAnimation(1 / 60, { weapon: 1, landed: 6.2 });
  let lowest = hips();
  for (let i = 0; i < 20; i++) { figure.updateAnimation(1 / 60, { weapon: 1 }); lowest = Math.min(lowest, hips()); }
  assert.ok(standing - lowest > 0.08, `hips only drop ${((standing - lowest) * 100).toFixed(1)} cm`);
  run(figure, 1, { weapon: 1 });
  assert.ok(Math.abs(hips() - standing) < 0.02);
  figure.dispose();
});
