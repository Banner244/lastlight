import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { SCALE } from './scale.js';

// Oia lime washes: mostly white, with the ochre, rust and rose houses typical of the village.
export const LIME_TINTS = ['#f6f1e7', '#f2ece0', '#eee7d9', '#f4ead2', '#f0dcb8', '#e8c595', '#e9b48e', '#efd2bd', '#f1e2bd'];
const PAINT_COLORS = ['#2f5f7c', '#2a4d60', '#4c7a8e', '#56765a', '#7b352d', '#8c6a3e', '#39505a', '#a1503b'];
const STOREY = 3.5;
const DOOR_WIDTH = 1.42, DOOR_HEIGHT = 2.55;

function hash3(x, y, z) {
  const s = Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453;
  return s - Math.floor(s);
}

export function noise3(x, y, z) {
  const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
  let fx = x - ix, fy = y - iy, fz = z - iz;
  fx = fx * fx * (3 - 2 * fx); fy = fy * fy * (3 - 2 * fy); fz = fz * fz * (3 - 2 * fz);
  const lerp = (a, b, t) => a + (b - a) * t;
  const plane = (z0) => lerp(
    lerp(hash3(ix, iy, z0), hash3(ix + 1, iy, z0), fx),
    lerp(hash3(ix, iy + 1, z0), hash3(ix + 1, iy + 1, z0), fx), fy);
  return lerp(plane(iz), plane(iz + 1), fz);
}

function projectUV(geometry, size) {
  const p = geometry.attributes.position, n = geometry.attributes.normal;
  const uv = new Float32Array(p.count * 2);
  for (let i = 0; i < p.count; i++) {
    const nx = Math.abs(n.getX(i)), ny = Math.abs(n.getY(i)), nz = Math.abs(n.getZ(i));
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    const [u, v] = ny >= nx && ny >= nz ? [x, z] : nx >= nz ? [z, y] : [x, y];
    uv[i * 2] = u / size; uv[i * 2 + 1] = v / size;
  }
  geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  return geometry;
}

function canvasTexture(size, draw) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  draw(canvas.getContext('2d'), size);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

function createLimeMaterial(art) {
  const material = new THREE.MeshStandardMaterial({
    map: art.lime.map, normalMap: art.lime.normalMap, roughnessMap: art.lime.roughnessMap,
    normalScale: new THREE.Vector2(.95, .95), roughness: .97, vertexColors: true,
  });
  material.onBeforeCompile = (shader) => {
    shader.uniforms.stoneMap = { value: art.stone.map };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
        attribute vec2 weathering;
        varying vec2 vWeather;
        varying vec3 vLimeWorld;
        varying vec3 vLimeNormal;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vWeather = weathering;
        vLimeWorld = (modelMatrix * vec4(transformed, 1.)).xyz;
        vLimeNormal = normalize(mat3(modelMatrix) * objectNormal);`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        uniform sampler2D stoneMap;
        varying vec2 vWeather;
        varying vec3 vLimeWorld;
        varying vec3 vLimeNormal;
        float limeHash(vec3 p){return fract(sin(dot(p,vec3(127.1,311.7,74.7)))*43758.5453);}
        float limeNoise(vec3 p){vec3 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);
          return mix(mix(mix(limeHash(i),limeHash(i+vec3(1,0,0)),f.x),mix(limeHash(i+vec3(0,1,0)),limeHash(i+vec3(1,1,0)),f.x),f.y),
            mix(mix(limeHash(i+vec3(0,0,1)),limeHash(i+vec3(1,0,1)),f.x),mix(limeHash(i+vec3(0,1,1)),limeHash(i+vec3(1,1,1)),f.x),f.y),f.z);}`)
      .replace('#include <color_fragment>', `
        // Neutralise the photo texture, then tint it per house; stone shows where plaster has spalled.
        vec3 limeTex = diffuseColor.rgb / vec3(.205, .168, .098);
        vec3 lime = mix(vec3(1.), mix(vec3(dot(limeTex, vec3(.3333))), limeTex, .2), .38) * .9;
        vec3 P = vLimeWorld;
        float broad = limeNoise(P * .42), fine = limeNoise(P * 2.6);
        lime *= .88 + .17 * broad + .05 * fine;
        float damp = 1. - smoothstep(0., .75 + broad * 1.25, vWeather.x);
        float run = P.x * .93 + P.z * 1.07;
        float streak = smoothstep(.56, .9, limeNoise(vec3(run * 3.3, P.y * .16, 4.))) * smoothstep(.15, .7, limeNoise(vec3(run * .6, P.y * .45, 9.)));
        vec3 an = abs(normalize(vLimeNormal));
        float upward = smoothstep(.6, .9, an.y);
        lime = mix(lime, lime * vec3(.66, .62, .56), damp * .6);
        lime *= 1. - streak * (1. - upward) * .22 * vec3(.92, .96, 1.);
        lime *= mix(1., .84 + .16 * fine, upward);
        lime *= vColor.rgb;
        vec2 stoneUv = an.y > .6 ? P.xz : (an.x > an.z ? P.zy : P.xy);
        float patchNoise = limeNoise(P * 1.25 + 7.) * .66 + limeNoise(P * 4.1) * .34;
        float threshold = 1.04 - vWeather.y * .3 - damp * vWeather.y * .1;
        float rim = smoothstep(threshold - .045, threshold, patchNoise);
        float exposed = smoothstep(threshold, threshold + .012, patchNoise);
        vec3 stone = texture2D(stoneMap, stoneUv * .5).rgb * vec3(1.18, 1.02, .92);
        lime *= 1. - rim * (1. - exposed) * .5;
        diffuseColor.rgb = mix(lime, stone, exposed);`);
  };
  material.customProgramCacheKey = () => 'oia-lime-v2';
  return material;
}

export function createArchitecture(scene, art, occluders, random) {
  const lime = createLimeMaterial(art);
  const woodMaps = { normalMap: art.wood.normalMap, roughnessMap: art.wood.roughnessMap };
  const paints = PAINT_COLORS.map((color) => new THREE.MeshStandardMaterial({ color, ...woodMaps, normalScale: new THREE.Vector2(.7, .7), roughness: .86 }));
  const bareWood = new THREE.MeshStandardMaterial({ color: '#a79a83', ...art.wood, normalScale: new THREE.Vector2(.9, .9), roughness: .96 });
  const charred = new THREE.MeshStandardMaterial({ color: '#3c342c', ...art.wood, normalScale: new THREE.Vector2(1, 1), roughness: 1 });
  const glass = new THREE.MeshStandardMaterial({ color: '#1c2326', roughness: .06, metalness: .25, envMapIntensity: 1.8 });
  // Rooms where somebody left the light on.
  const litGlass = ['#ffb45e', '#ff9d42', '#ffcf8a'].map((color, i) => new THREE.MeshStandardMaterial({ color: '#2a1c10', emissive: color, emissiveIntensity: [1.5, 0.8, 1.1][i], roughness: .25 }));
  const voidMaterial = new THREE.MeshStandardMaterial({ color: '#0f0c0a', roughness: 1 });
  const iron = new THREE.MeshStandardMaterial({ color: '#2a2a27', roughness: .6, metalness: .65 });
  const rust = new THREE.MeshStandardMaterial({ color: '#6b432d', ...art.plaster, normalScale: new THREE.Vector2(.5, .5), roughness: .9, metalness: .3 });
  const bronze = new THREE.MeshStandardMaterial({ color: '#5b5034', roughness: .42, metalness: .9 });
  const stoneStep = new THREE.MeshStandardMaterial({ color: '#d2cbc0', ...art.stone, normalScale: new THREE.Vector2(.8, .8), roughness: .92 });
  const domeBlue = new THREE.MeshStandardMaterial({ color: '#2c5878', normalMap: art.plaster.normalMap, normalScale: new THREE.Vector2(.55, .55), roughness: .66 });
  const terracotta = new THREE.MeshStandardMaterial({ color: '#99583e', normalMap: art.plaster.normalMap, normalScale: new THREE.Vector2(.4, .4), roughness: .95 });
  const bark = new THREE.MeshStandardMaterial({ color: '#3d3127', roughness: 1 });
  const leaves = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .95, side: THREE.DoubleSide });
  const cable = new THREE.MeshStandardMaterial({ color: '#181a19', roughness: .8 });
  const lampGlass = new THREE.MeshStandardMaterial({ color: '#c9b98f', roughness: .3, transparent: true, opacity: .55 });
  const lampGlow = new THREE.MeshBasicMaterial({ color: new THREE.Color('#ffc27a').multiplyScalar(2.6) });
  // Light a small lamp throws on the wall behind it: far cheaper than a real light at every door.
  const wallGlow = new THREE.MeshBasicMaterial({
    map: canvasTexture(128, (ctx) => {
      const g = ctx.createRadialGradient(64, 58, 0, 64, 64, 64);
      g.addColorStop(0, 'rgba(255,176,98,.62)'); g.addColorStop(.25, 'rgba(255,158,78,.3)'); g.addColorStop(.6, 'rgba(255,140,60,.08)'); g.addColorStop(1, 'rgba(255,130,50,0)');
      ctx.fillStyle = g; ctx.fillRect(0, 0, 128, 128);
    }),
    transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4,
  });
  const soot = new THREE.MeshStandardMaterial({
    map: canvasTexture(256, (ctx, size) => {
      for (let i = 0; i < 26; i++) {
        const x = size / 2 + (random() - .5) * size * .35, y = size * (.95 - random() * .75), r = size * (.1 + random() * .28);
        const g = ctx.createRadialGradient(x, y, 0, x, y, r);
        g.addColorStop(0, `rgba(18,16,14,${.12 + random() * .14})`); g.addColorStop(1, 'rgba(18,16,14,0)');
        ctx.fillStyle = g; ctx.fillRect(0, 0, size, size);
      }
    }),
    transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, roughness: 1,
  });
  const searchMark = new THREE.MeshStandardMaterial({
    map: canvasTexture(256, (ctx) => {
      ctx.strokeStyle = 'rgba(150,38,28,.88)'; ctx.lineWidth = 11; ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(52, 48); ctx.lineTo(204, 206); ctx.moveTo(206, 50); ctx.lineTo(50, 204); ctx.stroke();
      ctx.fillStyle = 'rgba(150,38,28,.88)'; ctx.font = 'bold 30px Arial'; ctx.textAlign = 'center';
      ctx.fillText('14/9', 128, 56); ctx.fillText('ΟΜ3', 58, 140); ctx.fillText('☣', 200, 140); ctx.fillText('2', 128, 230);
      for (let i = 0; i < 500; i++) { ctx.fillStyle = `rgba(150,38,28,${random() * .4})`; ctx.fillRect(28 + random() * 200, 28 + random() * 200, 1.5, 1.5); }
    }),
    transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3, roughness: .9,
  });

  for (const material of [leaves, bark, searchMark, soot, lampGlass]) material.userData.mapDetail = true;
  let pending = [];
  function add(parent, geometry, material, x = 0, y = 0, z = 0) {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(x, y, z);
    mesh.castShadow = mesh.receiveShadow = true;
    parent.add(mesh);
    if (material === lime) pending.push(mesh);
    return mesh;
  }
  function limeBox(parent, x, y, z, w, h, d, radius = .075) {
    return add(parent, new RoundedBoxGeometry(w, h, d, 2, Math.min(radius, Math.min(w, h, d) * .45)), lime, x, y, z);
  }
  function solidBox(parent, x, y, z, w, h, d, material, tile = 1.2) {
    return add(parent, projectUV(new THREE.BoxGeometry(w, h, d), tile), material, x, y, z);
  }

  // Moves lime meshes into world space so the wobble, UVs and weathering line up across neighbouring pieces.
  function bake(mesh, { tint, base, damage, wobble = .03 }) {
    mesh.updateWorldMatrix(true, false);
    const geometry = mesh.geometry;
    geometry.applyMatrix4(mesh.matrixWorld);
    const p = geometry.attributes.position, n = geometry.attributes.normal;
    const color = new THREE.Color(tint);
    const colors = new Float32Array(p.count * 3), weather = new Float32Array(p.count * 2), uv = new Float32Array(p.count * 2);
    for (let i = 0; i < p.count; i++) {
      let x = p.getX(i), y = p.getY(i), z = p.getZ(i);
      x += (noise3(x * .9 + 3.1, y * .7, z * .9) - .5) * wobble * 2;
      z += (noise3(x * .9, y * .7 + 5.3, z * .9 + 1.7) - .5) * wobble * 2;
      y += (noise3(x * 1.3 + 9.2, y * 1.3, z * 1.3) - .5) * wobble * .8;
      p.setXYZ(i, x, y, z);
      const nx = Math.abs(n.getX(i)), ny = Math.abs(n.getY(i)), nz = Math.abs(n.getZ(i));
      const [u, v] = ny >= nx && ny >= nz ? [x, z] : nx >= nz ? [z, y] : [x, y];
      uv[i * 2] = u / 2.6; uv[i * 2 + 1] = v / 2.6;
      colors[i * 3] = color.r; colors[i * 3 + 1] = color.g; colors[i * 3 + 2] = color.b;
      weather[i * 2] = y - base; weather[i * 2 + 1] = damage;
    }
    geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geometry.setAttribute('weathering', new THREE.BufferAttribute(weather, 2));
    geometry.computeBoundingBox(); geometry.computeBoundingSphere();
    mesh.removeFromParent();
    mesh.position.set(0, 0, 0); mesh.quaternion.identity(); mesh.scale.set(1, 1, 1);
    scene.add(mesh); mesh.updateMatrixWorld(true);
  }
  function finish(options) {
    for (const mesh of pending) {
      bake(mesh, options);
      if (options.occlude) occluders.push(mesh);
    }
    pending = [];
  }

  function openingPath(o, grow) {
    const path = new THREE.Path();
    if (o.round) {
      path.absellipse(o.x, o.y + o.h / 2, o.w / 2 + grow, o.h / 2 + grow, 0, Math.PI * 2, false);
      return path;
    }
    const left = o.x - o.w / 2 - grow, right = o.x + o.w / 2 + grow, bottom = o.y - grow, top = o.y + o.h + grow;
    path.moveTo(left, bottom); path.lineTo(right, bottom);
    if (o.arch) {
      const rise = Math.min(o.w / 2, o.arch) + grow * .5, spring = top - rise;
      path.lineTo(right, spring);
      for (let i = 1; i <= 14; i++) {
        const a = Math.PI * i / 14;
        path.lineTo(o.x + Math.cos(a) * (o.w / 2 + grow), spring + Math.sin(a) * rise);
      }
    } else {
      path.lineTo(right, top); path.lineTo(left, top);
    }
    path.closePath();
    return path;
  }

  // A thick wall slab with real, deep openings and softly rounded lime edges.
  function wallPanel(parent, width, height, thickness, openings, top = 'flat', options = {}) {
    const b = .05, L = -width / 2 + b, R = width / 2 - b, T = height - b;
    const shape = new THREE.Shape();
    shape.moveTo(L, b); shape.lineTo(R, b);
    if (top === 'ruin') {
      const low = options.ruinLow;
      shape.lineTo(R, low + (T - low) * .55);
      let x = R;
      while (x > L + .45) {
        x -= .25 + random() * .45;
        shape.lineTo(Math.max(L + .3, x), low + random() ** 1.4 * (T - low));
      }
      shape.lineTo(L, low + (T - low) * (.6 + random() * .4));
    } else if (top === 'vault') {
      const rise = options.rise;
      shape.lineTo(R, T);
      for (let i = 1; i < 18; i++) {
        const a = Math.PI * i / 18;
        shape.lineTo(Math.cos(a) * R, T + Math.sin(a) * rise);
      }
      shape.lineTo(L, T);
    } else if (top === 'gable') {
      shape.lineTo(R, T - .4);
      shape.quadraticCurveTo(R, T - .05, R - .5, T - .02);
      shape.quadraticCurveTo(0, T + .35, L + .5, T - .02);
      shape.quadraticCurveTo(L, T - .05, L, T - .4);
    } else {
      const r = Math.min(.18, width * .1);
      shape.lineTo(R, T - r); shape.quadraticCurveTo(R, T, R - r, T);
      shape.lineTo(L + r, T); shape.quadraticCurveTo(L, T, L, T - r);
    }
    shape.closePath();
    for (const o of openings) shape.holes.push(openingPath(o, b));
    const geometry = new THREE.ExtrudeGeometry(shape, {
      depth: thickness - 2 * b, bevelEnabled: true, bevelSize: b, bevelThickness: b, bevelSegments: 2, curveSegments: 10,
    });
    return add(parent, geometry, lime, 0, options.y ?? 0, (options.z ?? 0) - thickness + b);
  }

  function louvredShutter(parent, width, height, paint) {
    solidBox(parent, 0, 0, 0, width, .055, .045, paint).position.y = height / 2 - .03;
    solidBox(parent, 0, 0, 0, width, .055, .045, paint).position.y = -height / 2 + .03;
    for (const side of [-1, 1]) solidBox(parent, side * (width / 2 - .03), 0, 0, .055, height, .045, paint);
    for (let y = -height / 2 + .1; y < height / 2 - .07; y += .075) {
      const slat = solidBox(parent, 0, y, 0, width - .07, .06, .012, paint);
      slat.rotation.x = .6;
    }
  }

  function windowFill(group, o, zf, depth, paint, detail, state) {
    const inset = zf - .2, w = o.w, h = o.h, cy = o.y + h / 2;
    // The colour is drawn for more windows than stay lit, so that this share can change without reshuffling every house.
    const glowing = (state === 'intact' || state === 'hanging') && random(), wasLit = glowing !== false && glowing < (detail === 'far' ? .55 : .42), tone = wasLit ? litGlass[Math.floor(random() * litGlass.length)] : glass;
    const pane = wasLit && glowing < (detail === 'far' ? .3 : .2) ? tone : glass;
    solidBox(group, o.x, cy, zf - depth + .03, w + .12, h + .12, .02, voidMaterial);
    if (state === 'empty') return;
    if (detail === 'far') {
      if (state === 'closed') solidBox(group, o.x, cy, inset + .05, w + .04, h + .04, .05, paint);
      else solidBox(group, o.x, cy, inset, w + .04, h + .04, .01, pane);
      return;
    }
    const frame = state === 'burnt' ? charred : paint;
    solidBox(group, o.x, o.y + .035, inset, w + .06, .07, .08, frame);
    solidBox(group, o.x, o.y + h - (o.arch ? .3 : .035), inset, w + .06, .07, .08, frame);
    for (const side of [-1, 1]) solidBox(group, o.x + side * (w / 2 - .01), cy - (o.arch ? .15 : 0), inset, .07, h - (o.arch ? .3 : 0), .08, frame);
    solidBox(group, o.x, cy - (o.arch ? .15 : 0), inset, .045, h - (o.arch ? .3 : 0), .06, frame);
    if (state === 'intact' || state === 'closed' || state === 'hanging') {
      solidBox(group, o.x, cy, inset - .015, w - .02, h - .02, .008, pane);
    } else if (state === 'broken') {
      const shards = new THREE.BufferGeometry();
      const v = [];
      for (const side of [-1, 1]) {
        const x0 = o.x + side * w * .23;
        v.push(x0 - w * .2, o.y + .07, 0, x0 + w * .2, o.y + .07, 0, x0 + (random() - .5) * w * .3, o.y + .25 + random() * h * .45, 0);
        v.push(x0 - w * .2, o.y + h - .1, 0, x0 + (random() - .5) * w * .3, o.y + h * (.55 + random() * .3), 0, x0 + w * .2, o.y + h - .1, 0);
      }
      shards.setAttribute('position', new THREE.Float32BufferAttribute(v, 3));
      shards.computeVertexNormals();
      projectUV(shards, 1);
      add(group, shards, glass, 0, 0, inset - .015).material = glass;
    }
    if (state === 'boarded') {
      for (let i = 0; i < 4; i++) {
        const plank = solidBox(group, o.x + (random() - .5) * .06, o.y + .18 + i * (h - .3) / 3, zf + .035, w + .32, .15 + random() * .05, .028, bareWood);
        plank.rotation.z = (random() - .5) * .22;
      }
      return;
    }
    const sw = w / 2 + .02;
    for (const side of [-1, 1]) {
      if (state === 'hanging' && side === 1) {
        const hinge = new THREE.Group();
        hinge.position.set(o.x + side * (w / 2 + .02), cy + h / 2 - .05, zf + .05);
        hinge.rotation.set(-.15, side * -.55, side * .42);
        group.add(hinge);
        const shutter = new THREE.Group(); shutter.position.set(side * sw / 2, -h / 2, 0); hinge.add(shutter);
        louvredShutter(shutter, sw, h, paint);
        continue;
      }
      const hinge = new THREE.Group();
      hinge.position.set(o.x + side * (w / 2 + .02), cy, zf + .035);
      hinge.rotation.y = state === 'closed' ? 0 : side * -(2.6 + random() * .45);
      group.add(hinge);
      const shutter = new THREE.Group();
      shutter.position.x = state === 'closed' ? -side * sw / 2 : side * sw / 2;
      if (state === 'closed') { shutter.position.z = -.06; hinge.position.x -= side * .02; }
      hinge.add(shutter);
      louvredShutter(shutter, sw, h, paint);
    }
  }

  function doorFill(group, o, zf, depth, paint, detail, state) {
    const inset = zf - .22, rect = o.h - (o.arch ? Math.min(o.w / 2, o.arch) : 0);
    solidBox(group, o.x, o.y + o.h / 2, zf - depth + .03, o.w + .12, o.h + .12, .02, voidMaterial);
    solidBox(group, o.x, o.y - .07, zf + .2, o.w + .45, .14, .5, stoneStep, 1.6);
    if (detail === 'far') {
      solidBox(group, o.x, o.y + rect / 2, inset, o.w + .04, rect, .06, paint);
      return;
    }
    if (o.arch) {
      const fan = new THREE.Shape();
      const r = o.w / 2, rise = Math.min(o.w / 2, o.arch);
      fan.moveTo(-r, 0);
      fan.absellipse(0, 0, r, rise, Math.PI, 0, true);
      fan.lineTo(-r, 0);
      add(group, projectUV(new THREE.ShapeGeometry(fan, 16), 1), glass, o.x, o.y + rect, inset - .01);
      solidBox(group, o.x, o.y + rect + .02, inset, o.w + .04, .07, .09, paint);
      for (let i = 1; i < 6; i++) {
        const a = Math.PI * i / 6;
        const bar = solidBox(group, o.x + Math.cos(a) * r * .5, o.y + rect + Math.sin(a) * rise * .5, inset, .03, rise, .03, paint);
        bar.rotation.z = a - Math.PI / 2;
      }
    }
    if (state === 'missing') {
      for (let i = 0; i < 6; i++) {
        const piece = solidBox(group, o.x + (random() - .5) * o.w, o.y + .03, zf - .1 + random() * .6, .12 + random() * .35, .035, .08 + random() * .4, charred);
        piece.rotation.y = random() * 3;
      }
      return;
    }
    const leafW = o.w / 2 - .02;
    for (const side of [-1, 1]) {
      const hinge = new THREE.Group();
      hinge.position.set(o.x + side * (o.w / 2 - .01), o.y, inset);
      if (state === 'ajar' && side === 1) hinge.rotation.y = 1.15;
      group.add(hinge);
      const leaf = new THREE.Group(); leaf.position.x = -side * leafW / 2; hinge.add(leaf);
      solidBox(leaf, 0, rect / 2, 0, leafW, rect - .02, .05, paint);
      for (const [py, ph] of [[rect * .27, rect * .36], [rect * .72, rect * .38]]) {
        solidBox(leaf, 0, py, .03, leafW - .14, ph, .018, paint);
        solidBox(leaf, 0, py, .042, leafW - .24, ph - .1, .01, paint);
      }
      if (side === 1) solidBox(leaf, -side * (leafW / 2 - .08), rect * .5, .05, .025, .14, .03, iron);
    }
    if (state === 'boarded') {
      for (const angle of [.75, -.75]) {
        const plank = solidBox(group, o.x, o.y + rect * .5, zf + .03, o.w * 1.35, .17, .03, bareWood);
        plank.rotation.z = angle;
      }
      solidBox(group, o.x, o.y + rect * .25, zf + .05, o.w + .4, .17, .03, bareWood);
    }
  }

  function deadVine(group, x, zf, top, span) {
    const pot = new THREE.LatheGeometry([[0, 0], [.2, 0], [.27, .1], [.31, .38], [.34, .46], [0, .46]].map(([r, y]) => new THREE.Vector2(r, y)), 14);
    add(group, pot, terracotta, x, 0, zf + .45);
    const branches = [];
    const trunk = new THREE.CatmullRomCurve3([
      new THREE.Vector3(x, .4, zf + .45), new THREE.Vector3(x + .05, 1.2, zf + .25), new THREE.Vector3(x - .04, 2.1, zf + .12), new THREE.Vector3(x + .02, top, zf + .1),
    ]);
    branches.push(trunk);
    add(group, new THREE.TubeGeometry(trunk, 16, .035, 6), bark);
    for (const side of [-1, 1]) {
      for (let k = 0; k < 2; k++) {
        const end = x + side * span * (.6 + random() * .5);
        const curve = new THREE.CatmullRomCurve3([
          new THREE.Vector3(x, top - k * .3, zf + .1), new THREE.Vector3((x + end) / 2, top + .1 - k * .25 - random() * .2, zf + .14),
          new THREE.Vector3(end, top - .5 - random() * .6 - k * .4, zf + .1 + random() * .1),
        ]);
        branches.push(curve);
        add(group, new THREE.TubeGeometry(curve, 12, .018, 5), bark);
      }
    }
    const positions = [], colors = [], color = new THREE.Color();
    for (const curve of branches) {
      for (let i = 0; i < 46; i++) {
        const p = curve.getPoint(.25 + random() * .75);
        p.x += (random() - .5) * .3; p.y += (random() - .6) * .32; p.z += random() * .14;
        const s = .045 + random() * .06, a = random() * Math.PI * 2;
        const ax = Math.cos(a) * s, ay = Math.sin(a) * s, az = (random() - .5) * s;
        positions.push(p.x - ax, p.y - ay, p.z - az, p.x + ay * .6, p.y - ax * .6, p.z + az, p.x + ax, p.y + ay, p.z);
        color.set(random() < .3 ? '#7c3a4c' : random() < .5 ? '#6a5638' : '#4d4128').multiplyScalar(.85 + random() * .3);
        for (let j = 0; j < 3; j++) colors.push(color.r, color.g, color.b);
      }
    }
    const foliage = new THREE.BufferGeometry();
    foliage.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    foliage.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    foliage.computeVertexNormals();
    add(group, foliage, leaves);
  }

  function wallLamp(group, x, y, zf) {
    solidBox(group, x, y, zf + .12, .03, .03, .26, iron);
    solidBox(group, x, y - .2, zf + .24, .2, .03, .2, iron);
    const lit = random() < .28;
    solidBox(group, x, y - .4, zf + .24, .17, .32, .17, lit ? lampGlow : lampGlass);
    if (lit) add(group, new THREE.PlaneGeometry(3.4, 3.4), wallGlow, x, y - .5, zf + .03);
    solidBox(group, x, y - .57, zf + .24, .2, .03, .2, iron);
  }

  function chimney(group, x, y, z) {
    limeBox(group, x, y + .55, z, .58, 1.1, .58, .09);
    limeBox(group, x, y + 1.14, z, .8, .09, .8, .04);
    for (const [dx, dz, w, d] of [[0, .3, .16, .01], [0, -.3, .16, .01], [.3, 0, .01, .16], [-.3, 0, .01, .16]]) {
      solidBox(group, x + dx, y + .86, z + dz, w, .24, d, voidMaterial);
    }
  }

  function stairs(group, side, w, d, h) {
    const steps = Math.max(6, Math.min(Math.round(h / .27), Math.floor((d - .3) / .29)));
    const rise = h / steps, run = Math.min(.32, (d - .3) / steps);
    const shape = new THREE.Shape();
    shape.moveTo(-d / 2, 0);
    for (let i = 0; i < steps; i++) {
      shape.lineTo(-d / 2 + i * run, (i + 1) * rise);
      shape.lineTo(-d / 2 + (i + 1) * run, (i + 1) * rise);
    }
    shape.lineTo(-d / 2 + steps * run, 0);
    shape.closePath();
    const geometry = new THREE.ExtrudeGeometry(shape, { depth: .95, bevelEnabled: true, bevelSize: .03, bevelThickness: .03, bevelSegments: 1 });
    // Rotated so the flight starts at the street front and climbs towards the roof terrace.
    const mesh = add(group, geometry, lime, side > 0 ? w / 2 + .03 : -w / 2 - .98, 0, 0);
    mesh.rotation.y = Math.PI / 2;
    // Low whitewashed balustrade on the open side.
    const wall = new THREE.Shape();
    wall.moveTo(-d / 2, 0); wall.lineTo(-d / 2, .8);
    wall.lineTo(-d / 2 + steps * run, h + .8); wall.lineTo(-d / 2 + steps * run, 0); wall.closePath();
    const balustrade = add(group, new THREE.ExtrudeGeometry(wall, { depth: .18, bevelEnabled: true, bevelSize: .04, bevelThickness: .04, bevelSegments: 2 }), lime);
    balustrade.rotation.y = Math.PI / 2;
    balustrade.position.x = side > 0 ? w / 2 + .82 : -w / 2 - .98;
  }

  function planOpenings(w, h, door, ruinLow, detail) {
    const openings = [];
    const storeys = Math.max(1, Math.floor((h - .35) / STOREY));
    for (let s = 0; s < storeys; s++) {
      const base = s * STOREY;
      const items = [];
      if (s === 0 && door) {
        const dx = w >= 3.9 ? (random() < .5 ? -1 : 1) * w * .2 : 0;
        const arch = random() < .65 ? .32 + random() * .2 : 0;
        items.push({ kind: 'door', x: dx, y: .16, w: random() < .3 ? Math.max(SCALE.doorWidth, 1.1) : DOOR_WIDTH, h: DOOR_HEIGHT + (arch ? .35 : 0), arch });
        if (w >= 3.9) items.push({ kind: 'window', x: -Math.sign(dx || 1) * w * .26, y: 1.05, w: .95 + random() * .15, h: 1.35 + random() * .15, arch: random() < .3 ? .25 : 0 });
      } else {
        const count = w >= 4.8 ? 2 : 1;
        for (let i = 0; i < count; i++) {
          const x = count === 2 ? (i ? 1 : -1) * w * .25 : (random() - .5) * w * .2;
          items.push({ kind: 'window', x, y: base + 1.05, w: .95 + random() * .15, h: 1.4 + random() * .15, arch: random() < .25 ? .25 : 0 });
        }
        if (s === storeys - 1 && w >= 5.6 && random() < .5) items.push({ kind: 'window', x: 0, y: base + 2.35, w: .6, h: .6, round: true });
      }
      for (const item of items) {
        if (Math.abs(item.x) + item.w / 2 > w / 2 - .5) continue;
        if (item.y + item.h > h - .55) continue;
        if (ruinLow !== undefined && item.y + item.h > ruinLow - .3) continue;
        if (detail === 'far' && item.round) continue;
        openings.push(item);
      }
    }
    return openings.filter((o, i) => !openings.slice(0, i).some((p) => Math.abs(p.x - o.x) < (p.w + o.w) / 2 + .3 && Math.abs(p.y - o.y) < (p.h + o.h) / 2 + .2));
  }

  function block(group, p) {
    const T = .46, zf = p.d / 2, paint = p.paint, ruinLow = p.ruin ? p.h * .58 : undefined;
    const bodyH = p.ruin ? p.h * .55 : p.h, sides = p.ruin ? {} : p.sides ?? {};
    // The solid body steps back behind every facade, so their windows have real depth.
    const [left, right, back] = ['left', 'right', 'back'].map((side) => sides[side] ? T - .01 : 0);
    limeBox(group, (left - right) / 2, p.y0 + bodyH / 2, (back - T) / 2 + .005, p.w - left - right, bodyH, p.d - T - back + .01, .1);
    const parapet = p.roof === 'vault' ? .08 : .48;
    for (const [side, angle, width, half] of [['left', -Math.PI / 2, p.d, p.w / 2], ['right', Math.PI / 2, p.d, p.w / 2], ['back', Math.PI, p.w, p.d / 2]]) {
      if (!sides[side]) continue;
      const wall = new THREE.Group(); wall.rotation.y = angle; group.add(wall);
      const windows = planOpenings(width, p.h, false, undefined, p.detail);
      wallPanel(wall, width, p.h + parapet, T, windows, 'flat', { y: p.y0, z: half });
      fillOpenings(wall, p, windows, half, T);
    }
    const openings = planOpenings(p.w, p.h, p.door, ruinLow, p.detail);
    const rise = Math.min(1.05, p.w * .17);
    wallPanel(group, p.w + .06, p.h + (p.ruin ? 0 : parapet), T, openings, p.ruin ? 'ruin' : p.roof === 'vault' ? 'vault' : p.gable ? 'gable' : 'flat', { y: p.y0, z: zf, ruinLow, rise });
    fillOpenings(group, p, openings, zf, T);
    const top = p.y0 + bodyH;
    roofOf(group, p, { top, parapet, rise, T, zf, left, right, back });
    return openings;
  }

  function fillOpenings(group, p, openings, zf, T) {
    const { paint } = p;
    for (const o of openings) {
      const local = { ...o, y: o.y + p.y0 };
      if (o.kind === 'door') {
        const roll = random();
        doorFill(group, local, zf, T, paint, p.detail, roll < p.damage * .35 ? 'missing' : roll < p.damage * .6 ? 'boarded' : roll < .55 ? 'ajar' : 'closed');
        if (p.detail === 'near') {
          if (random() < .4 + p.damage * .3) add(group, new THREE.PlaneGeometry(.75, .75), searchMark, o.x + (random() - .5) * .3, p.y0 + 1.35, zf + .015);
          if (random() < .55) wallLamp(group, o.x + (o.x > 0 ? -1 : 1) * (o.w / 2 + .38), p.y0 + 2.55, zf);
          if (p.vines && random() < .45) deadVine(group, o.x + (o.x > 0 ? 1 : -1) * (o.w / 2 + .45), zf, Math.min(p.h - .4, p.y0 + 2.9), 1.3);
        }
      } else {
        if (!o.round) limeBox(group, o.x, local.y - .05, zf + .04, o.w + .2, .085, .2, .035);
        const roll = random();
        const state = o.round ? 'intact' : roll < p.damage * .3 ? 'burnt' : roll < p.damage * .5 ? 'boarded' : roll < p.damage * .75 ? 'broken'
          : roll < .45 ? 'intact' : roll < .7 ? 'closed' : roll < .85 ? 'hanging' : 'empty';
        windowFill(group, local, zf, T, state === 'burnt' ? paint : paint, p.detail, state === 'burnt' ? 'empty' : state);
        if ((state === 'burnt' || (state === 'broken' && random() < .5)) && p.detail === 'near') {
          const mark = add(group, new THREE.PlaneGeometry(o.w * 2.1, 2.2), soot, o.x, local.y + o.h + .75, zf + .012);
          mark.castShadow = false;
        }
      }
    }
  }

  function roofOf(group, p, { top, parapet, rise, T, zf, left, right, back }) {
    if (p.ruin) {
      for (let i = 0; i < 4; i++) {
        const beam = solidBox(group, (random() - .5) * p.w * .7, top + .1, (random() - .5) * p.d * .5, .16, .18, p.d * (.5 + random() * .5), random() < .5 ? charred : bareWood);
        beam.rotation.set((random() - .5) * .5, random() * .3, (random() - .5) * .3);
      }
      for (let i = 0; i < 6; i++) {
        const bar = solidBox(group, (random() - .5) * p.w * .8, top + .5, (random() - .5) * p.d * .6, .022, 1 + random() * .8, .022, rust);
        bar.rotation.set((random() - .5) * .6, 0, (random() - .5) * .7);
      }
    } else if (p.roof === 'vault') {
      const shape = new THREE.Shape();
      shape.moveTo(-p.w / 2 + .05, 0);
      shape.absellipse(0, 0, p.w / 2 - .05, rise, Math.PI, 0, true);
      shape.lineTo(-p.w / 2 + .05, 0);
      add(group, new THREE.ExtrudeGeometry(shape, { depth: p.d - T - .1, bevelEnabled: true, bevelSize: .05, bevelThickness: .05, bevelSegments: 2, curveSegments: 18 }), lime, 0, top - .02, -p.d / 2 + .05);
    } else {
      if (!back) limeBox(group, 0, top + parapet / 2, -p.d / 2 + .1, p.w, parapet, .2, .08);
      for (const side of [-1, 1]) if (!(side < 0 ? left : right)) limeBox(group, side * (p.w / 2 - .1), top + parapet / 2, -T / 2, .2, parapet, p.d - T, .08);
      if (p.detail === 'near' && random() < .5) {
        const spout = solidBox(group, (random() - .5) * p.w * .6, top + .05, zf + .18, .12, .1, .45, terracotta);
        spout.rotation.x = -.15;
      }
    }
  }

  function bellGable(group, width, y, z) {
    const openings = [{ x: -width * .22, y: .45, w: .62, h: 1.1, arch: .31 }, { x: width * .22, y: .45, w: .62, h: 1.1, arch: .31 }];
    wallPanel(group, width, 2.3, .4, openings, 'gable', { y, z });
    for (const o of openings) {
      const bell = new THREE.LatheGeometry([[0, .32], [.05, .31], [.12, .24], [.16, .05], [.2, 0], [0, 0]].map(([r, h]) => new THREE.Vector2(r, h)), 16);
      add(group, bell, bronze, o.x, y + .62, z - .2);
      solidBox(group, o.x, y + 1.08, z - .2, .66, .05, .05, bareWood);
    }
    solidBox(group, 0, y + 2.72, z - .2, .06, .62, .06, iron);
    solidBox(group, 0, y + 2.86, z - .2, .34, .06, .06, iron);
  }

  function dome(group, x, y, z, radius, damage) {
    add(group, new THREE.CylinderGeometry(radius * 1.02, radius * 1.05, .75, 32, 1), lime, x, y + .37, z);
    limeBox(group, x, y + .8, z, radius * 2.15, .1, radius * 2.15, .05).scale.set(1, 1, 1);
    const shell = new THREE.SphereGeometry(radius, 36, 14, 0, Math.PI * 2, 0, Math.PI / 2);
    const tiles = shell.attributes.position;
    for (let i = 0; i < tiles.count; i++) {
      const vx = tiles.getX(i), vy = tiles.getY(i), vz = tiles.getZ(i);
      const dent = damage > .5 && vx > radius * .2 && vy > radius * .3 ? (noise3(vx * 2, vy * 2, vz * 2) - .2) * .18 : 0;
      tiles.setXYZ(i, vx * (1 - dent), vy * (1 - dent), vz * (1 - dent));
    }
    shell.computeVertexNormals();
    add(group, projectUV(shell, 1.5), domeBlue, x, y + .85, z);
    solidBox(group, x, y + .85 + radius + .32, z, .07, .7, .07, iron);
    solidBox(group, x, y + .85 + radius + .46, z, .4, .06, .06, iron);
  }

  function house(o) {
    const group = new THREE.Group();
    group.position.set(o.x, o.y ?? 0, o.z); group.rotation.y = o.rotation ?? 0;
    scene.add(group);
    const paint = paints[Math.floor(random() * paints.length)];
    const detail = o.detail ?? 'near', damage = o.damage ?? .35;
    const vault = o.roof === 'vault';
    const openings = block(group, { w: o.w, d: o.d, h: o.h, y0: 0, door: o.door ?? true, sides: o.sides, roof: o.roof ?? 'parapet', ruin: o.ruin, gable: o.church, paint, detail, damage, vines: o.vines ?? detail === 'near' });
    group.updateMatrixWorld(true);
    const out = new THREE.Vector3(0, 0, 1).transformDirection(group.matrixWorld);
    group.userData.doors = openings.filter(({ kind }) => kind === 'door').map(({ x }) => {
      const at = new THREE.Vector3(x, 0, o.d / 2).applyMatrix4(group.matrixWorld);
      return { x: at.x, z: at.z, dx: out.x, dz: out.z };
    });
    if (o.church) {
      dome(group, 0, o.h, -o.d * .12, Math.min(o.w, o.d) * .3, damage);
      bellGable(group, Math.min(o.w * .55, 3), o.h + .4, o.d / 2);
    } else if (o.upper && !o.ruin && !vault) {
      const w2 = Math.max(2.6, o.w * (.45 + random() * .2)), d2 = Math.max(2.6, o.d * (.5 + random() * .15));
      const sub = new THREE.Group();
      sub.position.set((random() < .5 ? -1 : 1) * (o.w - w2) / 2 * .9, o.h, -(o.d - d2) / 2 + .02);
      group.add(sub);
      const h2 = 3.1 + random() * .6;
      block(sub, { w: w2, d: d2, h: h2, y0: 0, door: true, roof: random() < .45 ? 'vault' : 'parapet', paint, detail, damage, vines: false });
      if (random() < .6) chimney(group, sub.position.x + (w2 / 2 - .45) * (random() < .5 ? -1 : 1), o.h + h2, sub.position.z - d2 * .2);
    } else if (!o.ruin && !vault && random() < .55) {
      chimney(group, (random() - .5) * (o.w - 1.2), o.h, -o.d * .25);
    }
    if (o.stair && !o.ruin) stairs(group, o.stair, o.w, o.d, o.h);
    if (damage > .45 && detail === 'near') {
      for (let i = 0; i < 9 + damage * 14; i++) {
        const s = .07 + random() ** 2 * .3;
        const chunk = add(group, new THREE.DodecahedronGeometry(s, 0), random() < .55 ? lime : stoneStep, (random() - .5) * o.w, s * .35, o.d / 2 + .1 + random() ** 1.6 * 1.1);
        chunk.scale.y = .5; chunk.rotation.set(random() * 3, random() * 3, random() * 3);
      }
    }
    finish({ tint: o.tint ?? LIME_TINTS[Math.floor(random() * LIME_TINTS.length)], base: o.y ?? 0, damage, occlude: o.solid });
    return group;
  }

  // Square bell tower with an open belfry, a typical landmark above Oia's rooftops.
  function campanile(x, z, height = 10.5) {
    const group = new THREE.Group(); group.position.set(x, 0, z); scene.add(group);
    limeBox(group, 0, height / 2, 0, 2.4, height, 2.4, .1);
    for (let i = 0; i < 3; i++) limeBox(group, 0, 3.3 + i * 2.6, 0, 2.55, .12, 2.55, .05);
    for (let side = 0; side < 4; side++) {
      const face = new THREE.Group(); face.rotation.y = side * Math.PI / 2; group.add(face);
      wallPanel(face, 2.4, 2.5, .36, [{ x: 0, y: .3, w: 1.05, h: 1.75, arch: .5 }], 'flat', { y: height, z: 1.2 });
    }
    const bell = new THREE.LatheGeometry([[0, .5], [.08, .48], [.2, .36], [.27, .08], [.33, 0], [0, 0]].map(([r, h]) => new THREE.Vector2(r, h)), 18);
    add(group, bell, bronze, 0, height + .75, 0);
    limeBox(group, 0, height + 2.55, 0, 2.7, .14, 2.7, .05);
    dome(group, 0, height + 2.6, 0, 1.05, 0);
    finish({ tint: LIME_TINTS[0], base: 0, damage: .3, occlude: true });
    return group;
  }

  /** Covered gateway at the edge of the village: an arch in the street front with a dark passage behind it. Opens towards +z. */
  function gateway({ x, z, rotation, width = 4, depth = 4, height = 4.6 }) {
    const group = new THREE.Group(); group.position.set(x, 0, z); group.rotation.y = rotation; scene.add(group);
    const front = depth / 2, clear = 2.9;
    // An opening that starts at street level: two piers and an arched head, not a hole in a slab.
    const shape = new THREE.Shape(), half = width / 2 - .05, side = clear / 2, spring = 2.2, crown = 3.15;
    shape.moveTo(-half, 0); shape.lineTo(-side, 0); shape.lineTo(-side, spring);
    for (let i = 1; i <= 18; i++) { const a = Math.PI * (1 - i / 18); shape.lineTo(Math.cos(a) * side, spring + Math.sin(a) * (crown - spring)); }
    shape.lineTo(side, 0); shape.lineTo(half, 0); shape.lineTo(half, height - .15);
    shape.quadraticCurveTo(0, height + .3, -half, height - .15); shape.closePath();
    add(group, new THREE.ExtrudeGeometry(shape, { depth: .7, bevelEnabled: true, bevelSize: .05, bevelThickness: .05, bevelSegments: 2 }), lime, 0, 0, front - .78);
    limeBox(group, 0, 3.75, -.35, width, .9, depth - .7, .06);
    for (const edge of [-1, 1]) solidBox(group, edge * (width / 2 - .05), 1.7, -.3, .1, 3.4, depth - .8, stoneStep, 1.6);
    solidBox(group, 0, 1.7, -front + .25, width, 3.4, .1, voidMaterial);
    finish({ tint: LIME_TINTS[1], base: 0, damage: .8, occlude: true });
    return group;
  }

  /** Oia's round windmill; the wheel is returned separately because it turns in the wind. Door and wheel face -z. */
  function windmill(x, y, z) {
    const group = new THREE.Group(); group.position.set(x, y, z); scene.add(group);
    const height = 6.4;
    add(group, new THREE.CylinderGeometry(1.62, 1.98, height, 40, 8), lime, 0, height / 2, 0);
    add(group, new THREE.CylinderGeometry(1.74, 1.74, .16, 40), lime, 0, height, 0);
    const thatch = projectUV(new THREE.ConeGeometry(1.95, 1.9, 28, 3), .7), p = thatch.attributes.position;
    for (let i = 0; i < p.count; i++) { const r = 1 + (random() - .5) * .05; p.setX(i, p.getX(i) * r); p.setZ(i, p.getZ(i) * r); }
    thatch.computeVertexNormals();
    add(group, thatch, bareWood, 0, height + 1, 0);
    const paint = paints[0];
    const door = new THREE.Group(); door.rotation.y = Math.PI; group.add(door);
    limeBox(door, 0, 1.22, 1.88, 1.35, 2.45, .3, .06);
    solidBox(door, 0, 1.12, 2.02, .98, 2.15, .06, paint); solidBox(door, 0, 1.12, 2.06, .05, 2.1, .02, iron);
    solidBox(door, 0, .06, 2.2, 1.5, .12, .5, stoneStep, 1.6);
    for (const [angle, level] of [[Math.PI, 3.9], [Math.PI * 1.5, 3], [Math.PI / 2, 4.3], [0, 3.4]]) {
      const hole = new THREE.Group(); hole.rotation.y = angle; group.add(hole);
      const out = 1.98 - .36 * level / height;
      solidBox(hole, 0, level, out - .06, .62, .74, .2, paint); solidBox(hole, 0, level, out + .01, .46, .58, .1, angle === Math.PI ? litGlass[0] : voidMaterial);
    }
    finish({ tint: LIME_TINTS[0], base: y, damage: .3, occlude: true });
    const wheel = new THREE.Group(); wheel.position.set(x, y + height - .55, z - 2.55); scene.add(wheel);
    solidBox(wheel, 0, 0, 1.2, .2, .2, 2.6, bareWood); solidBox(wheel, 0, 0, 0, .36, .36, .3, bareWood);
    const canvas = new THREE.MeshStandardMaterial({ color: '#b9ad94', roughness: 1, side: THREE.DoubleSide });
    const radius = 3.3, spokes = 12, rim = [];
    for (let i = 0; i < spokes; i++) {
      const a = i / spokes * Math.PI * 2, spoke = solidBox(wheel, Math.cos(a) * radius / 2, Math.sin(a) * radius / 2, 0, radius, .07, .07, bareWood);
      spoke.rotation.z = a; rim.push(new THREE.Vector3(Math.cos(a) * radius, Math.sin(a) * radius, 0));
      if (i % 3 === 1) continue; // some sails are gone
      const b = a + Math.PI * 2 / spokes * .8, sail = new THREE.BufferGeometry();
      const torn = random() < .4 ? .72 : 1;
      sail.setAttribute('position', new THREE.Float32BufferAttribute([Math.cos(a) * .7, Math.sin(a) * .7, .02, Math.cos(a) * radius * .97 * torn, Math.sin(a) * radius * .97 * torn, .02, Math.cos(b) * radius * .8 * torn, Math.sin(b) * radius * .8 * torn, .22], 3));
      sail.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 1, 1], 2)); sail.computeVertexNormals();
      add(wheel, sail, canvas);
    }
    rim.push(rim[0]);
    for (let i = 0; i < spokes; i++) {
      const rope = new THREE.TubeGeometry(new THREE.LineCurve3(rim[i], rim[i + 1]), 1, .014, 4);
      add(wheel, rope, bareWood);
    }
    return wheel;
  }

  function overheadCable(points, radius = .014) {
    const curve = new THREE.CatmullRomCurve3(points.map((p) => new THREE.Vector3(...p)));
    const mesh = add(scene, new THREE.TubeGeometry(curve, 40, radius, 4, false), cable);
    mesh.castShadow = false;
    return mesh;
  }

  const track = (mesh) => { pending.push(mesh); return mesh; };
  return { lime, track, house, campanile, gateway, windmill, wallPanel, limeBox, finish, overheadCable, materials: { iron, rust, bareWood, stoneStep, voidMaterial } };
}
