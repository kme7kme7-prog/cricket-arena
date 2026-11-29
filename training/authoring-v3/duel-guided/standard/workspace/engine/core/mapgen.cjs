'use strict';
// Deterministic multi-symmetry duel map generator. One of four fair involutive
// symmetries is chosen from the seed stream on every generation attempt, so the
// terrain is exactly fair without fixing the enemy general's coordinate at t0.
// mapSeed derives a QA-passing terrain seed from a public seed.

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const DIRS = [[-1,0],[1,0],[0,-1],[0,1]];
const idx = (r,c,w) => r*w+c;
const SYMMETRIES = [
  {id: 0, name: 'rot180', pair: (r,c,size) => [size - 1 - r, size - 1 - c]},
  {id: 1, name: 'horizontal', pair: (r,c,size) => [r, size - 1 - c]},
  {id: 2, name: 'vertical', pair: (r,c,size) => [size - 1 - r, c]},
  {id: 3, name: 'anti-diagonal', pair: (r,c,size) => [size - 1 - c, size - 1 - r]},
];
function pairFor(type, r, c, size) {
  const symmetry = SYMMETRIES[type];
  if (!symmetry) throw new Error('unknown duel map symmetry ' + type);
  return symmetry.pair(r, c, size);
}
function bfs(grid, start, pass) {
  const size = grid.length, dist = new Int16Array(size * size).fill(-1), q = new Int32Array(size * size);
  let head = 0, tail = 0;
  dist[start] = 0; q[tail++] = start;
  while (head < tail) {
    const x = q[head++], r = Math.floor(x / size), c = x % size;
    for (const [dr,dc] of DIRS) {
      const nr = r + dr, nc = c + dc;
      if (nr < 0 || nr >= size || nc < 0 || nc >= size) continue;
      const ni = nr * size + nc;
      if (dist[ni] >= 0 || !pass(grid[nr][nc])) continue;
      dist[ni] = dist[x] + 1; q[tail++] = ni;
    }
  }
  return dist;
}
function manhattan(a, b) {
  return Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]);
}
function generalCandidates(size, type, margin, minDistance) {
  const out = [];
  for (let r = margin; r < size - margin; r++) for (let c = margin; c < size - margin; c++) {
    const [rr, cc] = pairFor(type, r, c, size);
    if (r === rr && c === cc) continue;
    if (manhattan([r,c], [rr,cc]) < minDistance) continue;
    let half = false;
    if (type === 0) half = c < cc || (c === cc && r < rr);
    else if (type === 1) half = c < cc;
    else if (type === 2) half = r < rr;
    else half = r + c < size - 1;
    if (half) out.push([r,c]);
  }
  return out;
}
function symmetricCells(type, r, c, size) {
  const first = [r,c], second = pairFor(type, r, c, size);
  return first[0] === second[0] && first[1] === second[1] ? [first] : [first, second];
}
function mountainComponentSizeWith(grid, size, added, start) {
  const extra = new Set(added.map(([r,c]) => idx(r,c,size)));
  const seen = new Set([idx(start[0],start[1],size)]);
  const stack = [start];
  let count = 0;
  const pass = (r,c) => grid[r][c] === -2 || extra.has(idx(r,c,size));
  while (stack.length) {
    const [r,c] = stack.pop();
    count++;
    for (const [dr,dc] of DIRS) {
      const nr = r + dr, nc = c + dc;
      if (nr < 0 || nr >= size || nc < 0 || nc >= size || !pass(nr,nc)) continue;
      const key = idx(nr,nc,size);
      if (seen.has(key)) continue;
      seen.add(key); stack.push([nr,nc]);
    }
  }
  return count;
}
function neighborMountainCandidates(grid, size) {
  const out = [], seen = new Set();
  for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) {
    if (grid[r][c] !== -2) continue;
    for (const [dr,dc] of DIRS) {
      const nr = r + dr, nc = c + dc;
      if (nr < 0 || nr >= size || nc < 0 || nc >= size || grid[nr][nc] !== 0) continue;
      const key = idx(nr,nc,size);
      if (!seen.has(key)) { seen.add(key); out.push([nr,nc]); }
    }
  }
  return out;
}
function makeGrid(seed, size) {
  const rng = mulberry32(seed >>> 0);
  for (let attempt = 0; attempt < 200; attempt++) {
    const type = Math.floor(rng() * 4);
    const grid = Array.from({length: size}, () => Array(size).fill(0));
    const margin = 1 + Math.floor(size / 8);
    const minDistance = Math.max(8, Math.floor(size * 0.7));
    const mirrorMargin = Math.floor((size - 1 - minDistance) / 2);
    const generalMargin = Math.max(1, Math.min(margin, mirrorMargin));
    const starts = generalCandidates(size, type, generalMargin, minDistance);
    if (!starts.length) continue;
    const [r0, c0] = starts[Math.floor(rng() * starts.length)];
    const [r1, c1] = pairFor(type, r0, c0, size);
    const g0 = idx(r0,c0,size), g1 = idx(r1,c1,size);
    const generalDistance = manhattan([r0,c0], [r1,c1]);
    grid[r0][c0] = 1; grid[r1][c1] = 2;

    const mountainTarget = Math.floor(size * size * (0.10 + rng() * 0.05));
    let mountains = 0, guard = 0;
    while (mountains < mountainTarget && guard++ < 5000) {
      const neighbors = neighborMountainCandidates(grid, size);
      let r, c;
      if (neighbors.length && rng() < 0.60) [r,c] = neighbors[Math.floor(rng() * neighbors.length)];
      else { r = Math.floor(rng() * size); c = Math.floor(rng() * size); }
      const cells = symmetricCells(type, r, c, size);
      if (cells.some(([x,y]) => grid[x][y] !== 0)) continue;
      if (cells.some(([x,y]) => manhattan([x,y], [r0,c0]) <= 2 || manhattan([x,y], [r1,c1]) <= 2)) continue;
      if (Math.max(...cells.map(cell => mountainComponentSizeWith(grid, size, cells, cell))) > 4) continue;
      for (const [x,y] of cells) grid[x][y] = -2;
      mountains += cells.length;
    }

    // Scale neutral city count with map area (~3.1%–4.2% density across 14/18/22):
    // 14x14 -> 6..8, 18x18 -> 10..14, 22x22 -> 16..20 (always even symmetric pairs).
    const rawCityTarget = Math.max(6, Math.round(size * size * (0.032 + rng() * 0.010)));
    const cityTarget = rawCityTarget % 2 === 0 ? rawCityTarget : rawCityTarget + 1;
    let cities = 0; guard = 0;
    while (cities < cityTarget && guard++ < 5000) {
      const r = Math.floor(rng() * size), c = Math.floor(rng() * size);
      const cells = symmetricCells(type, r, c, size);
      if (cells.length !== 2) continue;
      if (cells.some(([x,y]) => grid[x][y] !== 0)) continue;
      if (cells.some(([x,y]) => manhattan([x,y], [r0,c0]) < 3 || manhattan([x,y], [r1,c1]) < 3)) continue;
      const army = 28 + Math.floor(rng() * 13);
      for (const [x,y] of cells) grid[x][y] = army;
      cities += 2;
    }

    const pass = v => v !== -2;
    const d0 = bfs(grid, g0, pass);
    if (d0[g1] < 0 || d0[g1] > generalDistance + size) continue;
    let open = 0, connected = 0;
    for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) {
      if (grid[r][c] === -2) continue;
      open++;
      if (d0[idx(r,c,size)] >= 0) connected++;
    }
    if (connected !== open) continue;
    const exits = cell => {
      const r = Math.floor(cell / size), c = cell % size;
      return DIRS.filter(([dr,dc]) => r+dr >= 0 && r+dr < size && c+dc >= 0 && c+dc < size && grid[r+dr][c+dc] !== -2).length;
    };
    if (exits(g0) < 3 || exits(g1) < 3) continue;
    return grid;
  }
  throw new Error('unable to generate a connected symmetric duel map');
}
function validateGrid(grid, size) {
  const flat = grid.flat();
  const starts = flat.filter(v => v === 1 || v === 2);
  if (starts.length !== 2) return false;
  const g0 = flat.indexOf(1), g1 = flat.indexOf(2);
  const [r0,c0] = [Math.floor(g0/size),g0%size], [r1,c1] = [Math.floor(g1/size),g1%size];
  const distance = manhattan([r0,c0], [r1,c1]);
  const d0 = bfs(grid,g0,v=>v!==-2);
  return distance >= Math.max(8, Math.floor(size * 0.7)) && d0[g1] >= 0;
}
function mapSeed(seed, size) {
  for (let attempt = 0; attempt < 24; attempt++) {
    const candidate = (seed + Math.imul(attempt, 0x9e3779b9)) >>> 0;
    if (validateGrid(makeGrid(candidate, size), size)) return candidate;
  }
  throw new Error('seed ' + seed + ' failed duel map QA after 24 attempts');
}
module.exports = {mulberry32, makeGrid, mapSeed, validateGrid, SYMMETRIES, pairFor};
