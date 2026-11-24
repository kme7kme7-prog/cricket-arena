'use strict';
// strong duel opponent (elite tuning): fog memory, multi-source wave search, garrison discipline.
// Speaks the four-integer opponent API: act(view) -> [row, col, direction, split01] | null.
// Also accepts the author observation (two-dimensional arrays) so the same file can
// be benchmarked on the author seat through a five-integer shim.

const DIRS = [[-1, 0], [1, 0], [0, -1], [0, 1]];
const GARRISON = 20;
const SEARCH_DEPTH = 34;
const MAX_SOURCES = 10;

function flatten(field) {
  if (!field) return null;
  if (Array.isArray(field[0])) return field.flat();
  return field;
}

function readView(view) {
  const h = view.h, w = view.w;
  const armies = flatten(view.armies);
  const mountains = flatten(view.mountains);
  const castles = flatten(view.castles);
  const generals = flatten(view.generals);
  const fog = flatten(view.fog_cells || view.fog) || new Array(h * w).fill(0);
  const structures = flatten(view.structures_in_fog) || new Array(h * w).fill(0);
  let owned, opp;
  if (view.owned_cells) {
    owned = flatten(view.owned_cells);
    opp = flatten(view.opponent_cells);
  } else {
    owned = new Array(h * w).fill(0);
    opp = new Array(h * w).fill(0);
    const players = view.players || 2;
    const me = Number.isInteger(view.player) ? view.player : 0;
    for (let i = 0; i < h * w; i++) {
      const o = view.owners ? view.owners[i] : -3;
      if (o === me) owned[i] = 1;
      else if (o >= 0 && o < players) opp[i] = 1;
    }
  }
  return { h, w, armies, mountains, castles, generals, fog, structures, owned, opp, turn: view.turn || 0 };
}

function createBrain() {
  let mem = null;
  let lastTurn = -1;

  function reset() { mem = null; lastTurn = -1; }

  function sync(v) {
    const n = v.h * v.w;
    if (!mem || mem.n !== n) {
      mem = {
        n, h: v.h, w: v.w,
        terrain: new Int8Array(n).fill(0),   // -2 mountain, 1 general, 2 city, 0 plain
        known: new Uint8Array(n),
        army: new Int32Array(n),
        mine: new Uint8Array(n),
        enemy: new Uint8Array(n),
        seenAt: new Int32Array(n).fill(-9999),
        enemyGeneral: -1,
        movedAt: new Int32Array(n).fill(-9999)
      };
    }
    if (v.turn <= lastTurn) reset();
    if (!mem) return sync(v);
    lastTurn = v.turn;
    for (let i = 0; i < n; i++) {
      const visible = v.owned[i] || !v.fog[i];
      if (!visible) continue;
      const mountain = v.mountains[i] === 1 || v.mountains[i] === true;
      const general = v.generals[i] === 1 || v.generals[i] === true;
      const castle = v.castles[i] === 1 || v.castles[i] === true;
      mem.terrain[i] = mountain ? -2 : general ? 1 : castle ? 2 : 0;
      mem.known[i] = 1;
      mem.army[i] = v.armies[i] || 0;
      mem.mine[i] = v.owned[i] ? 1 : 0;
      mem.enemy[i] = v.opp[i] ? 1 : 0;
      mem.seenAt[i] = v.turn;
      if (mem.enemy[i] && general) mem.enemyGeneral = i;
    }
    // forget a remembered enemy general once we stand on it
    if (mem.enemyGeneral >= 0 && (mem.mine[mem.enemyGeneral] || !mem.enemy[mem.enemyGeneral])) {
      mem.enemyGeneral = -1;
    }
    return mem;
  }

  function targetScore(v, i, m) {
    if (m.terrain[i] === -2) return 0;
    if (i === m.enemyGeneral) return 100000;
    let score = 0;
    if (m.known[i]) {
      if (m.enemy[i]) {
        score = 34 + m.army[i] * 1.6;
        if (m.terrain[i] === 2) score += 260;
        if (m.terrain[i] === 1) score += 4000;
      } else if (!m.mine[i]) {
        score = m.terrain[i] === 2 ? 190 : 12;
      }
    } else {
      score = v.fog[i] ? 4 : 0;
    }
    return score;
  }

  function bfs(m, start) {
    const { n, w, h } = m;
    const dist = new Int16Array(n).fill(-1);
    const first = new Int32Array(n).fill(-1);
    const queue = new Int32Array(n);
    let head = 0, tail = 0;
    dist[start] = 0;
    queue[tail++] = start;
    while (head < tail) {
      const cur = queue[head++];
      const d = dist[cur];
      if (d >= SEARCH_DEPTH) continue;
      const r = (cur / w) | 0, c = cur % w;
      for (let k = 0; k < 4; k++) {
        const nr = r + DIRS[k][0], nc = c + DIRS[k][1];
        if (nr < 0 || nr >= h || nc < 0 || nc >= w) continue;
        const ni = nr * w + nc;
        if (dist[ni] >= 0) continue;
        if (m.terrain[ni] === -2) continue;
        dist[ni] = d + 1;
        first[ni] = cur === start ? ni : first[cur];
        queue[tail++] = ni;
      }
    }
    return { dist, first };
  }

  function dirIndex(from, to, w) {
    const fr = (from / w) | 0, fc = from % w;
    const tr = (to / w) | 0, tc = to % w;
    for (let k = 0; k < 4; k++) if (DIRS[k][0] === tr - fr && DIRS[k][1] === tc - fc) return k;
    return -1;
  }

  function act(rawView) {
    const v = readView(rawView);
    const m = sync(v);
    const { n, w, h } = m;

    const sources = [];
    for (let i = 0; i < n; i++) {
      if (!m.mine[i] || v.armies[i] <= 1) continue;
      const isGeneral = v.generals[i] === 1 || v.generals[i] === true;
      const garrison = isGeneral ? GARRISON : 1;
      if (v.armies[i] <= garrison) continue;
      sources.push(i);
    }
    if (!sources.length) return null;
    sources.sort((a, b) => v.armies[b] - v.armies[a]);

    let best = null;
    const limit = Math.min(sources.length, MAX_SOURCES);
    for (let s = 0; s < limit; s++) {
      const src = sources[s];
      const army = v.armies[src];
      const { dist, first } = bfs(m, src);
      const isGeneralSrc = v.generals[src] === 1 || v.generals[src] === true;
      const reserve = isGeneralSrc ? GARRISON : 1;
      const throwable = army - reserve;
      if (throwable <= 0) continue;
      for (let i = 0; i < n; i++) {
        if (i === src) continue;
        const d = dist[i];
        if (d <= 0) continue;
        const score = targetScore(v, i, m);
        if (score <= 0) continue;
        let need = 1;
        if (m.known[i] && (m.enemy[i] || !m.mine[i])) need = m.army[i] + 1;
        if (need > throwable) continue;
        const value = (score * 12) / (d + 2) - (isGeneralSrc ? 6 : 0);
        if (!best || value > best.value) {
          best = { value, src, target: i, dist: d, split: throwable > need * 2 ? 1 : 0, first: first[i] };
        }
      }
    }
    if (!best) return null;
    return finish(best.src, best.first, best.split, h, w);
  }

  function finish(src, firstStep, split, h, w) {
    if (firstStep < 0 || firstStep === src) return null;
    const d = dirIndex(src, firstStep, w);
    if (d < 0) return null;
    const r = (src / w) | 0, c = src % w;
    return [r, c, d, split];
  }

  return { act, reset };
}

const brain = createBrain();
module.exports = { act: brain.act, reset: brain.reset };

