// swe2-1-max: supply-aware expansion, harvesting, city economy and general hunting.
// Modern two-dimensional protocol; all state below is rebuilt only from legal observations.
'use strict';

const DIRS = [[-1, 0], [1, 0], [0, -1], [0, 1]];
const UNKNOWN = 0, OPEN = 1, MOUNTAIN = 2, CITY = 3;
let memory = null;

function reset() { memory = null; }
function idOf(r, c, w) { return r * w + c; }
function rowOf(i, w) { return (i / w) | 0; }
function colOf(i, w) { return i % w; }
function inside(r, c, h, w) { return r >= 0 && r < h && c >= 0 && c < w; }
function manhattan(a, b, w) {
  return Math.abs(rowOf(a, w) - rowOf(b, w)) + Math.abs(colOf(a, w) - colOf(b, w));
}
function directionBetween(a, b, w) {
  const ar = rowOf(a, w), ac = colOf(a, w), br = rowOf(b, w), bc = colOf(b, w);
  for (let d = 0; d < 4; d++) if (ar + DIRS[d][0] === br && ac + DIRS[d][1] === bc) return d;
  return -1;
}
function pairIndex(type, i, h, w) {
  const r = rowOf(i, w), c = colOf(i, w);
  let rr = r, cc = c;
  if (type === 0) { rr = h - 1 - r; cc = w - 1 - c; }
  else if (type === 1) { cc = w - 1 - c; }
  else if (type === 2) { rr = h - 1 - r; }
  else { rr = h - 1 - c; cc = w - 1 - r; }
  return idOf(rr, cc, w);
}

function initMemory(view) {
  const h = view.armies.length, w = view.armies[0].length, n = h * w;
  return {
    h, w, n, turn: -1, player: view.player,
    terrain: new Uint8Array(n),
    structure: new Uint8Array(n),
    owner: new Int8Array(n).fill(-3),
    army: new Int32Array(n),
    seen: new Int32Array(n).fill(-10000),
    dist: new Int16Array(n),
    parent: new Int32Array(n),
    queue: new Int32Array(n),
    symOK: [1, 1, 1, 1],
    myGen: -1,
    enemyGen: -1,
    enemyGenSeen: -10000,
    enemyHintX: 0, enemyHintY: 0, enemyHintCount: 0,
    lastFrom: -1, lastTo: -1, lastDir: -1,
    planTarget: -1, planType: '', planSince: -10000,
    unsuppliedCount: 0,
  };
}

function updateMemory(view, m) {
  const h = m.h, w = m.w, turn = view.timestep;
  m.turn = turn;
  m.player = view.player;
  m.unsuppliedCount = 0;
  let hx = 0, hy = 0, hn = 0;
  for (let r = 0; r < h; r++) {
    for (let c = 0; c < w; c++) {
      const i = idOf(r, c, w);
      const visible = !!view.visible_cells[r][c];
      if (visible) {
        const mountain = !!view.mountains[r][c];
        const city = !!view.castles[r][c];
        m.terrain[i] = mountain ? MOUNTAIN : city ? CITY : OPEN;
        m.structure[i] = mountain || city ? 1 : 0;
        m.owner[i] = view.owners[r][c];
        m.army[i] = view.armies[r][c];
        m.seen[i] = turn;
      } else if (view.structures_in_fog[r][c]) {
        m.structure[i] = 1;
      }
      if (view.generals[r][c] && view.owned_cells[r][c]) m.myGen = i;
      if (view.generals[r][c] && view.opponent_cells[r][c]) {
        m.enemyGen = i;
        m.enemyGenSeen = turn;
      }
      if (view.owned_cells[r][c] && view.supplied_own_cells && !view.supplied_own_cells[r][c]) m.unsuppliedCount++;
      const ownerKnown = visible ? view.owners[r][c] : m.owner[i];
      if (ownerKnown >= 0 && ownerKnown !== view.player) {
        hx += r; hy += c; hn++;
      }
    }
  }
  if (hn) {
    m.enemyHintX = hx / hn;
    m.enemyHintY = hy / hn;
    m.enemyHintCount = hn;
  }
  updateSymmetry(m);
}

function updateSymmetry(m) {
  for (let type = 0; type < 4; type++) {
    if (!m.symOK[type]) continue;
    for (let i = 0; i < m.n; i++) {
      if (!m.structure[i]) continue;
      if (!m.structure[pairIndex(type, i, m.h, m.w)]) {
        m.symOK[type] = 0;
        break;
      }
    }
  }
}

function blocked(m, i) {
  return m.terrain[i] === MOUNTAIN || (m.structure[i] && m.terrain[i] === UNKNOWN);
}
function visibleAt(view, i) {
  return !!view.visible_cells[rowOf(i, m_W(view))][colOf(i, m_W(view))];
}
function m_W(view) { return view.armies[0].length; }
function ownerNow(view, m, i) {
  const r = rowOf(i, m.w), c = colOf(i, m.w);
  return view.visible_cells[r][c] ? view.owners[r][c] : m.owner[i];
}
function exactArmy(view, m, i) {
  const r = rowOf(i, m.w), c = colOf(i, m.w);
  return view.visible_cells[r][c] ? view.armies[r][c] : m.army[i];
}
function estimatedArmy(view, m, i) {
  const r = rowOf(i, m.w), c = colOf(i, m.w);
  if (view.visible_cells[r][c]) return view.armies[r][c];
  let a = m.army[i];
  const owner = m.owner[i];
  const elapsed = Math.max(0, view.timestep - m.seen[i]);
  if (owner >= 0 && owner !== view.player) {
    if (m.terrain[i] === CITY || i === m.enemyGen) a += Math.min(25, Math.floor(elapsed / 4));
    else a += Math.floor(elapsed / 50);
  }
  return a;
}

function bfs(m, start) {
  const dist = m.dist, parent = m.parent, q = m.queue;
  dist.fill(-1); parent.fill(-1);
  let head = 0, tail = 0;
  dist[start] = 0; q[tail++] = start;
  while (head < tail) {
    const cur = q[head++];
    const r = rowOf(cur, m.w), c = colOf(cur, m.w);
    for (let d = 0; d < 4; d++) {
      const nr = r + DIRS[d][0], nc = c + DIRS[d][1];
      if (!inside(nr, nc, m.h, m.w)) continue;
      const ni = idOf(nr, nc, m.w);
      if (dist[ni] >= 0 || blocked(m, ni)) continue;
      dist[ni] = dist[cur] + 1;
      parent[ni] = cur;
      q[tail++] = ni;
    }
  }
  return {dist, parent};
}

function firstStep(parent, start, target) {
  if (start === target) return -1;
  let cur = target;
  for (let guard = 0; guard < 1000; guard++) {
    const p = parent[cur];
    if (p < 0) return -1;
    if (p === start) return cur;
    cur = p;
  }
  return -1;
}

function pathStats(view, m, parent, start, target) {
  const path = [];
  let cur = target;
  for (let guard = 0; guard < 1000 && cur !== start; guard++) {
    path.push(cur);
    cur = parent[cur];
    if (cur < 0) return {steps: 999, cost: 999, gain: 0, valid: false};
  }
  let cost = 0, gain = 0;
  for (let k = path.length - 1; k >= 0; k--) {
    const pos = path[k];
    if (pos === target) continue;
    const owner = ownerNow(view, m, pos);
    if (owner === view.player) {
      gain += Math.max(0, exactArmy(view, m, pos) - 1);
    } else {
      let defense = 0;
      if (owner >= 0 && owner !== view.player) defense = estimatedArmy(view, m, pos);
      else if (m.terrain[pos] === CITY) defense = estimatedArmy(view, m, pos);
      cost += 1 + defense;
    }
  }
  return {steps: path.length, cost, gain, valid: true};
}

function enemyGeneralCandidates(m) {
  if (m.enemyGen >= 0) return [{i: m.enemyGen, exact: true, seen: true}];
  if (m.myGen < 0) return [];
  const set = new Set();
  let any = false;
  for (let type = 0; type < 4; type++) {
    if (!m.symOK[type]) continue;
    any = true;
    set.add(pairIndex(type, m.myGen, m.h, m.w));
  }
  if (!any) for (let type = 0; type < 4; type++) set.add(pairIndex(type, m.myGen, m.h, m.w));
  let out = [...set].map(i => ({i, exact: set.size === 1, seen: false}));
  if (out.length > 1 && m.enemyHintCount) {
    const hr = m.enemyHintX, hc = m.enemyHintY;
    out.sort((a, b) => {
      const da = Math.abs(rowOf(a.i, m.w) - hr) + Math.abs(colOf(a.i, m.w) - hc);
      const db = Math.abs(rowOf(b.i, m.w) - hr) + Math.abs(colOf(b.i, m.w) - hc);
      return da - db;
    });
    out = out.slice(0, 2);
  }
  return out;
}

function adjacentCounts(view, m, i) {
  const r = rowOf(i, m.w), c = colOf(i, m.w);
  let own = 0, unknownStruct = 0, hostileCity = 0, enemy = 0, suppliedOwn = 0, unsuppliedOwn = 0;
  for (const [dr, dc] of DIRS) {
    const nr = r + dr, nc = c + dc;
    if (!inside(nr, nc, m.h, m.w)) continue;
    const ni = idOf(nr, nc, m.w);
    if (view.owned_cells[nr][nc]) {
      own++;
      if (view.supplied_own_cells && view.supplied_own_cells[nr][nc]) suppliedOwn++;
      else unsuppliedOwn++;
    }
    if (m.structure[ni] && m.terrain[ni] === UNKNOWN) unknownStruct++;
    const ow = ownerNow(view, m, ni);
    if (m.terrain[ni] === CITY && ow !== view.player) hostileCity++;
    if (ow >= 0 && ow !== view.player) enemy++;
  }
  return {own, unknownStruct, hostileCity, enemy, suppliedOwn, unsuppliedOwn};
}

function nearestCandidateDistance(i, candidates, w) {
  if (!candidates.length) return 99;
  let best = 99;
  for (const cand of candidates) best = Math.min(best, manhattan(i, cand.i, w));
  return best;
}

function makeTargets(view, m) {
  const targets = [];
  const generals = enemyGeneralCandidates(m);
  const turn = view.timestep;
  for (let i = 0; i < m.n; i++) {
    if (blocked(m, i)) continue;
    if (view.owned_cells[rowOf(i, m.w)][colOf(i, m.w)]) continue;
    const owner = ownerNow(view, m, i);
    const counts = adjacentCounts(view, m, i);
    const city = m.terrain[i] === CITY;
    const vis = !!view.visible_cells[rowOf(i, m.w)][colOf(i, m.w)];
    let type = null, value = 0, defense = 0;
    if (owner >= 0 && owner !== view.player) {
      if (counts.own === 0 && !vis && !city && i !== m.enemyGen) continue;
      type = 'enemy';
      defense = estimatedArmy(view, m, i);
      value = 46 + counts.own * 8 + Math.max(0, 18 - defense) * 0.5;
      value += counts.unsuppliedOwn * 14;
      if (counts.suppliedOwn && counts.unsuppliedOwn) value += 22;
      if (city) value += 90;
      if (i === m.enemyGen) value += 700;
    } else if (city) {
      type = 'city';
      defense = estimatedArmy(view, m, i);
      value = 142 + counts.own * 7 + (turn < 300 ? 18 : 0);
      value += counts.unsuppliedOwn * 8;
    } else {
      if (counts.own === 0) continue;
      type = 'expand';
      value = 28 + counts.own * 7 + counts.unknownStruct * 5 + counts.hostileCity * 5;
      value += counts.unsuppliedOwn * 12;
      if (counts.suppliedOwn && counts.unsuppliedOwn) value += 18;
      value += Math.max(0, 5 - nearestCandidateDistance(i, generals, m.w) * 0.35);
      if (owner === -1) value += 1;
    }
    if (type) targets.push({i, type, value, defense});
  }

  const byIndex = new Map(targets.map(t => [t.i, t]));
  for (const gen of generals) {
    if (gen.i < 0 || blocked(m, gen.i)) continue;
    if (view.owned_cells[rowOf(gen.i, m.w)][colOf(gen.i, m.w)]) continue;
    let target = byIndex.get(gen.i);
    const visible = view.visible_cells[rowOf(gen.i, m.w)][colOf(gen.i, m.w)];
    const defense = estimatedArmy(view, m, gen.i);
    let value;
    if (gen.seen) value = 850;
    else if (gen.exact) value = turn < 250 ? 125 : 320;
    else value = turn < 250 ? 55 : 145;
    if (turn >= 1200) value += 500;
    if (!target) {
      target = {i: gen.i, type: 'general', value, defense};
      targets.push(target);
      byIndex.set(gen.i, target);
    } else {
      target.type = 'general';
      target.value = Math.max(target.value, value);
      target.defense = defense;
    }
    if (visible && ownerNow(view, m, gen.i) !== view.player) target.value += 150;
  }
  return targets;
}

function nearestEnemyDistanceToGeneral(view, m) {
  if (m.myGen < 0) return 99;
  let best = 99;
  for (let i = 0; i < m.n; i++) {
    const owner = ownerNow(view, m, i);
    if (owner >= 0 && owner !== view.player) {
      const age = view.timestep - m.seen[i];
      if (age < 160) best = Math.min(best, manhattan(i, m.myGen, m.w));
    }
  }
  return best;
}

function reserveNeed(view, m) {
  const d = nearestEnemyDistanceToGeneral(view, m);
  const base = view.timestep < 100 ? 2 : view.timestep < 260 ? 7 : 11;
  if (d <= 2) return 34;
  if (d <= 4) return 22;
  if (d <= 7) return Math.max(base, 10);
  return base;
}

function urgentDefense(view, m) {
  const gi = m.myGen;
  if (gi < 0) return null;
  const gr = rowOf(gi, m.w), gc = colOf(gi, m.w);
  const genArmy = view.armies[gr][gc];
  const threats = [];
  for (let r = 0; r < m.h; r++) {
    for (let c = 0; c < m.w; c++) {
      if (!view.opponent_cells[r][c]) continue;
      const i = idOf(r, c, m.w);
      const md = manhattan(i, gi, m.w);
      if (md <= 2) threats.push({i, army: view.armies[r][c], md});
    }
  }
  threats.sort((a, b) => a.md - b.md || b.army - a.army);
  const adjacent = threats.filter(t => t.md === 1);
  if (adjacent.length) {
    for (const threat of adjacent) {
      const tr = rowOf(threat.i, m.w), tc = colOf(threat.i, m.w);
      for (const [dr, dc] of DIRS) {
        const nr = tr + dr, nc = tc + dc;
        if (!inside(nr, nc, m.h, m.w)) continue;
        const ni = idOf(nr, nc, m.w);
        if (!view.owned_cells[nr][nc] || ni === gi) continue;
        if (view.armies[nr][nc] - 1 > threat.army + 1) {
          return [0, nr, nc, directionBetween(ni, threat.i, m.w), 0];
        }
      }
    }
    const worst = adjacent[0];
    if (worst.army - 1 > genArmy - 4 || genArmy < 20) {
      let best = null;
      for (const [dr, dc] of DIRS) {
        const nr = gr + dr, nc = gc + dc;
        if (!inside(nr, nc, m.h, m.w)) continue;
        if (!view.owned_cells[nr][nc] || view.armies[nr][nc] <= 1) continue;
        if (!best || view.armies[nr][nc] > best.army) best = {r: nr, c: nc, army: view.armies[nr][nc]};
      }
      if (best) return [0, best.r, best.c, directionBetween(idOf(best.r, best.c, m.w), gi, m.w), 0];
    }
    if (genArmy - 1 > worst.army + 1) {
      return [0, gr, gc, directionBetween(gi, worst.i, m.w), 0];
    }
  } else if (threats.length && genArmy < 22) {
    let best = null;
    for (const [dr, dc] of DIRS) {
      const nr = gr + dr, nc = gc + dc;
      if (!inside(nr, nc, m.h, m.w)) continue;
      if (!view.owned_cells[nr][nc] || view.armies[nr][nc] <= 1) continue;
      if (!best || view.armies[nr][nc] > best.army) best = {r: nr, c: nc, army: view.armies[nr][nc]};
    }
    if (best && best.army > 5) return [0, best.r, best.c, directionBetween(idOf(best.r, best.c, m.w), gi, m.w), 0];
  }

  // Reinforce an owned city that a visible enemy can plausibly take next turn.
  for (let r = 0; r < m.h; r++) {
    for (let c = 0; c < m.w; c++) {
      if (!view.owned_cells[r][c] || !view.castles[r][c] || view.generals[r][c]) continue;
      const city = idOf(r, c, m.w);
      let danger = 0;
      for (const [dr, dc] of DIRS) {
        const nr = r + dr, nc = c + dc;
        if (!inside(nr, nc, m.h, m.w) || !view.opponent_cells[nr][nc]) continue;
        danger = Math.max(danger, view.armies[nr][nc] - 1);
      }
      if (danger <= 0 || danger <= view.armies[r][c] - 2) continue;
      let best = null;
      for (const [dr, dc] of DIRS) {
        const nr = r + dr, nc = c + dc;
        if (!inside(nr, nc, m.h, m.w)) continue;
        if (!view.owned_cells[nr][nc] || view.armies[nr][nc] <= 1) continue;
        if (!best || view.armies[nr][nc] > best.army) best = {r: nr, c: nc, army: view.armies[nr][nc]};
      }
      if (best) return [0, best.r, best.c, directionBetween(idOf(best.r, best.c, m.w), city, m.w), 0];
    }
  }
  return null;
}

function modeList(view, m, source, army, target, reserve) {
  const out = [];
  const fullSend = army - 1;
  const halfSend = Math.floor(army / 2);
  const halfLeave = army - halfSend;
  const isGeneral = source === m.myGen;
  const decisive = target.type === 'general' && nearestEnemyDistanceToGeneral(view, m) > 8;
  if (!isGeneral || 1 >= reserve || decisive) out.push({split: 0, send: fullSend, leave: 1});
  if (halfSend > 0 && (!isGeneral || halfLeave >= reserve)) out.push({split: 1, send: halfSend, leave: halfLeave});
  if (!out.length && isGeneral && reserve <= 1 && fullSend > 0) out.push({split: 0, send: fullSend, leave: 1});
  return out;
}

function chooseAction(view, m) {
  const emergency = urgentDefense(view, m);
  if (emergency) return emergency;
  const targets = makeTargets(view, m);
  if (!targets.length) return [1, 0, 0, 0, 0];
  if (m.planTarget >= 0) {
    const pr = rowOf(m.planTarget, m.w), pc = colOf(m.planTarget, m.w);
    const planOwner = ownerNow(view, m, m.planTarget);
    const stale = view.timestep - m.planSince > 90;
    const captured = !!view.owned_cells[pr][pc];
    const enemyGone = (m.planType === 'enemy' || m.planType === 'general') && planOwner === view.player;
    if (stale || captured || enemyGone || blocked(m, m.planTarget)) {
      m.planTarget = -1;
      m.planType = '';
    }
  }
  const reserve = reserveNeed(view, m);
  const sources = [];
  for (let r = 0; r < m.h; r++) {
    for (let c = 0; c < m.w; c++) {
      if (!view.owned_cells[r][c]) continue;
      const army = view.armies[r][c];
      if (army <= 1) continue;
      const i = idOf(r, c, m.w);
      let frontier = 0;
      for (const [dr, dc] of DIRS) {
        const nr = r + dr, nc = c + dc;
        if (!inside(nr, nc, m.h, m.w)) continue;
        const ni = idOf(nr, nc, m.w);
        if (!blocked(m, ni) && !view.owned_cells[nr][nc]) frontier++;
      }
      sources.push({i, r, c, army, frontier});
    }
  }
  if (!sources.length) return [1, 0, 0, 0, 0];
  sources.sort((a, b) => (b.army - a.army) || (b.frontier - a.frontier));
  const picked = sources.slice(0, 25);
  const chosen = new Set(picked.map(s => s.i));
  const frontierSources = sources.filter(s => s.frontier && !chosen.has(s.i))
    .sort((a, b) => (b.frontier - a.frontier) || (b.army - a.army));
  for (const s of frontierSources.slice(0, 25)) {
    picked.push(s);
    chosen.add(s.i);
  }
  const useSources = picked;

  let best = null;
  for (const source of useSources) {
    const search = bfs(m, source.i);
    for (const target of targets) {
      const dist = search.dist[target.i];
      if (dist <= 0 || dist > 80) continue;
      const stats = pathStats(view, m, search.parent, source.i, target.i);
      if (!stats.valid) continue;
      const modes = modeList(view, m, source.i, source.army, target, reserve);
      for (const mode of modes) {
        if (mode.send <= 0) continue;
        const arrival = mode.send + stats.gain - stats.cost;
        const need = target.defense;
        const feasible = need > 0 ? arrival > need : arrival > 0;
        if (dist === 1 && need > 0 && !feasible) continue;
        let score = target.value / (dist + 1);
        if (target.type === 'expand') {
          if (dist === 1) score += 9;
          if (!feasible) score *= 0.25;
        } else if (target.type === 'city') {
          if (feasible) score += 18;
          else score *= dist > 9 ? 0.24 : 0.06;
        } else if (target.type === 'enemy') {
          if (feasible) score += 13;
          else score *= dist > 8 ? 0.18 : 0.04;
        } else if (target.type === 'general') {
          if (feasible) score += 34;
          else score *= dist > 10 ? 0.22 : 0.07;
        }
        score += Math.min(7, mode.send * 0.055) + Math.min(14, stats.gain * 0.22);
        if (target.i === m.planTarget) score += target.type === 'expand' ? 6 : 24;
        if (source.frontier && target.type === 'expand' && dist <= 2) score += source.army < 12 ? 5.0 : 3.0;
        if (mode.split && target.type === 'expand') score += 0.7;
        if (mode.split && target.type !== 'expand') score -= 1.5;
        if (source.i === m.myGen && mode.leave < reserve && target.type === 'expand') score -= 10;
        const step = firstStep(search.parent, source.i, target.i);
        if (step < 0) continue;
        const dir = directionBetween(source.i, step, m.w);
        if (dir < 0) continue;
        if (source.i === m.lastTo) {
          if (step === m.lastFrom) score -= 25;
          else if (dir === m.lastDir) score += 4;
          else score += 1.5;
        }
        if (!best || score > best.score) {
          best = {score, r: source.r, c: source.c, dir, split: mode.split,
            target: target.i, targetType: target.type, dist};
        }
      }
    }
  }
  if (best && best.score > 2.2) {
    if (best.targetType !== 'expand' || best.dist > 2) {
      if (m.planTarget !== best.target) m.planSince = view.timestep;
      m.planTarget = best.target;
      m.planType = best.targetType;
    }
    return [0, best.r, best.c, best.dir, best.split];
  }

  // Conservative fallback: take any adjacent open neutral/fog cell that cannot defeat us.
  for (const source of useSources) {
    for (let d = 0; d < 4; d++) {
      const nr = source.r + DIRS[d][0], nc = source.c + DIRS[d][1];
      if (!inside(nr, nc, m.h, m.w)) continue;
      const ni = idOf(nr, nc, m.w);
      if (blocked(m, ni) || view.owned_cells[nr][nc]) continue;
      if (source.i === m.lastTo && ni === m.lastFrom) continue;
      const owner = ownerNow(view, m, ni);
      const defense = owner >= 0 && owner !== view.player ? estimatedArmy(view, m, ni) : (m.terrain[ni] === CITY ? estimatedArmy(view, m, ni) : 0);
      if (source.army - 1 > defense) return [0, source.r, source.c, d, 0];
    }
  }
  return [1, 0, 0, 0, 0];
}

function finishMove(view, m, action) {
  if (action[0] === 0) {
    const r = action[1], c = action[2], d = action[3];
    const from = idOf(r, c, m.w);
    const nr = r + DIRS[d][0], nc = c + DIRS[d][1];
    m.lastFrom = from;
    m.lastTo = inside(nr, nc, m.h, m.w) ? idOf(nr, nc, m.w) : -1;
    m.lastDir = d;
  }
  return action;
}

function act(view) {
  if (!memory || memory.h !== view.armies.length || memory.w !== view.armies[0].length || view.timestep < memory.turn) {
    memory = initMemory(view);
  }
  updateMemory(view, memory);
  const action = chooseAction(view, memory);
  return finishMove(view, memory, action);
}

module.exports = {act, reset};
