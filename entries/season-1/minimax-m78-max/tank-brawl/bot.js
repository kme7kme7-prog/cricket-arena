// ============================================================
// minimax-m78-max · 四人坦克乱斗（Classic Brawl Tanks 2.6.0）
// v6（最终候选）：v5 + 圈外逃生权重再放大
//
// 关键几何：子弹 1×1 永远从车身较小坐标一侧射出。
//   竖直射击弹列 = me.x，命中要求 tgt.x ∈ {me.x-1, me.x}
//   水平射击弹行 = me.y，命中要求 tgt.y ∈ {me.y-1, me.y}
// 因此 me.x = tgt.x+1（竖直）或 me.y = tgt.y+1（水平）是“单向无伤位”：
// 我能打中对方，对方任何朝向的弹列/弹行都打不到我。
//
// 迭代结论（详见 strategy.md）：
//   v3 起引入"逃生位加权 + 敌车冷却估计"；v4 把杀伤区做成硬禁反而全面变差（43.5%）；
//   v5 回到 v3 的 T0/T1 权重并把毒圈改成硬约束；v6 定位到"圈外 1 格但四周是钢墙"的死袋，
//   把圈外时的导航进度权重从 40 提到 200，压过规划圈的溢出梯度。
//   v7–v10（原地转向瞄准、命中概率模型、目标速度预判）paired 均未超出噪声带，按早停护栏冻结 v6。
//
// 本版结构：
//   1) 危险场 D0/D1/D2：在飞子弹本拍/下拍/再下拍扫过的格（己方子弹按发射记录剔除）；
//   2) 杀伤区 T0/T1：可见敌车按当前朝向本拍可扫到的格 / 下拍任意朝向可扫到的格，
//      冷却估计（超距或踩草现形 = 4 拍内开过火；弹道归属）命中后不计威胁；
//   3) 位置场：缩圈硬约束 + 规划圈 + 威胁位（无逃生位 ×2.5）+ 射击位（单向位 ×1.8 且额外 +45）
//      + 机动性 + 猎点（补给 / 复活预期点 / 圈中心）+ 目标距离；
//   4) 候选动作：安全项硬约束，圈外时导航进度权重放大 200 倍。
// ============================================================
const N = 26, PMAX = 24, PN = 25;
const DX = [0, 1, 0, -1], DY = [-1, 0, 1, 0];
const MV = ['up', 'right', 'down', 'left'];

// 危险场（每拍清零）
const D0 = new Uint8Array(N * N);   // 本拍在飞子弹扫过的格
const D1 = new Uint8Array(N * N);   // 下拍在飞子弹扫过的格
const D2 = new Uint8Array(N * N);   // 再下拍
const T0 = new Uint8Array(N * N);   // 敌车本拍按当前朝向开火可扫到的格（按敌车计数）
const T1 = new Uint8Array(N * N);   // 敌车下拍任意朝向开火可扫到的格（计数）
const FOE = new Uint8Array(N * N);  // 可见敌车占据的格（挡子弹）
const OWN = new Uint8Array(N * N);  // 预测的己方子弹位置（值 = dir+1）
const MARK = new Uint8Array(PN * PN);
const FIELD = new Float32Array(PN * PN);
const OFF = new Float32Array(PN * PN);
const THR = new Float32Array(PN * PN);
const MD = new Int16Array(PN * PN);
const GD = new Int16Array(PN * PN);
const Q = new Int16Array(PN * PN);

let S = null;

function muzzleX(x, d) { return d === 1 ? x + 2 : d === 3 ? x - 1 : x; }
function muzzleY(y, d) { return d === 2 ? y + 2 : d === 0 ? y - 1 : y; }
function inMap(x, y) { return x >= 0 && y >= 0 && x < N && y < N; }
function solidCell(map, x, y) { const t = map[y][x]; return t === 1 || t === 2; }
function touchesGrass(map, x, y) {
  return map[y][x] === 4 || map[y][x + 1] === 4 || map[y + 1][x] === 4 || map[y + 1][x + 1] === 4;
}

// 与引擎 brawlZone 同式的安全区边界：t=200 起 margin=2，之后每 50 拍 +1，上限 9
function zoneMinAt(t) { return t < 200 ? 0 : Math.min(9, 2 + Math.floor((t - 200) / 50)); }
// 车身 (x,y) 超出 margin=m 的圈外的格数（各轴溢出量之和，圈外有梯度）
function zoneOut(x, y, m) {
  const mx = 25 - m;
  return Math.max(0, m - x) + Math.max(0, m - y) + Math.max(0, x + 1 - mx) + Math.max(0, y + 1 - mx);
}
function zoneDepth(x, y, m) {
  const mx = 25 - m;
  return Math.min(x - m, y - m, mx - 1 - x, mx - 1 - y);
}
// 公开出生点（引擎 BRAWL_SPAWNS），用于预测敌车复活位置
const SPAWN = { A: [2, 22], B: [2, 2], C: [22, 2], D: [22, 22] };

// 命中质量：dist 是从炮口格到目标首格的步数；<=3 本拍命中，<=6 下拍命中……
function qOff(d) { return d <= 3 ? 1 : d <= 6 ? 0.62 : d <= 9 ? 0.36 : 0.18; }
function qThr(d) { return d <= 3 ? 1 : d <= 6 ? 0.5 : d <= 9 ? 0.24 : 0.1; }

function hits(grid, x, y) {
  return grid[y * N + x] + grid[y * N + x + 1] + grid[(y + 1) * N + x] + grid[(y + 1) * N + x + 1];
}

// 2×2 车身能否停在 (x,y)：地形不挡车（砖/钢/水），且不压到可见敌车
function standable(map, x, y, vis) {
  if (x < 0 || y < 0 || x > PMAX || y > PMAX) return false;
  const r0 = map[y], r1 = map[y + 1];
  const a = r0[x], b = r0[x + 1], c = r1[x], d = r1[x + 1];
  if (a === 1 || a === 2 || a === 3 || b === 1 || b === 2 || b === 3 ||
      c === 1 || c === 2 || c === 3 || d === 1 || d === 2 || d === 3) return false;
  for (let i = 0; i < vis.length; i++) {
    const f = vis[i];
    if (f.x < x + 2 && f.x + 2 > x && f.y < y + 2 && f.y + 2 > y) return false;
  }
  return true;
}

// 模拟一次扫掠：先结算当前格，再走 steps 格；返回拍末位置下标，-1 表示子弹已消失
function sweep(map, x, y, d, steps, grid) {
  if (!inMap(x, y)) return -1;
  if (solidCell(map, x, y)) return -1;
  if (FOE[y * N + x]) return -1;
  grid[y * N + x] += 1;
  for (let i = 0; i < steps; i++) {
    x += DX[d]; y += DY[d];
    if (!inMap(x, y)) return -1;
    if (solidCell(map, x, y)) return -1;
    if (FOE[y * N + x]) return -1;
    grid[y * N + x] += 1;
  }
  return y * N + x;
}

// 从 (px,py) 朝 d 开火，能否打到 f；返回炮口到目标首格的步数（0=贴脸），-1=打不到
function rayHit(map, px, py, d, f) {
  let x = muzzleX(px, d), y = muzzleY(py, d);
  for (let i = 0; i < N; i++) {
    if (!inMap(x, y)) return -1;
    if (solidCell(map, x, y)) return -1;
    if (x >= f.x && x <= f.x + 1 && y >= f.y && y <= f.y + 1) return i;
    if (FOE[y * N + x]) return -1;
    x += DX[d]; y += DY[d];
  }
  return -1;
}

function bfs(map, sx, sy, vis, out) {
  out.fill(-1);
  let head = 0, tail = 0;
  out[sy * PN + sx] = 0;
  Q[tail++] = sy * PN + sx;
  while (head < tail) {
    const k = Q[head++], x = k % PN, y = (k / PN) | 0, nd = out[k] + 1;
    for (let i = 0; i < 4; i++) {
      const nx = x + DX[i], ny = y + DY[i];
      if (nx < 0 || ny < 0 || nx > PMAX || ny > PMAX) continue;
      const nk = ny * PN + nx;
      if (out[nk] >= 0) continue;
      if (!standable(map, nx, ny, vis)) continue;
      out[nk] = nd;
      Q[tail++] = nk;
    }
  }
}

// 敌车 f 能打到的站位 → 记入 MARK 与 THR
// 对线位只有"向外侧"一个方向能脱线；那个方向被堵就是死位，惩罚 ×2.5
function addThreat(map, f, w, vis) {
  const fx = f.x, fy = f.y;
  let lim, reach;
  // 向上开火：弹列 fx，炮口 (fx, fy-1)
  if (fy - 1 >= 0) {
    lim = fy;
    for (let y = fy - 1; y >= 0; y--) {
      if (solidCell(map, fx, y) || FOE[y * N + fx]) break;
      lim = y;
    }
    reach = fy - lim;
    if (reach > 0) {
      const y0 = Math.max(lim - 1, 0), y1 = Math.min(fy - 1, PMAX);
      for (let px = fx - 1; px <= fx; px++) {
        if (px < 0 || px > PMAX) continue;
        const ex = px === fx ? px + 1 : px - 1;
        for (let py = y0; py <= y1; py++) {
          const k = py * PN + px;
          MARK[k] = 1;
          if (!standable(map, px, py, vis)) continue;
          const esc = standable(map, ex, py, vis);
          THR[k] += w * qThr(fy - py - 2) * (esc ? 1 : 2.5);
        }
      }
    }
  }
  // 向下开火：弹列 fx，炮口 (fx, fy+2)
  if (fy + 2 < N) {
    lim = fy + 1;
    for (let y = fy + 2; y < N; y++) {
      if (solidCell(map, fx, y) || FOE[y * N + fx]) break;
      lim = y;
    }
    reach = lim - (fy + 1);
    if (reach > 0) {
      const y0 = Math.max(fy + 1, 0), y1 = Math.min(lim, PMAX);
      for (let px = fx - 1; px <= fx; px++) {
        if (px < 0 || px > PMAX) continue;
        const ex = px === fx ? px + 1 : px - 1;
        for (let py = y0; py <= y1; py++) {
          const k = py * PN + px;
          MARK[k] = 1;
          if (!standable(map, px, py, vis)) continue;
          const esc = standable(map, ex, py, vis);
          THR[k] += w * qThr(py - fy - 2) * (esc ? 1 : 2.5);
        }
      }
    }
  }
  // 向左开火：弹行 fy，炮口 (fx-1, fy)
  if (fx - 1 >= 0) {
    lim = fx;
    for (let x = fx - 1; x >= 0; x--) {
      if (solidCell(map, x, fy) || FOE[fy * N + x]) break;
      lim = x;
    }
    reach = fx - lim;
    if (reach > 0) {
      const x0 = Math.max(lim - 1, 0), x1 = Math.min(fx - 1, PMAX);
      for (let py = fy - 1; py <= fy; py++) {
        if (py < 0 || py > PMAX) continue;
        const ey = py === fy ? py + 1 : py - 1;
        for (let px = x0; px <= x1; px++) {
          const k = py * PN + px;
          MARK[k] = 1;
          if (!standable(map, px, py, vis)) continue;
          const esc = standable(map, px, ey, vis);
          THR[k] += w * qThr(fx - px - 2) * (esc ? 1 : 2.5);
        }
      }
    }
  }
  // 向右开火：弹行 fy，炮口 (fx+2, fy)
  if (fx + 2 < N) {
    lim = fx + 1;
    for (let x = fx + 2; x < N; x++) {
      if (solidCell(map, x, fy) || FOE[fy * N + x]) break;
      lim = x;
    }
    reach = lim - (fx + 1);
    if (reach > 0) {
      const x0 = Math.max(fx + 1, 0), x1 = Math.min(lim, PMAX);
      for (let py = fy - 1; py <= fy; py++) {
        if (py < 0 || py > PMAX) continue;
        const ey = py === fy ? py + 1 : py - 1;
        for (let px = x0; px <= x1; px++) {
          const k = py * PN + px;
          MARK[k] = 1;
          if (!standable(map, px, py, vis)) continue;
          const esc = standable(map, px, ey, vis);
          THR[k] += w * qThr(px - fx - 2) * (esc ? 1 : 2.5);
        }
      }
    }
  }
}

// 我能打到 f 的站位 → 记入 OFF；若该格不在 MARK 中（f 打不到我）额外加“单向位”奖励
function addOffense(map, f, w, vis) {
  const fx = f.x, fy = f.y;
  let lim;
  for (let ci = 0; ci < 2; ci++) {
    const c = fx + ci;                       // 我的弹列 ∈ {fx, fx+1}
    if (c < 0 || c > PMAX) continue;
    // 我在上方，向下打
    lim = fy;
    for (let y = fy - 1; y >= 0; y--) {
      if (solidCell(map, c, y) || FOE[y * N + c]) break;
      lim = y;
    }
    let y0 = Math.max(lim - 2, 0), y1 = Math.min(fy - 2, PMAX);
    for (let py = y0; py <= y1; py++) {
      const k = py * PN + c;
      if (!standable(map, c, py, vis)) continue;
      OFF[k] += w * qOff(fy - py - 2) * (MARK[k] ? 1 : 1.8);
    }
    // 我在下方，向上打
    lim = fy + 1;
    for (let y = fy + 2; y < N; y++) {
      if (solidCell(map, c, y) || FOE[y * N + c]) break;
      lim = y;
    }
    y0 = Math.max(fy + 2, 0); y1 = Math.min(lim + 1, PMAX);
    for (let py = y0; py <= y1; py++) {
      const k = py * PN + c;
      if (!standable(map, c, py, vis)) continue;
      OFF[k] += w * qOff(py - fy - 2) * (MARK[k] ? 1 : 1.8);
    }
  }
  for (let ri = 0; ri < 2; ri++) {
    const r = fy + ri;                       // 我的弹行 ∈ {fy, fy+1}
    if (r < 0 || r > PMAX) continue;
    // 我在左侧，向右打
    lim = fx;
    for (let x = fx - 1; x >= 0; x--) {
      if (solidCell(map, x, r) || FOE[r * N + x]) break;
      lim = x;
    }
    let x0 = Math.max(lim - 2, 0), x1 = Math.min(fx - 2, PMAX);
    for (let px = x0; px <= x1; px++) {
      const k = r * PN + px;
      if (!standable(map, px, r, vis)) continue;
      OFF[k] += w * qOff(fx - px - 2) * (MARK[k] ? 1 : 1.8);
    }
    // 我在右侧，向左打
    lim = fx + 1;
    for (let x = fx + 2; x < N; x++) {
      if (solidCell(map, x, r) || FOE[r * N + x]) break;
      lim = x;
    }
    x0 = Math.max(fx + 2, 0); x1 = Math.min(lim + 1, PMAX);
    for (let px = x0; px <= x1; px++) {
      const k = r * PN + px;
      if (!standable(map, px, r, vis)) continue;
      OFF[k] += w * qOff(px - fx - 2) * (MARK[k] ? 1 : 1.8);
    }
  }
}

function decide(state) {
  if (!S || state.tick <= S.tick) S = { tick: -1, foes: {}, shots: [], stay: 0 };
  const tick = state.tick, me = state.self, map = state.map;
  const zone = state.arena.safeZone, supply = state.arena.supply;
  S.tick = tick;

  // ---------- 1) 敌情：雷达可见 + 短时记忆 ----------
  for (const row of state.scoreboard) {
    if (row.id === me.id) continue;
    let f = S.foes[row.id];
    if (!f) f = S.foes[row.id] = { id: row.id, x: -1, y: -1, dir: 0, t: -999, hp: 2, inv: 0, hurt: 0,
      vis: false, dead: false, elim: false, lives: 3, pri: 0.55, age: 999, safe: false, respIn: 99 };
    f.lives = row.lives;
    f.elim = row.status === 'eliminated';
    f.dead = f.elim || row.respawnTicks > 0;
    f.respIn = f.dead && !f.elim ? row.respawnTicks : 99;
    f.vis = false;
  }
  for (const e of state.radar.tanks) {
    const f = S.foes[e.id];
    if (!f) continue;
    f.x = e.x; f.y = e.y; f.dir = e.dir; f.hp = e.hp;
    f.inv = e.invincibleTicks; f.hurt = e.hurtTicks;
    f.t = tick; f.vis = true; f.dead = false;
  }
  const foes = [], vis = [];
  for (const id in S.foes) {
    const f = S.foes[id];
    if (f.dead || f.x < 0) continue;
    f.age = tick - f.t;
    if (!f.vis && f.age > 20) continue;
    f.safe = f.inv > 0 || f.hurt >= 2;      // 本拍打不动（hurtTicks 拍首会先减 1）
    f.cool = 0; f.rapid = false;
    foes.push(f);
    if (f.vis) vis.push(f);
  }
  // 目标权重：近、装甲薄、命少、此刻可打
  let target = null, bestPri = -1e9;
  for (const f of foes) {
    const d = Math.max(Math.abs(f.x - me.x), Math.abs(f.y - me.y));
    let p = 100 - d * 5;
    if (f.hp <= 1) p += 35;
    if (f.lives <= 1) p += 25;
    if (f.safe) p -= 55;
    if (!f.vis) p -= 25;
    f.pri = p;
    if (p > bestPri) { bestPri = p; target = f; }
  }
  if (target) target.pri = 100;

  // ---------- 2) 危险场 ----------
  FOE.fill(0);
  for (let i = 0; i < vis.length; i++) {
    const f = vis[i];
    for (let j = 0; j < 2; j++) for (let k = 0; k < 2; k++) {
      const x = f.x + k, y = f.y + j;
      if (inMap(x, y)) FOE[y * N + x] = 1;
    }
  }
  D0.fill(0); D1.fill(0); D2.fill(0); T0.fill(0); T1.fill(0);
  OWN.fill(0);
  for (let i = S.shots.length - 1; i >= 0; i--) {
    const s = S.shots[i], k = tick - s.t;
    if (k > 14) { S.shots.splice(i, 1); continue; }
    if (k < 1) continue;
    let x = s.x, y = s.y, ok = true;
    if (solidCell(map, x, y)) ok = false;
    for (let j = 0; ok && j < 3 * k; j++) {
      x += DX[s.d]; y += DY[s.d];
      if (!inMap(x, y) || solidCell(map, x, y)) ok = false;
    }
    if (ok) OWN[y * N + x] = s.d + 1;
  }
  for (let i = 0; i < state.radar.bullets.length; i++) {
    const b = state.radar.bullets[i];
    if (OWN[b.y * N + b.x] === b.dir + 1) continue;      // 己方子弹，不会打到自己
    const p1 = sweep(map, b.x, b.y, b.dir, 3, D0);
    if (p1 < 0) continue;
    const p2 = sweep(map, p1 % N, (p1 / N) | 0, b.dir, 3, D1);
    if (p2 < 0) continue;
    sweep(map, p2 % N, (p2 / N) | 0, b.dir, 3, D2);
  }
  // ---------- 2b) 估计敌车开火冷却 ----------
  // 超距或踩草仍可见 = 4 拍内开过火（开火全局暴露）；雷达扫场期全图可见，不能这样推断
  const pulse = state.arena.radarPulse;
  for (let i = 0; i < vis.length; i++) {
    const f = vis[i];
    f.rapid = false;
    const dist = Math.max(Math.abs(f.x - me.x), Math.abs(f.y - me.y));
    if (!pulse && (dist > 6 || (dist > 3 && touchesGrass(map, f.x, f.y)))) f.cool = Math.max(f.cool, 2);
  }
  // 弹道归属：子弹恰好落在某敌车炮口射线上 3k 格处 → 该敌车 k 拍前开过火
  for (let i = 0; i < state.radar.bullets.length; i++) {
    const b = state.radar.bullets[i];
    if (OWN[b.y * N + b.x] === b.dir + 1) continue;
    for (let j = 0; j < vis.length; j++) {
      const f = vis[j];
      const mx = muzzleX(f.x, b.dir), my = muzzleY(f.y, b.dir);
      const hx = b.dir === 1 || b.dir === 3;
      const along = hx ? (b.dir === 1 ? b.x - mx : mx - b.x) : (b.dir === 2 ? b.y - my : my - b.y);
      const perp = hx ? b.y - my : b.x - mx;
      if (perp !== 0 || along <= 0 || along % 3 !== 0 || along > 12) continue;
      let ok = true, x = mx, y = my;
      for (let s = 0; s < along; s++) {
        x += DX[b.dir]; y += DY[b.dir];
        if (solidCell(map, x, y)) { ok = false; break; }
      }
      if (ok) f.cool = Math.max(f.cool, 6 - along / 3);
    }
  }
  for (let i = 0; i < vis.length; i++) {
    const f = vis[i];
    if (f.cool <= 0) sweep(map, muzzleX(f.x, f.dir), muzzleY(f.y, f.dir), f.dir, 3, T0);
    if (f.cool <= 1) {
      for (let d = 0; d < 4; d++) sweep(map, muzzleX(f.x, d), muzzleY(f.y, d), d, 3, T1);
    }
  }

  // ---------- 3) 位置场 ----------
  OFF.fill(0); THR.fill(0);
  for (let i = 0; i < foes.length; i++) {
    const f = foes[i];
    MARK.fill(0);
    // 冷却中的敌车本拍打不了人：威胁打折、进攻加成
    const coolK = f.cool >= 3 ? 0.3 : f.cool >= 1 ? 0.6 : 1;
    const w = (f === target ? 1 : 0.55) * coolK;
    addThreat(map, f, w, vis);
    addOffense(map, f, (f === target ? 1 : 0.55) * (f.cool >= 1 ? 1.35 : 1), vis);
  }
  const nz = zone.nextShrinkTick !== null ? zone.nextMin : zone.min;
  const shrinkSoon = zone.nextShrinkTick !== null && zone.nextShrinkTick - tick <= 14;
  const dmgSoon = tick % 10 === 4 || tick % 10 === 5;
  const wantSupply = supply && (supply.available || supply.appearTick - tick <= 25);
  const supplyW = wantSupply
    ? (supply.type === 'repair' ? (me.hp < me.maxHp ? 1 : 0.15) : 1)
    : 0;
  // 规划圈：tick+45 时的安全区，提前向内收敛
  const pm = zoneMinAt(Math.min(599, tick + 45));
  // 猎点：没有可见目标时去哪找仗打
  let hx = (zone.min + zone.max - 1) / 2, hy = hx, hw = 5;
  if (supplyW > 0) { hx = supply.x; hy = supply.y; hw = 8; }
  if (!target) {
    let bestD = 1e9;
    for (const id in S.foes) {
      const f = S.foes[id];
      if (!f.dead || f.elim || f.respIn > 30) continue;
      const sp = SPAWN[id];
      const px = Math.max(pm, Math.min(24 - pm, sp[0])), py = Math.max(pm, Math.min(24 - pm, sp[1]));
      const d = Math.abs(px - me.x) + Math.abs(py - me.y);
      if (d < bestD) { bestD = d; hx = px; hy = py; hw = 7; }
    }
  } else {
    hx = target.x; hy = target.y; hw = 4;
  }
  const prefD = target && target.hp <= 1 ? 5 : 6;
  for (let y = 0; y < PN; y++) {
    for (let x = 0; x < PN; x++) {
      const k = y * PN + x;
      if (!standable(map, x, y, vis)) { FIELD[k] = -1e9; continue; }
      let v = 0;
      const oc = zoneOut(x, y, zone.min);
      if (oc > 0) v -= 2000 + oc * 200 + (dmgSoon ? 800 : 0);
      const op = zoneOut(x, y, pm);
      if (op > 0) v -= 400 + op * 80;
      else v += 10 * Math.min(zoneDepth(x, y, pm), 2);
      if (shrinkSoon && nz > zone.min && zoneOut(x, y, nz) > 0) v -= 150;
      let near = 99, pd = 99;
      for (let i = 0; i < foes.length; i++) {
        const f = foes[i];
        const d = Math.max(Math.abs(f.x - x), Math.abs(f.y - y));
        if (d < near) near = d;
        if (f === target) pd = d;
      }
      // 单向位：能打到人、别人打不到我 —— 贴脸输出也安全
      const oneSided = OFF[k] > 0 && THR[k] === 0;
      if (oneSided) v += 45;
      if (pd < 99) v -= Math.abs(pd - prefD) * 3;
      if (near < 4 && !oneSided) v -= (4 - near) * 22;
      v -= hw * (Math.abs(x - hx) + Math.abs(y - hy));
      if (supplyW > 0) {
        const d = Math.abs(supply.x - x) + Math.abs(supply.y - y);
        v += supplyW * Math.max(0, 70 - d * 6);
      }
      // 机动性：四向可走格数，越少越接近死角
      let open = 0;
      if (x > 0 && standable(map, x - 1, y, vis)) open++;
      if (x < PMAX && standable(map, x + 1, y, vis)) open++;
      if (y > 0 && standable(map, x, y - 1, vis)) open++;
      if (y < PMAX && standable(map, x, y + 1, vis)) open++;
      v += open * 5;
      v += OFF[k] * 30 - THR[k] * 85;
      FIELD[k] = v;
    }
  }
  bfs(map, me.x, me.y, vis, MD);
  let goal = me.y * PN + me.x, goalV = -1e9;
  for (let k = 0; k < PN * PN; k++) {
    if (MD[k] < 0) continue;
    const v = FIELD[k] - MD[k] * 0.5;
    if (v > goalV) { goalV = v; goal = k; }
  }
  bfs(map, goal % PN, (goal / PN) | 0, vis, GD);

  // ---------- 4) 候选动作 ----------
  const outNow = zoneOut(me.x, me.y, zone.min) > 0;
  const outPlan = zoneOut(me.x, me.y, pm) > 0;
  const lam = outNow ? 200 : outPlan ? 30 : 0.6;
  let bestMove = -1, bestScore = -1e18, bestDodge = false;
  for (let mi = -1; mi < 4; mi++) {
    let nx = me.x, ny = me.y, nd = me.dir;
    if (mi >= 0) {
      nx += DX[mi]; ny += DY[mi]; nd = mi;
      if (!standable(map, nx, ny, vis)) continue;
    }
    let s = 0, dodge = false;
    if (hits(D0, nx, ny) > 0) { s -= 100000; dodge = true; }
    const t0 = hits(T0, nx, ny);
    if (t0 > 0) { s -= 1200 + 300 * (t0 - 1); dodge = true; }
    if (hits(D1, nx, ny) > 0) {
      let esc = false;
      for (let d = 0; d < 4 && !esc; d++) {
        const ex = nx + DX[d], ey = ny + DY[d];
        if (standable(map, ex, ey, vis) && hits(D1, ex, ey) === 0) esc = true;
      }
      if (!esc) s -= 40000; else { s -= 110; dodge = true; }
    }
    const t1 = hits(T1, nx, ny);
    if (t1 > 0) {
      s -= 220 + 110 * (t1 - 1);
      // 能否一步走出下拍杀伤区
      let out = false;
      for (let d = 0; d < 4 && !out; d++) {
        const ex = nx + DX[d], ey = ny + DY[d];
        if (standable(map, ex, ey, vis) && hits(T1, ex, ey) === 0) out = true;
      }
      if (!out) s -= 160;
    }
    s += FIELD[ny * PN + nx];
    const g = GD[ny * PN + nx];
    // 已在圈外/规划圈外时，绕路也要出去：进度权重放大
    s -= lam * (g < 0 ? 80 : g);
    // 进攻：下拍以 nd 朝向能否开火命中
    let fv = 0;
    for (let i = 0; i < foes.length; i++) {
      const f = foes[i];
      if (f.safe) continue;
      const h = rayHit(map, nx, ny, nd, f);
      if (h >= 0) fv = Math.max(fv, qOff(h) * f.pri);
    }
    s += fv * 0.9;
    // 反停滞：连续原地不动越久，原地越不值钱
    if (mi < 0) s -= Math.min(90, S.stay * 6);
    if (s > bestScore) { bestScore = s; bestMove = mi; bestDodge = dodge; }
  }
  if (bestMove < 0) bestMove = -1;
  S.stay = bestMove < 0 ? S.stay + 1 : 0;

  // ---------- 5) 开火 ----------
  let fire = false;
  if (me.fireCooldown === 0) {
    let flying = 0;
    for (let i = 0; i < S.shots.length; i++) if (tick - S.shots[i].t >= 1) flying++;
    if (flying < 2) {
      const mx = muzzleX(me.x, me.dir), my = muzzleY(me.y, me.dir);
      if (inMap(mx, my)) {
        let q = 0;
        for (let i = 0; i < foes.length; i++) {
          const f = foes[i];
          if (f.safe) continue;
          const h = rayHit(map, me.x, me.y, me.dir, f);
          if (h >= 0) q = Math.max(q, qOff(h) * f.pri);
        }
        if (q >= 0.3 && (me.invincibleTicks === 0 || q >= 0.6)) fire = true;
      }
    }
  }
  if (fire) S.shots.push({ x: muzzleX(me.x, me.dir), y: muzzleY(me.y, me.dir), d: me.dir, t: tick });

  // ---------- 6) 意图标签 ----------
  const inZone = me.x >= zone.min && me.y >= zone.min && me.x + 1 <= zone.max && me.y + 1 <= zone.max;
  let intent = 'advance';
  if (!inZone) intent = 'retreat';
  else if (bestDodge) intent = 'retreat';
  else if (supplyW > 0 && Math.abs(supply.x - me.x) + Math.abs(supply.y - me.y) <= 6) intent = 'resupply';
  else if (fire) intent = 'pursue';
  else if (bestMove < 0) intent = 'hold';
  else if (target) intent = 'pursue';

  return { move: bestMove < 0 ? 'stay' : MV[bestMove], fire: fire, intent: intent };
}
