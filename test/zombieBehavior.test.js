import test from 'node:test';
import assert from 'node:assert/strict';
import { BLAST_RADIUS, LOCK_RANGE, LOCK_TIME, blastDamage, blastWounds, createZombieAbility, setsOffVest, stepZombieAbility, zombieRole } from '../src/zombieBehavior.js';
import { waveSize } from '../src/gameplay.js';

test('early waves mix walkers, fast runners, sprinters and tool carriers; bursters start in wave five', () => {
  for (const players of [1, 2]) for (let wave = 1; wave <= 9; wave++) {
    const count = waveSize(wave, players);
    const roles = Array.from({ length: count }, (_, slot) => zombieRole(wave, slot, count));
    for (const role of ['walker', 'runner', 'sprinter', 'tool']) assert.ok(roles.includes(role));
    assert.equal(roles.filter((role) => role === 'burster').length, wave >= 5 ? 1 : 0);
  }
});

const target = {};
const input = { target, distance: 6, visible: true, facing: true, able: true };

test('the sprint lasts about one second and cannot fire again until recovery', () => {
  const state = createZombieAbility();
  stepZombieAbility('sprinter', state, 0.05, { ...input, visible: false });
  assert.equal(state.phase, 'idle');
  stepZombieAbility('sprinter', state, 0.05, input);
  stepZombieAbility('sprinter', state, 0.95, input);
  assert.equal(state.phase, 'burst');
  stepZombieAbility('sprinter', state, 0.06, input);
  stepZombieAbility('sprinter', state, 3.4, input);
  assert.equal(state.phase, 'idle');
  stepZombieAbility('sprinter', state, 0.2, input);
  assert.equal(state.phase, 'burst');
  stepZombieAbility('sprinter', state, 0.05, { ...input, able: false });
  assert.equal(state.phase, 'idle');
});

test('a burster needs uninterrupted sight of the same player, then commits and signals before bursting', () => {
  const state = createZombieAbility();
  const advance = (dt, overrides) => stepZombieAbility('burster', state, dt, { ...input, ...overrides });
  advance(0.05, { distance: LOCK_RANGE + 1 });
  assert.equal(state.phase, 'idle');
  advance(LOCK_TIME * 0.75, { distance: LOCK_RANGE - 1 });
  advance(0.05, { visible: false });
  advance(LOCK_TIME * 0.75);
  assert.equal(state.phase, 'lock');
  const other = {};
  advance(LOCK_TIME * 0.5, { target: other });
  assert.equal(state.phase, 'lock');
  advance(LOCK_TIME * 0.6, { target: other });
  assert.equal(state.target, other);
  assert.equal(state.phase, 'charge');
  advance(0.05, { distance: 1, visible: false, target: other });
  assert.equal(state.phase, 'charge');
  advance(0.05, { distance: 1, target: other });
  assert.equal(state.phase, 'fuse');
  advance(0.6, { distance: 4, visible: false, target: other });
  assert.equal(state.phase, 'fuse');
  advance(0.06, { distance: 4, target: other });
  assert.equal(state.phase, 'spent');
});

test('a deadly hit on the vest sets it off four times out of five, one to the head or a limb never does', () => {
  const rolls = Array.from({ length: 10 }, (_, i) => i / 10), count = (role, part) => rolls.filter((roll) => setsOffVest(role, part, () => roll)).length;
  assert.equal(count('burster', {}), 8);
  assert.equal(count('burster', { head: true }), 0);
  assert.equal(count('burster', { limb: 'arm_l' }), 0);
  assert.equal(count('walker', {}), 0, 'nobody else wears one');
});

test('a blast nearly kills a survivor next to it, hurts less further out and stops at cover', () => {
  for (const distance of [0, 1.55, 2]) assert.ok(blastDamage(distance, true) >= 90);
  assert.ok(blastDamage(3, true) < 90 && blastDamage(3, true) > blastDamage(5, true) && blastDamage(5, true) > 0);
  assert.equal(blastDamage(BLAST_RADIUS, true), 0);
  assert.equal(blastDamage(1, false), 0);
});

test('a blast deals 100 damage to infected close by and only takes limbs further out, never the last one to crawl with', () => {
  const whole = { arm_l: 0, arm_r: 0, leg_l: 0, leg_r: 0 }, torn = { arm_l: 2, arm_r: 0, leg_l: 2, leg_r: 0 };
  for (let i = 0; i < 400; i++) {
    assert.equal(blastWounds(2, whole).damage, 100);
    for (const start of [whole, torn]) {
      const { damage, limbs } = blastWounds(3.7 + Math.random() * 2.2, start), after = { ...start };
      assert.equal(damage, 0);
      assert.ok(limbs.length >= 1 && limbs.length <= 3);
      for (const [limb, segment] of limbs) { assert.ok(after[limb] < 2); after[limb] = segment ? 1 : 2; }
      assert.ok(after.arm_l < 2 || after.arm_r < 2, 'one arm is left');
    }
  }
  assert.deepEqual(blastWounds(BLAST_RADIUS, whole), { damage: 0, limbs: [] });
});
