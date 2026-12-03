// minimax-m78-max · 经典双人坦克 bot
// V10（最终稿）：V9 的攻击位评分（路程主导 + 目标迟滞）+ 无敌期「必中才开火」；V11 的拉开站位实测退化已弃用
const G = 26;
const DX = [0, 1, 0, -1];
const DY = [-1, 0, 1, 0];
const MOVE = ['up', 'right', 'down', 'left', 'stay'];
const INF = 1 << 28;
const HIT_NONE = 0, HIT_OUT = 1, HIT_STEEL = 2, HIT_BRICK = 3, HIT_MYBASE = 4, HIT_EBASE = 5, HIT_TANK = 6;

let MEM = null;
let LOF_HIT = 0;
let LOF_DIST = 0;
const SW = { c: new Int32Array(10), n: 0, dead: false, x: 0, y: 0 };
const DANGER = new Uint8Array(G * G);
const THREAT = new Uint8Array(G * G);
const ELINE = new Uint8Array(G * G);
const PEN = new Uint8Array(G * G);
const DIST = new Int32Array(G * G);
const HK = new Int32Array(4096);
const HV = new Int32Array(4096);
let HS = 0;

function hpush(k, v) {
  let i = HS++;
  while (i > 0) {
    const p = (i - 1) >> 1;
    if (HK[p] <= k) break;
    HK[i] = HK[p]; HV[i] = HV[p]; i = p;
  }
  HK[i] = k; HV[i] = v;
}
function hpop() {
  const top = HV[0];
  HS--;
  if (HS > 0) {
    const k = HK[HS], v = HV[HS];
    let i = 0;
    for (;;) {
      let c = 2 * i + 1;
      if (c >= HS) break;
      if (c + 1 < HS && HK[c + 1] < HK[c]) c++;
      if (HK[c] >= k) break;
      HK[i] = HK[c]; HV[i] = HV[c]; i = c;
    }
    HK[i] = k; HV[i] = v;
  }
  return top;
}

function standable(map, x, y) {
  if (x < 0 || y < 0 || x > 24 || y > 24) return false;
  const a = map[y][x], b = map[y][x + 1], c = map[y + 1][x], d = map[y + 1][x + 1];
  return (a === 0 || a === 4) && (b === 0 || b === 4) && (c === 0 || c === 4) && (d === 0 || d === 4);
}
function openCell(map, x, y, foe) {
  if (x < 0 || y < 0 || x >= G || y >= G) return false;
  const t = map[y][x];
  if (t !== 0 && t !== 4) return false;
  if (foe && x >= foe.x && x <= foe.x + 1 && y >= foe.y && y <= foe.y + 1) return false;
  return true;
}
function canMove(map, x, y, d, foe) {
  let ax, ay, bx, by;
  if (d === 0) { ax = x; ay = y - 1; bx = x + 1; by = y - 1; }
  else if (d === 2) { ax = x; ay = y + 2; bx = x + 1; by = y + 2; }
  else if (d === 3) { ax = x - 1; ay = y; bx = x - 1; by = y + 1; }
  else { ax = x + 2; ay = y; bx = x + 2; by = y + 1; }
  return openCell(map, ax, ay, foe) && openCell(map, bx, by, foe);
}

// 一颗子弹在下一拍结算里会扫过的格子（先结算当前格，再飞 3 格）。
function sweep(map, x, y, d, out) {
  out.n = 0;
  let t = map[y][x];
  if (t === 2) { out.dead = true; out.x = x; out.y = y; return out; }
  out.c[out.n++] = x; out.c[out.n++] = y;
  if (t === 1 || t === 5) { out.dead = true; out.x = x; out.y = y; return out; }
  for (let s = 0; s < 3; s++) {
    const nx = x + DX[d], ny = y + DY[d];
    if (nx < 0 || ny < 0 || nx >= G || ny >= G) { out.dead = true; out.x = x; out.y = y; return out; }
    t = map[ny][nx];
    if (t === 2) { out.dead = true; out.x = x; out.y = y; return out; }
    out.c[out.n++] = nx; out.c[out.n++] = ny;
    if (t === 1 || t === 5) { out.dead = true; out.x = nx; out.y = ny; return out; }
    x = nx; y = ny;
  }
  out.dead = false; out.x = x; out.y = y;
  return out;
}

function lineOfFire(map, x, y, d, foe, myB) {
  let cx = x, cy = y;
  if (d === 0) cy -= 1; else if (d === 1) cx += 2; else if (d === 2) cy += 2; else cx -= 1;
  for (let i = 0; i < 27; i++) {
    if (cx < 0 || cy < 0 || cx >= G || cy >= G) { LOF_HIT = HIT_OUT; LOF_DIST = i; return; }
    const t = map[cy][cx];
    if (t === 2) { LOF_HIT = HIT_STEEL; LOF_DIST = i; return; }
    if (t === 5) {
      LOF_DIST = i;
      LOF_HIT = (cx >= myB.x && cx <= myB.x + 1 && cy >= myB.y && cy <= myB.y + 1) ? HIT_MYBASE : HIT_EBASE;
      return;
    }
    if (t === 1) { LOF_HIT = HIT_BRICK; LOF_DIST = i; return; }
    if (foe && cx >= foe.x && cx <= foe.x + 1 && cy >= foe.y && cy <= foe.y + 1) { LOF_HIT = HIT_TANK; LOF_DIST = i; return; }
    cx += DX[d]; cy += DY[d];
  }
  LOF_HIT = HIT_NONE; LOF_DIST = 99;
}

// 忽略砖墙看炮线尽头是什么（用于判断「打掉这块砖值不值」）。
function deepTarget(map, x, y, d, foe, myB) {
  let cx = x, cy = y;
  if (d === 0) cy -= 1; else if (d === 1) cx += 2; else if (d === 2) cy += 2; else cx -= 1;
  for (let i = 0; i < 27; i++) {
    if (cx < 0 || cy < 0 || cx >= G || cy >= G) return HIT_OUT;
    const t = map[cy][cx];
    if (t === 2) return HIT_STEEL;
    if (t === 5) return (cx >= myB.x && cx <= myB.x + 1 && cy >= myB.y && cy <= myB.y + 1) ? HIT_MYBASE : HIT_EBASE;
    if (foe && cx >= foe.x && cx <= foe.x + 1 && cy >= foe.y && cy <= foe.y + 1) return HIT_TANK;
    cx += DX[d]; cy += DY[d];
  }
  return HIT_NONE;
}

// 敌方在 (fx,fy) 朝 d 开火，炮线能否扫到我方 (px,py) 的 2x2。
function foeLineHits(map, px, py, fx, fy, d) {
  let cx = fx, cy = fy;
  if (d === 0) cy -= 1; else if (d === 1) cx += 2; else if (d === 2) cy += 2; else cx -= 1;
  for (let i = 0; i < 27; i++) {
    if (cx < 0 || cy < 0 || cx >= G || cy >= G) return false;
    const t = map[cy][cx];
    if (t === 1 || t === 2 || t === 5) return false;
    if (cx >= px && cx <= px + 1 && cy >= py && cy <= py + 1) return true;
    cx += DX[d]; cy += DY[d];
  }
  return false;
}

// 敌人在 (fx,fy) 朝 d 开火能打到我，且我没有任何一步能离开这条炮线。
function lineTrapped(map, px, py, fx, fy, d) {
  if (!foeLineHits(map, px, py, fx, fy, d)) return false;
  const blocker = { x: fx, y: fy };
  for (let m = 0; m < 4; m++) {
    let qx = px, qy = py;
    if (canMove(map, px, py, m, blocker)) { qx += DX[m]; qy += DY[m]; }
    if (!foeLineHits(map, qx, qy, fx, fy, d)) return false;
  }
  return true;
}

// 被困检测：开火发生在移动之前，所以敌方下一拍能打出的组合只有
// 「原地保持当前朝向」与「本拍挪到 E+d 并在下拍朝 d 开火」共 5 种。
function trappedAt(map, px, py, foe) {
  if (!foe) return false;
  if (lineTrapped(map, px, py, foe.x, foe.y, foe.dir)) return true;
  const me = { x: px, y: py };
  for (let d = 0; d < 4; d++) {
    if (!canMove(map, foe.x, foe.y, d, me)) continue;
    if (lineTrapped(map, px, py, foe.x + DX[d], foe.y + DY[d], d)) return true;
  }
  return false;
}

// 敌方即将复活：把出生点 3x3 邻域都当作潜在敌位做被困检查。
function spawnTrap(map, px, py, sx, sy) {
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const fx = sx + dx, fy = sy + dy;
      if (!standable(map, fx, fy)) continue;
      if (fx < px + 2 && fx + 2 > px && fy < py + 2 && fy + 2 > py) continue;
      for (let d = 0; d < 4; d++) if (lineTrapped(map, px, py, fx, fy, d)) return true;
    }
  }
  return false;
}

const SW2 = { c: new Int32Array(10), n: 0, dead: false, x: 0, y: 0 };

// 我在 (mx,my) 朝 d 开火，敌方本拍有几种走位能躲开这一发（0 = 必中）。
function escapeCount(map, mx, my, d, foe, blocker) {
  let sx = mx, sy = my;
  if (d === 0) sy -= 1; else if (d === 1) sx += 2; else if (d === 2) sy += 2; else sx -= 1;
  if (sx < 0 || sy < 0 || sx >= G || sy >= G) return 5;
  const r = sweep(map, sx, sy, d, SW2);
  let n = 0;
  for (let m = 0; m < 5; m++) {
    let fx = foe.x, fy = foe.y;
    if (m < 4 && canMove(map, foe.x, foe.y, m, blocker)) { fx += DX[m]; fy += DY[m]; }
    let hit = false;
    for (let i = 0; i < r.n; i += 2) {
      if (r.c[i] >= fx && r.c[i] <= fx + 1 && r.c[i + 1] >= fy && r.c[i + 1] <= fy + 1) { hit = true; break; }
    }
    if (!hit) n++;
  }
  return n;
}

function markLine(map, x, y, d, mark, val, stop) {
  let cx = x, cy = y;
  if (d === 0) cy -= 1; else if (d === 1) cx += 2; else if (d === 2) cy += 2; else cx -= 1;
  for (let i = 0; i < 27; i++) {
    if (cx < 0 || cy < 0 || cx >= G || cy >= G) return;
    const t = map[cy][cx];
    if (t === 1 || t === 2 || t === 5) return;
    mark[cy * G + cx] = val;
    if (stop && cx >= stop.x && cx <= stop.x + 1 && cy >= stop.y && cy <= stop.y + 1) return;
    cx += DX[d]; cy += DY[d];
  }
}

function tankMark(mark, x, y) {
  return mark[y * G + x] | mark[y * G + x + 1] | mark[(y + 1) * G + x] | mark[(y + 1) * G + x + 1];
}
function tankDanger(x, y) {
  let m = 99;
  let v = DANGER[y * G + x]; if (v !== 0 && v < m) m = v;
  v = DANGER[y * G + x + 1]; if (v !== 0 && v < m) m = v;
  v = DANGER[(y + 1) * G + x]; if (v !== 0 && v < m) m = v;
  v = DANGER[(y + 1) * G + x + 1]; if (v !== 0 && v < m) m = v;
  return m;
}

function plan(map, gx, gy, foe) {
  DIST.fill(INF);
  HS = 0;
  const gi = gy * G + gx;
  DIST[gi] = 0;
  hpush(0, gi);
  while (HS > 0) {
    const k = HK[0];
    const c = hpop();
    if (k > DIST[c]) continue;
    const cx = c % G, cy = (c - cx) / G;
    for (let d = 0; d < 4; d++) {
      const nx = cx + DX[d], ny = cy + DY[d];
      if (nx < 0 || ny < 0 || nx > 24 || ny > 24) continue;
      if (!standable(map, nx, ny)) continue;
      if (foe && nx < foe.x + 2 && nx + 2 > foe.x && ny < foe.y + 2 && ny + 2 > foe.y) continue;
      const ni = ny * G + nx;
      const nd = k + 1 + PEN[ni];
      if (nd < DIST[ni]) { DIST[ni] = nd; hpush(nd, ni); }
    }
  }
}

// 敌方基地的攻城位（竖直正对）与出生点伏击位（水平侧对）。
function siegeCells(eB) {
  if (eB.y === 0) return [[12, 2, 0], [13, 2, 0], [12, 3, 0], [13, 3, 0]];
  return [[12, 21, 2], [13, 21, 2], [12, 22, 2], [13, 22, 2]];
}
function ambushCells(eB) {
  if (eB.y === 0) return [[10, 2, 1], [9, 2, 1], [15, 2, 3], [16, 2, 3]];
  return [[10, 22, 1], [9, 22, 1], [15, 22, 3], [16, 22, 3]];
}

function pickAttackCell(map, me, foe, myB, maxDist, prev) {
  const cands = [];
  for (let k = 2; k <= 5; k++) {
    for (let v = 0; v < 8; v++) {
      let cx, cy, cd, adv;
      if (v === 0) { cx = foe.x; cy = foe.y + k; cd = 0; adv = 0; }
      else if (v === 1) { cx = foe.x + 1; cy = foe.y + k; cd = 0; adv = 1; }
      else if (v === 2) { cx = foe.x; cy = foe.y - k; cd = 2; adv = 0; }
      else if (v === 3) { cx = foe.x + 1; cy = foe.y - k; cd = 2; adv = 1; }
      else if (v === 4) { cx = foe.x - k; cy = foe.y; cd = 1; adv = 0; }
      else if (v === 5) { cx = foe.x - k; cy = foe.y + 1; cd = 1; adv = 1; }
      else if (v === 6) { cx = foe.x + k; cy = foe.y; cd = 3; adv = 0; }
      else { cx = foe.x + k; cy = foe.y + 1; cd = 3; adv = 1; }
      if (!standable(map, cx, cy)) continue;
      if (cx < foe.x + 2 && cx + 2 > foe.x && cy < foe.y + 2 && cy + 2 > foe.y) continue;
      lineOfFire(map, cx, cy, cd, foe, myB);
      if (LOF_HIT !== HIT_TANK || LOF_DIST > maxDist) continue;
      if (tankDanger(cx, cy) === 1) continue;
      const md = Math.abs(cx - me.x) + Math.abs(cy - me.y);
      let cs = -md * 10 + adv * 30 - LOF_DIST * 6;
      if (prev && prev[0] === cx && prev[1] === cy) cs += 25;   // 迟滞：避免在两个候选间来回抖动
      cands.push(cs, cx, cy, cd);
    }
  }
  // 昂贵项（逃脱数 / 被困）只对便宜分最高的 8 个候选计算
  let bestScore = -1e9, bx = -1, by = -1;
  const n = cands.length / 4;
  for (let i = 0; i < n; i++) {
    let rank = 0;
    const cs = cands[i * 4];
    for (let j = 0; j < n; j++) if (cands[j * 4] > cs) rank++;
    if (rank >= 8) continue;
    const cx = cands[i * 4 + 1], cy = cands[i * 4 + 2], cd = cands[i * 4 + 3];
    let s = cs + (4 - escapeCount(map, cx, cy, cd, foe, null)) * 12;
    if (trappedAt(map, cx, cy, foe)) s -= 400;
    if (s > bestScore) { bestScore = s; bx = cx; by = cy; }
  }
  return bx < 0 ? null : [bx, by];
}

function nearestCell(map, me, cells, foe) {
  let best = 1e9, bx = -1, by = -1;
  for (const c of cells) {
    if (!standable(map, c[0], c[1])) continue;
    if (foe && c[0] < foe.x + 2 && c[0] + 2 > foe.x && c[1] < foe.y + 2 && c[1] + 2 > foe.y) continue;
    const d = Math.abs(c[0] - me.x) + Math.abs(c[1] - me.y);
    if (d < best) { best = d; bx = c[0]; by = c[1]; }
  }
  return bx < 0 ? null : [bx, by];
}

// 站位：离 ref 约 5 格、不暴露在 ref 任何炮线下、不会被困，且最好能反手打到 ref。
// V11 曾用它处理「敌方刚复活」，实测退化（强敌 63.9→44.4），已弃用，保留仅为对照。
function stagingCell(map, me, ref, myB) {
  let best = null, bestS = 1e9;
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      if (!dx && !dy) continue;
      const cx = ref.x + dx * 5, cy = ref.y + dy * 5;
      if (!standable(map, cx, cy)) continue;
      let exposed = false;
      for (let d = 0; d < 4; d++) if (foeLineHits(map, cx, cy, ref.x, ref.y, d)) { exposed = true; break; }
      if (exposed) continue;
      if (trappedAt(map, cx, cy, ref)) continue;
      let s = Math.abs(cx - me.x) + Math.abs(cy - me.y);
      for (let d = 0; d < 4; d++) {
        lineOfFire(map, cx, cy, d, ref, myB);
        if (LOF_HIT === HIT_TANK && LOF_DIST <= 4) { s -= 12; break; }
      }
      if (s < bestS) { bestS = s; best = [cx, cy]; }
    }
  }
  return best;
}

function decide(state) {
  if (!MEM || state.tick === 0 || state.tick <= MEM.tick) {
    MEM = { tick: -1, foe: null, mine: null, foeCdUntil: 0, px: -9, py: -9, stall: 0 };
  }
  MEM.tick = state.tick;
  const me = state.self;
  if (me.respawnTicks > 0) return { move: 'stay', fire: false, intent: 'hold' };
  const map = state.map, myB = state.base, eB = state.enemyBase;

  // 1) 跟踪己方子弹（雷达不带 owner）；连续两拍没在雷达里看到就判定已消失
  if (MEM.mine && MEM.mine.alive) {
    const r = sweep(map, MEM.mine.x, MEM.mine.y, MEM.mine.dir, SW);
    if (r.dead) MEM.mine.alive = false;
    else {
      MEM.mine.x = r.x; MEM.mine.y = r.y; MEM.mine.age++;
      if (MEM.mine.age >= 2 && !MEM.mine.seen) MEM.mine.alive = false;
    }
  }

  // 2) 敌方感知
  let foe = null;
  const rt = state.radar && state.radar.tanks;
  const bt = state.baseRadar && state.baseRadar.tanks;
  if (rt && rt.length) foe = rt[0]; else if (bt && bt.length) foe = bt[0];
  if (foe) MEM.foe = { x: foe.x, y: foe.y, dir: foe.dir, inv: foe.invincibleTicks || 0, tick: state.tick };
  else if (MEM.foe && state.tick - MEM.foe.tick > 60) MEM.foe = null;

  // 3) 子弹危险图
  const bullets = [];
  const seen = new Set();
  const addB = b => {
    if (!b) return;
    if (MEM.mine && MEM.mine.alive && b.x === MEM.mine.x && b.y === MEM.mine.y && b.dir === MEM.mine.dir) {
      MEM.mine.seen = true;
      return;
    }
    const k = b.y * G + b.x;
    if (seen.has(k)) return;
    seen.add(k);
    bullets.push(b);
  };
  if (state.radar && state.radar.bullets) for (const b of state.radar.bullets) addB(b);
  if (state.baseRadar && state.baseRadar.bullets) for (const b of state.baseRadar.bullets) addB(b);
  // 敌弹在飞或刚发射完冷却未到 → 敌方本拍无法开火
  if (bullets.length) MEM.foeCdUntil = state.tick + 8;
  const foeCanFire = bullets.length === 0 && state.tick >= MEM.foeCdUntil;

  DANGER.fill(0);
  for (const b of bullets) {
    let x = b.x, y = b.y;
    for (let k = 1; k <= 4; k++) {
      const r = sweep(map, x, y, b.dir, SW);
      for (let i = 0; i < r.n; i += 2) {
        const idx = r.c[i + 1] * G + r.c[i];
        if (DANGER[idx] === 0 || DANGER[idx] > k) DANGER[idx] = k;
      }
      if (r.dead) break;
      x = r.x; y = r.y;
    }
  }

  // 4) 敌方本拍可能打出的炮线（开火在移动之前，所以用当前朝向）
  THREAT.fill(0);
  ELINE.fill(0);
  if (foe) {
    for (let d = 0; d < 4; d++) markLine(map, foe.x, foe.y, d, ELINE, 1, null);
    if (foeCanFire) {
      let mx = foe.x, my = foe.y;
      if (foe.dir === 0) my -= 1; else if (foe.dir === 1) mx += 2; else if (foe.dir === 2) my += 2; else mx -= 1;
      if (mx >= 0 && my >= 0 && mx < G && my < G) {
        const r = sweep(map, mx, my, foe.dir, SW);
        for (let i = 0; i < r.n; i += 2) THREAT[r.c[i + 1] * G + r.c[i]] = 1;
      }
    }
  }

  // 5) 目标点
  const enemyDead = state.enemy.respawnTicks > 0;
  const respawnSoon = enemyDead && state.enemy.respawnTicks <= 10;
  const baseHitRecent = myB.hp < myB.maxHp && state.tick - myB.lastHitTick < 30;
  const spawnX = eB.y === 0 ? 12 : 12;
  const spawnY = eB.y === 0 ? 2 : 22;
  let mode = 'siege';
  let gx = me.x, gy = me.y;
  if (foe) {
    mode = 'engage';
    const atk = pickAttackCell(map, me, foe, myB, 3, MEM.goal) || pickAttackCell(map, me, foe, myB, 9, MEM.goal);
    if (atk) { gx = atk[0]; gy = atk[1]; } else { gx = foe.x; gy = foe.y; }
  } else if (enemyDead) {
    mode = 'siege';
    const cells = state.enemy.respawnTicks <= 8 ? ambushCells(eB) : siegeCells(eB);
    const c = nearestCell(map, me, cells, null) || nearestCell(map, me, ambushCells(eB), null);
    if (c) { gx = c[0]; gy = c[1]; }
  } else if (baseHitRecent || (bt && bt.length)) {
    mode = 'defend';
    if (MEM.foe) { gx = MEM.foe.x; gy = MEM.foe.y; }
    else {
      const c = nearestCell(map, me, ambushCells(myB), null);
      if (c) { gx = c[0]; gy = c[1]; }
    }
  } else {
    const c = nearestCell(map, me, siegeCells(eB), null) || nearestCell(map, me, ambushCells(eB), null);
    if (c) { gx = c[0]; gy = c[1]; }
  }

  // 6) 路径代价（敌线只作为候选动作的弱偏好，不进路径代价，否则会把绕路代价放大成僵局）
  PEN.fill(0);
  for (let i = 0; i < G * G; i++) {
    let p = 0;
    const dg = DANGER[i];
    if (dg === 2) p += 30; else if (dg === 3) p += 14; else if (dg === 4) p += 6;
    if (THREAT[i]) p += 12;
    PEN[i] = p;
  }
  plan(map, gx, gy, foe);
  MEM.goal = mode === 'engage' && foe ? [gx, gy] : null;

  // 7) 反僵局：长时间原地不动时提高移动意愿
  if (me.x === MEM.px && me.y === MEM.py) MEM.stall++; else { MEM.stall = 0; MEM.px = me.x; MEM.py = me.y; }
  const urgent = MEM.stall >= 8;

  // 8) 候选动作打分
  const baseOpen = eB.shieldTicks <= 1;
  const ghost = me.invincibleTicks > 3;   // 无敌期内子弹会穿过我，可以放心抢位
  const spawnNear = Math.abs(me.x - spawnX) <= 9 && Math.abs(me.y - spawnY) <= 9;
  let bestMove = 4, bestScore = -1e18;
  for (let mi = 0; mi < 5; mi++) {
    let nx = me.x, ny = me.y, nd = me.dir;
    if (mi < 4) {
      nd = mi;
      if (canMove(map, me.x, me.y, mi, foe)) { nx += DX[mi]; ny += DY[mi]; }
    }
    let s = 0;
    const dg = tankDanger(nx, ny);
    if (dg === 1) s -= 1000000;
    else if (dg === 2) s -= 6000;
    else if (dg === 3) s -= 1200;
    else if (dg === 4) s -= 400;
    if (!ghost) {
      if (tankMark(THREAT, nx, ny)) s -= 2500;
      if (foe && trappedAt(map, nx, ny, foe)) s -= 900;
      else if (respawnSoon && spawnNear && spawnTrap(map, nx, ny, spawnX, spawnY)) s -= 900;
    }
    const dv = DIST[ny * G + nx];
    if (dv >= INF) s -= 4000 + (Math.abs(nx - gx) + Math.abs(ny - gy)) * 16;
    else s -= dv * 10;
    // 「下一拍能开火」只作为朝向奖励：不能盖过路径进度，否则会钉死在无效炮位上
    lineOfFire(map, nx, ny, nd, foe, myB);
    if (LOF_HIT === HIT_TANK) {
      s += 20;
      if (escapeCount(map, nx, ny, nd, foe, null) <= 1) s += 10;
    } else if (LOF_HIT === HIT_EBASE) s += baseOpen ? 30 : 10;
    else if (LOF_HIT === HIT_MYBASE) s -= 5000;
    if (!urgent && tankMark(ELINE, nx, ny)) s -= 5;
    if (nx === gx && ny === gy) s += 20;
    if (mi === 4) s += 2; else if (urgent && (nx !== me.x || ny !== me.y)) s += 25;
    s += ((state.random >>> (mi * 3)) & 3) * 0.1;
    if (s > bestScore) { bestScore = s; bestMove = mi; }
  }

  // 9) 开火判定（用移动前的位置与朝向）
  let fire = false;
  if (me.fireCooldown === 0 && !(MEM.mine && MEM.mine.alive)) {
    lineOfFire(map, me.x, me.y, me.dir, foe, myB);
    if (LOF_HIT === HIT_TANK) {
      if (!(foe && foe.invincibleTicks > 0)) {
        // 开火会立刻解除复活保护，所以无敌期内只在必中时才打
        if (me.invincibleTicks > 0) {
          if (escapeCount(map, me.x, me.y, me.dir, foe, null) === 0) fire = true;
        } else fire = true;
      }
    } else if (LOF_HIT === HIT_EBASE) {
      const phase = Math.floor(LOF_DIST / 3) + 1;
      if (eB.shieldTicks <= phase && me.invincibleTicks === 0) fire = true;
    } else if (LOF_HIT === HIT_BRICK) {
      if (me.invincibleTicks === 0) {
        const deep = deepTarget(map, me.x, me.y, me.dir, foe, myB);
        if (deep === HIT_TANK) fire = true;
        else if (deep === HIT_EBASE && eB.shieldTicks <= 2) fire = true;
      }
    }
  }
  if (fire) {
    let mx = me.x, my = me.y;
    if (me.dir === 0) my -= 1; else if (me.dir === 1) mx += 2; else if (me.dir === 2) my += 2; else mx -= 1;
    if (mx >= 0 && my >= 0 && mx < G && my < G) MEM.mine = { x: mx, y: my, dir: me.dir, alive: true, age: 0, seen: false };
  }

  const intent = mode === 'engage' ? 'pursue' : (mode === 'defend' ? 'defend' : 'siege');
  return { move: MOVE[bestMove], fire, intent };
}
