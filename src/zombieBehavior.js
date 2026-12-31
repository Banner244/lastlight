export const BURST_TIME = 1;
export const LOCK_TIME = 0.4;
/** How far away a burster picks its victim and starts to run, in metres. */
export const LOCK_RANGE = 26;
export const FUSE_TIME = 0.65;
/** The blast reaches this far; within BLAST_CORE it hits with full force. */
export const BLAST_RADIUS = 6;
export const BLAST_CORE = 2.2;
/** Infected this close take BLAST_ZOMBIE_DAMAGE; the ones further out only lose limbs. */
export const BLAST_KILL_RADIUS = 3.6;
export const BLAST_ZOMBIE_DAMAGE = 100;
/** Chance that the blow to the body that kills a burster sets off its vest. */
export const VEST_CHANCE = 0.8;

export function zombieRole(wave, slot, count) {
  if (wave >= 5 && slot === Math.floor(count / 2)) return 'burster';
  if (slot % 6 === 1) return 'tool';
  if (slot % 6 === 2 || (wave >= 3 && slot % 6 === 5)) return 'sprinter';
  return slot % 3 === 0 ? 'runner' : 'walker';
}

export function createZombieAbility() {
  return { phase: 'idle', time: 0, cooldown: 0, target: null };
}

/** `target` is the current living candidate, or the committed target during a charge. */
export function stepZombieAbility(role, state, dt, { target, distance, visible, facing, able }) {
  if (!able || !target) {
    Object.assign(state, { phase: 'idle', time: 0, cooldown: 1.5, target: null });
    return;
  }
  if (role === 'sprinter') {
    state.cooldown = Math.max(0, state.cooldown - dt);
    if (state.phase === 'burst') {
      state.time -= dt;
      if (state.time <= 0) { state.phase = 'idle'; state.cooldown = 3.5; }
    } else if (!state.cooldown && visible && facing && distance >= 3 && distance <= 10) {
      state.phase = 'burst'; state.time = BURST_TIME;
    }
  } else if (role === 'burster') {
    if (state.phase === 'fuse') {
      state.time -= dt;
      if (state.time <= 0) state.phase = 'spent';
    } else if (state.phase === 'charge') {
      if (visible && distance <= 1.55) { state.phase = 'fuse'; state.time = FUSE_TIME; }
    } else if (visible && facing && distance <= LOCK_RANGE) {
      if (state.target !== target) { state.target = target; state.time = 0; }
      state.phase = 'lock'; state.time += dt;
      if (state.time >= LOCK_TIME) state.phase = 'charge';
    } else {
      state.phase = 'idle'; state.time = 0; state.target = null;
    }
  }
}

/** Whether the killing hit sets off the charge: only on the body, where the vest is, never on the head or a limb. */
export function setsOffVest(role, { head, limb }, random = Math.random) {
  return role === 'burster' && !head && !limb && random() < VEST_CHANCE;
}

/** Damage to a survivor: 95 right next to the blast, falling to 20 at its edge. */
export function blastDamage(distance, visible) {
  if (!visible || distance >= BLAST_RADIUS) return 0;
  return Math.round(95 - 75 * Math.max(0, (distance - BLAST_CORE) / (BLAST_RADIUS - BLAST_CORE)));
}

/**
 * What the blast does to another infected: damage to its health and which limbs come off, as [limb, segment] for hurtLimb.
 * levels: what it has lost already (0 whole, 1 cut at the elbow or knee, 2 gone). One arm always keeps something to crawl
 * with, so losing limbs alone never kills it.
 */
export function blastWounds(distance, levels, random = Math.random) {
  if (distance >= BLAST_RADIUS) return { damage: 0, limbs: [] };
  const inner = distance < BLAST_KILL_RADIUS, left = { ...levels }, limbs = [];
  const share = (distance - BLAST_KILL_RADIUS) / (BLAST_RADIUS - BLAST_KILL_RADIUS);
  let count = inner || share < 0.5 ? 2 + Math.floor(random() * 2) : 1 + Math.floor(random() * 2);
  const order = Object.keys(levels).map((limb) => [random(), limb]).sort((a, b) => a[0] - b[0]);
  for (const [, limb] of order) {
    if (!count) break;
    const other = limb === 'arm_l' ? 'arm_r' : limb === 'arm_r' ? 'arm_l' : null, whole = !other || left[other] < 2;
    if (left[limb] >= (whole ? 2 : 1)) continue;
    const segment = whole && random() < 0.6 ? 0 : 1;
    if (segment === 1 && left[limb]) continue;
    left[limb] = segment ? 1 : 2; limbs.push([limb, segment]); count--;
  }
  return { damage: inner ? BLAST_ZOMBIE_DAMAGE : 0, limbs };
}
