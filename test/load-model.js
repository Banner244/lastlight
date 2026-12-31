import { fileURLToPath } from 'node:url';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';

// GLTFLoader cannot decode images in Node, so tests load the models with their textures stripped.
export async function loadModel(name) {
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
  const document = await io.read(fileURLToPath(new URL(`../public/assets/models/${name}.glb`, import.meta.url)));
  document.getRoot().listTextures().forEach((texture) => texture.dispose());
  return new GLTFLoader().parseAsync((await io.writeBinary(document)).slice().buffer, '');
}
