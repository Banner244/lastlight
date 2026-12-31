import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

// CC0 Poly Haven photoscans, packed by art/fetch_props.mjs.
export const PROP_IDS = [
  'wooden_crate_01', 'wooden_crate_02', 'wooden_military_crate', 'old_military_crate', 'plastic_crate_01',
  'barrel_03', 'Barrel_01', 'Barrel_02', 'barrel_stove', 'metal_jerrycan', 'plastic_jerrycan', 'old_tyre',
  'covered_car', 'medical_box', 'ammo_box', 'cement_bag', 'trashbag', 'metal_trash_can',
  'plastic_monobloc_chair_01', 'painted_wooden_table', 'street_lamp_01', 'portable_generator',
  'antique_ceramic_vase_01', 'planter_pot_clay', 'ceramic_pot', 'island_tree_02',
  'shrub_02', 'shrub_04', 'weed_plant_02', 'namaqualand_stones_01', 'sand_rocks_small_01', 'rock_07',
  'coast_rocks_02', 'dead_tree_trunk_02', 'utility_box_01', 'tool_cart', 'wooden_barrels_01',
  'street_lamp_02', 'painted_wooden_bench', 'concrete_road_barrier', 'CoffeeCart_01',
];
const DETAIL = new Set(['weed_plant_02', 'shrub_04', 'namaqualand_stones_01', 'rock_07', 'sand_rocks_small_01']);

// World batching transforms vertices, so quantized (normalized integer) attributes must become floats.
function dequantize(geometry) {
  for (const [name, attribute] of Object.entries(geometry.attributes)) {
    if (attribute.array instanceof Float32Array && !attribute.isInterleavedBufferAttribute) continue;
    const values = new Float32Array(attribute.count * attribute.itemSize);
    for (let i = 0; i < attribute.count; i++) {
      for (let c = 0; c < attribute.itemSize; c++) values[i * attribute.itemSize + c] = attribute.getComponent(i, c);
    }
    geometry.setAttribute(name, new THREE.BufferAttribute(values, attribute.itemSize));
  }
}

export async function loadSurfaces(manager, anisotropy, names) {
  const loader = new THREE.TextureLoader(manager);
  const sets = await Promise.all(names.map(async (name) => {
    const [map, normalMap, arm] = await Promise.all(['color', 'normal', 'arm'].map(async (kind) => {
      const texture = await loader.loadAsync(`/assets/materials/${name}-${kind}.jpg`);
      texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
      texture.anisotropy = anisotropy;
      if (kind === 'color') texture.colorSpace = THREE.SRGBColorSpace;
      return texture;
    }));
    return [name, { map, normalMap, arm }];
  }));
  return Object.fromEntries(sets);
}

export async function loadProps(manager, anisotropy) {
  const loader = new GLTFLoader(manager);
  const scenes = await Promise.all(PROP_IDS.map((id) => loader.loadAsync(`/assets/props/${id}.glb`)));
  const props = {};
  PROP_IDS.forEach((id, index) => {
    const root = scenes[index].scene;
    root.updateMatrixWorld(true);
    root.traverse((object) => {
      if (!object.isMesh) return;
      dequantize(object.geometry);
      const materials = Array.isArray(object.material) ? object.material : [object.material];
      for (const material of materials) {
        if (DETAIL.has(id)) material.userData.mapDetail = true;
        for (const key of ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap']) {
          if (material[key]) material[key].anisotropy = anisotropy;
        }
        if (material.alphaTest || material.transparent) {
          material.transparent = false; material.alphaTest = Math.max(material.alphaTest, .45); material.side = THREE.DoubleSide;
        }
      }
    });
    const bounds = new THREE.Box3().setFromObject(root);
    props[id] = { root, bounds, size: bounds.getSize(new THREE.Vector3()) };
  });
  return props;
}

export function createPropPlacer(scene, props, occluders, obstacles) {
  const proxyMaterial = new THREE.MeshBasicMaterial();
  /**
   * Places a scanned prop. `solid` adds a box raycast proxy, `block` adds a navigation obstacle.
   * `y` is the height of the prop's base; rotation is around Y unless `tilt` is given.
   */
  return function place(id, x, z, { y = 0, rotation = 0, scale = 1, tilt = null, solid = false, block = false, pad = 0 } = {}) {
    const prop = props[id];
    if (!prop) throw new Error(`Unknown prop ${id}`);
    const object = prop.root.clone(true);
    const s = typeof scale === 'number' ? new THREE.Vector3(scale, scale, scale) : new THREE.Vector3(...scale);
    object.scale.copy(s);
    object.position.set(x, 0, z);
    if (tilt) object.rotation.set(tilt[0], rotation, tilt[1], 'YXZ');
    else object.rotation.y = rotation;
    object.traverse((mesh) => { if (mesh.isMesh) mesh.castShadow = mesh.receiveShadow = true; });
    object.updateMatrixWorld(true);
    object.position.y = y - new THREE.Box3().setFromObject(object).min.y;
    scene.add(object);
    object.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(object);
    if (solid) {
      const size = box.getSize(new THREE.Vector3()), center = box.getCenter(new THREE.Vector3());
      const proxy = new THREE.Mesh(new THREE.BoxGeometry(size.x, size.y, size.z), proxyMaterial);
      proxy.position.copy(center); proxy.updateMatrixWorld(true);
      occluders.push(proxy);
    }
    if (block) obstacles.push({ minX: box.min.x - pad, maxX: box.max.x + pad, minZ: box.min.z - pad, maxZ: box.max.z + pad, maxY: box.max.y });
    return object;
  };
}
