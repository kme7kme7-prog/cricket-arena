// Maze generation, symmetric spawns and maze queries.
//
// Grid: `cols` x `rows` cells, cell (c, r) has index r * cols + c.
//   v[r * (cols + 1) + c] = 1 if a wall runs along the LEFT edge of cell (c, r)
//                           (c === cols is the right border).
//   h[r * cols + c]       = 1 if a wall runs along the TOP edge of cell (c, r)
//                           (r === rows is the bottom border).
// For fairness the maze is symmetric under the same rotation that maps the
// spawn points onto each other: 180 deg for 2 players, 90 deg (square maze)
// for 4 players. 3 players get no exact symmetry (documented in README).

import { rngInt, rngFloat, rngShuffle } from './rng.js';
import { HALF, QUARTER, ANG_MASK } from './detmath.js';

function cellTransforms(sym, cols, rows) {
  const id = (c, r) => [c, r];
  if (sym === 'rot180') return [id, (c, r) => [cols - 1 - c, rows - 1 - r]];
  if (sym === 'rot90') {
    const n = cols; // square
    const r90 = (c, r) => [n - 1 - r, c];
    return [id, r90, (c, r) => r90(...r90(c, r)), (c, r) => r90(...r90(...r90(c, r)))];
  }
  return [id];
}

export function symmetryFor(players) {
  return players === 2 ? 'rot180' : players === 4 ? 'rot90' : 'none';
}

/** Generate a connected, symmetric maze. Consumes rng. */
export function generateMaze(rng, rules, players) {
  const size = rules.mazeSize[players] || rules.mazeSize[3];
  const sym = symmetryFor(players);
  let cols = rngInt(rng, size.minCols, size.maxCols);
  let rows = rngInt(rng, size.minRows, size.maxRows);
  if (sym === 'rot90') rows = cols;
  const N = cols * rows;
  const v = new Array(rows * (cols + 1)).fill(0);
  const h = new Array((rows + 1) * cols).fill(0);
  for (let r = 0; r < rows; r++) { v[r * (cols + 1)] = 1; v[r * (cols + 1) + cols] = 1; }
  for (let c = 0; c < cols; c++) { h[c] = 1; h[rows * cols + c] = 1; }

  // internal edges: {a, b, arr, idx}
  const edges = [];
  const edgeKey = new Map();
  for (let r = 0; r < rows; r++) for (let c = 1; c < cols; c++) {
    const a = r * cols + c - 1, b = r * cols + c;
    edgeKey.set(a * N + b, edges.length);
    edges.push({ a, b, arr: v, idx: r * (cols + 1) + c });
  }
  for (let r = 1; r < rows; r++) for (let c = 0; c < cols; c++) {
    const a = (r - 1) * cols + c, b = r * cols + c;
    edgeKey.set(a * N + b, edges.length);
    edges.push({ a, b, arr: h, idx: r * cols + c });
  }
  for (const e of edges) e.arr[e.idx] = 1; // start fully walled

  const T = cellTransforms(sym, cols, rows);
  const mapCell = (t, i) => { const [c, r] = t(i % cols, (i / cols) | 0); return r * cols + c; };
  const seen = new Array(edges.length).fill(false);
  const orbits = [];
  for (let e = 0; e < edges.length; e++) {
    if (seen[e]) continue;
    const orbit = [];
    for (const t of T) {
      let a = mapCell(t, edges[e].a), b = mapCell(t, edges[e].b);
      if (a > b) { const x = a; a = b; b = x; }
      const id = edgeKey.get(a * N + b);
      if (!seen[id]) { seen[id] = true; orbit.push(id); }
    }
    orbits.push(orbit);
  }

  // Kruskal over orbits
  const parent = new Array(N);
  for (let i = 0; i < N; i++) parent[i] = i;
  const find = (x) => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
  rngShuffle(rng, orbits);
  const kept = [];
  for (const orbit of orbits) {
    let joins = false;
    for (const id of orbit) if (find(edges[id].a) !== find(edges[id].b)) { joins = true; break; }
    if (joins) {
      for (const id of orbit) {
        edges[id].arr[edges[id].idx] = 0;
        parent[find(edges[id].a)] = find(edges[id].b);
      }
    } else kept.push(orbit);
  }
  for (const orbit of kept) {
    if (rngFloat(rng) < rules.extraWallRemoval) for (const id of orbit) edges[id].arr[edges[id].idx] = 0;
  }

  const maze = { cols, rows, cell: rules.cell, t: rules.wallThickness, sym, v, h, walls: [] };
  maze.walls = buildWallRects(maze);
  return maze;
}

/** Merge wall flags into axis-aligned rectangles [x0, y0, x1, y1]. */
export function buildWallRects(maze) {
  const { cols, rows, cell, t, v, h } = maze;
  const ht = t / 2, out = [];
  for (let c = 0; c <= cols; c++) {
    let start = -1;
    for (let r = 0; r <= rows; r++) {
      const on = r < rows && v[r * (cols + 1) + c] === 1;
      if (on && start < 0) start = r;
      if (!on && start >= 0) { out.push([c * cell - ht, start * cell - ht, c * cell + ht, r * cell + ht]); start = -1; }
    }
  }
  for (let r = 0; r <= rows; r++) {
    let start = -1;
    for (let c = 0; c <= cols; c++) {
      const on = c < cols && h[r * cols + c] === 1;
      if (on && start < 0) start = c;
      if (!on && start >= 0) { out.push([start * cell - ht, r * cell - ht, c * cell + ht, r * cell + ht]); start = -1; }
    }
  }
  return out;
}

/** Can you step from cell (c, r) in direction d (0=E,1=S,2=W,3=N)? */
export function openDir(maze, c, r, d) {
  const { cols, rows, v, h } = maze;
  if (d === 0) return c < cols - 1 && v[r * (cols + 1) + c + 1] === 0;
  if (d === 1) return r < rows - 1 && h[(r + 1) * cols + c] === 0;
  if (d === 2) return c > 0 && v[r * (cols + 1) + c] === 0;
  return r > 0 && h[r * cols + c] === 0;
}

const DC = [1, 0, -1, 0], DR = [0, 1, 0, -1];

/** BFS distances (in cells) from cell index `from`; unreachable = -1. */
export function bfs(maze, from) {
  const { cols, rows } = maze;
  const N = cols * rows;
  const dist = new Int32Array(N).fill(-1);
  const q = new Int32Array(N);
  let qh = 0, qt = 0;
  dist[from] = 0; q[qt++] = from;
  while (qh < qt) {
    const i = q[qh++], c = i % cols, r = (i / cols) | 0;
    for (let d = 0; d < 4; d++) {
      if (!openDir(maze, c, r, d)) continue;
      const j = (r + DR[d]) * cols + c + DC[d];
      if (dist[j] < 0) { dist[j] = dist[i] + 1; q[qt++] = j; }
    }
  }
  return dist;
}

// Derived (non-serialized) per-maze cache: all-pairs distances.
const distCache = new WeakMap();
/** Flat Int32Array D where D[a * N + b] = path length in cells between a and b. */
export function allPairs(maze) {
  let d = distCache.get(maze);
  if (d) return d;
  const N = maze.cols * maze.rows;
  d = new Int32Array(N * N);
  for (let a = 0; a < N; a++) d.set(bfs(maze, a), a * N);
  distCache.set(maze, d);
  return d;
}

export function cellOf(maze, x, y) {
  let c = Math.floor(x / maze.cell), r = Math.floor(y / maze.cell);
  if (c < 0) c = 0; else if (c >= maze.cols) c = maze.cols - 1;
  if (r < 0) r = 0; else if (r >= maze.rows) r = maze.rows - 1;
  return r * maze.cols + c;
}

/** Map a cell index through every symmetry transform (identity first). */
export function cellOrbit(maze, i) {
  const T = cellTransforms(maze.sym, maze.cols, maze.rows);
  return T.map((t) => { const [c, r] = t(i % maze.cols, (i / maze.cols) | 0); return r * maze.cols + c; });
}

/** Choose spawn cells + headings for `players` tanks. Consumes rng. */
export function chooseSpawns(rng, maze, players) {
  const N = maze.cols * maze.rows;
  const D = allPairs(maze);
  let maxD = 0;
  for (let i = 0; i < D.length; i++) if (D[i] > maxD) maxD = D[i];
  const h0 = rngInt(rng, 0, ANG_MASK);
  if (maze.sym !== 'none') {
    const cands = [];
    let best = null, bestScore = -1;
    for (let i = 0; i < N; i++) {
      const orb = cellOrbit(maze, i);
      if (new Set(orb).size !== orb.length) continue; // centre cell maps to itself
      let mn = Infinity;
      for (let a = 0; a < orb.length; a++) for (let b = a + 1; b < orb.length; b++) mn = Math.min(mn, D[orb[a] * N + orb[b]]);
      if (mn >= Math.ceil(maxD * 0.5)) cands.push(orb);
      if (mn > bestScore) { bestScore = mn; best = orb; }
    }
    const orb = cands.length ? cands[rngInt(rng, 0, cands.length - 1)] : best;
    const step = maze.sym === 'rot180' ? HALF : QUARTER;
    return orb.map((cell, k) => ({ cell, heading: (h0 + k * step) & ANG_MASK }));
  }
  // no symmetry: sample sets, keep the most spread-out one
  let best = null, bestScore = -1;
  for (let tries = 0; tries < 300; tries++) {
    const set = [];
    while (set.length < players) {
      const c = rngInt(rng, 0, N - 1);
      if (!set.includes(c)) set.push(c);
    }
    let mn = Infinity;
    for (let a = 0; a < set.length; a++) for (let b = a + 1; b < set.length; b++) mn = Math.min(mn, D[set[a] * N + set[b]]);
    if (mn > bestScore) { bestScore = mn; best = set; }
    if (mn >= Math.ceil(maxD * 0.45)) break;
  }
  return best.map((cell) => ({ cell, heading: rngInt(rng, 0, ANG_MASK) }));
}
