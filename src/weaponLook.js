import * as THREE from 'three';

// Procedural "worn gun" finish: micro-grain, fine scratches and edge wear on bevels, all in object space so it
// sticks to the weapon. Works on any MeshStandardMaterial without UVs.
const FINISH_PARS = `
varying vec3 vFinishPos;
varying vec3 vFinishNormal;
float finishHash(vec3 p){p=fract(p*.3183099+.1);p*=17.;return fract(p.x*p.y*p.z*(p.x+p.y+p.z));}
float finishNoise(vec3 x){vec3 i=floor(x),f=fract(x);f=f*f*(3.-2.*f);
  return mix(mix(mix(finishHash(i),finishHash(i+vec3(1,0,0)),f.x),mix(finishHash(i+vec3(0,1,0)),finishHash(i+vec3(1,1,0)),f.x),f.y),
             mix(mix(finishHash(i+vec3(0,0,1)),finishHash(i+vec3(1,0,1)),f.x),mix(finishHash(i+vec3(0,1,1)),finishHash(i+vec3(1,1,1)),f.x),f.y),f.z);}
float finishFbm(vec3 p){return finishNoise(p)*.5+finishNoise(p*2.03)*.25+finishNoise(p*4.11)*.15+finishNoise(p*8.3)*.1;}
float finishScratches(vec3 p){
  // Long thin streaks: noise stretched along the barrel axis, thresholded to hairlines.
  float a=finishNoise(vec3(p.x*260.,p.y*260.,p.z*9.));
  float b=finishNoise(vec3(p.x*9.+3.,p.y*230.,p.z*230.));
  float mask=smoothstep(.55,.8,finishNoise(p*14.+7.));
  return max(smoothstep(.93,.985,a),smoothstep(.95,.99,b)*.7)*mask;
}
vec3 finishBump(vec3 surfPos,vec3 surfNorm,vec2 dHdxy,float faceDirection){
  vec3 vSigmaX=normalize(dFdx(surfPos)),vSigmaY=normalize(dFdy(surfPos)),vN=surfNorm;
  vec3 R1=cross(vSigmaY,vN),R2=cross(vN,vSigmaX);float fDet=dot(vSigmaX,R1)*faceDirection;
  vec3 vGrad=sign(fDet)*(dHdxy.x*R1+dHdxy.y*R2);return normalize(abs(fDet)*surfNorm-vGrad);
}
`;

// Per-vertex wear weight: 1 on bevels, 0 on flat faces. `axis` is the extrusion axis for extruded profiles,
// 'box' for bevelled boxes/imported parts, or false for surfaces that should not wear (tubes).
export function markFinishEdges(geometry, axis) {
  const normals = geometry.attributes.normal, edge = new Float32Array(normals.count);
  for (let i = 0; i < normals.count && axis; i++) {
    const x = Math.abs(normals.getX(i)), y = Math.abs(normals.getY(i)), z = Math.abs(normals.getZ(i));
    const along = axis === 'x' ? x : axis === 'z' ? z : null;
    edge[i] = along === null ? Math.min(1, (1 - Math.max(x, y, z)) / 0.25) : 4 * along * (1 - along);
  }
  geometry.setAttribute('finishEdge', new THREE.BufferAttribute(edge, 1));
  return geometry;
}

export function applyWeaponFinish(root, skip = () => false) {
  const patched = new Map();
  root.traverse((object) => {
    if (!object.isMesh || skip(object) || !object.material?.isMeshStandardMaterial || object.material.transparent) return;
    if (!object.geometry.attributes.finishEdge) markFinishEdges(object.geometry, 'box');
    if (!patched.has(object.material)) patched.set(object.material, finishMaterial(object.material));
    object.material = patched.get(object.material);
  });
}

function finishMaterial(source) {
  const material = source.clone();
  const metal = material.metalness > 0.25;
  material.userData.weaponFinish = metal ? 'metal' : 'polymer';
  material.envMapIntensity = metal ? 1.25 : 0.85;
  material.onBeforeCompile = (shader) => {
    shader.uniforms.finishMetal = { value: metal ? 1 : 0 };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float finishEdge;\nvarying float vFinishEdge;\nvarying vec3 vFinishPos;\nvarying vec3 vFinishNormal;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvFinishPos=position;\nvFinishNormal=normal;\nvFinishEdge=finishEdge;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nuniform float finishMetal;\nvarying float vFinishEdge;\n${FINISH_PARS}`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        vec3 fp=vFinishPos*38.;
        float grain=finishFbm(fp);
        float wear=smoothstep(.12,.55,vFinishEdge+(grain-.5)*.35)*smoothstep(.3,.6,finishNoise(fp*.5+11.));
        float scratch=finishScratches(vFinishPos);
        float grime=smoothstep(.5,.85,finishFbm(fp*.35+4.));
        // Millimetre-scale surface: grip stipple on polymer, cerakote speckle on coated metal.
        float micro=finishNoise(vFinishPos*(finishMetal>.5?520.:780.));
        float stipple=(1.-finishMetal)*smoothstep(.35,.75,micro);
        float smudge=smoothstep(.62,.85,finishNoise(vFinishPos*140.+2.))*smoothstep(.45,.7,finishNoise(vFinishPos*420.));
        diffuseColor.rgb*=.86+.26*grain;
        diffuseColor.rgb*=.93+.12*micro;
        diffuseColor.rgb*=1.-grime*.18;
        vec3 bare=finishMetal>.5?vec3(.56,.56,.54):diffuseColor.rgb*1.55+.03;
        diffuseColor.rgb=mix(diffuseColor.rgb,bare,clamp(wear*.85+scratch*.55,0.,1.));`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
        roughnessFactor=clamp(roughnessFactor*(.78+.4*grain)+grime*.12+stipple*.12-smudge*.1-wear*.32-scratch*.18,.08,1.);`)
      .replace('#include <metalnessmap_fragment>', `#include <metalnessmap_fragment>
        metalnessFactor=mix(metalnessFactor,1.,finishMetal*clamp(wear+scratch,0.,1.));`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
        float finishHeight=grain*.0006+scratch*-.0004+stipple*.00022+micro*finishMetal*.00004;
        normal=finishBump(-vViewPosition,normal,vec2(dFdx(finishHeight),dFdy(finishHeight)),faceDirection);`);
  };
  material.customProgramCacheKey = () => `weapon-finish-${metal ? 1 : 0}`;
  return material;
}

// Captures the surroundings around a viewpoint, one cube face per frame, so gun metal reflects the
// buildings and ground the player is standing next to instead of only the sky HDR.
export function createReflectionProbe(renderer, size = 128) {
  const target = new THREE.WebGLCubeRenderTarget(size, { type: THREE.HalfFloatType });
  const camera = new THREE.CubeCamera(0.1, 600, target);
  const pmrem = new THREE.PMREMGenerator(renderer);
  let envTarget = null, face = 6;
  const position = new THREE.Vector3();
  return {
    get texture() { return envTarget?.texture ?? null; },
    get busy() { return face < 6; },
    begin(at) { position.copy(at); face = 0; },
    // Renders the next face; returns true once a fresh environment map is ready.
    step(scene, hidden = []) {
      if (face >= 6) return false;
      if (camera.coordinateSystem !== renderer.coordinateSystem) {
        camera.coordinateSystem = renderer.coordinateSystem; camera.updateCoordinateSystem();
      }
      camera.position.copy(position); camera.updateMatrixWorld(true);
      const previous = renderer.getRenderTarget();
      hidden.forEach((object) => { object.userData.probeVisible = object.visible; object.visible = false; });
      renderer.setRenderTarget(target, face);
      renderer.clear();
      renderer.render(scene, camera.children[face]);
      hidden.forEach((object) => { object.visible = object.userData.probeVisible; });
      renderer.setRenderTarget(previous);
      face++;
      if (face < 6) return false;
      envTarget = pmrem.fromCubemap(target.texture, envTarget);
      return true;
    },
    dispose() { target.dispose(); envTarget?.dispose(); pmrem.dispose(); },
  };
}
