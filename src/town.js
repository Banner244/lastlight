// Street plan of the village, one character per 2 m cell. Rows run north (-z) to the caldera (+z).
//
// ^ v < >  house whose door faces that way (north, south, west, east)   C church (faces south)   # plain back building
// B bell tower   . lane   , church square   o yard   s stairs up to the terrace   T terrace
// H house on the terrace (faces north)   W windmill   G covered gateway the infected come out of
//
// Rules the plan keeps (checked in test/town.test.js): every block of houses can be circled, no lane ends dead except in a
// gateway, and every door opens onto at least one free cell.
export const CELL = 2;
export const TERRACE_HEIGHT = 0.9;
export const TOWN = Object.freeze([
  '###vvvv##vvvvvv##vvvvvvvv##vv###',
  '###vvvvGGvvvvvvGGvvvvvvvv##vv###',
  '###vvvvGGvvvvvvGGvvvvvvvv##vv###',
  '>>>...................vvvGGvv###',
  '>>>...................vvvGGvv###',
  '>>>..^^^^^..^^^^^^^^.........<<<',
  '#GG..^^^^^..^^^^^^^^.........<<<',
  '#GG..vvvvv..#CCCCCvv..vvvvv..<<<',
  '>>>..vvvvv..#CCCCCvv..vvvvv..GG#',
  '>>>..vvvvv..BCCCCCvv..vvvvv..GG#',
  '>>>.........,,,,,,,,.........<<<',
  '>>>.........,,,,,,,,.........<<<',
  '>>>oooooo>>>,,,,,,,,<<<oooooo<<<',
  '>>>oooooo>>>,,,,,,,,<<<oooooo<<<',
  '#GGoooooo>>>,,,,,,,,<<<oooooo<<<',
  '#GGoooooo>>>,,,,,,,,<<<oooooo<<<',
  '>>>oooooo>>>,,,,,,,,<<<oooooo<<<',
  '>>>.........,,,,,,,,.........GG#',
  '>>>.........,,,,,,,,.........GG#',
  '>>>..^^^^^..^^^..^^^..^^^^^..<<<',
  '>>>..^^^^^..^^^..^^^..^^^^^..<<<',
  '>>>..vvvvv..^^^..^^^..vvvvv..<<<',
  '>>>..vvvvv..^^^..^^^..vvvvv..<<<',
  '#GG..........................GG#',
  '#GG..........................GG#',
  '>>>..........................<<<',
  '>>>...ss.......ss.......ss...<<<',
  '>>>TTTTTTTTTTTTTTTTTTTTTTTTTT<<<',
  '>>>TTTTTTTTTTTTTTTTTTTTTTTTTT<<<',
  '>>>TTTTHHHTTTTTTTTTTTTWWTTTTT<<<',
  '>>>TTTTHHHTTTTTTTTTTTTWWTTTTT<<<',
  '>>>TTTTTTTTTTTTTTTTTTTTTTTTTT<<<',
]);
const SIZE = TOWN.length;
/** Half the side of the square world in metres. */
export const HALF = SIZE * CELL / 2;
const BUILT = new Set('^v<>#CBHW');
const cell = (column, row) => TOWN[row]?.[column] ?? '#';
const cellX = (column) => -HALF + column * CELL;
const cellZ = (row) => -HALF + row * CELL;

export const cellAt = (x, z) => cell(Math.floor((x + HALF) / CELL), Math.floor((z + HALF) / CELL));
export const isBuilt = (x, z) => BUILT.has(cellAt(x, z));
/** Height of the walkable floor at a world position (terrace or street level). */
export const floorAt = (x, z) => 'THW'.includes(cellAt(x, z)) ? TERRACE_HEIGHT : 0;
// Open to the sky and to the players' eyes; a gateway is neither.
const open = (column, row) => row >= 0 && row < SIZE && column >= 0 && column < SIZE && !BUILT.has(TOWN[row][column]) && TOWN[row][column] !== 'G';

const FACING = {
  v: { dx: 0, dz: 1, rotation: 0 }, '^': { dx: 0, dz: -1, rotation: Math.PI },
  '>': { dx: 1, dz: 0, rotation: Math.PI / 2 }, '<': { dx: -1, dz: 0, rotation: -Math.PI / 2 },
};
FACING.C = FACING.v; FACING.H = FACING['^'];

// Rows of houses: cells of one letter with the same depth behind the same street front.
function rows(letter) {
  const { dx } = FACING[letter], runs = [];
  for (let line = 0; line < SIZE; line++) {
    const at = (depth) => dx ? cell(depth, line) : cell(line, depth);
    for (let from = 0; from < SIZE; from++) {
      if (at(from) !== letter) continue;
      let to = from;
      while (to + 1 < SIZE && at(to + 1) === letter) to++;
      const front = dx > 0 || (!dx && FACING[letter].dz > 0) ? to + 1 : from - 1;
      const raised = 'THW'.includes(at(front) ?? '#'), last = runs.find((run) => run.end === line - 1 && run.from === from && run.to === to && run.raised === raised);
      if (last) last.end = line; else runs.push({ start: line, end: line, from, to, raised });
      from = to;
    }
  }
  return runs;
}
// Splits a street front into houses two or three cells wide.
function widths(length, random) {
  const result = [];
  while (length > 3) {
    const width = length === 4 ? 2 : length === 5 ? (random() < 0.5 ? 2 : 3) : random() < 0.45 ? 2 : 3;
    result.push(width); length -= width;
  }
  return [...result, length];
}

/** Covered gateways at the edge of the village: centre, half size and the direction (dx, dz) they open to. */
export const GATES = Object.freeze((() => {
  const gates = [], taken = new Set();
  for (let r = 0; r < SIZE; r++) for (let c = 0; c < SIZE; c++) {
    if (cell(c, r) !== 'G' || taken.has(`${c},${r}`)) continue;
    for (const [i, j] of [[0, 0], [1, 0], [0, 1], [1, 1]]) taken.add(`${c + i},${r + j}`);
    const [dx, dz] = [[0, 1], [0, -1], [1, 0], [-1, 0]].find(([i, j]) => open(c + (i > 0 ? 2 : i), r + (j > 0 ? 2 : j)));
    gates.push({ x: cellX(c + 1), z: cellZ(r + 1), dx, dz });
  }
  return gates;
})());

/** The infected step out of the dark at the back of each gateway. */
export const SPAWNS = Object.freeze(GATES.map(({ x, z, dx, dz }) => ({ x: x - dx * 0.7, z: z - dz * 0.7 })));

/**
 * Turns the street plan into houses with a front, plus terrace, stair and tower collision.
 * `sides` tells which other walls of a house can be seen from the street (in its own frame, front = +z).
 * Houses have no `maxY` (full-height walls); terrace and stairs are standable.
 */
export function layoutTown(random = Math.random) {
  const houses = [], obstacles = [];
  function addHouse(letter, c0, r0, c1, r1, facing, raised) {
    const { dx, dz, rotation } = facing, seen = (cells) => cells.filter(([c, r]) => open(c, r)).length >= cells.length / 2;
    const columns = Array.from({ length: c1 - c0 + 1 }, (_, i) => c0 + i), lines = Array.from({ length: r1 - r0 + 1 }, (_, i) => r0 + i);
    const wall = (x, z) => seen(x ? lines.map((r) => [x > 0 ? c1 + 1 : c0 - 1, r]) : columns.map((c) => [c, z > 0 ? r1 + 1 : r0 - 1]));
    const minX = cellX(c0), maxX = cellX(c1 + 1), minZ = cellZ(r0), maxZ = cellZ(r1 + 1), sizeX = maxX - minX, sizeZ = maxZ - minZ;
    const church = letter === 'C', plain = letter === '#', roll = random();
    houses.push({
      x: (minX + maxX) / 2, z: (minZ + maxZ) / 2, y: raised ? TERRACE_HEIGHT : 0, dx, dz, rotation,
      w: (dx ? sizeZ : sizeX) - 0.06, d: (dx ? sizeX : sizeZ) - 0.06,
      h: church ? 7.6 : letter === 'H' ? 3.7 : plain ? 4.2 + roll : roll < 0.3 ? 7.6 + random() * 1.4 : 4.4 + random() * 1.6,
      church, door: !plain, front: wall(dx, dz), sides: { right: wall(dz, -dx), left: wall(-dz, dx), back: wall(-dx, -dz) },
    });
    obstacles.push({ minX, maxX, minZ, maxZ });
  }
  for (const letter of ['v', '^', '<', '>', 'C', 'H']) {
    const facing = FACING[letter];
    for (const { start, end, from, to, raised } of rows(letter)) {
      let at = start;
      for (const width of letter === 'C' || letter === 'H' ? [end - start + 1] : widths(end - start + 1, random)) {
        if (facing.dx) addHouse(letter, from, at, to, at + width - 1, facing, raised);
        else addHouse(letter, at, from, at + width - 1, to, facing, raised);
        at += width;
      }
    }
  }
  // Back buildings fill what is left between the streets and the edge of the village.
  const taken = new Set();
  for (let r = 0; r < SIZE; r++) for (let c = 0; c < SIZE; c++) {
    if (cell(c, r) !== '#' || taken.has(r * SIZE + c)) continue;
    let c1 = c, r1 = r;
    const free = (x, y) => cell(x, y) === '#' && y < SIZE && x < SIZE && !taken.has(y * SIZE + x);
    while (free(c1 + 1, r)) c1++;
    while (Array.from({ length: c1 - c + 1 }, (_, i) => c + i).every((x) => free(x, r1 + 1))) r1++;
    for (let y = r; y <= r1; y++) for (let x = c; x <= c1; x++) taken.add(y * SIZE + x);
    const facing = Object.values(FACING).find(({ dx, dz }) => open(dx ? (dx > 0 ? c1 + 1 : c - 1) : c, dz ? (dz > 0 ? r1 + 1 : r - 1) : r)) ?? FACING.v;
    addHouse('#', c, r, c1, r1, facing, false);
  }
  const terraces = [], stairs = [], campanile = [], windmills = [];
  const terraceRows = TOWN.map((row, index) => row.includes('T') ? index : -1).filter((index) => index >= 0);
  if (terraceRows.length) {
    const row = TOWN[terraceRows[0]];
    const terrace = { minX: cellX(row.indexOf('T')), maxX: cellX(row.lastIndexOf('T') + 1), minZ: cellZ(terraceRows[0]), maxZ: cellZ(terraceRows.at(-1) + 1), maxY: TERRACE_HEIGHT };
    terraces.push(terrace); obstacles.push(terrace);
  }
  for (let r = 0; r < SIZE; r++) for (let c = 0; c < SIZE; c++) {
    const type = cell(c, r);
    // Each stair cell climbs towards +z in two 0.3 m risers before the 0.9 m terrace.
    if (type === 's') for (let step = 0; step < 2; step++) {
      const box = { minX: cellX(c), maxX: cellX(c + 1), minZ: cellZ(r) + step, maxZ: cellZ(r) + step + 1, maxY: (step + 1) * 0.3 };
      stairs.push(box); obstacles.push(box);
    }
    if (type === 'B') {
      campanile.push({ x: cellX(c) + 1, z: cellZ(r) + 1 });
      obstacles.push({ minX: cellX(c) - 0.2, maxX: cellX(c + 1) + 0.2, minZ: cellZ(r) - 0.2, maxZ: cellZ(r + 1) + 0.2 });
    }
    if (type === 'W' && cell(c - 1, r) !== 'W' && cell(c, r - 1) !== 'W') {
      windmills.push({ x: cellX(c + 1), z: cellZ(r + 1) });
      obstacles.push({ minX: cellX(c), maxX: cellX(c + 2), minZ: cellZ(r), maxZ: cellZ(r + 2) });
    }
  }
  return { houses, terraces, stairs, campanile, windmills, obstacles };
}
