import * as THREE from 'three';

// Two dozen lamps light the village. As ordinary point lights their data would be sent to the graphics card again for every
// material and view, so lamps that never change are written into the shaders as constants (see createLamps). Scenes without
// any point light, such as the one that draws the weapon, are left alone.
const { lights_fragment_begin: LIT, lights_pars_begin: LIGHT_DATA } = THREE.ShaderChunk;
//
// Shading is kept cheap on purpose: a branch per lamp would be flattened by the driver, so every pixel would pay the full
// glossy model for every lamp. Instead all of them add plain diffuse light and only the strongest one also gets a highlight.
function bakeLamps(lamps) {
  const number = (value) => value.toFixed(5), list = (pick) => lamps.map((lamp) => `vec4(${pick(lamp).map(number).join(',')})`).join(',');
  const data = `
#ifdef STANDARD
  #define LAMP_DIFFUSE material.diffuseContribution
#else
  #define LAMP_DIFFUSE material.diffuseColor
#endif
#if NUM_POINT_LIGHTS > 0
  const vec4 LAMP_AT[${lamps.length}] = vec4[${lamps.length}](${list(({ at, distance }) => [at.x, at.y, at.z, 1 / distance ** 2])});
  const vec4 LAMP_COLOR[${lamps.length}] = vec4[${lamps.length}](${list(({ color, intensity }) => [color.r * intensity, color.g * intensity, color.b * intensity, 0])});
#endif`;
  const shade = 'RE_Direct( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );';
  const start = LIT.indexOf('IncidentLight directLight;') + 'IncidentLight directLight;'.length, point = LIT.indexOf(shade, LIT.indexOf('getPointLightInfo'));
  THREE.ShaderChunk.lights_pars_begin = LIGHT_DATA + data;
  THREE.ShaderChunk.lights_fragment_begin = `${LIT.slice(0, start)}
#if ( NUM_POINT_LIGHTS > 0 ) && defined( RE_Direct )
  {
    vec3 lampHere = cameraPosition - vViewPosition * mat3( viewMatrix ), lampNormal = geometryNormal * mat3( viewMatrix );
    vec3 lampLight = vec3( 0. ), strongest = vec3( 0. ), toStrongest = vec3( 0., 1., 0. );
    float most = 0.;
    for ( int i = 0; i < ${lamps.length}; i ++ ) {
      vec3 toLamp = LAMP_AT[ i ].xyz - lampHere;
      float away = dot( toLamp, toLamp ), fade = away * LAMP_AT[ i ].w;
      fade = saturate( 1. - fade * fade ); fade *= fade / max( away, .04 );
      toLamp *= inversesqrt( away );
      float arriving = fade * saturate( dot( lampNormal, toLamp ) ), first = step( most, arriving );
      lampLight += LAMP_COLOR[ i ].rgb * arriving;
      most = max( most, arriving ); toStrongest = mix( toStrongest, toLamp, first ); strongest = mix( strongest, LAMP_COLOR[ i ].rgb * fade, first );
    }
    reflectedLight.directDiffuse += max( lampLight - strongest * most, vec3( 0. ) ) * BRDF_Lambert( LAMP_DIFFUSE );
    directLight.direction = mat3( viewMatrix ) * toStrongest; directLight.color = strongest; directLight.visible = true;
    ${shade}
  }
#endif
${LIT.slice(start, point)}reflectedLight.directDiffuse += saturate( dot( geometryNormal, directLight.direction ) ) * directLight.color * BRDF_Lambert( LAMP_DIFFUSE );${LIT.slice(point + shade.length)}`;
}

/** Towards the moon: high over the caldera in the south-west, so it lights the church and every south front. */
export const MOON_DIRECTION = new THREE.Vector3(-0.52, 0.56, 0.64).normalize();
const FOG = '#060b14';
const LAMP_COLOR = '#ffc48f';

const NOISE = `
  float hash(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
  float noise(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(hash(i),hash(i+vec2(1,0)),f.x),mix(hash(i+vec2(0,1)),hash(i+vec2(1,1)),f.x),f.y);}
  float fbm(vec2 p){return noise(p)*.52+noise(p*2.1+7.)*.27+noise(p*4.3+3.)*.14+noise(p*8.7)*.07;}`;

function radialTexture(stops, size = 128) {
  const canvas = document.createElement('canvas'); canvas.width = canvas.height = size;
  const context = canvas.getContext('2d'), gradient = context.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  for (const [at, color] of stops) gradient.addColorStop(at, color);
  context.fillStyle = gradient; context.fillRect(0, 0, size, size);
  const texture = new THREE.CanvasTexture(canvas); texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

/** Sky with stars and moon, moonlight, sea and the islands on the horizon. Meshes marked `userData.dynamic` are never batched. */
export function createNight(scene, moonMap, animated, random) {
  scene.fog = new THREE.FogExp2(FOG, 0.0085);
  const sky = new THREE.Mesh(new THREE.SphereGeometry(480, 32, 24), new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, uniforms: { moon: { value: MOON_DIRECTION }, time: { value: 0 } },
    vertexShader: 'varying vec3 vPos;void main(){vPos=position;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
    fragmentShader: `uniform vec3 moon;uniform float time;varying vec3 vPos;${NOISE}
      float hash3(vec3 p){return fract(sin(dot(p,vec3(127.1,311.7,74.7)))*43758.5453);}
      vec3 stars(vec3 dir,float density,float size){
        vec3 p=dir*density,id=floor(p),f=fract(p)-.5;float pick=hash3(id);
        if(pick<.984) return vec3(0.);
        vec3 offset=(vec3(hash3(id+3.1),hash3(id+5.7),hash3(id+9.2))-.5)*.6;
        float glint=smoothstep(size,0.,length(f-offset)),power=pow(hash3(id+1.7),5.);
        float twinkle=.75+.25*sin(time*(1.5+hash3(id)*4.)+pick*900.);
        return mix(vec3(.65,.78,1.),vec3(1.,.86,.7),hash3(id+2.3))*glint*(.12+power*1.6)*twinkle;}
      void main(){vec3 dir=normalize(vPos);float h=max(dir.y,0.),facing=max(dot(dir,moon),0.);
      vec3 color=mix(vec3(.016,.031,.056),vec3(.0032,.0068,.0175),smoothstep(0.,.5,h));
      vec2 p=dir.xz/max(.16,dir.y+.06)*1.15+time*.0025;
      float cloud=smoothstep(.5,.82,fbm(p))*smoothstep(.02,.22,h);
      float band=exp(-pow(dot(dir,normalize(vec3(.62,.35,-.7)))*3.2,2.))*fbm(dir.xy*5.+dir.z*3.);
      color+=vec3(.012,.014,.022)*band;
      vec3 field=stars(dir,95.,.2)+stars(dir.zxy,150.,.26)*.6;
      color+=field*(1.-cloud*.9)*smoothstep(0.,.14,dir.y)*(1.-.8*pow(facing,14.));
      color+=vec3(.30,.38,.52)*(pow(facing,900.)*.55+pow(facing,120.)*.10+pow(facing,14.)*.035);
      color=mix(color,color*.45+vec3(.028,.036,.052)*(.35+2.6*pow(facing,10.)),cloud*.75);
      gl_FragColor=vec4(color,1.);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
      }`,
  }));
  sky.userData.dynamic = true; sky.renderOrder = -2; scene.add(sky);
  animated.push((time) => { sky.material.uniforms.time.value = time; });

  scene.add(new THREE.HemisphereLight('#5f7ca6', '#2b2a30', 0.075));
  const moon = new THREE.DirectionalLight('#a4c0ee', 0.24);
  moon.position.copy(MOON_DIRECTION).multiplyScalar(62); moon.castShadow = true;
  moon.shadow.mapSize.set(4096, 4096);
  Object.assign(moon.shadow.camera, { left: -48, right: 48, top: 48, bottom: -48, near: 1, far: 140 });
  moon.shadow.bias = -0.00015; moon.shadow.normalBias = 0.03; moon.shadow.radius = 2;
  scene.add(moon);
  const disk = new THREE.Mesh(new THREE.SphereGeometry(12.5, 40, 24), new THREE.MeshBasicMaterial({ map: moonMap, color: new THREE.Color(1.9, 1.95, 2.05), fog: false }));
  disk.position.copy(MOON_DIRECTION).multiplyScalar(400);
  // The near side sits in the middle of the map, which a sphere shows towards +X.
  disk.quaternion.setFromUnitVectors(new THREE.Vector3(1, 0, 0), MOON_DIRECTION.clone().negate());
  disk.userData.dynamic = true; disk.renderOrder = -1; scene.add(disk);

  const water = new THREE.Mesh(new THREE.PlaneGeometry(1500, 1500, 1, 1), new THREE.ShaderMaterial({
    uniforms: { time: { value: 0 }, fogColor: { value: scene.fog.color }, moon: { value: MOON_DIRECTION } },
    vertexShader: 'varying vec3 vWorld;void main(){vWorld=(modelMatrix*vec4(position,1.)).xyz;gl_Position=projectionMatrix*viewMatrix*vec4(vWorld,1.);}',
    fragmentShader: `varying vec3 vWorld;uniform float time;uniform vec3 fogColor,moon;${NOISE}
      float swell(vec2 p){return fbm(p*.11+vec2(time*.05,time*.03))*1.6+fbm(p*.45-vec2(time*.12,time*.05))*.5+noise(p*1.7+time*.5)*.12;}
      void main(){
        vec2 p=vWorld.xz;vec3 toEye=cameraPosition-vWorld;float dist=length(toEye);toEye/=dist;
        float e=.12+dist*.004,s=swell(p);
        vec3 n=normalize(vec3(s-swell(p+vec2(e,0.)),e*2.2,s-swell(p+vec2(0.,e))));
        float fresnel=pow(1.-max(dot(n,toEye),0.),5.);
        vec3 col=mix(vec3(.0025,.0065,.0105),vec3(.02,.032,.052),.08+fresnel*.9);
        // The moon breaks into a glittering path on the swell.
        float spark=max(dot(reflect(-toEye,n),moon),0.);
        col+=vec3(.75,.86,1.)*(pow(spark,240.)*2.6+pow(spark,26.)*.05);
        gl_FragColor=vec4(mix(col,fogColor*.8,1.-exp(-dist*.0022)),1.);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  }));
  water.rotation.x = -Math.PI / 2; water.position.y = -7; water.userData.dynamic = true; scene.add(water);
  animated.push((time) => { water.material.uniforms.time.value = time; });

  // Rim of the caldera and the islands across the water, with the lights of far-off villages.
  const rim = new THREE.MeshBasicMaterial({ color: '#0b131f', fog: false }), glints = [];
  for (const [x, z, sx, sy, turn, villages] of [[0, -250, 1, 1, 0, 3], [70, 330, 0.75, 0.75, 0.1, 5], [-330, 90, 0.7, 0.9, 1.45, 4]]) {
    const geometry = new THREE.PlaneGeometry(460 * sx, 160, 80, 28).rotateX(-Math.PI / 2), points = geometry.attributes.position;
    const height = (px, pz) => {
      const wide = px / sx, coast = Math.max(0, 1 - (pz / 80) ** 2) * Math.max(0, 1 - (wide / 230) ** 8);
      return -8 + coast * coast * (18 + Math.sin(wide * 0.023 + x) * 9 + Math.sin(wide * 0.071 + z) * 4 + Math.sin(pz * 0.12 + wide * 0.04) * 3) * sy;
    };
    for (let i = 0; i < points.count; i++) points.setY(i, height(points.getX(i), points.getZ(i)));
    geometry.computeVertexNormals();
    const ridge = new THREE.Mesh(geometry, rim);
    ridge.position.set(x, 0, z); ridge.rotation.y = turn; ridge.userData.dynamic = true; scene.add(ridge); ridge.updateMatrixWorld(true);
    const side = Math.sign(-z * Math.cos(turn) - x * Math.sin(turn)) || 1;
    for (let v = 0; v < villages; v++) {
      const cx = (random() - 0.5) * 380 * sx;
      for (let i = 0; i < 26; i++) {
        const px = cx + (random() + random() - 1) * 34, pz = side * (12 + random() * 26);
        glints.push(new THREE.Vector3(px, height(px, pz) + 1, pz).applyMatrix4(ridge.matrixWorld));
      }
    }
  }
  const lights = new THREE.Points(new THREE.BufferGeometry().setFromPoints(glints), new THREE.PointsMaterial({ color: new THREE.Color('#ffb566').multiplyScalar(1.3), size: 1.7, sizeAttenuation: false, fog: false, transparent: true, opacity: 0.8, depthWrite: false }));
  lights.frustumCulled = false; scene.add(lights);
  return { moon };
}

/**
 * Street lighting. `lamp()` adds a light with a visible glow. Lamps that flicker or are marked `dynamic` become real point
 * lights: they exist from the start and only ever change their intensity, because adding or hiding one would recompile every
 * material in town. All others are fixed for good by `finish()`, which has to run before anything is drawn.
 */
export function createLamps(scene, animated) {
  const glowMap = radialTexture(Array.from({ length: 24 }, (_, i) => [i / 23, `rgba(255,${Math.round(236 - i * 2)},${Math.round(214 - i * 4)},${((1 - i / 23) ** 5 * 0.75).toFixed(4)})`]), 256);
  const lamps = [], scratch = new THREE.Vector3();
  return {
    glowMap,
    /** flicker: share of the time a failing lamp goes dark. */
    lamp(x, y, z, { color = LAMP_COLOR, intensity = 24, distance = 12.5, glow = 3, strength = 2.2, flicker = 0, dynamic = flicker > 0 } = {}) {
      const at = new THREE.Vector3(x, y, z), light = dynamic ? new THREE.PointLight(color, intensity, distance, 2) : null;
      if (light) { light.position.copy(at); scene.add(light); }
      let sprite = null;
      if (glow) {
        sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowMap, color: new THREE.Color(color).multiplyScalar(strength), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, fog: false }));
        sprite.position.copy(at); sprite.scale.setScalar(glow); scene.add(sprite);
      }
      const entry = { at, light, color: new THREE.Color(color), intensity, distance, level: 1 };
      lamps.push(entry);
      if (flicker) {
        const seed = x * 3.7 + z * 1.3;
        animated.push((time) => {
          const slow = Math.sin(time * 1.3 + seed) + Math.sin(time * 0.71 + seed * 2), buzz = Math.sin(time * 37 + seed) * Math.sin(time * 53);
          entry.level = slow > 2 - flicker * 4 ? (buzz > 0 ? 0.08 : 0.6) : 0.94 + 0.06 * buzz;
          light.intensity = intensity * entry.level;
          if (sprite) sprite.material.color.set(color).multiplyScalar(strength * entry.level);
        });
      }
      return entry;
    },
    finish() { bakeLamps(lamps.filter(({ light }) => !light)); },
    /** Lamp light arriving at a point, about 1 right below a street lamp: used to light the weapon in the player's hands. */
    lightAt(position) {
      let sum = 0;
      for (const { at, intensity, distance, level } of lamps) {
        const d2 = Math.max(1, scratch.subVectors(at, position).lengthSq()), reach = distance ** 2;
        if (d2 < reach) sum += intensity * level / d2 * (1 - (d2 / reach) ** 2) ** 2;
      }
      return Math.min(1.6, sum / 6);
    },
  };
}
