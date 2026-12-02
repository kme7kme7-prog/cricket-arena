// four-tank brawl bot: deepseek-v4-1-flash-1017 / v11
// v11 = v10 + focus fire: commit to one victim, finish low-hp/low-life targets
const DX = [0, 1, 0, -1], DY = [-1, 0, 1, 0], MV = ['up', 'right', 'down', 'left'];
const MEM = {victim: null, tick: -1};

function T(m, x, y) { return (x < 0 || y < 0 || x > 25 || y > 25) ? 9 : m[y][x]; }
function openT(t) { return t === 0 || t === 4; }
function clear2(m, x, y) {
  return x >= 0 && y >= 0 && x <= 24 && y <= 24 &&
    openT(T(m, x, y)) && openT(T(m, x + 1, y)) && openT(T(m, x, y + 1)) && openT(T(m, x + 1, y + 1));
}
function over(x, y, t) { return x < t.x + 2 && x + 2 > t.x && y < t.y + 2 && y + 2 > t.y; }
function free2(m, ts, x, y, except) {
  if (!clear2(m, x, y)) return false;
  for (let i = 0; i < ts.length; i++) {
    const t = ts[i];
    if (except && t.id === except) continue;
    if (over(x, y, t)) return false;
  }
  return true;
}
function inZ(x, y, z) { return x >= z.min && y >= z.min && x + 1 <= z.max && y + 1 <= z.max; }
function mux(x, d) { return d === 1 ? x + 2 : d === 3 ? x - 1 : x; }
function muy(y, d) { return d === 2 ? y + 2 : d === 0 ? y - 1 : y; }

function shotHit(m, ts, x, y, d, limit) {
  let px = mux(x, d), py = muy(y, d);
  const dx = DX[d], dy = DY[d];
  for (let i = 0; i < limit; i++) {
    if (px < 0 || py < 0 || px > 25 || py > 25) return null;
    const c = m[py][px];
    if (c === 1 || c === 2) return null;
    for (let j = 0; j < ts.length; j++) {
      const t = ts[j];
      if (px >= t.x && px <= t.x + 1 && py >= t.y && py <= t.y + 1) return t;
    }
    px += dx; py += dy;
  }
  return null;
}

// cells a shell crosses in its next `steps` checks; -1 none. `blockers` count as stops.
function shellHit(p, s, steps, m) {
  let x = s.x, y = s.y, d = s.dir;
  const dx = DX[d], dy = DY[d];
  for (let i = 0; i < steps; i++) {
    if (x >= p.x && y >= p.y && x <= p.x + 1 && y <= p.y + 1) return i;
    if (x < 0 || y < 0 || x > 25 || y > 25) return -1;
    const c = m[y][x];
    if (c === 1 || c === 2) return -1;
    x += dx; y += dy;
  }
  return -1;
}

function vWall(m, col, y1, y2) {
  const lo = y1 < y2 ? y1 : y2, hi = y1 < y2 ? y2 : y1;
  for (let y = lo; y <= hi; y++) { const c = T(m, col, y); if (c === 1 || c === 2) return false; }
  return true;
}
function hWall(m, row, x1, x2) {
  const lo = x1 < x2 ? x1 : x2, hi = x1 < x2 ? x2 : x1;
  for (let x = lo; x <= hi; x++) { const c = T(m, x, row); if (c === 1 || c === 2) return false; }
  return true;
}

// Enemy gun risk at hull (x,y). Non-overlap means at most one axis is "near".
// near offset 1 = one-way (+1) safe; offset 0/-1 = they can line us up.
function gunRisk(m, ts, x, y, me) {
  let s = 0;
  for (let i = 0; i < ts.length; i++) {
    const e = ts[i];
    if (e.invincibleTicks > 0) continue;
    const dxo = x - e.x, dyo = y - e.y;
    const dist = Math.abs(dxo) + Math.abs(dyo);
    if (dist < 2) continue;
    const w = 3.2 / (1 + dist / 5);
    if (dxo === 0 || dxo === -1) {
      const from = e.y + (dyo < 0 ? -1 : 2);
      const to = dyo < 0 ? y + 1 : (dyo > 1 ? y : y + 1);
      if (vWall(m, e.x, from, to)) s += w;
    } else if (dyo === 0 || dyo === -1) {
      const from = e.x + (dxo < 0 ? -1 : 2);
      const to = dxo < 0 ? x + 1 : (dxo > 1 ? x : x + 1);
      if (hWall(m, e.y, from, to)) s += w;
    }
  }
  return s;
}

function mobility(m, ts, x, y) {
  let n = 0;
  for (let d = 0; d < 4; d++) if (free2(m, ts, x + DX[d], y + DY[d], null)) n++;
  return n;
}

function shellRisk(p, shells, m) {
  let s = 0;
  for (let i = 0; i < shells.length; i++) {
    const h = shellHit(p, shells[i], 13, m);
    if (h >= 0) s += (13 - h) * (13 - h) * 0.02;
  }
  return s;
}

// Dijkstra with gun-risk step cost inside the allowed zone.
function field(m, ts, me, zone) {
  const INF = 1e9;
  const cost = new Float32Array(625); cost.fill(INF);
  const prev = new Int16Array(625); prev.fill(-1);
  const hc = [], hk = [];
  const swapAt = (i, j) => {
    const tc = hc[i], tk = hk[i];
    hc[i] = hc[j]; hk[i] = hk[j];
    hc[j] = tc; hk[j] = tk;
  };
  const push = (c, k) => {
    let i = hc.length; hc.push(c); hk.push(k);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (hc[p] <= hc[i]) break;
      swapAt(i, p); i = p;
    }
  };
  const pop = () => {
    const rc = hc[0], rk = hk[0];
    const lc = hc.pop(), lk = hk.pop();
    if (hc.length) {
      hc[0] = lc; hk[0] = lk;
      let i = 0;
      for (;;) {
        const l = (i << 1) + 1, r = l + 1;
        let b = i;
        if (l < hc.length && hc[l] < hc[b]) b = l;
        if (r < hc.length && hc[r] < hc[b]) b = r;
        if (b === i) break;
        swapAt(i, b); i = b;
      }
    }
    return [rc, rk];
  };
  const start = me.y * 25 + me.x;
  cost[start] = 0; push(0, start);
  while (hc.length) {
    const [c, k] = pop();
    if (c !== cost[k]) continue;
    const x = k % 25, y = (k - x) / 25;
    for (let d = 0; d < 4; d++) {
      const nx = x + DX[d], ny = y + DY[d];
      if (nx < 0 || ny < 0 || nx > 24 || ny > 24) continue;
      if (zone && !inZ(nx, ny, zone)) continue;
      const nk = ny * 25 + nx;
      if (!free2(m, ts, nx, ny, null)) continue;
      const nc = c + 1 + gunRisk(m, ts, nx, ny, me) * 5.5;
      if (nc < cost[nk]) { cost[nk] = nc; prev[nk] = k; push(nc, nk); }
    }
  }
  return {cost: cost, prev: prev};
}

function firstStep(fld, me, idx) {
  if (idx < 0 || idx > 624 || fld.cost[idx] >= 1e9) return -1;
  if (idx === me.y * 25 + me.x) return 4;
  let k = idx, guard = 0;
  while (fld.prev[k] !== me.y * 25 + me.x && guard++ < 700) {
    k = fld.prev[k];
    if (k < 0) return -1;
  }
  const x = k % 25, y = (k - x) / 25;
  for (let d = 0; d < 4; d++) if (me.x + DX[d] === x && me.y + DY[d] === y) return d;
  return -1;
}

function escapeBlocked(m, ts, me, e, vertical) {
  // perpendicular moves available to the victim
  let n = 0;
  if (vertical) {
    for (const sx of [-1, 1]) {
      const x = e.x + sx, y = e.y;
      if (!clear2(m, x, y)) continue;
      let bad = false;
      for (let i = 0; i < ts.length; i++) { const t = ts[i]; if (t.id !== e.id && over(x, y, t)) { bad = true; break; } }
      if (!bad && over(x, y, me)) bad = true;
      if (!bad) n++;
    }
  } else {
    for (const sy of [-1, 1]) {
      const x = e.x, y = e.y + sy;
      if (!clear2(m, x, y)) continue;
      let bad = false;
      for (let i = 0; i < ts.length; i++) { const t = ts[i]; if (t.id !== e.id && over(x, y, t)) { bad = true; break; } }
      if (!bad && over(x, y, me)) bad = true;
      if (!bad) n++;
    }
  }
  return n === 0 ? 2 : n === 1 ? 0.6 : 0;
}

// best attack cell against one enemy; returns null when no lane is reachable
function planAttack(m, ts, me, e, fld, zone, all) {
  let best = null;
  const consider = (x, y, dir, plus, range) => {
    if (x < 0 || y < 0 || x > 24 || y > 24) return;
    const idx = y * 25 + x;
    if (fld.cost[idx] >= 1e9) return;
    if (!free2(m, ts, x, y, null)) return;
    if (inZ(x, y, zone) === false) return;
    if (shotHit(m, ts, x, y, dir, 18) !== e) return;
    if (e.hurtTicks >= 2) return;
    const sc = fld.cost[idx] + range * 1.1 - (plus ? 6 : 0) + gunRisk(m, ts, x, y, me) * 3 - (e.hp === 1 ? 1.8 : 0) + escapeBlocked(m, ts, me, e, dir === 2 || dir === 0) * 1.2 + mobility(m, ts, x, y) * -0.15;
    if (!best || sc < best.sc) best = {x: x, y: y, d: dir, sc: sc, e: e, plus: plus, idx: idx};
  };
  // vertical lanes: shoot down from above / up from below
  const xs = [e.x + 1, e.x];
  for (let q = 0; q < 2; q++) {
    const x = xs[q];
    for (let y = e.y - 2, n = 0; y >= 0 && n < 7; y--, n++) {
      if (!clear2(m, x, y)) continue;
      consider(x, y, 2, q === 0, y >= e.y - 5 ? (e.y - 2 - y) : 5 + (e.y - 2 - y) * 0.2);
    }
    for (let y = e.y + 2, n = 0; y <= 24 && n < 7; y++, n++) {
      if (!clear2(m, x, y)) continue;
      consider(x, y, 0, q === 0, y <= e.y + 5 ? (y - e.y - 2) : 5 + (y - e.y - 2) * 0.2);
    }
  }
  const ys = [e.y + 1, e.y];
  for (let q = 0; q < 2; q++) {
    const y = ys[q];
    for (let x = e.x - 2, n = 0; x >= 0 && n < 7; x--, n++) {
      if (!clear2(m, x, y)) continue;
      consider(x, y, 1, q === 0, x >= e.x - 5 ? (e.x - 2 - x) : 5 + (e.x - 2 - x) * 0.2);
    }
    for (let x = e.x + 2, n = 0; x <= 24 && n < 7; x++, n++) {
      if (!clear2(m, x, y)) continue;
      consider(x, y, 3, q === 0, x <= e.x + 5 ? (x - e.x - 2) : 5 + (x - e.x - 2) * 0.2);
    }
  }
  return best;
}

function safeSpot(m, ts, me, fld, zone, z) {
  let best = null;
  const cx = (z.min + z.max) / 2, cy = cx;
  for (let y = zone.min; y <= zone.max - 1; y++) for (let x = zone.min; x <= zone.max - 1; x++) {
    const idx = y * 25 + x;
    if (fld.cost[idx] >= 1e9) continue;
    if (!free2(m, ts, x, y, null)) continue;
    const sc = fld.cost[idx] + (Math.abs(x - cx) + Math.abs(y - cy)) * 0.25 + gunRisk(m, ts, x, y, me) * 5 - mobility(m, ts, x, y) * 0.6;
    if (!best || sc < best.sc) best = {x: x, y: y, d: -1, sc: sc, e: null, plus: false, idx: idx};
  }
  return best;
}

function decide(state) {
  const me = state.self;
  if (me.onField !== 1) return {move: 'stay', fire: false, intent: 'hold'};
  const m = state.map, ts = state.radar.tanks, z = state.arena.safeZone, tick = state.tick;
  const shrinkIn = z.nextShrinkTick === null ? 999 : z.nextShrinkTick - tick;
  const zn = z.nextShrinkTick === null ? z : {min: z.nextMin, max: 25 - z.nextMin};
  const zone = shrinkIn <= 6 ? zn : z;
  const inNow = inZ(me.x, me.y, z), inNext = inZ(me.x, me.y, zn);
  const rnd = state.random % 97;

  // shells in flight, and shots that visible enemies could fire this tick
  const real = [];
  for (let i = 0; i < state.radar.bullets.length; i++) {
    const b = state.radar.bullets[i];
    real.push({x: b.x, y: b.y, dir: b.dir});
  }
  const hypo = [];
  for (let i = 0; i < ts.length; i++) {
    const e = ts[i];
    if (e.invincibleTicks > 0) continue;
    const bx = mux(e.x, e.dir), by = muy(e.y, e.dir);
    if (bx < 0 || by < 0 || bx > 25 || by > 25) continue;
    const c = m[by][bx];
    if (c === 1 || c === 2) continue;
    hypo.push({x: bx, y: by, dir: e.dir});
  }
  const inv = me.invincibleTicks > 0;
  let dangerNow = 0;
  for (let i = 0; i < real.length; i++) if (shellHit(me, real[i], 4, m) >= 0) dangerNow++;

  // ---- fire decision (current facing, fires before we move) ----
  const aim = shotHit(m, ts, me.x, me.y, me.dir, 26);
  let fire = false;
  if (me.fireCooldown === 0 && aim && aim.invincibleTicks <= 0 && aim.hurtTicks <= 1 && !(inv && dangerNow > 0)) {
    let range;
    if (me.dir === 0 || me.dir === 2) range = me.dir === 0 ? me.y - aim.y - 2 : aim.y - me.y - 2;
    else range = me.dir === 3 ? me.x - aim.x - 2 : aim.x - me.x - 2;
    const blocked = escapeBlocked(m, ts, me, aim, me.dir === 0 || me.dir === 2) >= 2;
    fire = true;
    if (inv && !blocked && aim.hp > 1 && range > 2) fire = false;
  }

  // ---- navigation field & target ----
  const region = inNow ? (inNext ? zone : z) : null;
  const fld = field(m, ts, me, region);
  let plan = null;
  for (let i = 0; i < ts.length; i++) {
    const e = ts[i];
    if (e.invincibleTicks > 0) continue;
    const p = planAttack(m, ts, me, e, fld, zone, ts);
    if (!p) continue;
    if (MEM.victim === e.id) p.sc -= 12;
    if (e.hp === 1) p.sc -= 3;
    const op = state.opponents.find(o => o.id === e.id);
    if (op && op.lives === 1) p.sc -= 3;
    if (!plan || p.sc < plan.sc) plan = p;
  }
  if (plan) MEM.victim = plan.e.id;

  let goal = null;
  if (!inNow) {
    goal = safeSpot(m, ts, me, fld, zone, zn);
  } else if (!inNext && shrinkIn <= 8) {
    goal = safeSpot(m, ts, me, fld, zn, zn);
  } else if (plan && plan.sc < 40) {
    goal = plan;
  } else {
    // supply when useful
    const box = state.arena.supply;
    let boxGoal = null;
    if (box && (box.type === 'rapid' || (box.type === 'repair' && me.hp < me.maxHp))) {
      const wait = box.available ? 0 : Math.max(0, box.appearTick - tick);
      if (wait <= 12) {
        for (let y = box.y - 1; y <= box.y + 1; y++) for (let x = box.x - 1; x <= box.x + 1; x++) {
          if (x < 0 || y < 0 || x > 24 || y > 24) continue;
          const idx = y * 25 + x;
          if (fld.cost[idx] >= 1e9) continue;
          if (!free2(m, ts, x, y, null)) continue;
          if (!inZ(x, y, zone)) continue;
          const sc = fld.cost[idx] + (box.type === 'rapid' ? -4 : -1) + wait * 0.4;
          if (!boxGoal || sc < boxGoal.sc) boxGoal = {x: x, y: y, d: -1, sc: sc, idx: idx};
        }
      }
    }
    goal = boxGoal || safeSpot(m, ts, me, fld, zone, z);
  }
  let faceDir = goal ? firstStep(fld, me, goal.idx) : -1;
  const atGoal = goal && goal.idx === me.y * 25 + me.x;
  if (atGoal && goal.d >= 0) faceDir = goal.d;

  // ---- pick the action ----
  let bestMove = 4, bestScore = -1e18;
  const hpCaution = 1;
  for (let a = 0; a < 5; a++) {
    let px = me.x, py = me.y, fd = me.dir, moved = false;
    if (a < 4) {
      fd = a;
      if (free2(m, ts, me.x + DX[a], me.y + DY[a], null)) { px += DX[a]; py += DY[a]; moved = true; }
    }
    const p = {x: px, y: py};
    let sc = 0;
    for (let i = 0; i < real.length; i++) if (shellHit(p, real[i], 4, m) >= 0) sc -= 90000;
    for (let i = 0; i < hypo.length; i++) if (shellHit(p, hypo[i], 4, m) >= 0) sc -= 1200;
    sc -= shellRisk(p, real, m) * 6;
    const inside = inZ(px, py, z), insideN = inZ(px, py, zn);
    if (inNow && !inside) sc -= 2500;
    else if (inside) sc += 10;
    if (shrinkIn <= 8 && !insideN) sc -= 60;
    if (!inNow) { sc += inside ? 260 : -6; }
    sc -= gunRisk(m, ts, px, py, me) * 7 * hpCaution;
    sc += mobility(m, ts, px, py) * 0.9;
    if (a === faceDir) sc += 240;
    if (moved) sc += 1.5;
    const sh = shotHit(m, ts, px, py, fd, 22);
    if (sh && sh.invincibleTicks <= 0 && sh.hurtTicks <= 1) {
      let range;
      if (fd === 0 || fd === 2) range = fd === 0 ? py - sh.y - 2 : sh.y - py - 2;
      else range = fd === 3 ? px - sh.x - 2 : sh.x - px - 2;
      sc += (range <= 5 ? 26 : 12) * (sh.hp === 1 ? 1.6 : 1);
    }
    sc += (((rnd + a * 29) % 7) - 3) * 0.05;
    if (sc > bestScore) { bestScore = sc; bestMove = a; }
  }
  const intent = fire ? 'pursue' : (bestMove < 4 ? 'advance' : 'hold');
  return {move: bestMove < 4 ? MV[bestMove] : 'stay', fire: fire, intent: intent};
}
