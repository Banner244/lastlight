import * as THREE from 'three';

function holeTexture() {
  const size = 128, canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const g = canvas.getContext('2d'), c = size / 2;
  // Chipped plaster ring: irregular light-to-dark falloff around a soot-dark crater.
  for (let i = 0; i < 26; i++) {
    const a = Math.random() * Math.PI * 2, r = 10 + Math.random() * 24;
    g.fillStyle = `rgba(${150 + Math.random() * 40},${140 + Math.random() * 30},${120 + Math.random() * 25},${0.25 + Math.random() * 0.35})`;
    g.beginPath(); g.arc(c + Math.cos(a) * r * 0.6, c + Math.sin(a) * r * 0.6, 4 + Math.random() * 9, 0, Math.PI * 2); g.fill();
  }
  const soot = g.createRadialGradient(c, c, 2, c, c, 40);
  soot.addColorStop(0, 'rgba(18,16,14,0.95)'); soot.addColorStop(0.35, 'rgba(40,34,28,0.75)'); soot.addColorStop(1, 'rgba(40,34,28,0)');
  g.fillStyle = soot; g.beginPath(); g.arc(c, c, 40, 0, Math.PI * 2); g.fill();
  g.fillStyle = 'rgba(6,5,4,1)'; g.beginPath();
  for (let i = 0; i <= 12; i++) {
    const a = (i / 12) * Math.PI * 2, r = 6 + Math.random() * 4;
    g[i ? 'lineTo' : 'moveTo'](c + Math.cos(a) * r, c + Math.sin(a) * r);
  }
  g.fill();
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

// Fixed-size pool of bullet-hole decals; the oldest is recycled so long fights never allocate.
export function createImpactDecals(scene, capacity = 64) {
  const material = new THREE.MeshStandardMaterial({
    map: holeTexture(), transparent: true, depthWrite: false, roughness: 0.95, polygonOffset: true, polygonOffsetFactor: -4,
  });
  const geometry = new THREE.PlaneGeometry(1, 1);
  const pool = [];
  let next = 0;
  const normal = new THREE.Vector3(), matrix = new THREE.Matrix4(), instance = new THREE.Matrix4(), normalMatrix = new THREE.Matrix3(), up = new THREE.Vector3(0, 0, 1);
  return {
    add(hit) {
      if (!hit.face) return;
      matrix.copy(hit.object.matrixWorld);
      if (hit.instanceId !== undefined && hit.object.isInstancedMesh) {
        hit.object.getMatrixAt(hit.instanceId, instance);
        matrix.multiply(instance);
      }
      normal.copy(hit.face.normal).applyMatrix3(normalMatrix.getNormalMatrix(matrix)).normalize();
      let mesh = pool[next];
      if (!mesh) { mesh = new THREE.Mesh(geometry, material); mesh.renderOrder = 1; pool[next] = mesh; }
      mesh.position.copy(hit.point).addScaledVector(normal, 0.004);
      mesh.quaternion.setFromUnitVectors(up, normal);
      mesh.rotateZ(Math.random() * Math.PI * 2);
      mesh.scale.setScalar(0.09 + Math.random() * 0.06);
      if (!mesh.parent) scene.add(mesh);
      next = (next + 1) % capacity;
    },
    clear() {
      for (const mesh of pool) mesh?.removeFromParent();
      next = 0;
    },
  };
}
