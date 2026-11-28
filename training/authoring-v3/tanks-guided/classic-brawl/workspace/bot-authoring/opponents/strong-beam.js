// 经典四人坦克乱斗（2.6.0）公开陪练 · 强敌 · 光束手（4 拍弹道推演与零分配束搜索）
const DX = [0, 1, 0, -1], DY = [-1, 0, 1, 0];
const MV = ['up', 'right', 'down', 'left', 'stay'];
const CELLS = 625, GRID = 26, H = 4;

let M = null;
function fresh() {
  return {
    tick: -100, lives: -1, life: -1,
    seen: Object.create(null),   // id -> {x,y,dir,hp,maxHp,inv,hurt,rapid,lives,tick,vx,vy,motion,lastShot}
    own: [],                     // 我开过的炮 {tick,x,y,dir}（炮口格）
    pending: null,               // 上一拍开火待确认
    visits: new Uint16Array(CELLS),
    target: null, waypoint: 0, stuck: 0, last: null,
  };
}

// ---------------- 基础几何 ----------------
function cheb(ax, ay, bx, by) { const dx = ax - bx < 0 ? bx - ax : ax - bx; const dy = ay - by < 0 ? by - ay : ay - by; return dx > dy ? dx : dy; }
function covers(t, x, y) { return x >= t.x && x < t.x + 2 && y >= t.y && y < t.y + 2; }
function overlap2(ax, ay, bx, by) { return ax < bx + 2 && ax + 2 > bx && ay < by + 2 && ay + 2 > by; }
function bodyFits(x, y) { return x >= 0 && y >= 0 && x <= 24 && y <= 24; }
function cellOk(map, x, y) { const t = map[y][x]; return t === 0 || t === 4; }
function bodyFree(map, x, y) {
  if (!bodyFits(x, y)) return false;
  return cellOk(map, x, y) && cellOk(map, x + 1, y) && cellOk(map, x, y + 1) && cellOk(map, x + 1, y + 1);
}
function muzzle(x, y, d) {
  if (d === 0) return { x: x, y: y - 1 };
  if (d === 1) return { x: x + 2, y: y };
  if (d === 2) return { x: x, y: y + 2 };
  return { x: x - 1, y: y };
}
function kx(x, y) { return y * 25 + x; }
function marginOf(t) { return t < 200 ? 0 : Math.min(9, 2 + Math.floor((t - 200) / 50)); }
function insideM(x, y, m) { return x >= m && y >= m && x <= 24 - m && y <= 24 - m; }

// ---------------- 网格与 BFS ----------------
function buildGrid(map) {
  const free = new Uint8Array(CELLS), exits = new Uint8Array(CELLS);
  for (let y = 0; y < 25; y++) for (let x = 0; x < 25; x++) free[kx(x, y)] = bodyFree(map, x, y) ? 1 : 0;
  for (let y = 0; y < 25; y++) for (let x = 0; x < 25; x++) {
    if (!free[kx(x, y)]) continue;
    let n = 0;
    for (let d = 0; d < 4; d++) { const nx = x + DX[d], ny = y + DY[d]; if (nx >= 0 && ny >= 0 && nx < 25 && ny < 25 && free[kx(nx, ny)]) n++; }
    exits[kx(x, y)] = n;
  }
  return { free: free, exits: exits };
}
function bfs(free, starts) {
  const dist = new Int16Array(CELLS); dist.fill(999);
  const q = new Int16Array(CELLS); let head = 0, tail = 0;
  for (const s of starts) { if (s >= 0 && s < CELLS && dist[s] === 999) { dist[s] = 0; q[tail++] = s; } }
  while (head < tail) {
    const c = q[head++], x = c % 25, y = (c / 25) | 0, dv = dist[c] + 1;
    for (let d = 0; d < 4; d++) {
      const nx = x + DX[d], ny = y + DY[d];
      if (nx < 0 || ny < 0 || nx > 24 || ny > 24) continue;
      const n = kx(nx, ny);
      if (!free[n] || dist[n] !== 999) continue;
      dist[n] = dv; q[tail++] = n;
    }
  }
  return dist;
}

// ---------------- 弹道射线 ----------------
// 从 (x,y) 朝 d 发射，首次命中矩形 e 的飞行拍下标；-1 被地形挡/超程
function rayHit(map, x, y, d, e, limit) {
  let bx = muzzle(x, y, d).x, by = muzzle(x, y, d).y;
  for (let j = 0; j <= limit; j++) {
    if (bx < 0 || by < 0 || bx >= 26 || by >= 26) return -1;
    const t = map[by][bx];
    if (t === 1 || t === 2) return -1;
    if (bx >= e.x && bx < e.x + 2 && by >= e.y && by < e.y + 2) return Math.floor(Math.max(0, j - 1) / 3);
    bx += DX[d]; by += DY[d];
  }
  return -1;
}
// 站在 (x,y) 要朝哪个方向才能打到 e（已对齐才有解）
function facingDir(x, y, e) {
  if (x >= e.x && x <= e.x + 1) { if (y + 1 < e.y) return 2; if (y > e.y + 1) return 0; }
  if (y >= e.y && y <= e.y + 1) { if (x + 1 < e.x) return 1; if (x > e.x + 1) return 3; }
  return -1;
}

// ---------------- 观察 ----------------
function observe(s) {
  const t = s.tick, me = s.self;
  const gap = t - M.tick;
  if (gap !== 1 || me.lives !== M.life) { M.own = []; M.pending = null; M.stuck = 0; M.target = null; }
  if (M.pending && gap === 1 && me.fireCooldown > 0) M.own.push(M.pending);
  M.pending = null;
  // 修剪自弹：预报位置必须仍在 radar 中（出界/被摧则自然消失）
  M.own = M.own.filter(b => {
    const age = t - b.tick;
    if (age >= 9) return false;
    let x = b.x, y = b.y;
    for (let step = 0; step <= age * 3; step++) {
      const terr = (x < 0 || y < 0 || x >= 26 || y >= 26) ? 2 : s.map[y][x];
      if (terr === 1 || terr === 2) return false;
      if (step < age * 3) { x += DX[b.dir]; y += DY[b.dir]; }
    }
    if (Math.max(Math.abs(x - me.x), Math.abs(y - me.y)) > 6) return true;
    return (s.radar.bullets || []).some(v => v.x === x && v.y === y && v.dir === b.dir);
  });
  if (gap === 1 && M.last && M.last.move !== 'stay' && me.x === M.last.x && me.y === M.last.y) M.stuck++; else M.stuck = 0;
  // 公共信息对齐：出局/重生清除记忆
  for (const p of s.opponents || []) {
    const old = M.seen[p.id];
    if (old && (p.lives !== old.lives || p.respawnTicks > 0 || p.status !== 'active')) delete M.seen[p.id];
  }
  for (const e of s.radar.tanks || []) {
    const old = M.seen[e.id], pub = (s.opponents || []).find(p => p.id === e.id);
    let vx = 0, vy = 0, motion = old ? old.motion : 0.5, lastShot = old ? old.lastShot : -99;
    if (old && old.tick === t - 1) {
      vx = e.x - old.x; vy = e.y - old.y;
      if (Math.abs(vx) + Math.abs(vy) > 1) { vx = 0; vy = 0; }
      motion = 0.85 * motion + 0.15 * (Math.abs(vx) + Math.abs(vy));
      // 上一拍对方若开火，弹应出现在 旧炮口+3 格
      const m = muzzle(old.x, old.y, old.dir);
      const bx = m.x + 3 * DX[old.dir], by = m.y + 3 * DY[old.dir];
      const mine = M.own.some(f => {
        const age = t - f.tick, fm = muzzle(f.x, f.y, f.dir);
        return f.dir === old.dir && fm.x + 3 * DX[f.dir] * age === bx && fm.y + 3 * DY[f.dir] * age === by;
      });
      if (!mine && (s.radar.bullets || []).some(v => v.x === bx && v.y === by && v.dir === old.dir)) lastShot = t - 1;
    }
    M.seen[e.id] = { id: e.id, x: e.x, y: e.y, dir: e.dir, hp: e.hp, maxHp: e.maxHp,
      inv: e.invincibleTicks, hurt: e.hurtTicks, rapid: e.rapidTicks, tick: t,
      vx: vx, vy: vy, motion: motion, lastShot: lastShot, lives: pub ? pub.lives : 3 };
  }
  const id = kx(me.x, me.y); if (id >= 0 && id < CELLS) M.visits[id] = Math.min(100, M.visits[id] + 1);
  if (t % 32 === 0) for (let j = 0; j < CELLS; j++) M.visits[j] = M.visits[j] >> 1;
}

// ---------------- 敌人机动模型 ----------------
// ph[k] = 敌人再走 k 拍后的位置分布（ph[0]=当前位置）。
function enemyModels(s) {
  const me = s.self, t = s.tick, out = [];
  for (const e of s.radar.tanks || []) {
    const se = M.seen[e.id]; if (!se) continue;
    const stepPoses = (poses) => {
      const next = new Map(); let total = 0;
      for (const p of poses) for (let d = 0; d < 5; d++) {
        const nx = p.x + (d < 4 ? DX[d] : 0), ny = p.y + (d < 4 ? DY[d] : 0);
        if (!bodyFree(s.map, nx, ny) || overlap2(nx, ny, me.x, me.y)) continue;
        let w = p.w * (d === 4 ? 0.5 + (1 - se.motion) * 1.7 : 0.32);
        if (d < 4 && DX[d] === se.vx && DY[d] === se.vy) w += p.w * 1.7 * se.motion;
        if (d === e.dir) w += p.w * 0.28;
        const key = kx(nx, ny);
        const old = next.get(key); if (old) old.w += w; else next.set(key, { x: nx, y: ny, w: w });
        total += w;
      }
      if (!total) return [{ x: e.x, y: e.y, w: 1 }];
      const arr = Array.from(next.values());
      for (const q of arr) q.w /= total;
      arr.sort((a, b) => b.w - a.w);
      return arr.slice(0, 14);
    };
    const ph = [[{ x: e.x, y: e.y, w: 1 }]];
    for (let k = 1; k <= 3; k++) ph.push(stepPoses(ph[k - 1]));
    const positions = ph[1];
    const cd = se.rapid > 0 ? 4 : 6;
    out.push({ e: se, raw: e, positions: positions, ph: ph, ready: t - se.lastShot >= cd, wait: Math.max(0, cd - (t - se.lastShot)) });
  }
  return out;
}

// ---------------- 子弹弹道推演 → 各拍危险场 ----------------
// bullets: [{x,y,d,p,immune}]；返回 fields[h][cell]（cell=坦克左上角 0..24）
const FLAT = new Uint8Array(676);
const scrRefs = [], scrX = [], scrY = [];
function flights(s, bullets, Hh) {
  for (let y = 0; y < 26; y++) { const row = s.map[y]; for (let x = 0; x < 26; x++) FLAT[y * 26 + x] = row[x]; }
  const fields = [];
  for (let h = 0; h < Hh; h++) fields.push(new Float32Array(CELLS));
  const list = bullets.map(b => ({ x: b.x | 0, y: b.y | 0, d: b.d | 0, p: b.p, immune: b.immune | 0, alive: true }));
  const terr = (x, y) => (x < 0 || y < 0 || x >= 26 || y >= 26) ? 2 : FLAT[y * 26 + x];
  const mark = (h, x, y, p) => {
    for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) {
      const tx = x - dx, ty = y - dy;
      if (tx < 0 || ty < 0 || tx > 24 || ty > 24) continue;
      fields[h][ty * 25 + tx] += p;
    }
  };
  const dieOnTerrain = (b) => {
    const t = terr(b.x, b.y);
    if (t === 2) return true;
    if (t === 1) { FLAT[b.y * 26 + b.x] = 0; return true; }
    return false;
  };
  for (let h = 0; h < Hh; h++) {
    if (s.tick + h >= 600) break;
    // 本拍结算：先地形后对撞（引擎顺序），幸存者标记危险
    for (let i = 0; i < list.length; i++) {
      const b = list[i]; if (!b.alive) continue;
      if (dieOnTerrain(b)) { b.alive = false; continue; }
      for (let j = 0; j < list.length; j++) {
        if (j === i || !list[j].alive) continue;
        if (list[j].x === b.x && list[j].y === b.y) { list[j].alive = false; b.alive = false; break; }
      }
      if (b.alive && b.immune <= h) mark(h, b.x, b.y, b.p);
    }
    // 3 个微步：先算全部落点查对撞，再逐个移动结算地形
    for (let step = 0; step < 3; step++) {
      scrRefs.length = 0; scrX.length = 0; scrY.length = 0;
      for (let i = 0; i < list.length; i++) {
        const b = list[i]; if (b.alive) { scrRefs.push(b); scrX.push(b.x + DX[b.d]); scrY.push(b.y + DY[b.d]); }
      }
      const nm = scrRefs.length;
      for (let i = 0; i < nm; i++) for (let j = i + 1; j < nm; j++) {
        const a = scrRefs[i], c = scrRefs[j];
        if ((scrX[i] === scrX[j] && scrY[i] === scrY[j]) ||
            (scrX[i] === c.x && scrY[i] === c.y && scrX[j] === a.x && scrY[j] === a.y)) { a.alive = false; c.alive = false; }
      }
      for (let k = 0; k < nm; k++) {
        const b = scrRefs[k]; if (!b.alive) continue;
        const mx = scrX[k], my = scrY[k];
        if (mx < 0 || my < 0 || mx >= 26 || my >= 26) { b.alive = false; continue; }
        const t = terr(mx, my);
        if (t === 2) { b.alive = false; continue; }
        if (t === 1) { FLAT[my * 26 + mx] = 0; b.alive = false; continue; }
        b.x = mx; b.y = my;
        if (b.immune <= h) mark(h, b.x, b.y, b.p);
      }
    }
  }
  return fields;
}

// radar 子弹分类：自弹（免疫中）vs 敌弹
function classifyBullets(s) {
  const t = s.tick, out = [];
  for (const b of s.radar.bullets || []) {
    let immune = 0;
    for (const f of M.own) {
      const age = t - f.tick;
      if (age < 0 || age > 9 || f.dir !== b.dir) continue;
      const fm = muzzle(f.x, f.y, f.dir);
      if (fm.x + 3 * DX[f.dir] * age === b.x && fm.y + 3 * DY[f.dir] * age === b.y) { immune = Math.max(0, 3 - age); break; }
    }
    out.push({ x: b.x, y: b.y, d: b.dir, p: 1, immune: immune });
  }
  return out;
}
// 每个就绪敌人的"假设开火"弹道场（在基础弹集合上叠加）
function specFields(s, base, fire, enemies, cache) {
  const out = [];
  for (let i = 0; i < enemies.length; i++) {
    const m = enemies[i];
    if (!m.ready) { out.push(null); continue; }
    const key = i + (fire ? '_f' : '_n');
    if (cache[key]) { out.push(cache[key]); continue; }
    const mm = muzzle(m.e.x, m.e.y, m.e.dir);
    const bullets = base.slice();
    if (fire) bullets.push({ x: muzzle(s.self.x, s.self.y, s.self.dir).x, y: muzzle(s.self.x, s.self.y, s.self.dir).y, d: s.self.dir, p: 1, immune: 3 });
    bullets.push({ x: mm.x, y: mm.y, d: m.e.dir, p: 0.78, immune: 0 });
    const f = flights(s, bullets, H);
    cache[key] = f; out.push(f);
  }
  return out;
}
// 敌人未来可能开火的炮线威胁（按拍）
function futureThreats(s, enemies) {
  const fields = [];
  for (let h = 0; h < H; h++) fields.push(new Float32Array(CELLS));
  const t = s.tick;
  for (const m of enemies) {
    let poses = [{ x: m.e.x, y: m.e.y, d: m.e.dir, w: 1 }];
    for (let h = 1; h < H; h++) {
      const next = new Map();
      for (const p of poses) for (let d = 0; d < 5; d++) {
        let nx = p.x + (d < 4 ? DX[d] : 0), ny = p.y + (d < 4 ? DY[d] : 0), dir = d < 4 ? d : p.d;
        if (!bodyFree(s.map, nx, ny)) { nx = p.x; ny = p.y; }
        const w = p.w * (d === 4 ? 0.20 : d === p.d ? 0.32 : 0.16);
        const key = kx(nx, ny) * 4 + dir;
        const old = next.get(key); if (old) old.w += w; else next.set(key, { x: nx, y: ny, d: dir, w: w });
      }
      poses = Array.from(next.values()).sort((a, b) => b.w - a.w).slice(0, 20);
      if (m.wait > h) continue;
      for (const p of poses) {
        let bx = muzzle(p.x, p.y, p.d).x, by = muzzle(p.x, p.y, p.d).y;
        const used = new Set();
        for (let step = 0; step < 6; step++) {
          if (bx < 0 || by < 0 || bx >= 26 || by >= 26) break;
          const terr = s.map[by][bx];
          if (terr === 1 || terr === 2) break;
          for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) {
            const x = bx - dx, y = by - dy, c = kx(x, y);
            if (x >= 0 && y >= 0 && x < 25 && y < 25 && !used.has(c)) { fields[h][c] += p.w; used.add(c); }
          }
          bx += DX[p.d]; by += DY[p.d];
        }
      }
    }
  }
  return fields;
}

// ---------------- 射击质量 ----------------
// 解析版 rayHit：给定炮口 (bx0,by0)、方向 d、已算好的 blockJ（弹道首个被挡步），
// 返回射线首次进入矩形 [ex,ex+2)×[ey,ey+2) 的格步 j；-1 不可达。
function laneJ(bx0, by0, d, ex, ey, blockJ) {
  const horiz = d === 1 || d === 3;
  let lo, hi;
  if (horiz) {
    if (by0 < ey || by0 > ey + 1) return -1;
    if (d === 1) { lo = ex - bx0; hi = ex + 1 - bx0; } else { lo = bx0 - (ex + 1); hi = bx0 - ex; }
  } else {
    if (bx0 < ex || bx0 > ex + 1) return -1;
    if (d === 2) { lo = ey - by0; hi = ey + 1 - by0; } else { lo = by0 - (ey + 1); hi = by0 - ey; }
  }
  if (lo < 0) lo = 0; if (hi > 11) hi = 11;
  if (lo > hi || lo >= blockJ) return -1;
  return lo;
}
// 子弹 delay 拍后开火、再飞 hk 拍命中 → 评估敌人 ph[clamp(delay+hk,1,3)] 分布
function shotQuality(s, x, y, d, enemies, delay) {
  let bx0, by0;
  if (d === 0) { bx0 = x; by0 = y - 1; } else if (d === 1) { bx0 = x + 2; by0 = y; }
  else if (d === 2) { bx0 = x; by0 = y + 2; } else { bx0 = x - 1; by0 = y; }
  let blockJ = 12;
  for (let j = 0; j <= 11; j++) {
    const bx = bx0 + j * DX[d], by = by0 + j * DY[d];
    if (bx < 0 || by < 0 || bx >= 26 || by >= 26) { blockJ = j; break; }
    const t = s.map[by][bx];
    if (t === 1 || t === 2) { blockJ = j; break; }
  }
  let value = 0;
  for (const m of enemies) {
    const e = m.e;
    const j0 = laneJ(bx0, by0, d, e.x, e.y, blockJ);
    const hk0 = j0 < 0 ? -1 : Math.floor(Math.max(0, j0 - 1) / 3);
    const j = Math.max(1, Math.min(delay + hk0 + 1, 3));
    const poses = m.ph ? m.ph[j] : m.positions;
    let p = 0;
    for (const q of poses) {
      const jq = laneJ(bx0, by0, d, q.x, q.y, blockJ);
      if (jq < 0) continue;
      const h = Math.floor(Math.max(0, jq - 1) / 3);
      if (s.tick + delay + h >= 600 || e.hurt > delay + h + 1) continue;
      const inv = e.inv > delay + h ? 0.12 : 1;
      p += q.w * Math.pow(0.62, h) * inv;
    }
    value += p * (e.hp === 1 ? 2.6 : 1) * (e.id === M.target ? 1.08 : 1);
  }
  return Math.min(3, value);
}
// 某位置被敌人炮线覆盖的暴露度
function exposure(s, x, y, enemies, h) {
  let v = 0;
  for (const m of enemies) {
    if (m.wait > h + 1) continue;
    const d = facingDir(m.e.x, m.e.y, { x: x, y: y });
    if (d < 0) continue;
    const flight = rayHit(s.map, m.e.x, m.e.y, d, { x: x, y: y }, 10);
    if (flight < 0) continue;
    v += (d === m.e.dir ? 1 : 0.4) * Math.pow(0.64, flight);
  }
  return v;
}

// ---------------- 目标格全局评分 ----------------
function pickGoal(s, grid, enemies) {
  const me = s.self, t = s.tick;
  const from = bfs(grid.free, [kx(me.x, me.y)]);
  const margin = marginOf(t + 35);
  const safe = [];
  for (let y = margin; y <= 24 - margin; y++) for (let x = margin; x <= 24 - margin; x++) {
    const n = kx(x, y); if (grid.free[n]) safe.push(n);
  }
  const inward = bfs(grid.free, safe.length ? safe : [kx(12, 12)]);
  const own = (s.scoreboard || []).find(r => r.id === me.id);
  const rivals = (s.opponents || []).filter(p => p.status === 'active' && p.lives > 0);
  let lead = -999;
  if (own) { let top = 0; for (const r of rivals) if (r.points > top) top = r.points; lead = own.points - Math.max(0, top); }
  const defensive = (lead > 0 && t > 260) || (lead >= 3 && t > 160) || (me.lives === 1 && lead > 0);
  const contacts = Object.values(M.seen).filter(e => t - e.tick < 25);
  let target = null, bestT = -1e9;
  for (const e of contacts) {
    const dist = Math.abs(e.x - me.x) + Math.abs(e.y - me.y);
    const score = 16 - dist + (e.hp === 1 ? 5 : 0) + (e.id === M.target ? 4 : 0) - (t - e.tick) * 0.6 - (e.inv > 3 ? 8 : 0);
    if (score > bestT) { bestT = score; target = e; }
  }
  M.target = target ? target.id : null;
  const box = s.arena && s.arena.supply;
  const desiredBox = box && t < box.expireTick && ((box.type === 'repair' && me.hp < 2) || (box.type === 'rapid' && me.rapidTicks < 15));
  const patrol = [[8, 8], [16, 8], [16, 16], [8, 16], [12, 12]];
  let way = patrol[M.waypoint % patrol.length];
  if (Math.abs(me.x - way[0]) + Math.abs(me.y - way[1]) < 2) { M.waypoint++; way = patrol[M.waypoint % patrol.length]; }
  let goal = kx(me.x, me.y), scoreBest = -1e9, intent = 'advance', bestSupply = 0;
  for (let y = 0; y < 25; y++) for (let x = 0; x < 25; x++) {
    const n = kx(x, y), dist = from[n];
    if (!grid.free[n] || dist > 40) continue;
    let v = -0.82 * dist - M.visits[n] * 0.16;
    if (!insideM(x, y, margin)) v -= 90 + 12 * inward[n];
    v += grid.exits[n] * 0.7;
    let attack = -999, minDist = 99, threats = 0;
    for (const e of contacts) {
      const r = Math.abs(e.x - x) + Math.abs(e.y - y), age = t - e.tick;
      if (r < minDist) minDist = r;
      const aim = facingDir(x, y, e), toward = facingDir(e.x, e.y, { x: x, y: y });
      if (toward >= 0 && rayHit(s.map, e.x, e.y, toward, { x: x, y: y }, 12) >= 0) { threats++; v -= defensive ? 8 : 3.5; }
      if (e.id === M.target) {
        attack = -1.25 * Math.max(0, r - 3);
        if (aim >= 0 && rayHit(s.map, x, y, aim, e, 12) >= 0) {
          attack += 17 - 0.7 * r + (toward < 0 ? 7 : 0) + (e.hp === 1 ? 3 : 0);
          if (e.inv > 3) attack -= 10;
        }
        attack -= age * 0.2;
      }
      if (r < 4) v -= defensive ? 8 * (4 - r) : 1.5 * (4 - r);
    }
    if (threats > 1) v -= 7 * (threats - 1);
    if (defensive && contacts.length) { v += Math.min(minDist, 14) * 2.2; v -= Math.abs(x - 12) * 0.1 + Math.abs(y - 12) * 0.1; }
    else if (target) v += attack;
    else v -= 0.9 * (Math.abs(x - way[0]) + Math.abs(y - way[1]));
    let supplyValue = 0;
    if (desiredBox) {
      const sd = Math.max(0, Math.abs(x - box.x) - 1) + Math.max(0, Math.abs(y - box.y) - 1);
      supplyValue = (box.type === 'repair' ? 34 : 17) - sd * 2.4 - Math.max(0, box.appearTick - t - dist) * 0.3;
      if (supplyValue > 0) v += supplyValue;
    }
    if (v > scoreBest) { scoreBest = v; goal = n; intent = supplyValue > 9 ? 'resupply' : defensive ? 'retreat' : target ? 'pursue' : 'advance'; bestSupply = supplyValue; }
  }
  return { dist: bfs(grid.free, [goal]), inward: inward, margin: margin, defensive: defensive, intent: intent, lead: lead };
}

// ---------------- 束搜索走位 ----------------
const nodePool = [];
function beamPlan(s, grid, enemies, goal, fire, F, spec, future, cache) {
  const me = s.self, t = s.tick;
  let damageCost = me.hp === 1 ? 620 : 390;
  if (me.lives === 1) damageCost *= 1.7;
  const shot = fire ? shotQuality(s, me.x, me.y, me.dir, enemies, 0) : 0;
  const root = { x: me.x, y: me.y, d: me.dir, score: shot * 38, first: -1, parent: null, cell: kx(me.x, me.y) };
  let beam = [root], best = root;
  const myOrder = (me.id.charCodeAt(0) - 65 - t % 4 + 4) % 4;
  const horizons = Math.min(H, 600 - t);
  for (let h = 0; h < horizons; h++) {
    const nodes = [], used = new Map();
    for (const prev of beam) for (let move = 0; move < 5; move++) {
      const d = move < 4 ? move : prev.d;
      let x = prev.x, y = prev.y, blocked = false;
      if (move < 4) {
        const nx = x + DX[move], ny = y + DY[move];
        blocked = nx < 0 || ny < 0 || nx > 24 || ny > 24 || !grid.free[kx(nx, ny)];
        if (!blocked && h < 2) for (const em of enemies) if (overlap2(nx, ny, em.e.x, em.e.y)) { blocked = true; break; }
        if (!blocked) { x = nx; y = ny; }
      }
      const n = kx(x, y);
      let v = prev.score;
      const protectedNow = (!fire && me.invincibleTicks > h) || me.hurtTicks > h + 1;
      const risk = protectedNow ? 0 : F[h][n];
      let p = 0;
      if (!protectedNow && spec) for (let si = 0; si < spec.length; si++) {
        const sf = spec[si]; if (sf) p += Math.max(0, sf[h][n] - F[h][n]);
      }
      // 更早行动的敌人可能占住我方逃生位 → 原地被弹命中的补偿
      if (h === 0 && !protectedNow && !blocked && move < 4) {
        let blockedChance = 0;
        for (const em of enemies) {
          const emOrder = (em.e.id.charCodeAt(0) - 65 - t % 4 + 4) % 4;
          if (emOrder >= myOrder) continue;
          for (const q of em.positions) if (overlap2(x, y, q.x, q.y)) blockedChance += q.w;
        }
        if (blockedChance > 0) {
          const oldCell = kx(prev.x, prev.y);
          const oldRisk = F[0][oldCell]; let oldP = 0;
          if (spec) for (let si = 0; si < spec.length; si++) { const sf = spec[si]; if (sf) oldP += Math.max(0, sf[0][oldCell] - F[0][oldCell]); }
          v -= damageCost * Math.min(1, blockedChance) * (Math.max(0, oldRisk - risk) + Math.max(0, oldP - p) * 0.8);
        }
      }
      v -= damageCost * Math.pow(0.77, h) * (Math.min(1.6, risk) + Math.min(1.25, p) * 0.8);
      if (!protectedNow && h > 0) v -= damageCost * 0.5 * Math.pow(0.8, h) * future[h][n];
      if (!protectedNow) v -= exposure(s, x, y, enemies, h) * (h === 0 ? 7 : 12) * Math.pow(0.8, h);
      const marg = marginOf(t + h);
      if (!insideM(x, y, marg)) v -= ((t + h) % 10 === 0 ? damageCost : 18) + goal.inward[n] * 4;
      if (!insideM(x, y, goal.margin)) {
        const until = Math.max(0, ((s.arena.safeZone && s.arena.safeZone.nextShrinkTick) || t) - t);
        v -= 6 + goal.inward[n] * (8 + 60 / (until + 3));
      }
      v -= goal.dist[n] * 1.6;
      v -= M.visits[n] * 0.09;
      if (blocked) v -= 0.7 + Math.min(5, M.stuck) * 0.4;
      for (let p = prev; p && p.parent; p = p.parent) if (p.cell === n) { v -= 0.75; break; }
      if (move === 4) v -= 0.18;
      if (enemies.length) {
        const aim = shotQuality(s, x, y, d, enemies, h + 1);
        const ready = Math.max(0, (fire ? (me.rapidTicks > 1 ? 4 : 6) : me.fireCooldown) - h);
        v += aim * (ready <= 1 ? 6.5 : 1.2) * (goal.defensive ? 0.6 : 1);
      }
      v += grid.exits[n] * 0.15;
      const first = h === 0 ? move : prev.first;
      const node = nodePool.pop() || {};
      node.x = x; node.y = y; node.d = d; node.score = v; node.first = first; node.parent = prev; node.cell = n;
      const key = n * 4 + d;
      const old = used.get(key); if (!old || old.score < v) used.set(key, node);
    }
    nodes.push(...used.values());
    nodes.sort((a, b) => b.score - a.score);
    if (nodes.length > 12) for (let i = 12; i < nodes.length; i++) { nodes[i].parent = null; nodePool.push(nodes[i]); }
    beam = nodes.slice(0, 12); best = beam[0] || best;
  }
  const mv = best.first < 0 ? 'stay' : MV[best.first];
  return { move: mv, score: best.score, intent: goal.intent };
}

// ---------------- 主决策 ----------------
function decide(state) {
  if (!state || !state.self || !state.map || !state.radar) return { move: 'stay', fire: false, intent: 'hold' };
  if (!M) M = fresh();
  const s = state, me = s.self, t = s.tick;
  observe(s);
  const grid = buildGrid(s.map);
  const enemies = enemyModels(s);
  const goal = pickGoal(s, grid, enemies);
  const future = futureThreats(s, enemies);
  const base = classifyBullets(s);
  const cache = {};
  const F0 = flights(s, base, H);
  const spec0 = specFields(s, base, false, enemies, cache);
  let plan = beamPlan(s, grid, enemies, goal, false, F0, spec0, future, cache);
  let fire = false;
  const quality = me.fireCooldown === 0 ? shotQuality(s, me.x, me.y, me.dir, enemies, 0) : 0;
  if (me.fireCooldown === 0 && M.own.length < 2 && (quality > 0.015 || (s.radar.bullets || []).length > 0)) {
    const mm = muzzle(me.x, me.y, me.dir);
    const F1 = flights(s, base.concat([{ x: mm.x, y: mm.y, d: me.dir, p: 1, immune: 3 }]), H);
    const spec1 = specFields(s, base, true, enemies, cache);
    const planF = beamPlan(s, grid, enemies, goal, true, F1, spec1, future, cache);
    if (planF.score > plan.score + 0.15) { plan = planF; fire = true; }
  }
  if (fire) M.pending = { tick: t, x: me.x, y: me.y, dir: me.dir };
  M.tick = t; M.life = me.lives;
  M.last = { x: me.x, y: me.y, move: plan.move };
  return { move: plan.move, fire: fire, intent: plan.intent };
}

