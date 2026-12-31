// Controllers for all players: who plays with which pad, what its buttons do and how the sticks feel. Everything here is plain data
// in, plain data out; the browser's Gamepad objects and the GameCube ports of gamecube.js look the same to it.

/** How many can play, and how many of them have keys of their own on the keyboard. The others need a controller. */
export const MAX_PLAYERS = 4, KEYBOARD_PLAYERS = 2;
/** Things a button can do, in the order the settings list them. */
export const BUTTON_ACTIONS = Object.freeze([
  ['fire', 'FIRE / SLASH'], ['aim', 'AIM / STAB'], ['jump', 'JUMP'], ['sprint', 'SPRINT'],
  ['reload', 'RELOAD'], ['switch', 'SWITCH WEAPON'], ['interact', 'STATION / REVIVE'],
]);
/** Stick directions; the hint says which way to push while assigning. */
export const STICK_ACTIONS = Object.freeze([
  ['moveX', 'MOVE LEFT / RIGHT', 'PUSH RIGHT'], ['moveY', 'MOVE FORWARD / BACK', 'PUSH FORWARD'],
  ['lookX', 'LOOK LEFT / RIGHT', 'PUSH RIGHT'], ['lookY', 'LOOK UP / DOWN', 'PUSH UP'],
]);
const ACTIONS = [...BUTTON_ACTIONS, ...STICK_ACTIONS].map(([name]) => name);
const STICKS = new Set(STICK_ACTIONS.map(([name]) => name));
/** How far an axis has to leave its rest before it counts as a pressed button. */
const AXIS_PRESS = 0.4;

/**
 * What one player can set. device: 'keyboard', 'auto' (any controller nobody else has) or the padKey() of one controller;
 * look: speed of the mouse or the look keys.
 */
export const PAD_DEFAULTS = Object.freeze({
  device: 'auto', look: 1, horizontal: 1, vertical: 1, aim: 0.6, deadzone: 0.15, curve: 'classic', invertY: false,
  assist: 'light', rumble: true, bindings: Object.freeze({}),
});
/** Exponent on the stick deflection: higher values give finer control around the centre. */
export const CURVES = Object.freeze({ linear: 1, classic: 1.6, fine: 2.3 });
export const ASSIST_LEVELS = Object.freeze(['off', 'light', 'strong']);
const RANGES = { look: [0.3, 2], horizontal: [0.3, 3], vertical: [0.3, 3], aim: [0.2, 1], deadzone: [0.02, 0.4] };

// Bindings: { b: button } | { a: axis, s: ±1, r: rest } for buttons, { a: axis, s: ±1 } for stick directions.
// s points the axis so that positive means right, forward or up.
const STANDARD = { moveX: { a: 0, s: 1 }, moveY: { a: 1, s: -1 }, lookX: { a: 2, s: 1 }, lookY: { a: 3, s: -1 },
  fire: { b: 7 }, aim: { b: 6 }, jump: { b: 0 }, sprint: { b: 10 }, reload: { b: 2 }, switch: { b: 3 }, interact: { b: 4 } };
// GameCube: the analogue triggers fire and aim before the click at the end of their travel.
const GAMECUBE = { moveX: { a: 0, s: 1 }, moveY: { a: 1, s: -1 }, lookX: { a: 2, s: 1 }, lookY: { a: 3, s: -1 },
  fire: { a: 5, s: 1, r: 0 }, aim: { a: 4, s: 1, r: 0 }, jump: { b: 0 }, sprint: { b: 4 }, reload: { b: 2 }, switch: { b: 3 }, interact: { b: 1 } };

const NAMES = {
  xbox: ['A', 'B', 'X', 'Y', 'LB', 'RB', 'LT', 'RT', 'VIEW', 'MENU', 'LS', 'RS', 'D-PAD ↑', 'D-PAD ↓', 'D-PAD ←', 'D-PAD →', 'GUIDE'],
  playstation: ['✕', '○', '□', '△', 'L1', 'R1', 'L2', 'R2', 'SHARE', 'OPTIONS', 'L3', 'R3', 'D-PAD ↑', 'D-PAD ↓', 'D-PAD ←', 'D-PAD →', 'PS', 'TOUCHPAD'],
  nintendo: ['B', 'A', 'Y', 'X', 'L', 'R', 'ZL', 'ZR', '−', '+', 'LS', 'RS', 'D-PAD ↑', 'D-PAD ↓', 'D-PAD ←', 'D-PAD →', 'HOME', 'CAPTURE'],
  gamecube: ['A', 'B', 'X', 'Y', 'Z', 'R CLICK', 'L CLICK', 'START', 'D-PAD ↑', 'D-PAD ↓', 'D-PAD ←', 'D-PAD →'],
};
const AXES = {
  standard: ['LEFT STICK ↔', 'LEFT STICK ↕', 'RIGHT STICK ↔', 'RIGHT STICK ↕'],
  gamecube: ['CONTROL STICK ↔', 'CONTROL STICK ↕', 'C-STICK ↔', 'C-STICK ↕', 'L TRIGGER', 'R TRIGGER'],
};

/** Identifies one connected pad; survives a reload as long as it stays in the same port. */
export const padKey = (pad) => pad.mapping === 'gamecube' ? `gc:${pad.port}` : `${pad.index}:${pad.id}`;
/** Pads of one kind share their button layout. */
export const padType = (pad) => pad.mapping === 'gamecube' ? 'gamecube' : pad.mapping === 'standard' ? 'standard' : `id:${pad.id}`;
/** Name without the vendor numbers browsers append. */
export const padName = (pad) => pad.id.replace(/\s*\([^)]*(STANDARD GAMEPAD|Vendor:)[^)]*\)\s*$/i, '').replace(/^[0-9a-f]{4}-[0-9a-f]{4}-/i, '').trim() || 'Controller';
function family(pad) {
  if (pad.mapping === 'gamecube') return 'gamecube';
  if (pad.mapping !== 'standard') return null;
  return /054c|dualshock|dualsense|playstation|wireless controller/i.test(pad.id) ? 'playstation' : /057e|nintendo|pro controller|joy-con/i.test(pad.id) ? 'nintendo' : 'xbox';
}

export function defaultBindings(pad) {
  if (pad.mapping === 'gamecube') return { ...GAMECUBE };
  if (pad.mapping === 'standard') return { ...STANDARD };
  // Unknown layout: the usual DirectInput order as a first guess, to be corrected in the settings.
  const look = pad.axes.length > 4 ? [2, 5] : [2, 3], guess = { ...STANDARD, lookX: { a: look[0], s: 1 }, lookY: { a: look[1], s: -1 } };
  for (const [name, binding] of Object.entries(guess)) {
    if ((binding.b ?? -1) >= pad.buttons.length || (binding.a ?? -1) >= pad.axes.length) delete guess[name];
  }
  return guess;
}

const whole = (value) => Number.isInteger(value) && value >= 0 && value < 64;
function cleanBinding(action, binding) {
  if (!binding || typeof binding !== 'object') return null;
  const sign = binding.s === -1 ? -1 : 1;
  if (STICKS.has(action)) return whole(binding.a) ? { a: binding.a, s: sign } : null;
  if (whole(binding.b)) return { b: binding.b };
  return whole(binding.a) ? { a: binding.a, s: sign, r: Number.isFinite(binding.r) ? Math.max(-1, Math.min(1, binding.r)) : 0 } : null;
}

/** One player's settings read from storage: anything missing or out of range falls back to the default. */
export function cleanPadSettings(saved, device = PAD_DEFAULTS.device) {
  const settings = { ...PAD_DEFAULTS, device, bindings: {} };
  if (!saved || typeof saved !== 'object') return settings;
  if (typeof saved.device === 'string') settings.device = saved.device;
  for (const [key, [min, max]] of Object.entries(RANGES)) if (Number.isFinite(saved[key])) settings[key] = Math.max(min, Math.min(max, saved[key]));
  if (saved.curve in CURVES) settings.curve = saved.curve;
  if (ASSIST_LEVELS.includes(saved.assist)) settings.assist = saved.assist;
  for (const key of ['invertY', 'rumble']) if (typeof saved[key] === 'boolean') settings[key] = saved[key];
  for (const [type, layout] of Object.entries(saved.bindings && typeof saved.bindings === 'object' ? saved.bindings : {})) {
    const clean = {};
    for (const action of ACTIONS) { const binding = cleanBinding(action, layout?.[action]); if (binding) clean[action] = binding; }
    settings.bindings[type] = clean;
  }
  return settings;
}

/**
 * Every player's settings from everything that was stored. Player one starts on keyboard and mouse, the others on a controller.
 * Before player one could use a controller there was one `pad` and one `sensitivity`.
 */
export function cleanPlayers(saved) {
  const look = saved?.sensitivity, stored = Array.isArray(saved?.players) ? saved.players : [{ look }, { look, ...saved?.pad }];
  return Array.from({ length: MAX_PLAYERS }, (_, i) => {
    const player = cleanPadSettings(stored[i], i ? 'auto' : 'keyboard');
    if (i >= KEYBOARD_PLAYERS && player.device === 'keyboard') player.device = 'auto';
    return player;
  });
}

/** What each action is bound to on this pad: the player's own layout on top of the default for its kind. */
export const bindingsFor = (pad, settings) => ({ ...defaultBindings(pad), ...settings.bindings[padType(pad)] });

export function bindingLabel(pad, binding) {
  if (!binding) return 'NOT SET';
  const names = family(pad);
  if ('b' in binding) return NAMES[names]?.[binding.b] ?? `BUTTON ${binding.b + 1}`;
  const axis = AXES[pad.mapping]?.[binding.a] ?? `AXIS ${binding.a + 1}`;
  return 'r' in binding && !/TRIGGER/.test(axis) ? `${axis} ${binding.s > 0 ? '+' : '−'}` : axis;
}

const same = (a, b) => Boolean(a && b) && ('b' in a ? a.b === b.b : a.a === b.a && ('r' in a ? a.s === b.s : true)) && ('b' in a) === ('b' in b);
/** Layout with one action reassigned. Whatever used that button or axis before takes over the old binding. */
export function rebind(layout, action, binding) {
  const next = { ...layout }, group = STICKS.has(action) ? STICK_ACTIONS : BUTTON_ACTIONS;
  for (const [other] of group) if (other !== action && same(next[other], binding)) { if (layout[action]) next[other] = layout[action]; else delete next[other]; }
  next[action] = binding;
  return next;
}

const value = (pad, index) => pad.axes[index] ?? 0;
const down = (pad, binding) => Boolean(binding) && ('b' in binding ? Boolean(pad.buttons[binding.b]?.pressed) : (value(pad, binding.a) - binding.r) * binding.s > AXIS_PRESS);
const tilt = (pad, binding) => binding ? value(pad, binding.a) * binding.s : 0;
// Radial dead zone: the direction of the stick is kept, only its deflection is rescaled.
function stick(x, y, deadzone, curve) {
  const length = Math.hypot(x, y);
  if (length <= deadzone) return [0, 0];
  const scale = Math.min(1, (length - deadzone) / (1 - deadzone)) ** curve / length;
  return [x * scale, y * scale];
}

/**
 * What the player is doing on a pad: move and look from -1 to 1 (right, forward and up are positive) and the held actions.
 * The look stick follows the response curve, the move stick stays linear.
 */
export function readPad(pad, layout, { deadzone, curve, invertY }) {
  const [moveX, moveY] = stick(tilt(pad, layout.moveX), tilt(pad, layout.moveY), deadzone, 1);
  const [lookX, lookY] = stick(tilt(pad, layout.lookX), tilt(pad, layout.lookY), deadzone, CURVES[curve] ?? 1);
  const held = {};
  for (const [action] of BUTTON_ACTIONS) held[action] = down(pad, layout[action]);
  return { moveX, moveY, lookX, lookY: invertY ? -lookY : lookY, held };
}

/** State of a pad at the moment the player is asked to press something. */
export const snapshot = (pad) => ({ buttons: pad.buttons.map((button) => button.pressed), axes: [...pad.axes] });
/**
 * The binding for what the player did since the snapshot: a newly pressed button, or an axis pushed well away from where it was.
 * Stick directions only accept an axis. Returns null while nothing happened; the snapshot forgets buttons once they are released.
 */
export function detectBinding(pad, start, action) {
  const wantsStick = STICKS.has(action);
  if (!wantsStick) {
    for (let i = 0; i < pad.buttons.length; i++) {
      if (pad.buttons[i].pressed && !start.buttons[i]) return { b: i };
      if (!pad.buttons[i].pressed) start.buttons[i] = false;
    }
  }
  let best = null, most = wantsStick ? 0.6 : 0.7;
  for (let i = 0; i < pad.axes.length; i++) {
    const moved = pad.axes[i] - (start.axes[i] ?? 0);
    if (Math.abs(moved) > most) { most = Math.abs(moved); best = wantsStick ? { a: i, s: Math.sign(moved) } : { a: i, s: Math.sign(moved), r: Math.round((start.axes[i] ?? 0) * 100) / 100 }; }
  }
  return best;
}

/**
 * Hands the connected pads out to the players. list(): every connected pad.
 * A pad never plays for two. A player on 'auto' keeps the pad they have until somebody presses a button on a spare one: then
 * the pads used last play, so picking up another controller is enough to switch.
 */
export function createPadManager(list) {
  const pressed = new Map(), used = new Map();
  let presses = 0, held = [], before = '';
  return {
    list,
    /** devices: the device setting of every player, 'keyboard' for those who want no pad or do not play. Returns the pad of each, or null. */
    assign(devices) {
      const pads = list(), given = devices.map(() => null);
      for (const pad of pads) {
        const key = padKey(pad), now = pad.buttons.some((button) => button.pressed);
        if (now && !pressed.get(key)) used.set(key, ++presses);
        pressed.set(key, now);
      }
      const free = () => pads.filter((pad) => !given.includes(pad));
      const recent = () => free().sort((a, b) => (used.get(padKey(b)) ?? 0) - (used.get(padKey(a)) ?? 0));
      const waiting = (auto) => devices.flatMap((device, i) => !given[i] && device !== 'keyboard' && (device === 'auto') === auto ? [i] : []);
      for (const i of waiting(false)) given[i] = free().find((pad) => padKey(pad) === devices[i]) ?? null;
      // The same controller in another port, unless it is the twin the partner is holding.
      for (const i of waiting(false)) given[i] = free().find((pad) => pad.id === devices[i].replace(/^\d+:/, '') && !held.some((key, other) => other !== i && key === padKey(pad))) ?? null;

      // Those without keys of their own come first: a pad short, everybody can still play.
      const automatic = waiting(true).sort((a, b) => Number(b >= KEYBOARD_PLAYERS) - Number(a >= KEYBOARD_PLAYERS));
      const playing = recent().slice(0, automatic.length), changed = devices.join('|') !== before;
      // Too few for everyone: whoever comes first gets one when the settings change, afterwards nobody loses theirs.
      const keep = changed && playing.length < automatic.length ? [] : held;
      for (const i of automatic) given[i] = playing.find((pad) => padKey(pad) === keep[i]) ?? null;
      for (const i of automatic) given[i] ??= pads.find((pad) => playing.includes(pad) && !given.includes(pad)) ?? null;
      // A chosen controller that is not there is replaced by one that is left over.
      for (const i of waiting(false)) given[i] = free().find((pad) => padKey(pad) === held[i]) ?? recent()[0] ?? null;

      before = devices.join('|'); held = given.map((pad) => pad && padKey(pad));
      return given;
    },
  };
}
