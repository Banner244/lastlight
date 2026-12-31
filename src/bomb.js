import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';

// The burster's explosive vest. Nothing is placed by eye: every strap, block and wire is laid onto the body by measuring
// its surface in the bind pose, and is skinned with the weights found there, so it bends with the torso.

const TORSO = /^(spine|pelvis|clavicle|neck)/;
const Y_AXIS = new THREE.Vector3(0, 1, 0);

function texture(width, height, draw) {
  const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
  draw(canvas.getContext('2d'), width, height);
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace; map.wrapS = map.wrapT = THREE.RepeatWrapping; map.anisotropy = 8;
  return map;
}
function speckle(g, width, height, count, tones) {
  for (let i = 0; i < count; i++) {
    g.fillStyle = tones[i % tones.length];
    g.fillRect(Math.random() * width, Math.random() * height, 1 + Math.random() * 3, 1 + Math.random() * 2);
  }
}

let materials;
function vestMaterials() {
  if (materials) return materials;
  // Nylon with rows of webbing loops, one repeat = 10 cm.
  const nylon = texture(256, 256, (g, w, h) => {
    g.fillStyle = '#4b4a38'; g.fillRect(0, 0, w, h);
    for (let y = 0; y < h; y += 3) { g.fillStyle = y % 6 ? 'rgba(0,0,0,.13)' : 'rgba(255,255,255,.045)'; g.fillRect(0, y, w, 1.5); }
    for (let row = 0; row < 2; row++) {
      const y = row * 128 + 34;
      g.fillStyle = 'rgba(0,0,0,.5)'; g.fillRect(0, y - 3, w, 70);
      g.fillStyle = '#5d5b45'; g.fillRect(0, y, w, 62);
      for (let x = 0; x < w; x += 3) { g.fillStyle = 'rgba(0,0,0,.12)'; g.fillRect(x, y, 1, 62); }
      for (let x = 0; x < w; x += 97) { g.fillStyle = 'rgba(20,20,12,.75)'; for (let k = 0; k < 9; k++) g.fillRect(x + (k % 2) * 4, y + 3 + k * 6.5, 6, 3); }
    }
    speckle(g, w, h, 500, ['rgba(28,20,12,.35)', 'rgba(120,108,80,.16)', 'rgba(60,10,6,.25)']);
  });
  // A wrapped block of plastic explosive: greasy film, printed lot data, big stencil.
  const block = texture(192, 512, (g, w, h) => {
    const base = g.createLinearGradient(0, 0, w, h); base.addColorStop(0, '#c0b48a'); base.addColorStop(.5, '#ab9e74'); base.addColorStop(1, '#978a62');
    g.fillStyle = base; g.fillRect(0, 0, w, h);
    for (let i = 0; i < 70; i++) {
      const x = Math.random() * w, y = Math.random() * h;
      g.strokeStyle = i % 2 ? 'rgba(255,250,222,.24)' : 'rgba(62,52,28,.24)'; g.lineWidth = 1 + Math.random() * 2;
      g.beginPath(); g.moveTo(x, y); g.quadraticCurveTo(x + 24, y + 12 - Math.random() * 24, x + 30 + Math.random() * 40, y + Math.random() * 40 - 20); g.stroke();
    }
    g.fillStyle = 'rgba(26,24,16,.92)'; g.textAlign = 'center';
    g.save(); g.translate(w / 2 + 6, h / 2); g.rotate(-Math.PI / 2);
    g.font = '900 104px Arial'; g.fillText('C-4', 0, 24);
    g.font = 'bold 25px Arial'; g.fillText('CHARGE  DEMOLITION  M112', 0, -62); g.fillText('1.25 LB   COMP C4   LOT 09-B', 0, 66);
    g.restore();
    for (const y of [16, h - 44]) for (let x = -20; x < w; x += 34) {
      g.fillStyle = '#c99b1d'; g.fillRect(x, y, 34, 28);
      g.fillStyle = '#1c1a14'; g.beginPath(); g.moveTo(x, y + 28); g.lineTo(x + 14, y); g.lineTo(x + 31, y); g.lineTo(x + 17, y + 28); g.fill();
    }
    speckle(g, w, h, 420, ['rgba(40,28,14,.4)', 'rgba(82,14,8,.32)', 'rgba(255,248,220,.18)']);
  });
  const tape = texture(256, 64, (g, w, h) => {
    g.fillStyle = '#8b8d8e'; g.fillRect(0, 0, w, h);
    for (let x = 0; x < w; x += 4) { g.fillStyle = 'rgba(255,255,255,.07)'; g.fillRect(x, 0, 1, h); }
    for (let i = 0; i < 26; i++) { g.strokeStyle = i % 2 ? 'rgba(255,255,255,.3)' : 'rgba(20,22,24,.35)'; const x = Math.random() * w; g.beginPath(); g.moveTo(x, 0); g.lineTo(x + Math.random() * 26 - 13, h); g.stroke(); }
    speckle(g, w, h, 160, ['rgba(30,24,18,.45)', 'rgba(70,12,8,.35)']);
  });
  const screen = texture(256, 128, (g, w, h) => {
    g.fillStyle = '#120302'; g.fillRect(0, 0, w, h);
    const segments = { 0: 'abcdef', 7: 'abc', 3: 'abcdg' }, size = 34, long = 38;
    const draw = (digit, x) => {
      for (const [name, dx, dy, vertical] of [['a', 0, 0], ['g', 0, long], ['d', 0, long * 2], ['f', -4, 4, 1], ['b', size, 4, 1], ['e', -4, long + 4, 1], ['c', size, long + 4, 1]]) {
        g.fillStyle = segments[digit].includes(name) ? '#ff3020' : 'rgba(255,48,32,.08)';
        if (vertical) g.fillRect(x + dx, 22 + dy, 7, long - 6); else g.fillRect(x + 4 + dx, 18 + dy, size - 6, 7);
      }
    };
    [0, 0, 0, 7].forEach((digit, i) => draw(digit, 20 + i * 54 + (i > 1 ? 14 : 0)));
    g.fillStyle = '#ff3020'; g.fillRect(125, 42, 7, 7); g.fillRect(125, 76, 7, 7);
  });
  materials = {
    nylon: new THREE.MeshStandardMaterial({ map: nylon, roughness: .92, side: THREE.DoubleSide }),
    block: new THREE.MeshStandardMaterial({ map: block, roughness: .46 }),
    tape: new THREE.MeshStandardMaterial({ map: tape, roughness: .36, metalness: .35, side: THREE.DoubleSide }),
    parts: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .42, metalness: .12 }),
    screen: new THREE.MeshStandardMaterial({ map: screen, emissiveMap: screen, emissive: '#ffffff', emissiveIntensity: 1.7, roughness: .2 }),
  };
  return materials;
}

/** Measures the torso of a character model in its bind pose. */
function createTailor({ gltf, bindPosition }) {
  const triangles = [];
  let skeleton;
  gltf.scene.traverse((object) => {
    if (!object.isSkinnedMesh || !object.name.includes('LOD0')) return;
    skeleton ??= object.skeleton;
    const { position, skinIndex, skinWeight } = object.geometry.attributes, { index } = object.geometry, { bones } = object.skeleton;
    const joint = bones.map((bone) => skeleton.bones.findIndex(({ name }) => name === bone.name));
    const vertices = Array.from({ length: position.count }, (_, i) => {
      const skin = [0, 1, 2, 3].map((k) => [joint[skinIndex.getComponent(i, k)], skinWeight.getComponent(i, k)]);
      const torso = skin.reduce((sum, [bone, weight]) => sum + (TORSO.test(skeleton.bones[bone]?.name ?? '') ? weight : 0), 0) > .55;
      return { at: new THREE.Vector3().fromBufferAttribute(position, i), skin, torso };
    });
    for (let i = 0; i < index.count; i += 3) {
      const corners = [0, 1, 2].map((k) => vertices[index.getX(i + k)]);
      if (corners.every(({ torso }) => torso)) triangles.push(corners);
    }
  });
  const ray = new THREE.Ray(), target = new THREE.Vector3();
  /** First point of the body seen from `reach` metres out along `direction`, looking back at `origin`. */
  function touch(origin, direction, reach = .6) {
    ray.origin.copy(origin).addScaledVector(direction, reach); ray.direction.copy(direction).negate();
    let best = null, distance = reach;
    for (const corners of triangles) {
      const hit = ray.intersectTriangle(corners[0].at, corners[1].at, corners[2].at, false, target);
      if (!hit) continue;
      const d = hit.distanceTo(ray.origin);
      if (d < distance) { distance = d; best = { corners, at: hit.clone() }; }
    }
    if (!best) return { radius: 0, skin: null };
    const nearest = best.corners.reduce((a, b) => (a.at.distanceToSquared(best.at) < b.at.distanceToSquared(best.at) ? a : b));
    return { radius: reach - distance, skin: nearest.skin };
  }
  /** Taut outline of a body section: a strap spans hollows instead of following them. u, v span the plane of the section. */
  function section(origin, u, v, steps = 48) {
    const samples = Array.from({ length: steps }, (_, i) => {
      const a = i / steps * Math.PI * 2, direction = u.clone().multiplyScalar(Math.cos(a)).addScaledVector(v, Math.sin(a));
      return { a, ...touch(origin, direction) };
    });
    const skinned = samples.filter(({ skin }) => skin);
    const points = skinned.map(({ a, radius }) => [Math.cos(a) * radius, Math.sin(a) * radius]).sort((p, q) => p[0] - q[0] || p[1] - q[1]);
    const turn = (o, p, q) => (p[0] - o[0]) * (q[1] - o[1]) - (p[1] - o[1]) * (q[0] - o[0]);
    const chain = (list) => { const hull = []; for (const p of list) { while (hull.length > 1 && turn(hull.at(-2), hull.at(-1), p) <= 0) hull.pop(); hull.push(p); } hull.pop(); return hull; };
    const hull = [...chain(points), ...chain([...points].reverse())];
    /** Point on the outline at an angle, `out` metres off the body, with the skin weights found there. */
    return (a, out = 0) => {
      const cos = Math.cos(a), sin = Math.sin(a);
      let radius = 0;
      for (let i = 0; i < hull.length; i++) {
        const [px, py] = hull[i], [qx, qy] = hull[(i + 1) % hull.length], ex = qx - px, ey = qy - py, det = cos * ey - sin * ex;
        if (Math.abs(det) < 1e-9) continue;
        const t = (px * ey - py * ex) / det, s = (px * sin - py * cos) / det;
        if (t > 0 && s >= -1e-6 && s <= 1 + 1e-6) radius = Math.max(radius, t);
      }
      const near = skinned.reduce((best, sample) => (Math.cos(sample.a - a) > Math.cos(best.a - a) ? sample : best));
      return { at: origin.clone().addScaledVector(u, cos * (radius + out)).addScaledVector(v, sin * (radius + out)), skin: near.skin };
    };
  }
  return { section, bindPosition, get skeleton() { return skeleton; } };
}

function build(kind) {
  const tailor = createTailor(kind), layers = { nylon: [], block: [], tape: [], parts: [], screen: [] };
  const X = new THREE.Vector3(1, 0, 0), Z = new THREE.Vector3(0, 0, 1);
  const chest = tailor.bindPosition('spine_03'), waist = tailor.bindPosition('spine_01');
  function push(layer, geometry, skinAt, color) {
    const flat = geometry.index ? geometry.toNonIndexed() : geometry, { count } = flat.attributes.position;
    const index = new Uint16Array(count * 4), weight = new Float32Array(count * 4);
    for (let i = 0; i < count; i++) {
      const skin = typeof skinAt === 'function' ? skinAt(i) : skinAt;
      skin.forEach(([bone, share], k) => { index[i * 4 + k] = bone; weight[i * 4 + k] = share; });
    }
    flat.setAttribute('skinIndex', new THREE.BufferAttribute(index, 4)); flat.setAttribute('skinWeight', new THREE.BufferAttribute(weight, 4));
    if (layer === 'parts') {
      const tint = new THREE.Color(color), colors = new Float32Array(count * 3);
      for (let i = 0; i < count; i++) tint.toArray(colors, i * 3);
      flat.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    }
    if (!flat.attributes.normal) flat.computeVertexNormals();
    layers[layer].push(flat);
  }
  // A band of cloth along a path of { at, skin, out } samples; `across` is its width direction. Edges are turned in so it has thickness.
  function band(layer, path, across, width, tile, thickness = .004) {
    const positions = [], uvs = [], skins = [];
    let run = 0;
    const rows = [[-.5, -thickness], [-.5, 0], [.5, 0], [.5, -thickness]];
    for (let i = 0; i + 1 < path.length; i++) {
      const a = path[i], b = path[i + 1], length = a.at.distanceTo(b.at);
      for (let r = 0; r < 3; r++) {
        const corner = (sample, [side, inner]) => sample.at.clone().addScaledVector(across, side * width).addScaledVector(sample.normal, inner);
        const quad = [[a, rows[r], run], [b, rows[r], run + length], [b, rows[r + 1], run + length], [a, rows[r + 1], run]];
        for (const k of [0, 1, 2, 0, 2, 3]) {
          const [sample, row, along] = quad[k];
          positions.push(...corner(sample, row).toArray()); uvs.push(along / tile, (row[0] + .5) * width / tile); skins.push(sample.skin);
        }
      }
      run += length;
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3)); geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geometry.computeVertexNormals();
    push(layer, geometry, (i) => skins[i]);
  }
  // Angles around the body: 0 = front (+Z), growing towards the figure's left (+X).
  const ring = (y) => { const outline = tailor.section(new THREE.Vector3(0, y, waist.z + .01), Z, X); return (a, out) => ({ ...outline(a, out), normal: new THREE.Vector3(Math.sin(a), 0, Math.cos(a)) }); };
  const low = waist.y + .085, high = chest.y + .055, middle = (low + high) / 2, height = .165;

  // Carrier: a wide belt of webbing all around the ribs.
  const levels = 7, turns = 44, outlines = Array.from({ length: levels }, (_, i) => ring(THREE.MathUtils.lerp(low - .012, high + .012, i / (levels - 1))));
  {
    const positions = [], uvs = [], skins = [];
    for (let i = 0; i < levels - 1; i++) for (let k = 0; k < turns; k++) {
      const corners = [[i, k], [i, k + 1], [i + 1, k + 1], [i + 1, k]].map(([r, c]) => ({ ...outlines[r](c / turns * Math.PI * 2, r === 0 || r === levels - 1 ? .006 : .012), u: c / turns * 10, v: r / (levels - 1) * (high - low) / .1 }));
      for (const c of [0, 1, 2, 0, 2, 3]) { positions.push(...corners[c].at.toArray()); uvs.push(corners[c].u, corners[c].v); skins.push(corners[c].skin); }
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3)); geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geometry.computeVertexNormals(); push('nylon', geometry, (i) => skins[i]);
  }
  // Shoulder straps, front to back over each side of the neck.
  for (const side of [-1, 1]) {
    const origin = new THREE.Vector3(side * .092, chest.y - .06, waist.z + .01), over = tailor.section(origin, Z, Y_AXIS, 60), path = [];
    for (let i = 0; i <= 30; i++) {
      const a = THREE.MathUtils.lerp(-.12, Math.PI + .12, i / 30);
      path.push({ ...over(a, .011), normal: Z.clone().multiplyScalar(Math.cos(a)).addScaledVector(Y_AXIS, Math.sin(a)) });
    }
    band('nylon', path, X, .046, .1);
  }

  // Blocks of explosive side by side, each lying flat against the ribs under it.
  const body = ring(middle), depth = .036, blocks = [];
  const place = new THREE.Matrix4(), basis = new THREE.Matrix4();
  const frame = (spot, tilt = 0) => basis.makeBasis(new THREE.Vector3().crossVectors(Y_AXIS, spot.normal), Y_AXIS, spot.normal).multiply(new THREE.Matrix4().makeRotationZ(tilt)).setPosition(spot.at);
  const wobble = [.03, -.02, .015, -.035, .02, -.015, .03, -.02, .02];
  [-1.12, -.67, -.225, .225, .67, 1.12, Math.PI - .5, Math.PI, Math.PI + .5].forEach((a, i) => {
    const spot = body(a, .013 + depth / 2), geometry = new RoundedBoxGeometry(.056, height, depth, 3, .007);
    const { normal, uv } = geometry.attributes, { position } = geometry.attributes;
    for (let k = 0; k < uv.count; k++) uv.setXY(k, normal.getZ(k) > .6 ? position.getX(k) / .056 + .5 : .04, position.getY(k) / height + .5);
    geometry.applyMatrix4(place.copy(frame(spot, wobble[i])));
    push('block', geometry, spot.skin);
    blocks.push({ a, spot, matrix: place.clone() });
  });
  // Tape wound around everything.
  for (const [offset, width] of [[-.045, .026], [.044, .03]]) {
    const outline = ring(middle + offset), path = [];
    for (let i = 0; i <= 72; i++) {
      const a = i / 72 * Math.PI * 2, over = Math.min(...blocks.map((block) => Math.abs(Math.atan2(Math.sin(a - block.a), Math.cos(a - block.a)))));
      path.push(outline(a, THREE.MathUtils.lerp(.015 + depth, .02, THREE.MathUtils.smoothstep(over, .22, .42)) + .0015));
    }
    band('tape', path, Y_AXIS, width, .09, .001);
  }

  // The trigger: a scratched plastic case with a running display, a bare circuit board and a battery, taped to the sternum.
  const board = ring(high + .035)(0, .022), device = frame(board).clone();
  const piece = (geometry, color, x, y, z, layer = 'parts', turn = null) => {
    if (turn) geometry.applyMatrix4(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(...turn)));
    push(layer, geometry.translate(x, y, z).applyMatrix4(device), board.skin, color);
  };
  piece(new RoundedBoxGeometry(.098, .062, .026, 2, .004), '#17191a', 0, 0, 0);
  piece(new RoundedBoxGeometry(.06, .031, .004, 1, .001), '#050505', -.012, .008, .0135);
  piece(new THREE.PlaneGeometry(.054, .025), null, -.012, .008, .0158, 'screen');
  for (let i = 0; i < 3; i++) piece(new THREE.CylinderGeometry(.0042, .0042, .005, 12), i ? '#7d7f80' : '#a3231a', -.032 + i * .018, -.02, .0145, 'parts', [Math.PI / 2, 0, 0]);
  piece(new THREE.BoxGeometry(.05, .034, .003), '#1d5a35', .078, .002, .002, 'parts', [0, 0, -.14]);
  for (const [x, y, w, h] of [[.068, .008, .014, .012], [.086, .004, .009, .016], [.074, -.008, .018, .005]]) piece(new THREE.BoxGeometry(w, h, .005), '#111213', x, y, .0055, 'parts', [0, 0, -.14]);
  for (let i = 0; i < 5; i++) piece(new THREE.CylinderGeometry(.0017, .0017, .008, 6), '#c9b07a', .062 + i * .007, .0135 - i * .001, .006, 'parts', [Math.PI / 2, 0, 0]);
  piece(new RoundedBoxGeometry(.027, .046, .018, 1, .002), '#22262b', -.071, .002, .002, 'parts', [0, 0, .1]);
  piece(new THREE.BoxGeometry(.0275, .014, .0185), '#b8722c', -.0726, .0185, .002, 'parts', [0, 0, .1]);
  for (const x of [-.034, .034]) {
    const strip = new THREE.PlaneGeometry(.02, .1); strip.translate(x, .004, .0142); piece(strip, null, 0, 0, 0, 'tape');
  }
  const lampAt = new THREE.Vector3(.036, .012, .0165);
  piece(new THREE.CylinderGeometry(.0058, .0064, .004, 14), '#565a5c', lampAt.x, lampAt.y, .0145, 'parts', [Math.PI / 2, 0, 0]);

  // Every block gets a detonator with its own pair of wires looping up to the trigger.
  const colors = ['#b3231c', '#d3a51f', '#24539c', '#c9c6bb', '#2f8a48', '#b3231c'];
  blocks.slice(0, 6).forEach(({ matrix, spot }, i) => {
    const top = (x, y, z) => new THREE.Vector3(x, y, z).applyMatrix4(matrix), across = i - 2.5;
    push('parts', new THREE.CylinderGeometry(.0042, .0042, .036, 10).translate(0, height / 2 + .01, 0).applyMatrix4(matrix), spot.skin, '#b9bcbd');
    push('parts', new THREE.CylinderGeometry(.0052, .0052, .008, 10).translate(0, height / 2 + .024, 0).applyMatrix4(matrix), spot.skin, '#7e2a1c');
    const socket = new THREE.Vector3(across * .013, -.03, .006).applyMatrix4(device);
    for (const twin of [0, 1]) {
      const from = top(twin * .003 - .0015, height / 2 + .027, 0), loop = top(across * .004 + twin * .006, height / 2 + .05 + (i % 3) * .012, .016 + twin * .007 + (i % 2) * .008);
      const drop = loop.clone().lerp(socket, .55).add(new THREE.Vector3(0, -.018 - (i % 2) * .012, .022 + twin * .005));
      const curve = new THREE.CatmullRomCurve3([from, loop, drop, socket.clone().add(new THREE.Vector3(twin * .004, 0, .004)), socket]);
      push('parts', new THREE.TubeGeometry(curve, 22, .0019, 5, false), (k) => (k / (22 * 30) < .45 ? spot.skin : board.skin), twin ? '#1b1b1b' : colors[i]);
    }
  });
  // Det cord runs from block to block along the bottom.
  const cord = ring(low + .012), cordPath = [];
  for (let i = 0; i <= 26; i++) { const a = THREE.MathUtils.lerp(-1.3, 1.3, i / 26); cordPath.push(cord(a, .056 + Math.sin(i * 1.45) * .005)); }
  const cordCurve = new THREE.CatmullRomCurve3(cordPath.map(({ at }, i) => at.clone().add(new THREE.Vector3(0, Math.sin(i * 1.45) * .008, 0))));
  push('parts', new THREE.TubeGeometry(cordCurve, 78, .0032, 6, false), (k) => cordPath[Math.min(26, Math.floor(k / (78 * 36) * 27))].skin, '#a8481f');

  const names = Object.keys(layers), set = vestMaterials();
  const merged = names.map((name) => mergeGeometries(layers[name]));
  return { parts: merged.map((geometry, i) => ({ geometry, material: set[names[i]] })), lamp: lampAt.applyMatrix4(device), lampBone: board.skin.reduce((a, b) => (a[1] > b[1] ? a : b))[0], names: tailor.skeleton.bones.map(({ name }) => name) };
}

const glowTexture = () => texture(64, 64, (g) => {
  const glow = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  glow.addColorStop(0, 'rgba(255,200,190,1)'); glow.addColorStop(.12, 'rgba(255,70,40,.8)'); glow.addColorStop(.4, 'rgba(255,30,10,.18)'); glow.addColorStop(1, 'rgba(255,20,0,0)');
  g.fillStyle = glow; g.fillRect(0, 0, 64, 64);
});
let glowMap;
const cache = new WeakMap();

/** Straps the vest on a figure. Returns signal(phase, time), which drives the warning lamp. */
export function wearVest(kind, model) {
  if (!cache.has(kind)) cache.set(kind, build(kind));
  const vest = cache.get(kind);
  let host;
  model.traverse((object) => { if (object.isSkinnedMesh && !host) host = object; });
  // The clone's bones by name: its skeleton may list them in another order than the mesh the vest was measured on.
  const bones = vest.names.map((name) => host.skeleton.bones.find((bone) => bone.name === name)), inverses = vest.names.map((name) => kind.bind.get(name).clone().invert());
  const skeleton = new THREE.Skeleton(bones, inverses);
  for (const { geometry, material } of vest.parts) {
    const mesh = new THREE.SkinnedMesh(geometry, material);
    mesh.name = 'bomb-vest'; mesh.castShadow = mesh.receiveShadow = true;
    mesh.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, .8, 0), 2.1);
    host.parent.add(mesh); mesh.position.copy(host.position); mesh.quaternion.copy(host.quaternion); mesh.scale.copy(host.scale);
    mesh.bind(skeleton, host.bindMatrix);
  }
  glowMap ??= glowTexture();
  const led = new THREE.Mesh(new THREE.SphereGeometry(.0055, 10, 8), new THREE.MeshBasicMaterial({ color: '#ff2a18' }));
  const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowMap, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, fog: false }));
  const bone = bones[vest.lampBone];
  led.position.copy(vest.lamp).applyMatrix4(inverses[vest.lampBone]); led.name = 'bomb-lamp';
  glow.position.copy(led.position).add(new THREE.Vector3(0, 0, .02).transformDirection(inverses[vest.lampBone]).multiplyScalar(.02));
  bone.add(led, glow);
  return {
    signal(phase, time) {
      const rate = { idle: 1.1, lock: 3, charge: 6, fuse: 14 }[phase] ?? 1.1, on = (time * rate) % 1 < (phase === 'idle' ? .12 : .5);
      led.material.color.set(on ? '#ff4a30' : '#3a0805').multiplyScalar(on ? 4 : 1);
      glow.material.opacity = on ? 1 : .06; glow.scale.setScalar(phase === 'idle' ? .16 : phase === 'fuse' ? .5 : .34);
    },
  };
}
