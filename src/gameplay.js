import { HALF } from './town.js';

// Where the aim has climbed to after each shot, in degrees [right, up]. The first bullet is always true; the path is the same every
// time, so it can be learned and pulled against. Past the end the last `loop` steps repeat.
const RIFLE_PATTERN = [
  [0, 0], [0.05, 0.55], [-0.05, 1.2], [-0.1, 1.95], [0.05, 2.75], [0.3, 3.5], [0.6, 4.2], [0.8, 4.8], [0.75, 5.3], [0.4, 5.7],
  [-0.1, 6], [-0.7, 6.2], [-1.3, 6.35], [-1.75, 6.4], [-1.95, 6.55], [-1.8, 6.7], [-1.3, 6.8], [-0.6, 6.85], [0.2, 6.9], [0.95, 6.95],
  [1.6, 7], [2.1, 7.1], [2.3, 7.2], [2.2, 7.3], [1.8, 7.35], [1.2, 7.4], [0.5, 7.4], [-0.2, 7.45], [-0.8, 7.5], [-1.2, 7.55], [-1.4, 7.6],
];
const PISTOL_PATTERN = [
  [0, 0], [0.15, 1.15], [-0.15, 2.1], [0.25, 2.9], [-0.1, 3.6], [0.3, 4.2], [0, 4.7], [0.35, 5.1], [-0.15, 5.5], [0.2, 5.8], [-0.2, 6.1], [0.1, 6.3], [0, 6.5],
];

// mobility: walking and sprinting speed with the weapon in hand; the lighter, the faster.
// recoil.hold: seconds after a shot before the aim comes back; recover: how fast it does, per second; aimed: share left when aiming.
// Plain infected (not the wrench carriers or bursters) in the first five waves: the handgun drops them with
// three body shots or two to the head, the rifle with two body shots or one to the head (headshots count double).
export const NORMAL_HEALTH = 100;
export const HEADSHOT = 2;
/** Health of an infected when it appears. Plain ones gain a fifth after every five waves; wrench carriers and bursters get tougher every wave. */
export function zombieHealth(role, wave) {
  return role === 'tool' || role === 'burster' ? 70 + wave * 9 : Math.round(NORMAL_HEALTH * 1.2 ** Math.floor((wave - 1) / 5));
}
/** A wrench takes a third of a survivor's health on every wave, charge or not: three blows kill. */
export const WRENCH_DAMAGE = 34;
/** Health a blow costs a survivor. Bare hands hit harder until wave ten; power is the share an injured body still manages. */
export function blowDamage(wave, power, wrench) {
  return wrench ? WRENCH_DAMAGE : Math.round((14 + Math.min(10, wave)) * power);
}
/** A kill by a hit to the head scores this many times the points. */
export const HEADSHOT_SCORE = 2;
/** Points for killing an infected: plain ones 1, wrench carriers 2, bursters 4. */
export const killPoints = (role) => role === 'burster' ? 4 : role === 'tool' ? 2 : 1;
export const WEAPONS = Object.freeze([
  { name: 'P12 / HANDGUN', capacity: 12, reserve: 96, damage: 34, interval: 0.15, reload: 1.8, automatic: false, spread: 0.009, mobility: 1.04, recoil: { pattern: PISTOL_PATTERN, loop: 2, hold: 0.19, recover: 11, aimed: 0.75 } },
  { name: 'AR-4 / ASSAULT RIFLE', capacity: 30, reserve: 210, damage: 50, headBurst: true, interval: 0.105, reload: 2.5, automatic: true, spread: 0.01, mobility: 0.94, recoil: { pattern: RIFLE_PATTERN, loop: 16, hold: 0.15, recover: 9, aimed: 0.7 } },
  {
    name: 'KNIFE', melee: true, capacity: 0, reserve: 0, mobility: 1.12,
    // hit: seconds from the click until the blade lands, matches the clips in art/build_fps_rig.mjs.
    light: { damage: 55, interval: 0.46, hit: 0.14, reach: 2.1, clips: ['slash', 'slash2'] },
    heavy: { damage: 130, interval: 0.85, hit: 0.23, reach: 2.25, clips: ['stab'] },
  },
]);

export const createRecoil = () => ({ yaw: 0, pitch: 0, pendingYaw: 0, pendingPitch: 0, shot: 0, hold: 0 });

/** One shot: queues the next step of the weapon's spray pattern. */
export function kickRecoil(recoil, { recoil: { pattern, loop, hold, aimed } }, aim = false, random = Math.random) {
  const steps = pattern.length - 1, shot = Math.floor(recoil.shot);
  const step = shot < steps ? shot : steps - loop + (shot - steps) % loop;
  const scale = (aim ? aimed : 1) * Math.PI / 180 * (0.94 + random() * 0.12);
  recoil.pendingYaw -= (pattern[step + 1][0] - pattern[step][0]) * scale;
  recoil.pendingPitch += (pattern[step + 1][1] - pattern[step][1]) * scale;
  recoil.shot++; recoil.hold = hold;
}

/** Moves the aim: the kick arrives within a few frames, and once the trigger rests the aim returns to where it started. */
export function settleRecoil(recoil, { recoil: settings }, dt) {
  const arrive = 1 - Math.exp(-dt * 34), yaw = recoil.pendingYaw * arrive, pitch = recoil.pendingPitch * arrive;
  recoil.yaw += yaw; recoil.pendingYaw -= yaw; recoil.pitch += pitch; recoil.pendingPitch -= pitch;
  const resting = Math.max(0, dt - recoil.hold);
  recoil.hold = Math.max(0, recoil.hold - dt);
  if (!resting) return;
  const left = Math.exp(-resting * (settings?.recover ?? 12));
  recoil.yaw *= left; recoil.pitch *= left;
  recoil.shot = Math.max(0, recoil.shot * left - resting * 4);
}

/** Turning against the recoil uses it up first, so the aim does not drop below the target afterwards. Returns the turn that is left. */
export function counterRecoil(recoil, turn) {
  const left = {};
  for (const axis of ['yaw', 'pitch']) {
    const used = turn[axis] * recoil[axis] < 0 ? Math.sign(turn[axis]) * Math.min(Math.abs(turn[axis]), Math.abs(recoil[axis])) : 0;
    recoil[axis] += used; left[axis] = turn[axis] - used;
  }
  return left;
}

export function createInventory() {
  return WEAPONS.map((weapon) => ({ ammo: weapon.capacity, reserve: weapon.reserve }));
}

export function reloadWeapon(inventory, index) {
  const slot = inventory[index];
  const transfer = Math.min(WEAPONS[index].capacity - slot.ammo, slot.reserve);
  slot.ammo += transfer;
  slot.reserve -= transfer;
  return transfer;
}

// Obstacles are boxes { minX, maxX, minZ, maxZ, maxY? }; a missing maxY is a full-height wall.
export const STEP_HEIGHT = 0.36;
const AIR_CLIMB = 0.08;

const overlaps = (box, x, z, radius) => {
  const dx = x - Math.max(box.minX, Math.min(x, box.maxX));
  const dz = z - Math.max(box.minZ, Math.min(z, box.maxZ));
  return dx * dx + dz * dz < radius * radius;
};

// Collision runs thousands of times per frame (path search, blood drops), so boxes are looked up by 4 m map square.
const BUCKET = 4, REACH = 0.6, STRIDE = 64, indexes = new WeakMap();
function nearby(obstacles, x, z, radius) {
  if (obstacles.length < 24 || radius > REACH) return obstacles;
  let index = indexes.get(obstacles);
  if (index?.length !== obstacles.length) {
    index = { length: obstacles.length, buckets: new Map() };
    for (const box of obstacles) {
      for (let i = Math.floor((Math.max(box.minX, -HALF) - REACH) / BUCKET); i <= Math.floor((Math.min(box.maxX, HALF) + REACH) / BUCKET); i++) {
        for (let j = Math.floor((Math.max(box.minZ, -HALF) - REACH) / BUCKET); j <= Math.floor((Math.min(box.maxZ, HALF) + REACH) / BUCKET); j++) {
          const key = i * STRIDE + j;
          if (!index.buckets.has(key)) index.buckets.set(key, []);
          index.buckets.get(key).push(box);
        }
      }
    }
    indexes.set(obstacles, index);
  }
  return index.buckets.get(Math.floor(x / BUCKET) * STRIDE + Math.floor(z / BUCKET)) ?? [];
}

export function collides(x, z, radius, obstacles, y = 0, climb = STEP_HEIGHT) {
  if (Math.abs(x) > HALF - radius || Math.abs(z) > HALF - radius) return true;
  return nearby(obstacles, x, z, radius).some((box) => (box.maxY ?? Infinity) > y + climb && overlaps(box, x, z, radius));
}

/** Highest top surface under the body that it may stand on from height `y`. */
export function groundHeight(x, z, radius, obstacles, y = 0, climb = STEP_HEIGHT) {
  let floor = 0;
  for (const box of nearby(obstacles, x, z, radius)) {
    const top = box.maxY ?? Infinity;
    if (top > floor && top <= y + climb && overlaps(box, x, z, radius)) floor = top;
  }
  return floor;
}

/** How deep a body sticks in walls, in metres; 0 when it stands free. */
function penetration(x, z, radius, obstacles, y, climb) {
  if (Math.abs(x) > HALF - radius || Math.abs(z) > HALF - radius) return Infinity;
  let depth = 0;
  for (const box of nearby(obstacles, x, z, radius)) {
    if ((box.maxY ?? Infinity) <= y + climb || !overlaps(box, x, z, radius)) continue;
    const outside = Math.hypot(x - Math.max(box.minX, Math.min(x, box.maxX)), z - Math.max(box.minZ, Math.min(z, box.maxZ)));
    depth += radius - outside + (outside ? 0 : Math.min(x - box.minX, box.maxX - x, z - box.minZ, box.maxZ - z));
  }
  return depth;
}

export function moveBody(body, dx, dz, obstacles, radius = 0.35, climb = STEP_HEIGHT) {
  // Substeps prevent sprinting through narrow walls on slow frames.
  const steps = Math.max(1, Math.ceil(Math.hypot(dx, dz) / (radius * 0.6)));
  const y = body.y ?? 0;
  for (let i = 0; i < steps; i++) {
    // Stepping off a ledge leaves a body touching the wall below it: leaving an overlap is allowed, deepening it is not.
    const free = (x, z) => {
      if (!collides(x, z, radius, obstacles, y, climb)) return true;
      const now = penetration(body.x, body.z, radius, obstacles, y, climb);
      return now > 0 && penetration(x, z, radius, obstacles, y, climb) < now - 1e-9;
    };
    if (dx && free(body.x + dx / steps, body.z)) body.x += dx / steps;
    if (dz && free(body.x, body.z + dz / steps)) body.z += dz / steps;
  }
}

export const MOVEMENT = Object.freeze({
  gravity: 18,
  jumpSpeed: 6.2,
  groundAcceleration: 11,
  friction: 7,
  stopSpeed: 2,
  airAcceleration: 12,
  airSpeedCap: 0.75,
});

export function stepMovement(body, input, dt, obstacles) {
  const jumped = input.jump && body.grounded;
  if (jumped) { body.vy = MOVEMENT.jumpSpeed; body.grounded = false; }
  const length = Math.hypot(input.forward, input.strafe);
  const divisor = Math.max(1, length);
  const wx = (-Math.sin(input.yaw) * input.forward + Math.cos(input.yaw) * input.strafe) / divisor;
  const wz = (-Math.cos(input.yaw) * input.forward - Math.sin(input.yaw) * input.strafe) / divisor;
  const wishLength = Math.hypot(wx, wz);
  const wishSpeed = input.speed * Math.min(1, length);
  const steps = Math.max(1, Math.ceil(dt * 120)), delta = dt / steps;
  for (let i = 0; i < steps; i++) {
    if (body.grounded) {
      const speed = Math.hypot(body.vx, body.vz);
      if (speed > 0) {
        const remaining = Math.max(0, speed - Math.max(speed, MOVEMENT.stopSpeed) * MOVEMENT.friction * delta);
        body.vx *= remaining / speed; body.vz *= remaining / speed;
      }
    }
    if (wishLength > 0) {
      const nx = wx / wishLength, nz = wz / wishLength;
      const projectedSpeed = body.vx * nx + body.vz * nz;
      // Only cap acceleration along the wish direction, never total airborne momentum.
      const cap = body.grounded ? wishSpeed : Math.min(wishSpeed, MOVEMENT.airSpeedCap);
      const available = cap - projectedSpeed;
      if (available > 0) {
        const acceleration = body.grounded ? MOVEMENT.groundAcceleration : MOVEMENT.airAcceleration;
        const gain = Math.min(available, acceleration * wishSpeed * delta);
        body.vx += nx * gain; body.vz += nz * gain;
      }
    }
    const previousX = body.x, previousZ = body.z, previousY = body.y;
    const climb = body.grounded ? STEP_HEIGHT : AIR_CLIMB;
    const dx = body.vx * delta, dz = body.vz * delta;
    moveBody(body, dx, dz, obstacles, 0.35, climb);
    if (Math.abs(body.x - previousX - dx) > 0.00001) body.vx = 0;
    if (Math.abs(body.z - previousZ - dz) > 0.00001) body.vz = 0;
    if (body.grounded) {
      const support = groundHeight(body.x, body.z, 0.3, obstacles, body.y, STEP_HEIGHT);
      if (support < body.y - 0.001) { body.grounded = false; body.vy = 0; }
      else body.y = support;
    }
    if (!body.grounded) {
      body.vy -= MOVEMENT.gravity * delta;
      body.y += body.vy * delta;
      const floor = groundHeight(body.x, body.z, 0.3, obstacles, previousY, AIR_CLIMB);
      if (body.vy <= 0 && body.y <= floor) {
        body.landed = Math.max(body.landed ?? 0, -body.vy);
        body.y = floor; body.vy = 0; body.grounded = true;
      }
    }
  }
  return jumped;
}

/** Whether a body can walk straight from start to goal: low walls and crates block it although it can see over them. */
export function walkable(start, goal, obstacles, radius = 0.32) {
  const dx = goal.x - start.x, dz = goal.z - start.z, steps = Math.ceil(Math.hypot(dx, dz) / 0.4);
  let y = start.y ?? 0;
  for (let i = 1; i < steps; i++) {
    const x = start.x + dx * i / steps, z = start.z + dz * i / steps;
    if (collides(x, z, radius, obstacles, y)) return false;
    y = groundHeight(x, z, radius, obstacles, y);
  }
  return true;
}

export function findPath(start, goal, obstacles) {
  const edge = HALF - 1, size = edge * 2 + 1, clamp = (value) => Math.max(-edge, Math.min(edge, Math.round(value)));
  const index = (x, z) => (z + edge) * size + x + edge;
  let sx = clamp(start.x), sz = clamp(start.z), detour = false;
  // Next to a wall or a flight of stairs the nearest grid point can lie inside it: start from the closest one in the open.
  if (collides(sx, sz, 0.4, obstacles, start.y ?? 0)) {
    let nearest = Infinity;
    for (let i = -2; i <= 2; i++) for (let j = -2; j <= 2; j++) {
      const x = clamp(start.x + i), z = clamp(start.z + j), distance = Math.hypot(x - start.x, z - start.z);
      if (distance >= nearest || collides(x, z, 0.4, obstacles, start.y ?? 0) || !walkable(start, { x, z }, obstacles, 0.3)) continue;
      nearest = distance; sx = x; sz = z; detour = true;
    }
  }
  const gx = clamp(goal.x);
  const gz = clamp(goal.z);
  const queue = [[sx, sz, groundHeight(sx, sz, 0.3, obstacles, start.y ?? 0)]];
  const parents = new Map([[index(sx, sz), null]]);
  let end = null;
  for (let cursor = 0; cursor < queue.length; cursor++) {
    const [x, z, y] = queue[cursor];
    if (Math.hypot(x - gx, z - gz) < 1.5) { end = [x, z]; break; }
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dx, nz = z + dz, key = index(nx, nz);
      // Walkers climb steps of up to STEP_HEIGHT and may drop off ledges.
      if (Math.abs(nx) > edge || Math.abs(nz) > edge || parents.has(key) || collides(nx, nz, 0.4, obstacles, y)) continue;
      parents.set(key, [x, z]);
      queue.push([nx, nz, groundHeight(nx, nz, 0.3, obstacles, y)]);
    }
  }
  if (!end) return [];
  const path = [];
  while (end && (end[0] !== sx || end[1] !== sz)) {
    path.push({ x: end[0], z: end[1] });
    end = parents.get(index(...end));
  }
  if (detour) path.push({ x: sx, z: sz });
  return path.reverse();
}

/**
 * A free place to stand near one of the spawn points: not inside, not on top of a prop, and at least `clear` metres from everyone in `avoid`.
 * floorAt(x, z): height of the bare street or terrace. Points more than `far` metres from everyone in `avoid` come last.
 */
export function findSpawn(spawns, obstacles, floorAt, { avoid = [], clear = 0, far = Infinity, random = Math.random } = {}) {
  const remote = (spawn) => avoid.length > 0 && avoid.every((body) => Math.hypot(body.x - spawn.x, body.z - spawn.z) > far);
  const order = spawns.map((spawn) => ({ spawn, key: random() + Number(remote(spawn)) })).sort((a, b) => a.key - b.key);
  for (const distance of [clear, 0]) for (const { spawn } of order) {
    if (avoid.some((body) => Math.hypot(body.x - spawn.x, body.z - spawn.z) < distance)) continue;
    for (let attempt = 0; attempt < 8; attempt++) {
      const x = spawn.x + (random() - 0.5) * 0.8, z = spawn.z + (random() - 0.5) * 0.8, y = floorAt(x, z);
      if (!collides(x, z, 0.36, obstacles, y) && groundHeight(x, z, 0.25, obstacles, y) - y < STEP_HEIGHT) return { x, y: groundHeight(x, z, 0.25, obstacles, y), z };
    }
  }
  return { ...spawns[0], y: floorAt(spawns[0].x, spawns[0].z) };
}

/** Infected in a wave. Every survivor after the first adds half of what one alone would face. */
export function waveSize(wave, players) {
  return Math.round(Math.min(38, 4 + wave * 2) * (1 + (players - 1) / 2));
}
/** How many of them are in the village at once; the rest of the wave follows as they fall. */
export function crowdSize(wave, players) {
  return Math.min(38, 4 + wave * 2 + (players - 1) * 3);
}

/**
 * How the players share the screen: one rectangle each, as shares of the screen with y measured from the top.
 * Two sit above each other; of three the first gets the upper half and the others share the lower one; four get a quarter each.
 */
export function splitScreen(count) {
  const row = (y, columns, height) => Array.from({ length: columns }, (_, i) => ({ x: i / columns, y, width: 1 / columns, height }));
  if (count < 2) return row(0, 1, 1);
  return [...row(0, count < 4 ? 1 : 2, 0.5), ...row(0.5, count < 3 ? 1 : 2, 0.5)];
}
