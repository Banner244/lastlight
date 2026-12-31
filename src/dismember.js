import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

// Limbs come off by leaving their triangles out of the index buffer: vertex data and textures stay shared between
// all infected of a kind, and every combination of missing parts is built once and cached.
// Level 0 = intact, 1 = cut below the elbow/knee, 2 = cut through the upper arm/thigh.
export const LIMBS = Object.freeze({
  arm_l: { upper: 'upperarm_l', lower: 'lowerarm_l', end: 'hand_l', tip: 'middle_02_l', cuts: [0.42, 0.14], chain: /^(upperarm|lowerarm|hand|index|middle|ring|pinky|thumb)(_\d+)?_l$/ },
  arm_r: { upper: 'upperarm_r', lower: 'lowerarm_r', end: 'hand_r', tip: 'middle_02_r', cuts: [0.42, 0.14], chain: /^(upperarm|lowerarm|hand|index|middle|ring|pinky|thumb)(_\d+)?_r$/ },
  leg_l: { upper: 'thigh_l', lower: 'calf_l', end: 'foot_l', tip: 'foot_l', cuts: [0.52, 0.17], chain: /^(thigh|calf|foot|ball)_l$/ },
  leg_r: { upper: 'thigh_r', lower: 'calf_r', end: 'foot_r', tip: 'foot_r', cuts: [0.52, 0.17], chain: /^(thigh|calf|foot|ball)_r$/ },
});
export const LIMB_NAMES = Object.freeze(Object.keys(LIMBS));

const UP = new THREE.Vector3(0, 1, 0);
const hash = (x, y, z) => { const s = Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453; return s - Math.floor(s); };

const fleshMaterial = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.3, metalness: 0, side: THREE.DoubleSide });

/** Torn cross-section facing +Y: bulging muscle, a splintered bone and shreds around the rim. */
function stumpGeometry(radius, boneRadius, seed) {
  const rings = 6, segments = 18, positions = [], colors = [], indices = [];
  const flesh = new THREE.Color('#6d0f0b'), clot = new THREE.Color('#1f0403'), fat = new THREE.Color('#7a4a2a'), color = new THREE.Color();
  for (let ring = 0; ring <= rings; ring++) {
    const r = ring / rings;
    for (let k = 0; k < segments; k++) {
      const a = k / segments * Math.PI * 2, n = hash(ring * 3.1 + seed, k * 1.7, seed), rim = ring === rings;
      const spread = r * radius * (1 + (rim ? 0.04 : (n - 0.5) * 0.12));
      positions.push(Math.cos(a) * spread, (rim ? -0.25 : (1 - r * r) * 0.30 + (n - 0.5) * 0.30) * radius, Math.sin(a) * spread);
      color.copy(flesh).lerp(clot, Math.min(1, n * 0.75 + (rim ? 0.4 : 0)));
      if (ring === rings - 1 && n > 0.5) color.lerp(fat, 0.4);
      colors.push(color.r, color.g, color.b);
    }
  }
  for (let ring = 0; ring < rings; ring++) for (let k = 0; k < segments; k++) {
    const a = ring * segments + k, b = ring * segments + (k + 1) % segments, c = a + segments, d = b + segments;
    indices.push(a, b, c, b, d, c);
  }
  const make = (position, tint, index) => {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(tint, 3));
    if (index) geometry.setIndex(index);
    geometry.computeVertexNormals();
    return index ? geometry.toNonIndexed() : geometry;
  };
  const parts = [make(positions, colors, indices)];

  // Two bones for a forearm or shin would be hidden in the pulp anyway; one splintered shaft reads best.
  const shaft = new THREE.CylinderGeometry(boneRadius, boneRadius * 1.12, radius * 1.0, 9, 3).translate(0, radius * 0.42, 0);
  const p = shaft.attributes.position, tint = [], bone = new THREE.Color('#cbb994'), marrow = new THREE.Color('#5a1510');
  for (let i = 0; i < p.count; i++) {
    const top = p.getY(i) > radius * 0.85, n = hash(p.getX(i) * 900, seed, p.getZ(i) * 900);
    if (top) p.setY(i, p.getY(i) - n * radius * 0.55);
    color.copy(bone).lerp(marrow, top && Math.hypot(p.getX(i), p.getZ(i)) < boneRadius * 0.5 ? 0.9 : Math.max(0, 0.75 - p.getY(i) / radius) + n * 0.15);
    tint.push(color.r, color.g, color.b);
  }
  const shaftGeometry = shaft.toNonIndexed();
  parts.push(make(shaftGeometry.attributes.position.array, expand(tint, shaft.index), null));

  const strand = [], strandTint = [];
  for (let k = 0; k < 8; k++) {
    const a = (k + hash(k, seed, 1) * 0.8) / 8 * Math.PI * 2, length = radius * (0.2 + hash(k, seed, 2) * 0.5), width = 0.2 + hash(k, seed, 3) * 0.14;
    const at = (angle, r, y) => [Math.cos(angle) * r * radius, y, Math.sin(angle) * r * radius];
    strand.push(...at(a - width, 0.98, -0.1 * radius), ...at(a + width, 0.98, -0.1 * radius), ...at(a + width * 0.4, 1.06, length));
    for (let i = 0; i < 3; i++) { color.copy(clot).lerp(flesh, hash(k, i, seed) * 0.7); strandTint.push(color.r, color.g, color.b); }
  }
  parts.push(make(strand, strandTint, null));
  return mergeGeometries(parts);
}
function expand(values, index) {
  const out = [];
  for (let i = 0; i < index.count; i++) out.push(...values.slice(index.getX(i) * 3, index.getX(i) * 3 + 3));
  return out;
}

/** Freeze part of a skinned mesh in its current pose. triangles: flat list of vertex indices; matrix: world -> target space. */
export function bakeSkinned(object, triangles, matrix) {
  const { position, normal, uv } = object.geometry.attributes;
  const remap = new Map(), index = [];
  for (const vertex of triangles) {
    if (!remap.has(vertex)) remap.set(vertex, remap.size);
    index.push(remap.get(vertex));
  }
  const count = remap.size, positions = new Float32Array(count * 3), normals = new Float32Array(count * 3), uvs = new Float32Array(count * 2);
  const full = matrix.clone().multiply(object.matrixWorld), vertex = new THREE.Vector3(), tip = new THREE.Vector3();
  for (const [from, to] of remap) {
    vertex.fromBufferAttribute(position, from);
    tip.fromBufferAttribute(normal, from).multiplyScalar(0.01).add(vertex);
    if (object.isSkinnedMesh) { object.applyBoneTransform(from, vertex); object.applyBoneTransform(from, tip); }
    vertex.applyMatrix4(full).toArray(positions, to * 3);
    tip.applyMatrix4(full).sub(vertex).normalize().toArray(normals, to * 3);
    uvs[to * 2] = uv.getX(from); uvs[to * 2 + 1] = uv.getY(from);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geometry.setIndex(index);
  return geometry;
}

/** Copy of a skinned geometry whose triangles never straddle a cut. beyond(limb, segment, point) > 0 lies past the cut. */
function splitAlongCuts(object, beyond) {
  const { geometry, skeleton } = object, attributes = Object.entries(geometry.attributes);
  const data = Object.fromEntries(attributes.map(([name, a]) => [name, Array.from({ length: a.count * a.itemSize }, (_, i) => a.getComponent(Math.floor(i / a.itemSize), i % a.itemSize))]));
  const chain = skeleton.bones.map((bone) => LIMB_NAMES.findIndex((name) => LIMBS[name].chain.test(bone.name)));
  const limbOf = [], points = [];
  for (let i = 0; i < geometry.attributes.position.count; i++) {
    const weights = [0, 0, 0, 0];
    for (let k = 0; k < 4; k++) { const limb = chain[data.skinIndex[i * 4 + k]]; if (limb >= 0) weights[limb] += data.skinWeight[i * 4 + k]; }
    limbOf.push(weights.findIndex((w) => w > 0.5));
    points.push(new THREE.Vector3().fromArray(data.position, i * 3));
  }
  function between(a, b, t) {
    for (const [name, { itemSize }] of attributes) {
      if (name === 'skinIndex' || name === 'skinWeight') continue;
      for (let k = 0; k < itemSize; k++) data[name].push(data[name][a * itemSize + k] * (1 - t) + data[name][b * itemSize + k] * t);
    }
    const influence = new Map();
    for (const [v, share] of [[a, 1 - t], [b, t]]) for (let k = 0; k < 4; k++) {
      const bone = data.skinIndex[v * 4 + k];
      influence.set(bone, (influence.get(bone) ?? 0) + data.skinWeight[v * 4 + k] * share);
    }
    const strongest = [...influence].sort((x, y) => y[1] - x[1]).slice(0, 4), total = strongest.reduce((sum, [, w]) => sum + w, 0) || 1;
    for (let k = 0; k < 4; k++) { data.skinIndex.push(strongest[k]?.[0] ?? 0); data.skinWeight.push((strongest[k]?.[1] ?? 0) / total); }
    limbOf.push(limbOf[a]);
    return points.push(points[a].clone().lerp(points[b], t)) - 1;
  }
  let triangles = [];
  for (let i = 0; i < geometry.index.count; i += 3) triangles.push([geometry.index.getX(i), geometry.index.getX(i + 1), geometry.index.getX(i + 2)]);
  for (let limb = 0; limb < LIMB_NAMES.length; limb++) for (const segment of [0, 1]) {
    const next = [], shared = new Map();
    const cut = (a, b, da, db) => {
      const key = a < b ? `${a}:${b}` : `${b}:${a}`;
      if (!shared.has(key)) shared.set(key, between(a, b, da / (da - db)));
      return shared.get(key);
    };
    for (const triangle of triangles) {
      if (triangle.some((v) => limbOf[v] !== limb)) { next.push(triangle); continue; }
      const side = triangle.map((v) => beyond(limb, segment, points[v])), alone = [0, 1, 2].find((k) => (side[k] > 0) !== (side[(k + 1) % 3] > 0) && (side[k] > 0) !== (side[(k + 2) % 3] > 0));
      if (alone === undefined) { next.push(triangle); continue; }
      const [a, b, c] = [0, 1, 2].map((k) => triangle[(alone + k) % 3]), [da, db, dc] = [0, 1, 2].map((k) => side[(alone + k) % 3]);
      const ab = cut(a, b, da, db), ac = cut(a, c, da, dc);
      next.push([a, ab, ac], [ab, b, c], [ab, c, ac]);
    }
    triangles = next;
  }
  const mesh = new THREE.BufferGeometry();
  for (const [name, { itemSize }] of attributes) mesh.setAttribute(name, new THREE.BufferAttribute(name === 'skinIndex' ? new Uint16Array(data[name]) : new Float32Array(data[name]), itemSize));
  mesh.setIndex(triangles.flat());
  return { mesh, limbOf };
}

/**
 * Prepare one character model for dismemberment.
 * bind: Map of bone name -> bind-pose matrix in character space.
 */
export function createDismemberment(scene, bind) {
  const at = (name) => new THREE.Vector3().setFromMatrixPosition(bind.get(name));
  const frames = LIMB_NAMES.map((name) => {
    const limb = LIMBS[name], points = [at(limb.upper), at(limb.lower), at(limb.end)];
    // cuts[0] goes through the upper segment (level 2), cuts[1] through the lower one (level 1).
    return [0, 1].map((segment) => {
      const axis = points[segment + 1].clone().sub(points[segment]), length = axis.length();
      axis.divideScalar(length);
      const side = new THREE.Vector3(0, 0, 1).cross(axis).normalize();
      return { origin: points[segment], axis, side, up: axis.clone().cross(side), length, cut: limb.cuts[segment], bone: segment ? limb.lower : limb.upper };
    });
  });

  // Signed distance (in segment lengths) beyond a cut; the tear wanders around the limb instead of running straight.
  const point = new THREE.Vector3(), beyond = (limb, segment, p, cloth) => {
    const { origin, axis, side, up, length, cut } = frames[limb][segment];
    point.copy(p).sub(origin);
    const along = point.dot(axis) / length, a = Math.atan2(point.dot(side), point.dot(up)), k = limb * 2 + segment;
    const tear = 0.030 * Math.sin(a * 2 + k) + 0.022 * Math.sin(a * 5 + k * 2.3) + 0.014 * Math.sin(a * 11 + k * 1.7);
    return along - cut - tear * (cloth ? 1.5 : 0.8) - (cloth ? 0.035 : 0);
  };

  // Split the triangles along every cut once, then note which piece each one belongs to:
  // 0 = trunk, else limb * 2 + (1 = between the cuts, 2 = below the lower cut).
  const meshes = new Map(), sources = [];
  scene.traverse((object) => { if (object.isSkinnedMesh) sources.push(object); });
  for (const object of sources) {
    const cloth = object.material.name !== 'Skin', { mesh, limbOf } = splitAlongCuts(object, (limb, segment, p) => beyond(limb, segment, p, cloth));
    object.geometry = mesh;
    const { index, attributes: { position } } = mesh, triangles = new Uint8Array(index.count / 3), centre = new THREE.Vector3(), corner = new THREE.Vector3();
    for (let t = 0; t < triangles.length; t++) {
      const corners = [0, 1, 2].map((k) => index.getX(t * 3 + k)), limb = limbOf[corners[0]];
      if (limb < 0 || limbOf[corners[1]] !== limb || limbOf[corners[2]] !== limb) continue;
      centre.set(0, 0, 0);
      for (const i of corners) centre.add(corner.fromBufferAttribute(position, i));
      centre.divideScalar(3);
      triangles[t] = beyond(limb, 1, centre, cloth) > 0 ? limb * 2 + 2 : beyond(limb, 0, centre, cloth) > 0 ? limb * 2 + 1 : 0;
    }
    meshes.set(mesh, { triangles, variants: new Map() });
  }

  // Size of each cut, measured on the bare skin.
  const cuts = frames.map((segments, limb) => segments.map((frame, segment) => {
    const centre = new THREE.Vector3(), rim = [];
    scene.traverse((object) => {
      if (!object.isSkinnedMesh || object.material.name !== 'Skin' || !object.name.includes('LOD0')) return;
      const { position } = object.geometry.attributes, { triangles } = meshes.get(object.geometry), index = object.geometry.index;
      const used = new Set();
      triangles.forEach((piece, t) => { if (Math.ceil(piece / 2) - 1 === limb) for (let k = 0; k < 3; k++) used.add(index.getX(t * 3 + k)); });
      for (const i of used) {
        point.fromBufferAttribute(position, i).sub(frame.origin);
        const t = point.dot(frame.axis) / frame.length;
        if (Math.abs(t - frame.cut) < 0.14) rim.push(point.addScaledVector(frame.axis, -t * frame.length).clone());
      }
    });
    rim.forEach((v) => centre.add(v)); if (rim.length) centre.divideScalar(rim.length);
    const radius = rim.length ? rim.reduce((sum, v) => sum + v.distanceTo(centre), 0) / rim.length : 0.045;
    centre.add(frame.origin).addScaledVector(frame.axis, frame.length * frame.cut);
    const geometry = stumpGeometry(radius * 1.04, radius * (limb < 2 ? 0.26 : 0.24), limb * 2 + segment + 1);
    const world = new THREE.Matrix4().compose(centre, new THREE.Quaternion().setFromUnitVectors(UP, frame.axis), new THREE.Vector3(1, 1, 1));
    return { bone: frame.bone, radius, geometry, matrix: bind.get(frame.bone).clone().invert().multiply(world) };
  }));
  const pieces = new Map(); // detached limbs, baked in the pose they were first lost in

  const hidden = (piece, levels) => {
    if (!piece) return false;
    const limb = Math.ceil(piece / 2) - 1, level = levels[limb];
    return level === 2 || (level === 1 && piece % 2 === 0);
  };

  return {
    cuts,
    /** Geometry of a mesh without the lost parts. levels: array in LIMB_NAMES order. */
    without(geometry, levels) {
      const entry = meshes.get(geometry), key = levels.join('');
      if (key === '0000') return geometry;
      if (!entry.variants.has(key)) {
        const index = [];
        entry.triangles.forEach((piece, t) => { if (!hidden(piece, levels)) for (let k = 0; k < 3; k++) index.push(geometry.index.getX(t * 3 + k)); });
        const variant = new THREE.BufferGeometry();
        for (const [name, attribute] of Object.entries(geometry.attributes)) variant.setAttribute(name, attribute);
        variant.setIndex(index);
        entry.variants.set(key, variant);
      }
      return entry.variants.get(key);
    },
    stump(limb, level) {
      const cut = cuts[limb][level === 2 ? 0 : 1], mesh = new THREE.Mesh(cut.geometry, fleshMaterial);
      cut.matrix.decompose(mesh.position, mesh.quaternion, mesh.scale);
      mesh.castShadow = true;
      mesh.name = `stump-${LIMB_NAMES[limb]}`;
      return mesh;
    },
    /**
     * The lost part as a loose object at its current place in the world; +Y runs along the limb.
     * figures: map of source geometry -> live skinned mesh (full detail).
     */
    detach(limb, before, level, figures, stump, tipBone) {
      stump.updateWorldMatrix(true, false);
      const origin = new THREE.Vector3().setFromMatrixPosition(stump.matrixWorld), tip = new THREE.Vector3().setFromMatrixPosition(tipBone.matrixWorld);
      const axis = tip.clone().sub(origin), length = axis.length(), scale = new THREE.Vector3().setFromMatrixScale(stump.matrixWorld).x;
      // Keep the roll of the limb: start from the stump's own orientation and swing it onto the line to the hand or foot.
      const turn = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().extractRotation(stump.matrixWorld));
      turn.premultiply(new THREE.Quaternion().setFromUnitVectors(UP.clone().applyQuaternion(turn), axis.divideScalar(length)));
      const group = new THREE.Group(), key = `${limb}:${before}:${level}`;
      if (!pieces.has(key)) {
        const inverse = new THREE.Matrix4().compose(origin, turn, new THREE.Vector3().setScalar(scale)).invert(), parts = [];
        const now = [0, 0, 0, 0], then = [0, 0, 0, 0];
        now[limb] = before; then[limb] = level;
        for (const [geometry, mesh] of figures) {
          const list = [];
          meshes.get(geometry).triangles.forEach((piece, t) => {
            if (hidden(piece, then) && !hidden(piece, now)) for (let k = 0; k < 3; k++) list.push(geometry.index.getX(t * 3 + k));
          });
          if (list.length) parts.push({ name: mesh.material.name, geometry: bakeSkinned(mesh, list, inverse) });
        }
        pieces.set(key, parts);
      }
      const materials = new Map([...figures.values()].map((mesh) => [mesh.material.name, mesh.material]));
      for (const { name, geometry } of pieces.get(key)) {
        const mesh = new THREE.Mesh(geometry, materials.get(name));
        mesh.castShadow = mesh.receiveShadow = true;
        group.add(mesh);
      }
      const wound = new THREE.Mesh(stump.geometry, fleshMaterial);
      wound.rotation.x = Math.PI;
      group.add(wound);
      group.position.copy(origin); group.quaternion.copy(turn); group.scale.setScalar(scale);
      return { group, length, radius: cuts[limb][level === 2 ? 0 : 1].radius * scale };
    },
  };
}
