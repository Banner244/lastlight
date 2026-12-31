import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { applyWeaponFinish, markFinishEdges } from './weaponLook.js';
import { addMarking, addStripe } from './weaponDetail.js';

function batchJointMeshes(root) {
  const groups = [];
  root.traverse((object) => { if (object.isGroup) groups.push(object); });
  for (const group of groups) {
    const batches = new Map();
    for (const mesh of [...group.children]) {
      if (!mesh.isMesh || mesh.children.length) continue;
      mesh.updateMatrix();
      const key = mesh.material.id;
      if (!batches.has(key)) batches.set(key, { material: mesh.material, geometries: [] });
      const geometry = mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry.clone();
      batches.get(key).geometries.push(geometry.applyMatrix4(mesh.matrix));
      mesh.removeFromParent(); mesh.geometry.dispose();
    }
    for (const batch of batches.values()) {
      const mesh = new THREE.Mesh(mergeGeometries(batch.geometries), batch.material);
      mesh.castShadow = mesh.receiveShadow = true;
      group.add(mesh); batch.geometries.forEach((geometry) => geometry.dispose());
    }
  }
}

function muzzleFlash(root, position, radius) {
  const flash = new THREE.Mesh(new THREE.ConeGeometry(radius, 0.11, 6), new THREE.MeshBasicMaterial({ color: '#ffde9e', transparent: true, opacity: 0.9, depthWrite: false }));
  flash.rotation.x = -Math.PI / 2;
  flash.position.copy(position);
  flash.position.z -= 0.053;
  flash.visible = false;
  root.add(flash);
  return flash;
}

function createPistol(asset) {
  const body = asset.getObjectByName('weapon-body')?.clone(true);
  const muzzle = body?.getObjectByName('Muzzle');
  if (!muzzle) throw new Error('P12 viewmodel is missing its weapon body or muzzle marker');
  const root = new THREE.Group();
  root.add(body);
  body.traverse((object) => {
    if (!object.isMesh) return;
    object.geometry = object.geometry.clone();
    object.material = object.material.clone();
  });
  addMarking(root, ['P12  \u2022  9\u00d719  \u2022  LAST LIGHT ARMS'], { x: -0.0213, y: 0.009, z: -0.2, width: 0.07, height: 0.0042, opacity: 0.75 });
  addMarking(root, ['LL-P12 0391'], { x: -0.0213, y: -0.04, z: -0.14, width: 0.026, height: 0.0034, opacity: 0.7 });
  return { root, flash: muzzleFlash(root, muzzle.getWorldPosition(new THREE.Vector3()), 0.025) };
}

function createRifle() {
  const root = new THREE.Group();
  const model = new THREE.Group();
  model.name = 'weapon-body';
  root.add(model);
  // Anodised receiver, cerakote furniture, polymer grip, blued barrel.
  const receiver = new THREE.MeshStandardMaterial({ color: '#2b2e2e', roughness: 0.5, metalness: 0.7 });
  const furniture = new THREE.MeshStandardMaterial({ color: '#7d6a50', roughness: 0.62, metalness: 0.32 });
  const polymer = new THREE.MeshStandardMaterial({ color: '#1c1e1e', roughness: 0.74 });
  const steel = new THREE.MeshStandardMaterial({ color: '#3c3f40', roughness: 0.36, metalness: 0.85 });
  const black = new THREE.MeshStandardMaterial({ color: '#0c0d0d', roughness: 0.9 });
  const add = (geometry, material, edges) => {
    markFinishEdges(geometry, edges);
    const mesh = new THREE.Mesh(geometry, material);
    model.add(mesh); return mesh;
  };
  const shapeOf = (points, holes = []) => {
    const shape = new THREE.Shape(points.map(([a, b]) => new THREE.Vector2(a, b)));
    for (const hole of holes) shape.holes.push(new THREE.Path(hole.map(([a, b]) => new THREE.Vector2(a, b))));
    return shape;
  };
  // Side profile given as [z, y] pairs (negative z = forward), extruded across the gun's width.
  function side(points, width, material, { x = 0, bevel = 0.0035, holes = [] } = {}) {
    const flip = (list) => list.map(([z, y]) => [-z, y]);
    const geometry = new THREE.ExtrudeGeometry(shapeOf(flip(points), holes.map(flip)), {
      depth: Math.max(0.001, width - bevel * 2), bevelEnabled: true, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 2, curveSegments: 6,
    });
    geometry.rotateY(Math.PI / 2);
    geometry.translate(x - width / 2 + bevel, 0, 0);
    return add(geometry, material, 'x');
  }
  // Front profile given as [x, y] pairs, extruded along the barrel from z0 towards the muzzle.
  function front(points, z0, depth, material, { holes = [], bevel = 0.002 } = {}) {
    const geometry = new THREE.ExtrudeGeometry(shapeOf(points, holes), {
      depth: depth - bevel * 2, bevelEnabled: true, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 2, curveSegments: 12,
    });
    geometry.translate(0, 0, z0 - depth + bevel);
    return add(geometry, material, 'z');
  }
  function tube(radius, z0, z1, y, material, segments = 20) {
    const geometry = new THREE.CylinderGeometry(radius, radius, z0 - z1, segments);
    geometry.rotateX(Math.PI / 2).translate(0, y, (z0 + z1) / 2);
    return add(geometry, material, false);
  }
  function block(x, y, z, w, h, d, material, bevel = 0.0015) {
    const geometry = new RoundedBoxGeometry(w, h, d, 1, Math.min(bevel, w / 3, h / 3, d / 3));
    geometry.translate(x, y, z);
    return add(geometry, material, 'box');
  }
  const roundedRect = (x0, y0, x1, y1, r, steps = 4) => {
    const points = [];
    for (const [cx, cy, start] of [[x1 - r, y0 + r, -Math.PI / 2], [x1 - r, y1 - r, 0], [x0 + r, y1 - r, Math.PI / 2], [x0 + r, y0 + r, Math.PI]]) {
      for (let i = 0; i <= steps; i++) {
        const angle = start + (i / steps) * Math.PI / 2;
        points.push([cx + Math.cos(angle) * r, cy + Math.sin(angle) * r]);
      }
    }
    return points;
  };
  const muzzle = -0.665, bore = -0.019;

  // Upper receiver with a stepped dust-cover line, then the magwell lower below it.
  side([[0.1, -0.046], [0.1, 0.004], [0.088, 0.011], [-0.3, 0.011], [-0.3, -0.046]], 0.054, receiver);
  side([[0.092, -0.046], [-0.205, -0.046], [-0.205, -0.052], [-0.288, -0.052], [-0.288, -0.096], [-0.282, -0.101],
    [-0.196, -0.101], [-0.178, -0.078], [-0.06, -0.074], [-0.04, -0.062], [0.05, -0.06], [0.092, -0.054]], 0.056, receiver);
  block(0.0285, -0.019, -0.045, 0.003, 0.024, 0.085, black, 0.0008);
  block(0.03, -0.019, -0.045, 0.002, 0.018, 0.07, steel, 0.0006);
  tube(0.0075, 0.045, 0.01, 0.0, steel).position.x = 0.031;
  block(0, 0.004, 0.104, 0.05, 0.014, 0.016, receiver);
  // Trigger guard loop and trigger.
  side([[-0.06, -0.074], [-0.172, -0.078], [-0.17, -0.104], [-0.062, -0.104]], 0.01, receiver,
    { holes: [roundedRect(-0.164, -0.098, -0.068, -0.08, 0.006).map(([z, y]) => [z, y])], bevel: 0.0015 });
  side([[-0.122, -0.076], [-0.112, -0.076], [-0.115, -0.088], [-0.122, -0.097], [-0.128, -0.096], [-0.123, -0.088]], 0.007, steel, { bevel: 0.001 });
  // Pistol grip with finger grooves, raked back like the arm rig expects.
  side([[-0.127, -0.06], [-0.074, -0.06], [-0.06, -0.154], [-0.068, -0.161], [-0.106, -0.159], [-0.112, -0.146],
    [-0.119, -0.13], [-0.112, -0.118], [-0.12, -0.104], [-0.113, -0.092], [-0.124, -0.08]], 0.04, polymer, { bevel: 0.006 });
  // Handguard: free-float tube with M-LOK slots that show the barrel inside.
  const slots = [];
  for (let i = 0; i < 6; i++) slots.push(roundedRect(-0.31 - i * 0.04, -0.05, -0.282 - i * 0.04, -0.041, 0.0045).map(([a, b]) => [a, b]));
  side([[-0.29, 0.009], [-0.56, 0.009], [-0.565, 0.0], [-0.565, -0.06], [-0.556, -0.071], [-0.298, -0.071], [-0.29, -0.062]], 0.062, furniture,
    { holes: slots, bevel: 0.005 });
  // Picatinny rail along the top.
  side([[0.09, 0.011], [-0.56, 0.011], [-0.56, 0.019], [0.09, 0.019]], 0.022, receiver, { bevel: 0.0012 });
  for (let z = 0.08; z > -0.555; z -= 0.0105) block(0, 0.0215, z, 0.022, 0.005, 0.0055, receiver, 0.001);
  // Barrel, gas block and muzzle brake.
  tube(0.0092, -0.29, -0.635, bore, steel);
  block(0, bore + 0.004, -0.58, 0.024, 0.026, 0.022, steel, 0.003);
  tube(0.0138, -0.618, muzzle, bore, receiver, 18);
  for (const offset of [0, 0.012, 0.024]) {
    for (const direction of [-1, 1]) block(direction * 0.0128, bore, -0.628 - offset, 0.004, 0.017, 0.0055, black, 0.0005);
  }
  block(0, bore, muzzle - 0.0005, 0.016, 0.016, 0.002, black, 0.0005);
  // Buffer tube stub behind the receiver.
  tube(0.0145, 0.14, 0.098, -0.012, receiver);
  // Holographic sight: hood around a reticle window lined up with the ADS eye point.
  const sight = 0.058;
  block(0, 0.025, -0.115, 0.03, 0.01, 0.07, receiver, 0.002);
  front(roundedRect(-0.026, 0.026, 0.026, 0.084, 0.008), -0.08, 0.07, receiver, { holes: [roundedRect(-0.0195, 0.032, 0.0195, 0.078, 0.004)] });
  block(0.03, 0.045, -0.115, 0.008, 0.02, 0.03, polymer, 0.002);
  const glass = new THREE.Mesh(new THREE.PlaneGeometry(0.039, 0.046), new THREE.MeshPhysicalMaterial({
    color: '#9fc4d8', metalness: 0, roughness: 0.05, transmission: 0, transparent: true, opacity: 0.16, envMapIntensity: 1.6, depthWrite: false,
  }));
  glass.position.set(0, (0.032 + 0.078) / 2, -0.149);
  model.add(glass);
  const reticleMaterial = new THREE.MeshBasicMaterial({ color: '#ff3a2a', toneMapped: false, transparent: true, depthWrite: false });
  const reticle = new THREE.Group();
  reticle.add(new THREE.Mesh(new THREE.CircleGeometry(0.0009, 12), reticleMaterial));
  reticle.add(new THREE.Mesh(new THREE.RingGeometry(0.0062, 0.0071, 40), reticleMaterial));
  reticle.position.set(0, sight, -0.148);
  reticle.name = 'holo-reticle';
  model.add(reticle);
  // Controls and hardware on the side the player looks at.
  const pin = (z, y, r = 0.0034) => {
    for (const s of [-1, 1]) {
      const geometry = new THREE.CylinderGeometry(r, r, 0.003, 16);
      geometry.rotateZ(Math.PI / 2).translate(s * 0.0287, y, z);
      add(geometry, steel, false);
    }
  };
  pin(-0.274, -0.053); pin(0.072, -0.055);
  // Bolt catch paddle and its pivot boss above the magwell.
  block(-0.0295, -0.054, -0.192, 0.004, 0.013, 0.024, receiver, 0.0012);
  block(-0.031, -0.057, -0.19, 0.003, 0.006, 0.016, steel, 0.001);
  // Ambidextrous selector: hub plus a lever pointing at SAFE.
  for (const s of [-1, 1]) {
    const hub = new THREE.CylinderGeometry(0.0062, 0.0062, 0.003, 20);
    hub.rotateZ(Math.PI / 2).translate(s * 0.0293, -0.065, -0.09);
    add(hub, steel, false);
    block(s * 0.0305, -0.065, -0.077, 0.003, 0.0045, 0.022, steel, 0.0012);
  }
  // Charging handle latch and the right-side forward assist plunger.
  block(-0.017, 0.006, 0.108, 0.012, 0.007, 0.014, receiver, 0.0015);
  block(-0.022, 0.006, 0.101, 0.004, 0.009, 0.006, steel, 0.001);
  // Handguard screws and a QD sling cup.
  for (const z of [-0.335, -0.435, -0.535]) {
    for (const s of [-1, 1]) {
      const head = new THREE.CylinderGeometry(0.0032, 0.0032, 0.0022, 6);
      head.rotateZ(Math.PI / 2).translate(s * 0.0315, -0.022, z);
      add(head, black, false);
    }
  }
  const cup = new THREE.TorusGeometry(0.0062, 0.0018, 8, 20);
  cup.rotateY(Math.PI / 2).translate(-0.032, -0.03, -0.548);
  add(cup, steel, false);
  // Folding iron sights at both ends of the rail.
  block(0, 0.027, -0.54, 0.022, 0.007, 0.022, receiver, 0.0015);
  block(0, 0.0325, -0.54, 0.016, 0.004, 0.02, black, 0.001);
  block(0, 0.027, 0.066, 0.024, 0.007, 0.02, receiver, 0.0015);
  block(0, 0.0325, 0.066, 0.02, 0.004, 0.016, black, 0.001);
  // Gas tube peeking through the top of the handguard slots and an end cap on the buffer tube.
  tube(0.0028, -0.3, -0.57, 0.0, steel, 10);
  tube(0.0158, 0.143, 0.138, -0.012, black, 20);
  batchJointMeshes(root);
  addMarking(root, ['LAST LIGHT ARMS', 'AR-4   CAL 5.56 NATO', 'SN  LL-004127'], {
    x: -0.0284, y: -0.075, z: -0.244, width: 0.074, height: 0.03, color: '#bdb9ad', opacity: 0.7,
  });
  addMarking(root, ['SAFE    SEMI    AUTO'], { x: -0.0284, y: -0.053, z: -0.083, width: 0.034, height: 0.0042, opacity: 0.75 });
  addMarking(root, ['LL-4 RAIL SYSTEM   \u2022   SANTORINI DEF.'], {
    x: -0.0313, y: -0.009, z: -0.43, width: 0.12, height: 0.0055, color: '#2a2620', opacity: 0.8,
  });
  addMarking(root, ['1  2  3  4  5  6  7  8  9  10  11  12  13  14  15  16  17  18'], {
    x: -0.0113, y: 0.015, z: -0.27, width: 0.2, height: 0.0028, color: '#d8d4c8', opacity: 0.6,
  });
  addMarking(root, ['LAST LIGHT ARMS', ['AR-4  \u2022  CARBINE', 48]], {
    x: -0.0274, y: -0.024, z: -0.17, width: 0.1, height: 0.016, color: '#c7c2b4', opacity: 0.8,
  });
  addStripe(root, { x: -0.0273, y: -0.0055, z: -0.1, width: 0.38, height: 0.0035, color: '#c9562c' });
  addStripe(root, { x: -0.0312, y: -0.064, z: -0.43, width: 0.27, height: 0.003, color: '#c9562c' });
  return { root, flash: muzzleFlash(root, new THREE.Vector3(0, bore, muzzle + 0.003), 0.044) };
}

function createMagazine(rifle) {
  if (rifle) {
    // Curved 30-round box magazine; local origin is its centre when seated.
    const shape = new THREE.Shape();
    shape.moveTo(-0.0375, 0.071); shape.lineTo(0.0375, 0.071);
    shape.quadraticCurveTo(0.042, 0.0, 0.066, -0.066);
    shape.lineTo(-0.008, -0.071);
    shape.quadraticCurveTo(-0.03, 0.0, -0.0375, 0.071);
    const geometry = new THREE.ExtrudeGeometry(shape, { depth: 0.035, bevelEnabled: true, bevelThickness: 0.004, bevelSize: 0.003, bevelSegments: 2, curveSegments: 10 });
    geometry.rotateY(Math.PI / 2).translate(-0.0175, 0, 0);
    markFinishEdges(geometry, 'x');
    const body = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ color: '#34383a', roughness: 0.48, metalness: 0.6 }));
    const base = new THREE.Mesh(new RoundedBoxGeometry(0.046, 0.011, 0.082, 2, 0.003), new THREE.MeshStandardMaterial({ color: '#1c1e1e', roughness: 0.75 }));
    base.position.set(0, -0.074, 0.029); base.rotation.x = 0.07;
    markFinishEdges(base.geometry, 'box');
    body.add(base);
    body.name = 'reload-magazine';
    return body;
  }
  const [width, height, depth] = [0.031, 0.085, 0.048];
  const body = new THREE.Mesh(new RoundedBoxGeometry(width, height, depth, 2, 0.004),
    new THREE.MeshStandardMaterial({ color: '#424644', roughness: 0.47, metalness: 0.31 }));
  const base = new THREE.Mesh(new RoundedBoxGeometry(width + 0.004, 0.009, depth + 0.004, 2, 0.002),
    new THREE.MeshStandardMaterial({ color: '#242928', roughness: 0.73 }));
  base.position.y = -height / 2;
  body.add(base);
  body.name = 'reload-magazine';
  return body;
}

export function createGun(index, { pistol, arms, armMaps }) {
  const name = index ? 'AR4Arms' : 'P12Arms';
  const pair = arms.getObjectByName(name)?.clone(true);
  const grip = pair?.getObjectByName(`${name}Grip`);
  const support = pair?.getObjectByName(`${name}Support`);
  const reach = support?.morphTargetDictionary?.Reach;
  const seat = support?.morphTargetDictionary?.Seat;
  if (!grip?.isMesh || !support?.isMesh || reach === undefined || seat === undefined) {
    throw new Error(`${name} must contain two textured arms and both reload poses`);
  }
  const gun = index ? createRifle() : createPistol(pistol);
  applyWeaponFinish(gun.root, (mesh) => /sleeve|glove|digit|cuff|thumb|palm/i.test(mesh.name));
  const material = new THREE.MeshStandardMaterial({ ...armMaps, roughness: 1, normalScale: new THREE.Vector2(0.68, 0.68) });
  for (const mesh of [grip, support]) {
    mesh.geometry = mesh.geometry.clone();
    mesh.material = material;
  }
  gun.root.add(pair);
  const magazine = createMagazine(index === 1);
  applyWeaponFinish(magazine);
  gun.root.add(magazine);
  const seated = index ? new THREE.Vector3(0, -0.133, -0.24) : new THREE.Vector3(0, -0.100, -0.122);
  const reached = index ? new THREE.Vector3(-0.106, -0.223, -0.248) : new THREE.Vector3(-0.111, -0.220, -0.144);
  const pitch = index ? 0.04 : -0.16;
  const smooth = THREE.MathUtils.smoothstep;
  function setReloadProgress(progress) {
    const out = smooth(progress, 0.04, 0.27);
    const contact = smooth(progress, 0.29, 0.57);
    const back = 1 - smooth(progress, 0.69, 0.96);
    support.morphTargetInfluences[reach] = out * (1 - contact) * back;
    support.morphTargetInfluences[seat] = contact * back;
    if (progress < 0.26) {
      const drop = smooth(progress, 0.08, 0.25);
      magazine.position.copy(seated);
      magazine.position.y -= drop * 0.50;
      magazine.rotation.set(pitch + drop * 0.45, 0, -drop * 0.20);
    } else {
      magazine.position.lerpVectors(reached, seated, contact);
      magazine.position.y -= (1 - smooth(progress, 0.26, 0.37)) * 0.50;
      magazine.rotation.set(pitch + (1 - contact) * 0.22, 0, (1 - contact) * 0.38);
    }
  }
  setReloadProgress(0);
  return { ...gun, setReloadProgress };
}
