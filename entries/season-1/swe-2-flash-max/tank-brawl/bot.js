// ============================================================
// swe2-flash · brawl v1
// 复用 duel 偏置炮口几何 + 弹道闪避 + BFS；四人乱斗适配：
// 安全区收缩、hp=2/hurtTicks=4 聚焦火力、速射/维修补给、
// 无敌窗口近距开火、存活优先的目标选择。
// ============================================================
const G = 26, TS = 2, MYY = G - TS;
const DD = [[0,-1],[1,0],[0,1],[-1,0]];
const MV = ['up','right','down','left'];
const EN = {up:0,right:1,down:2,left:3,stay:-1};

let M = null;
function mem(s) {
  if (!M || s.tick < M.tick || M.mapId !== s.mapId) {
    M = { tick: -1, mapId: s.mapId, shots: [], foes: {}, seen: {} };
  }
  M.tick = s.tick;
  return M;
}

const pk = (x, y) => y * 32 + x;
const ib = (x, y) => x >= 0 && y >= 0 && x < G && y < G;
const isTankT = t => t === 0 || t === 4;
const isShotT = t => t === 1 || t === 2; // 乱斗无基地：砖/钢挡弹

function muzzle(x, y, d) {
  if (d === 0) return { x, y: y - 1 };
  if (d === 1) return { x: x + 2, y };
  if (d === 2) return { x, y: y + 2 };
  return { x: x - 1, y };
}

function tankPass(map, x, y) {
  if (x < 0 || y < 0 || x > MYY || y > MYY) return false;
  const a = map[y], b = map[y + 1];
  return isTankT(a[x]) && isTankT(a[x + 1]) && isTankT(b[x]) && isTankT(b[x + 1]);
}

function canEnter(map, x, y, d, foes) {
  const c = d === 0 ? [[x, y - 1], [x + 1, y - 1]]
          : d === 2 ? [[x, y + 2], [x + 1, y + 2]]
          : d === 3 ? [[x - 1, y], [x - 1, y + 1]]
          : [[x + 2, y], [x + 2, y + 1]];
  for (let i = 0; i < 2; i++) {
    const cx = c[i][0], cy = c[i][1];
    if (!ib(cx, cy) || !isTankT(map[cy][cx])) return false;
    if (foes) for (const f of foes) {
      if (cx >= f.x && cx < f.x + 2 && cy >= f.y && cy < f.y + 2) return false;
    }
  }
  return true;
}

function laneShot(map, sx, sy, d, tx, ty) {
  const m = muzzle(sx, sy, d), vx = DD[d][0], vy = DD[d][1];
  for (let i = 0; i < 40; i++) {
    const cx = m.x + vx * i, cy = m.y + vy * i;
    if (cx < 0 || cy < 0 || cx >= G || cy >= G) return false;
    if (cx >= tx && cx < tx + 2 && cy >= ty && cy < ty + 2) return true;
    if (isShotT(map[cy][cx])) return false;
  }
  return false;
}

function bulletThreats(map, bx, by, dir, K) {
  const out = [];
  let x = bx, y = by;
  for (let t = 0; t < K; t++) {
    const s = new Set();
    s.add(pk(x, y));
    let cx = x, cy = y, dead = false;
    for (let i = 0; i < 3; i++) {
      const nx = cx + DD[dir][0], ny = cy + DD[dir][1];
      if (!ib(nx, ny)) { dead = true; break; }
      s.add(pk(nx, ny));
      if (isShotT(map[ny][nx])) { dead = true; break; }
      cx = nx; cy = ny;
    }
    out.push(s);
    if (dead) { while (out.length < K) out.push(null); break; }
    x = cx; y = cy;
  }
  return out;
}

// 我方在飞子弹的预测位置列表（最多 2 发）；foes 为可见敌车（未无敌/未硬直时会被吸收或击毁）
function ownShots(m, map, tick, foes) {
  const out = [];
  for (const s of m.shots) {
    const e = tick - s.fired;
    if (e < 1 || e > 18) continue;
    let x = s.x, y = s.y, dead = false;
    for (let i = 0; i < 3 * e; i++) {
      const nx = x + DD[s.dir][0], ny = y + DD[s.dir][1];
      if (!ib(nx, ny) || isShotT(map[ny][nx])) { dead = true; break; }
      for (const f of foes) {
        if (f.inv > 0 || f.hurt > 0) continue;
        if (nx >= f.x && nx < f.x + 2 && ny >= f.y && ny < f.y + 2) { dead = true; break; }
      }
      if (dead) break;
      x = nx; y = ny;
    }
    if (!dead) out.push({ x, y, dir: s.dir });
  }
  return out;
}

function firingSpots(map, tx, ty) {
  const spots = [];
  for (let y = 0; y <= MYY; y++) for (let x = 0; x <= MYY; x++) {
    if (!tankPass(map, x, y)) continue;
    const vShot = (x === tx || x === tx + 1) &&
      (laneShot(map, x, y, 0, tx, ty) || laneShot(map, x, y, 2, tx, ty));
    const hShot = (y === ty || y === ty + 1) &&
      (laneShot(map, x, y, 1, tx, ty) || laneShot(map, x, y, 3, tx, ty));
    if (!vShot && !hShot) continue;
    const adv = (vShot && x === tx + 1) || (hShot && y === ty + 1);
    spots.push({ x, y, adv });
  }
  return spots;
}

function ringGoals(map, cx, cy) {
  const out = [];
  for (let y = cy - 2; y <= cy + 2; y++) for (let x = cx - 2; x <= cx + 2; x++) {
    if (x < 0 || y < 0 || x > MYY || y > MYY) continue;
    if (Math.max(Math.abs(x - cx), Math.abs(y - cy)) > 2) continue;
    if (tankPass(map, x, y)) out.push({ x, y });
  }
  return out;
}

function bfs(map, goals) {
  const dist = new Int16Array(G * G).fill(30000);
  const qx = [], qy = [];
  for (const g of goals) {
    if (!tankPass(map, g.x, g.y)) continue;
    const i = g.y * G + g.x;
    if (dist[i] !== 0) { dist[i] = 0; qx.push(g.x); qy.push(g.y); }
  }
  for (let h = 0; h < qx.length; h++) {
    const x = qx[h], y = qy[h], nd = dist[y * G + x] + 1;
    for (let d = 0; d < 4; d++) {
      const nx = x + DD[d][0], ny = y + DD[d][1];
      if (!tankPass(map, nx, ny)) continue;
      const ni = ny * G + nx;
      if (nd < dist[ni]) { dist[ni] = nd; qx.push(nx); qy.push(ny); }
    }
  }
  return dist;
}

function rayFirst(map, sx, sy, d, maxD) {
  const m = muzzle(sx, sy, d), vx = DD[d][0], vy = DD[d][1];
  for (let i = 0; i < maxD; i++) {
    const cx = m.x + vx * i, cy = m.y + vy * i;
    if (!ib(cx, cy)) return null;
    if (isShotT(map[cy][cx])) return [cx, cy];
  }
  return null;
}

// 朝 d 射线沿途格集合（敌方可能开火的弹道走廊，供预判性闪避）
function laneCells(map, sx, sy, d, maxD) {
  const s = new Set();
  const m = muzzle(sx, sy, d), vx = DD[d][0], vy = DD[d][1];
  for (let i = 0; i < maxD; i++) {
    const cx = m.x + vx * i, cy = m.y + vy * i;
    if (!ib(cx, cy)) break;
    s.add(pk(cx, cy));
    if (isShotT(map[cy][cx])) break;
  }
  return s;
}

// 安全区内 2x2 站位判定（x,y 为左上角）
function zoneOK(x, y, z) {
  return x >= z.min && y >= z.min && x + 1 <= z.max && y + 1 <= z.max;
}

// 残血撤离目标：安全区内与所有可见敌车距离最远的可站点
function escapeGoal(map, zone, vis) {
  let best = null, bs = -1e9;
  for (let y = zone.min; y <= zone.max - 1; y += 3) {
    for (let x = zone.min; x <= zone.max - 1; x += 3) {
      if (!tankPass(map, x, y) || !zoneOK(x, y, zone)) continue;
      let md = 99;
      for (const e of vis) md = Math.min(md, Math.max(Math.abs(x - e.x), Math.abs(y - e.y)));
      const sc = md * 10 - (Math.abs(x - 12) + Math.abs(y - 12)) * 0.1 + ((x * 31 + y * 17) & 3) * 0.05;
      if (sc > bs) { bs = sc; best = { x, y }; }
    }
  }
  return best ? [best] : [{ x: 12, y: 12 }];
}

// 出区时的回区目标：安全区内圈边界上的可站格
function zoneGoals(map, z) {
  const out = [];
  for (let x = z.min; x <= z.max - 1; x++) {
    for (const y of [z.min, z.max - 1]) {
      if (tankPass(map, x, y) && zoneOK(x, y, z)) out.push({ x, y });
    }
  }
  for (let y = z.min + 1; y <= z.max - 2; y++) {
    for (const x of [z.min, z.max - 1]) {
      if (tankPass(map, x, y) && zoneOK(x, y, z)) out.push({ x, y });
    }
  }
  return out;
}

function decide(state) {
  const m = mem(state);
  const me = state.self, map = state.map;
  if (me.respawnTicks > 0 || me.onField === 0) return { move: 'stay', fire: false, intent: 'hold' };

  const invMe = me.invincibleTicks > 0;
  const zone = state.arena.safeZone;

  // ---- 可见敌车 + 记忆 ----
  const vis = state.radar.tanks || [];
  const foes = vis.map(e => ({ x: e.x, y: e.y, id: e.id, hp: e.hp, inv: e.invincibleTicks, hurt: e.hurtTicks }));
  for (const e of vis) m.foes[e.id] = { x: e.x, y: e.y, dir: e.dir, tick: state.tick };
  const opp = {};
  for (const o of state.opponents || []) opp[o.id] = o;
  // 清理死亡/出局敌人的记忆
  for (const id of Object.keys(m.foes)) {
    const o = opp[id];
    if (o && (o.lives <= 0 || o.status !== 'active')) delete m.foes[id];
    else if (state.tick - m.foes[id].tick > 160) delete m.foes[id];
  }

  // ---- 目标选择：优先残血可击杀，其次近距 ----
  let focus = null, focusScore = 1e9;
  for (const e of vis) {
    const d = Math.max(Math.abs(me.x - e.x), Math.abs(me.y - e.y));
    let sc = d * 2 - (e.hp === 1 ? 10 : 0) - (e.inv > 0 ? 4 : 0) + (e.hurt > 0 ? 3 : 0);
    if (sc < focusScore) { focusScore = sc; focus = e; }
  }
  // 无可见敌车时，用记忆位置当猎物（仅存活对手）
  let huntTgt = null;
  if (!focus) {
    for (const id of Object.keys(m.foes)) {
      const f = m.foes[id], o = opp[id];
      if (!o || o.lives <= 0 || o.status !== 'active') continue;
      const d = Math.max(Math.abs(me.x - f.x), Math.abs(me.y - f.y));
      const sc = d + (state.tick - f.tick) * 0.2;
      if (!huntTgt || sc < huntTgt.sc) huntTgt = { x: f.x, y: f.y, sc, tick: f.tick };
    }
  }

  // ---- 子弹：去重己方（最多 2 发在飞） ----
  const obs = [], seen = new Set();
  for (const b of state.radar.bullets || []) {
    const k = b.x + ',' + b.y + ',' + b.dir;
    if (!seen.has(k)) { seen.add(k); obs.push(b); }
  }
  m.shots = m.shots.filter(s => state.tick - s.fired <= 18);
  const own = ownShots(m, map, state.tick, foes);
  const hostile = [];
  for (const b of obs) {
    let isOwn = false;
    for (const o of own) {
      if (b.dir === o.dir && Math.abs(b.x - o.x) <= 1 && Math.abs(b.y - o.y) <= 1) { isOwn = true; break; }
    }
    if (!isOwn) hostile.push(b);
  }
  // 硬直（hurtTicks>0）期间子弹被吸收、无敌期间子弹穿透：均无需闪避
  const threats = (invMe || me.hurtTicks > 0) ? [] : hostile.map(b => bulletThreats(map, b.x, b.y, b.dir, 4));

  // ---- 敌方瞄准走廊：可见敌车朝向射线 + 近时记忆敌车的末次朝向射线 ----
  const aimLanes = [];
  const visIds = new Set();
  for (const e of vis) {
    visIds.add(e.id);
    if (e.invincibleTicks > 0) continue;
    aimLanes.push(laneCells(map, e.x, e.y, e.dir, 13));
  }
  for (const id of Object.keys(m.foes)) {
    if (visIds.has(id)) continue;
    const f = m.foes[id];
    if (state.tick - f.tick > 14) continue;
    aimLanes.push(laneCells(map, f.x, f.y, f.dir, 13));
  }

  // ---- 导航目标 ----
  const supply = state.arena.supply;
  const supOK = supply && supply.available && supply.expireTick > state.tick + 2;
  const wantRepair = supOK && supply.type === 'repair' && me.hp < me.maxHp;
  const wantRapid = supOK && supply.type === 'rapid' && me.rapidTicks === 0;
  const inZone = zoneOK(me.x, me.y, zone);

  let mode, goals = null, advSet = null;
  if (!inZone) {
    // 出区：优先回安全区（圈外掉血）
    mode = 'zone';
    goals = zoneGoals(map, zone);
  } else if (wantRepair || (wantRapid && !focus)) {
    mode = 'resupply';
    goals = [{ x: supply.x, y: supply.y }];
    if (!tankPass(map, supply.x, supply.y)) goals = ringGoals(map, supply.x, supply.y);
  } else if (focus) {
    mode = 'combat';
    goals = firingSpots(map, focus.x, focus.y);
    if (!goals.length) goals = ringGoals(map, focus.x, focus.y);
    else {
      advSet = new Set();
      for (const s of goals) if (s.adv) advSet.add(pk(s.x, s.y));
      if (!advSet.size) advSet = null;
    }
  } else if (huntTgt && state.tick - huntTgt.tick < 160) {
    mode = 'hunt';
    goals = ringGoals(map, huntTgt.x, huntTgt.y);
    if (!goals.length) goals = [{ x: 12, y: 12 }];
  } else {
    // 无目标：补给点巡逻或安全区中心游走
    mode = 'roam';
    goals = supOK ? [{ x: supply.x, y: supply.y }] : [{ x: 12, y: 12 }];
    if (!tankPass(map, goals[0].x, goals[0].y)) goals = ringGoals(map, 12, 12);
    if (!goals.length) goals = [{ x: 12, y: 12 }];
  }

  const dist = bfs(map, goals);

  // ---- 开火目标：可见、未硬直、未无敌 ----
  let fireTgt = null;
  for (const e of vis) {
    if (e.hurtTicks > 0 || e.invincibleTicks > 0) continue;
    if (!laneShot(map, me.x, me.y, me.dir, e.x, e.y) &&
        ![0,1,2,3].some(d => laneShot(map, me.x, me.y, d, e.x, e.y))) continue;
    if (!fireTgt) fireTgt = e;
    else {
      const d1 = Math.max(Math.abs(me.x - e.x), Math.abs(me.y - e.y));
      const d0 = Math.max(Math.abs(me.x - fireTgt.x), Math.abs(me.y - fireTgt.y));
      if (e.hp === 1 && fireTgt.hp !== 1) fireTgt = e;
      else if ((e.hp === 1) === (fireTgt.hp === 1) && d1 < d0) fireTgt = e;
    }
  }

  // ---- 候选移动评分 ----
  let best = 'stay', bestScore = -1e18;
  for (let i = 0; i < 5; i++) {
    const mv = i < 4 ? MV[i] : 'stay';
    const d = mv === 'stay' ? me.dir : EN[mv];
    let nx = me.x, ny = me.y;
    if (mv !== 'stay' && canEnter(map, me.x, me.y, d, foes)) { nx += DD[d][0]; ny += DD[d][1]; }
    const rc = [pk(nx, ny), pk(nx + 1, ny), pk(nx, ny + 1), pk(nx + 1, ny + 1)];
    let dead = false;
    for (const h of threats) {
      const s0 = h[0];
      if (!s0) continue;
      for (const c of rc) if (s0.has(c)) { dead = true; break; }
      if (dead) break;
    }
    let score;
    if (dead) {
      score = -1e9;
    } else {
      const dd = dist[ny * G + nx];
      score = dd >= 30000 ? -35000 : -dd * 10;
      let fut = 0;
      for (const h of threats) for (let k = 1; k < h.length; k++) {
        const s = h[k];
        if (!s) continue;
        for (const c of rc) if (s.has(c)) { fut++; break; }
      }
      score -= fut * 12;
      // 敌方瞄准走廊：候选 2x2 与任一敌弹道相交即惩罚（残血翻倍）
      let laneHit = 0;
      for (const L of aimLanes) {
        for (const c of rc) if (L.has(c)) { laneHit++; break; }
      }
      if (laneHit) score -= laneHit * (me.hp <= 1 ? 14 : 7);
      // 贴身惩罚：残血时大幅远离可见敌群，满血时小幅保持距离
      if (vis.length) {
        let near = 99;
        for (const e of vis) near = Math.min(near, Math.max(Math.abs(nx - e.x), Math.abs(ny - e.y)));
        if (near <= 3) score -= (me.hp <= 1 ? 14 : 5) * (4 - near);
      }
      // 多敌炮口几何：+1 优势位（我弹中/敌弹不中）加分，
      // -1 劣势位与同列同行（互撞风险）重罚
      for (const e of vis) {
        const bad = nx === e.x - 1 || ny === e.y - 1;
        const same = nx === e.x || ny === e.y;
        const good = nx === e.x + 1 || ny === e.y + 1;
        if (bad) score -= 15;
        else if (same) score -= 5;
        else if (good) score += 8;
      }
      // 瞄准奖励：对火力目标存在直射解 + 朝向（回区时不奖励压上）
      const aimTgt = mode === 'zone' ? null : (focus || fireTgt);
      if (aimTgt) {
        let shotDir = -1;
        for (let dd2 = 0; dd2 < 4; dd2++) {
          if (laneShot(map, nx, ny, dd2, aimTgt.x, aimTgt.y)) { shotDir = dd2; break; }
        }
        if (shotDir >= 0) {
          score += 20;
          if (shotDir === d) score += 15;
        }
        if (advSet && advSet.has(pk(nx, ny))) score += 18;
        const cd = Math.max(Math.abs(nx - aimTgt.x), Math.abs(ny - aimTgt.y));
        if (cd < 3) score -= 5; else if (cd > 10) score -= 3;
      }
      // 区域约束：已在区内时不轻易踏出；贴边给小惩罚
      if (inZone && !zoneOK(nx, ny, zone)) score -= 30;
      else if (inZone && (nx === zone.min || nx === zone.max - 1 || ny === zone.min || ny === zone.max - 1)) score -= 4;
      // 补给目标加成
      if (mode === 'resupply' && nx === supply.x && ny === supply.y) score += 15;
      score += ((state.random + i * 37) & 7) * 0.01;
    }
    if (score > bestScore) { bestScore = score; best = mv; }
  }

  // ---- 开火：当前朝向对任一可击敌车有直射解即开火 ----
  let fire = false;
  let shoot = null;
  for (const e of vis) {
    if (e.hurtTicks > 0 || e.invincibleTicks > 0) continue;
    if (!laneShot(map, me.x, me.y, me.dir, e.x, e.y)) continue;
    if (!shoot) shoot = e;
    else {
      const d1 = Math.max(Math.abs(me.x - e.x), Math.abs(me.y - e.y));
      const d0 = Math.max(Math.abs(me.x - shoot.x), Math.abs(me.y - shoot.y));
      if (e.hp === 1 && shoot.hp !== 1) shoot = e;
      else if ((e.hp === 1) === (shoot.hp === 1) && d1 < d0) shoot = e;
    }
  }
  // 无敌时只在近距窗口开火；残血只对可一击必杀目标开火（开火暴露 8 拍）
  const invOk = t => !invMe || Math.max(Math.abs(me.x - t.x), Math.abs(me.y - t.y)) <= 4;
  if (shoot && me.fireCooldown === 0 && invOk(shoot) && !(me.hp <= 1 && shoot.hp > 1)) {
    fire = true;
  } else if (fireTgt && me.fireCooldown === 0 && invOk(fireTgt) && !(me.hp <= 1 && fireTgt.hp > 1)) {
    // 破墙：无直射解时朝目标方向打砖开路
    const tx = fireTgt.x + 1, ty = fireTgt.y + 1;
    const ddx = tx - (me.x + 1), ddy = ty - (me.y + 1);
    let bd = -1;
    if (Math.abs(ddx) <= 1 && ddy !== 0) bd = ddy < 0 ? 0 : 2;
    else if (Math.abs(ddy) <= 1 && ddx !== 0) bd = ddx < 0 ? 3 : 1;
    if (bd >= 0 && bd === me.dir) {
      const hit = rayFirst(map, me.x, me.y, bd, 14);
      if (hit && map[hit[1]][hit[0]] === 1) fire = true;
    }
  }
  if (fire) {
    const mz = muzzle(me.x, me.y, me.dir);
    m.shots.push({ x: mz.x, y: mz.y, dir: me.dir, fired: state.tick });
  }

  return {
    move: best,
    fire,
    intent: mode === 'resupply' ? 'resupply'
          : mode === 'zone' ? 'retreat'
          : mode === 'roam' ? 'advance'
          : 'pursue',
  };
}
