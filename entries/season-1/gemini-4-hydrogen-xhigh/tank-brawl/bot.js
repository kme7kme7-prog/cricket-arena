'use strict';

// Classic Tank Brawl Bot (v14 - High-accuracy stealth fire discipline (hit.dist<=3..4), aggressive supply, agile weaving)
const GRID = 26;
const DIRS = ['up', 'right', 'down', 'left'];
const DD = [[0, -1], [1, 0], [0, 1], [-1, 0]];

const T_EMPTY = 0;
const T_BRICK = 1;
const T_STEEL = 2;
const T_WATER = 3;
const T_GRASS = 4;

let mem = null;

function inBounds(x, y) {
  return x >= 0 && x < GRID && y >= 0 && y < GRID;
}

function insideZone(x, y, zone) {
  return x >= zone.min && y >= zone.min && x + 1 <= zone.max && y + 1 <= zone.max;
}

function zoneMarginDist(x, y, zone) {
  return Math.max(0, zone.min - x, x + 1 - zone.max, zone.min - y, y + 1 - zone.max);
}

function onZoneRim(x, y, zone) {
  return x === zone.min || x + 1 === zone.max || y === zone.min || y + 1 === zone.max;
}

function tankPassable(map, x, y) {
  if (x < 0 || x + 1 >= GRID || y < 0 || y + 1 >= GRID) return false;
  for (let dy = 0; dy < 2; dy++) {
    const row = map[y + dy];
    for (let dx = 0; dx < 2; dx++) {
      const t = row[x + dx];
      if (t === T_STEEL || t === T_WATER || t === T_BRICK) return false;
    }
  }
  return true;
}

function tankTouchesGrass(map, x, y) {
  if (x < 0 || x + 1 >= GRID || y < 0 || y + 1 >= GRID) return false;
  return map[y][x] === T_GRASS || map[y][x + 1] === T_GRASS ||
    map[y + 1][x] === T_GRASS || map[y + 1][x + 1] === T_GRASS;
}

function overlapsTank(ax, ay, bx, by) {
  return Math.abs(ax - bx) < 2 && Math.abs(ay - by) < 2;
}

function chebyshev(x1, y1, x2, y2) {
  return Math.max(Math.abs(x1 - x2), Math.abs(y1 - y2));
}

function muzzleCell(x, y, dir) {
  if (dir === 0) return { x, y: y - 1 };
  if (dir === 1) return { x: x + 2, y };
  if (dir === 2) return { x, y: y + 2 };
  return { x: x - 1, y };
}

function tankCellCost(map, x, y, zone, danger0, fromZoneOut) {
  if (x < 0 || x + 1 >= GRID || y < 0 || y + 1 >= GRID) return -1;
  let bricks = 0;
  for (let dy = 0; dy < 2; dy++) {
    const row = map[y + dy];
    for (let dx = 0; dx < 2; dx++) {
      const t = row[x + dx];
      if (t === T_STEEL || t === T_WATER) return -1;
      if (t === T_BRICK) bricks++;
    }
  }
  let cost = bricks === 0 ? 100 : (bricks === 1 ? 350 : 100 + bricks * 550);
  if (bricks === 0) {
    if (!tankPassable(map, x - 1, y) || !tankPassable(map, x + 1, y)) cost += 20;
    if (!tankPassable(map, x, y - 1) || !tankPassable(map, x, y + 1)) cost += 20;
  }
  if (zone && !insideZone(x, y, zone)) {
    cost += fromZoneOut ? 140 : 2500;
  }
  if (danger0) {
    for (let dy = 0; dy < 2; dy++) {
      for (let dx = 0; dx < 2; dx++) {
        if (danger0[(y + dy) * GRID + (x + dx)]) {
          cost += 1600;
          break;
        }
      }
    }
  }
  return cost;
}

function analyzeShotLine(map, sx, sy, dir, tx, ty, enemies, targetId) {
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
    if (t === T_BRICK) bricks++;
    if (enemies) {
      for (const e of enemies) {
        if (e.id === targetId) continue;
        if (cx >= e.x && cx < e.x + 2 && cy >= e.y && cy < e.y + 2) {
          const ft = Math.floor(dist / 3);
          if (bricks === 0 && e.invincibleTicks <= ft && e.hurtTicks <= ft + 1) {
            return { hit: true, bricks: 0, dist, altId: e.id };
          }
          return null;
        }
      }
    }
    cx += dx;
    cy += dy;
    dist++;
  }
  return null;
}

function firstObstacleOnLine(map, sx, sy, dir, maxDist) {
  const [dx, dy] = DD[dir];
  const m = muzzleCell(sx, sy, dir);
  let cx = m.x;
  let cy = m.y;
  for (let d = 0; d < maxDist && inBounds(cx, cy); d++) {
    const t = map[cy][cx];
    if (t === T_STEEL) return { kind: 'steel', dist: d, x: cx, y: cy };
    if (t === T_BRICK) return { kind: 'brick', dist: d, x: cx, y: cy };
    cx += dx;
    cy += dy;
  }
  return { kind: 'none', dist: maxDist };
}

function enemySidePinned(map, me, e, shotDir) {
  const horizShot = shotDir === 1 || shotDir === 3;
  const lineCoord = horizShot ? muzzleCell(me.x, me.y, shotDir).y : muzzleCell(me.x, me.y, shotDir).x;
  const perpMoves = horizShot ? [0, 2] : [1, 3];
  for (const pm of perpMoves) {
    const nx = e.x + DD[pm][0];
    const ny = e.y + DD[pm][1];
    if (!tankPassable(map, nx, ny)) continue;
    if (horizShot) {
      if (lineCoord < ny || lineCoord > ny + 1) return false;
    } else {
      if (lineCoord < nx || lineCoord > nx + 1) return false;
    }
  }
  return true;
}

function advanceBulletOnMap(map, b, isSpawnTick) {
  let bx = b.x;
  let by = b.y;
  const [dx, dy] = DD[b.dir];
  if (!inBounds(bx, by)) return null;
  if (isSpawnTick) {
    const t0 = map[by][bx];
    if (t0 === T_STEEL || t0 === T_BRICK) return null;
  }
  for (let s = 0; s < 3; s++) {
    bx += dx;
    by += dy;
    if (!inBounds(bx, by)) return null;
    const t = map[by][bx];
    if (t === T_STEEL || t === T_BRICK) return null;
  }
  return { x: bx, y: by, dir: b.dir };
}

function updateOwnBullets(state) {
  if (!mem.ownBullets.length) return;
  const next = [];
  const seen = state.radar.bullets || [];
  for (const b of mem.ownBullets) {
    const moved = advanceBulletOnMap(mem.prevMap || state.map, b, b.justFired);
    if (!moved) continue;
    const inRadar = chebyshev(state.self.x, state.self.y, moved.x, moved.y) <= 6;
    if (inRadar) {
      const found = seen.some(sb => sb.x === moved.x && sb.y === moved.y && sb.dir === moved.dir);
      if (!found) continue;
    }
    if (state.tick - b.firedTick > 9) continue;
    next.push({ x: moved.x, y: moved.y, dir: moved.dir, justFired: false, firedTick: b.firedTick });
  }
  mem.ownBullets = next;
}

function collectEnemyBullets(state) {
  const raw = state.radar.bullets || [];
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

function buildDangerCells(map, enemyBullets, enemies, stealthGhosts, meHp, tick) {
  const danger = [new Uint8Array(676), new Uint8Array(676), new Uint8Array(676), new Uint8Array(676)];
  const soft0 = new Uint16Array(676);
  const traceBullet = (bx, by, dir, startT, includeStep0AtStart) => {
    const [dx, dy] = DD[dir];
    let x = bx;
    let y = by;
    for (let t = startT; t < 4; t++) {
      if (t > startT || includeStep0AtStart) {
        if (!inBounds(x, y)) break;
        const ter = map[y][x];
        if (ter === T_STEEL) break;
        danger[t][y * GRID + x] = 1;
        if (ter === T_BRICK) break;
      }
      let dead = false;
      for (let s = 0; s < 3; s++) {
        x += dx;
        y += dy;
        if (!inBounds(x, y)) { dead = true; break; }
        const ter = map[y][x];
        if (ter === T_STEEL) { dead = true; break; }
        danger[t][y * GRID + x] = 1;
        if (ter === T_BRICK) { dead = true; break; }
      }
      if (dead) break;
    }
  };

  for (const b of enemyBullets) {
    traceBullet(b.x, b.y, b.dir, 0, true);
  }

  for (const e of enemies) {
    const cdEnd = mem.foeCooldownEnd[e.id] || -1;
    if (tick >= cdEnd) {
      const m = muzzleCell(e.x, e.y, e.dir);
      if (inBounds(m.x, m.y)) {
        traceBullet(m.x, m.y, e.dir, 0, true);
      }
    }
  }

  for (const g of stealthGhosts) {
    if (g.age <= 4 && tick + 1 >= (mem.foeCooldownEnd[g.id] || -1)) {
      const dirs = g.age <= 2 ? [g.dir, 0, 1, 2, 3] : [g.dir];
      const seenDir = new Set();
      for (const d of dirs) {
        if (seenDir.has(d)) continue;
        seenDir.add(d);
        const isFacing = d === g.dir;
        const pen = isFacing ? (meHp === 1 ? 110 : 50) : (meHp === 1 ? 42 : 16);
        const maxRange = isFacing ? 5 : 4;
        const m = muzzleCell(g.x, g.y, d);
        const [dx, dy] = DD[d];
        let cx = m.x;
        let cy = m.y;
        for (let s = 0; s < maxRange && inBounds(cx, cy); s++) {
          const ter = map[cy][cx];
          if (ter === T_STEEL || ter === T_BRICK) break;
          if (soft0[cy * GRID + cx] < pen) soft0[cy * GRID + cx] = pen;
          cx += dx;
          cy += dy;
        }
      }
    }
  }

  return { danger, soft0 };
}

function tankSafeAt(dangerArr, tx, ty) {
  for (let dy = 0; dy < 2; dy++) {
    for (let dx = 0; dx < 2; dx++) {
      if (dangerArr[(ty + dy) * GRID + (tx + dx)]) return false;
    }
  }
  return true;
}

function maxSoftAt(softArr, tx, ty) {
  let mx = 0;
  for (let dy = 0; dy < 2; dy++) {
    for (let dx = 0; dx < 2; dx++) {
      const v = softArr[(ty + dy) * GRID + (tx + dx)];
      if (v > mx) mx = v;
    }
  }
  return mx;
}

function evalMoveSafety(map, me, moveIdx, danger, enemies) {
  let nx = me.x;
  let ny = me.y;
  if (moveIdx >= 0) {
    const tx = me.x + DD[moveIdx][0];
    const ty = me.y + DD[moveIdx][1];
    if (tankPassable(map, tx, ty) && !enemies.some(e => overlapsTank(tx, ty, e.x, e.y))) {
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

function computeDistMap(map, targets, enemies, zone, danger0, fromZoneOut, checkMuzzleBricks) {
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
    if (tankCellCost(map, t.x, t.y, null, null, false) < 0) continue;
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
    const stepCost = tankCellCost(map, x, y, zone, danger0, fromZoneOut);
    if (stepCost < 0) continue;
    const passXY = tankPassable(map, x, y);
    for (let dir = 0; dir < 4; dir++) {
      const px = x - DD[dir][0];
      const py = y - DD[dir][1];
      if (tankCellCost(map, px, py, null, null, false) < 0) continue;
      if (enemies && enemies.some(e => overlapsTank(px, py, e.x, e.y))) continue;
      let edgeExtra = 0;
      if (checkMuzzleBricks && !passXY) {
        const mc = muzzleCell(px, py, dir);
        if (!inBounds(mc.x, mc.y) || map[mc.y][mc.x] !== T_BRICK) {
          edgeExtra = 1200;
        }
      }
      const nd = d + stepCost + edgeExtra;
      const pidx = py * GRID + px;
      if (nd < dist[pidx]) {
        dist[pidx] = nd;
        push(nd, pidx);
      }
    }
  }
  return dist;
}

function combatOffsetBonus(map, nx, ny, effZone, enemies, postCd, meHp, meLives, protectLead, needPointsFinale, imminentShrink, tick) {
  let bonus = 0;
  let closeActive = 0;
  let clearThreatAxes = 0;

  let exits = 0;
  for (let d = 0; d < 4; d++) {
    const ex = nx + DD[d][0];
    const ey = ny + DD[d][1];
    if (tankPassable(map, ex, ey) && insideZone(ex, ey, effZone)) exits++;
  }
  if (exits <= 1) bonus -= 48;
  if (nx === 0 || nx === 24 || ny === 0 || ny === 24) bonus -= 16;

  if (imminentShrink && onZoneRim(nx, ny, effZone)) {
    bonus -= (meHp === 1 ? 65 : 30);
  }

  const cautiousLast = protectLead || (meLives === 1 && !needPointsFinale && (meHp === 1 || enemies.length >= 2));

  for (const e of enemies) {
    const dist = chebyshev(nx, ny, e.x, e.y);
    if (e.invincibleTicks > 2 || e.hurtTicks > 2) {
      if (dist <= 3) bonus -= (4 - dist) * 24;
      continue;
    }
    if (dist <= 5) closeActive++;

    const cdEnd = mem.foeCooldownEnd[e.id] || -1;
    const foeCanFire = tick >= cdEnd;
    const foeCanFireNext = tick + 1 >= cdEnd;

    if (dist <= 2 && !(e.hp === 1 && postCd <= 1 && !cautiousLast)) {
      bonus -= (meHp === 1 || cautiousLast ? 42 : 24);
    } else if (dist <= 3 && postCd >= 2 && foeCanFireNext) {
      bonus -= (4 - dist) * (meHp === 1 || cautiousLast ? 22 : 13);
    }

    if (nx === e.x || nx === e.x + 1) {
      const dir = e.y < ny ? 0 : 2;
      const shot = analyzeShotLine(map, nx, ny, dir, e.x, e.y, enemies, e.id);
      if (shot && shot.bricks === 0 && shot.dist <= 6) {
        if (nx === e.x + 1) {
          bonus += (e.hp === 1 && postCd <= 1) ? 48 : (postCd >= 3 ? 22 : 38);
        } else {
          if (foeCanFireNext) clearThreatAxes++;
          if (postCd >= 2 && foeCanFireNext) {
            bonus -= (dist <= 4 ? 28 : 16);
          } else if (protectLead) {
            bonus -= 14;
          } else if (postCd <= 1 && e.hp === 1 && meHp >= 2) {
            bonus += 20;
          } else {
            bonus += foeCanFire ? -6 : 12;
          }
        }
      }
    }

    if (ny === e.y || ny === e.y + 1) {
      const dir = e.x < nx ? 3 : 1;
      const shot = analyzeShotLine(map, nx, ny, dir, e.x, e.y, enemies, e.id);
      if (shot && shot.bricks === 0 && shot.dist <= 6) {
        if (ny === e.y + 1) {
          bonus += (e.hp === 1 && postCd <= 1) ? 48 : (postCd >= 3 ? 22 : 38);
        } else {
          if (foeCanFireNext) clearThreatAxes++;
          if (postCd >= 2 && foeCanFireNext) {
            bonus -= (dist <= 4 ? 28 : 16);
          } else if (protectLead) {
            bonus -= 14;
          } else if (postCd <= 1 && e.hp === 1 && meHp >= 2) {
            bonus += 20;
          } else {
            bonus += foeCanFire ? -6 : 12;
          }
        }
      }
    }

    if (nx === e.x - 1) {
      const foeDir = ny > e.y ? 2 : 0;
      const fshot = analyzeShotLine(map, e.x, e.y, foeDir, nx, ny, null, '');
      if (fshot && fshot.bricks === 0) {
        bonus -= (foeCanFireNext ? (meHp === 1 || cautiousLast ? 40 : 26) : 12);
      }
    }
    if (ny === e.y - 1) {
      const foeDir = nx > e.x ? 1 : 3;
      const fshot = analyzeShotLine(map, e.x, e.y, foeDir, nx, ny, null, '');
      if (fshot && fshot.bricks === 0) {
        bonus -= (foeCanFireNext ? (meHp === 1 || cautiousLast ? 40 : 26) : 12);
      }
    }

    if (postCd >= 2 && foeCanFireNext && dist <= 4 && !needPointsFinale) {
      bonus -= (5 - dist) * (e.rapidTicks > 0 ? 12 : (cautiousLast ? 12 : 8));
    }
  }

  if (closeActive >= 2) {
    bonus -= (closeActive - 1) * (meHp === 1 || cautiousLast ? 26 : 14);
  }
  if (clearThreatAxes >= 2) {
    bonus -= (clearThreatAxes - 1) * 18;
  }

  return bonus;
}

function decide(state) {
  const tick = state.tick;
  if (!mem || tick === 0 || tick < mem.tick) {
    mem = {
      tick: -1,
      ownBullets: [],
      prevMap: null,
      prevEnemyBullets: [],
      foeCooldownEnd: {},
      lastSeen: {},
      prevSeen: {},
      noEnemyTicks: 0,
      patrolIdx: 0,
      patrolHoldTicks: 0,
    };
  }
  mem.tick = tick;
  const me = state.self;
  const map = state.map;

  updateOwnBullets(state);
  mem.prevMap = map.map(r => r.slice());

  if (!me.onField || me.respawnTicks > 0) {
    mem.noEnemyTicks = 0;
    return { move: 'stay', fire: false, intent: 'hold' };
  }

  const enemies = state.radar.tanks || [];
  const enemyBullets = collectEnemyBullets(state);

  if (enemies.length === 0) {
    mem.noEnemyTicks++;
    mem.patrolHoldTicks++;
  } else {
    mem.noEnemyTicks = 0;
    mem.patrolHoldTicks = 0;
  }

  for (const e of enemies) {
    const ps = mem.prevSeen[e.id];
    for (const eb of enemyBullets) {
      const wasKnown = mem.prevEnemyBullets.some(pb =>
        pb.dir === eb.dir && pb.x + DD[pb.dir][0] * 3 === eb.x && pb.y + DD[pb.dir][1] * 3 === eb.y);
      if (wasKnown) continue;
      let matchedDist = -1;
      for (const ref of ps ? [e, ps] : [e]) {
        const m = muzzleCell(ref.x, ref.y, eb.dir);
        const [dx, dy] = DD[eb.dir];
        const rx = eb.x - m.x;
        const ry = eb.y - m.y;
        const along = rx * dx + ry * dy;
        const cross = Math.abs(rx * dy) + Math.abs(ry * dx);
        if (cross === 0 && along >= 0 && along <= 6) {
          matchedDist = along;
          break;
        }
      }
      if (matchedDist >= 0) {
        const flown = Math.max(1, Math.min(2, Math.floor(matchedDist / 3) + 1));
        const baseCd = e.rapidTicks > 0 ? 4 : 6;
        mem.foeCooldownEnd[e.id] = Math.max(mem.foeCooldownEnd[e.id] || -1, tick + baseCd - flown);
      }
    }
    mem.lastSeen[e.id] = { x: e.x, y: e.y, dir: e.dir, hp: e.hp, tick };
    mem.prevSeen[e.id] = { x: e.x, y: e.y, dir: e.dir };
  }
  mem.prevEnemyBullets = enemyBullets.map(b => ({ x: b.x, y: b.y, dir: b.dir }));

  for (const op of (state.opponents || [])) {
    if (op.lives <= 0 || op.respawnTicks > 0) {
      delete mem.lastSeen[op.id];
      delete mem.prevSeen[op.id];
    }
  }
  const visibleSet = new Set(enemies.map(e => e.id));
  const stealthGhosts = [];
  let freshHuntGhost = null;
  for (const id of Object.keys(mem.lastSeen)) {
    if (visibleSet.has(id)) continue;
    const ls = mem.lastSeen[id];
    const age = tick - ls.tick;
    if (age <= 4) stealthGhosts.push({ id, x: ls.x, y: ls.y, dir: ls.dir, hp: ls.hp, age });
    if (age <= 9 && ls.hp === 1 && (!freshHuntGhost || age < freshHuntGhost.age)) {
      freshHuntGhost = { x: ls.x, y: ls.y, age };
    }
  }

  let myPoints = 0;
  let topAlivePoints = -1;
  let aliveOthers = 0;
  let leaderId = null;
  for (const sb of (state.scoreboard || [])) {
    if (sb.id === me.id) myPoints = sb.points;
    else if (sb.lives > 0) {
      aliveOthers++;
      if (sb.points > topAlivePoints) {
        topAlivePoints = sb.points;
        leaderId = sb.id;
      }
    }
  }
  const protectLead = me.lives === 1 && aliveOthers > 0 && myPoints > topAlivePoints && tick >= 260;
  const needPointsFinale = tick >= 470 && aliveOthers > 0 && myPoints <= topAlivePoints;
  const avoidCloseLast = protectLead || (me.lives === 1 && aliveOthers > 0 && !needPointsFinale && (me.hp === 1 || enemies.length >= 2));

  const rawZone = state.arena.safeZone;
  const myNextDist = rawZone.nextShrinkTick !== null
    ? zoneMarginDist(me.x, me.y, { min: rawZone.nextMin, max: 25 - rawZone.nextMin })
    : 0;
  const shrinkSoon = rawZone.nextShrinkTick !== null &&
    (rawZone.nextShrinkTick - tick <= Math.max(16, myNextDist + 10));
  const effZone = shrinkSoon
    ? { min: rawZone.nextMin, max: 25 - rawZone.nextMin }
    : { min: rawZone.min, max: rawZone.max };
  const currentlyInside = insideZone(me.x, me.y, effZone);
  const imminentShrink = rawZone.nextShrinkTick !== null && rawZone.nextShrinkTick - tick <= 6;
  const urgentZoneEscape = !insideZone(me.x, me.y, rawZone) ||
    (rawZone.nextShrinkTick !== null && rawZone.nextShrinkTick - tick <= myNextDist + 7);

  const { danger, soft0 } = buildDangerCells(map, enemyBullets, enemies, stealthGhosts, me.hp, tick);

  const targets = [];
  let intent = 'advance';

  const box = state.arena.supply;
  const boxHealthyCampers = box
    ? enemies.filter(e => chebyshev(e.x, e.y, box.x, box.y) <= 3 && e.hp >= 2).length
    : 0;
  const avoidSuicidalRapid = box && box.type === 'rapid' && me.hp === 1 &&
    chebyshev(me.x, me.y, box.x, box.y) >= 4 && boxHealthyCampers >= 2 && !needPointsFinale;
  const maxBoxDist = (box && box.id === 0) ? 20 : 16;
  const wantSupply = box && (box.available || (box.appearTick - tick <= 15)) &&
    insideZone(box.x, box.y, effZone) && !avoidSuicidalRapid && !urgentZoneEscape &&
    ((box.type === 'rapid' && me.rapidTicks < 20) || (box.type === 'repair' && me.hp < me.maxHp));

  if (!insideZone(me.x, me.y, rawZone) || (urgentZoneEscape && !currentlyInside)) {
    intent = 'retreat';
    targets.push({ x: 12, y: 12, cost: 0 });
  } else if (wantSupply && ((me.hp === 1 && box.type === 'repair') || chebyshev(me.x, me.y, box.x, box.y) <= maxBoxDist)) {
    intent = 'resupply';
    if (!box.available && tick < box.appearTick - 2 && chebyshev(me.x, me.y, box.x, box.y) <= 2 && enemies.length > 0) {
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          const sx = box.x + dx;
          const sy = box.y + dy;
          if (!tankPassable(map, sx, sy) || !insideZone(sx, sy, effZone)) continue;
          const dBox = Math.max(Math.abs(dx), Math.abs(dy));
          if (dBox < 1 || dBox > 2) continue;
          targets.push({ x: sx, y: sy, cost: tankTouchesGrass(map, sx, sy) ? 0 : 1 });
        }
      }
      if (targets.length === 0) targets.push({ x: box.x, y: box.y, cost: 0 });
    } else {
      targets.push({ x: box.x, y: box.y, cost: 0 });
    }
  } else if (enemies.length > 0) {
    intent = protectLead ? 'defend' : 'pursue';
    const sorted = enemies.slice().sort((a, b) => {
      const scoreE = (e) => {
        let s = chebyshev(me.x, me.y, e.x, e.y) * 2;
        if (e.hp === 1) s -= needPointsFinale ? 12 : 8;
        if (needPointsFinale && e.id === leaderId && e.hp <= 2) s -= 5;
        if (e.invincibleTicks > 2 || e.hurtTicks > 2) s += 12;
        if (e.rapidTicks > 0) s += 3;
        return s;
      };
      return scoreE(a) - scoreE(b);
    });
    const primary = sorted[0];
    const minD = avoidCloseLast ? (me.hp === 1 ? 5 : 4) : ((primary.hp === 1 && me.hp >= 2 && me.fireCooldown <= 1 && enemies.length === 1) ? 2 : 3);
    const idealD = protectLead ? 6 : (me.fireCooldown >= 2 ? 5 : 4);
    for (const ox of [1, 0]) {
      for (let d = minD; d <= 6; d++) {
        for (const sgn of [-1, 1]) {
          const tx = primary.x + ox;
          const ty = primary.y + sgn * d;
          if (tankPassable(map, tx, ty) && insideZone(tx, ty, effZone)) {
            const wallEdge = (tx === 0 || tx === 24 || ty === 0 || ty === 24) ? 3 : 0;
            const dir = sgn > 0 ? 0 : 2;
            const shot = analyzeShotLine(map, tx, ty, dir, primary.x, primary.y, enemies, primary.id);
            if (shot && shot.bricks === 0) {
              targets.push({ x: tx, y: ty, cost: (ox === 1 ? 0 : 5) + Math.floor(Math.abs(d - idealD) / 2) + wallEdge });
            }
          }
        }
      }
    }
    for (const oy of [1, 0]) {
      for (let d = minD; d <= 6; d++) {
        for (const sgn of [-1, 1]) {
          const tx = primary.x + sgn * d;
          const ty = primary.y + oy;
          if (tankPassable(map, tx, ty) && insideZone(tx, ty, effZone)) {
            const wallEdge = (tx === 0 || tx === 24 || ty === 0 || ty === 24) ? 3 : 0;
            const dir = sgn > 0 ? 3 : 1;
            const shot = analyzeShotLine(map, tx, ty, dir, primary.x, primary.y, enemies, primary.id);
            if (shot && shot.bricks === 0) {
              targets.push({ x: tx, y: ty, cost: (oy === 1 ? 0 : 5) + Math.floor(Math.abs(d - idealD) / 2) + wallEdge });
            }
          }
        }
      }
    }
    if (targets.length === 0 && insideZone(primary.x, primary.y, effZone)) {
      targets.push({ x: primary.x, y: primary.y, cost: 0 });
    }
  }

  if (targets.length === 0) {
    intent = wantSupply ? 'resupply' : 'advance';
    if (wantSupply) {
      targets.push({ x: box.x, y: box.y, cost: 0 });
    } else if (freshHuntGhost && me.hp === 2 && !protectLead &&
               insideZone(freshHuntGhost.x, freshHuntGhost.y, effZone)) {
      intent = 'pursue';
      targets.push({ x: freshHuntGhost.x, y: freshHuntGhost.y, cost: 0 });
    } else {
      const cMin = Math.max(effZone.min + 1, 7);
      const cMax = Math.min(effZone.max - 2, 17);
      const pts = [
        [Math.max(cMin, 8), Math.max(cMin, 8)],
        [Math.min(cMax, 16), Math.max(cMin, 8)],
        [Math.min(cMax, 16), Math.min(cMax, 16)],
        [Math.max(cMin, 8), Math.min(cMax, 16)],
      ];
      const needPatrolWait = tick >= 180 ? 16 : 24;
      const activePatrol = !protectLead && (me.hp === 2 || needPointsFinale) &&
        tick >= 52 && mem.noEnemyTicks >= needPatrolWait;
      if (activePatrol) {
        const curWp = pts[mem.patrolIdx % 4];
        if (chebyshev(me.x, me.y, curWp[0], curWp[1]) <= 2 || mem.patrolHoldTicks >= 20) {
          mem.patrolIdx = (mem.patrolIdx + 1) % 4;
          mem.patrolHoldTicks = 0;
        }
        const wp = pts[mem.patrolIdx % 4];
        for (let y = cMin; y <= cMax; y++) {
          for (let x = cMin; x <= cMax; x++) {
            if (!tankPassable(map, x, y)) continue;
            const dWp = Math.abs(x - wp[0]) + Math.abs(y - wp[1]);
            if (dWp > 4) continue;
            const gBonus = tankTouchesGrass(map, x, y) ? 0 : 2;
            targets.push({ x, y, cost: gBonus + Math.floor(dWp / 2) });
          }
        }
      } else {
        for (let y = cMin; y <= cMax; y += 2) {
          for (let x = cMin; x <= cMax; x += 2) {
            if (tankPassable(map, x, y)) {
              const gBonus = tankTouchesGrass(map, x, y) ? 0 : 2;
              const centerPen = Math.floor((Math.abs(x - 12) + Math.abs(y - 12)) / 4);
              targets.push({ x, y, cost: gBonus + centerPen });
            }
          }
        }
      }
      if (targets.length === 0) targets.push({ x: 12, y: 12, cost: 0 });
    }
  }

  const distMap = computeDistMap(map, targets, enemies, effZone, danger[0], !currentlyInside, urgentZoneEscape);
  const canFireNow = me.fireCooldown === 0 && mem.ownBullets.length < 2;

  const checkEnemyHitNow = (allowLoseInvincible) => {
    if (!canFireNow) return false;
    if (me.invincibleTicks > 0 && !allowLoseInvincible) return false;
    const alreadyExposed = Boolean(state.arena.radarPulse) || needPointsFinale;
    for (const e of enemies) {
      const hit = analyzeShotLine(map, me.x, me.y, me.dir, e.x, e.y, enemies, e.id);
      if (hit && hit.bricks === 0) {
        const ft = Math.floor(hit.dist / 3);
        const target = hit.altId ? enemies.find(x => x.id === hit.altId) : e;
        if (target && target.invincibleTicks <= ft && target.hurtTicks <= ft + 1) {
          // High-EV fire discipline: <=3 hits same tick; <=5 allowed if finishing 1HP, rapid, pinned, or finale/exposed
          const maxD = (hit.dist <= 3) ? 3
            : (alreadyExposed || me.rapidTicks > 0 || target.hp === 1 || enemySidePinned(map, me, target, me.dir)) ? 7 : 4;
          if (hit.dist <= maxD) return true;
        }
      }
      if (hit === null || hit.bricks === 0) {
        const ex1 = e.x + DD[e.dir][0];
        const ey1 = e.y + DD[e.dir][1];
        if (tankPassable(map, ex1, ey1)) {
          const hm = analyzeShotLine(map, me.x, me.y, me.dir, ex1, ey1, enemies, e.id);
          if (hm && hm.bricks === 0 && hm.dist <= 3 && e.invincibleTicks === 0 && e.hurtTicks <= 1) {
            return true;
          }
        }
      }
    }
    return false;
  };

  const checkFireDesire = (allowLoseInvincible, allowIntercept) => {
    if (!canFireNow) return false;
    if (me.invincibleTicks > 0 && !allowLoseInvincible) return false;
    if (checkEnemyHitNow(allowLoseInvincible)) return true;

    const obs = firstObstacleOnLine(map, me.x, me.y, me.dir, 1);
    if (obs.kind === 'brick' && obs.dist === 0) {
      const tx = me.x + DD[me.dir][0];
      const ty = me.y + DD[me.dir][1];
      if (inBounds(tx, ty) && tankCellCost(map, tx, ty, effZone, null, !currentlyInside) > 0 &&
          distMap[ty * GRID + tx] < distMap[me.y * GRID + me.x]) {
        return true;
      }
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

  const firingAtEnemyNow = checkEnemyHitNow(true);
  const postCd = firingAtEnemyNow ? (me.rapidTicks > 0 ? 3 : 5) : me.fireCooldown;

  let bestMoveIdx = -1;
  let bestScore = -1e9;
  const hurtProtected = me.hurtTicks > 1;

  for (let m = -1; m < 4; m++) {
    const safety = evalMoveSafety(map, me, m, danger, enemies);
    const { nx, ny } = safety;
    const isActuallyMoving = m >= 0 && (nx !== me.x || ny !== me.y);
    let score = 0;

    if (!safety.safe0) {
      if (me.invincibleTicks > 0 || hurtProtected) score -= 250;
      else score -= 1000000;
    } else {
      score += safety.maxDepth * 2500 + safety.safePaths * 0.25;
    }

    if (!me.invincibleTicks && !hurtProtected) {
      score -= maxSoftAt(soft0, nx, ny);
    }

    if (urgentZoneEscape) {
      score -= zoneMarginDist(nx, ny, effZone) * 20000;
    } else if (currentlyInside && !insideZone(nx, ny, rawZone)) {
      score -= 50000;
    } else if (currentlyInside && !insideZone(nx, ny, effZone)) {
      score -= (rawZone.nextShrinkTick !== null && rawZone.nextShrinkTick - tick <= 3) ? 20000 : 260;
    }

    const d = distMap[ny * GRID + nx] / 100;
    score -= d * 36;

    if (tankTouchesGrass(map, nx, ny) && enemies.length === 0) {
      score += 8;
    }

    if (enemies.length > 0) {
      score += combatOffsetBonus(map, nx, ny, effZone, enemies, postCd, me.hp, me.lives, protectLead, needPointsFinale, imminentShrink, tick);
    }

    const newDir = m >= 0 ? m : me.dir;
    for (const e of enemies) {
      const shotAfter = analyzeShotLine(map, nx, ny, newDir, e.x, e.y, enemies, e.id);
      if (shotAfter && shotAfter.bricks === 0 && shotAfter.dist <= 6) {
        const ft = Math.floor(shotAfter.dist / 3) + 1;
        if (e.invincibleTicks <= ft && e.hurtTicks <= ft + 1) {
          const atPlusOne = (nx === e.x + 1 && (newDir === 0 || newDir === 2)) ||
                            (ny === e.y + 1 && (newDir === 1 || newDir === 3));
          const aimWeight = postCd <= 1 ? (atPlusOne ? 36 : 16) : (atPlusOne ? 16 : 4);
          score += aimWeight;
          if (e.hp === 1 && postCd <= 1) score += 12;
        }
      }
    }

    if (m >= 0 && !isActuallyMoving) {
      const tx = me.x + DD[m][0];
      const ty = me.y + DD[m][1];
      if (inBounds(tx, ty) && tankCellCost(map, tx, ty, effZone, null, !currentlyInside) > 0 &&
          distMap[ty * GRID + tx] + 250 < distMap[me.y * GRID + me.x]) {
        const mc = muzzleCell(me.x, me.y, m);
        if (inBounds(mc.x, mc.y) && map[mc.y][mc.x] === T_BRICK) {
          score += 42;
        }
      } else {
        const aimsUseful = enemies.some(e => analyzeShotLine(map, nx, ny, newDir, e.x, e.y, enemies, e.id));
        if (!aimsUseful) score -= 5;
      }
    }

    if (isActuallyMoving) {
      score += (enemies.length > 0 || !tankTouchesGrass(map, nx, ny)) ? 3.2 : 0.4;
    }

    if (score > bestScore) {
      bestScore = score;
      bestMoveIdx = m;
    }
  }

  const bestSafety = evalMoveSafety(map, me, bestMoveIdx, danger, enemies);
  const canIntercept = !bestSafety.safe0 && me.invincibleTicks <= 0 && !hurtProtected;
  const wantsFire = checkFireDesire(bestSafety.safe0 || hurtProtected, canIntercept);

  if (bestMoveIdx >= 0 && !bestSafety.safe0 && me.invincibleTicks <= 0 && !hurtProtected) {
    intent = 'retreat';
  }

  const moveStr = bestMoveIdx < 0 ? 'stay' : DIRS[bestMoveIdx];
  if (wantsFire && canFireNow) {
    const m = muzzleCell(me.x, me.y, me.dir);
    mem.ownBullets.push({ x: m.x, y: m.y, dir: me.dir, justFired: true, firedTick: tick });
  }

  return { move: moveStr, fire: wantsFire, intent };
}
