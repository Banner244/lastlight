// Aim assist for a controller: a thumb stick cannot make the small corrections a mouse can, so near a target the look
// slows down a little and drifts towards it. It only ever knows about the targets it is given, the infected.

const LEVELS = {
  light: { radius: 0.085, slow: 0.35, pull: 0.55 },
  strong: { radius: 0.13, slow: 0.5, pull: 1.15 },
};
const RANGE = 32, BODY = 0.26;
const wrap = (angle) => Math.atan2(Math.sin(angle), Math.cos(angle));
const smooth = (t) => { const u = Math.max(0, Math.min(1, t)); return u * u * (3 - 2 * u); };

/**
 * aim: eye position (x, y, z) and where it looks (yaw, pitch, recoil included).
 * targets: bodies as a line from `low` to `high` (hips to head), each with whatever `ref` the caller wants back.
 * active: the player is using a stick; a resting controller is never turned.
 * visible(ref): false when a wall is in the way.
 * Returns the factor for the look speed (1 = unchanged), a turn in radians for this frame and the target it belongs to.
 */
export function aimAssist(aim, targets, level, dt, active, visible = () => true) {
  const result = { slow: 1, yaw: 0, pitch: 0, target: null }, settings = LEVELS[level];
  if (!settings) return result;
  const angles = (point) => {
    const dx = point.x - aim.x, dz = point.z - aim.z, flat = Math.hypot(dx, dz);
    return [wrap(Math.atan2(-dx, -dz) - aim.yaw), Math.atan2(point.y - aim.y, flat) - aim.pitch, flat];
  };
  const candidates = [];
  for (const target of targets) {
    const [ax, ay, distance] = angles(target.low), [bx, by] = angles(target.high);
    if (distance < 0.7 || distance > RANGE || Math.abs(ax) > 0.7) continue;
    // Nearest point of the body line to the crosshair, measured in angles.
    const ux = bx - ax, uy = by - ay, along = Math.max(0, Math.min(1, -(ax * ux + ay * uy) / (ux * ux + uy * uy || 1)));
    const x = ax + ux * along, y = ay + uy * along, off = Math.hypot(x, y), width = Math.atan2(BODY, distance);
    const weight = 1 - smooth((off - width) / settings.radius);
    if (weight > 0) candidates.push({ target, x, y, off, width, weight, distance });
  }
  candidates.sort((a, b) => b.weight - a.weight || a.distance - b.distance);
  const best = candidates.slice(0, 3).find(({ target }) => visible(target.ref));
  if (!best) return result;
  result.target = best.target.ref;
  result.slow = 1 - best.weight * settings.slow;
  // No pull in the middle of the body, so it never fights a careful aim for the head.
  const core = smooth((best.off - best.width * 0.3) / (best.width * 0.7));
  if (active && best.off > 1e-5 && core > 0) {
    const step = Math.min(best.off, settings.pull * best.weight * core * dt) / best.off;
    result.yaw = best.x * step; result.pitch = best.y * step;
  }
  return result;
}
