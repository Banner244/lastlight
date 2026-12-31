import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { SCALE } from './scale.js';
import { createArchitecture, LIME_TINTS, noise3 } from './architecture.js';
import { createPropPlacer } from './props.js';
import { createNight, createLamps } from './night.js';
import { TOWN, CELL, HALF, TERRACE_HEIGHT, GATES, layoutTown, isBuilt, floorAt, cellAt } from './town.js';

let seed = 13471;
function random() {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 4294967296;
}

export function signTexture(title, subtitle, color = '#d6d1ac') {
  const canvas = document.createElement('canvas');
  canvas.width = 512; canvas.height = 256;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#172d32'; ctx.fillRect(0, 0, 512, 256);
  ctx.strokeStyle = color; ctx.lineWidth = 5; ctx.strokeRect(12, 12, 488, 232);
  ctx.fillStyle = color; ctx.textAlign = 'center';
  ctx.font = 'bold 70px Arial'; ctx.fillText(title, 256, 125);
  ctx.font = '22px Arial'; ctx.fillText(subtitle, 256, 190);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

const FIRE = new THREE.Vector3(22.6, 0, -1.2);

export function createWorld(scene, art) {
  const obstacles = [], occluders = [], stations = [], animated = [];
  const plaster = new THREE.MeshStandardMaterial({ color: '#f3eee4', ...art.lime, normalScale: new THREE.Vector2(.75, .75), roughness: .97 });
  plaster.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace('#include <map_fragment>', `
      #include <map_fragment>
      vec3 limeTex = diffuseColor.rgb / max(diffuse, vec3(0.001)) / vec3(.205, .168, .098);
      diffuseColor.rgb = diffuse * mix(vec3(1.), mix(vec3(dot(limeTex, vec3(.3333))), limeTex, .2), .38) * .82;
    `);
  };
  const cream = new THREE.MeshStandardMaterial({ color: '#b8af98', ...art.plaster, normalScale: new THREE.Vector2(0.36, 0.36), roughness: 0.93 });
  const rust = new THREE.MeshStandardMaterial({ color: '#886045', roughness: 0.88, metalness: 0.3 });
  const iron = new THREE.MeshStandardMaterial({ color: '#34423e', roughness: 0.7, metalness: 0.6 });
  const black = new THREE.MeshStandardMaterial({ color: '#1b292b', roughness: 0.9 });
  const cableMaterial = black.clone();
  const oldStone = new THREE.MeshStandardMaterial({ color: '#514d45', ...art.plaster, normalScale: new THREE.Vector2(0.9, 0.9), roughness: 1 });
  const basalt = new THREE.MeshStandardMaterial({ color: '#d8d0c4', ...art.stone, normalScale: new THREE.Vector2(1.05, 1.05), roughness: 1 });
  function box(parent, x, y, z, w, h, d, material = plaster, solid = false) {
    const geometry = Math.min(w, h, d) > 0.11 ? new RoundedBoxGeometry(w, h, d, 1, Math.min(0.065, Math.min(w, h, d) * 0.12)) : new THREE.BoxGeometry(w, h, d);
    const positions = geometry.attributes.position, normals = geometry.attributes.normal, uv = geometry.attributes.uv;
    for (let i = 0; i < positions.count; i++) {
      const nx = Math.abs(normals.getX(i)), ny = Math.abs(normals.getY(i)), nz = Math.abs(normals.getZ(i));
      if (ny >= nx && ny >= nz) uv.setXY(i, (positions.getX(i) + w / 2) / 3, (positions.getZ(i) + d / 2) / 3);
      else if (nx >= nz) uv.setXY(i, (positions.getZ(i) + d / 2) / 3, (positions.getY(i) + h / 2) / 3);
      else uv.setXY(i, (positions.getX(i) + w / 2) / 3, (positions.getY(i) + h / 2) / 3);
    }
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(x, y, z);
    mesh.castShadow = mesh.receiveShadow = true; parent.add(mesh);
    if (solid) occluders.push(mesh);
    return mesh;
  }
  function cylinder(parent, x, y, z, rt, rb, h, material, segments = 12) {
    const mesh = new THREE.Mesh(new THREE.CylinderGeometry(rt, rb, h, segments), material);
    mesh.position.set(x, y, z); mesh.castShadow = mesh.receiveShadow = true; parent.add(mesh);
    return mesh;
  }
  function obstacle(x, z, w, d) { obstacles.push({ minX: x - w / 2, maxX: x + w / 2, minZ: z - d / 2, maxZ: z + d / 2 }); }
  const arch = createArchitecture(scene, art, occluders, random);

  const { moon } = createNight(scene, art.moon, animated, random), lamps = createLamps(scene, animated);
  const islandOutline = new THREE.Shape();
  [[-40, 32.5], [40, 32.5], [48, -30], [78, -50], [86, -118], [48, -148], [-58, -148], [-86, -98], [-50, -30]].forEach(([x, z], index) => {
    if (index === 0) islandOutline.moveTo(x, z);
    else islandOutline.lineTo(x, z);
  });
  islandOutline.closePath();
  const island = new THREE.Mesh(new THREE.ExtrudeGeometry(islandOutline, { depth: 14, bevelEnabled: false }), new THREE.MeshStandardMaterial({ color: '#887d66', roughness: 1 }));
  island.rotation.x = Math.PI / 2; island.position.y = -0.22; island.receiveShadow = true; scene.add(island);
  // The arena sits on a volcanic shelf; the surrounding village is scenery.
  box(scene, 0, -1.9, 0, HALF * 2 + .6, 3.4, HALF * 2 + .6, new THREE.MeshStandardMaterial({ color: '#766957', roughness: 1 }));
  const groundGeometry = new THREE.PlaneGeometry(HALF * 2, HALF * 2, 128, 128);
  groundGeometry.rotateX(-Math.PI / 2);
  const groundPositions = groundGeometry.attributes.position, groundUvs = groundGeometry.attributes.uv;
  const groundTint = [], stoneColor = new THREE.Color();
  for (let i = 0; i < groundPositions.count; i++) {
    const x = groundPositions.getX(i), z = groundPositions.getZ(i);
    const dust = .5 + .21 * Math.sin(x * 1.1 + Math.cos(z * .7)) + .15 * Math.cos(z * 1.7 - x * .49) + .11 * Math.sin(z * 5 + x * 2.3);
    const road = Math.exp(-((x - 1.75 * Math.cos(z * .17)) ** 2) / 13);
    const soot = Math.exp(-((x - FIRE.x) ** 2 + (z - FIRE.z) ** 2) / 8);
    const tone = .90 - .29 * dust + .13 * road - .26 * soot;
    stoneColor.setRGB(tone, tone * (.94 + .06 * road), tone * (.84 + .15 * road));
    groundTint.push(stoneColor.r, stoneColor.g, stoneColor.b);
    groundUvs.setXY(i, (x + HALF) / 2.7, (z + HALF) / 2.7);
  }
  groundGeometry.setAttribute('color', new THREE.Float32BufferAttribute(groundTint, 3));
  groundGeometry.computeBoundingBox();
  const { flagstone, dust } = art.surfaces;
  // Street mask: red marks whitewashed lanes, green the old plaza; blurred so painted borders form at the edges.
  const maskCanvas = document.createElement('canvas');
  maskCanvas.width = maskCanvas.height = 640;
  const maskContext = maskCanvas.getContext('2d'), maskScale = 640 / (HALF * 2);
  maskContext.fillStyle = '#000'; maskContext.fillRect(0, 0, 640, 640);
  maskContext.filter = 'blur(5px)';
  TOWN.forEach((row, r) => [...row].forEach((cell, c) => {
    maskContext.fillStyle = '.sTHWG'.includes(cell) ? '#ff0000' : cell === ',' ? '#00ff00' : '#000000';
    maskContext.fillRect((c * CELL - .25) * maskScale, (r * CELL - .25) * maskScale, (CELL + .5) * maskScale, (CELL + .5) * maskScale);
  }));
  const pathMask = new THREE.CanvasTexture(maskCanvas);
  pathMask.flipY = false;
  const groundMaterial = new THREE.MeshStandardMaterial({
    color: '#ffffff', map: flagstone.map, normalMap: flagstone.normalMap, roughnessMap: flagstone.arm, aoMap: flagstone.arm,
    aoMapIntensity: .7, vertexColors: true, normalScale: new THREE.Vector2(1.1, 1.1), roughness: 1,
  });
  // Photoscanned flagstones re-toned to sun-bleached Cycladic slabs with lime-washed joints and drifted dust.
  groundMaterial.onBeforeCompile = (shader) => {
    shader.uniforms.dustMap = { value: dust.map };
    shader.uniforms.pathMask = { value: pathMask };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vGroundXZ;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvGroundXZ = position.xz;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vGroundXZ;\nuniform sampler2D dustMap;\nuniform sampler2D pathMask;')
      .replace('#include <color_fragment>', `
      vec3 slab = diffuseColor.rgb / vec3(.137, .0943, .0653);
      vec3 stone = mix(vec3(dot(slab, vec3(.3333))), slab, .45) * vec3(.45, .415, .36);
      float joint = 1. - smoothstep(.68, .84, texture2D(aoMap, vAoMapUv).r);
      stone = mix(stone, vec3(.5, .47, .41), joint * .7);
      vec2 lane = texture2D(pathMask, (vGroundXZ + ${HALF}.) / ${HALF * 2}.).rg;
      // Lanes: pale marble-grey slabs with fresh whitewash in every joint and a painted kerb line.
      vec3 marble = mix(vec3(dot(slab, vec3(.3333))), slab, .2) * vec3(.6, .58, .54);
      marble = mix(marble, vec3(.92, .9, .85), smoothstep(.15, .6, joint));
      stone = mix(stone, marble, smoothstep(.55, .9, lane.r));
      float kerb = smoothstep(.2, .38, lane.r) * (1. - smoothstep(.42, .6, lane.r));
      stone = mix(stone, vec3(.95, .93, .88), kerb * .92);
      vec3 grit = texture2D(dustMap, vGroundXZ / 3.1).rgb / vec3(.253, .2316, .1917);
      float drift = smoothstep(.45, 1.2, texture2D(dustMap, vGroundXZ / 31.).r / .253 * .5 + texture2D(dustMap, vGroundXZ / 11. + .37).g / .2316 * .35 - .2);
      drift *= 1. - .75 * smoothstep(.5, .9, lane.r);
      diffuseColor.rgb = mix(stone, grit * vec3(.4, .34, .26), drift * .65 + joint * .25 * (1. - lane.r)) * vColor.rgb;`);
  };
  const ground = new THREE.Mesh(groundGeometry, groundMaterial);
  ground.receiveShadow = true; ground.userData.dynamic = true; scene.add(ground);
  // Bullets hit a plain rectangle instead of testing every triangle of the paving.
  const floorProxy = new THREE.Mesh(new THREE.PlaneGeometry(HALF * 2, HALF * 2).rotateX(-Math.PI / 2)); floorProxy.updateMatrixWorld(true); occluders.push(floorProxy);
  const town = layoutTown(random);
  obstacles.push(...town.obstacles);
  // Caldera terrace: a raised, paved lookout with a whitewashed retaining wall and stairs up from the promenade.
  for (const terrace of town.terraces) {
    const w = terrace.maxX - terrace.minX, d = terrace.maxZ - terrace.minZ, cx = (terrace.minX + terrace.maxX) / 2, cz = (terrace.minZ + terrace.maxZ) / 2;
    box(scene, cx, TERRACE_HEIGHT / 2 - .02, cz, w, TERRACE_HEIGHT - .04, d, plaster, true);
    const topGeometry = new THREE.PlaneGeometry(w, d, 48, 8).rotateX(-Math.PI / 2).translate(cx, 0, cz);
    const topUv = topGeometry.attributes.uv, topPositions = topGeometry.attributes.position;
    for (let i = 0; i < topUv.count; i++) topUv.setXY(i, (topPositions.getX(i) + HALF) / 2.7, (topPositions.getZ(i) + HALF) / 2.7);
    topGeometry.setAttribute('color', new THREE.Float32BufferAttribute(new Array(topUv.count * 3).fill(.86), 3));
    const top = new THREE.Mesh(topGeometry, groundMaterial);
    top.position.y = TERRACE_HEIGHT; top.receiveShadow = true; scene.add(top); occluders.push(top);
    box(scene, cx, TERRACE_HEIGHT - .01, terrace.minZ + .14, w, .1, .32, plaster);
  }
  for (const step of town.stairs) {
    box(scene, (step.minX + step.maxX) / 2, step.maxY / 2, (step.minZ + step.maxZ) / 2, step.maxX - step.minX, step.maxY, step.maxZ - step.minZ, plaster, true);
  }
  // Caldera edge: whitewashed parapet, then cave houses cascading down the cliff to the sea.
  const cliffY = (z) => -.25 - Math.max(0, z - HALF - .4) * .42;
  const cliffGeometry = new THREE.PlaneGeometry(160, 36, 128, 30);
  cliffGeometry.rotateX(-Math.PI / 2);
  const cliffPositions = cliffGeometry.attributes.position, cliffUv = cliffGeometry.attributes.uv;
  for (let i = 0; i < cliffPositions.count; i++) {
    const x = cliffPositions.getX(i), z = cliffPositions.getZ(i) + HALF + 18;
    cliffPositions.setXYZ(i, x, cliffY(z) + (noise3(x * .21, z * .21, 1.7) - .5) * 1.6 * Math.min(1, (z - HALF) / 4), z);
    cliffUv.setXY(i, x / 5, z / 5);
  }
  cliffGeometry.computeVertexNormals();
  const cliff = new THREE.Mesh(cliffGeometry, new THREE.MeshStandardMaterial({ color: '#b08f78', ...art.stone, normalScale: new THREE.Vector2(1.2, 1.2), roughness: 1 }));
  cliff.receiveShadow = true; scene.add(cliff);
  const outerGround = new THREE.Mesh(new THREE.PlaneGeometry(130, 82).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ color: '#8a8178', roughness: 1 }));
  outerGround.position.set(0, -.04, -9); scene.add(outerGround);
  const [terrace] = town.terraces, span = (terrace.maxX - terrace.minX) / 8;
  for (let i = 0; i < 8; i++) {
    const segment = arch.limeBox(scene, terrace.minX + (i + .5) * span, TERRACE_HEIGHT + .5 + random() * .04, HALF + .02, span + .04, 1.0, .5, .12);
    segment.rotation.z = (random() - .5) * .006;
  }
  arch.finish({ tint: LIME_TINTS[0], base: 0, damage: .35, occlude: true });
  obstacle(0, HALF, HALF * 2, .6);
  for (const [z, y, detail] of [[HALF + 4.4, -3.15, 'far'], [HALF + 11.2, -6.3, 'far']]) {
    let x = -42;
    while (x < 42) {
      const w = 4.4 + random() * 3.4, d = 5 + random() * .8, h = 3.3 + random() * .5;
      const cz = z + (random() - .5) * 1.2, cx = x + w / 2;
      arch.limeBox(scene, cx, y - 2.2, cz, w, 4.4, d, .1);
      arch.house({
        x: cx, y, z: cz, w, d, h, detail, damage: .25 + random() * .55,
        roof: random() < .45 ? 'vault' : 'parapet', upper: random() < .35, church: y > -4 && Math.abs(cx + 3) < 3.2,
        stair: random() < .3 ? (random() < .5 ? -1 : 1) : 0, vines: false,
      });
      x += w + (random() < .25 ? 1.1 : .05);
    }
  }
  function masonryProfile(parent, shape, depth, position, material, solid = false) {
    const geometry = new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: true, bevelSize: .065, bevelThickness: .06, bevelSegments: 3, steps: 2 });
    const uv = geometry.attributes.uv;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) / 2.65, uv.getY(i) / 2.65);
    geometry.computeVertexNormals();
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.copy(position);
    parent.add(mesh);
    if (solid) occluders.push(mesh);
    return mesh;
  }

  function laneVault() {
    const group = new THREE.Group();
    group.position.set(0, 0, 10.2);
    scene.add(group);
    // The arch is a visual and raycast obstacle above the route, not a navigation wall.
    const width = 4.1, half = 1.72, spring = 2.35, crown = 3.6, span = 2.6;
    const shape = new THREE.Shape();
    shape.moveTo(-width / 2, 0);
    shape.lineTo(-half, 0); shape.lineTo(-half, spring);
    for (let i = 1; i <= 28; i++) {
      const t = Math.PI * (1 - i / 28);
      shape.lineTo(Math.cos(t) * half, spring + Math.sin(t) * (crown - spring));
    }
    shape.lineTo(half, 0); shape.lineTo(width / 2, 0);
    shape.lineTo(width / 2, 4.65);
    shape.bezierCurveTo(.8, 4.7, -.9, 4.9, -width / 2, 4.79);
    shape.closePath();
    const bridge = masonryProfile(group, shape, span, new THREE.Vector3(0, 0, -span / 2), plaster, true);
    bridge.name = 'oia-barrel-vault';
    for (const side of [-1, 1]) {
      const pier = side * (half + width / 2) / 2;
      obstacle(group.position.x + pier, group.position.z, width / 2 - half + .05, span + .14);
      box(group, pier, .51, 0, width / 2 - half + .05, 1.02, span + .14, basalt);
      box(group, pier, 1.03, span / 2 + .03, width / 2 - half, .08, .11, cream);
    }
    const landing = box(group, 0, 4.62, 0, width + .12, .17, span + .27, cream);
    landing.rotation.z = -.021;
    const parapet = box(group, 0, 4.94, -span / 2 + .1, width, .59, .25, plaster, true);
    parapet.rotation.z = -.021;
    for (let i = 0; i <= 20; i++) {
      const x = (i / 20 - .5) * (width - .24);
      box(group, x, 4.91 - x * .02, span / 2 + .06, .021, .52, .028, iron);
    }
    box(group, 0, 5.18, span / 2 + .06, width - .1, .037, .058, iron).rotation.z = -.021;
  }

  // Houses stand in rows, wall to wall, each with its door on the street the plan gives it.
  const doors = [];
  for (const lot of town.houses) {
    const roll = random(), edge = Math.max(Math.abs(lot.x), Math.abs(lot.z)) > HALF - 6;
    const house = arch.house({
      x: lot.x, y: lot.y, z: lot.z, w: lot.w, d: lot.d, h: lot.h, rotation: lot.rotation, solid: true, sides: lot.sides,
      church: lot.church, tint: lot.church ? LIME_TINTS[0] : undefined, door: lot.door,
      damage: .2 + random() * .6, upper: !lot.church && lot.door && lot.h < 7 && lot.w > 3.5 && roll < .5,
      roof: !lot.church && roll > .8 ? 'vault' : 'parapet', ruin: edge && lot.door && roll > .95, vines: !lot.y,
    });
    doors.push(...house.userData.doors);
  }
  laneVault();
  for (const { x, z } of town.campanile) arch.campanile(x, z, 10.5);
  // Covered gateways: a dead lamp glows red over each, that is where they come from.
  const danger = new THREE.MeshStandardMaterial({ map: signTexture('DANGER', 'QUARANTINE ZONE', '#f4b77a'), roughness: .7, emissive: '#5a1408', emissiveIntensity: .5 });
  const alarm = new THREE.MeshBasicMaterial({ color: new THREE.Color('#ff2a12').multiplyScalar(2.4) });
  for (const { x, z, dx, dz } of GATES) {
    const rotation = Math.atan2(dx, dz), front = (out, y, side = 0) => [x + dx * (2 + out) + dz * side, y, z + dz * (2 + out) - dx * side];
    arch.gateway({ x, z, rotation });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(1.5, .75), danger);
    sign.position.set(...front(.05, 3.86, .35)); sign.rotation.y = rotation; scene.add(sign);
    const [bx, by, bz] = front(.14, 3.9, -.95);
    box(scene, bx, by, bz, .2, .26, .2, alarm).castShadow = false;
    const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: lamps.glowMap, color: '#ff3a1c', transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, fog: false }));
    glow.position.set(bx + dx * .1, by, bz + dz * .1); glow.scale.setScalar(1.7); scene.add(glow);
    animated.push((time) => { glow.material.opacity = .45 + .4 * Math.sin(time * 2.2 + x + z); });
  }
  for (const mill of town.windmills) {
    const wheel = arch.windmill(mill.x, TERRACE_HEIGHT, mill.z);
    wheel.traverse((object) => { object.userData.dynamic = true; });
    animated.push((time, dt) => { wheel.rotation.z -= dt * (.16 + .05 * Math.sin(time * .3)); });
  }
  // Second row of roofs behind the edge of the village, then the upper village climbing towards the rim.
  for (const side of [-1, 1]) for (let z = -30; z < 28; z += 9) {
    const h = 5.5 + random() * 4.5, w = 6 + random() * 2.4;
    arch.house({ x: side * (HALF + 4.5 + random() * 2), y: 0, z: z + random() * 2, w, d: 6, h, rotation: -side * Math.PI / 2, detail: 'far', damage: .3, upper: random() < .4, roof: random() < .3 ? 'vault' : 'parapet' });
  }
  for (let i = 0; i < 36; i++) {
    const row = Math.floor(i / 6), x = (i % 6 - 2.5) * 12.5 + (row % 2) * 3 - 1.5, z = -41 - row * 11;
    const y = 2.4 + row * 2.1 + 2.6 * (1 - (x / 40) ** 2);
    const w = 5.5 + random() * 3, d = 5.5 + random() * 2.5;
    arch.limeBox(scene, x, y / 2 - .3, z - .4, w + 2.5, y + .2, d + 3, .15);
    arch.house({
      x, y, z, w, d, h: 3.6 + random() * 4, rotation: 0,
      detail: 'far', damage: .3 + random() * .6, upper: random() < .4, roof: random() < .35 ? 'vault' : 'parapet',
      church: i % 11 === 4, ruin: i % 7 === 3,
    });
  }
  // Dry cistern and market canopy.
  cylinder(scene, 0, .13, -3, 1.92, 1.96, .26, oldStone, 12);
  obstacle(0, -3, 3.8, 3.8);
  const rimProfile = [[2.10,.02],[2.12,.13],[2.03,.22],[1.98,.49],[2.02,.52],[2.02,.61],[1.80,.61],[1.76,.54],[1.77,.16]]
    .map(([r, y]) => new THREE.Vector2(r, y));
  const cistern = new THREE.Mesh(new THREE.LatheGeometry(rimProfile, 12), basalt);
  cistern.position.z = -3; scene.add(cistern); occluders.push(cistern);
  for (let i = 0; i < 12; i++) {
    const a = i * Math.PI / 6;
    const joint = box(scene, Math.sin(a) * 1.9, .613, -3 + Math.cos(a) * 1.9, .018, .006, .22, oldStone);
    joint.rotation.y = a;
  }
  cylinder(scene, -.45, .35, -3, .15, .20, .31, cream);
  const spout = new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3([
    new THREE.Vector3(-.45,.42,-3), new THREE.Vector3(-.46,.86,-3), new THREE.Vector3(-.40,1.05,-3), new THREE.Vector3(-.16,1.07,-3),
  ]), 12, .028, 8, false), rust);
  scene.add(spout);
  const placeProp = createPropPlacer(scene, art.props, occluders, obstacles);
  const free = (x, z) => !isBuilt(x, z) && cellAt(x, z) !== 's';
  const blocksDoor = (x, z) => doors.some((door) => Math.hypot(x - door.x - door.dx * .9, z - door.z - door.dz * .9) < 1.15);
  // Props inside houses, on stairs or in front of a door are skipped; props on the terrace sit on its paving.
  const place = (id, x, z, options = {}) => free(x, z) && !(options.block && blocksDoor(x, z)) ? placeProp(id, x, z, { ...options, y: (options.y ?? 0) + floorAt(x, z) }) : null;
  // Cover is built from stacked, scanned crates rather than single boxes.
  function stack(x, z, angle, pieces) {
    if (blocksDoor(x, z)) return;
    const c = Math.cos(angle), s = Math.sin(angle);
    for (const [id, lx, lz, y = 0, rotation = 0, options = {}] of pieces) {
      place(id, x + lx * c + lz * s, z - lx * s + lz * c, { y, rotation: angle + rotation, solid: true, block: true, pad: .08, ...options });
    }
  }
  const CRATES = [
    ['wooden_military_crate', 0, -.27], ['wooden_military_crate', 0, .27, 0, .02],
    ['wooden_military_crate', .03, -.27, .46, -.03], ['wooden_military_crate', -.02, .27, .46, .04], ['wooden_military_crate', .05, 0, .92, .12],
  ];
  const MUNITIONS = [
    ['old_military_crate', 0, 0], ['old_military_crate', .04, 0, .3, .05], ['old_military_crate', -.03, .02, .6, -.04],
    ['ammo_box', -.4, .1, .9, 1.4], ['ammo_box', -.2, .15, .9, 1.6],
  ];
  const BOXES = [['wooden_crate_02', 0, 0], ['wooden_crate_02', .55, 0, 0, .05], ['wooden_crate_02', .25, .02, .46, -.04]];
  const DRUMS = [['barrel_03', 0, 0], ['Barrel_01', .62, .12, 0, .7], ['Barrel_02', -.18, .6, 0, 2.1]];
  const market = (x, z, angle) => stack(x, z, angle, [['wooden_crate_01', 0, 0], ['wooden_crate_01', .02, 0, .35, .08], ['wooden_crate_01', .62, 0, 0, -.05], ['plastic_crate_01', -.6, 0, 0, .1], ['plastic_crate_01', -.58, .02, .3, -.05]]);

  // Church square: cover in the corners, the ring around the cistern stays clear for running circles.
  stack(5.2, -9.4, .5, CRATES); stack(-5.4, 1.4, -.35, MUNITIONS); stack(5.9, 1.9, .2, DRUMS); stack(-6.1, -9.6, 1.1, BOXES);
  place('painted_wooden_bench', -2.6, 4.9, { rotation: Math.PI, scale: 1.15, solid: true, block: true });
  // West yard: an old olive tree in a round stone bed, seats and the medical cart.
  const TREE = { x: -20, z: -3 };
  const bedProfile = [[1.62, 0], [1.66, .1], [1.6, .5], [1.6, .58], [1.3, .58], [1.26, .42], [0, .42]].map(([r, y]) => new THREE.Vector2(r, y));
  const bed = new THREE.Mesh(new THREE.LatheGeometry(bedProfile, 28), plaster);
  bed.position.set(TREE.x, 0, TREE.z); bed.castShadow = bed.receiveShadow = true; scene.add(bed); occluders.push(bed);
  obstacles.push({ minX: TREE.x - 1.45, maxX: TREE.x + 1.45, minZ: TREE.z - 1.45, maxZ: TREE.z + 1.45, maxY: .58 });
  placeProp('island_tree_02', TREE.x, TREE.z, { y: .4, scale: 1.45, rotation: .6 }); obstacle(TREE.x, TREE.z, .7, .7);
  for (const [a, r] of [[.4, 1], [2.2, .9], [4.1, 1.05]]) placeProp('shrub_04', TREE.x + Math.cos(a) * r, TREE.z + Math.sin(a) * r, { y: .4, scale: 1.1, rotation: a });
  place('painted_wooden_bench', -20, -6.9, { rotation: 0, scale: 1.15, solid: true, block: true });
  place('painted_wooden_bench', -23.4, -5.6, { rotation: .9, scale: 1.15, solid: true, block: true });
  place('painted_wooden_table', -17.2, .4, { rotation: .3, solid: true, block: true });
  place('plastic_monobloc_chair_01', -18.3, .9, { rotation: 1.9 }); place('plastic_monobloc_chair_01', -16.6, 1.5, { rotation: 3.4, tilt: [-1.52, .1] });
  place('antique_ceramic_vase_01', -14.7, -7.2, { scale: 2.1, rotation: .4, solid: true, block: true });
  place('antique_ceramic_vase_01', -15.5, -6.9, { scale: 1.7, rotation: -.25, tilt: [1.42, .12] });
  place('ceramic_pot', -14.8, -6.3, { scale: 1.25, rotation: 1.1 }); place('ceramic_pot', -17.1, .35, { y: .96, scale: .55, rotation: 2 });
  // East yard: an abandoned car under its tarp, a drum stove still burning, oil and tyres.
  place('covered_car', 19.6, -4.4, { rotation: 1.35, solid: true, block: true, pad: .05 });
  place('barrel_stove', FIRE.x, FIRE.z, { rotation: .5, solid: true, block: true });
  for (const [x, z, options] of [[16.9, -5.6, { rotation: .4 }], [22.6, -6.2, { tilt: [Math.PI / 2, 0], rotation: .3 }], [22.65, -6.15, { y: .17, tilt: [Math.PI / 2, .05], rotation: 1.1 }]]) place('old_tyre', x, z, options);
  place('portable_generator', 24.6, -6.4, { rotation: -.4, solid: true, block: true });
  stack(17, .7, .3, DRUMS); stack(15.2, 1.2, .1, [['metal_jerrycan', 0, 0], ['metal_jerrycan', .3, .1, 0, .6]]);
  place('metal_jerrycan', 24.9, -5.5, { rotation: 1.9 });
  // Market lane in the north: goods along the walls, one side always passable.
  market(-19.6, -25.35, .04); market(4.6, -25.3, -.03); market(11.2, -19.4, 1.5);
  place('CoffeeCart_01', -5.6, -25.3, { rotation: .06, solid: true, block: true });
  stack(-13.4, -22.75, .1, DRUMS.slice(0, 2)); stack(6.6, -22.7, 0, BOXES.slice(0, 2));
  place('wooden_barrels_01', 10.9, -25, { rotation: 0, solid: true, block: true });
  stack(15.6, -21.3, .2, BOXES); stack(24.9, -21.2, .9, DRUMS); place('concrete_road_barrier', 18.2, -18.8, { rotation: .08, scale: 1.2, solid: true, block: true });
  // Promenade below the terrace: road blocks as cover.
  for (const [x, z, rotation] of [[-6.4, 16.2, .25], [6.8, 17.9, -.3], [-15.2, 17.6, 1.35], [15.6, 16.6, 1.75]]) place('concrete_road_barrier', x, z, { rotation, scale: 1.2, solid: true, block: true });
  stack(-10.8, 20.9, 0, CRATES.slice(0, 4)); stack(11.4, 20.9, 0, BOXES); place('dead_tree_trunk_02', -23.6, 21, { rotation: .15, solid: true, block: true });
  // Terrace: a small taverna under a striped canopy, trees and planters.
  const TAVERNA = { x: 5.4, z: 28.2 };
  // The thin poles do not block anybody: the infected would only get caught on them.
  for (const x of [-3, 3]) for (const z of [-2, 2]) cylinder(scene, TAVERNA.x + x, TERRACE_HEIGHT + 1.45, TAVERNA.z + z, 0.045, 0.05, 2.9, iron, 6);
  const canopyGeometry = new THREE.PlaneGeometry(6.4, 4.5, 16, 12); canopyGeometry.rotateX(-Math.PI / 2);
  const canopyPositions = canopyGeometry.attributes.position, canopyColors = [], canopyIndices = [];
  for (let i = 0; i < canopyPositions.count; i++) {
    const x = canopyPositions.getX(i), z = canopyPositions.getZ(i);
    canopyPositions.setY(i, -0.22 * (1 - (x / 3.2) ** 2) + Math.sin(x * 8 + z * 2) * 0.03);
    const color = new THREE.Color(Math.floor((x + 3.2) / 0.8) % 2 ? '#5d7f93' : '#c8c0a2');
    canopyColors.push(color.r, color.g, color.b);
  }
  for (let i = 0; i < canopyGeometry.index.count; i += 3) {
    const a = canopyGeometry.index.getX(i), b = canopyGeometry.index.getX(i + 1), c = canopyGeometry.index.getX(i + 2);
    if (canopyPositions.getX(a) > 2 && canopyPositions.getZ(a) > 0.8) continue;
    canopyIndices.push(a, b, c);
  }
  canopyGeometry.setIndex(canopyIndices); canopyGeometry.setAttribute('color', new THREE.Float32BufferAttribute(canopyColors, 3)); canopyGeometry.computeVertexNormals();
  const canopy = new THREE.Mesh(canopyGeometry, new THREE.MeshStandardMaterial({ vertexColors: true, side: THREE.DoubleSide, roughness: 1 }));
  canopy.position.set(TAVERNA.x, TERRACE_HEIGHT + 2.95, TAVERNA.z); canopy.rotation.z = 0.05; canopy.castShadow = true; scene.add(canopy);
  for (const [x, z, turn] of [[-1.4, -.4, .1], [1.5, .5, -.2]]) {
    place('painted_wooden_table', TAVERNA.x + x, TAVERNA.z + z, { rotation: turn, solid: true, block: true });
    place('plastic_monobloc_chair_01', TAVERNA.x + x - .3, TAVERNA.z + z + 1.05, { rotation: Math.PI + turn }); place('plastic_monobloc_chair_01', TAVERNA.x + x + .3, TAVERNA.z + z - 1, { rotation: turn - .4, ...(x > 0 ? { tilt: [-1.52, .1] } : {}) });
    place('ceramic_pot', TAVERNA.x + x + .2, TAVERNA.z + z, { y: .96, scale: .5, rotation: 2 });
  }
  for (const [x, z, scale] of [[-23.4, 28.6, 1.2], [23.6, 29.4, 1.15], [-6.5, 29.8, 1.1]]) { place('island_tree_02', x, z, { rotation: x, scale }); obstacle(x, z, .5, .5); }
  for (const [x, z] of [[-10.4, 24.6], [-3.4, 21.2], [3.4, 21.2], [-7.4, 13.3], [7.4, 5.2], [-21, 31], [20.6, 31]]) {
    if (blocksDoor(x, z) || !free(x, z)) continue;
    place('planter_pot_clay', x, z, { scale: 2.2, rotation: x * z, solid: true, block: true });
    place('shrub_04', x, z, { y: .4, scale: 1.3, rotation: x });
  }
  // Leftovers of the evacuation, always against a wall.
  for (const [x, z, rotation] of [[-25.6, -20.4, Math.PI / 2], [25.6, -9.6, -Math.PI / 2], [-11.6, 9, Math.PI / 2], [11.6, 12.5, -Math.PI / 2], [-8.6, -15.4, -Math.PI / 2]]) place('metal_trash_can', x, z, { rotation, solid: true, block: true });
  for (const [x, z, rotation] of [[-25.5, -21.3, .3], [-25.2, -22, 2], [25.4, -8.7, 1], [-11.5, 9.9, .7], [11.5, 13.3, 2.6], [-8.8, -14.4, 1.7], [-1.6, 7.4, 4], [25.3, 20.9, 1]]) place('trashbag', x, z, { rotation });
  for (const [x, z, rotation] of [[8.45, -14.4, Math.PI / 2], [-22.5, 12, -Math.PI / 2], [22.45, 9, Math.PI / 2]]) place('utility_box_01', x, z, { rotation, solid: true, block: true });
  for (let i = 0; i < 12; i++) {
    const angle = random() * Math.PI * 2, radius = random() * 1.6 + 2.4;
    place('rock_07', 19.6 + Math.cos(angle) * radius, -4.4 + Math.sin(angle) * radius * .6, { scale: .7 + random() * 1.3, rotation: random() * 6.3 });
  }
  for (let i = 0; i < 60; i++) {
    const x = (random() - .5) * 52, z = -26 + random() * 57;
    place(i % 3 ? 'rock_07' : 'namaqualand_stones_01', x, z, { scale: i % 3 ? .4 + random() * .7 : .7 + random() * .5, rotation: random() * 6.3 });
  }
  // Weeds grow where a wall meets the street.
  for (const { x, z, dx, dz, w, d, y } of town.houses) if (!y && random() < .5) {
    const side = (random() < .5 ? -1 : 1) * (w / 2 - .4), out = d / 2 + .12;
    place('weed_plant_02', x + dx * out + dz * side, z + dz * out - dx * side, { rotation: Math.atan2(dx, dz), scale: .8 + random() * .4 });
  }
  for (const [x, z] of [[-6, HALF + 10], [9, HALF + 6], [-20, HALF + 5]]) placeProp('sand_rocks_small_01', x, z, { y: cliffY(z) - .3, rotation: x, scale: 1.4 });
  placeProp('coast_rocks_02', -8, HALF + 22, { y: -8.2, rotation: .3 });

  // Street lamps stand on the corners. Many have failed: islands of light with real darkness in between.
  const litGlass = new THREE.MeshBasicMaterial({ color: new THREE.Color('#ffc682').multiplyScalar(2.8) }), deadGlass = new THREE.MeshStandardMaterial({ color: '#3a3a34', roughness: .25 });
  const setGlass = (object, material) => object?.traverse((mesh) => { if (mesh.isMesh && /glass/.test(mesh.material.name)) { mesh.material = material; mesh.castShadow = false; } });
  for (const [x, z, options = {}] of [
    [-7.3, -8.5], [7.3, -8.5, { dead: true }], [-7.3, 2.6, { dead: true }], [7.3, 2.6],
    [-22.5, -22.5], [-8.5, -22.5, { dead: true }], [8.5, -22.5], [22.5, -17.5, { dead: true }],
    [-22.5, -11.5, { dead: true }], [22.5, -11.5, { flicker: .45 }], [-22.5, 5.5], [22.5, 5.5],
    [-9, 21.4], [9, 21.4, { dead: true }], [-23, 14.6, { dead: true }], [-10, 26.6, { dead: true }], [10.2, 26.6],
  ]) {
    const floor = floorAt(x, z), post = place('street_lamp_01', x, z, { rotation: Math.abs(x) > 20 ? Math.PI / 2 : 0, solid: true });
    obstacle(x, z, .35, .35); setGlass(post, options.dead ? deadGlass : litGlass);
    if (!options.dead) lamps.lamp(x, floor + 3.32, z, options);
  }
  // Narrow lanes have lanterns on the wall instead of posts.
  for (const [x, z, side, y = 2.75, lit = true] of [[-8, -17, -1], [8, -17, 1, 2.75, false], [-8, 10.4, -1, 2.75, false], [8, 10.4, 1], [-2, 12.6, 1, 2.2], [22, -14.6, 1, 2.75, false]]) {
    const lantern = placeProp('street_lamp_02', x + side * .41, z, { y, rotation: side * Math.PI / 2 });
    setGlass(lantern, lit ? litGlass : deadGlass);
    if (lit) lamps.lamp(x + side * .62, y + 1.02, z, { intensity: 15, distance: 11, glow: 2 });
  }
  // Festoon lights left over from the last summer season.
  const bulb = new THREE.MeshBasicMaterial({ color: new THREE.Color('#ffc987').multiplyScalar(2.2) }), bulbs = new THREE.SphereGeometry(.045, 8, 6);
  function festoon(from, to, sag, count) {
    const curve = new THREE.QuadraticBezierCurve3(new THREE.Vector3(...from), new THREE.Vector3(...from).lerp(new THREE.Vector3(...to), .5).setY((from[1] + to[1]) / 2 - sag * 2), new THREE.Vector3(...to));
    scene.add(new THREE.Mesh(new THREE.TubeGeometry(curve, 24, 0.011, 4, false), cableMaterial));
    for (let i = 1; i < count; i++) {
      if (random() < .28) continue;
      const mesh = new THREE.Mesh(bulbs, bulb); mesh.position.copy(curve.getPoint(i / count)); mesh.position.y -= .07; mesh.castShadow = false; scene.add(mesh);
    }
  }
  festoon([-8, 4.4, -6.5], [8, 4.5, .5], .55, 26); festoon([-8, 4.4, .5], [8, 4.5, -6.5], .6, 26);
  festoon([2.4, 3.75, 26.2], [8.4, 3.75, 26.2], .15, 12); festoon([2.4, 3.75, 30.2], [8.4, 3.75, 30.2], .15, 12);
  lamps.lamp(TAVERNA.x, TERRACE_HEIGHT + 2.5, TAVERNA.z, { intensity: 9, distance: 9, glow: 0 });
  const smokeCanvas = document.createElement('canvas'); smokeCanvas.width = smokeCanvas.height = 128;
  const smokeContext = smokeCanvas.getContext('2d');
  const smokeGradient = smokeContext.createRadialGradient(64, 64, 0, 64, 64, 64);
  smokeGradient.addColorStop(0, 'rgba(255,255,255,.55)'); smokeGradient.addColorStop(0.35, 'rgba(255,255,255,.3)'); smokeGradient.addColorStop(1, 'rgba(255,255,255,0)');
  smokeContext.fillStyle = smokeGradient; smokeContext.fillRect(0, 0, 128, 128);
  const smokeMap = new THREE.CanvasTexture(smokeCanvas);
  const smoke = new THREE.Group(); scene.add(smoke);
  for (let i = 0; i < 18; i++) {
    const material = new THREE.SpriteMaterial({ map: smokeMap, color: '#171614', opacity: 0.3, transparent: true, depthWrite: false });
    const sprite = new THREE.Sprite(material); smoke.add(sprite);
    animated.push((time) => {
      const phase = ((time * 0.6 + i * 0.65) % 12) / 12;
      sprite.position.set(FIRE.x + phase * 4 + Math.sin(i * 5 + time * 0.15) * 0.35, 1.3 + phase * 10, FIRE.z + phase * 0.6);
      sprite.scale.setScalar(1.2 + phase * 4);
      sprite.material.opacity = Math.sin(phase * Math.PI) * 0.3;
      sprite.material.rotation = i + time * 0.04;
    });
  }
  const flameMaterial = new THREE.SpriteMaterial({ map: smokeMap, color: new THREE.Color('#ff9f3c').multiplyScalar(2.5), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false });
  const flame = new THREE.Sprite(flameMaterial); flame.position.set(FIRE.x, 1.35, FIRE.z); flame.scale.set(0.8, 1.4, 1); smoke.add(flame);
  animated.push((time) => { flame.scale.set(0.7 + Math.sin(time * 13) * 0.12, 1.4 + Math.sin(time * 19) * 0.2, 1); });
  const { light: fireLight } = lamps.lamp(FIRE.x, 1.7, FIRE.z, { color: '#ff8a3a', intensity: 16, distance: 11, glow: 0, dynamic: true });
  // Unlit means intensity 0: hiding the light would recompile every material in town.
  fireLight.userData.lit = true;
  animated.push((time) => { fireLight.intensity = fireLight.userData.lit ? 15 + Math.sin(time * 11) * 2.2 + Math.sin(time * 23.7) * 1.4 : 0; });
  const scorchCanvas = document.createElement('canvas'); scorchCanvas.width = scorchCanvas.height = 128;
  const scorchContext = scorchCanvas.getContext('2d'), scorchGradient = scorchContext.createRadialGradient(64, 64, 8, 64, 64, 64);
  scorchGradient.addColorStop(0, '#222729d9'); scorchGradient.addColorStop(0.5, '#30363288'); scorchGradient.addColorStop(1, '#30363200');
  scorchContext.fillStyle = scorchGradient; scorchContext.fillRect(0, 0, 128, 128);
  const scorch = new THREE.MeshBasicMaterial({ color: '#000000', map: new THREE.CanvasTexture(scorchCanvas), transparent: true, depthWrite: false });
  for (const [x, z, size] of [[FIRE.x, FIRE.z, 4], [19.6, -4.4, 6.5], [-4.6, -8, 3.5], [16, -20, 4], [-12, 17, 4]]) {
    const mark = new THREE.Mesh(new THREE.PlaneGeometry(size, size), scorch);
    mark.rotation.x = -Math.PI / 2; mark.position.set(x, 0.012, z); scene.add(mark);
  }
  // Cables across the lanes.
  for (const [from, to] of [[[-14, 5.6, -10], [-22, 5.2, -14]], [[14, 6, 4], [22, 5.6, 8]], [[-12, 5.8, 8], [-8, 5.6, 11]], [[8, 5.8, -18], [12, 5.4, -23]]]) {
    const curve = new THREE.CatmullRomCurve3([new THREE.Vector3(...from), new THREE.Vector3((from[0] + to[0]) / 2, Math.min(from[1], to[1]) - .5, (from[2] + to[2]) / 2), new THREE.Vector3(...to)]);
    scene.add(new THREE.Mesh(new THREE.TubeGeometry(curve, 24, 0.016, 4, false), cableMaterial));
  }
  const bannerCanvas = document.createElement('canvas'); bannerCanvas.width = 1024; bannerCanvas.height = 128;
  const bannerContext = bannerCanvas.getContext('2d');
  bannerContext.fillStyle = '#89795e'; bannerContext.fillRect(0, 0, 1024, 128);
  bannerContext.fillStyle = '#372f29';
  bannerContext.textAlign = 'center';
  bannerContext.font = 'bold 42px Arial'; bannerContext.fillText('ΑΠΑΓΟΡΕΥΕΤΑΙ Η ΔΙΕΛΕΥΣΗ', 512, 56);
  bannerContext.font = 'bold 22px Arial'; bannerContext.fillText('QUARANTINE PERIMETER', 512, 96);
  for (let i = 0; i < 1800; i++) {
    bannerContext.fillStyle = `rgba(27,30,27,${random() * 0.15})`;
    bannerContext.fillRect(random() * 1024, random() * 128, random() * 6 + 1, random() * 4 + 1);
  }
  const bannerMap = new THREE.CanvasTexture(bannerCanvas); bannerMap.colorSpace = THREE.SRGBColorSpace;
  const bannerGeometry = new THREE.PlaneGeometry(11, 0.71, 48, 4), bannerPositions = bannerGeometry.attributes.position;
  for (let i = 0; i < bannerPositions.count; i++) {
    const x = bannerPositions.getX(i), y = bannerPositions.getY(i);
    bannerPositions.setY(i, y - 0.4 * (1 - (x / 5.5) ** 2) - (y < 0 ? Math.sin(x * 17) * 0.05 + Math.sin(x * 2.2) * .082 * Math.abs(y) : 0));
    bannerPositions.setZ(i, Math.sin(x * 4.5) * 0.06);
  }
  bannerGeometry.computeVertexNormals();
  const banner = new THREE.Mesh(bannerGeometry, new THREE.MeshStandardMaterial({ map: bannerMap, side: THREE.DoubleSide, roughness: 1 }));
  banner.position.set(0, 4.75, 3.9); banner.castShadow = true; scene.add(banner);
  for (const x of [-1, 1]) scene.add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.LineCurve3(new THREE.Vector3(x * 5.5, 5.1, 3.9), new THREE.Vector3(x * 8, 4.9, 1.9)), 1, .012, 4), cableMaterial));
  // Supply cart against a wall. facing: direction its front looks, [x, z].
  function station(x, z, type, [fx, fz]) {
    const medical = type === 'health', color = medical ? '#c8f0d2' : '#ffd08a', rotation = Math.atan2(fx, fz);
    const at = (side, out = 0) => [x + fz * side + fx * out, z - fx * side + fz * out];
    const put = (id, side, out, options = {}) => place(id, ...at(side, out), { ...options, rotation: (options.rotation ?? 0) + rotation });
    place('tool_cart', x, z, { rotation, solid: true });
    obstacle(x, z, fx ? .8 : 1.4, fx ? 1.4 : .8);
    if (medical) {
      put('medical_box', -.25, -.05, { y: .96, rotation: .08 }); put('medical_box', -.22, -.03, { y: 1.06, rotation: -.12 }); put('plastic_jerrycan', .38, 0, { y: .96, rotation: 1.7, scale: .8 });
    } else {
      for (let i = 0; i < 4; i++) put('ammo_box', -.42 + i * .2, (i % 2) * .08, { y: .96, rotation: Math.PI / 2 + (i - 1.5) * .06 });
      put('ammo_box', .33, -.02, { y: .96, rotation: .2, tilt: [0, Math.PI / 2] });
    }
    // A lit sign on the wall above makes it easy to find in the dark.
    const map = signTexture(medical ? '+ MED' : 'AMMO', 'EMERGENCY SUPPLIES', color);
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(1.5, 0.75), new THREE.MeshBasicMaterial({ map, color: new THREE.Color(1.7, 1.7, 1.7) }));
    const [sx, sz] = at(0, -.4); sign.position.set(sx, 2.35, sz); sign.rotation.y = rotation; scene.add(sign);
    const [lx, lz] = at(0, .5);
    lamps.lamp(lx, 2.4, lz, { color: medical ? '#7dffb0' : '#ffb04a', intensity: medical ? 4 : 6, distance: 8, glow: 0 });
    stations.push({ x, z, type });
  }
  station(-14.72, -3, 'health', [-1, 0]); station(14.72, -3, 'ammo', [1, 0]);

  const ashCount = 260;
  const positions = new Float32Array(ashCount * 3);
  for (let i = 0; i < ashCount; i++) { positions[i * 3] = (random() - 0.5) * 70; positions[i * 3 + 1] = random() * 18; positions[i * 3 + 2] = (random() - 0.5) * 70; }
  const ashGeometry = new THREE.BufferGeometry(); ashGeometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  const ash = new THREE.Points(ashGeometry, new THREE.PointsMaterial({ size: 0.034, color: '#6d7788', transparent: true, opacity: 0.3, depthWrite: false }));
  ash.frustumCulled = false; scene.add(ash);
  animated.push((time, dt) => {
    if (!ash.visible) return;
    for (let i = 0; i < ashCount; i++) {
      positions[i * 3] += dt * 0.35; positions[i * 3 + 1] -= dt * 0.22;
      if (positions[i * 3 + 1] < 0) positions[i * 3 + 1] = 18;
      if (positions[i * 3] > 35) positions[i * 3] = -35;
    }
    ashGeometry.attributes.position.needsUpdate = true;
  });
  lamps.finish();
  // Batch static architecture by material; preserve detached collision meshes for ray tests. Large batches are also cut into
  // map sectors, so whatever is behind a player's back is never drawn.
  scene.updateMatrixWorld(true);
  const batches = new Map(), staticMeshes = [], detailMeshes = [];
  scene.traverse((object) => {
    if (!object.isMesh || object.userData.dynamic) return;
    const geometry = object.geometry.index ? object.geometry.toNonIndexed() : object.geometry.clone();
    geometry.applyMatrix4(object.matrixWorld); geometry.computeBoundingBox();
    if (!batches.has(object.material)) batches.set(object.material, []);
    batches.get(object.material).push(geometry); staticMeshes.push(object);
  });
  for (const mesh of staticMeshes) mesh.removeFromParent();
  const middle = new THREE.Vector3(), edge = HALF + 1;
  const sectorOf = (geometry) => {
    geometry.boundingBox.getCenter(middle);
    // Scenery outside the village casts no shadow into it.
    if (Math.abs(middle.x) > edge || Math.abs(middle.z) > edge) return middle.z < -edge ? 'north' : middle.z > edge ? 'south' : 'sides';
    return `${Math.floor((middle.x + edge) / (edge * 2) * 3)},${Math.floor((middle.z + edge) / (edge * 2) * 3)}`;
  };
  for (const [material, geometries] of batches) {
    const sectors = new Map(), corners = geometries.reduce((sum, geometry) => sum + geometry.attributes.position.count, 0);
    for (const geometry of geometries) {
      const sector = sectorOf(geometry), key = corners > 60000 || (!sector.includes(',') && corners > 15000) ? sector : 'village';
      if (!sectors.has(key)) sectors.set(key, []);
      sectors.get(key).push(geometry);
    }
    for (const [key, parts] of sectors) {
      const mesh = new THREE.Mesh(mergeGeometries(parts), material);
      mesh.castShadow = !material.transparent && !material.isMeshBasicMaterial && material !== cableMaterial && !/^(weed|rock|namaqualand)/.test(material.name) && (key === 'village' || key.includes(','));
      mesh.receiveShadow = true; scene.add(mesh);
      if (material.userData.mapDetail) detailMeshes.push(mesh);
    }
    geometries.forEach((geometry) => geometry.dispose());
  }
  const collisionGeometries = new Set(occluders.map((mesh) => mesh.geometry));
  const unusedGeometries = new Set(staticMeshes.map((mesh) => mesh.geometry).filter((geometry) => !collisionGeometries.has(geometry)));
  unusedGeometries.forEach((geometry) => geometry.dispose());
  return { obstacles, occluders, stations, moon, lamps, ash, smoke, fireLight, ground, detailMeshes, update: (time, dt) => animated.forEach((fn) => fn(time, dt)) };
}

