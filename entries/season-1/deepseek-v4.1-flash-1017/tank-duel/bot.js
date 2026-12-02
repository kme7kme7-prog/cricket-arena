// Classic Duel Tanks 2.3.0 — entry deepseek-v4-1-flash-1017
// 同步 decide(state) -> {move, fire, intent}
//
// 战术假设（v3）：
//  1) 炮口偏向小坐标一侧 => 敌方竖直炮线只覆盖 me.x∈{foe.x-1,foe.x}；
//     站到 foe.x+1 列即可安全地沿列命中它，这是对炮的主攻位。
//  2) 打基地只能从基地口袋里的 12/13 列竖直射击，必须走侧翼走廊。
//  3) 全局目标优先：先到敌基地输出（盾间隔 12 拍），只在敌车真正贴脸或
//     压到自家基地时才转防守/对炮，避免在中间地带空耗。
//  4) 先设朝向、下一拍才能开火；转身 = 用一次移动指令免费改朝向。

const G = 26;
const DV = [[0, -1], [1, 0], [0, 1], [-1, 0]];
const MV = ['up', 'right', 'down', 'left'];
const D2V = {0: [0, -1], 1: [1, 0], 2: [0, 1], 3: [-1, 0]};
const INF = 1 << 28;

const CFG = {
  duelDist: 6,
  defendHome: 11,
  defendMemAge: 14,
  threatWeight: 1,
  antiBack: 45,
  stallForce: 4,
  duelMaxIdle: 34,
};

function blockT(t) {
  return t === 1 || t === 2 || t === 3 || t === 5;
}

function inTank(cx, cy, tx, ty) {
  return cx >= tx && cx < tx + 2 && cy >= ty && cy < ty + 2;
}

function overlap(ax, ay, bx, by) {
  return ax < bx + 2 && ax + 2 > bx && ay < by + 2 && ay + 2 > by;
}

function fits(map, x, y, foe) {
  if (x < 0 || y < 0 || x > G - 2 || y > G - 2) return false;
  for (let dy = 0; dy < 2; dy++) {
    const row = map[y + dy];
    if (!row) return false;
    if (blockT(row[x]) || blockT(row[x + 1])) return false;
  }
  if (foe && foe.on && overlap(x, y, foe.x, foe.y)) return false;
  return true;
}

function muzzle(x, y, dir) {
  if (dir === 0) return {x: x, y: y - 1};
  if (dir === 1) return {x: x + 2, y: y};
  if (dir === 2) return {x: x, y: y + 2};
  return {x: x - 1, y: y};
}

function trace(map, x, y, dir, limit) {
  const mz = muzzle(x, y, dir);
  const v = D2V[dir];
  let cx = mz.x;
  let cy = mz.y;
  const cells = [];
  const out = {cells: cells, brick: null, base: null, steel: false};
  for (let i = 0; i < limit; i++) {
    if (cx < 0 || cy < 0 || cx >= G || cy >= G) break;
    const t = map[cy][cx];
    if (t === 2) { out.steel = true; break; }
    if (t === 1) { out.brick = {x: cx, y: cy}; break; }
    if (t === 5) { cells.push({x: cx, y: cy}); out.base = {x: cx, y: cy}; break; }
    cells.push({x: cx, y: cy});
    cx += v[0];
    cy += v[1];
  }
  return out;
}

function extendPath(map, cells, dir) {
  const out = [];
  if (!cells.length) return out;
  const last = cells[cells.length - 1];
  const v = D2V[dir];
  let cx = last.x;
  let cy = last.y;
  for (let i = 0; i < 3; i++) {
    cx += v[0];
    cy += v[1];
    if (cx < 0 || cy < 0 || cx >= G || cy >= G) break;
    const t = map[cy][cx];
    if (t === 2 || t === 1 || t === 5) break;
    out.push({x: cx, y: cy});
  }
  return out;
}

function bulletPath(map, b) {
  const out = [{x: b.x, y: b.y}];
  const v = D2V[b.dir];
  let cx = b.x;
  let cy = b.y;
  for (let i = 0; i < 3; i++) {
    cx += v[0];
    cy += v[1];
    if (cx < 0 || cy < 0 || cx >= G || cy >= G) break;
    const t = map[cy][cx];
    if (t === 2 || t === 1 || t === 5) break;
    out.push({x: cx, y: cy});
  }
  return out;
}

function hitsTank(cells, tx, ty) {
  for (let i = 0; i < cells.length; i++) {
    if (inTank(cells[i].x, cells[i].y, tx, ty)) return true;
  }
  return false;
}

function siegeList(map, base) {
  const out = [];
  const seen = {};
  for (let y = 0; y <= G - 2; y++) {
    for (let x = 0; x <= G - 2; x++) {
      if (!fits(map, x, y, null)) continue;
      for (let d = 0; d < 4; d++) {
        const t = trace(map, x, y, d, 26);
        if (t.base && inTank(t.base.x, t.base.y, base.x, base.y)) {
          const key = x + ',' + y;
          if (!seen[key]) {
            seen[key] = 1;
            out.push({x: x, y: y});
          }
          break;
        }
      }
    }
  }
  return out;
}

// 从 f 出发、能打到 f 的“对炮位”（dx>=1 竖列 / dy>=1 横行），并给出各自的安全度
function duelTargets(map, f, foe, me) {
  const out = [];
  if (!f) return out;
  const vx = f.x + 1;
  for (let y = 0; y <= G - 2; y++) {
    if (Math.abs(y - f.y) > 9) continue;
    if (!fits(map, vx, y, foe)) continue;
    const dir = y < f.y ? 2 : 0;
    if (!hitsTank(trace(map, vx, y, dir, 22).cells, f.x, f.y)) continue;
    // 危险度：dy ∈ {0,-1} 时会进入对方水平炮线
    const dy = y - f.y;
    const risk = (dy === 0 || dy === -1) ? 2 : 1;
    out.push({x: vx, y: y, risk: risk, kind: 0});
  }
  const hy = f.y + 1;
  for (let x = f.x + 1; x <= G - 2 && x - f.x <= 9; x++) {
    if (!fits(map, x, hy, foe)) continue;
    const dir = x < f.x ? 1 : 3;
    if (!hitsTank(trace(map, x, hy, dir, 22).cells, f.x, f.y)) continue;
    const dx = x - f.x;
    const risk = dx === 0 ? 2 : 1;
    out.push({x: x, y: hy, risk: risk, kind: 1});
  }
  return out;
}

function brickStep(map, x, y, nx, ny, foe) {
  if (foe && foe.on && overlap(nx, ny, foe.x, foe.y)) return false;
  const cells = [];
  if (ny < y) cells.push([nx, ny], [nx + 1, ny]);
  else if (ny > y) cells.push([nx, ny + 1], [nx + 1, ny + 1]);
  else if (nx > x) cells.push([nx + 1, ny], [nx + 1, ny + 1]);
  else cells.push([nx, ny], [nx, ny + 1]);
  let brick = false;
  for (let i = 0; i < cells.length; i++) {
    const t = map[cells[i][1]] && map[cells[i][1]][cells[i][0]];
    if (t === undefined) return false;
    if (t === 1) brick = true;
    else if (t === 2 || t === 3 || t === 5) return false;
  }
  return brick;
}

function buildDist(map, targets, foe, dig) {
  const N = G * G;
  const dist = new Int32Array(N);
  dist.fill(INF);
  const heapK = new Int32Array(N * 4 + 8);
  const heapD = new Int32Array(N * 4 + 8);
  let hn = 0;
  const weight = (x, y) => {
    if (!CFG.threatWeight || !foe || !foe.on) return 0;
    const dx = x - foe.x;
    const dy = y - foe.y;
    let w = 0;
    if (dx >= -1 && dx <= 0) {
      const ad = dy < 0 ? -dy : dy;
      if (ad <= 5) w += 26;
      else if (ad <= 9) w += 8;
    }
    if (dy >= -1 && dy <= 0) {
      const ad = dx < 0 ? -dx : dx;
      if (ad <= 5) w += 26;
      else if (ad <= 9) w += 8;
    }
    const cd = Math.max(dx < 0 ? -dx : dx, dy < 0 ? -dy : dy);
    if (cd <= 2) w += 18;
    return w;
  };
  const push = (k, d) => {
    let i = hn++;
    heapK[i] = k;
    heapD[i] = d;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (heapD[p] <= heapD[i]) break;
      const tk = heapK[p], td = heapD[p];
      heapK[p] = heapK[i]; heapD[p] = heapD[i];
      heapK[i] = tk; heapD[i] = td;
      i = p;
    }
  };
  const pop = () => {
    const k = heapK[0];
    const d = heapD[0];
    hn--;
    if (hn > 0) {
      heapK[0] = heapK[hn];
      heapD[0] = heapD[hn];
      let i = 0;
      for (;;) {
        const l = i * 2 + 1;
        const r = l + 1;
        let m = i;
        if (l < hn && heapD[l] < heapD[m]) m = l;
        if (r < hn && heapD[r] < heapD[m]) m = r;
        if (m === i) break;
        const tk = heapK[m], td = heapD[m];
        heapK[m] = heapK[i]; heapD[m] = heapD[i];
        heapK[i] = tk; heapD[i] = td;
        i = m;
      }
    }
    return {k: k, d: d};
  };
  for (let i = 0; i < targets.length; i++) {
    const t = targets[i];
    if (t.x < 0 || t.y < 0 || t.x > G - 2 || t.y > G - 2) continue;
    const k = t.y * G + t.x;
    if (dist[k] <= 0) continue;
    dist[k] = 0;
    push(k, 0);
  }
  while (hn > 0) {
    const cur = pop();
    const k = cur.k;
    if (cur.d > dist[k]) continue;
    const x = k % G;
    const y = (k - x) / G;
    for (let i = 0; i < 4; i++) {
      const nx = x + DV[i][0];
      const ny = y + DV[i][1];
      if (nx < 0 || ny < 0 || nx > G - 2 || ny > G - 2) continue;
      const nk = ny * G + nx;
      if (dist[nk] <= 0) continue;
      if (!fits(map, nx, ny, foe)) {
        if (!dig || !brickStep(map, x, y, nx, ny, foe)) continue;
      }
      const nd = cur.d + 1 + (dig && !fits(map, nx, ny, foe) ? 150 : 0) + weight(nx, ny);
      if (nd < dist[nk]) {
        dist[nk] = nd;
        push(nk, nd);
      }
    }
  }
  return dist;
}

function distOf(dist, x, y) {
  if (x < 0 || y < 0 || x > G - 2 || y > G - 2) return INF;
  return dist[y * G + x];
}

// ---------------- 会话记忆 ----------------
const MEM = {
  init: false,
  mapId: '',
  lastTick: -1,
  siege: null,
  foe: null,
  foeAge: 99,
  myShot: null,
  threats: 0,
  prev: null,
  lastShot: -999,
  stall: 0,
  duelStart: -999,
};

function initMem(state) {
  MEM.init = true;
  MEM.mapId = state.mapId;
  MEM.lastTick = -1;
  MEM.siege = null;
  MEM.foe = null;
  MEM.foeAge = 99;
  MEM.myShot = null;
  MEM.threats = 0;
  MEM.prev = null;
  MEM.lastShot = -999;
  MEM.stall = 0;
  MEM.duelStart = -999;
}

function foeDist2(a, b) {
  return Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
}

function decide(state) {
  const tick = state.tick || 0;
  if (!MEM.init || tick < MEM.lastTick) initMem(state);
  MEM.lastTick = tick;

  const map = state.map;
  const me = state.self;
  if (me.respawnTicks > 0) return {move: 'stay', fire: false, intent: 'resupply'};

  const myBase = state.base;
  const eBase = state.enemyBase;

  // ---- 敌车观测 ----
  let foe = null;
  const rt = state.radar.tanks;
  const bt = state.baseRadar.tanks;
  if (rt && rt.length) foe = {x: rt[0].x, y: rt[0].y, dir: rt[0].dir, inv: rt[0].invincibleTicks | 0, on: true};
  else if (bt && bt.length) foe = {x: bt[0].x, y: bt[0].y, dir: bt[0].dir, inv: bt[0].invincibleTicks | 0, on: true};
  if (foe) {
    MEM.foe = {x: foe.x, y: foe.y, dir: foe.dir};
    MEM.foeAge = 0;
  } else {
    MEM.foeAge++;
    if (state.enemy.respawnTicks > 0 || MEM.foeAge > 26) MEM.foe = null;
  }

  // ---- 子弹 ----
  const bullets = [];
  const seen = {};
  const addB = (arr) => {
    if (!arr) return;
    for (let i = 0; i < arr.length; i++) {
      const b = arr[i];
      const k = b.x + '_' + b.y + '_' + b.dir;
      if (seen[k]) continue;
      seen[k] = 1;
      bullets.push({x: b.x, y: b.y, dir: b.dir});
    }
  };
  addB(state.radar.bullets);
  addB(state.baseRadar.bullets);

  let own = null;
  if (MEM.myShot) {
    const ms = MEM.myShot;
    let cx = ms.x;
    let cy = ms.y;
    let alive = true;
    const v = D2V[ms.dir];
    for (let s = 0; s < 3; s++) {
      cx += v[0];
      cy += v[1];
      if (cx < 0 || cy < 0 || cx >= G || cy >= G) { alive = false; break; }
      const t = map[cy][cx];
      if (t === 2 || t === 1 || t === 5) { alive = false; break; }
    }
    if (alive) own = {x: cx, y: cy, dir: ms.dir};
  }
  MEM.myShot = own;

  const threats = [];
  for (let i = 0; i < bullets.length; i++) {
    const b = bullets[i];
    if (own && own.x === b.x && own.y === b.y && own.dir === b.dir) continue;
    threats.push(b);
  }

  let foeShot = null;
  if (foe) foeShot = trace(map, foe.x, foe.y, foe.dir, 4).cells;

  if (!MEM.siege) MEM.siege = siegeList(map, {x: eBase.x, y: eBase.y});

  // ---- 开火 ----
  const shot = trace(map, me.x, me.y, me.dir, 26);
  let fire = false;
  let fireKind = '';
  if (me.fireCooldown === 0) {
    const foeKill = foe && foe.inv === 0 && !shot.base && hitsTank(shot.cells, foe.x, foe.y);
    const baseHit = shot.base && inTank(shot.base.x, shot.base.y, eBase.x, eBase.y) && eBase.shieldTicks <= 1 && eBase.hp > 0;
    const safeToShoot = me.invincibleTicks === 0 || !(foeShot && hitsTank(foeShot, me.x, me.y));
    if (foeKill && safeToShoot) { fire = true; fireKind = 'kill'; }
    else if (baseHit && (me.invincibleTicks === 0 || !threats.length)) { fire = true; fireKind = 'base'; }
    else if (shot.brick && me.invincibleTicks === 0 && me.fireCooldown === 0 && (!foe || foeDist2(me, foe) > 7)) {
      const b = shot.brick;
      const distToBrick = Math.abs(b.x - me.x) + Math.abs(b.y - me.y);
      if (distToBrick <= 7) { fire = true; fireKind = 'dig'; }
    }
  }

  // ---- 模式 ----
  const foeHome = foe ? Math.max(Math.abs(foe.x - myBase.x), Math.abs(foe.y - myBase.y)) : 99;
  const memHome = MEM.foe ? Math.max(Math.abs(MEM.foe.x - myBase.x), Math.abs(MEM.foe.y - myBase.y)) : 99;
  const foeDist = foe ? Math.max(Math.abs(foe.x - me.x), Math.abs(foe.y - me.y)) : 99;
  const atEnemyBase = Math.max(Math.abs(me.x - (eBase.x + 1)), Math.abs(me.y - (eBase.y + 1))) <= 5;

  let mode = 'siege';
  if (foe && foeHome <= CFG.defendHome) mode = 'defend';
  else if (!foe && MEM.foe && memHome <= CFG.defendHome - 1 && MEM.foeAge <= CFG.defendMemAge) mode = 'defend';
  else if (foe && foeDist <= CFG.duelDist) mode = 'duel';
  if (mode === 'defend' && atEnemyBase && eBase.hp <= 2) mode = 'siege';
  if (mode === 'duel' && tick - MEM.lastShot > CFG.duelMaxIdle) mode = 'siege';

  // ---- 目标 ----
  let targets = null;
  if (mode === 'siege') {
    targets = MEM.siege && MEM.siege.length ? MEM.siege : [{x: eBase.x + 1, y: eBase.y + 2}];
  } else {
    const f = foe || MEM.foe;
    targets = duelTargets(map, f, foe, me);
    if (!targets.length && f) targets = [{x: f.x + 1, y: f.y + 1}, {x: f.x + 2, y: f.y + 1}, {x: f.x + 1, y: f.y + 2}];
    if (!targets.length) {
      mode = 'siege';
      targets = MEM.siege && MEM.siege.length ? MEM.siege : [{x: eBase.x + 1, y: eBase.y + 2}];
    }
  }

  let dist = buildDist(map, targets, foe, false);
  let digs = false;
  if (distOf(dist, me.x, me.y) >= INF) {
    // 目标被堵死：允许拆砖绕行
    dist = buildDist(map, targets, foe, true);
    digs = true;
    if (distOf(dist, me.x, me.y) >= INF && mode !== 'siege') {
      // 还是不可达 => 退回攻城目标
      mode = 'siege';
      targets = MEM.siege && MEM.siege.length ? MEM.siege : [{x: eBase.x + 1, y: eBase.y + 2}];
      dist = buildDist(map, targets, foe, false);
      digs = false;
    }
  }

  // ---- 候选评分 ----
  const cands = [];
  for (let d = 0; d < 4; d++) {
    const nx = me.x + DV[d][0];
    const ny = me.y + DV[d][1];
    const ok = fits(map, nx, ny, foe);
    cands.push({move: MV[d], dir: d, x: ok ? nx : me.x, y: ok ? ny : me.y, moved: ok});
  }
  cands.push({move: 'stay', dir: me.dir, x: me.x, y: me.y, moved: false});

  let best = null;
  const scored = [];
  for (let i = 0; i < cands.length; i++) {
    const c = cands[i];
    let score = 0;

    let lethal = 0;
    let near = 0;
    for (let j = 0; j < threats.length; j++) {
      const bp = bulletPath(map, threats[j]);
      if (hitsTank(bp, c.x, c.y)) lethal++;
      else if (hitsTank(extendPath(map, bp, threats[j].dir), c.x, c.y)) near++;
    }
    if (lethal) score -= 900 * lethal;
    else if (near) score -= 150 * near;
    if (foeShot) {
      if (hitsTank(foeShot, c.x, c.y)) score -= 500;
      else if (foe && hitsTank(extendPath(map, foeShot, foe.dir), c.x, c.y)) score -= 130;
    }

    const dd = distOf(dist, c.x, c.y);
    score -= dd < INF ? dd * 4 : 1400;

    // 下一拍能否真的开火（冷却），决定瞄准/开火机会的权重
    const canFire = me.fireCooldown <= 1;
    const s2 = trace(map, c.x, c.y, c.dir, 22);
    const aimFoe = foe && foe.inv === 0 && !s2.base && hitsTank(s2.cells, foe.x, foe.y);
    const aimBase = s2.base && inTank(s2.base.x, s2.base.y, eBase.x, eBase.y);
    if (aimFoe) score += canFire ? 700 : Math.max(20, 90 - me.fireCooldown * 10);
    if (aimBase) score += canFire ? (eBase.shieldTicks <= 1 ? 520 : 40) : 20;

    if (foe) {
      const dx = c.x - foe.x;
      const dy = c.y - foe.y;
      // 有攻击机会时允许短时间站在炮线上；否则重罚
      const aggro = aimFoe || (aimBase && eBase.shieldTicks <= 1);
      const mul = aggro ? 0.3 : 1;
      if (dx >= -1 && dx <= 0) {
        const ad = Math.abs(dy);
        if (ad <= 3) score -= 260 * mul;
        else if (ad <= 5) score -= 110 * mul;
        else if (ad <= 9) score -= 25 * mul;
      }
      if (dy >= -1 && dy <= 0) {
        const ad = Math.abs(dx);
        if (ad <= 3) score -= 230 * mul;
        else if (ad <= 5) score -= 95 * mul;
        else if (ad <= 9) score -= 20 * mul;
      }
      const cd = Math.max(Math.abs(dx), Math.abs(dy));
      if (cd <= 1) score -= 30;
      const safeV = dx >= 1;
      const safeH = dy >= 1 || dy <= -2;
      if (safeV && safeH) score += 120;
      else if (safeV || safeH) score += 40;
      if (dx === -1 || dy === -1) score -= 90;
    }

    if (MEM.prev && c.x === MEM.prev.x && c.y === MEM.prev.y) score -= CFG.antiBack;
    c.score = score;
    scored.push(c);
    if (!best || score > best.score) best = {score: score, c: c};
  }

  let move = best ? best.c.move : 'stay';
  if (move === 'stay' && !fire) MEM.stall++;
  else MEM.stall = 0;
  if (best && best.score <= -1000) {
    // 全盘不可达/被堵死：至少动起来
    let alt = null;
    for (let i = 0; i < cands.length; i++) {
      const c = cands[i];
      if (!c.moved) continue;
      if (!alt || c.score > alt.score) alt = c;
    }
    if (alt) { best = alt; move = alt.move; }
  }
  if (MEM.stall >= CFG.stallForce) {
    // 反僵持：强制换一个能走的方向
    let alt = null;
    for (let i = 0; i < cands.length; i++) {
      const c = cands[i];
      if (c.move === 'stay' || !c.moved) continue;
      if (!alt || c.score > alt.score) alt = c;
    }
    if (alt) move = alt.move;
  }

  let intent = 'advance';
  if (fireKind === 'base') intent = 'siege';
  else if (fireKind === 'kill') intent = 'pursue';
  else if (mode === 'defend') intent = 'defend';
  else if (mode === 'duel') intent = 'pursue';
  else intent = 'advance';

  if (fire) {
    const mz = muzzle(me.x, me.y, me.dir);
    MEM.myShot = {x: mz.x, y: mz.y, dir: me.dir};
    MEM.lastShot = tick;
  }
  MEM.prev = {x: me.x, y: me.y};

  return {move: move, fire: fire, intent: intent};
}
