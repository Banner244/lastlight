export const BURST_TIME = 1;
export const LOCK_TIME = 1.2;
export const FUSE_TIME = 0.65;
export const BLAST_RADIUS = 3.4;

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
    } else if (visible && facing && distance <= 14) {
      if (state.target !== target) { state.target = target; state.time = 0; }
      state.phase = 'lock'; state.time += dt;
      if (state.time >= LOCK_TIME) state.phase = 'charge';
    } else {
      state.phase = 'idle'; state.time = 0; state.target = null;
    }
  }
}

export function blastDamage(distance, visible) {
  return visible ? Math.max(0, Math.round(76 * (1 - distance / BLAST_RADIUS))) : 0;
}
