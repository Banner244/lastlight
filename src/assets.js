import * as THREE from 'three';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { INFECTED, SURVIVORS } from './characters.js';

export async function loadArtAssets(renderer, progress) {
  const manager = new THREE.LoadingManager();
  manager.onProgress = (url, loaded, total) => progress(`LOADING ART ${Math.round(loaded / total * 100)}%`);
  const textures = new THREE.TextureLoader(manager);
  const anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  async function materialSet(name) {
    const [map, normalMap, roughnessMap] = await Promise.all(['color', 'normal', 'roughness'].map(async (kind) => {
      const texture = await textures.loadAsync(`/assets/materials/${name}-${kind}.jpg`);
      texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
      texture.anisotropy = anisotropy;
      if (kind === 'color') texture.colorSpace = THREE.SRGBColorSpace;
      return texture;
    }));
    return { map, normalMap, roughnessMap };
  }
  const models = new GLTFLoader(manager);
  const [plaster, wood, lime, stone, street, moon, hdr, viewmodel, infected, survivors] = await Promise.all([
    materialSet('plaster'), materialSet('wood'),
    materialSet('lime'), materialSet('stone'), materialSet('street'),
    textures.loadAsync('/assets/materials/moon-color.jpg'),
    new HDRLoader(manager).loadAsync('/assets/materials/night.hdr'),
    models.loadAsync('/assets/models/fps-viewmodel.glb'),
    Promise.all(INFECTED.map((name) => models.loadAsync(`/assets/models/${name}.glb`))),
    Promise.all(SURVIVORS.map((name) => models.loadAsync(`/assets/models/${name}.glb`))),
  ]);
  for (const gltf of [viewmodel, ...infected, ...survivors]) {
    gltf.scene.traverse((object) => {
      const materials = object.material ? [object.material].flat() : [];
      for (const material of materials) {
        for (const texture of [material.map, material.normalMap, material.roughnessMap, material.metalnessMap]) {
          if (texture) texture.anisotropy = anisotropy;
        }
      }
    });
  }
  moon.colorSpace = THREE.SRGBColorSpace; moon.anisotropy = anisotropy;
  const generator = new THREE.PMREMGenerator(renderer);
  const environment = generator.fromEquirectangular(hdr);
  hdr.dispose(); generator.dispose();
  return { plaster, wood, lime, stone, street, moon, environment, infected, survivors, viewmodel };
}
