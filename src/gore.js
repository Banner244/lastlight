import * as THREE from 'three';

function canvasTexture(draw, size = 128) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  draw(canvas.getContext('2d'), size);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}
const random = (min, max) => min + Math.random() * (max - min);

// Irregular pool with satellites and a darker, dried rim.
const splatTexture = () => canvasTexture((g, size) => {
  const c = size / 2;
  const blob = (x, y, r, color) => {
    g.fillStyle = color; g.beginPath();
    for (let i = 0; i <= 14; i++) { const a = i / 14 * Math.PI * 2, d = r * random(0.78, 1.15); g[i ? 'lineTo' : 'moveTo'](x + Math.cos(a) * d, y + Math.sin(a) * d); }
    g.fill();
  };
  for (let i = 0; i < 30; i++) { const a = random(0, 7), d = random(18, 58); blob(c + Math.cos(a) * d, c + Math.sin(a) * d, random(0.8, 4.5) * (1.3 - d / 70), 'rgba(52,5,4,0.9)'); }
  for (let i = 0; i < 7; i++) { const a = random(0, 7), d = random(0, 15); blob(c + Math.cos(a) * d, c + Math.sin(a) * d, random(12, 22), 'rgba(48,4,3,0.92)'); }
  for (let i = 0; i < 5; i++) { const a = random(0, 7), d = random(0, 10); blob(c + Math.cos(a) * d, c + Math.sin(a) * d, random(7, 14), 'rgba(82,8,6,0.75)'); }
});
// Streaks left by a dragged body; runs along +Y.
const smearTexture = () => canvasTexture((g, size) => {
  for (let i = 0; i < 46; i++) {
    const x = size * (0.5 + (Math.random() + Math.random() - 1) * 0.42), top = random(0, size * 0.35), length = random(size * 0.3, size * 0.75);
    const streak = g.createLinearGradient(0, top, 0, top + length), alpha = random(0.25, 0.7);
    streak.addColorStop(0, 'rgba(58,6,5,0)'); streak.addColorStop(0.3, `rgba(58,6,5,${alpha})`); streak.addColorStop(1, 'rgba(44,4,3,0)');
    g.strokeStyle = streak; g.lineWidth = random(1, 7); g.beginPath(); g.moveTo(x, top); g.quadraticCurveTo(x + random(-6, 6), top + length / 2, x + random(-5, 5), top + length); g.stroke();
  }
});

// Blood thrown up by a hit, as density in the alpha channel. Four shapes in a 2 x 2 grid, drawn afresh for every session,
// so that no two hits look alike: a burst, a fan thrown to one side, loose drops and a torn streak.
const MIST_SHAPES = 4;
const mistTexture = () => canvasTexture((g, size) => {
  const cell = size / 2, r = cell * 0.46;
  const blob = (x, y, radius, alpha) => {
    const fill = g.createRadialGradient(x, y, 0, x, y, radius);
    fill.addColorStop(0, `rgba(255,255,255,${alpha})`); fill.addColorStop(0.55, `rgba(255,255,255,${alpha * 0.55})`); fill.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = fill; g.beginPath(); g.arc(x, y, radius, 0, Math.PI * 2); g.fill();
  };
  // A thread of blood ending in a drop; angle and distances are measured from the middle of the shape.
  const streak = (angle, from, to, width = random(1, 3)) => {
    const bend = angle + random(-0.12, 0.12);
    g.strokeStyle = `rgba(255,255,255,${random(0.35, 0.8)})`; g.lineWidth = width;
    g.beginPath(); g.moveTo(Math.cos(angle) * from, Math.sin(angle) * from); g.lineTo(Math.cos(bend) * to, Math.sin(bend) * to); g.stroke();
    blob(Math.cos(bend) * to, Math.sin(bend) * to, random(1.5, 4), 0.85);
  };
  const shapes = [
    () => { // burst: a small core, lobes around it and threads in every direction
      blob(0, 0, r * 0.42, 0.75);
      for (let i = 0; i < 10; i++) { const a = random(0, 7), d = random(0.1, 0.4) * r; blob(Math.cos(a) * d, Math.sin(a) * d, random(0.1, 0.24) * r, random(0.3, 0.7)); }
      for (let i = 0; i < 12; i++) streak(random(0, 7), random(0.15, 0.4) * r, random(0.5, 0.95) * r);
    },
    () => { // fan: thrown to one side from where the bullet went in
      const way = random(0, 7);
      blob(-Math.cos(way) * r * 0.35, -Math.sin(way) * r * 0.35, r * 0.3, 0.8);
      for (let i = 0; i < 9; i++) { const a = way + random(-0.6, 0.6), d = random(-0.25, 0.45) * r; blob(Math.cos(a) * d, Math.sin(a) * d, random(0.08, 0.2) * r, random(0.3, 0.65)); }
      g.save(); g.translate(-Math.cos(way) * r * 0.35, -Math.sin(way) * r * 0.35);
      for (let i = 0; i < 16; i++) streak(way + random(-0.75, 0.75), random(0.1, 0.4) * r, random(0.6, 1.3) * r);
      g.restore();
    },
    () => { // drops: no core at all, denser towards the middle
      for (let i = 0; i < 70; i++) { const a = random(0, 7), d = Math.random() ** 1.6 * r * 0.95; blob(Math.cos(a) * d, Math.sin(a) * d, random(1.5, 6) * (1.2 - d / r), random(0.5, 0.95)); }
      for (let i = 0; i < 5; i++) streak(random(0, 7), random(0.1, 0.3) * r, random(0.4, 0.8) * r, random(1, 2));
    },
    () => { // torn: a ragged smear along one line with a few long threads
      const way = random(0, 7), across = way + Math.PI / 2;
      for (let i = 0; i < 9; i++) { const d = random(-0.5, 0.5) * r, off = random(-0.12, 0.12) * r; blob(Math.cos(way) * d + Math.cos(across) * off, Math.sin(way) * d + Math.sin(across) * off, random(0.12, 0.3) * r, random(0.35, 0.75)); }
      for (let i = 0; i < 8; i++) streak(way + (i % 2 ? Math.PI : 0) + random(-0.3, 0.3), random(0.2, 0.45) * r, random(0.6, 0.95) * r);
      for (let i = 0; i < 4; i++) streak(across + (i % 2 ? Math.PI : 0) + random(-0.4, 0.4), random(0.05, 0.15) * r, random(0.25, 0.5) * r, random(1, 2));
    },
  ];
  g.lineCap = 'round';
  shapes.forEach((draw, i) => {
    g.save(); g.beginPath(); g.rect((i % 2) * cell + 2, Math.floor(i / 2) * cell + 2, cell - 4, cell - 4); g.clip();
    g.translate((i % 2 + 0.5) * cell, (Math.floor(i / 2) + 0.5) * cell); draw(); g.restore();
  });
}, 256);

const HIDDEN = new THREE.Matrix4().makeScale(0, 0, 0);
const MISTS = 96;

/**
 * Blood droplets, stains, bleeding stumps and loose limbs. Everything is pooled, so fights never allocate draw calls.
 * groundAt(x, z, y): height of the surface below a point; blocked(x, z, radius, y): true inside a wall.
 */
export function createGore(scene, { groundAt, blocked }, { droplets = 420, stains = 320 } = {}) {
  const dummy = new THREE.Object3D(), axis = new THREE.Vector3(), flat = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2), UP = new THREE.Vector3(0, 1, 0);

  const drops = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 0), new THREE.MeshStandardMaterial({ color: '#4a0705', roughness: 0.25 }), droplets);
  drops.frustumCulled = false;
  const pool = Array.from({ length: droplets }, () => ({ life: 0, position: new THREE.Vector3(), velocity: new THREE.Vector3(), size: 0, stain: false }));
  let nextDrop = 0;

  function stainLayer(texture) {
    const mesh = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshStandardMaterial({
      map: texture, transparent: true, depthWrite: false, roughness: 0.32, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3,
    }), stains);
    mesh.frustumCulled = false; mesh.receiveShadow = true; mesh.renderOrder = 1;
    for (let i = 0; i < stains; i++) mesh.setMatrixAt(i, HIDDEN);
    return { mesh, next: 0 };
  }
  const splats = stainLayer(splatTexture()), smears = stainLayer(smearTexture());
  for (let i = 0; i < droplets; i++) drops.setMatrixAt(i, HIDDEN);

  // Clouds of blood where hits land. They face every camera, are not lit by the dark street and never get smaller on
  // screen than a hit needs to be seen from across the square. place: centre, size. look: 1 fresh .. 0 gone, rotation,
  // brightness, shape. form: how far the shape is pulled long (negative: mirrored), opacity.
  const quad = new THREE.PlaneGeometry(2, 2), mistGeometry = new THREE.InstancedBufferGeometry();
  const place = new THREE.InstancedBufferAttribute(new Float32Array(MISTS * 4), 4).setUsage(THREE.DynamicDrawUsage);
  const look = new THREE.InstancedBufferAttribute(new Float32Array(MISTS * 4), 4).setUsage(THREE.DynamicDrawUsage);
  const form = new THREE.InstancedBufferAttribute(new Float32Array(MISTS * 2).fill(1), 2).setUsage(THREE.DynamicDrawUsage);
  mistGeometry.index = quad.index; mistGeometry.setAttribute('position', quad.attributes.position);
  mistGeometry.setAttribute('place', place); mistGeometry.setAttribute('look', look); mistGeometry.setAttribute('form', form); mistGeometry.instanceCount = MISTS;
  const mist = new THREE.Mesh(mistGeometry, new THREE.ShaderMaterial({
    uniforms: { map: { value: mistTexture() } }, transparent: true, depthWrite: false,
    vertexShader: `attribute vec4 place,look;attribute vec2 form;varying vec2 vUv;varying vec3 vLook;
      void main(){vec2 cell=vec2(mod(look.w,2.),floor(look.w*.5));
        vUv=(cell+.5+position.xy*.48*vec2(sign(form.x),1.))*.5;vLook=vec3(look.x,look.z,form.y);
        vec4 view=viewMatrix*vec4(place.xyz,1.);
        float size=min(max(place.w,-view.z*.027),place.w*3.5),c=cos(look.y),s=sin(look.y),pull=abs(form.x);
        view.xy+=mat2(c,s,-s,c)*(position.xy*vec2(pull,1./pull))*size;gl_Position=projectionMatrix*view;}`,
    fragmentShader: `uniform sampler2D map;varying vec2 vUv;varying vec3 vLook;
      void main(){float density=texture2D(map,vUv).a;
        // Torn apart from the thin edges inwards instead of only dimmed.
        float alpha=clamp(density*1.5-(1.-vLook.x)*.8,0.,1.)*smoothstep(0.,.3,vLook.x)*vLook.z;
        // Thick blood is darker than the spray around it.
        vec3 color=mix(vec3(.13,.005,.004),vec3(.42,.02,.013),density)*(1.-.4*smoothstep(.55,1.,density));
        gl_FragColor=vec4(color*vLook.y,alpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  }));
  mist.frustumCulled = false; mist.renderOrder = 3;
  const mists = Array.from({ length: MISTS }, () => ({ life: 0, total: 1, size: 0, turn: 0, light: 1, shape: 0, pull: 1, opacity: 1, position: new THREE.Vector3(), velocity: new THREE.Vector3() }));
  let nextMist = 0;
  scene.add(drops, splats.mesh, smears.mesh, mist);

  function stain(layer, x, y, z, width, length, yaw) {
    dummy.position.set(x, y + 0.006 + layer.next * 0.00004, z);
    dummy.quaternion.setFromAxisAngle(UP, yaw).multiply(flat);
    dummy.scale.set(width, length, 1); dummy.updateMatrix();
    layer.mesh.setMatrixAt(layer.next, dummy.matrix); layer.mesh.instanceMatrix.needsUpdate = true;
    layer.next = (layer.next + 1) % stains;
  }

  const limbs = [], bleeding = [];
  let amount = 1;
  const api = {
    setAmount(value) { amount = value; },
    /** Spray of droplets; direction may be null for an even burst. */
    burst(point, direction, count, speed = 2.5, size = 0.011) {
      for (let i = 0; i < Math.round(count * amount); i++) {
        const drop = pool[nextDrop];
        nextDrop = (nextDrop + 1) % droplets;
        drop.life = 1.6; drop.position.copy(point); drop.size = size * (Math.random() < 0.12 ? random(0.9, 1.3) : random(0.25, 0.7)); drop.stain = Math.random() < 0.3;
        drop.velocity.set(random(-1, 1), random(-0.4, 1.3), random(-1, 1)).multiplyScalar(speed * 0.45);
        if (direction) drop.velocity.addScaledVector(direction, speed * random(0.3, 1.1));
      }
    },
    /**
     * Cloud of blood where a hit lands: a quick burst, a thinner veil that hangs for a moment and, every other time, a spurt
     * thrown clear of them. Each takes another shape, size, turn and opacity, so hits do not repeat themselves.
     * direction: the way it is thrown; size: radius in metres; light: how bright the spot is, 0 to 1.
     */
    mist(point, direction, size = 0.29, light = 1) {
      const first = Math.floor(Math.random() * MIST_SHAPES), puffs = [[1, 0.24, 2.4, 1], [1.45, 0.45, 0.9, 0.7]];
      if (Math.random() < 0.5) puffs.push([0.65, 0.3, 3.6, 0.9]);
      puffs.forEach(([scale, life, speed, shade], k) => {
        const puff = mists[nextMist];
        nextMist = (nextMist + 1) % MISTS;
        puff.life = puff.total = life * random(0.85, 1.2); puff.size = size * scale * random(0.7, 1.2); puff.turn = random(0, 7);
        puff.light = light * shade * random(0.8, 1); puff.shape = (first + k) % MIST_SHAPES;
        puff.pull = random(0.75, 1.3) * (Math.random() < 0.5 ? -1 : 1); puff.opacity = random(0.5, 0.75);
        puff.position.copy(point); puff.velocity.set(random(-0.6, 0.6), random(0, 0.8), random(-0.6, 0.6)).addScaledVector(direction, speed * random(0.7, 1.2));
      });
    },
    splat(x, y, z, size) { stain(splats, x, groundAt(x, z, y + 0.3), z, size * random(0.8, 1.2), size * random(0.8, 1.2), random(0, 7)); },
    smear(x, y, z, yaw, width = 0.5, length = 0.75) { stain(smears, x, groundAt(x, z, y + 0.3), z, width * random(0.85, 1.15), length, yaw); },
    /** Let a stump spurt, then drip. The object's +Y is the direction of the wound. */
    bleed(object, seconds = 3.5) { bleeding.push({ object, left: seconds, total: seconds, wait: 0, pulse: 0 }); },
    /** piece: result of detach(); velocity: launch speed in world space. */
    throwLimb({ group, length, radius }, velocity) {
      scene.add(group);
      axis.set(0, 1, 0).applyQuaternion(group.quaternion);
      const root = group.position.clone(), tip = root.clone().addScaledVector(axis, length);
      const twist = new THREE.Vector3(random(-1, 1), random(0.2, 1), random(-1, 1)).multiplyScalar(1.6);
      limbs.push({ group, length, radius, points: [root, tip], velocity: [velocity.clone().sub(twist), velocity.clone().add(twist)], axis: axis.clone(), roll: random(-9, 9), life: 14, thud: true, floor: 0, drip: 0.5 });
      for (let i = 0; i < limbs.length - 26; i++) limbs[i].life = Math.min(limbs[i].life, 1);
      return group;
    },
    onThud: null,
    update(dt) {
      let dirty = false;
      for (let i = 0; i < droplets; i++) {
        const drop = pool[i];
        if (drop.life <= 0) continue;
        dirty = true; drop.life -= dt;
        drop.velocity.y -= 9.8 * dt; drop.position.addScaledVector(drop.velocity, dt);
        const floor = groundAt(drop.position.x, drop.position.z, drop.position.y + 0.25);
        if (drop.position.y <= floor) {
          if (drop.stain) api.splat(drop.position.x, floor, drop.position.z, random(0.07, 0.2));
          drop.life = 0;
        }
        if (drop.life <= 0) { drops.setMatrixAt(i, HIDDEN); continue; }
        const speed = drop.velocity.length();
        dummy.position.copy(drop.position);
        dummy.quaternion.setFromUnitVectors(UP, axis.copy(drop.velocity).divideScalar(speed || 1));
        dummy.scale.set(drop.size, drop.size * (1 + Math.min(speed * 0.6, 4)), drop.size); dummy.updateMatrix();
        drops.setMatrixAt(i, dummy.matrix);
      }
      if (dirty) drops.instanceMatrix.needsUpdate = true;

      let misty = false;
      mists.forEach((puff, i) => {
        if (puff.life <= 0) return;
        misty = true; puff.life -= dt;
        const age = 1 - Math.max(0, puff.life) / puff.total;
        puff.velocity.multiplyScalar(Math.exp(-dt * 7)); puff.velocity.y -= 1.5 * dt; puff.position.addScaledVector(puff.velocity, dt);
        place.setXYZW(i, puff.position.x, puff.position.y, puff.position.z, puff.life > 0 ? puff.size * (0.75 + 0.6 * Math.sqrt(age)) : 0);
        look.setXYZW(i, 1 - age, puff.turn, puff.light, puff.shape); form.setXY(i, puff.pull, puff.opacity);
      });
      if (misty) place.needsUpdate = look.needsUpdate = form.needsUpdate = true;

      for (let i = bleeding.length - 1; i >= 0; i--) {
        const wound = bleeding[i];
        wound.left -= dt; wound.wait -= dt; wound.pulse += dt;
        if (wound.left <= 0 || !wound.object.parent) { bleeding.splice(i, 1); continue; }
        if (wound.wait > 0) continue;
        const strength = wound.left / wound.total, beat = Math.max(0, Math.sin(wound.pulse * 9)) ** 2;
        wound.wait = 0.03 + (1 - strength) * 0.12;
        const from = new THREE.Vector3().setFromMatrixPosition(wound.object.matrixWorld);
        axis.setFromMatrixColumn(wound.object.matrixWorld, 1).normalize();
        api.burst(from, axis, 2 + Math.round(beat * strength * 7), 0.5 + beat * strength * 2.6, 0.011);
      }

      for (let i = limbs.length - 1; i >= 0; i--) {
        const limb = limbs[i], { points, velocity } = limb;
        limb.life -= dt; limb.drip -= dt;
        if (limb.life <= 0) { limb.group.removeFromParent(); limbs.splice(i, 1); continue; }
        // Two points joined by a rod: tumbles in the air and always comes to rest lying flat.
        let grounded = 0;
        points.forEach((point, k) => {
          velocity[k].y -= 11 * dt;
          const x = point.x + velocity[k].x * dt, z = point.z + velocity[k].z * dt;
          if (blocked(x, z, 0.05, point.y)) { velocity[k].x *= -0.3; velocity[k].z *= -0.3; } else { point.x = x; point.z = z; }
          const floor = groundAt(point.x, point.z, point.y + 0.2) + limb.radius * (k ? 0.75 : 0.9);
          point.y += velocity[k].y * dt;
          if (point.y > floor) return;
          grounded++;
          if (limb.thud && velocity[k].y < -1.5) { limb.thud = false; api.splat(point.x, floor, point.z, 0.4); api.onThud?.(point); }
          point.y = floor;
          velocity[k].y = velocity[k].y < -1.2 ? velocity[k].y * -0.28 : 0;
          const grip = Math.exp(-dt * 9); velocity[k].x *= grip; velocity[k].z *= grip;
        });
        axis.subVectors(points[1], points[0]);
        const error = axis.length() - limb.length; axis.normalize();
        points[0].addScaledVector(axis, error / 2); points[1].addScaledVector(axis, -error / 2);
        const apart = velocity[1].clone().sub(velocity[0]).dot(axis) / 2;
        velocity[0].addScaledVector(axis, apart); velocity[1].addScaledVector(axis, -apart);
        limb.roll *= Math.exp(-dt * (grounded ? 8 : 0.4));
        dummy.quaternion.setFromUnitVectors(limb.axis, axis);
        limb.group.quaternion.premultiply(dummy.quaternion).premultiply(dummy.quaternion.setFromAxisAngle(axis, limb.roll * dt));
        limb.axis.copy(axis); limb.group.position.copy(points[0]);
        if (limb.life < 1) limb.group.position.y -= (1 - limb.life) * 0.25;
        if (!grounded && limb.drip <= 0) { limb.drip = 0.04; api.burst(points[0], null, 1, 0.8); }
      }
    },
    clear() {
      for (const { group } of limbs) group.removeFromParent();
      limbs.length = bleeding.length = 0;
      pool.forEach((drop, i) => { drop.life = 0; drops.setMatrixAt(i, HIDDEN); }); drops.instanceMatrix.needsUpdate = true;
      mists.forEach((puff, i) => { puff.life = 0; place.setW(i, 0); }); place.needsUpdate = true;
      for (const { mesh } of [splats, smears]) { for (let i = 0; i < stains; i++) mesh.setMatrixAt(i, HIDDEN); mesh.instanceMatrix.needsUpdate = true; }
    },
    get limbs() { return limbs; },
  };
  return api;
}
