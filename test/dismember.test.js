import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { INFECTED, createInfectedFactory } from '../src/characters.js';
import { loadModel } from './load-model.js';

const factory = Promise.all(INFECTED.map(loadModel)).then(createInfectedFactory);
function run(zombie, seconds, speed = 0) {
  for (let t = 0; t < seconds; t += 1 / 60) zombie.updateAnimation(1 / 60, speed);
  zombie.root.updateMatrixWorld(true);
}
const triangles = (zombie) => {
  let count = 0;
  zombie.root.traverse((object) => { if (object.isSkinnedMesh && object.name.includes('LOD0')) count += object.geometry.index.count / 3; });
  return count;
};
const headHeight = (zombie) => zombie.root.getObjectByName('head').getWorldPosition(new THREE.Vector3()).y;

test('a forearm comes off only after enough damage and takes its mesh and hit regions along', async () => {
  const createInfected = await factory;
  for (let kind = 0; kind < INFECTED.length; kind++) {
    const zombie = createInfected(kind), other = createInfected(kind), before = triangles(zombie);
    run(zombie, 0.1);
    assert.equal(zombie.hurtLimb('arm_l', 1, 10), null);
    const lost = zombie.hurtLimb('arm_l', 1, 100);
    assert.ok(lost, 'the forearm should come off');
    assert.ok(lost.length > 0.2 && lost.length < 0.5, `forearm is ${lost.length.toFixed(2)} m long`);
    assert.ok(lost.group.children.length > 1, 'the loose part has a surface of its own');
    assert.ok(triangles(zombie) < before);
    assert.equal(triangles(other), before, 'others of the same kind keep their arms');
    assert.ok(!zombie.parts.some(({ userData }) => userData.limb === 'arm_l' && userData.segment === 1));
    assert.ok(zombie.parts.some(({ userData }) => userData.limb === 'arm_l' && userData.segment === 0));
    assert.equal(zombie.hurtLimb('arm_l', 1, 100), null, 'it cannot be lost twice');
    assert.ok(zombie.hurtLimb('arm_l', 0, 100), 'the upper arm can still follow');
    zombie.dispose(); other.dispose();
  }
});

test('attacks use the remaining arm, then stumps, then teeth', async () => {
  const zombie = (await factory)(0);
  const attacks = () => new Set(Array.from({ length: 30 }, () => zombie.attackAnimation()));
  const whole = zombie.threat;
  zombie.hurtLimb('arm_l', 0, 999);
  assert.deepEqual([...attacks()], ['AttackR']);
  assert.equal(zombie.threat.power, whole.power);
  zombie.hurtLimb('arm_r', 1, 999);
  assert.deepEqual([...attacks()], ['AttackR']);
  assert.ok(zombie.threat.power < whole.power && zombie.threat.reach < whole.reach);
  zombie.hurtLimb('arm_r', 0, 999);
  assert.deepEqual([...attacks()], ['Bite']);
  zombie.dispose();
});

test('losing a leg brings the body down to a crawl', async () => {
  const createInfected = await factory;
  for (const segment of [0, 1]) {
    const zombie = createInfected(1);
    run(zombie, 0.4, 1);
    const standing = headHeight(zombie);
    zombie.hurtLimb('leg_r', segment, 999);
    assert.ok(zombie.crawling && zombie.falling);
    run(zombie, 1.4);
    assert.equal(zombie.falling, false);
    run(zombie, 1, zombie.crawlSpeed);
    assert.ok(headHeight(zombie) < standing * 0.5, `head still at ${headHeight(zombie).toFixed(2)} m`);
    assert.ok(zombie.attackAnimation().startsWith('Crawl'));
    assert.equal(zombie.helpless, false);
    zombie.dispose();
  }
});

test('a body without any limbs is helpless', async () => {
  const zombie = (await factory)(2);
  for (const limb of ['leg_l', 'leg_r', 'arm_l', 'arm_r']) { assert.equal(zombie.helpless, false); zombie.hurtLimb(limb, 0, 999); }
  assert.equal(zombie.helpless, true);
  zombie.dispose();
});

test('infected neither hop nor waddle, walking or running', async () => {
  const createInfected = await factory;
  for (let kind = 0; kind < INFECTED.length; kind++) for (const gait of ['walkSpeed', 'runSpeed']) {
    const zombie = createInfected(kind), speed = zombie[gait], heads = [];
    run(zombie, 1, speed);
    for (let i = 0; i < 240; i++) { run(zombie, 1 / 60, speed); heads.push(zombie.root.getObjectByName('head').getWorldPosition(new THREE.Vector3())); }
    const range = (axis) => (Math.max(...heads.map((p) => p[axis])) - Math.min(...heads.map((p) => p[axis]))) * 100;
    assert.ok(range('y') < 7.5, `${INFECTED[kind]} ${gait} bobs by ${range('y').toFixed(1)} cm`);
    assert.ok(range('x') < 12, `${INFECTED[kind]} ${gait} sways by ${range('x').toFixed(1)} cm`);
    zombie.dispose();
  }
});

test('losing the striking arm stops the blow, losing the other one does not', async () => {
  const createInfected = await factory;
  const zombie = createInfected(0);
  zombie.hurtLimb('arm_l', 1, 999);
  assert.equal(zombie.attackAnimation(), 'AttackR');
  assert.equal(zombie.hurtLimb('arm_l', 0, 999).interrupted, false);
  assert.equal(zombie.hurtLimb('arm_r', 1, 999).interrupted, true);
  zombie.dispose();
});

test('the reaching gait does not linger in later poses', async (t) => {
  t.mock.method(Math, 'random', () => 0.5); // every body gets the same posture
  const createInfected = await factory;
  const pose = (reached) => {
    const zombie = createInfected(0);
    for (let i = 0; i < 40; i++) zombie.updateAnimation(1 / 20, zombie.walkSpeed, reached ? 1 : 0);
    zombie.hurtLimb('leg_l', 0, 999);
    for (let i = 0; i < 60; i++) zombie.updateAnimation(1 / 20, 0, 0);
    zombie.root.updateMatrixWorld(true);
    const hand = zombie.root.getObjectByName('hand_r').getWorldPosition(new THREE.Vector3());
    zombie.dispose();
    return hand;
  };
  assert.ok(pose(true).distanceTo(pose(false)) < 0.06);
});
