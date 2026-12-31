import test from 'node:test';
import assert from 'node:assert/strict';
import { WEAPONS, NORMAL_HEALTH, HEADSHOT, HEADSHOT_SCORE, WRENCH_DAMAGE, killPoints, zombieHealth, blowDamage, createInventory, reloadWeapon, createRecoil, kickRecoil, settleRecoil, counterRecoil, moveBody, stepMovement, findPath, collides, waveSize, crowdSize, splitScreen } from '../src/gameplay.js';

test('reload transfers only the ammunition available and never overfills', () => {
  const inventory = createInventory();
  inventory[0] = { ammo: 10, reserve: 1 };
  assert.equal(reloadWeapon(inventory, 0), 1);
  assert.deepEqual(inventory[0], { ammo: 11, reserve: 0 });
  assert.equal(reloadWeapon(inventory, 0), 0);
  inventory[1] = { ammo: 0, reserve: 100 };
  reloadWeapon(inventory, 1);
  assert.equal(inventory[1].ammo, WEAPONS[1].capacity);
  assert.equal(inventory[1].reserve, 70);
});

test('players have independent ammunition supplies', () => {
  const first = createInventory(), second = createInventory();
  first[0].ammo = 0;
  assert.equal(second[0].ammo, 12);
});

test('movement cannot tunnel through thin cover and slides along walls', () => {
  const obstacles = [{ minX: 1, maxX: 1.2, minZ: -5, maxZ: 5 }];
  const body = { x: 0, z: 0 };
  moveBody(body, 4, 2, obstacles);
  assert.ok(body.x < 0.7);
  assert.ok(body.z > 1.9);
  assert.equal(collides(body.x, body.z, 0.35, obstacles), false);
  moveBody(body, -100, 0, []);
  assert.ok(body.x >= -31.65);
});

test('zombies route around blocked sightlines', () => {
  const obstacles = [{ minX: -1, maxX: 1, minZ: -4, maxZ: 4 }];
  const path = findPath({ x: -4, z: 0 }, { x: 4, z: 0 }, obstacles);
  assert.ok(path.length > 8);
  assert.ok(path.every((point) => !collides(point.x, point.z, 0.4, obstacles)));
  assert.ok(path.some((point) => Math.abs(point.z) >= 5));
  assert.ok(Math.hypot(path.at(-1).x - 4, path.at(-1).z) < 1.5);
});

test('every further player adds half a wave; how many are in the village at once stays bounded', () => {
  assert.deepEqual([1, 2, 3, 4].map((players) => waveSize(1, players)), [6, 9, 12, 15]);
  assert.deepEqual([1, 2, 3, 4].map((players) => waveSize(10, players)), [24, 36, 48, 60]);
  assert.deepEqual([1, 2, 3, 4].map((players) => waveSize(1000, players)), [38, 57, 76, 95]);
  for (const wave of [1, 5, 10, 40]) {
    assert.equal(crowdSize(wave, 1), waveSize(wave, 1), 'alone, the whole wave comes at once');
    for (const players of [2, 3, 4]) assert.ok(crowdSize(wave, players) <= Math.min(38, waveSize(wave, players)) && crowdSize(wave, players) > crowdSize(wave, players - 1) - Number(wave > 16));
  }
  assert.deepEqual([crowdSize(5, 2), crowdSize(5, 4), crowdSize(1000, 4)], [17, 23, 38]);
});

test('the screen is shared without gaps: two stacked, one large and two small, four quarters', () => {
  for (const count of [1, 2, 3, 4]) {
    const views = splitScreen(count), area = views.reduce((sum, { width, height }) => sum + width * height, 0);
    assert.equal(views.length, count);
    assert.equal(area, 1);
    views.forEach((a, i) => views.slice(i + 1).forEach((b) => assert.ok(a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y, 'no two overlap')));
  }
  assert.deepEqual(splitScreen(2), [{ x: 0, y: 0, width: 1, height: 0.5 }, { x: 0, y: 0.5, width: 1, height: 0.5 }]);
  assert.deepEqual(splitScreen(3), [{ x: 0, y: 0, width: 1, height: 0.5 }, { x: 0, y: 0.5, width: 0.5, height: 0.5 }, { x: 0.5, y: 0.5, width: 0.5, height: 0.5 }]);
  assert.deepEqual(splitScreen(4).map(({ x, y }) => [x, y]), [[0, 0], [0.5, 0], [0, 0.5], [0.5, 0.5]]);
});

const movementBody = (overrides = {}) => ({ x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, grounded: true, ...overrides });
const movementInput = (overrides = {}) => ({ forward: 0, strafe: 0, yaw: 0, speed: 4, jump: false, ...overrides });

test('jump rises, refuses double jumps, and lands on the arena floor', () => {
  const body = movementBody();
  assert.equal(stepMovement(body, movementInput({ jump: true }), 1 / 120, []), true);
  assert.equal(body.grounded, false);
  const verticalSpeed = body.vy;
  assert.equal(stepMovement(body, movementInput({ jump: true }), 1 / 120, []), false);
  assert.ok(body.vy < verticalSpeed);
  let apex = body.y;
  for (let i = 0; i < 120; i++) {
    stepMovement(body, movementInput(), 1 / 120, []);
    apex = Math.max(apex, body.y);
  }
  assert.ok(apex > 0.9 && apex < 1.2, `jump apex: ${apex}`);
  assert.equal(body.y, 0);
  assert.equal(body.vy, 0);
  assert.equal(body.grounded, true);
});

test('jump preserves takeoff speed and airborne coasting has no ground friction', () => {
  const body = movementBody({ vx: 3, vz: -5 });
  stepMovement(body, movementInput({ jump: true }), 0.2, []);
  assert.equal(body.vx, 3);
  assert.equal(body.vz, -5);
  assert.ok(body.x > 0.59 && body.z < -0.99);
  assert.ok(body.y > 0);
});

test('coordinated air strafing builds speed without overwriting existing momentum', () => {
  const body = movementBody({ grounded: false, y: 5, vz: -4 });
  for (let i = 0; i < 24; i++) {
    const speed = Math.hypot(body.vx, body.vz);
    const direction = Math.atan2(body.vz, body.vx) + Math.acos(0.2 / speed);
    stepMovement(body, movementInput({ strafe: 1, yaw: -direction }), 1 / 120, []);
  }
  assert.ok(Math.hypot(body.vx, body.vz) > 4.5);
  assert.ok(body.vx > 0);
  assert.equal(body.grounded, false);
});

test('holding forward in the air does not add unlimited forward speed', () => {
  const body = movementBody({ grounded: false, y: 5, vz: -6 });
  stepMovement(body, movementInput({ forward: 1 }), 0.2, []);
  assert.equal(body.vz, -6);
});

test('ground friction stops coasting while normal ground acceleration reaches run speed', () => {
  const body = movementBody({ vx: 6 });
  for (let i = 0; i < 120; i++) stepMovement(body, movementInput(), 1 / 120, []);
  assert.equal(body.vx, 0);
  for (let i = 0; i < 120; i++) stepMovement(body, movementInput({ forward: 1 }), 1 / 120, []);
  assert.ok(Math.abs(body.vz + 4) < 0.001);
});

test('airborne collision cancels blocked velocity but preserves wall sliding', () => {
  const body = movementBody({ y: 3, grounded: false, vx: 8, vz: -2 });
  stepMovement(body, movementInput(), 0.25, [{ minX: 1, maxX: 1.2, minZ: -5, maxZ: 5 }]);
  assert.ok(body.x <= 0.65);
  assert.equal(body.vx, 0);
  assert.equal(body.vz, -2);
  assert.ok(body.z < -0.49);
});

test('movement remains consistent between normal and slow render frames', () => {
  const fast = movementBody(), slow = movementBody();
  for (const [body, dt, count] of [[fast, 1 / 120, 60], [slow, 0.05, 10]]) {
    for (let i = 0; i < count; i++) stepMovement(body, movementInput({ forward: 1, jump: i === 0 }), dt, []);
  }
  for (const key of ['y', 'z', 'vy', 'vz']) assert.ok(Math.abs(fast[key] - slow[key]) < 0.0001, key);
});

test('players climb steps, are blocked by crates, and can jump onto and walk off them', () => {
  const crate = { minX: -1, maxX: 1, minZ: -3, maxZ: -1.5, maxY: 0.85 };
  const step = { minX: -1, maxX: 1, minZ: 1, maxZ: 8, maxY: 0.3 };
  const climber = movementBody();
  for (let i = 0; i < 120; i++) stepMovement(climber, movementInput({ forward: -1 }), 1 / 120, [step]);
  assert.equal(climber.y, 0.3);
  assert.equal(climber.grounded, true);

  const walker = movementBody();
  for (let i = 0; i < 120; i++) stepMovement(walker, movementInput({ forward: 1 }), 1 / 120, [crate]);
  assert.equal(walker.y, 0);
  assert.ok(walker.z > -1.2, `walked into the crate: ${walker.z}`);

  const jumper = movementBody({ z: -0.9 });
  for (let i = 0; i < 90; i++) stepMovement(jumper, movementInput({ forward: 1, jump: i === 0 }), 1 / 120, [crate]);
  assert.equal(jumper.y, 0.85);
  assert.equal(jumper.grounded, true);
  assert.ok(jumper.z < -1.5);
  for (let i = 0; i < 120; i++) stepMovement(jumper, movementInput({ forward: 1 }), 1 / 120, [crate]);
  assert.equal(jumper.y, 0);
  assert.ok(jumper.z < -3.3);
  assert.ok(jumper.landed > 3);
});

test('low obstacles do not block pathfinding while tall ones still do', () => {
  assert.equal(collides(0, 0, 0.4, [{ minX: -1, maxX: 1, minZ: -1, maxZ: 1, maxY: 0.3 }]), false);
  assert.equal(collides(0, 0, 0.4, [{ minX: -1, maxX: 1, minZ: -1, maxZ: 1, maxY: 0.9 }]), true);
  assert.equal(collides(0, 0, 0.4, [{ minX: -1, maxX: 1, minZ: -1, maxZ: 1, maxY: 0.9 }], 0.9), false);
});

test('a body that dropped off a ledge can leave the wall but never enter it', () => {
  const terrace = [{ minX: -10, maxX: 10, minZ: 16, maxZ: 24, maxY: 0.9 }];
  const body = { x: 0, y: 0, z: 15.75 };
  moveBody(body, 0, 0.1, terrace, 0.32);
  assert.equal(body.z, 15.75);
  for (let i = 0; i < 30; i++) moveBody(body, 0, -0.02, terrace, 0.32);
  assert.ok(body.z < 15.3, `still at ${body.z}`);
  for (let i = 0; i < 60; i++) moveBody(body, 0.01, 0.05, terrace, 0.32);
  assert.ok(body.z <= 16 - 0.32 + 1e-9);
});

const degrees = (radians) => radians * 180 / Math.PI;
/** Holds the trigger for `shots` rounds and returns where each bullet went, in degrees right and up of the first. */
function spray(weapon, shots, { fps = 120, pull = 0, recoil = createRecoil(), random = () => 0.5 } = {}) {
  const path = [], frames = Math.round(weapon.interval * fps);
  for (let shot = 0; shot < shots; shot++) {
    path.push([degrees(0 - recoil.yaw), degrees(recoil.pitch)]);
    kickRecoil(recoil, weapon, false, random);
    for (let i = 0; i < frames; i++) { settleRecoil(recoil, weapon, weapon.interval / frames); counterRecoil(recoil, { yaw: 0, pitch: -pull / frames }); }
  }
  return { path, recoil };
}

test('sustained fire follows the same climbing, swaying pattern at any frame rate', () => {
  const { path } = spray(WEAPONS[1], 30), slow = spray(WEAPONS[1], 30, { fps: 30 }).path;
  assert.deepEqual(path[0], [0, 0], 'the first bullet is true');
  assert.ok(path[9][1] > 4.5, `only climbs ${path[9][1].toFixed(1)} degrees in ten shots`);
  const sides = path.map(([side]) => side);
  assert.ok(Math.min(...sides) < -1.2 && Math.max(...sides) > 1.5, 'sways to both sides');
  path.forEach((point, i) => assert.ok(Math.hypot(point[0] - slow[i][0], point[1] - slow[i][1]) < 0.15, `shot ${i} depends on the frame rate`));
});

test('the aim returns after a burst, and pulling down uses the recoil up instead of overshooting', () => {
  const { recoil } = spray(WEAPONS[1], 10);
  for (let i = 0; i < 90; i++) settleRecoil(recoil, WEAPONS[1], 1 / 60);
  assert.ok(Math.abs(recoil.pitch) < 1e-3 && recoil.shot < 0.01);

  const climbed = spray(WEAPONS[1], 10).recoil, before = climbed.pitch;
  assert.deepEqual(counterRecoil(climbed, { yaw: 0, pitch: -before / 2 }), { yaw: 0, pitch: 0 });
  assert.ok(Math.abs(climbed.pitch - before / 2) < 1e-9);
  const rest = counterRecoil(climbed, { yaw: 0, pitch: -before });
  assert.equal(climbed.pitch, 0);
  assert.ok(Math.abs(rest.pitch + before / 2) < 1e-9, 'the remaining movement turns the player');
  assert.equal(counterRecoil(climbed, { yaw: 0, pitch: 0.1 }).pitch, 0.1);
});

test('the lighter the weapon, the faster its carrier: knife, pistol, rifle', () => {
  const [pistol, rifle, knife] = WEAPONS.map(({ mobility }) => mobility);
  assert.ok(knife > pistol && pistol > rifle);
});

test('plain infected: handgun 3 body or 2 head shots, rifle 2 body or 1 head shot', () => {
  const shots = (damage, multiplier) => Math.ceil(NORMAL_HEALTH / (damage * multiplier));
  const [pistol, rifle] = WEAPONS;
  assert.deepEqual([shots(pistol.damage, 1), shots(pistol.damage, HEADSHOT)], [3, 2]);
  assert.deepEqual([shots(rifle.damage, 1), shots(rifle.damage, HEADSHOT)], [2, 1]);
});

test('plain infected gain a fifth of their health after every five waves', () => {
  for (const role of ['walker', 'runner', 'sprinter']) {
    assert.deepEqual([1, 5, 6, 10, 11, 16].map((wave) => zombieHealth(role, wave)), [100, 100, 120, 120, 144, 173]);
  }
  for (const role of ['tool', 'burster']) assert.deepEqual([1, 5, 6].map((wave) => zombieHealth(role, wave)), [79, 115, 124], 'tougher every wave, as before');
});

test('plain infected score 1 point, wrench carriers 2 and bursters 4; a headshot doubles it', () => {
  assert.deepEqual(['walker', 'runner', 'sprinter', 'tool', 'burster'].map(killPoints), [1, 1, 1, 2, 4]);
  assert.equal(HEADSHOT_SCORE, 2);
});

test('three wrench blows kill a survivor on any wave, two never do; bare hands hit as before', () => {
  for (const wave of [1, 10, 40]) {
    assert.equal(blowDamage(wave, undefined, true), WRENCH_DAMAGE);
    assert.ok(WRENCH_DAMAGE * 3 >= 100 && WRENCH_DAMAGE * 2 < 100);
  }
  assert.deepEqual([blowDamage(1, 1, false), blowDamage(10, 1, false), blowDamage(40, 1, false), blowDamage(10, 0.5, false)], [15, 24, 24, 12]);
});
