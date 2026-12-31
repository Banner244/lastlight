// Downloads the CC0 Poly Haven photoscans used as world props and packs them into
// compact GLBs (WebP textures, quantized meshes) under public/assets/props.
// Usage: node art/fetch_props.mjs [id ...]
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'public', 'assets', 'props');
const tmp = join(root, 'art', '.props-download');

// id: [download resolution, packed texture size]
export const PROPS = {
  wooden_crate_01: ['1k', 1024], wooden_crate_02: ['1k', 1024], wooden_military_crate: ['1k', 1024],
  old_military_crate: ['1k', 1024], plastic_crate_01: ['1k', 512],
  barrel_03: ['1k', 1024], Barrel_01: ['1k', 1024], Barrel_02: ['1k', 1024], barrel_stove: ['1k', 1024],
  metal_jerrycan: ['1k', 512], plastic_jerrycan: ['1k', 512], old_tyre: ['1k', 1024],
  covered_car: ['2k', 2048], medical_box: ['1k', 1024], ammo_box: ['1k', 1024],
  cement_bag: ['1k', 512], trashbag: ['1k', 1024], metal_trash_can: ['1k', 1024],
  plastic_monobloc_chair_01: ['1k', 512], painted_wooden_table: ['1k', 1024],
  street_lamp_01: ['1k', 1024], portable_generator: ['1k', 1024], modular_chainlink_fence: ['1k', 1024],
  antique_ceramic_vase_01: ['1k', 1024], planter_pot_clay: ['1k', 512], ceramic_pot: ['1k', 512],
  island_tree_02: ['1k', 1024], shrub_02: ['1k', 1024], shrub_04: ['1k', 1024], weed_plant_02: ['1k', 512],
  namaqualand_stones_01: ['1k', 1024], sand_rocks_small_01: ['1k', 1024], rock_07: ['1k', 1024],
  coast_rocks_02: ['2k', 2048], dead_tree_trunk_02: ['1k', 1024], utility_box_01: ['1k', 512],
  tool_cart: ['1k', 1024], wooden_barrels_01: ['1k', 1024],
  painted_wooden_bench: ['1k', 1024], concrete_road_barrier: ['1k', 1024],
  street_lamp_02: ['1k', 1024], CoffeeCart_01: ['1k', 1024],
};

// Share of the triangles that is kept. The scans are far finer than anything a player sees on a pebble or a lamp post,
// and every static triangle is drawn again for the shadows and for each split-screen view.
export const SIMPLIFY = {
  rock_07: 0.045, namaqualand_stones_01: 0.12, street_lamp_01: 0.14, street_lamp_02: 0.16, concrete_road_barrier: 0.03,
  wooden_military_crate: 0.22, shrub_04: 0.45, weed_plant_02: 0.4, metal_jerrycan: 0.25, sand_rocks_small_01: 0.15,
  CoffeeCart_01: 0.4, metal_trash_can: 0.4, tool_cart: 0.4, trashbag: 0.35,
};

async function download(url, file) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${response.status} ${url}`);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, Buffer.from(await response.arrayBuffer()));
}

export function simplify(id, from, to) {
  execFileSync(process.execPath, [join(root, 'node_modules', '@gltf-transform', 'cli', 'bin', 'cli.js'), 'simplify', from, to,
    '--ratio', String(SIMPLIFY[id]), '--error', '0.02'], { stdio: 'inherit' });
}

async function fetchProp(id, [resolution, size]) {
  const target = join(out, `${id}.glb`);
  if (existsSync(target)) return;
  const files = await (await fetch(`https://api.polyhaven.com/files/${id}`)).json();
  const gltf = files.gltf?.[resolution]?.gltf;
  if (!gltf) throw new Error(`No ${resolution} glTF for ${id}`);
  const dir = join(tmp, id);
  await download(gltf.url, join(dir, `${id}.gltf`));
  await Promise.all(Object.entries(gltf.include).map(([path, file]) => download(file.url, join(dir, path))));
  mkdirSync(out, { recursive: true });
  execFileSync(process.execPath, [join(root, 'node_modules', '@gltf-transform', 'cli', 'bin', 'cli.js'), 'optimize',
    join(dir, `${id}.gltf`), target, '--compress', 'quantize', '--texture-compress', 'webp',
    '--texture-size', String(size), '--simplify', 'false', '--instance', 'false', '--flatten', 'false'], { stdio: 'inherit' });
  if (SIMPLIFY[id]) simplify(id, target, target);
  console.log(`packed ${id}`);
}

const ids = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(PROPS);
for (const id of ids) await fetchProp(id, PROPS[id]);
rmSync(tmp, { recursive: true, force: true });
