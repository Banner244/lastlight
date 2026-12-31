import * as THREE from 'three';

const VIEWS = [0, 1, 2, 3];

export function createPresentation(renderer) {
  const target = new THREE.WebGLRenderTarget(1, 1, {
    type: THREE.HalfFloatType,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    depthTexture: new THREE.DepthTexture(1, 1, THREE.UnsignedIntType),
    samples: Math.min(4, renderer.capabilities.maxSamples),
  });
  const uniforms = {
    colorBuffer: { value: target.texture }, depthBuffer: { value: target.depthTexture },
    resolution: { value: new THREE.Vector2() }, nearPlane: { value: 0.1 }, farPlane: { value: 700 },
    quality: { value: 1 }, aoSamples: { value: 12 }, aoStrength: { value: .42 }, volumetric: { value: 0 },
    // One entry per view of the split screen: its rectangle as left, bottom, right, top and where the moon is in it.
    viewCount: { value: 1 }, views: { value: VIEWS.map(() => new THREE.Vector4(0, 0, 1, 1)) }, sunUv: { value: VIEWS.map(() => new THREE.Vector3()) },
  };
  const material = new THREE.ShaderMaterial({
    uniforms, depthTest: false, depthWrite: false,
    vertexShader: 'varying vec2 vUv;void main(){vUv=uv;gl_Position=vec4(position.xy,0.,1.);}',
    fragmentShader: `
      uniform sampler2D colorBuffer, depthBuffer;
      uniform vec2 resolution;
      uniform float nearPlane, farPlane, quality, aoStrength, volumetric;
      uniform int aoSamples, viewCount;
      uniform vec4 views[4];
      uniform vec3 sunUv[4];
      varying vec2 vUv;
      vec4 view;
      float viewDepth(float depth){return nearPlane*farPlane/(farPlane-depth*(farPlane-nearPlane));}
      // Nothing is read from a neighbour's view.
      vec2 safeUv(vec2 uv) { return clamp(uv,view.xy+.5/resolution,view.zw-.5/resolution); }
      void main(){
        view=views[0];
        vec3 sun=sunUv[0];
        for(int i=1;i<4;i++){
          if(i<viewCount&&all(greaterThanEqual(vUv,views[i].xy))&&all(lessThan(vUv,views[i].zw))){view=views[i];sun=sunUv[i];}
        }
        vec3 color=texture2D(colorBuffer,vUv).rgb;
        // Light unsharp mask: crisper texture detail without a separate pass.
        vec2 texel=1./resolution;
        vec3 blur=(texture2D(colorBuffer,safeUv(vUv+vec2(texel.x,0.))).rgb+texture2D(colorBuffer,safeUv(vUv-vec2(texel.x,0.))).rgb
          +texture2D(colorBuffer,safeUv(vUv+vec2(0.,texel.y))).rgb+texture2D(colorBuffer,safeUv(vUv-vec2(0.,texel.y))).rgb)*.25;
        color=max(color+(color-blur)*.4*min(quality,1.),vec3(0.));
        float rawDepth=texture2D(depthBuffer,vUv).x;
        float depth=viewDepth(rawDepth);
        float occlusion=0.;
        vec3 bloom=vec3(0.);
        float radius=clamp(100./max(depth,1.),2.,24.);
        for(int i=0;i<16;i++){
          if(i>=aoSamples) break;
          float angle=float(i)*2.399963;
          vec2 direction=vec2(cos(angle),sin(angle));
          vec2 offset=direction*radius*(.35+.65*float(i+1)/float(aoSamples))/resolution;
          float sampleDepth=viewDepth(texture2D(depthBuffer,safeUv(vUv+offset)).x);
          float difference=depth-sampleDepth;
          float range=1.-smoothstep(.15,1.35,abs(difference));
          occlusion+=step(.035,difference)*range;
          vec3 bright=texture2D(colorBuffer,safeUv(vUv+direction*(3.+float(i)*1.3)/resolution)).rgb;
          bloom+=max(bright-vec3(1.2),vec3(0.));
        }
        float samples=max(float(aoSamples),1.);
        float ao=rawDepth>.99999 ? 1. : 1.-occlusion/samples*aoStrength;
        color*=ao;
        color+=bloom/samples*.08*quality;
        if(volumetric>0.){
          // Screen-space light shafts: march towards the moon and gather unoccluded sky.
          if(sun.z>0.){
            vec2 stepUv=(sun.xy-vUv)/28.;
            vec2 uv=vUv;float shaft=0.,decay=1.;
            float jitter=fract(sin(dot(gl_FragCoord.xy,vec2(12.9898,78.233)))*43758.5453);
            uv+=stepUv*jitter;
            for(int i=0;i<28;i++){
              uv+=stepUv;
              float sky=step(.99999,texture2D(depthBuffer,safeUv(uv)).x);
              shaft+=sky*decay;decay*=.95;
            }
            float falloff=exp(-length((sun.xy-vUv)*vec2(resolution.x/resolution.y,1./(view.w-view.y)))*1.6);
            color+=vec3(.55,.7,1.)*shaft/28.*falloff*sun.z*.05*volumetric;
          }
        }
        // Filmic contrast pivoting on mid-grey, then a gentle saturation push and split toning.
        color=.18*pow(max(color,vec3(1e-4))/.18,vec3(1.06));
        float luminance=dot(color,vec3(.2126,.7152,.0722));
        color=mix(vec3(luminance),color,1.12);
        color*=mix(vec3(.95,1.,1.05),vec3(1.03,1.005,.97),smoothstep(.05,.7,luminance));
        vec2 local=(vUv-view.xy)/(view.zw-view.xy);
        float vignette=1.-dot(local-.5,local-.5)*.16;
        gl_FragColor=vec4(max(color*vignette,vec3(0.)),1.);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  const scene = new THREE.Scene();
  scene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material));
  const camera = new THREE.Camera();
  return {
    target,
    resize() {
      const size = renderer.getDrawingBufferSize(new THREE.Vector2());
      target.setSize(size.x, size.y); uniforms.resolution.value.copy(size);
    },
    setAntialiasing(enabled) {
      const samples = enabled ? Math.min(4, renderer.capabilities.maxSamples) : 0;
      if (target.samples === samples) return;
      target.samples = samples; target.dispose();
    },
    setAmbientOcclusion(level) {
      uniforms.aoSamples.value = { off: 0, low: 6, high: 14 }[level] ?? 12;
      uniforms.aoStrength.value = level === 'high' ? .45 : .36;
    },
    /** rects: the views on screen as [left, bottom, right, top] in shares of it, at most four. */
    setViews(rects) {
      uniforms.viewCount.value = rects.length;
      rects.forEach((rect, i) => uniforms.views.value[i].set(...rect));
    },
    /** index: view; x, y: where the moon is on screen, in shares of it; visible: 0 to 1. */
    setSun(index, x, y, visible) { uniforms.sunUv.value[index].set(x, y, visible); },
    draw(near, far, quality, volumetric) {
      uniforms.nearPlane.value = near; uniforms.farPlane.value = far;
      uniforms.quality.value = quality;
      uniforms.volumetric.value = volumetric ? 1 : 0;
      renderer.setRenderTarget(null);
      renderer.setScissorTest(false);
      renderer.setViewport(0, 0, innerWidth, innerHeight);
      renderer.render(scene, camera);
    },
  };
}
