import * as THREE from 'three';

const cache = new Map();

// Laser-engraved roll marks drawn into a canvas. Returns null outside the browser (tests run in Node).
function markingTexture(lines, { width = 1024, height = 160, align = 'left' } = {}) {
  const key = JSON.stringify([lines, width, height, align]);
  if (cache.has(key)) return cache.get(key);
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = width; canvas.height = height;
  const context = canvas.getContext('2d');
  context.fillStyle = '#fff';
  context.textBaseline = 'middle';
  context.textAlign = align;
  const rows = lines.length;
  lines.forEach((line, row) => {
    const size = Array.isArray(line) ? line[1] : height / rows * 0.62;
    const text = Array.isArray(line) ? line[0] : line;
    context.font = `600 ${size}px "Barlow Condensed", "Arial Narrow", Arial, sans-serif`;
    if ('letterSpacing' in context) context.letterSpacing = `${size * 0.12}px`;
    context.fillText(text, align === 'center' ? width / 2 : 8, (row + 0.5) * height / rows);
  });
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  cache.set(key, texture);
  return texture;
}

// Flat engraving laid onto a side face. `side` is -1 for the left face (seen in first person), +1 for the right.
export function addMarking(parent, lines, { x, y, z, width, height, side = -1, color = '#c9c6bb', opacity = 0.85, ...options }) {
  const texture = markingTexture(lines, options);
  if (!texture) return null;
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(width, height), new THREE.MeshStandardMaterial({
    color, alphaMap: texture, transparent: true, opacity, roughness: 0.42, metalness: 0.55,
    depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
  }));
  mesh.rotation.y = side < 0 ? -Math.PI / 2 : Math.PI / 2;
  if (side > 0) mesh.scale.x = -1;
  mesh.position.set(x, y, z);
  mesh.name = 'weapon-marking';
  mesh.renderOrder = 2;
  parent.add(mesh);
  return mesh;
}

// Painted accent stripe (solid colour) on a side face.
export function addStripe(parent, { x, y, z, width, height, color, side = -1 }) {
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(width, height), new THREE.MeshStandardMaterial({
    color, roughness: 0.55, metalness: 0.15, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
  }));
  mesh.rotation.y = side < 0 ? -Math.PI / 2 : Math.PI / 2;
  mesh.position.set(x, y, z);
  mesh.name = 'weapon-accent';
  parent.add(mesh);
  return mesh;
}
