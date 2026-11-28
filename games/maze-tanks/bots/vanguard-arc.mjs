// vanguard-arc — midline tier: 64-step bank-shot hunter, H24 danger dodge, charge-beam evasion.
export const name = 'vanguard-arc';
const U = Math.PI * 2 / 4096;
const MASK = 4095;
const HL = 13, HW = 10, TR = 14;
const DC = [1, 0, -1, 0], DR = [0, 1, 0, -1];
const MV = [[0,0],[1,0],[1,-1],[1,1],[0,-1],[0,1],[-1,0],[-1,-1],[-1,1]];
const WVAL = {laser: 5, missile: 4, gatling: 3, frag: 2, mine: 1};
let mem = null;

export function reset(info) {
  mem = {seat: info.seat, round: 0, lx: 0, ly: 0, stuck: 0, unstick: 0, uturn: 1, seedDrift: Math.random() * 4096};
}
function hd(a, b) { return ((b - a + 2048) & 4095) - 2048; }
function hTo(x, y, tx, ty) { return ((Math.round(Math.atan2(ty - y, tx - x) / U) % 4096) + 4096) & 4095; }
function d2(ax, ay, bx, by) { const x = ax - bx, y = ay - by; return x * x + y * y; }
function sign(x) { return x > 0 ? 1 : x < 0 ? -1 : 0; }
function blocked(ws, x, y, r) {
  for (let i = 0; i < ws.length; i++) {
    const w = ws[i];
    if (x > w[0] - r && x < w[2] + r && y > w[1] - r && y < w[3] + r) return true;
  }
  return false;
}
function castWalls(ws, x, y, dx, dy, r, maxD, maxB) {
  const p = [x, y, 0];
  let rem = maxD, done = 0;
  for (let b = 0; b <= maxB && rem > 1e-7; b++) {
    const ex = dx * rem, ey = dy * rem;
    const minx = (ex < 0 ? x + ex : x) - r, maxx = (ex < 0 ? x : x + ex) + r;
    const miny = (ey < 0 ? y + ey : y) - r, maxy = (ey < 0 ? y : y + ey) + r;
    let best = 1, axis = 0, found = false;
    for (let k = 0; k < ws.length; k++) {
      const w = ws[k];
      if (w[2] < minx || w[0] > maxx || w[3] < miny || w[1] > maxy) continue;
      const x0 = w[0] - r, y0 = w[1] - r, x1 = w[2] + r, y1 = w[3] + r;
      let tx0, tx1, ty0, ty1;
      if (ex > 0) { tx0 = (x0 - x) / ex; tx1 = (x1 - x) / ex; }
      else if (ex < 0) { tx0 = (x1 - x) / ex; tx1 = (x0 - x) / ex; }
      else { if (x <= x0 || x >= x1) continue; tx0 = -Infinity; tx1 = Infinity; }
      if (ey > 0) { ty0 = (y0 - y) / ey; ty1 = (y1 - y) / ey; }
      else if (ey < 0) { ty0 = (y1 - y) / ey; ty1 = (y0 - y) / ey; }
      else { if (y <= y0 || y >= y1) continue; ty0 = -Infinity; ty1 = Infinity; }
      const tin = tx0 > ty0 ? tx0 : ty0, tout = tx1 < ty1 ? tx1 : ty1;
      if (tin >= tout || tout <= 0 || tin >= best || tin < -1e-9) continue;
      best = tin < 0 ? 0 : tin;
      axis = Math.abs(tx0 - ty0) < 1e-12 ? 3 : tx0 > ty0 ? 1 : 2;
      found = true;
    }
    if (!found) {
      x += ex; y += ey; done += rem;
      p.push(x, y, done);
      break;
    }
    x += ex * best; y += ey * best; done += rem * best;
    p.push(x, y, done);
    if (axis === 1) { x -= ex > 0 ? 1e-6 : -1e-6; dx = -dx; }
    else if (axis === 2) { y -= ey > 0 ? 1e-6 : -1e-6; dy = -dy; }
    else { x -= ex > 0 ? 1e-6 : -1e-6; y -= ey > 0 ? 1e-6 : -1e-6; dx = -dx; dy = -dy; }
    rem *= 1 - best;
  }
  return p;
}
function obbSeg(px, py, dx, dy, t, rad) {
  const ux = t.dirX, uy = t.dirY;
  const rx = px - t.x, ry = py - t.y;
  const lx = rx * ux + ry * uy, ly = -rx * uy + ry * ux;
  const ldx = dx * ux + dy * uy, ldy = -dx * uy + dy * ux;
  const ex = HL + rad, ey = HW + rad;
  let x0, x1, y0, y1;
  if (ldx > 1e-12) { x0 = (-ex - lx) / ldx; x1 = (ex - lx) / ldx; }
  else if (ldx < -1e-12) { x0 = (ex - lx) / ldx; x1 = (-ex - lx) / ldx; }
  else { if (lx < -ex || lx > ex) return -1; x0 = -Infinity; x1 = Infinity; }
  if (ldy > 1e-12) { y0 = (-ey - ly) / ldy; y1 = (ey - ly) / ldy; }
  else if (ldy < -1e-12) { y0 = (ey - ly) / ldy; y1 = (-ey - ly) / ldy; }
  else { if (ly < -ey || ly > ey) return -1; y0 = -Infinity; y1 = Infinity; }
  const a = x0 > y0 ? x0 : y0, b = x1 < y1 ? x1 : y1;
  if (a >= b || b <= 0 || a > 1) return -1;
  return a < 0 ? 0 : a;
}
function hitTank(p, t, rad, after) {
  for (let i = 0; i + 5 < p.length; i += 3) {
    const ax = p[i], ay = p[i + 1], ad = p[i + 2];
    const bx = p[i + 3], by = p[i + 4], bd = p[i + 5];
    if (bd <= after) continue;
    const f = obbSeg(ax, ay, bx - ax, by - ay, t, rad);
    if (f >= 0) {
      const d = ad + (bd - ad) * f;
      if (d >= after) return {d, seg: i / 3};
    }
  }
  return null;
}
function hitCircle(p, cx, cy, rad, after) {
  const rr = rad * rad;
  for (let i = 0; i + 5 < p.length; i += 3) {
    const ax = p[i], ay = p[i + 1], ad = p[i + 2];
    const bx = p[i + 3], by = p[i + 4], bd = p[i + 5];
    if (bd <= after) continue;
    const sx = bx - ax, sy = by - ay, l2 = sx * sx + sy * sy;
    if (l2 < 1e-12) continue;
    let f = ((cx - ax) * sx + (cy - ay) * sy) / l2;
    f = f < 0 ? 0 : f > 1 ? 1 : f;
    const qx = ax + sx * f - cx, qy = ay + sy * f - cy;
    if (qx * qx + qy * qy < rr) {
      const d = ad + (bd - ad) * f;
      if (d >= after) return {d, seg: i / 3};
    }
  }
  return null;
}
function posAt(p, dist, out) {
  for (let i = 0; i + 5 < p.length; i += 3) {
    const ad = p[i + 2], bd = p[i + 5];
    if (dist <= bd) {
      const f = bd > ad ? (dist - ad) / (bd - ad) : 0;
      out[0] = p[i] + (p[i + 3] - p[i]) * f;
      out[1] = p[i + 1] + (p[i + 4] - p[i + 1]) * f;
      return true;
    }
  }
  return false;
}
function polyDist(x, y, pts) {
  let best = 1e18;
  for (let i = 0; i + 3 < pts.length; i += 2) {
    const ax = pts[i], ay = pts[i + 1], bx = pts[i + 2], by = pts[i + 3];
    const sx = bx - ax, sy = by - ay, l2 = sx * sx + sy * sy;
    let f = l2 ? ((x - ax) * sx + (y - ay) * sy) / l2 : 0;
    f = f < 0 ? 0 : f > 1 ? 1 : f;
    const dx = ax + sx * f - x, dy = ay + sy * f - y;
    const q = dx * dx + dy * dy;
    if (q < best) best = q;
  }
  return Math.sqrt(best);
}
function stepPos(rules, ws, st, mv, tn) {
  st.h = (st.h + tn * rules.tankTurn) & MASK;
  const sp = mv > 0 ? rules.tankSpeed : mv < 0 ? -rules.tankReverseSpeed : 0;
  if (sp) {
    const nx = st.x + Math.cos(st.h * U) * sp, ny = st.y + Math.sin(st.h * U) * sp;
    if (!blocked(ws, nx, ny, 13)) { st.x = nx; st.y = ny; }
  }
}
function missileTrack(view, s, H) {
  const rules = view.rules, maze = view.maze, ws = maze.walls, me = view.me;
  const life0 = Math.min(H, s.ttl);
  const pos = new Array((H + 1) * 2);
  pos[0] = s.x; pos[1] = s.y;
  let x = s.x, y = s.y, h = s.heading, life = life0;
  for (let k = 1; k <= life0; k++) {
    if (s.age + k >= rules.missileStraightTicks) {
      const mc = maze.cellAt(x, y), tc = maze.cellAt(me.x, me.y);
      let wx = me.x, wy = me.y;
      if (mc !== tc) {
        const c = mc % maze.cols, r = (mc / maze.cols) | 0, d0 = maze.distance(mc, tc);
        let be = 1e18;
        for (let d = 0; d < 4; d++) {
          if (!maze.open(c, r, d)) continue;
          const nb = (r + DR[d]) * maze.cols + c + DC[d];
          if (maze.distance(nb, tc) !== d0 - 1) continue;
          const cx = (c + DC[d] + 0.5) * maze.cell, cy = (r + DR[d] + 0.5) * maze.cell;
          const ee = d2(cx, cy, me.x, me.y);
          if (ee < be) { be = ee; wx = cx; wy = cy; }
        }
      }
      const want = hTo(x, y, wx, wy), df = hd(h, want), mt = rules.missileTurn;
      h = (h + (df > mt ? mt : df < -mt ? -mt : df)) & MASK;
    }
    const dx = Math.cos(h * U), dy = Math.sin(h * U);
    const pp = castWalls(ws, x, y, dx, dy, s.radius, s.speed, 0);
    x = pp[3]; y = pp[4];
    pos[k * 2] = x; pos[k * 2 + 1] = y;
    if (pp[5] < s.speed - 1e-5) { life = k; for (let j = k + 1; j <= H; j++) { pos[j * 2] = x; pos[j * 2 + 1] = y; } break; }
  }
  for (let k = life + 1; k <= H; k++) { pos[k * 2] = pos[life * 2]; pos[k * 2 + 1] = pos[life * 2 + 1]; }
  return {pos, life, r: s.radius, w: 1.25, missile: true};
}
function prepThreats(view, H) {
  const me = view.me, ws = view.maze.walls, out = [], q = [0, 0];
  for (const s of view.shots) {
    if (s.owner === me.seat && s.ownerSafe) continue;
    const sp = s.speed || 1;
    if (d2(s.x, s.y, me.x, me.y) > (sp * H + 160) * (sp * H + 160) && s.kind !== 'missile') continue;
    if (s.kind === 'missile') { out.push(missileTrack(view, s, H)); continue; }
    const len = Math.hypot(s.vx, s.vy) || 1;
    const life0 = Math.min(H, s.ttl);
    if (life0 <= 0) continue;
    const nb = s.bouncesLeft >= 0 ? s.bouncesLeft : 6;
    const pp = castWalls(ws, s.x, s.y, s.vx / len, s.vy / len, s.radius, sp * life0, nb);
    const total = pp[pp.length - 1];
    let life = Math.min(life0, Math.floor(total / sp + 1e-6) + 1);
    const pos = new Array((H + 1) * 2);
    pos[0] = s.x; pos[1] = s.y;
    let lx = s.x, ly = s.y;
    for (let k = 1; k <= H; k++) {
      if (k <= life && posAt(pp, sp * k, q)) { lx = q[0]; ly = q[1]; }
      pos[k * 2] = lx; pos[k * 2 + 1] = ly;
    }
    out.push({pos, life, r: s.radius, w: s.kind === 'frag' ? 1.2 : 1, missile: false});
  }
  for (const e of view.tanks) {
    if (!e.alive || e.seat === me.seat || e.cooldown > 2 || e.shellId || e.gatlingLeft || e.weapon === 'mine' || e.weapon === 'missile') continue;
    const sp = e.weapon === 'gatling' ? view.rules.gatlingSpeed : view.rules.bulletSpeed;
    if (d2(e.x, e.y, me.x, me.y) > (sp * H + 80) * (sp * H + 80)) continue;
    const pp = castWalls(ws, e.x, e.y, e.dirX, e.dirY, view.rules.bulletRadius, sp * H, 4);
    if (!hitTank(pp, me, view.rules.bulletRadius + 6, 20)) continue;
    const total = pp[pp.length - 1];
    const life = Math.min(H, Math.floor(total / sp + 1e-6) + 1);
    const pos = new Array((H + 1) * 2);
    pos[0] = e.x; pos[1] = e.y;
    let lx = e.x, ly = e.y;
    for (let k = 1; k <= H; k++) {
      if (k <= life && posAt(pp, sp * k, q)) { lx = q[0]; ly = q[1]; }
      pos[k * 2] = lx; pos[k * 2 + 1] = ly;
    }
    out.push({pos, life, r: view.rules.bulletRadius, w: 0.58, missile: false});
  }
  return out;
}
function riskAt(view, threats, x, y, k) {
  let sc = 0;
  for (const th of threats) {
    if (k > th.life) continue;
    const dx = x - th.pos[k * 2], dy = y - th.pos[k * 2 + 1];
    const lim = TR + th.r + 4, dd = dx * dx + dy * dy;
    if (dd < lim * lim) sc += th.w * (9500 / (k + 1));
    else {
      const ln = lim + 20;
      if (dd < ln * ln) sc += th.w * (42 / k);
    }
  }
  for (const b of view.chargeBeams) {
    if (b.owner === view.me.seat || b.fireIn !== k) continue;
    const pd = polyDist(x, y, b.points);
    if (pd < TR + 5) sc += 13000;
    else if (pd < TR + 22) sc += 120;
  }
  for (const m of view.mines) {
    if (m.owner === view.me.seat && m.ownerSafe) continue;
    if (!m.armed && m.armIn > k) continue;
    const rr = m.radius + TR + 4, dd = d2(x, y, m.x, m.y);
    if (dd < rr * rr) sc += 7000 / (k + 1);
    else if (dd < (rr + 24) * (rr + 24)) sc += 20 / k;
  }
  return sc;
}
function dangerScores(view) {
  const H1 = 8, H2 = 16, H = H1 + H2;
  const threats = prepThreats(view, H);
  const out = new Array(MV.length).fill(0);
  if (!threats.length && !view.mines.length && !view.chargeBeams.length) return {scores: out, threats};
  const ws = view.maze.walls, rules = view.rules, me = view.me;
  for (let i = 0; i < MV.length; i++) {
    const a = MV[i];
    const st = {x: me.x, y: me.y, h: me.heading};
    let sc = 0;
    for (let k = 1; k <= H1; k++) {
      stepPos(rules, ws, st, a[0], a[1]);
      sc += riskAt(view, threats, st.x, st.y, k);
    }
    let best = 1e18;
    for (let j = 0; j < MV.length; j++) {
      const b = MV[j];
      const st2 = {x: st.x, y: st.y, h: st.h};
      let s2 = sc;
      for (let k = H1 + 1; k <= H; k++) {
        stepPos(rules, ws, st2, b[0], b[1]);
        s2 += riskAt(view, threats, st2.x, st2.y, k);
      }
      if (s2 < best) best = s2;
    }
    out[i] = best;
  }
  return {scores: out, threats};
}
function moveIndex(mv, tn) {
  for (let i = 0; i < MV.length; i++) if (MV[i][0] === mv && MV[i][1] === tn) return i;
  return 0;
}
function safest(scores) {
  let b = 0;
  for (let i = 1; i < scores.length; i++) if (scores[i] < scores[b]) b = i;
  return b;
}
function neighbors(maze, cell) {
  const c = cell % maze.cols, r = (cell / maze.cols) | 0, out = [];
  for (let d = 0; d < 4; d++) if (maze.open(c, r, d)) out.push((r + DR[d]) * maze.cols + c + DC[d]);
  return out;
}
function mineNear(view, x, y, r) {
  for (const m of view.mines) {
    if (m.owner === view.me.seat && m.ownerSafe) continue;
    const rr = r + m.radius;
    if (d2(x, y, m.x, m.y) < rr * rr) return true;
  }
  return false;
}
function pathNext(view, cur, goal, exact) {
  const maze = view.maze;
  if (cur === goal) return exact || maze.cellCenter(goal);
  const c = cur % maze.cols, r = (cur / maze.cols) | 0, d0 = maze.distance(cur, goal);
  let best = null, bs = -1e18;
  for (let d = 0; d < 4; d++) {
    if (!maze.open(c, r, d)) continue;
    const nb = (r + DR[d]) * maze.cols + c + DC[d];
    if (maze.distance(nb, goal) !== d0 - 1) continue;
    const cc = maze.cellCenter(nb);
    if (mineNear(view, cc[0], cc[1], 22)) continue;
    const want = hTo(view.me.x, view.me.y, cc[0], cc[1]);
    const turnCost = Math.abs(hd(view.me.heading, want));
    const s = -turnCost + Math.random() * 25 + neighbors(maze, nb).length * 12;
    if (s > bs) { bs = s; best = cc; }
  }
  return best || maze.cellCenter(goal);
}
function chooseTarget(view, enemies, myCell) {
  let target = null, bd = 1e18, td = 1e9;
  for (const e of enemies) {
    const ec = view.maze.cellAt(e.x, e.y);
    const md = view.maze.distance(myCell, ec);
    const eu = Math.sqrt(d2(view.me.x, view.me.y, e.x, e.y));
    const key = (md < 0 ? 100000 : md * 1000) + eu * 2 - e.roundKills * 80;
    if (key < bd) { bd = key; target = e; td = md; }
  }
  return {target, md: td};
}
function chooseGoal(view, enemies, myCell, target, md, aggressive) {
  const maze = view.maze, me = view.me;
  let goal = -1;
  if (me.weapon === null && view.crates.length) {
    let bs = -1e18;
    for (const c of view.crates) {
      const cd = maze.distance(myCell, c.cell);
      if (cd < 0) continue;
      const val = WVAL[c.weapon] || 1;
      if (cd > val + (aggressive ? 1 : 2)) continue;
      const cc = maze.cellCenter(c.cell);
      if (mineNear(view, cc[0], cc[1], 24)) continue;
      const s = val * 20 - cd * 13 + Math.random() * 4;
      if (s > bs) { bs = s; goal = c.cell; }
    }
  }
  if (goal >= 0 || !target) return goal;
  const tc = maze.cellAt(target.x, target.y);
  const desired = aggressive ? 1 : 3;
  if (md < 0 || md > desired) return tc;
  if (md < desired) {
    let bg = -1, bs = -1e18;
    for (const nb of neighbors(maze, myCell)) {
      const nd = maze.distance(nb, tc), cc = maze.cellCenter(nb);
      if (nd < 0 || mineNear(view, cc[0], cc[1], 25)) continue;
      const s = nd * 100 + neighbors(maze, nb).length * 20 + Math.random() * 20;
      if (s > bs) { bs = s; bg = nb; }
    }
    return bg >= 0 ? bg : myCell;
  }
  let bg = myCell, bs = -1e18;
  const opts = neighbors(maze, myCell).concat([myCell]);
  for (const nb of opts) {
    const nd = maze.distance(nb, tc), cc = maze.cellCenter(nb);
    if (nd < 0 || mineNear(view, cc[0], cc[1], 25)) continue;
    const eu = Math.sqrt(d2(cc[0], cc[1], target.x, target.y));
    const los = target && clearLine(maze.walls, cc[0], cc[1], target.x, target.y, 3) ? 95 : 0;
    const s = (nd === desired ? 100 : nd === desired + 1 ? 65 : 0) + neighbors(maze, nb).length * 18 - Math.abs(eu - 165) * 0.28 - los + Math.random() * 18;
    if (s > bs) { bs = s; bg = nb; }
  }
  return bg;
}
function fragDecision(view, enemies) {
  const me = view.me;
  const sh = view.shots.find(s => s.id === me.shellId);
  if (!sh || sh.age < view.rules.fragArmTicks) return false;
  const dm = Math.sqrt(d2(sh.x, sh.y, me.x, me.y));
  let near = false;
  for (const e of enemies) if (d2(sh.x, sh.y, e.x, e.y) < 78 * 78) { near = true; break; }
  if (near && dm > 150) return true;
  if (sh.ttl < 26 && dm > 165) return true;
  return sh.ttl < 7;
}
function clearLine(ws, x, y, tx, ty, rad) {
  const dist = Math.hypot(tx - x, ty - y);
  if (dist < 1) return true;
  const pp = castWalls(ws, x, y, (tx - x) / dist, (ty - y) / dist, rad, dist, 0);
  return pp[pp.length - 1] >= dist - 2;
}
function interceptHeading(view) {
  const me = view.me, rules = view.rules, ws = view.maze.walls;
  if (me.weapon !== null || me.cooldown !== 0 || me.bulletsOut >= rules.maxBullets) return -1;
  for (const s of view.shots) {
    if (s.kind !== 'missile' || s.owner === me.seat) continue;
    const nearMe = s.target === me.seat || d2(s.x, s.y, me.x, me.y) < 240 * 240;
    if (!nearMe) continue;
    for (let dt = 4; dt <= 34; dt += 2) {
      const mx = s.x + s.vx * dt, my = s.y + s.vy * dt;
      const dx = mx - me.x, dy = my - me.y, dist = Math.hypot(dx, dy);
      if (dist < 20 || dist > 260) continue;
      const bt = Math.max(1, (dist - rules.barrelLength) / rules.bulletSpeed);
      if (Math.abs(bt - dt) > 2.8) continue;
      if (!clearLine(ws, me.x, me.y, mx, my, rules.bulletRadius)) continue;
      return hTo(me.x, me.y, mx, my);
    }
  }
  return -1;
}
function weaponSpec(view) {
  const r = view.rules, w = view.me.weapon;
  if (w === 'laser') return {rad: r.laserRadius, range: r.laserLength, bounces: r.laserBounces, speed: 1e9, soft: 0};
  if (w === 'gatling') return {rad: r.gatlingRadius + 2, range: r.gatlingSpeed * r.gatlingLife, bounces: r.gatlingBounces, speed: r.gatlingSpeed, soft: 0};
  if (w === 'frag') return {rad: r.fragRadius, range: r.fragSpeed * 150, bounces: r.fragBounces, speed: r.fragSpeed, soft: 48};
  return {rad: r.bulletRadius, range: r.bulletSpeed * 190, bounces: r.bulletBounces, speed: r.bulletSpeed, soft: 0};
}
function ghostTank(e, x, y) {
  return {x, y, dirX: e.dirX, dirY: e.dirY};
}
function findShot(view, enemies) {
  const me = view.me, rules = view.rules, ws = view.maze.walls;
  const spec = weaponSpec(view);
  const laser = me.weapon === 'laser';
  let best = null;
  for (let ao = 0; ao <= 32; ao++) {
    for (const sg of ao === 0 ? [1] : [1, -1]) {
      const off = sg * ao * rules.tankTurn;
      const h = (me.heading + off) & MASK;
      const dx = Math.cos(h * U), dy = Math.sin(h * U);
      const mx = me.x + dx * rules.barrelLength, my = me.y + dy * rules.barrelLength;
      if (blocked(ws, mx, my, spec.rad + 1)) continue;
      const pp = castWalls(ws, mx, my, dx, dy, spec.rad, spec.range, spec.bounces);
      let hit = null;
      for (const e of enemies) {
        let hh = null;
        if (laser) {
          const gx = e.x + e.vx * rules.laserChargeTicks, gy = e.y + e.vy * rules.laserChargeTicks;
          hh = hitTank(pp, ghostTank(e, gx, gy), spec.rad + 1, 0);
        } else if (spec.soft) {
          hh = hitTank(pp, e, spec.rad, 0) || hitCircle(pp, e.x, e.y, spec.soft, 0);
        } else {
          hh = hitTank(pp, e, spec.rad, 0);
          if (hh && spec.speed < 1e8) {
            for (let it = 0; it < 2 && hh; it++) {
              const ta = Math.min(hh.d / spec.speed, 70);
              hh = hitTank(pp, ghostTank(e, e.x + e.vx * ta, e.y + e.vy * ta), spec.rad, 0);
            }
          }
        }
        if (hh && (!hit || hh.d < hit.d)) hit = hh;
      }
      if (!hit) continue;
      if (me.weapon === 'gatling' && hit.seg > 0) continue;
      const self = hitTank(pp, me, spec.rad + 2, laser ? rules.barrelLength + 5 : 34);
      if (self && self.d < hit.d + (laser ? 45 : 230)) continue;
      const turnCost = Math.abs(off);
      const cost = turnCost * 1.5 + hit.d * (spec.soft ? 0.10 : 0.22) + hit.seg * 34;
      if (!best || cost < best.cost) best = {h, cost, dist: hit.d, seg: hit.seg, laser};
    }
  }
  return best;
}
function missileFireHeading(view, target, myCell) {
  if (!target) return -1;
  const maze = view.maze, me = view.me;
  let wx = target.x, wy = target.y;
  const tc = maze.cellAt(target.x, target.y);
  if (myCell !== tc) {
    const c = myCell % maze.cols, r = (myCell / maze.cols) | 0, d0 = maze.distance(myCell, tc);
    let bd = 1e18;
    for (let d = 0; d < 4; d++) {
      if (!maze.open(c, r, d)) continue;
      const nb = (r + DR[d]) * maze.cols + c + DC[d];
      if (maze.distance(nb, tc) !== d0 - 1) continue;
      const cc = maze.cellCenter(nb), q = d2(cc[0], cc[1], target.x, target.y);
      if (q < bd) { bd = q; wx = cc[0]; wy = cc[1]; }
    }
  }
  const h = hTo(me.x, me.y, wx, wy);
  const dx = Math.cos(h * U), dy = Math.sin(h * U);
  const pp = castWalls(maze.walls, me.x, me.y, dx, dy, view.rules.missileRadius, 48, 0);
  return pp[pp.length - 1] > 42 ? h : -1;
}
function output(mv, tn, fire) {
  return {move: mv, turn: tn, fire: !!fire};
}
export function act(view, seat) {
  if (!mem) reset({seat});
  const me = view.me;
  if (!me || !me.alive) return output(0, 0, false);
  if (view.round !== mem.round) {
    mem.round = view.round; mem.stuck = 0; mem.unstick = 0; mem.lx = me.x; mem.ly = me.y;
  }
  const maze = view.maze, rules = view.rules, myCell = maze.cellAt(me.x, me.y);
  const enemies = [];
  for (const t of view.tanks) if (t.alive && t.seat !== seat) enemies.push(t);
  const dz = dangerScores(view);
  const stillDanger = dz.scores[0];
  const sel = chooseTarget(view, enemies, myCell);
  const target = sel.target;
  const md = sel.md;
  let maxRK = 0;
  for (const e of enemies) if (e.roundKills > maxRK) maxRK = e.roundKills;
  const losingTimeout = me.roundKills <= maxRK;
  const aggressive = view.roundTick > 1760 || (view.roundTick > 1350 && losingTimeout) || enemies.length === 1 && view.roundTick > 1200;
  let mv = 0, tn = 0, fire = false;
  let forceFireH = -1;

  if (me.shellId) {
    fire = fragDecision(view, enemies);
    const sh = view.shots.find(s => s.id === me.shellId);
    if (sh) {
      const away = hTo(sh.x, sh.y, me.x * 2 - sh.x, me.y * 2 - sh.y);
      const df = hd(me.heading, away);
      tn = Math.abs(df) <= rules.tankTurn / 2 ? 0 : sign(df);
      mv = 1;
    }
  } else {
    const ih = interceptHeading(view);
    if (ih >= 0) forceFireH = ih;
    if (me.weapon === 'missile' && me.cooldown === 0 && target && md >= 2) {
      const mh = missileFireHeading(view, target, myCell);
      if (mh >= 0) forceFireH = mh;
    }
    if (me.weapon === 'mine' && me.cooldown === 0 && target && (md <= 2 || Math.sqrt(d2(me.x, me.y, target.x, target.y)) < 135)) {
      let clutter = false;
      for (const mn of view.mines) if (mn.owner === me.seat && d2(mn.x, mn.y, me.x, me.y) < 130 * 130) clutter = true;
      if (!clutter) fire = true;
    }
    let shot = null;
    const gunReady = me.weapon === null ? me.bulletsOut < rules.maxBullets : me.weapon !== 'mine' && me.weapon !== 'missile';
    if (gunReady && enemies.length && (me.cooldown <= 2 || me.weapon === 'laser' && me.cooldown === 0)) shot = findShot(view, enemies);
    if (shot && forceFireH < 0) forceFireH = shot.h;

    let goal = chooseGoal(view, enemies, myCell, target, md, aggressive);
    if (goal < 0) goal = myCell;
    const exact = target && maze.cellAt(target.x, target.y) === goal && myCell === goal ? [target.x, target.y] : null;
    const wp = pathNext(view, myCell, goal, exact);
    const wd = Math.hypot(wp[0] - me.x, wp[1] - me.y);
    if (wd > 5) {
      const want = hTo(me.x, me.y, wp[0], wp[1]);
      const df = hd(me.heading, want);
      tn = Math.abs(df) <= rules.tankTurn / 2 ? 0 : sign(df);
      const lim = wd > 90 ? 690 : wd > 45 ? 380 : 170;
      mv = Math.abs(df) < lim ? 1 : 0;
      if (Math.abs(df) > 1450 && wd > 35) { mv = -1; tn = sign(df); }
    }
    const moved = Math.hypot(me.x - mem.lx, me.y - mem.ly);
    mem.lx = me.x; mem.ly = me.y;
    if (mem.unstick > 0) {
      mem.unstick--; mv = -1; tn = mem.uturn;
    } else if (mv !== 0 && moved < 0.32) {
      if (++mem.stuck > 17) { mem.stuck = 0; mem.unstick = 12; mem.uturn = Math.random() < 0.5 ? -1 : 1; }
    } else mem.stuck = 0;

    if (me.gatlingLeft > 0 && target) {
      const want = hTo(me.x, me.y, target.x + target.vx * 8, target.y + target.vy * 8);
      const df = hd(me.heading, want);
      tn = Math.abs(df) <= rules.tankTurn / 2 ? 0 : sign(df);
    }
    if (forceFireH >= 0) {
      const df = hd(me.heading, forceFireH);
      tn = df === 0 ? 0 : sign(df);
      if (me.cooldown === 0 && Math.abs(df) <= rules.tankTurn) fire = true;
      if (!fire && Math.abs(df) > 260) mv = 0;
      else if (shot && shot.dist < 210) mv = 0;
    } else if (shot) {
      const df = hd(me.heading, shot.h);
      tn = df === 0 ? 0 : sign(df);
      if (me.cooldown === 0 && Math.abs(df) <= rules.tankTurn) fire = true;
      if (shot.dist < 230 || Math.abs(df) > 260) mv = 0;
    }
    if (me.weapon === 'frag' && me.cooldown === 0 && !shot && target) {
      const want = hTo(me.x, me.y, target.x + target.vx * 15, target.y + target.vy * 15);
      const df = hd(me.heading, want);
      tn = Math.abs(df) <= rules.tankTurn / 2 ? 0 : sign(df);
      if (Math.abs(df) <= rules.tankTurn && md <= 4) fire = true;
    }
    if (aggressive && !shot && me.weapon === null && me.cooldown === 0 && me.bulletsOut < rules.maxBullets && target) {
      const want = hTo(me.x, me.y, target.x + target.vx * 16, target.y + target.vy * 16);
      const df = hd(me.heading, want);
      if (Math.abs(df) <= rules.tankTurn && clearLine(maze.walls, me.x, me.y, target.x, target.y, rules.bulletRadius)) { fire = true; tn = sign(df); }
    }
  }

  if (fire && me.weapon === 'laser') {
    let lockRisk = 0;
    for (let k = 1; k <= rules.laserChargeTicks; k++) lockRisk += riskAt(view, dz.threats, me.x, me.y, k);
    if (lockRisk > 260) fire = false;
  }
  if (fire) mv = 0;
  let idx = moveIndex(mv, tn);
  const plannedIdx = idx;
  const risk = dz.scores[idx];
  if (risk > 300 || stillDanger > 300 && idx === 0) {
    const bi = safest(dz.scores);
    if (dz.scores[bi] + 70 < risk || risk > 300) idx = bi;
  }
  if (me.laserCharge > 0) { mv = 0; tn = 0; fire = false; }
  else { mv = MV[idx][0]; tn = MV[idx][1]; }
  if (fire && idx !== plannedIdx) fire = false;
  if (dz.scores[idx] > 1600) fire = false;
  return output(mv, tn, fire);
}
