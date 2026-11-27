'use strict';
// Deterministic 180-degree symmetric duel map generator. Exact rotational
// symmetry gives both seats the same tactical geography; move order alternates
// by tick in the core. mapSeed derives a QA-passing terrain seed from a public seed.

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
const rc = i => [Math.floor(i / 2), i % 2];
function rot(r,c,size) { return [size - 1 - r, size - 1 - c]; }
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
function makeGrid(seed, size) {
  const rng = mulberry32(seed >>> 0);
  for (let attempt = 0; attempt < 200; attempt++) {
    const grid = Array.from({length: size}, () => Array(size).fill(0));
    const margin = 1 + Math.floor(size / 8);
    const r0 = margin + Math.floor(rng() * (size - margin * 2));
    const c0 = margin + Math.floor(rng() * Math.max(1, Math.floor(size / 2) - margin));
    const [r1, c1] = rot(r0, c0, size);
    const g0 = idx(r0,c0,size), g1 = idx(r1,c1,size);
    const manhattan = Math.abs(r0-r1) + Math.abs(c0-c1);
    if (manhattan < Math.max(8, Math.floor(size * 0.7))) continue;
    grid[r0][c0] = 1; grid[r1][c1] = 2;

    const mountainTarget = Math.floor(size * size * (0.10 + rng() * 0.05));
    let mountains = 0, guard = 0;
    while (mountains < mountainTarget && guard++ < 5000) {
      const r = Math.floor(rng() * size), c = Math.floor(rng() * size);
      const [rr, cc] = rot(r,c,size);
      const cells = [[r,c],[rr,cc]];
      if (cells.some(([x,y]) => grid[x][y] !== 0)) continue;
      if (cells.some(([x,y]) => Math.abs(x-r0)+Math.abs(y-c0) <= 2 || Math.abs(x-r1)+Math.abs(y-c1) <= 2)) continue;
      for (const [x,y] of cells) grid[x][y] = -2;
      mountains += cells[0][0] === cells[1][0] && cells[0][1] === cells[1][1] ? 1 : 2;
    }

    const cityTarget = 9 + Math.floor(rng() * 4);
    let cities = 0; guard = 0;
    while (cities < cityTarget && guard++ < 5000) {
      const r = Math.floor(rng() * size), c = Math.floor(rng() * size);
      const [rr, cc] = rot(r,c,size);
      if (r === rr && c === cc) continue;
      if (grid[r][c] !== 0 || grid[rr][cc] !== 0) continue;
      if (Math.abs(r-r0)+Math.abs(c-c0) < 3 || Math.abs(rr-r1)+Math.abs(cc-c1) < 3) continue;
      const army = 38 + Math.floor(rng() * 13);
      grid[r][c] = army; grid[rr][cc] = army;
      cities += 2;
    }

    const pass = v => v !== -2;
    const d0 = bfs(grid, g0, pass);
    if (d0[g1] < 0 || d0[g1] > manhattan + size) continue;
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
  const manhattan = Math.abs(r0-r1)+Math.abs(c0-c1);
  const d0 = bfs(grid,g0,v=>v!==-2);
  return manhattan >= Math.max(8, Math.floor(size * 0.7)) && d0[g1] >= 0;
}
function mapSeed(seed, size) {
  for (let attempt = 0; attempt < 24; attempt++) {
    const candidate = (seed + Math.imul(attempt, 0x9e3779b9)) >>> 0;
    if (validateGrid(makeGrid(candidate, size), size)) return candidate;
  }
  throw new Error('seed ' + seed + ' failed duel map QA after 24 attempts');
}
module.exports = {mulberry32, makeGrid, mapSeed, validateGrid};
