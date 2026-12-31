import * as THREE from 'three';

const random = (min, max) => min + Math.random() * (max - min);
const PUFFS = 190, SPARKS = 220, CHUNKS = 64, MARKS = 6;

/** Tileable cloud noise: R and G hold two independent billowing fields, B a fine one for the edges. */
function noiseTexture(size = 256) {
  const data = new Uint8Array(size * size * 4);
  const field = (cells, seed) => {
    const grid = Float32Array.from({ length: cells * cells }, (_, i) => { const s = Math.sin(i * 127.1 + seed * 311.7) * 43758.5453; return s - Math.floor(s); });
    return (x, y) => {
      const u = x * cells, v = y * cells, i = Math.floor(u), j = Math.floor(v);
      let a = u - i, b = v - j; a = a * a * (3 - 2 * a); b = b * b * (3 - 2 * b);
      const at = (p, q) => grid[(q % cells) * cells + (p % cells)];
      return (at(i, j) * (1 - a) + at(i + 1, j) * a) * (1 - b) + (at(i, j + 1) * (1 - a) + at(i + 1, j + 1) * a) * b;
    };
  };
  const stack = (first, seed) => [0, 1, 2, 3, 4].map((k) => [field(first << k, seed + k), 0.55 ** k]);
  const channels = [stack(4, 1), stack(4, 9), stack(16, 17)].map((octaves) => {
    const total = octaves.reduce((sum, [, weight]) => sum + weight, 0);
    // Folded noise gives round, cauliflower-like billows instead of smooth blobs.
    return (x, y) => octaves.reduce((sum, [sample, weight]) => sum + (1 - Math.abs(sample(x, y) * 2 - 1)) * weight, 0) / total;
  });
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const at = (y * size + x) * 4;
    channels.forEach((channel, k) => { data[at + k] = Math.min(255, Math.max(0, (channel(x / size, y / size) - 0.2) * 1.55 * 255)); });
    data[at + 3] = 255;
  }
  const texture = new THREE.DataTexture(data, size, size);
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping; texture.magFilter = THREE.LinearFilter; texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true; texture.needsUpdate = true;
  return texture;
}

function scorchTexture() {
  const size = 256, canvas = document.createElement('canvas'); canvas.width = canvas.height = size;
  const g = canvas.getContext('2d'), c = size / 2;
  const core = g.createRadialGradient(c, c, 0, c, c, c);
  core.addColorStop(0, 'rgba(6,5,4,.96)'); core.addColorStop(0.28, 'rgba(9,7,6,.86)'); core.addColorStop(0.6, 'rgba(12,10,8,.36)'); core.addColorStop(1, 'rgba(12,10,8,0)');
  g.fillStyle = core; g.fillRect(0, 0, size, size);
  // Soot shot outwards in rays.
  for (let i = 0; i < 90; i++) {
    const a = Math.random() * Math.PI * 2, from = random(14, 50), to = from + random(20, 74), width = random(0.012, 0.06);
    g.fillStyle = `rgba(7,6,5,${random(0.12, 0.5)})`; g.beginPath();
    g.moveTo(c + Math.cos(a - width) * from, c + Math.sin(a - width) * from); g.lineTo(c + Math.cos(a) * to, c + Math.sin(a) * to); g.lineTo(c + Math.cos(a + width) * from, c + Math.sin(a + width) * from); g.fill();
  }
  for (let i = 0; i < 260; i++) { const a = Math.random() * 7, d = random(6, 122); g.fillStyle = `rgba(5,4,4,${random(0.2, 0.7)})`; g.fillRect(c + Math.cos(a) * d, c + Math.sin(a) * d, random(1, 3), random(1, 3)); }
  const texture = new THREE.CanvasTexture(canvas); texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

/**
 * Explosions out of fixed pools: billowing fire that cools into smoke, a ground wave of dust, sparks, burning fragments,
 * a flash that lights the street and a scorch mark. groundAt(x, z, y): height of the surface below a point.
 */
export function createExplosions(scene, groundAt) {
  const quad = new THREE.PlaneGeometry(2, 2);
  function instanced(count, sizes) {
    const geometry = new THREE.InstancedBufferGeometry(); geometry.index = quad.index; geometry.setAttribute('position', quad.attributes.position);
    for (const [name, size] of Object.entries(sizes)) geometry.setAttribute(name, new THREE.InstancedBufferAttribute(new Float32Array(count * size), size).setUsage(THREE.DynamicDrawUsage));
    geometry.instanceCount = 1;
    return geometry;
  }
  const uniforms = { noise: { value: noiseTexture() }, glow: { value: 0 }, glowAt: { value: new THREE.Vector3() }, moon: { value: new THREE.Vector3(-0.52, 0.56, 0.64).normalize() } };
  const puffGeometry = instanced(PUFFS, { place: 4, state: 4, look: 4 });
  const puffs = new THREE.Mesh(puffGeometry, new THREE.ShaderMaterial({
    uniforms, transparent: true, depthWrite: false, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
    // place: centre, size. state: age 0..1, seed, rotation, floor height. look: heat, density, tint (0 smoke .. 1 dust), stretch.
    vertexShader: `attribute vec4 place,state,look;varying vec2 vUv;varying vec4 vState,vLook;varying vec3 vWorld,vRight,vUp;varying float vNear;
      void main(){vUv=position.xy;vState=state;vLook=look;
        vRight=vec3(viewMatrix[0][0],viewMatrix[1][0],viewMatrix[2][0]);vUp=vec3(viewMatrix[0][1],viewMatrix[1][1],viewMatrix[2][1]);
        vWorld=place.xyz+(vRight*position.x+vUp*position.y*look.w)*place.w;
        vec4 view=viewMatrix*vec4(vWorld,1.);vNear=-view.z;gl_Position=projectionMatrix*view;}`,
    fragmentShader: `uniform sampler2D noise;uniform float glow;uniform vec3 glowAt,moon;
      varying vec2 vUv;varying vec4 vState,vLook;varying vec3 vWorld,vRight,vUp;varying float vNear;
      vec3 fire(float t){ // black body: dull red, orange, yellow, white
        return vec3(1.,.13,.012)*smoothstep(.02,.35,t)*1.1+vec3(1.,.42,.06)*smoothstep(.25,.7,t)*3.2+vec3(1.,.78,.36)*smoothstep(.6,1.05,t)*9.;}
      void main(){
        float age=vState.x,seed=vState.y,c=cos(vState.z),s=sin(vState.z);
        vec2 p=vUv,q=mat2(c,-s,s,c)*vUv;
        vec2 base=q*.21+vec2(seed*.37,seed*.71);
        vec3 slow=texture2D(noise,base*.55+age*.03).rgb;
        q+=(slow.rg-.5)*.62;
        vec3 n=texture2D(noise,q*.24+vec2(seed*.37,seed*.71)-age*.05).rgb;
        float billow=n.r*.68+n.b*.32,r=length(p)+(.5-slow.g)*.42;
        float body=clamp(1.-r*r,0.,1.)*(.35+billow*1.05);
        float eaten=mix(.10,.62,age*age);
        float density=smoothstep(eaten,eaten+.26,body)*vLook.y;
        density*=smoothstep(0.,.42,vWorld.y-vState.w)*smoothstep(.35,mix(3.4,1.5,clamp(vLook.x*2.,0.,1.)),vNear)*(1.-smoothstep(.72,1.,age));
        if(density<.004) discard;
        // Lit as a lumpy ball: thin edges and the side towards the moon are brighter.
        vec2 slope=vec2(texture2D(noise,q*.24+vec2(seed*.37+.02,seed*.71)-age*.05).r-n.r,texture2D(noise,q*.24+vec2(seed*.37,seed*.71+.02)-age*.05).r-n.r);
        vec3 normal=normalize(vRight*(p.x-slope.x*5.)+vUp*(p.y-slope.y*5.)+cross(vRight,vUp)*.75);
        vec3 albedo=mix(vec3(.085,.078,.072),vec3(.34,.29,.23),vLook.z)*(.55+billow*.7);
        float moonlight=max(dot(normal,moon),0.)*.55+.13;
        vec3 toGlow=glowAt-vWorld;float d2=dot(toGlow,toGlow);
        vec3 lit=albedo*(vec3(.55,.68,.95)*moonlight+vec3(1.,.5,.17)*glow*(.35+.65*max(dot(normal,normalize(toGlow)),0.))/(1.+d2*.35));
        float heat=vLook.x*(.35+body*1.1)-(1.-billow)*.42*(1.2-vLook.x)-.08;
        vec3 flame=vLook.x>.001?fire(heat)*smoothstep(.0,.25,density):vec3(0.);
        float burning=clamp(heat*1.6,0.,1.)*step(.001,vLook.x);
        gl_FragColor=vec4(lit*density*(1.-burning)+flame*density,density*(1.-burning*.35));
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  }));
  const sparkGeometry = instanced(SPARKS, { place: 4, motion: 4 });
  const sparks = new THREE.Mesh(sparkGeometry, new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    // place: centre, brightness. motion: velocity, width. A spark is drawn as long as it travels in a frame of film.
    vertexShader: `attribute vec4 place,motion;varying vec2 vUv;varying float vHeat;
      void main(){vUv=position.xy;vHeat=place.w;vec4 view=viewMatrix*vec4(place.xyz,1.);vec3 v=(viewMatrix*vec4(motion.xyz,0.)).xyz;
        vec2 along=length(v.xy)>.001?normalize(v.xy):vec2(0.,1.),side=vec2(-along.y,along.x);
        float width=motion.w*max(1.,-view.z*.09);
        view.xy+=along*position.y*(width+length(v)*.016)+side*position.x*width;gl_Position=projectionMatrix*view;}`,
    fragmentShader: `varying vec2 vUv;varying float vHeat;
      void main(){float core=(1.-abs(vUv.x))*(1.-vUv.y*vUv.y);
        gl_FragColor=vec4(mix(vec3(1.,.2,.03),vec3(1.,.74,.38),vHeat)*core*core*vHeat*9.,1.);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  }));
  puffs.frustumCulled = sparks.frustumCulled = false; puffs.renderOrder = 4; sparks.renderOrder = 5;
  const chunks = new THREE.InstancedMesh(new THREE.DodecahedronGeometry(1, 0), new THREE.MeshStandardMaterial({ roughness: 0.95 }), CHUNKS);
  chunks.frustumCulled = false; chunks.castShadow = true;
  for (let i = 0; i < CHUNKS; i++) { chunks.setMatrixAt(i, new THREE.Matrix4().makeScale(0, 0, 0)); chunks.setColorAt(i, new THREE.Color('#1c1916')); }
  const flash = new THREE.Sprite(new THREE.SpriteMaterial({ map: (() => {
    const canvas = document.createElement('canvas'); canvas.width = canvas.height = 128;
    const g = canvas.getContext('2d'), glow = g.createRadialGradient(64, 64, 0, 64, 64, 64);
    glow.addColorStop(0, 'rgba(255,255,255,1)'); glow.addColorStop(0.16, 'rgba(255,236,196,.85)'); glow.addColorStop(0.45, 'rgba(255,176,90,.22)'); glow.addColorStop(1, 'rgba(255,140,50,0)');
    g.fillStyle = glow; g.fillRect(0, 0, 128, 128);
    return new THREE.CanvasTexture(canvas);
  })(), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, fog: false }));
  // Pressure wave: a shell of air only seen edge-on, gone within a tenth of a second.
  const wave = new THREE.Mesh(new THREE.SphereGeometry(1, 40, 20), new THREE.ShaderMaterial({
    uniforms: { power: { value: 0 } }, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    vertexShader: 'varying vec3 vN,vV;void main(){vec4 view=modelViewMatrix*vec4(position,1.);vN=normalMatrix*normal;vV=-view.xyz;gl_Position=projectionMatrix*view;}',
    fragmentShader: 'uniform float power;varying vec3 vN,vV;void main(){float rim=1.-abs(dot(normalize(vN),normalize(vV)));gl_FragColor=vec4(vec3(.8,.86,1.)*pow(rim,5.)*power,1.);}',
  }));
  const light = new THREE.PointLight('#ffa24d', 0, 38, 1.7);
  scene.add(puffs, sparks, chunks, flash, wave, light);
  flash.material.opacity = 0;
  const scorch = new THREE.MeshStandardMaterial({ map: scorchTexture(), transparent: true, depthWrite: false, roughness: 1, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  const marks = Array.from({ length: MARKS }, () => {
    const mark = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), scorch);
    mark.scale.setScalar(0); mark.receiveShadow = true; scene.add(mark);
    return mark;
  });

  let clouds = [], embers = [], debris = [], nextMark = 0, time = Infinity, power = 0;
  const dummy = new THREE.Object3D(), ash = new THREE.Color(), hot = new THREE.Color('#ff6a1c').multiplyScalar(5), cold = new THREE.Color('#1c1916');
  function puff(position, velocity, { life, from, to, heat = 0, density = 1, dust = 0, drag = 3, rise = 0, wait = 0, floor = 0, cool = 3, stretch = 1 }) {
    if (clouds.length >= PUFFS) clouds.shift();
    clouds.push({ position: position.clone(), velocity: velocity.clone(), age: -wait, life, from, to, heat, density, dust, drag, rise, floor, cool, stretch, seed: Math.random() * 40, turn: random(0, 7), spin: random(-0.5, 0.5) });
  }
  const direction = (up = 0) => new THREE.Vector3(random(-1, 1), random(-1, 1) + up, random(-1, 1)).normalize();

  return {
    light,
    /** amount: share of the particles, for lower effect settings. */
    burst(point, amount = 1) {
      const floor = groundAt(point.x, point.z, point.y), many = (count) => Math.round(count * amount);
      time = 0; power = 1; light.position.copy(point).setY(point.y + 0.5); flash.position.copy(point); wave.position.copy(point);
      uniforms.glowAt.value.copy(point);
      // Fireball: hot jets first, then slower rolling flame that turns into the smoke column.
      for (let i = 0; i < many(16); i++) { const d = direction(0.25); puff(point.clone().addScaledVector(d, 0.15), d.multiplyScalar(random(9, 17)), { life: random(0.35, 0.6), from: 0.25, to: random(0.7, 1.15), heat: 1.25, drag: 8, floor, cool: 4.4, rise: 1 }); }
      for (let i = 0; i < many(26); i++) { const d = direction(0.45); puff(point.clone().addScaledVector(d, random(0.1, 0.4)), d.multiplyScalar(random(3, 8.5)), { life: random(0.9, 1.7), from: 0.4, to: random(1.1, 1.9), heat: random(0.95, 1.2), drag: 4.6, rise: random(1.2, 2.4), floor, cool: random(2, 3), wait: random(0, 0.04) }); }
      for (let i = 0; i < many(26); i++) { const d = direction(0.8); puff(point.clone().addScaledVector(d, random(0.2, 0.7)), d.multiplyScalar(random(1.5, 4.5)), { life: random(2.6, 4.8), from: 0.6, to: random(1.7, 3), heat: random(0, 0.35), density: 0.82, drag: 2.6, rise: random(0.8, 1.7), floor, cool: 4, wait: random(0.05, 0.25) }); }
      // Dust torn off the paving runs outwards along the ground.
      for (let i = 0; i < many(34); i++) {
        const a = i / many(34) * Math.PI * 2 + random(-0.1, 0.1), d = new THREE.Vector3(Math.cos(a), 0.05, Math.sin(a));
        puff(new THREE.Vector3(point.x, floor + 0.25, point.z).addScaledVector(d, 0.5), d.multiplyScalar(random(9, 15)), { life: random(1.4, 2.9), from: 0.3, to: random(1, 1.7), density: 0.5, dust: 1, drag: 4.4, rise: 0.18, floor: floor - 0.1, stretch: 0.62 });
      }
      for (let i = 0; i < many(120); i++) { const d = direction(0.5); embers.push({ position: point.clone(), velocity: d.multiplyScalar(random(5, 24)), life: random(0.35, 1.5), total: 1.5, width: random(0.006, 0.014) }); }
      if (embers.length > SPARKS) embers = embers.slice(-SPARKS);
      for (let i = 0; i < many(38); i++) {
        const d = direction(0.7), size = random(0.015, 0.07) * (i % 9 ? 1 : 1.5);
        debris.push({ position: point.clone().setY(Math.max(point.y - 0.5, floor + 0.2)), velocity: d.multiplyScalar(random(4, 13)), size: new THREE.Vector3(size, size * random(0.4, 0.8), size * random(0.6, 1)), spin: direction(), rate: random(4, 18), angle: 0, life: random(6, 9), trail: i < many(9) ? 0 : Infinity, heat: i < many(9) ? 1 : random(0, 0.4) });
      }
      if (debris.length > CHUNKS) debris = debris.slice(-CHUNKS);
      const mark = marks[nextMark]; nextMark = (nextMark + 1) % MARKS;
      mark.position.set(point.x, floor + 0.009 + nextMark * 0.0004, point.z); mark.rotation.y = random(0, 7); mark.scale.setScalar(random(4.4, 5.2)); mark.updateMatrixWorld();
    },
    /** eye: camera the clouds are sorted for, far to near. */
    update(dt, eye) {
      time += dt; power = Math.exp(-time * 5.5);
      const flicker = 0.85 + Math.random() * 0.3;
      light.intensity = time < 1.6 ? (900 * Math.exp(-time * 16) + 120 * Math.exp(-time * 3.6) * flicker) : 0;
      uniforms.glow.value = time < 2 ? 26 * Math.exp(-time * 9) + 5 * Math.exp(-time * 2.6) * flicker : 0;
      flash.material.opacity = Math.max(0, 1 - time / 0.11); flash.scale.setScalar(time < 0.2 ? 5 + time * 46 : 0.001);
      wave.scale.setScalar(time < 0.2 ? 0.4 + time * 38 : 0.001); wave.material.uniforms.power.value = Math.max(0, 0.16 * (1 - time / 0.09));

      for (const chunk of debris) {
        chunk.life -= dt; chunk.heat = Math.max(0, chunk.heat - dt * 0.7);
        const floor = groundAt(chunk.position.x, chunk.position.z, chunk.position.y + 0.3) + chunk.size.y * 0.7;
        chunk.velocity.y -= 12 * dt; chunk.position.addScaledVector(chunk.velocity, dt); chunk.angle += chunk.rate * dt;
        if (chunk.position.y < floor) {
          chunk.position.y = floor;
          chunk.velocity.y = chunk.velocity.y < -1.4 ? -chunk.velocity.y * 0.32 : 0; chunk.velocity.x *= 0.62; chunk.velocity.z *= 0.62; chunk.rate *= 0.5;
        }
        // Burning fragments draw a thread of smoke behind them.
        chunk.trail -= dt;
        if (chunk.trail <= 0 && chunk.life > 4.5 && chunk.velocity.lengthSq() > 3) { chunk.trail = 0.035; puff(chunk.position, new THREE.Vector3(random(-0.2, 0.2), 0.3, random(-0.2, 0.2)), { life: random(0.7, 1.3), from: 0.07, to: random(0.25, 0.42), heat: chunk.heat * 0.75, density: 0.6, drag: 2, rise: 0.4, floor: -99, cool: 5 }); }
      }
      debris = debris.filter(({ life }) => life > 0);
      for (let i = 0; i < CHUNKS; i++) {
        const chunk = debris[i];
        if (!chunk) { if (i <= (chunks.userData.used ?? 0)) { dummy.scale.setScalar(0); dummy.updateMatrix(); chunks.setMatrixAt(i, dummy.matrix); } continue; }
        dummy.position.copy(chunk.position); dummy.quaternion.setFromAxisAngle(chunk.spin, chunk.angle); dummy.scale.copy(chunk.size).multiplyScalar(Math.min(1, chunk.life)); dummy.updateMatrix();
        chunks.setMatrixAt(i, dummy.matrix); chunks.setColorAt(i, ash.copy(cold).lerp(hot, chunk.heat * chunk.heat * 0.22));
      }
      if (debris.length || chunks.userData.used) { chunks.instanceMatrix.needsUpdate = true; chunks.instanceColor.needsUpdate = true; }
      chunks.userData.used = debris.length;

      for (const cloud of clouds) {
        cloud.age += dt;
        if (cloud.age < 0) continue;
        const slow = Math.exp(-cloud.drag * dt);
        cloud.velocity.multiplyScalar(slow); cloud.velocity.y += (cloud.rise * (1 - slow)); cloud.velocity.x += 0.12 * dt;
        cloud.position.addScaledVector(cloud.velocity, dt); cloud.turn += cloud.spin * dt;
        cloud.near = eye ? cloud.position.distanceToSquared(eye) : 0;
      }
      clouds = clouds.filter(({ age, life }) => age < life).sort((a, b) => b.near - a.near);
      const { place, state, look } = puffGeometry.attributes;
      let count = 0;
      for (const cloud of clouds) {
        if (cloud.age < 0) continue;
        const t = cloud.age / cloud.life, size = cloud.from + (cloud.to - cloud.from) * (1 - Math.exp(-t * 3.4)) / 0.967;
        place.setXYZW(count, cloud.position.x, cloud.position.y, cloud.position.z, size);
        state.setXYZW(count, t, cloud.seed, cloud.turn, cloud.floor);
        look.setXYZW(count, cloud.heat * Math.exp(-cloud.age * cloud.cool), cloud.density, cloud.dust, cloud.stretch);
        count++;
      }
      if (!count) { place.setXYZW(0, 0, -50, 0, 0.001); count = 1; }
      puffGeometry.instanceCount = count; place.needsUpdate = state.needsUpdate = look.needsUpdate = true;

      const spot = sparkGeometry.attributes.place, motion = sparkGeometry.attributes.motion;
      count = 0;
      for (const ember of embers) {
        ember.life -= dt; ember.velocity.multiplyScalar(Math.exp(-2.4 * dt)); ember.velocity.y -= 7 * dt;
        ember.position.addScaledVector(ember.velocity, dt);
        const floor = groundAt(ember.position.x, ember.position.z, ember.position.y + 0.2);
        if (ember.position.y < floor + 0.01) { ember.position.y = floor + 0.01; ember.velocity.y *= -0.4; ember.velocity.x *= 0.6; ember.velocity.z *= 0.6; }
        if (ember.life <= 0) continue;
        spot.setXYZW(count, ember.position.x, ember.position.y, ember.position.z, Math.min(1, ember.life / 0.7));
        motion.setXYZW(count, ember.velocity.x, ember.velocity.y, ember.velocity.z, ember.width); count++;
      }
      embers = embers.filter(({ life }) => life > 0);
      if (!count) { spot.setXYZW(0, 0, -50, 0, 0); motion.setXYZW(0, 0, 0, 0, 0); count = 1; }
      sparkGeometry.instanceCount = count; spot.needsUpdate = motion.needsUpdate = true;
    },
    clear() {
      clouds = []; embers = []; debris = []; time = Infinity;
      for (const mark of marks) { mark.scale.setScalar(0); mark.updateMatrixWorld(); }
    },
  };
}
