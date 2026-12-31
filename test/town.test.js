import test from 'node:test';
import assert from 'node:assert/strict';
import { TOWN, SPAWNS, GATES, HALF, CELL, layoutTown, isBuilt, cellAt, floorAt, TERRACE_HEIGHT } from '../src/town.js';
import { findPath, moveBody, findSpawn, collides, groundHeight, walkable } from '../src/gameplay.js';

const layouts = [0.1, 0.5, 0.9].map((value) => layoutTown(() => value));
const street = (x, z) => !isBuilt(x, z) && cellAt(x, z) !== 'G' && Math.abs(x) < HALF && Math.abs(z) < HALF;

test('town plan is a square grid and houses only occupy built cells', () => {
  assert.ok(TOWN.every((row) => row.length === TOWN.length));
  for (const { houses } of layouts) {
    assert.ok(houses.length > 40);
    for (const house of houses) {
      assert.ok(isBuilt(house.x, house.z), `house on open cell at ${house.x}, ${house.z}`);
      assert.ok(house.w > 1.5 && house.d > 1.5);
    }
  }
});

test('houses never overlap and no door opens onto another building', () => {
  for (const { houses } of layouts) {
    const boxes = houses.map(({ x, z, w, d, dx }) => ({ x, z, hx: (dx ? d : w) / 2, hz: (dx ? w : d) / 2 }));
    boxes.forEach((a, i) => boxes.slice(i + 1).forEach((b) => assert.ok(Math.abs(a.x - b.x) > a.hx + b.hx || Math.abs(a.z - b.z) > a.hz + b.hz, `houses overlap at ${a.x}, ${a.z}`)));
    for (const { x, z, w, d, dx, dz, door } of houses.filter((house) => house.door)) {
      // Wherever along the front the door ends up, there is a free cell in front of it.
      for (const side of [-0.4, 0, 0.4]) {
        const px = x + dx * (d / 2 + CELL / 2) + dz * side * w, pz = z + dz * (d / 2 + CELL / 2) - dx * side * w;
        assert.ok(door && street(px, pz), `door blocked at ${px}, ${pz}`);
      }
    }
  }
});

test('no lane is a dead end: every street cell can be left again without turning around', () => {
  // Peel off cells with a single open neighbour. Anything that disappears was a dead end.
  const cells = new Set();
  for (let c = 0; c < TOWN.length; c++) for (let r = 0; r < TOWN.length; r++) if (!'^v<>#CBHWG'.includes(TOWN[r][c])) cells.add(`${c},${r}`);
  const total = cells.size;
  for (let changed = true; changed;) {
    changed = false;
    for (const key of cells) {
      const [c, r] = key.split(',').map(Number);
      if ([[1, 0], [-1, 0], [0, 1], [0, -1]].filter(([i, j]) => cells.has(`${c + i},${r + j}`)).length < 2) { cells.delete(key); changed = true; }
    }
  }
  assert.equal(cells.size, total);
});

test('every gateway leads to every part of the village, including over the terrace stairs', () => {
  const [{ obstacles }] = layouts;
  assert.ok(SPAWNS.length >= 8 && SPAWNS.length === GATES.length);
  for (const spawn of SPAWNS) {
    assert.equal(collides(spawn.x, spawn.z, 0.4, obstacles, 0), false, `spawn blocked at ${spawn.x}, ${spawn.z}`);
    for (const goal of [{ x: -1.4, z: 3.4 }, { x: 1.4, z: 3.4 }, { x: -24, z: -24 }, { x: 24, z: -20 }, { x: -20, z: 0 }, { x: 20, z: 0 }, { x: -15, z: 31 }, { x: 24, z: 30 }]) {
      assert.ok(findPath({ ...spawn, y: 0 }, goal, obstacles).length > 3, `no route from ${spawn.x}, ${spawn.z} to ${goal.x}, ${goal.z}`);
    }
  }
  // The 0.9 m retaining wall is unclimbable on foot, so any route up must use a stair.
  const up = findPath({ x: 0, z: 12, y: 0 }, { x: 0, z: 28 }, obstacles);
  assert.ok(up.some((point) => cellAt(point.x, point.z) === 's'));
  assert.equal(floorAt(0, 28), TERRACE_HEIGHT);
  assert.equal(groundHeight(0, 28, 0.3, obstacles, 5), TERRACE_HEIGHT);
});

test('nobody spawns inside or on top of a prop, in front of a player or at the far end of the village', () => {
  const [{ obstacles }] = layouts, first = SPAWNS[0];
  const crate = { minX: first.x - 1.2, maxX: first.x + 1.2, minZ: first.z - 1.2, maxZ: first.z + 1.2, maxY: 1.05 }, blocked = [...obstacles, crate];
  for (let i = 0; i < 300; i++) {
    const spawn = findSpawn(SPAWNS, blocked, floorAt);
    assert.equal(collides(spawn.x, spawn.z, 0.32, blocked, spawn.y), false);
    assert.ok(spawn.y - floorAt(spawn.x, spawn.z) < 0.36);
  }
  const player = { x: -24, z: 14 };
  for (let i = 0; i < 50; i++) {
    const spawn = findSpawn(SPAWNS, obstacles, floorAt, { avoid: [player], clear: 11, far: 34 }), distance = Math.hypot(spawn.x - player.x, spawn.z - player.z);
    assert.ok(distance > 10 && distance < 36, `spawned ${distance} m away`);
  }
});

test('a charge goes around low walls it can see over', () => {
  const wall = [{ minX: -2, maxX: 2, minZ: -0.5, maxZ: 0.5, maxY: 0.6 }];
  assert.equal(walkable({ x: 0, y: 0, z: -5 }, { x: 0, z: 5 }, wall), false);
  assert.equal(walkable({ x: 4, y: 0, z: -5 }, { x: 4, z: 5 }, wall), true);
  assert.equal(walkable({ x: 0, y: 0, z: -5 }, { x: 0, z: 5 }, [{ ...wall[0], maxY: 0.3 }]), true);
});

test('a body wedged in the corner beside a staircase still finds its way up', () => {
  const [{ obstacles }] = layouts, goal = { x: 20, z: 28 };
  for (const [x, z] of [[20.33, 20.82], [-20.33, 21.61], [15.67, 21.22]]) {
    const body = { x, y: 0, z };
    for (let step = 0; step < 900 && Math.hypot(goal.x - body.x, goal.z - body.z) > 1.8; step++) {
      if (step % 20 === 0) body.path = findPath(body, goal, obstacles);
      const next = body.path[0] ?? goal, length = Math.hypot(next.x - body.x, next.z - body.z);
      if (length < 0.35) { body.path.shift(); continue; }
      moveBody(body, (next.x - body.x) / length * 0.1, (next.z - body.z) / length * 0.1, obstacles, 0.32);
      body.y = groundHeight(body.x, body.z, 0.25, obstacles, body.y);
    }
    assert.ok(Math.hypot(goal.x - body.x, goal.z - body.z) < 2, `stuck at ${body.x.toFixed(2)}, ${body.z.toFixed(2)}`);
  }
});
