// provenance: reference/tank-workspace-v2.6/entries/baseline-04/bot.js
'use strict';
// =====================================================================
// 豺（jackal）· 四人坦克乱斗 2.5 参赛 bot
//
// 主线：机会收割。平时贴安全区内缘的掩体锚点观察，让其他人先交火；
// 用「弹道不可达」判定找躲不掉的一枪，优先收残血车（击毁 +2）；
// 补给能安全拿就拿（速射优先），被争夺时只在我明显先到时进场；
// 缩圈前提前站进下一圈；残局按比分与生命决定冒险收割或保守收官。
//
// 实现完全独立：仅依据规则文档与引擎合同（brawl.js/sim.js/常量表）
// 从零编写，未阅读任何内置示例 bot 或其他参赛者的源码。
// 只使用合法 state 与自身历史；顶层记忆只在本地这一场内保留。
// =====================================================================

const N = 26;                            // 地图边长
const DVEC = [[0, -1], [1, 0], [0, 1], [-1, 0]]; // 朝向 0上 1右 2下 3左
const DNAME = ['up', 'right', 'down', 'left'];
const ZONE_SHRINK = 200, ZONE_STEP = 50, ZONE_MAX = 9;
const DODGE_H = 6;        // 躲避求解视界（拍）
const AIM_TICKS = 7;      // 瞄准弹道最多推演的拍数
const LANE_MAXT = 9;      // 威胁弹道最多推演的拍数
const ANCHOR_EVERY = 8;   // 锚点重选周期（拍）
const STUCK_LIMIT = 6;    // 连续无位移判定卡住的拍数

// ------------------------- 每场记忆 -------------------------
// Worker 内跨拍保留；新局靠 tick 回退检测重置，阵亡后重置短期部分。
let M = null;
function freshMemory() {
  return {
    last: -1, lives: 3,
    seen: Object.create(null),   // id -> {x,y,d,tick,hp,mh,inv,hurt,rapid}
    fired: [],                   // 我开过火的记录 {tick,x,y,d}
    plan: -1,                    // 上一拍移动，用于连续性
    stuck: 0, lx: -1, ly: -1,
    tgt: null, tgtTick: -99,     // 目标稳定性
    anchor: null, anchorTick: -99,
    retreatUntil: -1,            // 挨打后强制脱离的截止拍
    lastFireTick: -99,           // 开火后横移（打了就走）
    prevHp: 2,
    shotTick: Object.create(null), // id -> 最近目击其开火的拍（冷却窗口推断）
  };
}

// ------------------------- 区与格 -------------------------
function marginAt(t) {
  if (t < ZONE_SHRINK) return 0;
  return Math.min(ZONE_MAX, 2 + Math.floor((t - ZONE_SHRINK) / ZONE_STEP));
}
function zoneAt(t) { const m = marginAt(t); return { min: m, max: 25 - m, m: m }; }
function inZone(x, y, z) { return x >= z.min && y >= z.min && x + 1 <= z.max && y + 1 <= z.max; }
function bodyFits(x, y) { return x >= 0 && y >= 0 && x <= N - 2 && y <= N - 2; }
function cellPass(map, x, y) {
  if (x < 0 || y < 0 || x >= N || y >= N) return false;
  const t = map[y][x]; return t === 0 || t === 4;
}
function bodyPass(map, x, y) {
  return cellPass(map, x, y) && cellPass(map, x + 1, y) && cellPass(map, x, y + 1) && cellPass(map, x + 1, y + 1);
}
function muzzleOf(x, y, d) {
  if (d === 0) return { x: x, y: y - 1 };
  if (d === 1) return { x: x + 2, y: y };
  if (d === 2) return { x: x, y: y + 2 };
  return { x: x - 1, y: y };
}
function cheb(ax, ay, bx, by) {
  const dx = ax - bx < 0 ? bx - ax : ax - bx;
  const dy = ay - by < 0 ? by - ay : ay - by;
  return dx > dy ? dx : dy;
}
function mix32(n) { n = (n ^ (n >>> 16)) >>> 0; n = Math.imul(n, 0x45d9f3b) >>> 0; return (n ^ (n >>> 16)) >>> 0; }

// ------------------------- 弹道 -------------------------
// 从 (mx,my) 朝 d 推演炮弹格序列。cells[0] 为出膛格（发射拍结算），
// 之后每拍前进 3 格；钢/砖/出界终止（砖被打掉的同时弹消失）；河、草不挡弹。
function laneFor(map, mx, my, d, maxT) {
  const cells = [];
  if (mx < 0 || my < 0 || mx >= N || my >= N) return { cells: cells, end: 'oob' };
  cells.push({ x: mx, y: my });
  const t0 = map[my][mx];
  if (t0 === 2) return { cells: cells, end: 'steel' };
  if (t0 === 1) return { cells: cells, end: 'brick' };
  let cx = mx, cy = my;
  const steps = 3 * maxT;
  for (let i = 1; i <= steps; i++) {
    cx += DVEC[d][0]; cy += DVEC[d][1];
    if (cx < 0 || cy < 0 || cx >= N || cy >= N) return { cells: cells, end: 'wall' };
    const t = map[cy][cx];
    cells.push({ x: cx, y: cy });
    if (t === 2) return { cells: cells, end: 'steel' };
    if (t === 1) return { cells: cells, end: 'brick' };
  }
  return { cells: cells, end: 'range' };
}
// lane 的禁行表（求解器约定）：forb[tau] = 从现在起第 tau-1 拍结算完时，
// 这发弹占据的格子；tau=1 即「本拍我移动完、弹飞完」时的占位（含出膛格）。
// forb[0] 留空不使用。lane 需覆盖到 3*maxTau+1 格。
function laneForb(lane, maxTau) {
  const forb = [[]]; const c = lane.cells;
  for (let tau = 1; tau <= maxTau; tau++) {
    const arr = [];
    const lo = 3 * (tau - 1);
    const hi = Math.min(3 * tau, c.length - 1);
    for (let i = lo; i <= hi; i++) arr.push(c[i]);
    forb.push(arr);
  }
  return forb;
}
function bodyTouchesGrid(px, py, grid) {
  for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) {
    const cx = px + dx, cy = py + dy;
    if (cx >= 0 && cy >= 0 && cx < N && cy < N && grid[cy * N + cx]) return true;
  }
  return false;
}
function listToGrid(list) {
  const g = new Uint8Array(N * N);
  for (let i = 0; i < list.length; i++) {
    const c = list[i];
    if (c.x >= 0 && c.y >= 0 && c.x < N && c.y < N) g[c.y * N + c.x] = 1;
  }
  return g;
}

// ------------------------- 躲避求解 -------------------------
// 时间展开 BFS：从 (sx,sy) 出发，每拍可走/停，避开 forbs[tau]（tau 从 1 起）。
// staticGrid：其他车身占位。返回：
//   alive：是否存在活满整个视界的路线
//   reach：{首步 -> 该首步分支能达到的最深拍}；-1=stay，0..3=四向
//   endLayer：alive 时终层（placement -> 根首步）
function solveEvade(sx, sy, H, forbs, staticGrid, map) {
  const grids = [];
  for (let i = 0; i < forbs.length; i++) grids.push(listToGrid(forbs[i]));
  const key = function (x, y) { return x + y * 25; };
  let layer = new Map(); layer.set(key(sx, sy), -2);
  const reach = Object.create(null);
  for (let tau = 1; tau <= H; tau++) {
    const fb = grids[Math.min(tau, grids.length - 1)];
    const next = new Map();
    layer.forEach(function (fd, pk) {
      const px = pk % 25, py = (pk - px) / 25;
      for (let d = -1; d < 4; d++) {
        let nx = px, ny = py;
        if (d >= 0) {
          nx += DVEC[d][0]; ny += DVEC[d][1];
          if (!bodyFits(nx, ny)) continue;
          if (!bodyPass(map, nx, ny)) continue;
          if (staticGrid && bodyTouchesGrid(nx, ny, staticGrid)) continue;
        }
        if (bodyTouchesGrid(nx, ny, fb)) continue;
        const nk = key(nx, ny);
        if (!next.has(nk)) next.set(nk, fd === -2 ? d : fd);
      }
    });
    if (next.size === 0) return { alive: false, reach: reach, endLayer: null };
    layer = next;
    layer.forEach(function (fd) {
      const k = String(fd);
      if (!(k in reach) || reach[k] < tau) reach[k] = tau;
    });
  }
  return { alive: true, reach: reach, endLayer: layer };
}

// ------------------------- 反向距离场 -------------------------
// goals: 车位数组。dist[w] = w 到最近 goal 的最少拍数（-1 不可达）。
function distField(goals, map, staticGrid) {
  const dist = new Int16Array(N * N).fill(-1);
  let frontier = [];
  for (let i = 0; i < goals.length; i++) {
    const g = goals[i];
    if (!bodyPass(map, g.x, g.y)) continue;
    if (staticGrid && bodyTouchesGrid(g.x, g.y, staticGrid)) continue;
    const k = g.x + g.y * 25;
    if (dist[k] < 0) { dist[k] = 0; frontier.push(g); }
  }
  while (frontier.length) {
    const nxt = [];
    for (let i = 0; i < frontier.length; i++) {
      const v = frontier[i];
      const dv = dist[v.x + v.y * 25];
      for (let d = 0; d < 4; d++) {
        const wx = v.x - DVEC[d][0], wy = v.y - DVEC[d][1];
        if (!bodyFits(wx, wy)) continue;
        const wk = wx + wy * 25;
        if (dist[wk] >= 0) continue;
        if (!bodyPass(map, wx, wy)) continue;
        if (staticGrid && bodyTouchesGrid(wx, wy, staticGrid)) continue;
        dist[wk] = dv + 1;
        nxt.push({ x: wx, y: wy });
      }
    }
    frontier = nxt;
  }
  return dist;
}
// 距离场上下一步：dist*16 + 惩罚最小；平级也走（防抖动）。
function stepToward(dist, x, y, map, staticGrid, pen) {
  const cur = dist[x + y * 25];
  let bestD = -1;
  let bestS = cur >= 0 ? cur * 16 + 8 : 1e9;
  for (let d = 0; d < 4; d++) {
    const nx = x + DVEC[d][0], ny = y + DVEC[d][1];
    if (!bodyFits(nx, ny) || !bodyPass(map, nx, ny)) continue;
    if (staticGrid && bodyTouchesGrid(nx, ny, staticGrid)) continue;
    const dd = dist[nx + ny * 25];
    if (dd < 0) continue;
    const s = dd * 16 + (pen ? (pen[nx + ny * 25] || 0) : 0);
    if (s < bestS) { bestS = s; bestD = d; }
  }
  return bestD;
}

// ------------------------- 感知 -------------------------
function updateSeen(state) {
  const t = state.tick;
  const list = (state.radar && state.radar.tanks) || [];
  for (let i = 0; i < list.length; i++) {
    const e = list[i];
    M.seen[e.id] = { x: e.x, y: e.y, d: e.dir, tick: t, hp: e.hp, mh: e.maxHp, inv: e.invincibleTicks, hurt: e.hurtTicks, rapid: e.rapidTicks };
  }
}
// 用发射历史辨认雷达里的自家弹（雷达无主人字段）。没匹配上且已飞出
// 确认窗口的按已消失处理。返回 {inFlight, threats}
function splitBullets(state) {
  const t = state.tick;
  const bullets = (state.radar && state.radar.bullets) || [];
  const fresh = [];
  for (let i = 0; i < M.fired.length; i++) if (t - M.fired[i].tick <= 14) fresh.push(M.fired[i]);
  M.fired = fresh;
  const used = new Array(bullets.length).fill(false);
  let matched = 0;
  for (let i = 0; i < M.fired.length; i++) {
    const f = M.fired[i];
    const age = t - f.tick;
    const dv = DVEC[f.d];
    for (let j = 0; j < bullets.length; j++) {
      if (used[j]) continue;
      const b = bullets[j];
      if (b.dir !== f.d) continue;
      const along = (b.x - f.x) * dv[0] + (b.y - f.y) * dv[1];
      const cross = Math.abs((b.x - f.x) * dv[1] - (b.y - f.y) * dv[0]);
      // 无遮挡时弹每拍正好走 3 格，位置应精确吻合；有偏差视为碰巧同线的敌弹
      if (cross === 0 && along === 3 * age) { used[j] = true; matched++; break; }
    }
  }
  let inFlight = matched;
  for (let i = 0; i < M.fired.length; i++) if (t - M.fired[i].tick <= 1) inFlight++; // 刚发射还没出确认窗
  const threats = [];
  for (let j = 0; j < bullets.length; j++) if (!used[j]) threats.push(bullets[j]);
  return { inFlight: inFlight, threats: threats };
}
function buildThreats(map, bullets) {
  const out = [];
  for (let i = 0; i < bullets.length; i++) {
    const b = bullets[i];
    const lane = laneFor(map, b.x, b.y, b.dir, LANE_MAXT);
    if (lane.cells.length <= 1) continue;
    out.push({ lane: lane, forb: laneForb(lane, LANE_MAXT) });
  }
  return out;
}
// 可见敌车 + ≤4 拍记忆敌车，视为实体占位（自己的位置不进）。
function buildStatic(state) {
  const g = new Uint8Array(N * N);
  const mark = function (x, y) {
    if (!bodyFits(x, y)) return;
    for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) g[(y + dy) * N + (x + dx)] = 1;
  };
  const list = (state.radar && state.radar.tanks) || [];
  for (let i = 0; i < list.length; i++) mark(list[i].x, list[i].y);
  const t = state.tick;
  for (const id in M.seen) {
    const s = M.seen[id];
    if (t - s.tick > 4 || t - s.tick === 0 && false) continue;
    let visible = false;
    for (let i = 0; i < list.length; i++) if (list[i].id === id) { visible = true; break; }
    if (!visible) mark(s.x, s.y);
  }
  return g;
}

// ------------------------- 瞄准 -------------------------
// 对可见目标分级求射击机会：
//   grade 3=必中残血（可击毁） 2=必中 1=机会弹（节奏窗口/背身/缠斗旁/赌博）
// aggr=true（终盘抢分）时放宽机会弹的闸门。
// 注意：只有 d === self.dir 时本拍才能真的开火，其余作为转向计划。
function findShot(state, map, sx, sy, staticAim, aggr) {
  const res = { d: -1, id: null, grade: -1 };
  const t = state.tick;
  const list = (state.radar && state.radar.tanks) || [];
  if (!list.length) return res;
  // 我方总有效血与目标的对比（换命闸门用）
  const myTotal = state.self.hp + 2 * (state.self.lives - 1);
  const cands = list.slice().sort(function (a, b) {
    const va = (2 - a.hp) * 100 - cheb(a.x, a.y, sx, sy) - (a.rapidTicks > 0 ? 10 : 0);
    const vb = (2 - b.hp) * 100 - cheb(b.x, b.y, sx, sy) - (b.rapidTicks > 0 ? 10 : 0);
    return vb - va;
  }).slice(0, 3);
  for (let ci = 0; ci < cands.length; ci++) {
    const e = cands[ci];
    if (e.invincibleTicks > 0) continue;   // 保护中子弹穿透，浪费
    if (e.hurtTicks >= 2) continue;        // 本拍受击缓冲会吸收
    let tgtLives = 3;
    for (let i = 0; i < (state.scoreboard || []).length; i++) {
      if (state.scoreboard[i].id === e.id) tgtLives = state.scoreboard[i].lives;
    }
    const healthOk = aggr || myTotal >= e.hp + 2 * Math.max(0, tgtLives - 1) || state.self.rapidTicks > 20;
    // 节奏窗口：刚目击它开火（冷却中）或它近旁正有人缠斗
    const inRhythm = (t - (M.shotTick[e.id] || -99) <= 3) ||
      list.some(function (o) { return o.id !== e.id && cheb(o.x, o.y, e.x, e.y) <= 7; });
    for (let d = 0; d < 4; d++) {
      const mz = muzzleOf(sx, sy, d);
      if (mz.x < 0 || mz.y < 0 || mz.x >= N || mz.y >= N) continue;
      const lane = laneFor(map, mz.x, mz.y, d, AIM_TICKS);
      if (lane.cells.length < 3) continue; // 出膛即钢/砖，没意义
      // 弹道是否够得着目标
      let hitIdx = -1;
      for (let i = 1; i < lane.cells.length; i++) {
        const c = lane.cells[i];
        if ((c.x === e.x || c.x === e.x + 1) && (c.y === e.y || c.y === e.y + 1)) { hitIdx = i; break; }
      }
      if (hitIdx < 0) continue;
      const H = Math.max(1, Math.ceil((lane.cells.length - 1) / 3));
      const forb = laneForb(lane, H);
      const r = solveEvade(e.x, e.y, H, forb, staticAim, map);
      const hp1 = e.hp <= 1;
      // 背身：目标没把炮口对准我这条线，还击至少要多花一拍转向
      const backshot = e.dir !== (d + 2) % 4;
      if (!r.alive) {
        const grade = hp1 ? 3 : 2;
        if (grade > res.grade) { res.grade = grade; res.d = d; res.id = e.id; }
      } else if (hp1 && r.surv <= 2 && hitIdx <= 9) {
        if (res.grade < 1) { res.grade = 1; res.d = d; res.id = e.id; }
      } else if (healthOk && hitIdx <= 9 && (inRhythm || backshot || hitIdx <= 7 || aggr || e.hurtTicks === 1 || self.rapidTicks > 30)) {
        // 机会弹：够得着、对齐、对手打不出还手弹
        if (res.grade < 1) { res.grade = 1; res.d = d; res.id = e.id; }
      }
    }
    if (res.grade >= 3) break;
  }
  return res;
}
// 拦截防御：只看当前朝向（开火立即沿当前朝向出膛），2 拍内能否对撞。
function findIntercept(state, map, sx, sy, threats) {
  const d = state.self.dir;
  const mz = muzzleOf(sx, sy, d);
  if (mz.x < 0 || mz.y < 0 || mz.x >= N || mz.y >= N) return false;
  const mine = laneForb(laneFor(map, mz.x, mz.y, d, 2), 2);
  for (let i = 0; i < threats.length; i++) {
    const tf = threats[i].forb;
    for (let tau = 0; tau <= 2; tau++) {
      const arr = tf[Math.min(tau, tf.length - 1)];
      for (let a = 0; a < arr.length; a++) {
        for (let u = 0; u <= 2; u++) {
          const ma = mine[u];
          for (let b = 0; b < ma.length; b++) {
            if (ma[b].x === arr[a].x && ma[b].y === arr[a].y) return true;
          }
        }
      }
    }
  }
  return false;
}

// ------------------------- 补给 -------------------------
function supplyPlan(state, map, sx, sy, staticGrid) {
  const box = state.arena && state.arena.supply;
  const info = { want: 0, dist: null, eta: 1e9 };
  if (!box) return info;
  const t = state.tick;
  const self = state.self;
  if (t + 2 > box.expireTick) return info;              // 快消失不追
  const needRepair = self.hp < self.maxHp;
  if (box.type === 'repair' && !needRepair) return info; // 满甲拾取不消耗
  const goals = [];
  for (let dy = -1; dy <= 0; dy++) for (let dx = -1; dx <= 0; dx++) {
    const gx = box.x + dx, gy = box.y + dy;
    if (bodyFits(gx, gy)) goals.push({ x: gx, y: gy });
  }
  if (!goals.length) return info;
  const dist = distField(goals, map, staticGrid);
  const eta = dist[sx + sy * 25];
  if (eta < 0 || eta + 2 > box.expireTick - t) return info; // 赶不上
  // 争夺评估：可见或新鲜记忆的对手到箱子的直线距离
  let rival = 1e9;
  const list = (state.radar && state.radar.tanks) || [];
  for (let i = 0; i < list.length; i++) {
    const d = Math.abs(list[i].x - box.x) + Math.abs(list[i].y - box.y);
    if (d < rival) rival = d;
  }
  for (const id in M.seen) {
    const s = M.seen[id];
    if (t - s.tick > 10) continue;
    const d = Math.abs(s.x - box.x) + Math.abs(s.y - box.y);
    if (d < rival) rival = d;
  }
  let want = 0;
  if (box.type === 'repair' && needRepair) want = 60 + (self.hp === 1 ? 40 : 0);
  else if (box.type === 'rapid' && self.rapidTicks <= 40) want = 50;
  if (rival <= eta + 2) {
    // 被争夺：只在我明显先到，或残血急需维修时才进
    if (eta + 2 < rival) want = Math.min(want, 40);
    else if (box.type === 'repair' && self.hp === 1 && eta < rival + 4) want = 45;
    else want = 0;
  }
  if (eta > 12) want -= (eta - 12) * 3; // 太远顺路价值下降
  info.want = want; info.dist = dist; info.eta = eta;
  return info;
}

// ------------------------- 锚点 -------------------------
function laneClear(map, x0, y0, dx, dy, len) {
  let cx = x0, cy = y0;
  for (let i = 0; i < len; i++) {
    cx += dx; cy += dy;
    if (cx < 0 || cy < 0 || cx >= N || cy >= N) return true;
    const t = map[cy][cx];
    if (t === 2 || t === 1) return true;
  }
  return false;
}
function pickAnchor(state, map, zone, sx, sy, staticGrid, pulse) {
  const t = state.tick;
  const exList = [];
  const list = (state.radar && state.radar.tanks) || [];
  for (let i = 0; i < list.length; i++) exList.push({ x: list[i].x, y: list[i].y });
  for (const id in M.seen) {
    const s = M.seen[id];
    if (t - s.tick <= 20) exList.push({ x: s.x, y: s.y });
  }
  const box = state.arena && state.arena.supply;
  const cx = (zone.min + zone.max) / 2, cy = (zone.min + zone.max) / 2;
  let best = null, bestS = -1e9;
  for (let y = zone.min; y <= zone.max - 1; y++) for (let x = zone.min; x <= zone.max - 1; x++) {
    if (!bodyPass(map, x, y)) continue;
    if (staticGrid && bodyTouchesGrid(x, y, staticGrid) && !(x === sx && y === sy)) continue;
    let s = 0;
    const edge = Math.min(x - zone.min, zone.max - (x + 1), y - zone.min, zone.max - (y + 1));
    s += edge * 5;                                    // 距圈边裕量
    s -= (Math.abs(x + 0.5 - cx) + Math.abs(y + 0.5 - cy)) * 1.5; // 居中
    let exits = 0;
    for (let d = 0; d < 4; d++) {
      const nx = x + DVEC[d][0], ny = y + DVEC[d][1];
      if (bodyFits(nx, ny) && bodyPass(map, nx, ny) && !(staticGrid && bodyTouchesGrid(nx, ny, staticGrid))) exits++;
    }
    if (exits >= 3) s += 10; else if (exits === 2) s += 2; else s -= 25;
    let cover = 0;
    for (let i = 0; i < exList.length; i++) {
      const e = exList[i];
      const ddx = e.x - x, ddy = e.y - y;
      if (ddx === 0 && ddy === 0) { s -= 40; continue; }
      if (ddx === 0 || ddy === 0) {
        const len = Math.abs(ddx) + Math.abs(ddy);
        if (len <= 14) {
          if (laneClear(map, x, y, Math.sign(ddx), Math.sign(ddy), len)) cover += 8;
          else s -= 14; // 敞开正交射线：被狙风险
        }
      } else cover += 3; // 斜向相对：对方打不到我，我也保留侧翼
    }
    s += Math.min(cover, 30);
    if (!pulse) {
      let grass = false;
      for (let dy = 0; dy < 2 && !grass; dy++) for (let dx = 0; dx < 2; dx++) {
        const gx = x + dx, gy = y + dy;
        if (gx < N && gy < N && map[gy][gx] === 4) { grass = true; break; }
      }
      if (grass) s += 12; // 草丛单向隐匿
    }
    if (box) {
      const bd = Math.abs(x - box.x) + Math.abs(y - box.y);
      // 蹲补给有条件：维修要自己缺甲；速射要自己是已知离得最近的车；
      // 已知敌凑了两辆以上就让人先打，蹲远点收割。
      let crowd = 0, myD = Math.abs(sx - box.x) + Math.abs(sy - box.y), rivalD = 1e9;
      const elist = (state.radar && state.radar.tanks) || [];
      for (let i = 0; i < elist.length; i++) {
        const ed = Math.abs(elist[i].x - box.x) + Math.abs(elist[i].y - box.y);
        if (ed <= 6) crowd++;
        if (ed < rivalD) rivalD = ed;
      }
      for (const id in M.seen) {
        const g = M.seen[id];
        if (t - g.tick > 10) continue;
        const ed = Math.abs(g.x - box.x) + Math.abs(g.y - box.y);
        if (ed <= 6) crowd++;
        if (ed < rivalD) rivalD = ed;
      }
      const needIt = box.type === 'repair' ? state.self.hp < state.self.maxHp : rivalD >= myD;
      if (bd <= 8 && needIt && crowd <= 1) s += (8 - bd) * 2;
      if (bd <= 6 && crowd >= 2) s -= 14;
    }
    s += mix32(((state.random | 0) ^ (x * 7 + y * 131)) >>> 0) % 5;
    if (s > bestS) { bestS = s; best = { x: x, y: y }; }
  }
  return best;
}

// ------------------------- 记分 -------------------------
// -1 = 我比分领先所有活人；+1 = 被所有活人压制。
function leadScore(state) {
  const sb = state.scoreboard || [];
  let mine = null;
  for (let i = 0; i < sb.length; i++) if (sb[i].id === state.self.id) mine = sb[i];
  if (!mine) return 0;
  let worse = 0, alive = 0;
  for (let i = 0; i < sb.length; i++) {
    const r = sb[i];
    if (r.id === mine.id || r.lives <= 0) continue;
    alive++;
    if (r.points > mine.points) worse++;
  }
  return alive ? (worse / alive) * 2 - 1 : 0;
}

// ------------------------- 主逻辑 -------------------------
function think(state) {
  const t = state.tick;
  if (!M || t < M.last) M = freshMemory();
  M.last = t;
  const self = state.self;
  const map = state.map;
  if (self.lives < M.lives) {
    M.fired.length = 0; M.plan = -1; M.stuck = 0;
    M.tgt = null; M.anchor = null; M.anchorTick = -99;
    M.retreatUntil = -1; M.lastFireTick = -99; M.prevHp = self.hp;
  }
  M.lives = self.lives;
  // 挨打检测：hp 下降 -> 借 4 拍缓冲强制脱离 12 拍；hp1 期间持续保持脱离姿态
  if (self.hp < M.prevHp) M.retreatUntil = t + 8;
  if (self.hp > M.prevHp) M.retreatUntil = -1;
  M.prevHp = self.hp;
  const retreating = self.hp === 1 || t < M.retreatUntil;

  const sx = self.x, sy = self.y;
  const zoneNow = zoneAt(t);
  const az = state.arena && state.arena.safeZone;
  let nextShrink;
  if (az && az.nextShrinkTick !== null && az.nextShrinkTick !== undefined) nextShrink = az.nextShrinkTick;
  else if (marginAt(t) >= ZONE_MAX) nextShrink = null;
  else nextShrink = t < ZONE_SHRINK ? ZONE_SHRINK : ZONE_SHRINK + (Math.floor((t - ZONE_SHRINK) / ZONE_STEP) + 1) * ZONE_STEP;
  let zoneNext = zoneNow;
  if (nextShrink !== null && nextShrink <= 599) {
    const m2 = marginAt(Math.min(599, nextShrink));
    zoneNext = { min: m2, max: 25 - m2, m: m2 };
  }
  const shrinkIn = nextShrink !== null ? nextShrink - t : 999;
  const zonePlan = shrinkIn <= 12 ? zoneNext : zoneNow;
  const pulse = !!(state.arena && state.arena.radarPulse);
  const inNow = inZone(sx, sy, zoneNow);
  const inPlan = inZone(sx, sy, zonePlan);

  updateSeen(state);
  const bm = splitBullets(state);
  // 从弹道反推「谁刚开火」：弹沿某车面朝方向的前方（开火后它会移动，
  // 所以横轴容差放宽到 2、纵向 10；冷却 6 拍，这个窗口很有价值）
  for (const b of bm.threats) {
    const list = (state.radar && state.radar.tanks) || [];
    for (let i = 0; i < list.length; i++) {
      const e = list[i];
      if (e.dir !== b.dir) continue;
      const dv = DVEC[e.dir];
      const along = (b.x - e.x) * dv[0] + (b.y - e.y) * dv[1];
      const cross = Math.abs((b.x - e.x) * dv[1] - (b.y - e.y) * dv[0]);
      if (cross <= 2 && along >= 1 && along <= 10) M.shotTick[e.id] = t;
    }
  }
  const threats = buildThreats(map, bm.threats);
  const staticGrid = buildStatic(state);

  const canFire = self.fireCooldown === 0 && bm.inFlight < 2;
  const meHurt = self.hurtTicks >= 2;    // 本拍缓冲吸收子弹
  const meInv = self.invincibleTicks > 0; // 本拍保护：子弹穿透我

  // 卡住检测
  if (sx === M.lx && sy === M.ly) M.stuck++; else M.stuck = 0;
  M.lx = sx; M.ly = sy;

  // 威胁禁行格（tau1/tau2）
  const danger1 = [], danger2 = [];
  for (let i = 0; i < threats.length; i++) {
    const f = threats[i].forb;
    const a1 = f[1], a2 = f[Math.min(2, f.length - 1)];
    for (let k = 0; k < a1.length; k++) danger1.push(a1[k]);
    for (let k = 0; k < a2.length; k++) danger2.push(a2[k]);
  }
  const g1 = listToGrid(danger1);
  const touchD1 = function (x, y) { return bodyTouchesGrid(x, y, g1); };

  // 威胁联合禁行表（躲避求解用）
  let moveD = -1;
  let intent = 'hold';
  let fire = false;
  let dodging = false;

  // ---- A. 弹道生存 ----
  // 缓冲/保护期间子弹伤不到我，不消耗走位去躲。
  // 这里只计算「每个首步能活多深」，最终动作在 F 段绑定检查后定稿。
  let evadeReach = null;
  if (threats.length && !meHurt && !meInv) {
    const forbs = [];
    for (let tau = 0; tau <= DODGE_H; tau++) {
      const arr = [];
      for (let i = 0; i < threats.length; i++) {
        const f = threats[i].forb;
        const src = f[Math.min(tau, f.length - 1)];
        for (let k = 0; k < src.length; k++) arr.push(src[k]);
      }
      forbs.push(arr);
    }
    const r = solveEvade(sx, sy, DODGE_H, forbs, staticGrid, map);
    evadeReach = r.reach;
    // 完全无活路时赌一次对撞拦截
    if (!r.alive && canFire && findIntercept(state, map, sx, sy, threats)) {
      fire = true;
      M.lastFireTick = t;
      const mz = muzzleOf(sx, sy, self.dir);
      M.fired.push({ tick: t, x: mz.x, y: mz.y, d: self.dir });
    }
  }

  // ---- B. 危险区 ----
  if (!dodging) {
    if (!inNow) {
      const goals = [];
      for (let y = zoneNow.min; y <= zoneNow.max - 1; y++) for (let x = zoneNow.min; x <= zoneNow.max - 1; x++) {
        if (bodyPass(map, x, y)) goals.push({ x: x, y: y });
      }
      if (goals.length) {
        const dist = distField(goals, map, staticGrid);
        const pen = new Int16Array(N * N);
        for (let i = 0; i < danger1.length; i++) { const c = danger1[i]; pen[c.y * N + c.x] += 90; }
        for (let i = 0; i < danger2.length; i++) { const c = danger2[i]; pen[c.y * N + c.x] += 40; }
        const d = stepToward(dist, sx, sy, map, staticGrid, pen);
        if (d >= 0) { moveD = d; intent = 'retreat'; }
      }
    } else if (!inPlan) {
      const goals = [];
      for (let y = zonePlan.min; y <= zonePlan.max - 1; y++) for (let x = zonePlan.min; x <= zonePlan.max - 1; x++) {
        if (bodyPass(map, x, y)) goals.push({ x: x, y: y });
      }
      if (goals.length) {
        const dist = distField(goals, map, staticGrid);
        const pen = new Int16Array(N * N);
        for (let i = 0; i < danger1.length; i++) { const c = danger1[i]; pen[c.y * N + c.x] += 90; }
        for (let i = 0; i < danger2.length; i++) { const c = danger2[i]; pen[c.y * N + c.x] += 40; }
        const d = stepToward(dist, sx, sy, map, staticGrid, pen);
        if (d >= 0) { moveD = d; intent = shrinkIn <= 6 ? 'retreat' : 'advance'; }
      }
    }
  }

  // ---- C. 瞄准与开火 ----
  // 开火只沿当前朝向出膛；其他方向的好枪先转过去，下一拍再射。
  // 脱离状态下只收残血（grade 3），不做对枪。终盘落后抢分时放宽闸门。
  const aggr = t >= 450 && leadScore(state) >= 0 && self.hp >= 2;
  const shot = canFire ? findShot(state, map, sx, sy, staticGrid, aggr) : { d: -1, id: null, grade: -1 };
  // 残血收割豁免：撤退中遇到残血/末命目标照样开火（击毁+2 值得）
  let weakKill = false;
  if (shot.id) {
    const vlist = (state.radar && state.radar.tanks) || [];
    for (let i = 0; i < vlist.length; i++) if (vlist[i].id === shot.id) {
      let lv = 3;
      for (let j = 0; j < (state.scoreboard || []).length; j++) if (state.scoreboard[j].id === shot.id) lv = state.scoreboard[j].lives;
      weakKill = vlist[i].hp <= 1 || lv === 1;
    }
  }
  const wantGrade = retreating && !weakKill ? 3 : 1;
  if (shot.grade >= wantGrade) {
    const pointBlankKill = shot.grade === 3;
    const fireNow = shot.d === self.dir && (!meInv || pointBlankKill);
    if (fireNow && (!dodging || pointBlankKill)) {
      fire = true;
      M.lastFireTick = t;
      const mz = muzzleOf(sx, sy, self.dir);
      M.fired.push({ tick: t, x: mz.x, y: mz.y, d: self.dir });
      M.tgt = shot.id; M.tgtTick = t;
      intent = 'pursue';
    } else if (!dodging && canFire) {
      // 转向计划：朝 shot.d 转（原地卡墙转向或顺势位移）
      const nx = sx + DVEC[shot.d][0], ny = sy + DVEC[shot.d][1];
      const displaces = bodyFits(nx, ny) && bodyPass(map, nx, ny) && !(staticGrid && bodyTouchesGrid(nx, ny, staticGrid));
      const safe = !displaces || (inZone(nx, ny, zonePlan) && !touchD1(nx, ny));
      if (safe) { moveD = shot.d; intent = 'flank'; }
    }
  }

  // ---- D. 补给 ----
  if (!dodging && moveD === -1 && inNow) {
    // 近身有敌时先脱离，不当着人面拿补给
    let foeNear = false;
    const vlist = (state.radar && state.radar.tanks) || [];
    const foeGate = self.hp === 1 ? 3 : 5;
    for (let i = 0; i < vlist.length; i++) if (cheb(vlist[i].x, vlist[i].y, sx, sy) <= foeGate) { foeNear = true; break; }
    if (!foeNear) {
      const sp = supplyPlan(state, map, sx, sy, staticGrid);
      if (sp.want > 0 && sp.dist) {
        const d = stepToward(sp.dist, sx, sy, map, staticGrid, null);
        if (d >= 0) { moveD = d; intent = 'resupply'; }
      }
    }
  }

  // ---- E. 交战走位 / 追击 / 锚点 ----
  if (!dodging && moveD === -1) {
    const list = (state.radar && state.radar.tanks) || [];
    // 目标连续性：可见目标优先；刚丢失视线时用 ≤6 拍残影续接，避免雷达边缘
    // 敌人闪现闪没导致交战/锚点两支来回震荡。
    let tgt = null;
    if (list.length) {
      let bestV = -1e9;
      for (let i = 0; i < list.length; i++) {
        const e = list[i];
        let v = (2 - e.hp) * 30 - cheb(e.x, e.y, sx, sy) * 2 - (e.rapidTicks > 0 ? 15 : 0);
        if (e.id === M.tgt && t - M.tgtTick <= 20) v += 12;
        if (v > bestV) { bestV = v; tgt = e; }
      }
    }
    if (tgt) {
      const myLead = leadScore(state);
      const weak = tgt.hp <= 1;
      // 换命闸门：总有效血（装甲+残余命×2）不占优就不贴脸对枪
      const myTotal = self.hp + 2 * (self.lives - 1);
      let tgtLives = 3;
      for (let i = 0; i < (state.scoreboard || []).length; i++) {
        if (state.scoreboard[i].id === tgt.id) tgtLives = state.scoreboard[i].lives;
      }
      const tgtTotal = tgt.hp + 2 * Math.max(0, tgtLives - 1);
      const healthOk = myTotal >= tgtTotal;
      // 距离带：脱离 10 / 残血 9 / 抓弱或落后 4 / 常规 7
      // 距离带：脱离 10 / 残血或血量劣势 9 / 抓弱或落后 4 / 常规 7；终盘按比分攻防
      let band = retreating ? 10 : self.hp === 1 ? 9 : (healthOk ? 7 : 9);
      if (!healthOk) band = Math.max(band, 9);
      if (t >= 450 && self.hp === 2) band = myLead > 0 ? 4 : 9;
      if (self.rapidTicks > 30 && healthOk && !avoidMode) band = Math.min(band, 4);
      // 受击反冲锋：我方缓冲无敌 + 对方刚开火冷却 = 贴脸窗口
      const charging = (meHurt || self.hurtTicks === 1) && healthOk && list.filter(function (o) { return cheb(o.x, o.y, sx, sy) <= 6; }).length <= 1;
      const avoidMode = (retreating || self.hp === 1) && !charging;
      if (charging) band = 2;
      const distT = cheb(tgt.x, tgt.y, sx, sy);
      const displace = t - M.lastFireTick <= 3; // 刚开火：横移出弹道
      // 贴角惩罚：撤退时被逼进墙角=死路
      const cornerPenalty = function (qx, qy) {
        const edge = Math.min(qx, qy, N - 2 - qx, N - 2 - qy);
        return edge <= 1 ? -12 : 0;
      };
      // 兜兜惩罚：候选格的连通开阔区太小就别去（砖墙+钢墙口袋）
      const openArea = function (qx, qy) {
        const seen = new Uint8Array(N * N);
        let cnt = 0;
        const q = [[qx, qy]];
        seen[qy * N + qx] = 1;
        while (q.length && cnt < 18) {
          const c = q.pop();
          cnt++;
          for (let d = 0; d < 4; d++) {
            const nx = c[0] + DVEC[d][0], ny = c[1] + DVEC[d][1];
            if (nx < 0 || ny < 0 || nx >= N || ny >= N || seen[ny * N + nx]) continue;
            if (map[ny][nx] !== 0 && map[ny][nx] !== 4) continue;
            seen[ny * N + nx] = 1;
            q.push([nx, ny]);
          }
        }
        return cnt;
      };
      // 站在可见敌人的正交火线上会被点靶；越近越危险，惩罚按距离放大
      const lanePenalty = function (qx, qy) {
        let p = 0;
        for (let i = 0; i < list.length; i++) {
          const o = list[i];
          const ddx = qx - o.x, ddy = qy - o.y;
          if (ddx !== 0 && ddy !== 0) continue;
          const len = Math.abs(ddx) + Math.abs(ddy);
          if (len === 0 || len > 8) continue;
          if (!laneClear(map, o.x, o.y, Math.sign(ddx), Math.sign(ddy), len)) continue;
          p -= (o.id === tgt.id ? 5 : 9) * (9 - len);
        }
        return p;
      };
      // 距离场已给出撤退步时，跳过贪心块
      if (moveD === -1) {
        let bestD = -1;
        let bestS = -Math.abs(distT - band) * 8 + lanePenalty(sx, sy);
      for (let d = 0; d < 4; d++) {
        const nx = sx + DVEC[d][0], ny = sy + DVEC[d][1];
        if (!bodyFits(nx, ny) || !bodyPass(map, nx, ny)) continue;
        if (staticGrid && bodyTouchesGrid(nx, ny, staticGrid)) continue;
        if (!inZone(nx, ny, zonePlan)) continue;
        if (touchD1(nx, ny)) continue;
        let s = 1;
        const nd = cheb(tgt.x, tgt.y, nx, ny);
        s -= Math.abs(nd - band) * 8;
        const crossNow = Math.min(Math.abs(tgt.x - sx), Math.abs(tgt.y - sy));
        const crossNew = Math.min(Math.abs(tgt.x - nx), Math.abs(tgt.y - ny));
        // 进攻时奖对齐（缩小横轴差）；脱离时反过来：垂直抖出对方弹道
        if (avoidMode) s += (crossNew - crossNow) * 8;
        else {
          s += (crossNow - crossNew) * 6;
          // 主动创造对齐：移动后炮线正压在目标车身上，加分促使转向射击位
          const colAligned = nx === tgt.x || nx === tgt.x + 1;
          const rowAligned = ny === tgt.y || ny === tgt.y + 1;
          if (colAligned && (d === 0 || d === 2)) s += 16;
          else if (rowAligned && (d === 1 || d === 3)) s += 16;
        }
        if (d === M.plan) s += 3;
        if (avoidMode) s -= openArea(nx, ny) < 14 ? 22 : 0;
        s += lanePenalty(nx, ny);
        // 刚开火后，横移出自己弹道所在直线
        if (displace && crossNew > crossNow) s += 12;
        // 脱离姿态：拉开距离 + 掩体贴邻（钢/砖在候选格与目标之间）+ 草丛
        if (avoidMode) {
          if (nd > distT) s += 6;
          s += cornerPenalty(nx, ny);
          if (openArea(nx, ny) < 14) s -= 22;
          const ddx = tgt.x - nx, ddy = tgt.y - ny;
          if (ddx !== 0 && ddy !== 0) s += 4;
          else {
            const len = Math.abs(ddx) + Math.abs(ddy);
            if (len > 0 && laneClear(map, nx, ny, Math.sign(ddx), Math.sign(ddy), len)) s += 10;
          }
          let grass = false;
          for (let gy = ny; gy < ny + 2 && !grass; gy++) for (let gx = nx; gx < nx + 2; gx++) {
            if (gx < N && gy < N && map[gy][gx] === 4) { grass = true; break; }
          }
          if (grass) s += 14;
        }
        if (s > bestS) { bestS = s; bestD = d; }
      }
      if (bestD >= 0) { moveD = bestD; intent = band <= 4 ? 'pursue' : 'flank'; }
      if (distT <= band + 1 && distT >= band - 1 && bestD === -1) intent = retreating ? 'retreat' : 'hold';
      }
      M.tgt = tgt.id; M.tgtTick = t;
    } else {
      // 无可见目标：新鲜残影且我方健康时可短追，否则回锚点
      let ghost = null;
      if (self.hp === 2 && M.tgt && M.seen[M.tgt] && t - M.seen[M.tgt].tick <= 4) ghost = M.seen[M.tgt];
      if (ghost && cheb(ghost.x, ghost.y, sx, sy) <= 8) {
        const dist = distField([{ x: ghost.x, y: ghost.y }], map, staticGrid);
        const d = dist[sx + sy * 25] >= 0 ? stepToward(dist, sx, sy, map, staticGrid, null) : -1;
        if (d >= 0) { moveD = d; intent = 'pursue'; }
      }
      if (moveD === -1) {
        if (!M.anchor || t - M.anchorTick > ANCHOR_EVERY || !inZone(M.anchor.x, M.anchor.y, zonePlan)) {
          M.anchor = pickAnchor(state, map, zonePlan, sx, sy, staticGrid, pulse);
          M.anchorTick = t;
        }
        if (M.anchor) {
          if (M.anchor.x === sx && M.anchor.y === sy) intent = 'hold';
          else {
            const dist = distField([M.anchor], map, staticGrid);
            if (dist[sx + sy * 25] < 0) { M.anchor = null; }
            else {
              const d = stepToward(dist, sx, sy, map, staticGrid, null);
              if (d >= 0) { moveD = d; intent = 'advance'; }
            }
          }
        }
      }
    }
  }

  // ---- F. 卡住解锁、弹道绑定与终检 ----
  if (M.stuck >= STUCK_LIMIT && moveD === M.plan) {
    for (let k = 0; k < 4; k++) {
      const d = (t + k) % 4;
      const nx = sx + DVEC[d][0], ny = sy + DVEC[d][1];
      if (bodyFits(nx, ny) && bodyPass(map, nx, ny) && !(staticGrid && bodyTouchesGrid(nx, ny, staticGrid)) && !touchD1(nx, ny)) { moveD = d; break; }
    }
    M.stuck = 0;
  }
  // 弹道绑定：意向步（含 stay）活不满视界时，强制改走能活最久的首步。
  if (evadeReach !== null) {
    const chosen = String(moveD);
    const reached = evadeReach[chosen] || 0;
    if (reached < DODGE_H) {
      let bd = null, bs = -1;
      for (const kd of ['-1', '0', '1', '2', '3']) {
        const rv = evadeReach[kd] || 0;
        if (rv === 0) continue;
        const sv = rv * 10 + (Number(kd) === M.plan ? 1 : 0);
        if (sv > bs) { bs = sv; bd = Number(kd); }
      }
      if (bd === null) {
        // 没有活满视界的步：选拖得最久的
        for (const kd of ['-1', '0', '1', '2', '3']) {
          const rv = evadeReach[kd] || 0;
          if (rv > bs) { bs = rv; bd = Number(kd); }
        }
      }
      if (bd !== null) { moveD = bd; dodging = true; intent = 'defend'; }
    }
  }
  if (moveD >= 0) {
    const nx = sx + DVEC[moveD][0], ny = sy + DVEC[moveD][1];
    const legal = bodyFits(nx, ny) && bodyPass(map, nx, ny) && !(staticGrid && bodyTouchesGrid(nx, ny, staticGrid));
    if (!legal || (!dodging && touchD1(nx, ny))) moveD = -1;
  }
  M.plan = moveD;
  if (moveD >= 0 && intent === 'hold') intent = 'advance';
  return { move: moveD >= 0 ? DNAME[moveD] : 'stay', fire: !!fire, intent: intent };
}

// ------------------------- 入口 -------------------------
// 任何内部异常都退回合法保底动作，绝不让选手被判异常出局。
function decide(state) {
  try { return think(state); } catch (e) { return { move: 'stay', fire: false, intent: 'hold' }; }
}
