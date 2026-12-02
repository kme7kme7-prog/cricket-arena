// ============================================================
// swe2-flash · duel v2
// 偏置炮口几何 + 子弹弹道闪避 + BFS 寻路 + 对枪/追击/攻城
// v2: 开火/瞄准目标与导航模式解耦（敌亡或无解时仍可打基地）；
//     瞄准奖励拆分为“在射界内”和“已朝向”；己弹预测计入撞敌；
//     敌人死亡窗口直接转攻城。
// ============================================================
const G = 26, TS = 2, MYY = G - TS;
const DD = [[0,-1],[1,0],[0,1],[-1,0]];
const MV = ['up','right','down','left'];
const EN = {up:0,right:1,down:2,left:3,stay:-1};

let M = null;
function mem(s) {
  if (!M || s.tick < M.tick || M.mapId !== s.mapId) {
    M = { tick: -1, mapId: s.mapId, shots: [], enemyLast: null };
  }
  M.tick = s.tick;
  return M;
}

const pk = (x, y) => y * 32 + x;
const ib = (x, y) => x >= 0 && y >= 0 && x < G && y < G;
const isTankT = t => t === 0 || t === 4;          // 坦克可走：空地/草丛
const isShotT = t => t === 1 || t === 2 || t === 5; // 子弹被挡：砖/钢/基地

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

// applyMove 只检查进入的 2 格；dir 无论是否能走都生效
function canEnter(map, x, y, d, foe) {
  const c = d === 0 ? [[x, y - 1], [x + 1, y - 1]]
          : d === 2 ? [[x, y + 2], [x + 1, y + 2]]
          : d === 3 ? [[x - 1, y], [x - 1, y + 1]]
          : [[x + 2, y], [x + 2, y + 1]];
  for (let i = 0; i < 2; i++) {
    const cx = c[i][0], cy = c[i][1];
    if (!ib(cx, cy) || !isTankT(map[cy][cx])) return false;
    if (foe && cx >= foe.x && cx < foe.x + 2 && cy >= foe.y && cy < foe.y + 2) return false;
  }
  return true;
}

// 从 (sx,sy) 朝 d 开火，弹道能否命中目标 2x2 (tx,ty)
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

// 子弹未来 K 拍每拍扫过的格集合（当前格 + 每拍最多 3 步）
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

// 我方在飞子弹的预测位置（无则 null）；foe 为可见敌车（未无敌时子弹会撞上）
function shotPos(m, map, tick, foe, foeInv) {
  let best = null;
  for (const s of m.shots) {
    const e = tick - s.fired;
    if (e < 1 || e > 10) continue;
    let x = s.x, y = s.y, dead = false;
    for (let i = 0; i < 3 * e; i++) {
      const nx = x + DD[s.dir][0], ny = y + DD[s.dir][1];
      if (!ib(nx, ny) || isShotT(map[ny][nx])) { dead = true; break; }
      if (foe && !foeInv && nx >= foe.x && nx < foe.x + 2 && ny >= foe.y && ny < foe.y + 2) { dead = true; break; }
      x = nx; y = ny;
    }
    if (!dead) best = { x, y, dir: s.dir };
  }
  return best;
}

// 对目标 (tx,ty) 2x2 存在直射解的坦克站位集合；adv=占据 +1 优势位
// （竖直弹列=tx+1 或水平弹行=ty+1：我方弹命中对方，对方任何朝向弹都打不到我方）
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

// 目标周围 Chebyshev<=2 的可站环（兜底目标）
function ringGoals(map, cx, cy) {
  const out = [];
  for (let y = cy - 2; y <= cy + 2; y++) for (let x = cx - 2; x <= cx + 2; x++) {
    if (x < 0 || y < 0 || x > MYY || y > MYY) continue;
    if (Math.max(Math.abs(x - cx), Math.abs(y - cy)) > 2) continue;
    if (tankPass(map, x, y)) out.push({ x, y });
  }
  return out;
}

// BFS 距离场：dist[y*G+x] = 从该站位走到最近目标的步数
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

// 朝 d 射线遇到的第一个被子弹阻挡的格
function rayFirst(map, sx, sy, d, maxD) {
  const m = muzzle(sx, sy, d), vx = DD[d][0], vy = DD[d][1];
  for (let i = 0; i < maxD; i++) {
    const cx = m.x + vx * i, cy = m.y + vy * i;
    if (!ib(cx, cy)) return null;
    if (isShotT(map[cy][cx])) return [cx, cy];
  }
  return null;
}

function decide(state) {
  const m = mem(state);
  const me = state.self, map = state.map;
  if (me.respawnTicks > 0) return { move: 'stay', fire: false, intent: 'hold' };

  const invMe = me.invincibleTicks > 0;

  // ---- 视野：坦克雷达 ∪ 基地雷达 ----
  const foe = state.radar.tanks[0] || state.baseRadar.tanks[0] || null;
  const foeInv = !!(foe && foe.invincibleTicks > 0);
  if (foe) m.enemyLast = { x: foe.x, y: foe.y, dir: foe.dir, tick: state.tick, inv: foeInv };

  // ---- 子弹：去重 + 剔除己方 ----
  const obs = [], seen = new Set();
  const addB = b => {
    const k = b.x + ',' + b.y + ',' + b.dir;
    if (!seen.has(k)) { seen.add(k); obs.push(b); }
  };
  for (const b of state.radar.bullets) addB(b);
  for (const b of state.baseRadar.bullets) addB(b);

  m.shots = m.shots.filter(s => state.tick - s.fired <= 10);
  const own = shotPos(m, map, state.tick, foe, foeInv);
  const hostile = [];
  for (const b of obs) {
    if (own && b.dir === own.dir && Math.abs(b.x - own.x) <= 1 && Math.abs(b.y - own.y) <= 1) continue;
    hostile.push(b);
  }
  const threats = invMe ? [] : hostile.map(b => bulletThreats(map, b.x, b.y, b.dir, 4));

  // ---- 模式与导航目标 ----
  const eb = state.enemyBase;
  const enemyDead = state.enemy.respawnTicks > 0;
  let mode, goals = null, advSet = null;
  if (foe) {
    mode = 'combat';
    goals = firingSpots(map, foe.x, foe.y);
    if (!goals.length) goals = ringGoals(map, foe.x, foe.y);
    else {
      advSet = new Set();
      for (const s of goals) if (s.adv) advSet.add(pk(s.x, s.y));
      if (!advSet.size) advSet = null;
    }
  } else if (!enemyDead && m.enemyLast && state.tick - m.enemyLast.tick < 140) {
    mode = 'hunt';
    goals = ringGoals(map, m.enemyLast.x, m.enemyLast.y);
  } else {
    mode = 'siege';
    goals = firingSpots(map, eb.x, eb.y);
    if (!goals.length) goals = ringGoals(map, eb.x, eb.y);
  }

  const dist = bfs(map, goals);

  if (mode === 'hunt') {
    const di = dist[me.y * G + me.x];
    if (di <= 1 || di >= 30000) m.enemyLast = null;
  }

  // ---- 开火/瞄准目标（与导航模式解耦）----
  // 优先打可见敌车；敌车无敌或未现身时打敌基地。
  const engageTgt = (foe && !foeInv) ? { x: foe.x, y: foe.y } : null;
  const baseReady = eb.hp > 0 && eb.shieldTicks === 0;
  const fireTgt = engageTgt || (baseReady ? { x: eb.x, y: eb.y } : null);
  const aimTgt = engageTgt || { x: eb.x, y: eb.y };

  // ---- 候选移动评分 ----
  let best = 'stay', bestScore = -1e18;
  for (let i = 0; i < 5; i++) {
    const mv = i < 4 ? MV[i] : 'stay';
    const d = mv === 'stay' ? me.dir : EN[mv];
    let nx = me.x, ny = me.y;
    if (mv !== 'stay' && canEnter(map, me.x, me.y, d, foe)) { nx += DD[d][0]; ny += DD[d][1]; }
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
      // 瞄准：新位置存在任一射向目标的解 +20；本步朝向即射击方向再 +15；
      // 优先占 +1 优势位（我方弹命中、对方弹打不到）
      let shotDir = -1;
      if (aimTgt) {
        const tx = aimTgt.x, ty = aimTgt.y;
        for (let dd2 = 0; dd2 < 4; dd2++) {
          if (!laneShot(map, nx, ny, dd2, tx, ty)) continue;
          const isAdv = (dd2 === 0 || dd2 === 2) ? nx === tx + 1 : ny === ty + 1;
          if (isAdv) { shotDir = dd2; break; }
          if (shotDir < 0) shotDir = dd2;
        }
      }
      if (shotDir >= 0) {
        score += 20;
        if (shotDir === d) score += 15;
      }
      if (advSet && advSet.has(pk(nx, ny))) score += 18;
      if (foe) {
        const cd = Math.max(Math.abs(nx - foe.x), Math.abs(ny - foe.y));
        if (cd < 3) score -= 6; else if (cd > 9) score -= 3;
      }
      score += ((state.random + i * 37) & 7) * 0.01;
    }
    if (score > bestScore) { bestScore = score; best = mv; }
  }

  // ---- 开火 ----
  // 无敌时只在近距必杀窗口开火（击杀收益 > 保护收益）
  let fire = false;
  const invFireOk = !invMe || (foe && !foeInv &&
    Math.max(Math.abs(me.x - foe.x), Math.abs(me.y - foe.y)) <= 4);
  if (fireTgt && me.fireCooldown === 0 && invFireOk && !own) {
    if (laneShot(map, me.x, me.y, me.dir, fireTgt.x, fireTgt.y)) {
      fire = true;
    } else {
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
  }
  if (fire) {
    const mz = muzzle(me.x, me.y, me.dir);
    m.shots.push({ x: mz.x, y: mz.y, dir: me.dir, fired: state.tick });
  }

  return {
    move: best,
    fire,
    intent: mode === 'siege' ? 'siege' : mode === 'combat' ? 'pursue' : 'advance',
  };
}
