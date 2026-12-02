// v8: Near-base brick-break alert (catches m1 base-wing breaches without midfield false alarms),
// stall-anchor repulsion during flankBypass (breaks bullet-spam corridor deadlocks like m1 row 18),
// plus all v6/v7 core combat & stealth modules.

const GRID = 26;
const DIRS = ['up', 'right', 'down', 'left'];
const DD = [[0, -1], [1, 0], [0, 1], [-1, 0]];
const T_EMPTY = 0;
const T_BRICK = 1;
const T_STEEL = 2;
const T_RIVER = 3;
const T_GRASS = 4;
const T_BASE = 5;

let mem = null;

function inBounds(x, y) {
  return x >= 0 && y >= 0 && x < GRID && y < GRID;
}

function tankPassable(map, x, y) {
  if (x < 0 || y < 0 || x + 1 >= GRID || y + 1 >= GRID) return false;
  for (let dy = 0; dy < 2; dy++) {
    for (let dx = 0; dx < 2; dx++) {
      const t = map[y + dy][x + dx];
      if (t !== T_EMPTY && t !== T_GRASS) return false;
    }
  }
  return true;
}

function tankTouchesGrass(map, x, y) {
  for (let dy = 0; dy < 2; dy++) {
    for (let dx = 0; dx < 2; dx++) {
      if (inBounds(x + dx, y + dy) && map[y + dy][x + dx] === T_GRASS) return true;
    }
  }
  return false;
}

function hasNearbyGrass(map, cx, cy, rad) {
  for (let dy = -rad; dy <= rad + 1; dy++) {
    for (let dx = -rad; dx <= rad + 1; dx++) {
      const x = cx + dx;
      const y = cy + dy;
      if (inBounds(x, y) && map[y][x] === T_GRASS) return true;
    }
  }
  return false;
}

function chebyshev(x1, y1, x2, y2) {
  const dx = Math.abs(x1 - x2);
  const dy = Math.abs(y1 - y2);
  return dx > dy ? dx : dy;
}

function tankCellCost(map, x, y, danger0, avoidCenter, avoidRadius, avoidPenalty) {
  if (x < 0 || y < 0 || x + 1 >= GRID || y + 1 >= GRID) return -1;
  let bricks = 0;
  for (let dy = 0; dy < 2; dy++) {
    for (let dx = 0; dx < 2; dx++) {
      const t = map[y + dy][x + dx];
      if (t === T_STEEL || t === T_RIVER || t === T_BASE) return -1;
      if (t === T_BRICK) bricks++;
    }
  }
  let cost = bricks === 0 ? 100 : 100 + bricks * 1100;
  if (bricks === 0) {
    if (!tankPassable(map, x - 1, y) || !tankPassable(map, x + 1, y)) cost += 30;
    if (!tankPassable(map, x, y - 1) || !tankPassable(map, x, y + 1)) cost += 30;
  }
  if (danger0) {
    for (let dy = 0; dy < 2; dy++) {
      for (let dx = 0; dx < 2; dx++) {
        if (danger0[(y + dy) * GRID + (x + dx)]) {
          cost += 1800;
          break;
        }
      }
    }
  }
  if (avoidCenter && chebyshev(x, y, avoidCenter.x, avoidCenter.y) <= avoidRadius) {
    cost += avoidPenalty;
  }
  return cost;
}

function overlapsTank(ax, ay, bx, by) {
  return ax < bx + 2 && ax + 2 > bx && ay < by + 2 && ay + 2 > by;
}

function muzzleCell(x, y, dir) {
  if (dir === 0) return { x, y: y - 1 };
  if (dir === 1) return { x: x + 2, y };
  if (dir === 2) return { x, y: y + 2 };
  return { x: x - 1, y };
}

function analyzeShotLine(map, sx, sy, dir, tx, ty, ownBase) {
  const [dx, dy] = DD[dir];
  const m = muzzleCell(sx, sy, dir);
  let cx = m.x;
  let cy = m.y;
  let bricks = 0;
  let dist = 0;
  while (inBounds(cx, cy)) {
    if (cx >= tx && cx < tx + 2 && cy >= ty && cy < ty + 2) {
      return { hit: true, bricks, dist };
    }
    const t = map[cy][cx];
    if (t === T_STEEL) return null;
    if (t === T_BASE) {
      if (ownBase && cx >= ownBase.x && cx < ownBase.x + 2 && cy >= ownBase.y && cy < ownBase.y + 2) {
        return null;
      }
      return null;
    }
    if (t === T_BRICK) bricks++;
    cx += dx;
    cy += dy;
    dist++;
  }
  return null;
}

function firstObstacleOnLine(map, sx, sy, dir, maxDist, ownBase) {
  const [dx, dy] = DD[dir];
  const m = muzzleCell(sx, sy, dir);
  let cx = m.x;
  let cy = m.y;
  for (let d = 0; d < maxDist && inBounds(cx, cy); d++) {
    const t = map[cy][cx];
    if (t === T_STEEL) return { kind: 'steel', dist: d, x: cx, y: cy };
    if (t === T_BASE) {
      const isOwn = ownBase && cx >= ownBase.x && cx < ownBase.x + 2 && cy >= ownBase.y && cy < ownBase.y + 2;
      return { kind: isOwn ? 'ownBase' : 'enemyBase', dist: d, x: cx, y: cy };
    }
    if (t === T_BRICK) return { kind: 'brick', dist: d, x: cx, y: cy };
    cx += dx;
    cy += dy;
  }
  return { kind: 'none', dist: maxDist };
}

function lineHitsGrassBeforeSteel(map, sx, sy, dir, maxDist, ownBase) {
  const [dx, dy] = DD[dir];
  const m = muzzleCell(sx, sy, dir);
  let cx = m.x;
  let cy = m.y;
  for (let d = 0; d < maxDist && inBounds(cx, cy); d++) {
    const t = map[cy][cx];
    if (t === T_STEEL || t === T_BRICK) return null;
    if (t === T_BASE) {
      if (ownBase && cx >= ownBase.x && cx < ownBase.x + 2 && cy >= ownBase.y && cy < ownBase.y + 2) return null;
      return null;
    }
    if (t === T_GRASS) return { x: cx, y: cy, dist: d };
    cx += dx;
    cy += dy;
  }
  return null;
}

function advanceBulletOnMap(map, b, isSpawnTick) {
  let bx = b.x;
  let by = b.y;
  const [dx, dy] = DD[b.dir];
  if (!inBounds(bx, by)) return null;
  if (isSpawnTick) {
    const t0 = map[by][bx];
    if (t0 === T_STEEL || t0 === T_BRICK || t0 === T_BASE) return null;
  }
  for (let s = 0; s < 3; s++) {
    bx += dx;
    by += dy;
    if (!inBounds(bx, by)) return null;
    const t = map[by][bx];
    if (t === T_STEEL || t === T_BRICK || t === T_BASE) return null;
  }
  return { x: bx, y: by, dir: b.dir };
}

function updateOwnBullets(state) {
  if (!mem.ownBullets.length) return;
  const next = [];
  const allSeen = [...state.radar.bullets, ...(state.baseRadar ? state.baseRadar.bullets : [])];
  for (const b of mem.ownBullets) {
    const moved = advanceBulletOnMap(mem.prevMap || state.map, b, b.justFired);
    if (!moved) continue;
    const inTankRadar = chebyshev(state.self.x, state.self.y, moved.x, moved.y) <= 6;
    const inBaseRadar = state.base.hp > 0 && chebyshev(state.base.x, state.base.y, moved.x, moved.y) <= 5;
    if (inTankRadar || inBaseRadar) {
      const found = allSeen.some(sb => sb.x === moved.x && sb.y === moved.y && sb.dir === moved.dir);
      if (!found) continue;
    }
    const eb = state.enemyBase;
    if (moved.x >= eb.x && moved.x < eb.x + 2 && moved.y >= eb.y && moved.y < eb.y + 2) continue;
    next.push({ x: moved.x, y: moved.y, dir: moved.dir, justFired: false });
  }
  mem.ownBullets = next;
}

function collectEnemyBullets(state) {
  const raw = [];
  const seenKey = new Set();
  const add = (b) => {
    const key = (b.x << 8) | (b.y << 3) | b.dir;
    if (!seenKey.has(key)) {
      seenKey.add(key);
      raw.push(b);
    }
  };
  for (const b of state.radar.bullets) add(b);
  if (state.baseRadar) {
    for (const b of state.baseRadar.bullets) add(b);
  }
  const ownUsed = new Set();
  const enemyBullets = [];
  for (const b of raw) {
    let isOwn = false;
    for (let i = 0; i < mem.ownBullets.length; i++) {
      if (ownUsed.has(i)) continue;
      const ob = mem.ownBullets[i];
      if (ob.x === b.x && ob.y === b.y && ob.dir === b.dir) {
        ownUsed.add(i);
        isOwn = true;
        break;
      }
    }
    if (!isOwn) enemyBullets.push(b);
  }
  return enemyBullets;
}

function detectNearBaseEnemyBrickBreak(state, isSideA) {
  if (!mem.prevMap) return null;
  const map = state.map;
  const prev = mem.prevMap;
  const yStart = isSideA ? 18 : 0;
  const yEnd = isSideA ? GRID : 8;
  for (let y = yStart; y < yEnd; y++) {
    for (let x = 0; x < GRID; x++) {
      if (prev[y][x] === T_BRICK && map[y][x] !== T_BRICK) {
        let byUs = false;
        for (const ob of mem.ownBullets) {
          if (chebyshev(ob.x, ob.y, x, y) <= 4) { byUs = true; break; }
        }
        if (!byUs && mem.lastFiredPos && chebyshev(mem.lastFiredPos.x, mem.lastFiredPos.y, x, y) <= 4 && state.tick - mem.lastFiredTick <= 2) {
          byUs = true;
        }
        if (!byUs) return { x, y };
      }
    }
  }
  return null;
}

function buildDangerCells(map, enemyBullets, foe, foeCanFireNow) {
  const danger = [new Uint8Array(676), new Uint8Array(676), new Uint8Array(676), new Uint8Array(676)];
  const traceBullet = (bx, by, dir, startT, includeStep0AtStart) => {
    const [dx, dy] = DD[dir];
    let x = bx;
    let y = by;
    for (let t = startT; t < 4; t++) {
      if (t > startT || includeStep0AtStart) {
        if (!inBounds(x, y)) break;
        const ter = map[y][x];
        if (ter === T_STEEL || ter === T_BASE) break;
        danger[t][y * GRID + x] = 1;
        if (ter === T_BRICK) break;
      }
      let dead = false;
      for (let s = 0; s < 3; s++) {
        x += dx;
        y += dy;
        if (!inBounds(x, y)) { dead = true; break; }
        const ter = map[y][x];
        if (ter === T_STEEL || ter === T_BASE) { dead = true; break; }
        danger[t][y * GRID + x] = 1;
        if (ter === T_BRICK) { dead = true; break; }
      }
      if (dead) break;
    }
  };

  for (const b of enemyBullets) {
    traceBullet(b.x, b.y, b.dir, 0, true);
  }

  if (foe && foeCanFireNow) {
    const m = muzzleCell(foe.x, foe.y, foe.dir);
    if (inBounds(m.x, m.y)) {
      traceBullet(m.x, m.y, foe.dir, 0, true);
    }
  }
  return danger;
}

function tankSafeAt(dangerArr, tx, ty) {
  for (let dy = 0; dy < 2; dy++) {
    for (let dx = 0; dx < 2; dx++) {
      if (dangerArr[(ty + dy) * GRID + (tx + dx)]) return false;
    }
  }
  return true;
}

function evalMoveSafety(map, me, moveIdx, danger, foe) {
  let nx = me.x;
  let ny = me.y;
  if (moveIdx >= 0) {
    const tx = me.x + DD[moveIdx][0];
    const ty = me.y + DD[moveIdx][1];
    if (tankPassable(map, tx, ty) && (!foe || !overlapsTank(tx, ty, foe.x, foe.y))) {
      nx = tx;
      ny = ty;
    }
  }
  const safe0 = tankSafeAt(danger[0], nx, ny);
  if (!safe0) return { safe0: false, maxDepth: 0, safePaths: 0, nx, ny };

  let maxDepth = 1;
  let safePaths = 0;
  for (let m1 = -1; m1 < 4; m1++) {
    const x1 = m1 >= 0 ? nx + DD[m1][0] : nx;
    const y1 = m1 >= 0 ? ny + DD[m1][1] : ny;
    if (m1 >= 0 && !tankPassable(map, x1, y1)) continue;
    if (!tankSafeAt(danger[1], x1, y1)) continue;
    if (maxDepth < 2) maxDepth = 2;
    for (let m2 = -1; m2 < 4; m2++) {
      const x2 = m2 >= 0 ? x1 + DD[m2][0] : x1;
      const y2 = m2 >= 0 ? y1 + DD[m2][1] : y1;
      if (m2 >= 0 && !tankPassable(map, x2, y2)) continue;
      if (!tankSafeAt(danger[2], x2, y2)) continue;
      if (maxDepth < 3) maxDepth = 3;
      for (let m3 = -1; m3 < 4; m3++) {
        const x3 = m3 >= 0 ? x2 + DD[m3][0] : x2;
        const y3 = m3 >= 0 ? y2 + DD[m3][1] : y2;
        if (m3 >= 0 && !tankPassable(map, x3, y3)) continue;
        if (!tankSafeAt(danger[3], x3, y3)) continue;
        maxDepth = 4;
        safePaths++;
      }
    }
  }
  return { safe0: true, maxDepth, safePaths, nx, ny };
}

function computeDistMap(map, targets, foe, danger0, avoidCenter, avoidRadius, avoidPenalty) {
  const total = GRID * GRID;
  const dist = new Int32Array(total).fill(99999999);
  const heap = [];
  const push = (d, idx) => {
    heap.push([d, idx]);
    let i = heap.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (heap[p][0] <= heap[i][0]) break;
      const tmp = heap[p]; heap[p] = heap[i]; heap[i] = tmp;
      i = p;
    }
  };
  const pop = () => {
    const top = heap[0];
    const last = heap.pop();
    if (heap.length > 0) {
      heap[0] = last;
      let i = 0;
      const n = heap.length;
      while (true) {
        let s = i;
        const l = 2 * i + 1;
        const r = 2 * i + 2;
        if (l < n && heap[l][0] < heap[s][0]) s = l;
        if (r < n && heap[r][0] < heap[s][0]) s = r;
        if (s === i) break;
        const tmp = heap[i]; heap[i] = heap[s]; heap[s] = tmp;
        i = s;
      }
    }
    return top;
  };

  for (const t of targets) {
    if (tankCellCost(map, t.x, t.y, null, null, 0, 0) < 0) continue;
    const idx = t.y * GRID + t.x;
    const baseCost = (t.cost || 0) * 100;
    if (baseCost < dist[idx]) {
      dist[idx] = baseCost;
      push(baseCost, idx);
    }
  }

  while (heap.length > 0) {
    const [d, idx] = pop();
    if (d > dist[idx]) continue;
    const x = idx % GRID;
    const y = (idx / GRID) | 0;
    const stepCost = tankCellCost(map, x, y, danger0, avoidCenter, avoidRadius, avoidPenalty);
    if (stepCost < 0) continue;
    for (let dir = 0; dir < 4; dir++) {
      const px = x - DD[dir][0];
      const py = y - DD[dir][1];
      if (tankCellCost(map, px, py, null, null, 0, 0) < 0) continue;
      if (foe && overlapsTank(px, py, foe.x, foe.y)) continue;
      const nd = d + stepCost;
      const pidx = py * GRID + px;
      if (nd < dist[pidx]) {
        dist[pidx] = nd;
        push(nd, pidx);
      }
    }
  }
  return dist;
}

function cellOpenness(map, x, y) {
  let horiz = 0;
  let vert = 0;
  if (tankPassable(map, x - 1, y)) horiz++;
  if (tankPassable(map, x + 1, y)) horiz++;
  if (tankPassable(map, x, y - 1)) vert++;
  if (tankPassable(map, x, y + 1)) vert++;
  return { horiz, vert };
}

function combatOffsetBonus(map, nx, ny, fx, fy, ownBase, foeCanFire, myCooldown, urgentDefend) {
  let bonus = 0;
  const dist = chebyshev(nx, ny, fx, fy);

  if (myCooldown >= 3 && foeCanFire && dist <= 3 && !urgentDefend) {
    bonus -= (4 - dist) * 28;
  }

  if (nx === fx || nx === fx + 1) {
    const dir = fy < ny ? 0 : 2;
    const shot = analyzeShotLine(map, nx, ny, dir, fx, fy, ownBase);
    if (shot && shot.bricks === 0) {
      if (nx === fx + 1) bonus += 34;
      else bonus += foeCanFire ? -12 : 14;
    }
  }
  if (ny === fy || ny === fy + 1) {
    const dir = fx < nx ? 3 : 1;
    const shot = analyzeShotLine(map, nx, ny, dir, fx, fy, ownBase);
    if (shot && shot.bricks === 0) {
      if (ny === fy + 1) bonus += 34;
      else bonus += foeCanFire ? -12 : 14;
    }
  }
  if (!urgentDefend) {
    if (nx === fx - 1) {
      const foeDir = ny > fy ? 2 : 0;
      const foeShot = analyzeShotLine(map, fx, fy, foeDir, nx, ny, null);
      if (foeShot && foeShot.bricks === 0) bonus -= 18;
    }
    if (ny === fy - 1) {
      const foeDir = nx > fx ? 1 : 3;
      const foeShot = analyzeShotLine(map, fx, fy, foeDir, nx, ny, null);
      if (foeShot && foeShot.bricks === 0) bonus -= 18;
    }
  }
  if (foeCanFire && dist <= 4 && !urgentDefend) {
    const open = cellOpenness(map, nx, ny);
    if ((nx === fx || nx === fx - 1) && open.horiz === 0) bonus -= 32;
    if ((ny === fy || ny === fy - 1) && open.vert === 0) bonus -= 32;
  }
  return bonus;
}

function addSiegeTargets(targets, isSideA, spawnNear, preferSideWing) {
  if (isSideA) {
    if (!spawnNear) {
      targets.push({ x: 13, y: 2, cost: preferSideWing ? 5 : 0 },
        { x: 12, y: 2, cost: preferSideWing ? 6 : 1 },
        { x: 13, y: 3, cost: preferSideWing ? 7 : 2 },
        { x: 12, y: 3, cost: preferSideWing ? 8 : 3 });
    }
    const wingCost = (spawnNear || preferSideWing) ? 0 : 4;
    targets.push({ x: 10, y: 0, cost: wingCost }, { x: 10, y: 1, cost: wingCost + 1 },
      { x: 14, y: 0, cost: wingCost }, { x: 14, y: 1, cost: wingCost + 1 });
    if (spawnNear) {
      targets.push({ x: 10, y: 3, cost: 2 }, { x: 14, y: 3, cost: 2 });
    }
  } else {
    if (!spawnNear) {
      targets.push({ x: 13, y: 22, cost: preferSideWing ? 5 : 0 },
        { x: 12, y: 22, cost: preferSideWing ? 6 : 1 },
        { x: 13, y: 21, cost: preferSideWing ? 7 : 2 },
        { x: 12, y: 21, cost: preferSideWing ? 8 : 3 });
    }
    const wingCost = (spawnNear || preferSideWing) ? 0 : 4;
    targets.push({ x: 10, y: 24, cost: wingCost }, { x: 10, y: 25, cost: wingCost + 1 },
      { x: 14, y: 24, cost: wingCost }, { x: 14, y: 25, cost: wingCost + 1 });
    if (spawnNear) {
      targets.push({ x: 10, y: 21, cost: 2 }, { x: 14, y: 21, cost: 2 });
    }
  }
}

function decide(state) {
  const tick = state.tick;
  if (!mem || tick === 0 || tick < mem.tick) {
    mem = {
      tick: -1,
      ownBullets: [],
      prevMap: null,
      lastFoe: null,
      lastFoeTick: -999,
      lastFoeGrass: false,
      prevEnemyLives: state.enemy.lives,
      prevEnemyBaseHp: state.enemyBase.hp,
      lastFiredTick: -99,
      lastFiredPos: null,
      foeCooldownEndTick: -1,
      prevEnemyBullets: [],
      stallAnchor: null,
      stallTicks: 0,
      flankBypassUntil: -1,
      bypassAnchor: null,
      lastSelfPos: null,
      lastMoveIdx: -1,
      bumpGhost: null,
      bumpGhostTick: -999,
      nearBaseBreak: null,
      nearBaseBreakTick: -999,
    };
  }
  mem.tick = tick;
  const me = state.self;
  const map = state.map;
  const isSideA = state.base.y > 13;

  const progressEvent = state.enemy.lives < mem.prevEnemyLives || state.enemyBase.hp < mem.prevEnemyBaseHp;
  if (state.enemy.lives < mem.prevEnemyLives || state.enemy.respawnTicks > 0) {
    mem.lastFoe = null;
    mem.lastFoeGrass = false;
    mem.foeCooldownEndTick = -1;
    mem.flankBypassUntil = -1;
    mem.bypassAnchor = null;
    mem.bumpGhost = null;
    mem.nearBaseBreak = null;
  }
  mem.prevEnemyLives = state.enemy.lives;
  mem.prevEnemyBaseHp = state.enemyBase.hp;

  updateOwnBullets(state);
  const nearBreak = detectNearBaseEnemyBrickBreak(state, isSideA);
  if (nearBreak) {
    mem.nearBaseBreak = { x: Math.max(0, Math.min(24, nearBreak.x)), y: Math.max(0, Math.min(24, nearBreak.y)) };
    mem.nearBaseBreakTick = tick;
  }
  mem.prevMap = map.map(r => r.slice());

  if (me.respawnTicks > 0) {
    mem.stallTicks = 0;
    mem.lastSelfPos = null;
    mem.lastMoveIdx = -1;
    return { move: 'stay', fire: false, intent: 'hold' };
  }

  let foe = state.radar.tanks[0] || (state.baseRadar && state.baseRadar.tanks[0]) || null;

  if (!foe && mem.lastSelfPos && mem.lastMoveIdx >= 0 &&
      mem.lastSelfPos.x === me.x && mem.lastSelfPos.y === me.y) {
    const tx = me.x + DD[mem.lastMoveIdx][0];
    const ty = me.y + DD[mem.lastMoveIdx][1];
    if (tankPassable(map, tx, ty)) {
      const gx = Math.max(0, Math.min(24, me.x + DD[mem.lastMoveIdx][0] * 2));
      const gy = Math.max(0, Math.min(24, me.y + DD[mem.lastMoveIdx][1] * 2));
      mem.bumpGhost = { x: gx, y: gy, dir: mem.lastMoveIdx ^ 2 };
      mem.bumpGhostTick = tick;
      mem.lastFoe = { x: gx, y: gy, dir: mem.lastMoveIdx ^ 2 };
      mem.lastFoeTick = tick;
      mem.lastFoeGrass = true;
    }
  }

  if (foe) {
    mem.lastFoe = { x: foe.x, y: foe.y, dir: foe.dir };
    mem.lastFoeTick = tick;
    mem.lastFoeGrass = hasNearbyGrass(map, foe.x, foe.y, 1);
    mem.bumpGhost = null;
    mem.nearBaseBreak = null;
  } else if (mem.lastFoe) {
    const age = tick - mem.lastFoeTick;
    if (!mem.lastFoeGrass && age >= 4 && chebyshev(me.x, me.y, mem.lastFoe.x, mem.lastFoe.y) <= 5) {
      mem.lastFoe = null;
    }
  }

  let ghostFoe = null;
  if (!foe && state.enemy.respawnTicks === 0) {
    if (mem.bumpGhost && tick - mem.bumpGhostTick <= 8) {
      ghostFoe = mem.bumpGhost;
    } else if (mem.lastFoe && mem.lastFoeGrass && tick - mem.lastFoeTick <= 20 &&
               chebyshev(me.x, me.y, mem.lastFoe.x, mem.lastFoe.y) <= 7) {
      ghostFoe = mem.lastFoe;
    }
  }

  const enemyBullets = collectEnemyBullets(state);
  if (foe && enemyBullets.length > 0) {
    for (const eb of enemyBullets) {
      const m = muzzleCell(foe.x, foe.y, foe.dir);
      if (chebyshev(eb.x, eb.y, m.x, m.y) <= 5) {
        const wasKnown = mem.prevEnemyBullets.some(pb =>
          pb.dir === eb.dir && pb.x + DD[pb.dir][0] * 3 === eb.x && pb.y + DD[pb.dir][1] * 3 === eb.y);
        if (!wasKnown) {
          mem.foeCooldownEndTick = Math.max(mem.foeCooldownEndTick, tick + 7);
        }
      }
    }
  }
  mem.prevEnemyBullets = enemyBullets.map(b => ({ x: b.x, y: b.y, dir: b.dir }));

  const foeCanFireNow = !!foe && enemyBullets.length === 0 && tick >= mem.foeCooldownEndTick;
  const danger = buildDangerCells(map, enemyBullets, foe, foeCanFireNow);

  const enemyBase = state.enemyBase;
  const ownBase = state.base;
  const baseHitRecent = ownBase.lastHitTick >= 0 && (tick - ownBase.lastHitTick <= 25);
  const nearBreakThreat = mem.nearBaseBreak && state.enemy.respawnTicks === 0 && (tick - mem.nearBaseBreakTick <= 22);
  const baseThreat = ownBase.alert || (state.baseRadar && state.baseRadar.tanks.length > 0) || baseHitRecent;
  const foeNearMyBase = foe && chebyshev(foe.x, foe.y, ownBase.x, ownBase.y) <= 7;
  const foeInMyHalf = foe && (isSideA ? foe.y >= 14 : foe.y <= 11);
  const recentHalfThreat = mem.lastFoe && state.enemy.respawnTicks === 0 &&
    (tick - mem.lastFoeTick < 28) && (isSideA ? mem.lastFoe.y >= 15 : mem.lastFoe.y <= 10);

  const spawnNear = state.enemy.respawnTicks > 0 && state.enemy.respawnTicks <= 7;

  if (progressEvent || baseThreat || !mem.stallAnchor || chebyshev(me.x, me.y, mem.stallAnchor.x, mem.stallAnchor.y) > 4) {
    mem.stallAnchor = { x: me.x, y: me.y };
    mem.stallTicks = 0;
  } else {
    mem.stallTicks++;
    if (mem.stallTicks >= 40) {
      mem.flankBypassUntil = tick + 45;
      mem.bypassAnchor = { x: mem.stallAnchor.x, y: mem.stallAnchor.y };
      mem.stallTicks = 0;
    }
  }

  const bypassing = tick < mem.flankBypassUntil;
  let intent = 'siege';
  const targets = [];

  const activeTgt = foe || ghostFoe;
  const distToActiveTgt = activeTgt ? chebyshev(me.x, me.y, activeTgt.x, activeTgt.y) : 99;
  const pursueAllowed = activeTgt && (foe ? foe.invincibleTicks <= 3 : true) && distToActiveTgt <= 8 && !bypassing;

  const defenderOnRow3 = mem.lastFoe && state.enemy.respawnTicks === 0 && (tick - mem.lastFoeTick < 35) &&
    (isSideA ? (mem.lastFoe.y <= 4 && mem.lastFoe.x !== 12 && mem.lastFoe.x !== 13)
             : (mem.lastFoe.y >= 20 && mem.lastFoe.x !== 12 && mem.lastFoe.x !== 13));

  let avoidCenter = null;
  let avoidRadius = 0;
  let avoidPenalty = 0;

  if (baseThreat || foeNearMyBase || nearBreakThreat || (!bypassing && (foeInMyHalf || recentHalfThreat))) {
    intent = 'defend';
    const tgt = foe || mem.lastFoe || mem.nearBaseBreak;
    if (tgt) {
      for (const ox of [1, 0]) {
        for (let d = 2; d <= 10; d++) {
          for (const sgn of [-1, 1]) {
            const tx = tgt.x + ox;
            const ty = tgt.y + sgn * d;
            if (tankPassable(map, tx, ty)) {
              const dir = sgn > 0 ? 0 : 2;
              if (analyzeShotLine(map, tx, ty, dir, tgt.x, tgt.y, ownBase)) {
                const borderCost = (tx === 0 || tx === 24) ? 3 : 0;
                targets.push({ x: tx, y: ty, cost: (ox === 1 ? 0 : 3) + Math.floor(d / 3) + borderCost });
              }
            }
          }
        }
      }
      for (const oy of [1, 0]) {
        for (let d = 2; d <= 10; d++) {
          for (const sgn of [-1, 1]) {
            const tx = tgt.x + sgn * d;
            const ty = tgt.y + oy;
            if (tankPassable(map, tx, ty)) {
              const dir = sgn > 0 ? 3 : 1;
              if (analyzeShotLine(map, tx, ty, dir, tgt.x, tgt.y, ownBase)) {
                const borderCost = (ty === 0 || ty === 24) ? 3 : 0;
                targets.push({ x: tx, y: ty, cost: (oy === 1 ? 0 : 3) + Math.floor(d / 3) + borderCost });
              }
            }
          }
        }
      }
    }
    if (targets.length === 0) {
      targets.push({ x: ownBase.x, y: isSideA ? ownBase.y - 3 : ownBase.y + 3, cost: 0 });
    }
  } else if (pursueAllowed) {
    intent = 'pursue';
    for (const ox of [1, 0]) {
      for (let d = 2; d <= 9; d++) {
        for (const sgn of [-1, 1]) {
          const tx = activeTgt.x + ox;
          const ty = activeTgt.y + sgn * d;
          if (tankPassable(map, tx, ty)) {
            const dir = sgn > 0 ? 0 : 2;
            const shot = analyzeShotLine(map, tx, ty, dir, activeTgt.x, activeTgt.y, ownBase);
            if (shot && shot.bricks === 0) {
              const borderCost = (tx === 0 || tx === 24) ? 3 : 0;
              targets.push({ x: tx, y: ty, cost: (ox === 1 ? 0 : 6) + Math.floor(d / 2) + borderCost });
            }
          }
        }
      }
    }
    for (const oy of [1, 0]) {
      for (let d = 2; d <= 9; d++) {
        for (const sgn of [-1, 1]) {
          const tx = activeTgt.x + sgn * d;
          const ty = activeTgt.y + oy;
          if (tankPassable(map, tx, ty)) {
            const dir = sgn > 0 ? 3 : 1;
            const shot = analyzeShotLine(map, tx, ty, dir, activeTgt.x, activeTgt.y, ownBase);
            if (shot && shot.bricks === 0) {
              const borderCost = (ty === 0 || ty === 24) ? 3 : 0;
              targets.push({ x: tx, y: ty, cost: (oy === 1 ? 0 : 6) + Math.floor(d / 2) + borderCost });
            }
          }
        }
      }
    }
    const testDist = targets.length > 0 ? computeDistMap(map, targets, foe, danger[0], null, 0, 0)[me.y * GRID + me.x] / 100 : 999999;
    if (testDist > 13 && !ghostFoe) {
      targets.length = 0;
      intent = 'siege';
      addSiegeTargets(targets, isSideA, spawnNear, defenderOnRow3);
      if (mem.lastFoe && state.enemy.respawnTicks === 0 && tick - mem.lastFoeTick < 40) {
        avoidCenter = mem.lastFoe;
        avoidRadius = 5;
        avoidPenalty = 1600;
      }
    } else if (targets.length === 0) {
      targets.push({ x: activeTgt.x, y: activeTgt.y, cost: 0 });
    }
  } else {
    intent = 'siege';
    addSiegeTargets(targets, isSideA, spawnNear, defenderOnRow3);
    const distToEnemyBase = chebyshev(me.x, me.y, enemyBase.x, enemyBase.y);
    if (distToEnemyBase > 6) {
      if (bypassing && mem.bypassAnchor) {
        avoidCenter = mem.bypassAnchor;
        avoidRadius = 4;
        avoidPenalty = 2400;
      } else if (mem.lastFoe && state.enemy.respawnTicks === 0 && tick - mem.lastFoeTick < 45) {
        avoidCenter = mem.lastFoe;
        avoidRadius = 4;
        avoidPenalty = 1200;
      }
    }
  }

  const distMap = computeDistMap(map, targets, foe, danger[0], avoidCenter, avoidRadius, avoidPenalty);
  const canFireNow = me.fireCooldown === 0 && mem.ownBullets.length === 0;

  const checkFireDesire = (allowLoseInvincible, allowIntercept) => {
    if (!canFireNow) return false;
    if (me.invincibleTicks > 0 && !allowLoseInvincible) return false;

    if (foe) {
      const hitFoe = analyzeShotLine(map, me.x, me.y, me.dir, foe.x, foe.y, ownBase);
      if (hitFoe && hitFoe.bricks === 0 && foe.invincibleTicks <= Math.floor(hitFoe.dist / 3)) return true;
    }
    if (ghostFoe) {
      const hitGhost = analyzeShotLine(map, me.x, me.y, me.dir, ghostFoe.x, ghostFoe.y, ownBase);
      if (hitGhost && hitGhost.bricks === 0 && hitGhost.dist <= 7) return true;
      const gHit = lineHitsGrassBeforeSteel(map, me.x, me.y, me.dir, 6, ownBase);
      if (gHit && chebyshev(gHit.x, gHit.y, ghostFoe.x, ghostFoe.y) <= 2) return true;
    }
    const hitBase = analyzeShotLine(map, me.x, me.y, me.dir, enemyBase.x, enemyBase.y, ownBase);
    if (hitBase && hitBase.bricks === 0) {
      const flightTicks = Math.floor(hitBase.dist / 3);
      if (enemyBase.shieldTicks <= flightTicks + 1) return true;
    }
    const obs = firstObstacleOnLine(map, me.x, me.y, me.dir, 3, ownBase);
    if (obs.kind === 'brick' && obs.dist <= 2) {
      const tx = me.x + DD[me.dir][0];
      const ty = me.y + DD[me.dir][1];
      if (inBounds(tx, ty) && tankCellCost(map, tx, ty, null, null, 0, 0) > 0 && distMap[ty * GRID + tx] < distMap[me.y * GRID + me.x]) {
        return true;
      }
    }
    if (!foe && !ghostFoe && me.invincibleTicks === 0 && state.enemy.respawnTicks === 0 &&
        chebyshev(me.x, me.y, ownBase.x, ownBase.y) >= 6) {
      const grassAhead = lineHitsGrassBeforeSteel(map, me.x, me.y, me.dir, 5, ownBase);
      if (grassAhead && grassAhead.dist >= 0) return true;
    }
    if (allowIntercept) {
      const m = muzzleCell(me.x, me.y, me.dir);
      for (const eb of enemyBullets) {
        if (eb.dir === (me.dir ^ 2)) {
          if ((me.dir === 0 && eb.x === m.x && eb.y <= m.y) ||
              (me.dir === 2 && eb.x === m.x && eb.y >= m.y) ||
              (me.dir === 1 && eb.y === m.y && eb.x >= m.x) ||
              (me.dir === 3 && eb.y === m.y && eb.x <= m.x)) {
            return true;
          }
        }
      }
    }
    return false;
  };

  let bestMoveIdx = -1;
  let bestScore = -1e9;

  for (let m = -1; m < 4; m++) {
    const safety = evalMoveSafety(map, me, m, danger, foe);
    const { nx, ny } = safety;
    const isActuallyMoving = m >= 0 && (nx !== me.x || ny !== me.y);
    let score = 0;

    if (!safety.safe0) {
      if (me.invincibleTicks > 0) score -= 400;
      else score -= 1000000;
    } else {
      score += safety.maxDepth * 2500 + safety.safePaths * 0.1;
    }

    const d = distMap[ny * GRID + nx] / 100;
    score -= d * 40;

    if (tankTouchesGrass(map, nx, ny) && !baseThreat) {
      score += 4;
    }

    if (foe && foe.invincibleTicks <= 2) {
      score += combatOffsetBonus(map, nx, ny, foe.x, foe.y, ownBase, foeCanFireNow, me.fireCooldown, baseThreat);
    } else if (foe && foe.invincibleTicks > 2) {
      const distToFoe = chebyshev(nx, ny, foe.x, foe.y);
      if (distToFoe <= 3) score -= (4 - distToFoe) * 40;
    } else if (ghostFoe) {
      const distToGhost = chebyshev(nx, ny, ghostFoe.x, ghostFoe.y);
      if (distToGhost <= 2) score -= 24;
      else score += combatOffsetBonus(map, nx, ny, ghostFoe.x, ghostFoe.y, ownBase, true, me.fireCooldown, baseThreat) * 0.5;
    }

    if (foe) {
      const open = cellOpenness(map, nx, ny);
      if (open.horiz === 0 || open.vert === 0) {
        if ((open.horiz === 0 && Math.abs(nx - foe.x) <= 1) || (open.vert === 0 && Math.abs(ny - foe.y) <= 1)) {
          score -= 28;
        }
      }
    }

    const newDir = m >= 0 ? m : me.dir;
    if (foe) {
      const shotAfter = analyzeShotLine(map, nx, ny, newDir, foe.x, foe.y, ownBase);
      if (shotAfter && shotAfter.bricks === 0 && foe.invincibleTicks <= Math.floor(shotAfter.dist / 3) + 1) {
        const atPlusOne = (nx === foe.x + 1 && (newDir === 0 || newDir === 2)) ||
                          (ny === foe.y + 1 && (newDir === 1 || newDir === 3));
        score += atPlusOne ? 28 : (foeCanFireNow ? 6 : 16);
      }
    } else if (ghostFoe) {
      const gShot = analyzeShotLine(map, nx, ny, newDir, ghostFoe.x, ghostFoe.y, ownBase);
      if (gShot && gShot.bricks === 0) score += 24;
    }

    const baseShotAfter = analyzeShotLine(map, nx, ny, newDir, enemyBase.x, enemyBase.y, ownBase);
    if (baseShotAfter && baseShotAfter.bricks === 0) score += 45;

    if (m >= 0 && !isActuallyMoving) {
      const tx = me.x + DD[m][0];
      const ty = me.y + DD[m][1];
      if (inBounds(tx, ty) && tankCellCost(map, tx, ty, null, null, 0, 0) > 0 && distMap[ty * GRID + tx] + 400 < distMap[me.y * GRID + me.x]) {
        const mc = muzzleCell(me.x, me.y, m);
        if (inBounds(mc.x, mc.y) && map[mc.y][mc.x] === T_BRICK) {
          score += 45;
        }
      } else {
        const aimsUseful = (foe && analyzeShotLine(map, nx, ny, newDir, foe.x, foe.y, ownBase)) ||
          (ghostFoe && analyzeShotLine(map, nx, ny, newDir, ghostFoe.x, ghostFoe.y, ownBase)) ||
          analyzeShotLine(map, nx, ny, newDir, enemyBase.x, enemyBase.y, ownBase);
        if (!aimsUseful) score -= 5;
      }
    }

    if (isActuallyMoving) score += 0.2;

    if (score > bestScore) {
      bestScore = score;
      bestMoveIdx = m;
    }
  }

  const bestSafety = evalMoveSafety(map, me, bestMoveIdx, danger, foe);
  const canIntercept = !bestSafety.safe0 && me.invincibleTicks <= 0;
  let lethalBase = false;
  if (canFireNow && enemyBase.hp === 1 && enemyBase.shieldTicks <= 1) {
    const hb = analyzeShotLine(map, me.x, me.y, me.dir, enemyBase.x, enemyBase.y, ownBase);
    if (hb && hb.bricks === 0 && hb.dist <= 3) lethalBase = true;
  }
  const wantsFire = lethalBase || checkFireDesire(bestSafety.safe0, canIntercept);

  if (bestMoveIdx >= 0 && !bestSafety.safe0 && me.invincibleTicks <= 0) {
    intent = 'retreat';
  }

  const moveStr = bestMoveIdx < 0 ? 'stay' : DIRS[bestMoveIdx];
  mem.lastSelfPos = { x: me.x, y: me.y };
  mem.lastMoveIdx = bestMoveIdx;

  if (wantsFire && canFireNow) {
    const m = muzzleCell(me.x, me.y, me.dir);
    mem.ownBullets.push({ x: m.x, y: m.y, dir: me.dir, justFired: true });
    mem.lastFiredTick = tick;
    mem.lastFiredPos = { x: m.x, y: m.y };
  }

  return { move: moveStr, fire: wantsFire, intent };
}
