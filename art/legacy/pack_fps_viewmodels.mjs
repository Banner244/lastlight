// Repack the downloaded Sketchfab first-person packs (CC BY 4.0, see public/assets/LICENSE.txt)
// into browser-sized GLBs: drop preview-only meshes, convert spec/gloss to metal/rough
// (three.js no longer reads KHR_materials_pbrSpecularGlossiness), resample the clips and
// shrink the textures to 2K JPEG.
// Usage: node art/pack_fps_viewmodels.mjs [downloads-folder]
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS, KHRMaterialsSpecular } from '@gltf-transform/extensions';
import { dedup, metalRough, prune, resample, textureCompress } from '@gltf-transform/functions';
import sharp from 'sharp';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const downloads = path.resolve(process.argv[2] ?? path.join(root, 'downloads'));
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);

const PACKS = [
  { source: 'm4_-_fps_weapon_animations_pack_v.1.glb', target: 'fps-ar4.glb', drop: [] },
  // The pistol ships full metal/rough maps; its 4K specular texture only adds weight.
  { source: '9mm_pistol__first_person_animations.glb', target: 'fps-p12.glb', drop: ['Skybox_Baked_1163', 'Aim_1165'], dropSpecular: true },
];

for (const { source, target, drop, dropSpecular } of PACKS) {
  const document = await io.read(path.join(downloads, source));
  for (const node of document.getRoot().listNodes()) {
    if (drop.includes(node.getName())) node.traverse((child) => child.dispose());
  }
  if (dropSpecular) document.createExtension(KHRMaterialsSpecular).dispose();
  // The glove emissive map is a baked UV wireframe, not intended glow.
  for (const material of document.getRoot().listMaterials()) {
    if (material.getName() === 'Gloves') material.setEmissiveTexture(null).setEmissiveFactor([0, 0, 0]);
  }
  await document.transform(
    metalRough(),
    prune(),
    dedup(),
    resample(),
    textureCompress({ encoder: sharp, targetFormat: 'jpeg', resize: [2048, 2048], quality: 86 }),
  );
  const output = path.join(root, 'public', 'assets', 'models', target);
  await io.write(output, document);
  console.log(`${target} written`);
}
