import test from 'node:test';
import assert from 'node:assert/strict';
import { PAD_DEFAULTS, bindingsFor, bindingLabel, cleanPadSettings, cleanPlayers, createPadManager, defaultBindings, detectBinding, padKey, readPad, rebind, snapshot } from '../src/gamepads.js';
import { createGameCubePads, parseGameCube } from '../src/gamecube.js';
import { aimAssist } from '../src/aimAssist.js';

const pad = (overrides = {}) => ({
  id: 'Xbox 360 Controller (XInput STANDARD GAMEPAD)', index: 0, mapping: 'standard', connected: true,
  axes: [0, 0, 0, 0], buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })), ...overrides,
});
const press = (target, ...buttons) => { for (const index of buttons) target.buttons[index] = { pressed: true, value: 1 }; return target; };
const options = { ...PAD_DEFAULTS, deadzone: 0.2, curve: 'linear' };

test('sticks have a round dead zone, keep their direction and reach full deflection', () => {
  const xbox = pad(), layout = defaultBindings(xbox);
  xbox.axes = [0.1, -0.15, 0.19, 0];
  assert.deepEqual(readPad(xbox, layout, options), { moveX: 0, moveY: 0, lookX: 0, lookY: 0, held: { fire: false, aim: false, jump: false, sprint: false, reload: false, switch: false, interact: false } });
  xbox.axes = [0.6, -0.6, 1, 0];
  const state = readPad(xbox, layout, options);
  assert.ok(Math.abs(state.moveX - state.moveY) < 1e-9 && state.moveX > 0.5 && state.moveX < 0.6, 'diagonal stays diagonal; up on the stick is forward');
  assert.equal(state.lookX, 1);
  xbox.axes = [0, 0, 0.6, 0.6];
  const fine = readPad(xbox, layout, { ...options, curve: 'fine', invertY: true });
  assert.ok(fine.lookX < readPad(xbox, layout, options).lookX, 'a steeper curve turns slower at half deflection');
  assert.ok(fine.lookY > 0, 'stick down looks up when inverted');
});

test('buttons can be reassigned, a taken one swaps, and every kind of controller keeps its own layout', () => {
  const xbox = press(pad(), 5), settings = cleanPadSettings();
  const start = snapshot(pad());
  assert.deepEqual(detectBinding(xbox, start, 'fire'), { b: 5 });
  assert.equal(detectBinding(xbox, start, 'lookX'), null, 'a stick direction needs an axis');
  const held = snapshot(xbox);
  assert.equal(detectBinding(xbox, held, 'fire'), null, 'a button that was already down does not count');
  // Jump onto the fire trigger: fire moves to where jump was.
  settings.bindings.standard = rebind(bindingsFor(xbox, settings), 'jump', { b: 7 });
  const layout = bindingsFor(xbox, settings);
  assert.deepEqual([layout.jump, layout.fire], [{ b: 7 }, { b: 0 }]);
  assert.equal(readPad(press(pad(), 7), layout, options).held.jump, true);
  assert.equal(bindingLabel(xbox, layout.fire), 'A');
  assert.equal(bindingLabel(pad({ id: 'Wireless Controller (STANDARD GAMEPAD Vendor: 054c Product: 09cc)' }), layout.fire), '✕');
  const [cube] = createGameCubePads();
  assert.deepEqual(bindingsFor(cube, settings).jump, { b: 0 }, 'the GameCube layout is untouched');
  // A trigger that reports as an axis resting at -1 (DirectInput pads) works as a button.
  const old = pad({ id: 'USB Gamepad (Vendor: 0079 Product: 0011)', mapping: '', axes: [0, 0, 0, -1, -1, 0], buttons: Array.from({ length: 12 }, () => ({ pressed: false, value: 0 })) });
  const rest = snapshot(old);
  old.axes[4] = 0.9;
  const trigger = detectBinding(old, rest, 'fire');
  assert.deepEqual(trigger, { a: 4, s: 1, r: -1 });
  assert.equal(readPad(old, { ...defaultBindings(old), fire: trigger }, options).held.fire, true);
  old.axes[4] = -1;
  assert.equal(readPad(old, { ...defaultBindings(old), fire: trigger }, options).held.fire, false);
});

test('stored controller settings are checked before use', () => {
  const clean = cleanPadSettings({ horizontal: 99, deadzone: 'x', curve: 'nope', assist: 'strong', invertY: 1, bindings: { standard: { fire: { b: 3 }, jump: { b: -1 }, lookX: { b: 2 }, moveX: { a: 1, s: -1 } }, broken: 'x' } });
  assert.equal(clean.horizontal, 3);
  assert.equal(clean.deadzone, PAD_DEFAULTS.deadzone);
  assert.deepEqual([clean.curve, clean.assist, clean.invertY], [PAD_DEFAULTS.curve, 'strong', false]);
  assert.deepEqual(clean.bindings, { standard: { fire: { b: 3 }, moveX: { a: 1, s: -1 } }, broken: {} });
});

test('settings from before player one could use a controller are carried over', () => {
  const [first, second] = cleanPlayers({ sensitivity: 1.4, pad: { device: '0:Pad', horizontal: 2, bindings: { standard: { fire: { b: 5 } } } } });
  assert.deepEqual([first.device, first.look, first.horizontal, first.bindings], ['keyboard', 1.4, 1, {}]);
  assert.deepEqual([second.device, second.look, second.horizontal, second.bindings], ['0:Pad', 1.4, 2, { standard: { fire: { b: 5 } } }]);
  const [, , third, fourth] = cleanPlayers({ players: [first, second] });
  assert.deepEqual([third, fourth], [cleanPadSettings(), cleanPadSettings()], 'players three and four are new');
  assert.deepEqual(cleanPlayers(JSON.parse(JSON.stringify({ players: [second, first, fourth, third] }))), [second, first, fourth, third], 'what is stored now comes back unchanged');
  assert.deepEqual(cleanPlayers().map(({ device }) => device), ['keyboard', 'auto', 'auto', 'auto']);
  assert.equal(cleanPlayers({ players: [first, second, { device: 'keyboard' }] })[2].device, 'auto', 'there are no keys for a third player');
});

const tap = (manager, target, devices) => { press(target, 0); const result = manager.assign(devices); target.buttons[0] = { pressed: false, value: 0 }; manager.assign(devices); return result; };

test('one automatic player follows the controller used last; a chosen controller stays', () => {
  const first = pad(), second = pad({ id: 'Wireless Controller (STANDARD GAMEPAD Vendor: 054c Product: 09cc)', index: 1 });
  let connected = [first, second];
  const manager = createPadManager(() => connected);
  assert.deepEqual(manager.assign(['keyboard', 'auto']), [null, first]);
  assert.deepEqual(tap(manager, second, ['keyboard', 'auto']), [null, second]);
  assert.deepEqual(manager.assign(['keyboard', 'auto']), [null, second], 'letting go does not hand it back');
  assert.deepEqual(manager.assign(['keyboard', padKey(first)]), [null, first]);
  connected = [second];
  assert.deepEqual(manager.assign(['keyboard', padKey(first)]), [null, second], 'falls back when the chosen one is unplugged');
  connected = [];
  assert.deepEqual(manager.assign(['keyboard', 'auto']), [null, null]);
});

test('two players on controllers never share one and keep theirs', () => {
  const first = pad(), second = pad({ index: 1 }), third = pad({ index: 2 }), both = ['auto', 'auto'];
  let connected = [first];
  const manager = createPadManager(() => connected);
  assert.deepEqual(manager.assign(['keyboard', 'auto']), [null, first]);
  assert.deepEqual(manager.assign(both), [first, null], 'the only controller goes to player one, who asked for it');
  connected = [first, second];
  assert.deepEqual(manager.assign(both), [first, second]);
  assert.deepEqual(tap(manager, second, both), [first, second], 'pressing buttons does not swap anybody');
  assert.deepEqual(tap(manager, first, both), [first, second]);
  connected = [second];
  assert.deepEqual(manager.assign(both), [null, second], 'a dead battery does not cost the partner theirs');
  connected = [first, second, third];
  assert.deepEqual(manager.assign(both), [first, second]);
  assert.deepEqual(tap(manager, third, both), [first, third], 'a spare one replaces the one used longest ago');
});

test('with three or four players a controller short, those without keys get one first', () => {
  const [a, b, c, d] = [0, 1, 2, 3].map((index) => pad({ index }));
  let connected = [a];
  const manager = createPadManager(() => connected), three = ['keyboard', 'auto', 'auto', 'keyboard'], four = ['keyboard', 'auto', 'auto', 'auto'];
  assert.deepEqual(manager.assign(['keyboard', 'auto', 'keyboard', 'keyboard']), [null, a, null, null]);
  assert.deepEqual(manager.assign(three), [null, null, a, null], 'player two still has the arrow keys');
  connected = [a, b];
  assert.deepEqual(manager.assign(three), [null, b, a, null], 'nobody is moved when another one is plugged in');
  assert.deepEqual(manager.assign(four), [null, null, a, b]);
  connected = [a, b, c, d];
  assert.deepEqual(manager.assign(four), [null, c, a, b]);
  const all = manager.assign(['auto', 'auto', 'auto', 'auto']);
  assert.deepEqual(new Set(all), new Set(connected), 'four controllers, four players');
  assert.deepEqual(all.slice(1), [c, a, b], 'and nobody else had to change');
});

test('a chosen controller beats automatic mode, even between two of the same kind', () => {
  const first = pad(), second = pad({ index: 1 });
  let connected = [first, second];
  const manager = createPadManager(() => connected), devices = [padKey(second), 'auto'];
  assert.deepEqual(manager.assign(['auto', 'auto']), [first, second]);
  assert.deepEqual(manager.assign(devices), [second, first]);
  connected = [first];
  assert.deepEqual(manager.assign(devices), [null, first], 'unplugged: the partner keeps the twin');
  connected = [first, second];
  assert.deepEqual(manager.assign(devices), [second, first]);
  assert.deepEqual(createPadManager(() => [first]).assign([padKey(second), 'keyboard']), [first, null], 'the same controller in another port');
});

test('GameCube adapter reports become pads', () => {
  const pads = createGameCubePads(), report = new Uint8Array(37);
  // Captured from a real adapter: a wired controller at rest in port 1, nothing in the others.
  report.set([0x21, 0x14, 0x00, 0x00, 0x7a, 0x87, 0x79, 0x7c, 0x1b, 0x19, 0x04]);
  for (const at of [19, 28]) report[at] = 0x04;
  parseGameCube(report, pads);
  assert.deepEqual(pads.map(({ connected }) => connected), [true, false, false, false]);
  assert.deepEqual(pads[0].axes, [0, 0, 0, 0, 0, 0]);
  assert.ok(pads[0].powered);
  // A + Z held, stick pushed right and up, C-stick down, R trigger squeezed.
  report.set([0x14, 0x01, 0x02, 0x7a + 96, 0x87 + 48, 0x79, 0x7c - 44, 0x1b, 0x19 + 140], 1);
  parseGameCube(report, pads);
  const [cube] = pads, state = readPad(cube, defaultBindings(cube), options);
  assert.deepEqual(cube.buttons.map(({ pressed }) => pressed), [true, false, false, false, true, false, false, false, false, false, false, false]);
  assert.deepEqual(cube.axes, [1, -0.5, 0, 0.5, 0, 1]);
  assert.ok(state.moveX > 0.8 && state.moveY > 0.3 && state.lookY < 0, 'right and forward, looking down');
  assert.deepEqual([state.held.fire, state.held.jump, state.held.sprint, state.held.aim], [true, true, true, false]);
  report[1] = 0x04;
  parseGameCube(report, pads);
  assert.equal(cube.connected, false);
});

test('aim assist slows and pulls towards the infected near the crosshair, and nothing else', () => {
  const aim = { x: 0, y: 1.6, z: 0, yaw: 0, pitch: 0 }; // looking along -z
  const body = (x, z, ref = 'zombie') => ({ ref, low: { x, y: 0.6, z }, high: { x, y: 1.7, z } });
  const near = aimAssist(aim, [body(0.6, -10)], 'light', 1 / 60, true);
  assert.equal(near.target, 'zombie');
  assert.ok(near.slow < 1 && near.slow > 0.6);
  assert.ok(near.yaw < 0 && near.yaw > -0.02, 'turns right, towards it, by a small step');
  assert.ok(Math.abs(near.pitch) < 1e-6, 'already level with the body');
  assert.deepEqual(aimAssist(aim, [body(4, -10)], 'light', 1 / 60, true), { slow: 1, yaw: 0, pitch: 0, target: null }, 'too far off the crosshair');
  assert.deepEqual(aimAssist(aim, [body(0.6, 10)], 'light', 1 / 60, true).target, null, 'behind the player');
  assert.equal(aimAssist(aim, [body(0.6, -10)], 'off', 1 / 60, true).slow, 1);
  const resting = aimAssist(aim, [body(0.6, -10)], 'light', 1 / 60, false);
  assert.deepEqual([resting.yaw, resting.pitch], [0, 0], 'a controller nobody touches is not turned');
  const centred = aimAssist(aim, [body(0, -10)], 'strong', 1 / 60, true);
  assert.deepEqual([centred.yaw, centred.pitch, centred.slow], [0, 0, 0.5], 'on target: only slowed');
  // Never past the target, however long the frame.
  const slowFrame = aimAssist(aim, [body(0.6, -10)], 'strong', 5, true);
  assert.ok(Math.abs(slowFrame.yaw - -Math.atan2(0.6, 10)) < 1e-9);
  const hidden = aimAssist(aim, [body(0.3, -10, 'behind wall'), body(-0.9, -12, 'in the open')], 'light', 1 / 60, true, (ref) => ref === 'in the open');
  assert.equal(hidden.target, 'in the open');
  assert.ok(hidden.yaw > 0);
});
