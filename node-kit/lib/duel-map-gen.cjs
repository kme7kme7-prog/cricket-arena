'use strict';

const crypto = require('node:crypto');

const OFFICIAL_SIZES = Object.freeze([14, 18, 22]);
const DIRS = Object.freeze([[-1, 0], [1, 0], [0, -1], [0, 1]]);

function mulberry32(a) {
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function mix32(x) {
  x >>>= 0;
  x ^= x >>> 16;
  x = Math.imul(x, 0x7feb352d);
  x ^= x >>> 15;
  x = Math.imul(x, 0x846ca68b);
  x ^= x >>> 16;
  return x >>> 0;
}

function subSeed(seed, attempt) {
  return mix32((Number(seed) >>> 0) ^ 0x9e3779b9 ^ Math.imul((attempt + 1) >>> 0, 0x85ebca6b));
}

function sizeForSeed(seed) {
  const n = Math.trunc(Number(seed) || 0);
  return OFFICIAL_SIZES[((n % OFFICIAL_SIZES.length) + OFFICIAL_SIZES.length) % OFFICIAL_SIZES.length];
}

function mirrorOf(h, w, r, c) {
  return [h - 1 - r, w - 1 - c];
}

function pairKey(h, w, r, c) {
  const [mr, mc] = mirrorOf(h, w, r, c);
  const a = r * w + c;
  const b = mr * w + mc;
  return Math.min(a, b);
}

function openNeighborCount(grid, r, c) {
  const h = grid.length;
  const w = grid[0].length;
  let count = 0;
  for (const [dr, dc] of DIRS) {
    const rr = r + dr;
    const cc = c + dc;
    if (rr >= 0 && rr < h && cc >= 0 && cc < w && grid[rr][cc] !== -2) count++;
  }
  return count;
}

function bfsDistances(grid, startR, startC) {
  const h = grid.length;
  const w = grid[0].length;
  const dist = Array.from({length: h}, () => new Array(w).fill(-1));
  if (grid[startR][startC] === -2) return dist;
  const queue = [[startR, startC]];
  dist[startR][startC] = 0;
  for (let head = 0; head < queue.length; head++) {
    const [r, c] = queue[head];
    for (const [dr, dc] of DIRS) {
      const rr = r + dr;
      const cc = c + dc;
      if (rr < 0 || rr >= h || cc < 0 || cc >= w) continue;
      if (grid[rr][cc] === -2 || dist[rr][cc] !== -1) continue;
      dist[rr][cc] = dist[r][c] + 1;
      queue.push([rr, cc]);
    }
  }
  return dist;
}

function componentSummary(grid) {
  const h = grid.length;
  const w = grid[0].length;
  const seen = Array.from({length: h}, () => new Array(w).fill(false));
  const sizes = [];
  let passable = 0;
  for (let r = 0; r < h; r++) {
    for (let c = 0; c < w; c++) {
      if (grid[r][c] === -2) continue;
      passable++;
      if (seen[r][c]) continue;
      const queue = [[r, c]];
      seen[r][c] = true;
      let size = 0;
      for (let head = 0; head < queue.length; head++) {
        const [cr, cc] = queue[head];
        size++;
        for (const [dr, dc] of DIRS) {
          const rr = cr + dr;
          const rc = cc + dc;
          if (rr < 0 || rr >= h || rc < 0 || rc >= w) continue;
          if (seen[rr][rc] || grid[rr][rc] === -2) continue;
          seen[rr][rc] = true;
          queue.push([rr, rc]);
        }
      }
      sizes.push(size);
    }
  }
  return {passable, components: sizes.length, largest: sizes.length ? Math.max(...sizes) : 0, sizes};
}

function analyzeDuelGrid(grid) {
  const out = {
    validRect: false,
    height: 0,
    width: 0,
    generals: [],
    passable: 0,
    components: 0,
    largestComponent: 0,
    connected: false,
    symmetric: false,
    terrainMismatches: 0,
    cityMismatches: 0,
    generalMismatches: 0,
    spawnExitCounts: [],
    validSpawns: false,
    manhattan: 0,
    generalBfsDistance: -1,
    minDistanceRequired: 0,
    distanceOk: false,
    errors: [],
  };
  if (!Array.isArray(grid) || !grid.length || !Array.isArray(grid[0]) || !grid[0].length) {
    out.errors.push('grid is not a non-empty rectangular array');
    return out;
  }
  const h = grid.length;
  const w = grid[0].length;
  out.height = h;
  out.width = w;
  if (!grid.every((row) => Array.isArray(row) && row.length === w)) {
    out.errors.push('grid rows have inconsistent widths');
    return out;
  }
  out.validRect = true;

  const mismatchPairs = new Set();
  const cityMismatchPairs = new Set();
  const generalMismatchPairs = new Set();
  for (let r = 0; r < h; r++) {
    for (let c = 0; c < w; c++) {
      const v = grid[r][c];
      if (!Number.isInteger(v) || v < -2) out.errors.push(`invalid cell ${r},${c}=${v}`);
      if (v === 1 || v === 2) out.generals.push({player: v, row: r, col: c});
      const [mr, mc] = mirrorOf(h, w, r, c);
      const mv = grid[mr][mc];
      const key = pairKey(h, w, r, c);
      const expected = v === 1 ? 2 : v === 2 ? 1 : v;
      if (mv !== expected) {
        mismatchPairs.add(key);
        if (v === 1 || v === 2 || mv === 1 || mv === 2) generalMismatchPairs.add(key);
        else if (v > 2 || mv > 2) cityMismatchPairs.add(key);
      }
    }
  }
  out.terrainMismatches = mismatchPairs.size;
  out.cityMismatches = cityMismatchPairs.size;
  out.generalMismatches = generalMismatchPairs.size;
  out.symmetric = out.terrainMismatches === 0;

  const components = componentSummary(grid);
  out.passable = components.passable;
  out.components = components.components;
  out.largestComponent = components.largest;
  out.connected = components.passable > 0 && components.components === 1;

  const blue = out.generals.find((x) => x.player === 1);
  const red = out.generals.find((x) => x.player === 2);
  const exactlyTwo = out.generals.length === 2 && blue && red;
  if (exactlyTwo) {
    out.manhattan = Math.abs(blue.row - red.row) + Math.abs(blue.col - red.col);
    out.minDistanceRequired = Math.floor(Math.min(h, w) * 0.9);
    const dist = bfsDistances(grid, blue.row, blue.col);
    out.generalBfsDistance = dist[red.row][red.col];
    out.spawnExitCounts = [openNeighborCount(grid, blue.row, blue.col), openNeighborCount(grid, red.row, red.col)];
    out.validSpawns = out.spawnExitCounts.every((n) => n >= 2);
    out.distanceOk = out.manhattan >= out.minDistanceRequired
      && out.generalBfsDistance >= out.minDistanceRequired;
  } else {
    out.errors.push('grid does not contain exactly one blue general and one red general');
  }
  return out;
}

function spawnedPair(n, rnd) {
  const row = 1 + Math.floor(rnd() * 3);
  const col = 1 + Math.floor(rnd() * 3);
  const antiDiagonal = rnd() < 0.5;
  const a = antiDiagonal ? {row, col: n - 1 - col} : {row, col};
  return [a, {row: n - 1 - a.row, col: n - 1 - a.col}];
}

function pairBag(n, forbidden) {
  const blocked = new Set(forbidden.map(({row, col}) => row * n + col));
  const seen = new Set();
  const out = [];
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      const key = pairKey(n, n, r, c);
      if (seen.has(key)) continue;
      seen.add(key);
      const [mr, mc] = mirrorOf(n, n, r, c);
      if (blocked.has(r * n + c) || blocked.has(mr * n + mc)) continue;
      out.push({row: r, col: c, mirrorRow: mr, mirrorCol: mc});
    }
  }
  return out;
}

function takePair(bag, rnd) {
  if (!bag.length) return null;
  const index = Math.floor(rnd() * bag.length);
  const [item] = bag.splice(index, 1);
  return item;
}

function baseGrid(n, spawns) {
  const grid = Array.from({length: n}, () => new Array(n).fill(0));
  grid[spawns[0].row][spawns[0].col] = 1;
  grid[spawns[1].row][spawns[1].col] = 2;
  return grid;
}

function guaranteedOpenGrid(seed, n, attempt = 0) {
  const rnd = mulberry32(subSeed(seed, attempt + 1000));
  const spawns = spawnedPair(n, rnd);
  const grid = baseGrid(n, spawns);
  const forbidden = [...spawns];
  const bag = pairBag(n, forbidden);
  const cityPairs = 6;
  for (let i = 0; i < cityPairs; i++) {
    const pair = takePair(bag, rnd);
    if (!pair) break;
    const army = 38 + Math.floor(rnd() * 20);
    grid[pair.row][pair.col] = army;
    grid[pair.mirrorRow][pair.mirrorCol] = army;
  }
  return grid;
}

function tryGenerate(seed, attempt) {
  const n = sizeForSeed(seed);
  const rnd = mulberry32(subSeed(seed, attempt));
  const spawns = spawnedPair(n, rnd);
  const grid = baseGrid(n, spawns);

  const forbidden = new Map();
  for (const spawn of spawns) {
    forbidden.set(spawn.row * n + spawn.col, spawn);
    for (const [dr, dc] of DIRS) {
      const row = spawn.row + dr;
      const col = spawn.col + dc;
      if (row >= 0 && row < n && col >= 0 && col < n) forbidden.set(row * n + col, {row, col});
    }
  }
  const bag = pairBag(n, [...forbidden.values()]);

  const cityPairCount = Math.min(8, Math.max(5, Math.floor(n / 3) + Math.floor(rnd() * 3)));
  for (let i = 0; i < cityPairCount; i++) {
    const pair = takePair(bag, rnd);
    if (!pair) break;
    const army = 36 + Math.floor(rnd() * 22);
    grid[pair.row][pair.col] = army;
    grid[pair.mirrorRow][pair.mirrorCol] = army;
  }

  const targetMountains = Math.floor(n * n * (0.10 + rnd() * 0.055));
  const mountainPairCount = Math.max(4, Math.floor(targetMountains / 2));
  for (let i = 0; i < mountainPairCount; i++) {
    const pair = takePair(bag, rnd);
    if (!pair) break;
    grid[pair.row][pair.col] = -2;
    grid[pair.mirrorRow][pair.mirrorCol] = -2;
  }
  return grid;
}

function generatedGridValid(grid) {
  const a = analyzeDuelGrid(grid);
  return a.validRect
    && a.height === a.width
    && a.connected
    && a.symmetric
    && a.validSpawns
    && a.distanceOk;
}

function generateFallbackGrid(seed) {
  for (let attempt = 0; attempt < 80; attempt++) {
    const grid = tryGenerate(seed, attempt);
    if (generatedGridValid(grid)) return grid;
  }
  for (let attempt = 0; attempt < 20; attempt++) {
    const grid = guaranteedOpenGrid(seed, sizeForSeed(seed), attempt);
    if (generatedGridValid(grid)) return grid;
  }
  throw new Error('unable to generate deterministic legal duel map for seed ' + seed);
}

function duelMapForSeed(seed, maps) {
  const rows = Array.isArray(maps) ? maps : [];
  const found = rows.find((m) => m && m.seed === seed);
  if (found && Array.isArray(found.grid) && found.grid.length) return found.grid;
  return generateFallbackGrid(seed);
}

function gridHash(grid) {
  return crypto.createHash('sha256').update(JSON.stringify(grid), 'utf8').digest('hex');
}

module.exports = {
  OFFICIAL_SIZES,
  analyzeDuelGrid,
  duelMapForSeed,
  generateFallbackGrid,
  generatedGridValid,
  gridHash,
  mulberry32,
  sizeForSeed,
};
