// v6: Restored lethal bullet pressure + same-tick turn-fire synergy + precomputed foeLOS (zero timeouts) + v5 self-safety
export const name = 'gemini-4-hydrogen-xhigh';

const ANG = 4096;
const ANG_MASK = 4095;
const HALF = 2048;
const QUARTER = 1024;
const PI = 3.141592653589793;
const UNIT_TO_RAD = (2 * PI) / ANG;
const DC = [1, 0, -1, 0];
const DR = [0, 1, 0, -1];

const HL = 13;
const HW = 10;
const TANK_REACH = 23;
const BARREL = 17;
const TANK_SPEED = 2.7;
const TANK_REV = 2.2;
const TANK_TURN = 64;

function taylorSin(x) {
  const x2 = x * x;
  let term = x;
  let sum = x;
  for (let n = 1; n <= 14; n++) {
    term = (-term * x2) / (2 * n * (2 * n + 1));
    sum += term;
  }
  return sum;
}

const SIN = new Float64Array(ANG);
const COS = new Float64Array(ANG);
for (let k = 0; k <= QUARTER; k++) SIN[k] = taylorSin(k * UNIT_TO_RAD);
SIN[QUARTER] = 1;
for (let k = QUARTER + 1; k < HALF; k++) SIN[k] = SIN[HALF - k];
for (let k = HALF; k < ANG; k++) SIN[k] = -SIN[k - HALF];
SIN[0] = 0;
SIN[HALF] = 0;
for (let k = 0; k < ANG; k++) COS[k] = SIN[(k + QUARTER) & ANG_MASK];

function detAtan(z) {
  let sign = 1;
  if (z < 0) { sign = -1; z = -z; }
  let inv = false;
  if (z > 1) { z = 1 / z; inv = true; }
  z = z / (1 + Math.sqrt(1 + z * z));
  z = z / (1 + Math.sqrt(1 + z * z));
  const z2 = z * z;
  let term = z;
  let sum = z;
  for (let n = 1; n <= 12; n++) {
    term = -term * z2;
    sum += term / (2 * n + 1);
  }
  let r = 4 * sum;
  if (inv) r = PI / 2 - r;
  return sign * r;
}

function detAtan2(y, x) {
  if (x === 0 && y === 0) return 0;
  if (x > 0) return detAtan(y / x);
  if (x < 0) return y >= 0 ? detAtan(y / x) + PI : detAtan(y / x) - PI;
  return y > 0 ? PI / 2 : -PI / 2;
}

function headingOf(x, y) {
  const a = detAtan2(y, x);
  const h = Math.round(a / UNIT_TO_RAD);
  return ((h % ANG) + ANG) & ANG_MASK;
}

function headingDiff(a, b) {
  return ((b - a + HALF) & ANG_MASK) - HALF;
}

const hit = { t: 0, axis: 0, inside: false };
const mtv = { x: 0, y: 0 };

function sweepBox(px, py, dx, dy, x0, y0, x1, y1) {
  let tx0, tx1, ty0, ty1;
  if (dx > 0) { tx0 = (x0 - px) / dx; tx1 = (x1 - px) / dx; }
  else if (dx < 0) { tx0 = (x1 - px) / dx; tx1 = (x0 - px) / dx; }
  else { if (px <= x0 || px >= x1) return false; tx0 = -Infinity; tx1 = Infinity; }
  if (dy > 0) { ty0 = (y0 - py) / dy; ty1 = (y1 - py) / dy; }
  else if (dy < 0) { ty0 = (y1 - py) / dy; ty1 = (y0 - py) / dy; }
  else { if (py <= y0 || py >= y1) return false; ty0 = -Infinity; ty1 = Infinity; }
  const tEnter = tx0 > ty0 ? tx0 : ty0;
  const tExit = tx1 < ty1 ? tx1 : ty1;
  if (tEnter >= tExit || tExit <= 0 || tEnter > 1) return false;
  if (tEnter < -1e-9) {
    hit.t = 0;
    hit.inside = true;
    hit.axis = tx0 > ty0 ? 1 : 2;
    return true;
  }
  hit.t = tEnter < 0 ? 0 : tEnter;
  hit.inside = false;
  const diff = tx0 - ty0;
  hit.axis = (diff < 1e-12 && diff > -1e-12) ? 3 : diff > 0 ? 1 : 2;
  return true;
}

function sweepObb(px, py, dx, dy, cx, cy, ux, uy, hl, hw, r) {
  const rx = px - cx;
  const ry = py - cy;
  const lx = rx * ux + ry * uy;
  const ly = -rx * uy + ry * ux;
  const ldx = dx * ux + dy * uy;
  const ldy = -dx * uy + dy * ux;
  const ex = hl + r;
  const ey = hw + r;
  if (!sweepBox(lx, ly, ldx, ldy, -ex, -ey, ex, ey)) return -1;
  return hit.t;
}

function circleHitsObb(px, py, r, cx, cy, ux, uy, hl, hw) {
  const rx = px - cx;
  const ry = py - cy;
  const lx = rx * ux + ry * uy;
  const ly = -rx * uy + ry * ux;
  const qx = lx > hl ? lx - hl : lx < -hl ? lx + hl : 0;
  const qy = ly > hw ? ly - hw : ly < -hw ? ly + hw : 0;
  return qx * qx + qy * qy < r * r;
}

function obbVsRect(cx, cy, ux, uy, hl, hw, x0, y0, x1, y1) {
  const ex = (x1 - x0) * 0.5;
  const ey = (y1 - y0) * 0.5;
  const rx = (x0 + x1) * 0.5;
  const ry = (y0 + y1) * 0.5;
  const ax = ux < 0 ? -ux : ux;
  const ay = uy < 0 ? -uy : uy;
  const dx = cx - rx;
  const dy = cy - ry;
  const px = hl * ax + hw * ay + ex - (dx < 0 ? -dx : dx);
  if (px <= 0) return false;
  const py = hl * ay + hw * ax + ey - (dy < 0 ? -dy : dy);
  if (py <= 0) return false;
  const du = dx * ux + dy * uy;
  const pu = hl + ex * ax + ey * ay - (du < 0 ? -du : du);
  if (pu <= 0) return false;
  const dv = -dx * uy + dy * ux;
  const pv = hw + ex * ay + ey * ax - (dv < 0 ? -dv : dv);
  if (pv <= 0) return false;
  let best = px;
  let bx = dx < 0 ? -1 : 1;
  let by = 0;
  if (py < best) { best = py; bx = 0; by = dy < 0 ? -1 : 1; }
  if (pu < best) { best = pu; const s = du < 0 ? -1 : 1; bx = s * ux; by = s * uy; }
  if (pv < best) { best = pv; const s = dv < 0 ? -1 : 1; bx = -s * uy; by = s * ux; }
  const push = best + 1e-6;
  mtv.x = bx * push;
  mtv.y = by * push;
  return true;
}

// Per-round spatial wall index to cut inner-loop checks from ~70 walls to 2-5 walls
function buildSpatialGrid(maze) {
  const cols = maze.cols;
  const rows = maze.rows;
  const cell = maze.cell;
  const N = cols * rows;
  const tankWalls = new Array(N);
  const shotWalls = new Array(N);
  const deg = new Uint8Array(N);
  const walls = maze.walls;

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const idx = r * cols + c;
      const x0 = c * cell;
      const y0 = r * cell;
      const x1 = x0 + cell;
      const y1 = y0 + cell;
      const tw = [];
      const sw = [];
      for (let k = 0; k < walls.length; k++) {
        const w = walls[k];
        if (w[2] >= x0 - 26 && w[0] <= x1 + 26 && w[3] >= y0 - 26 && w[1] <= y1 + 26) tw.push(w);
        if (w[2] >= x0 - 12 && w[0] <= x1 + 12 && w[3] >= y0 - 12 && w[1] <= y1 + 12) sw.push(w);
      }
      tankWalls[idx] = tw;
      shotWalls[idx] = sw;
      let dCount = 0;
      for (let d = 0; d < 4; d++) if (maze.open(c, r, d)) dCount++;
      deg[idx] = dCount;
    }
  }
  return { cols, rows, cell, tankWalls, shotWalls, deg };
}

function cellIndexFast(grid, x, y) {
  let c = (x / grid.cell) | 0;
  let r = (y / grid.cell) | 0;
  if (c < 0) c = 0; else if (c >= grid.cols) c = grid.cols - 1;
  if (r < 0) r = 0; else if (r >= grid.rows) r = grid.rows - 1;
  return r * grid.cols + c;
}

function resolveTankWallsFast(grid, state) {
  const ux = COS[state.h];
  const uy = SIN[state.h];
  for (let iter = 0; iter < 4; iter++) {
    let moved = false;
    const local = grid.tankWalls[cellIndexFast(grid, state.x, state.y)];
    for (let k = 0; k < local.length; k++) {
      const w = local[k];
      if (state.x + TANK_REACH < w[0] || state.x - TANK_REACH > w[2] ||
          state.y + TANK_REACH < w[1] || state.y - TANK_REACH > w[3]) continue;
      if (obbVsRect(state.x, state.y, ux, uy, HL, HW, w[0], w[1], w[2], w[3])) {
        state.x += mtv.x;
        state.y += mtv.y;
        moved = true;
      }
    }
    if (!moved) return;
  }
}

function simTankStep(grid, state, move, turn) {
  if (turn < 0) state.h = (state.h - TANK_TURN) & ANG_MASK;
  else if (turn > 0) state.h = (state.h + TANK_TURN) & ANG_MASK;
  resolveTankWallsFast(grid, state);
  const sp = move > 0 ? TANK_SPEED : move < 0 ? -TANK_REV : 0;
  if (sp !== 0) {
    const dx = COS[state.h] * sp * 0.5;
    const dy = SIN[state.h] * sp * 0.5;
    state.x += dx; state.y += dy; resolveTankWallsFast(grid, state);
    state.x += dx; state.y += dy; resolveTankWallsFast(grid, state);
  }
}

function raycastWallsFirst(walls, x, y, dx, dy, r) {
  const minx = (dx < 0 ? x + dx : x) - r;
  const maxx = (dx < 0 ? x : x + dx) + r;
  const miny = (dy < 0 ? y + dy : y) - r;
  const maxy = (dy < 0 ? y : y + dy) + r;
  let bestT = 2;
  let bestAxis = 0;
  for (let k = 0; k < walls.length; k++) {
    const w = walls[k];
    if (maxx < w[0] || minx > w[2] || maxy < w[1] || miny > w[3]) continue;
    if (sweepBox(x, y, dx, dy, w[0] - r, w[1] - r, w[2] + r, w[3] + r)) {
      if (hit.inside) continue;
      if (hit.t < bestT) { bestT = hit.t; bestAxis = hit.axis; }
      else if (hit.t === bestT && hit.axis !== bestAxis) bestAxis = 3;
    }
  }
  return bestT <= 1 ? { t: bestT, axis: bestAxis } : null;
}

function raycastShotTickFast(grid, walls, x, y, dx, dy, r) {
  const c0 = cellIndexFast(grid, x, y);
  const c1 = cellIndexFast(grid, x + dx, y + dy);
  const local = c0 === c1 ? grid.shotWalls[c0] : walls;
  return raycastWallsFirst(local, x, y, dx, dy, r);
}

function raycastLOS(walls, x, y, dx, dy, r) {
  const minx = (dx < 0 ? x + dx : x) - r;
  const maxx = (dx < 0 ? x : x + dx) + r;
  const miny = (dy < 0 ? y + dy : y) - r;
  const maxy = (dy < 0 ? y : y + dy) + r;
  for (let k = 0; k < walls.length; k++) {
    const w = walls[k];
    if (maxx < w[0] || minx > w[2] || maxy < w[1] || miny > w[3]) continue;
    if (sweepBox(x, y, dx, dy, w[0] - r, w[1] - r, w[2] + r, w[3] + r)) return false;
  }
  return true;
}

function rayWallDist(walls, x, y, h, maxDist, r) {
  const dx = COS[h] * maxDist;
  const dy = SIN[h] * maxDist;
  const wh = raycastWallsFirst(walls, x, y, dx, dy, r);
  return wh ? wh.t * maxDist : maxDist;
}

function reflectHeading(h, axis) {
  if (axis === 1) return (HALF - h) & ANG_MASK;
  if (axis === 2) return (-h) & ANG_MASK;
  return (h + HALF) & ANG_MASK;
}

function nudgeOut(x, y, dx, dy, axis) {
  if (axis === 1) return [x - (dx > 0 ? 1e-7 : -1e-7), y];
  if (axis === 2) return [x, y - (dy > 0 ? 1e-7 : -1e-7)];
  return [x - (dx > 0 ? 1e-7 : -1e-7), y - (dy > 0 ? 1e-7 : -1e-7)];
}

function steerMissileSim(maze, foes, s) {
  if (s.age < 12) return;
  const mc = maze.cellAt(s.x, s.y);
  let target = null;
  let bestD = Infinity;
  let bestE = Infinity;
  for (let i = 0; i < foes.length; i++) {
    const f = foes[i];
    if (f.seat === s.owner) continue;
    const d = maze.distance(mc, maze.cellAt(f.x, f.y));
    if (d < 0) continue;
    const e = (f.x - s.x) * (f.x - s.x) + (f.y - s.y) * (f.y - s.y);
    if (d < bestD || (d === bestD && e < bestE)) { bestD = d; bestE = e; target = f; }
  }
  if (!target) return;
  const tc = maze.cellAt(target.x, target.y);
  let wx = target.x;
  let wy = target.y;
  if (tc !== mc) {
    const c = mc % maze.cols;
    const r = (mc / maze.cols) | 0;
    const dGoal = maze.distance(mc, tc);
    let bestNE = Infinity;
    for (let d = 0; d < 4; d++) {
      if (!maze.open(c, r, d)) continue;
      const nb = (r + DR[d]) * maze.cols + c + DC[d];
      if (maze.distance(nb, tc) !== dGoal - 1) continue;
      const cx = (c + DC[d] + 0.5) * maze.cell;
      const cy = (r + DR[d] + 0.5) * maze.cell;
      const e = (cx - target.x) * (cx - target.x) + (cy - target.y) * (cy - target.y);
      if (e < bestNE) { bestNE = e; wx = cx; wy = cy; }
    }
  }
  const want = headingOf(wx - s.x, wy - s.y);
  const diff = headingDiff(s.h, want);
  const turn = diff > 56 ? 56 : diff < -56 ? -56 : diff;
  s.h = (s.h + turn) & ANG_MASK;
}

function buildShotTimeline(view, grid, horizon) {
  const walls = view.maze.walls;
  const maze = view.maze;
  const me = view.me;
  const aliveFoes = [];
  for (let i = 0; i < view.tanks.length; i++) {
    const t = view.tanks[i];
    if (t.alive) aliveFoes.push({ seat: t.seat, x: t.x, y: t.y });
  }
  const timeline = new Array(horizon + 1);
  for (let t = 1; t <= horizon; t++) timeline[t] = [];

  for (let k = 0; k < view.shots.length; k++) {
    const sh = view.shots[k];
    const maxT = Math.min(horizon, sh.ttl);
    if (maxT <= 0) continue;
    const sim = {
      x: sh.x,
      y: sh.y,
      h: sh.heading,
      r: sh.radius,
      speed: sh.speed,
      bounces: sh.bouncesLeft,
      age: sh.age,
      owner: sh.owner,
      kind: sh.kind,
      safe: sh.ownerSafe,
    };
    const isMineOwner = sim.owner === me.seat;

    for (let t = 1; t <= maxT; t++) {
      sim.age++;
      if (sim.kind === 'missile') steerMissileSim(maze, aliveFoes, sim);
      let rem = sim.speed;
      let spent = false;
      for (let b = 0; b <= 6; b++) {
        const dx = COS[sim.h] * rem;
        const dy = SIN[sim.h] * rem;
        const wh = raycastShotTickFast(grid, walls, sim.x, sim.y, dx, dy, sim.r);
        if (!wh) {
          timeline[t].push({
            x0: sim.x, y0: sim.y, dx, dy, r: sim.r,
            ignoreOwner: isMineOwner && sim.safe && t <= 2,
          });
          sim.x += dx;
          sim.y += dy;
          break;
        }
        const sdx = dx * wh.t;
        const sdy = dy * wh.t;
        timeline[t].push({
          x0: sim.x, y0: sim.y, dx: sdx, dy: sdy, r: sim.r,
          ignoreOwner: isMineOwner && sim.safe && t <= 2,
        });
        sim.x += sdx;
        sim.y += sdy;
        if (sim.bounces === 0) { spent = true; break; }
        if (sim.bounces > 0) sim.bounces--;
        const nudged = nudgeOut(sim.x, sim.y, dx, dy, wh.axis);
        sim.x = nudged[0];
        sim.y = nudged[1];
        sim.h = reflectHeading(sim.h, wh.axis);
        rem *= (1 - wh.t);
        if (rem <= 1e-9) break;
      }
      if (spent) break;
      if (isMineOwner && sim.safe) {
        if (!circleHitsObb(sim.x, sim.y, sim.r + 3.2, me.x, me.y, COS[me.heading], SIN[me.heading], HL, HW)) {
          sim.safe = false;
        }
      }
    }
  }
  return timeline;
}

function segDistSqToPoint(x0, y0, dx, dy, px, py) {
  const len2 = dx * dx + dy * dy;
  let u = len2 > 1e-12 ? ((px - x0) * dx + (py - y0) * dy) / len2 : 0;
  if (u < 0) u = 0;
  else if (u > 1) u = 1;
  const cx = x0 + dx * u - px;
  const cy = y0 + dy * u - py;
  return cx * cx + cy * cy;
}

// Trace laser polyline: check FULL 480px wall-only reflection for self-safety (ignoring moving foes!)
function evalLaserShot(walls, startX, startY, startH, foes, mySeat) {
  const r = 1.5;
  let x = startX;
  let y = startY;
  let h = startH;
  let remaining = 480;
  let bounces = 4;
  let traveled = 0;
  let bouncesUsed = 0;
  const grace = BARREL + 4;
  const ux = COS[startH];
  const uy = SIN[startH];
  let hitFoe = null;
  let hitDist = 999;
  let hitBounces = 0;

  for (let iter = 0; iter <= 6 && remaining > 1e-9; iter++) {
    const dx = COS[h] * remaining;
    const dy = SIN[h] * remaining;
    const wh = raycastWallsFirst(walls, x, y, dx, dy, r);
    const segT = wh ? wh.t : 1;
    const sdx = dx * segT;
    const sdy = dy * segT;
    const segLen = remaining * segT;

    // Record first foe hit, but NEVER stop self-safety scan early (target may dodge during 18-tick charge!)
    if (!hitFoe) {
      let bestFt = 2;
      let bestF = null;
      for (let i = 0; i < foes.length; i++) {
        const f = foes[i];
        if (!f.alive || f.seat === mySeat) continue;
        const ft = sweepObb(x, y, sdx, sdy, f.x, f.y, COS[f.heading], SIN[f.heading], HL, HW, r);
        if (ft >= 0 && ft < bestFt) { bestFt = ft; bestF = f; }
      }
      if (bestF) {
        hitFoe = bestF;
        hitDist = traveled + segLen * bestFt;
        hitBounces = bouncesUsed;
      }
    }

    if (traveled + segLen > grace) {
      let cx = x;
      let cy = y;
      let cdx = sdx;
      let cdy = sdy;
      if (traveled < grace) {
        const skip = (grace - traveled) / segLen;
        cx += sdx * skip;
        cy += sdy * skip;
        cdx *= (1 - skip);
        cdy *= (1 - skip);
      }
      if (sweepObb(cx, cy, cdx, cdy, startX, startY, ux, uy, HL, HW, r + 3.5) >= 0) {
        return { safeSelf: false, hitFoe: null, bounces: hitBounces, dist: 0 };
      }
    }

    traveled += segLen;
    if (!wh) break;
    x += sdx;
    y += sdy;
    if (bounces === 0) break;
    bounces--;
    bouncesUsed++;
    const nudged = nudgeOut(x, y, dx, dy, wh.axis);
    x = nudged[0];
    y = nudged[1];
    h = reflectHeading(h, wh.axis);
    remaining *= (1 - segT);
  }
  return { safeSelf: true, hitFoe, bounces: hitBounces, dist: hitDist };
}

function isShotFireSafe(grid, walls, x, y, h, r, speed, bounces, horizon, foes, mySeat, allowCloseHit) {
  const sim = { x, y, h, r, speed, bounces, safe: true };
  let rem = BARREL;
  for (let b = 0; b <= 4; b++) {
    const dx = COS[sim.h] * rem;
    const dy = SIN[sim.h] * rem;
    const wh = raycastWallsFirst(walls, sim.x, sim.y, dx, dy, r);
    const segT = wh ? wh.t : 1;
    const sdx = dx * segT;
    const sdy = dy * segT;
    if (allowCloseHit) {
      for (let i = 0; i < foes.length; i++) {
        const f = foes[i];
        if (!f.alive || f.seat === mySeat) continue;
        const ft = sweepObb(sim.x, sim.y, sdx, sdy, f.x, f.y, COS[f.heading], SIN[f.heading], HL, HW, r);
        if (ft >= 0 && (!wh || ft <= 1)) return true;
      }
    }
    if (!wh) { sim.x += dx; sim.y += dy; break; }
    sim.x += sdx; sim.y += sdy;
    if (sim.bounces === 0) return false;
    sim.bounces--;
    const nudged = nudgeOut(sim.x, sim.y, dx, dy, wh.axis);
    sim.x = nudged[0]; sim.y = nudged[1];
    sim.h = reflectHeading(sim.h, wh.axis);
    if (b === 0 && Math.abs(headingDiff(h, sim.h)) > 950) return false;
    rem *= (1 - segT);
    if (rem <= 1e-9) break;
  }

  const ux = COS[h];
  const uy = SIN[h];
  const fx2 = x + ux * 6;
  const fy2 = y + uy * 6;
  if (!circleHitsObb(sim.x, sim.y, r + 3.2, x, y, ux, uy, HL, HW)) sim.safe = false;

  for (let t = 1; t <= horizon; t++) {
    let remT = sim.speed;
    for (let b = 0; b <= 4; b++) {
      const dx = COS[sim.h] * remT;
      const dy = SIN[sim.h] * remT;
      const wh = raycastShotTickFast(grid, walls, sim.x, sim.y, dx, dy, r);
      const segT = wh ? wh.t : 1;
      const sdx = dx * segT;
      const sdy = dy * segT;

      if (allowCloseHit && t <= 20) {
        for (let i = 0; i < foes.length; i++) {
          const f = foes[i];
          if (!f.alive || f.seat === mySeat) continue;
          const ft = sweepObb(sim.x, sim.y, sdx, sdy, f.x, f.y, COS[f.heading], SIN[f.heading], HL, HW, r);
          if (ft >= 0) return true;
        }
      }

      if (!sim.safe) {
        if (sweepObb(sim.x, sim.y, sdx, sdy, x, y, ux, uy, HL, HW, r + 4.5) >= 0) return false;
        if (t >= 3 && t <= 18) {
          if (sweepObb(sim.x, sim.y, sdx, sdy, fx2, fy2, ux, uy, HL, HW, r + 3.0) >= 0) return false;
        }
      }

      if (!wh) { sim.x += dx; sim.y += dy; break; }
      sim.x += sdx; sim.y += sdy;
      if (sim.bounces === 0) return true;
      sim.bounces--;
      const nudged = nudgeOut(sim.x, sim.y, dx, dy, wh.axis);
      sim.x = nudged[0]; sim.y = nudged[1];
      sim.h = reflectHeading(sim.h, wh.axis);
      remT *= (1 - segT);
      if (remT <= 1e-9) break;
    }
    if (sim.safe && !circleHitsObb(sim.x, sim.y, r + 3.2, x, y, ux, uy, HL, HW)) {
      sim.safe = false;
    }
  }
  return true;
}

function isGatlingStartSafe(grid, walls, x, y, h, foes, mySeat, losDist) {
  const minClear = losDist < 85 ? 85 : 130;
  const fanClear = [0, -18, 18];
  for (let i = 0; i < fanClear.length; i++) {
    const ch = (h + fanClear[i]) & ANG_MASK;
    if (rayWallDist(walls, x, y, ch, minClear, 2.5) < minClear - 1) return false;
  }
  const fanChecks = [0, -12, -6, 6, 12];
  for (let i = 0; i < fanChecks.length; i++) {
    const ch = (h + fanChecks[i]) & ANG_MASK;
    if (!isShotFireSafe(grid, walls, x, y, ch, 2.0, 5.8, 2, 52, foes, mySeat, losDist < 90)) return false;
  }
  return true;
}

function isMissileLaunchSafe(maze, walls, x, y, h, foes, mySeat) {
  if (rayWallDist(walls, x, y, h, 72, 4.5) < 70) return false;
  const sim = { x: x + COS[h] * BARREL, y: y + SIN[h] * BARREL, h, age: 0, owner: mySeat };
  for (let t = 1; t <= 18; t++) {
    sim.age++;
    steerMissileSim(maze, foes, sim);
    const dx = COS[sim.h] * 3.4;
    const dy = SIN[sim.h] * 3.4;
    if (raycastWallsFirst(walls, sim.x, sim.y, dx, dy, 4.0)) return false;
    sim.x += dx;
    sim.y += dy;
  }
  return true;
}

function traceBounceShot(walls, x, y, h, foes, speed, maxBounces, maxDist) {
  const r = 3.2;
  let sx = x;
  let sy = y;
  let sh = h;
  let rem = maxDist;
  let bouncesUsed = 0;
  let traveled = 0;

  let bRem = BARREL;
  for (let b = 0; b <= 3 && bRem > 1e-9; b++) {
    const dx = COS[sh] * bRem;
    const dy = SIN[sh] * bRem;
    const wh = raycastWallsFirst(walls, sx, sy, dx, dy, r);
    const segT = wh ? wh.t : 1;
    const sdx = dx * segT;
    const sdy = dy * segT;
    for (let i = 0; i < foes.length; i++) {
      const f = foes[i];
      if (sweepObb(sx, sy, sdx, sdy, f.x, f.y, COS[f.heading], SIN[f.heading], HL, HW, r) >= 0) {
        return { hitSeat: f.seat, bounces: bouncesUsed, dist: traveled + bRem * segT };
      }
    }
    sx += sdx;
    sy += sdy;
    traveled += bRem * segT;
    if (!wh) break;
    if (bouncesUsed >= maxBounces) return null;
    bouncesUsed++;
    const nudged = nudgeOut(sx, sy, dx, dy, wh.axis);
    sx = nudged[0]; sy = nudged[1];
    sh = reflectHeading(sh, wh.axis);
    bRem *= (1 - segT);
  }

  for (let seg = 0; seg <= maxBounces && rem > 1e-9; seg++) {
    const dx = COS[sh] * rem;
    const dy = SIN[sh] * rem;
    const wh = raycastWallsFirst(walls, sx, sy, dx, dy, r);
    const segT = wh ? wh.t : 1;
    const segLen = rem * segT;
    const sdx = dx * segT;
    const sdy = dy * segT;

    let bestF = null;
    let bestFt = 2;
    for (let i = 0; i < foes.length; i++) {
      const f = foes[i];
      const approxT = Math.min(24, (traveled + segLen * 0.5 - BARREL) / speed);
      const predX = f.x + f.vx * approxT * 0.72;
      const predY = f.y + f.vy * approxT * 0.72;
      const ft = sweepObb(sx, sy, sdx, sdy, predX, predY, COS[f.heading], SIN[f.heading], HL, HW, r);
      if (ft >= 0 && ft < bestFt) { bestFt = ft; bestF = f; }
    }
    if (bestF) {
      return { hitSeat: bestF.seat, bounces: bouncesUsed, dist: traveled + segLen * bestFt };
    }
    if (!wh) break;
    if (bouncesUsed >= maxBounces) break;
    sx += sdx;
    sy += sdy;
    traveled += segLen;
    bouncesUsed++;
    const nudged = nudgeOut(sx, sy, dx, dy, wh.axis);
    sx = nudged[0]; sy = nudged[1];
    sh = reflectHeading(sh, wh.axis);
    rem *= (1 - segT);
  }
  return null;
}

function nextCellToward(maze, grid, from, goal) {
  if (from === goal || goal < 0) return from;
  const dGoal = maze.distance(from, goal);
  if (dGoal <= 0) return from;
  const c = from % maze.cols;
  const r = (from / maze.cols) | 0;
  let best = from;
  let bestDeg = -1;
  for (let d = 0; d < 4; d++) {
    if (!maze.open(c, r, d)) continue;
    const nb = (r + DR[d]) * maze.cols + c + DC[d];
    if (maze.distance(nb, goal) !== dGoal - 1) continue;
    if (grid.deg[nb] > bestDeg) { bestDeg = grid.deg[nb]; best = nb; }
  }
  return best;
}

function pathRemainingDist(maze, grid, x, y, goal) {
  const cell = cellIndexFast(grid, x, y);
  if (goal < 0) return 0;
  const d = maze.distance(cell, goal);
  if (d <= 0) {
    const [gx, gy] = maze.cellCenter(goal);
    return Math.hypot(gx - x, gy - y);
  }
  const nb = nextCellToward(maze, grid, cell, goal);
  const [nx, ny] = maze.cellCenter(nb);
  return (d - 1) * maze.cell + Math.hypot(nx - x, ny - y);
}

// 40 candidate 24-tick rollout policies covering all 9 initial actions plus reverse-evasion
const POLICIES = [];
for (let m0 = -1; m0 <= 1; m0++) {
  for (let t0 = -1; t0 <= 1; t0++) {
    if (t0 !== 0) {
      const mAfter = m0 !== 0 ? m0 : 1;
      POLICIES.push({ m0, t0, turnDur: 2, mAfter, tAfter: 0 });
      POLICIES.push({ m0, t0, turnDur: 6, mAfter, tAfter: 0 });
      POLICIES.push({ m0, t0, turnDur: 12, mAfter, tAfter: 0 });
      POLICIES.push({ m0, t0, turnDur: 24, mAfter: m0, tAfter: t0 });
      if (m0 === 1) POLICIES.push({ m0, t0, turnDur: 4, mAfter: -1, tAfter: 0 });
    } else {
      POLICIES.push({ m0, t0: 0, turnDur: 24, mAfter: m0, tAfter: 0 });
      POLICIES.push({ m0, t0: 0, turnDur: 4, mAfter: m0 !== 0 ? m0 : 1, tAfter: 1 });
      POLICIES.push({ m0, t0: 0, turnDur: 4, mAfter: m0 !== 0 ? m0 : 1, tAfter: -1 });
      POLICIES.push({ m0, t0: 0, turnDur: 6, mAfter: -1, tAfter: 0 });
    }
  }
}

const CRATE_VALUE = { laser: 3.2, frag: 2.8, gatling: 2.6, missile: 2.2, mine: 0 };

let mem = null;

export function reset(info) {
  mem = {
    seat: info.seat,
    round: 0,
    grid: null,
    lastX: 0,
    lastY: 0,
    stuck: 0,
  };
}

export function act(view, seat) {
  if (!mem) reset({ seat });
  const me = view.me;
  if (!me || !me.alive) return 0;
  const maze = view.maze;
  const walls = maze.walls;
  const rules = view.rules;

  if (view.round !== mem.round || !mem.grid) {
    mem.round = view.round;
    mem.grid = buildSpatialGrid(maze);
    mem.lastX = me.x;
    mem.lastY = me.y;
    mem.stuck = 0;
  }
  const grid = mem.grid;

  if (view.roundTick <= 1) {
    mem.lastX = me.x;
    mem.lastY = me.y;
    mem.stuck = 0;
  }

  const moved = Math.hypot(me.x - mem.lastX, me.y - mem.lastY);
  mem.lastX = me.x;
  mem.lastY = me.y;
  if (moved < 0.3 && me.laserCharge === 0) mem.stuck++;
  else mem.stuck = Math.max(0, mem.stuck - 1);

  if (me.laserCharge > 0) return 0;

  const HORIZON = 24;
  const timeline = buildShotTimeline(view, grid, HORIZON);

  const foes = [];
  let maxFoeRoundKills = 0;
  for (let i = 0; i < view.tanks.length; i++) {
    const t = view.tanks[i];
    if (t.alive && t.seat !== seat) {
      foes.push(t);
      if (t.roundKills > maxFoeRoundKills) maxFoeRoundKills = t.roundKills;
    }
  }

  const lateRound = view.roundTick >= 1150;
  const needKillsForTimeout = lateRound && me.roundKills <= maxFoeRoundKills;
  const protectTimeoutLead = view.roundTick >= 1700 && me.roundKills > maxFoeRoundKills;

  const myCell = cellIndexFast(grid, me.x, me.y);

  // Choose target enemy: balance closeness with avoiding 2-v-1 crossfire traps
  let bestFoe = null;
  let bestFoeScore = 1e9;
  for (let i = 0; i < foes.length; i++) {
    const f = foes[i];
    const fc = cellIndexFast(grid, f.x, f.y);
    const dCell = maze.distance(myCell, fc);
    const dEuc = Math.hypot(f.x - me.x, f.y - me.y);
    // Slight preference for isolated foe when 3+ alive
    let crowd = 0;
    if (foes.length >= 2) {
      for (let j = 0; j < foes.length; j++) {
        if (i === j) continue;
        const fd = maze.distance(fc, cellIndexFast(grid, foes[j].x, foes[j].y));
        if (fd >= 0 && fd <= 2) crowd += 45;
      }
    }
    const sc = (dCell >= 0 ? dCell * 60 : 9999) + dEuc * 0.22 + crowd;
    if (sc < bestFoeScore) { bestFoeScore = sc; bestFoe = f; }
  }

  let navGoal = bestFoe ? cellIndexFast(grid, bestFoe.x, bestFoe.y) : myCell;
  let crateGoal = -1;
  if (me.weapon === null && me.gatlingLeft === 0 && !me.shellId && view.crates.length > 0 && view.phase !== 'end') {
    let bestCrateScore = -1e9;
    for (let i = 0; i < view.crates.length; i++) {
      const c = view.crates[i];
      const val = CRATE_VALUE[c.weapon] || 0;
      if (val <= 0) continue;
      const d = maze.distance(myCell, c.cell);
      if (d < 0 || d > 6) continue;
      const sc = val * 85 - d * 55;
      if (sc > bestCrateScore) { bestCrateScore = sc; crateGoal = c.cell; }
    }
    if (crateGoal >= 0) navGoal = crateGoal;
  }

  const c1 = nextCellToward(maze, grid, myCell, navGoal);
  const c2 = nextCellToward(maze, grid, c1, navGoal);
  const [wx1, wy1] = maze.cellCenter(c1);
  const [wx2, wy2] = maze.cellCenter(c2);
  let wpX = wx1;
  let wpY = wy1;
  if (c2 !== c1 && raycastLOS(walls, me.x, me.y, wx2 - me.x, wy2 - me.y, 14)) {
    wpX = wx2;
    wpY = wy2;
  }

  // Precompute LOS flags once per foe for fast muzzle-danger check inside POLICIES
  const foeHasLOS = new Uint8Array(foes.length);
  let losTarget = null;
  let losDist = 1e9;
  for (let i = 0; i < foes.length; i++) {
    const f = foes[i];
    const dx = f.x - me.x;
    const dy = f.y - me.y;
    const dist = Math.hypot(dx, dy);
    if (raycastLOS(walls, me.x, me.y, dx, dy, 3.2)) {
      foeHasLOS[i] = 1;
      if (dist < losDist) {
        losDist = dist;
        losTarget = f;
      }
    }
  }

  let interceptMissile = null;
  let interceptMissileDist = 1e9;
  for (let i = 0; i < view.shots.length; i++) {
    const s = view.shots[i];
    if (s.kind !== 'missile' || s.owner === seat) continue;
    const dx = s.x - me.x;
    const dy = s.y - me.y;
    const d = Math.hypot(dx, dy);
    if (d < 240 && d < interceptMissileDist && raycastLOS(walls, me.x, me.y, dx, dy, 3.0)) {
      interceptMissileDist = d;
      interceptMissile = s;
    }
  }

  const enemyFrags = [];
  const homingMissiles = [];
  for (let i = 0; i < view.shots.length; i++) {
    const s = view.shots[i];
    if (s.kind === 'frag' && s.owner !== seat && s.age >= 7) enemyFrags.push(s);
    if (s.kind === 'missile' && s.owner !== seat && Math.hypot(s.x - me.x, s.y - me.y) < 190) homingMissiles.push(s);
  }

  // Scan 64 headings ONLY when cooldown <= 1, no direct LOS target, normal gun, and bullet budget allows
  let bestBounceHeading = -1;
  let bestBounceScore = -1;
  const maxBounceOut = needKillsForTimeout ? 3 : 2;
  const canScanBounce = view.phase !== 'end' && me.weapon === null && me.gatlingLeft === 0 && !me.shellId &&
    me.cooldown <= 1 && me.bulletsOut < maxBounceOut && foes.length > 0 && !losTarget && !interceptMissile;
  if (canScanBounce) {
    const baseH = me.heading & 63;
    const step = me.cooldown === 0 ? 1 : 2;
    for (let k = 0; k < 64; k += step) {
      const candH = (baseH + k * 64) & ANG_MASK;
      const res = traceBounceShot(walls, me.x, me.y, candH, foes, rules.bulletSpeed, 2, 260);
      if (!res) continue;
      if (res.bounces === 2 && (me.bulletsOut >= (needKillsForTimeout ? 2 : 1) || res.dist > 195)) continue;
      const turnSteps = Math.abs(headingDiff(me.heading, candH)) / TANK_TURN;
      if (turnSteps > 6) continue;
      const sc = (res.bounces === 0 ? 1200 : res.bounces === 1 ? 800 : 450) - res.dist - turnSteps * 35;
      if (sc > bestBounceScore) {
        bestBounceScore = sc;
        bestBounceHeading = candH;
      }
    }
    if (bestBounceHeading >= 0) {
      if (!isShotFireSafe(grid, walls, me.x, me.y, bestBounceHeading, 3.2, rules.bulletSpeed, rules.bulletBounces, 34, foes, seat, false)) {
        bestBounceHeading = -1;
        bestBounceScore = -1;
      }
    }
  }

  // Same-tick snap-shot alignment precheck for t0 in {-1, 0, +1} when ready to fire
  const snapFireBonus = [0, 0, 0];
  if (view.phase !== 'end' && me.cooldown === 0 && me.weapon === null && me.gatlingLeft === 0 && !me.shellId &&
      me.bulletsOut < (rules.maxBullets - (homingMissiles.length > 0 ? 1 : 0)) && foes.length > 0) {
    for (let ti = 0; ti < 3; ti++) {
      const candH = (me.heading + (ti - 1) * TANK_TURN) & ANG_MASK;
      const hitInfo = traceBounceShot(walls, me.x, me.y, candH, foes, rules.bulletSpeed, 1, 260);
      if (hitInfo && (hitInfo.bounces === 0 || (hitInfo.bounces === 1 && hitInfo.dist < 220 && me.bulletsOut < 2))) {
        if (isShotFireSafe(grid, walls, me.x, me.y, candH, 3.2, rules.bulletSpeed, rules.bulletBounces, 32, foes, seat, hitInfo.bounces === 0)) {
          snapFireBonus[ti] = hitInfo.bounces === 0 ? 45 : 28;
        }
      }
    }
  }

  // Check 1-bounce laser line if holding laser without direct LOS
  let bestLaserHeading = -1;
  if (view.phase !== 'end' && me.weapon === 'laser' && me.cooldown <= 2 && !losTarget && foes.length > 0) {
    const baseH = me.heading & 63;
    let bestLScore = -1;
    for (let k = 0; k < 64; k += 2) {
      const candH = (baseH + k * 64) & ANG_MASK;
      if (Math.abs(headingDiff(me.heading, candH)) > TANK_TURN * 4) continue;
      const lr = evalLaserShot(walls, me.x, me.y, candH, foes, seat);
      if (lr.safeSelf && lr.hitFoe && lr.bounces <= 2) {
        const sc = 1000 - lr.dist - lr.bounces * 120;
        if (sc > bestLScore) { bestLScore = sc; bestLaserHeading = candH; }
      }
    }
  }

  const wantMoveHeading = headingOf(wpX - me.x, wpY - me.y);
  let wantAimHeading = wantMoveHeading;
  if (interceptMissile) {
    const leadT = Math.min(12, interceptMissileDist / 6.5);
    wantAimHeading = headingOf(interceptMissile.x + interceptMissile.vx * leadT - me.x, interceptMissile.y + interceptMissile.vy * leadT - me.y);
  } else if (losTarget) {
    const leadT = Math.min(18, losDist / 6.0);
    const lx = losTarget.x + losTarget.vx * leadT * 0.74;
    const ly = losTarget.y + losTarget.vy * leadT * 0.74;
    if (raycastLOS(walls, me.x, me.y, lx - me.x, ly - me.y, 3.2)) {
      wantAimHeading = headingOf(lx - me.x, ly - me.y);
    } else {
      wantAimHeading = headingOf(losTarget.x - me.x, losTarget.y - me.y);
    }
  } else if (bestLaserHeading >= 0) {
    wantAimHeading = bestLaserHeading;
  } else if (bestBounceHeading >= 0) {
    wantAimHeading = bestBounceHeading;
  }

  const startPathRem = pathRemainingDist(maze, grid, me.x, me.y, navGoal);

  const mines = [];
  for (let i = 0; i < view.mines.length; i++) {
    const m = view.mines[i];
    mines.push({
      x: m.x,
      y: m.y,
      armAt: m.armIn <= 1 ? 1 : m.armIn,
      isMine: m.owner === seat && m.ownerSafe,
    });
  }

  let bestPolicy = null;
  let bestScore = -1e18;

  for (let p = 0; p < POLICIES.length; p++) {
    const pol = POLICIES[p];
    const st = { x: me.x, y: me.y, h: me.heading };
    let hitTime = 999;
    let minClearSq = 1e9;
    let laserDanger = 0;
    let mineDanger = 0;
    let fragDanger = 0;
    let bodyBlock = 0;
    let muzzleDanger = 0;
    let gatlingWallDanger = 0;
    let safe1 = true;
    let cumPathGain = 0;

    for (let t = 1; t <= HORIZON; t++) {
      const mv = t <= pol.turnDur ? pol.m0 : pol.mAfter;
      const tn = t <= pol.turnDur ? pol.t0 : pol.tAfter;
      simTankStep(grid, st, mv, tn);
      const ux = COS[st.h];
      const uy = SIN[st.h];

      const segs = timeline[t];
      for (let s = 0; s < segs.length; s++) {
        const seg = segs[s];
        if (seg.ignoreOwner) continue;
        const d2 = segDistSqToPoint(seg.x0, seg.y0, seg.dx, seg.dy, st.x, st.y);
        const reach = HL + HW + seg.r + 4;
        if (d2 < reach * reach) {
          if (sweepObb(seg.x0, seg.y0, seg.dx, seg.dy, st.x, st.y, ux, uy, HL, HW, seg.r + 0.9) >= 0) {
            if (t < hitTime) hitTime = t;
            if (t === 1) safe1 = false;
          }
        }
        if (d2 < minClearSq) minClearSq = d2;
      }

      if (me.gatlingLeft > 0 && t <= me.gatlingLeft * 3 && (t % 3 === 1)) {
        const wd = rayWallDist(walls, st.x, st.y, st.h, 125, 2.5);
        if (wd < 68) gatlingWallDanger += 260000 / t;
        else if (wd < 110) gatlingWallDanger += (110 - wd) * (90 / t);
      }

      for (let b = 0; b < view.chargeBeams.length; b++) {
        const cb = view.chargeBeams[b];
        if (t === cb.fireIn) {
          const pts = cb.points;
          for (let j = 0; j + 3 < pts.length; j += 2) {
            if (sweepObb(pts[j], pts[j + 1], pts[j + 2] - pts[j], pts[j + 3] - pts[j + 1],
                st.x, st.y, ux, uy, HL, HW, 3.0) >= 0) {
              if (t < hitTime) hitTime = t;
              if (t === 1) safe1 = false;
            }
          }
        } else if (t < cb.fireIn) {
          const pts = cb.points;
          for (let j = 0; j + 3 < pts.length; j += 2) {
            const d2 = segDistSqToPoint(pts[j], pts[j + 1], pts[j + 2] - pts[j], pts[j + 3] - pts[j + 1], st.x, st.y);
            if (d2 < 900) laserDanger += (900 - d2) / (900 * (cb.fireIn - t + 1));
          }
        }
      }

      for (let m = 0; m < mines.length; m++) {
        const mn = mines[m];
        if (t >= mn.armAt) {
          if (mn.isMine && t <= 4 && circleHitsObb(mn.x, mn.y, 12, st.x, st.y, ux, uy, HL, HW)) continue;
          if (circleHitsObb(mn.x, mn.y, 14.2, st.x, st.y, ux, uy, HL, HW)) {
            if (t < hitTime) hitTime = t;
            if (t === 1) safe1 = false;
          }
        }
        const md2 = (mn.x - st.x) * (mn.x - st.x) + (mn.y - st.y) * (mn.y - st.y);
        if (md2 < 1400) mineDanger += (1400 - md2) * 0.0025;
      }

      if (t <= 8 && enemyFrags.length > 0) {
        for (let fi = 0; fi < enemyFrags.length; fi++) {
          const fs = enemyFrags[fi];
          const fx = fs.x + fs.vx * t;
          const fy = fs.y + fs.vy * t;
          const fd = Math.hypot(st.x - fx, st.y - fy);
          if (fd < 110 && raycastLOS(walls, fx, fy, st.x - fx, st.y - fy, 2.0)) {
            fragDanger += (110 - fd) * 2.4;
          }
        }
      }

      if (t <= 6) {
        for (let f = 0; f < foes.length; f++) {
          const foe = foes[f];
          const fx = foe.x + foe.vx * t * 0.6;
          const fy = foe.y + foe.vy * t * 0.6;
          const fd2 = (fx - st.x) * (fx - st.x) + (fy - st.y) * (fy - st.y);
          if (fd2 < 780) bodyBlock += (780 - fd2) * 0.05;
          if (foeHasLOS[f] && foe.cooldown <= 2 && fd2 < 48400) {
            const foeAimToMe = Math.abs(headingDiff(foe.heading, headingOf(st.x - fx, st.y - fy)));
            if (foeAimToMe < 210) {
              const distF = Math.sqrt(fd2);
              const urgency = foe.cooldown === 0 ? 1.7 : 1.0;
              const cdBoost = me.cooldown > 0 ? 1.5 : 0.7;
              muzzleDanger += (((210 - foeAimToMe) * 2.0 * urgency * cdBoost) / Math.max(30, distF));
            }
          }
        }
      }

      // Dynamic missile corner-break bonus: shake homing missiles behind wall corners
      if (t === 12 && homingMissiles.length > 0) {
        for (let mi = 0; mi < homingMissiles.length; mi++) {
          const ms = homingMissiles[mi];
          const mx = ms.x + ms.vx * 6;
          const my = ms.y + ms.vy * 6;
          if (!raycastLOS(walls, mx, my, st.x - mx, st.y - my, 4.0)) {
            fragDanger -= 45;
          } else {
            const md = Math.hypot(st.x - mx, st.y - my);
            if (md < 120) fragDanger += (120 - md) * 1.6;
          }
        }
      }

      if ((t === 4 || t === 12 || t === 24) && view.phase !== 'end') {
        cumPathGain += startPathRem - pathRemainingDist(maze, grid, st.x, st.y, navGoal);
      }
    }

    let score = 0;
    if (hitTime < 999) score -= 1000000 - hitTime * 35000;
    if (!safe1) score -= 500000;

    const minClear = Math.sqrt(minClearSq);
    const clearThreshold = protectTimeoutLead ? 58 : 44;
    if (minClear < clearThreshold) score -= (clearThreshold - minClear) * 19;
    score -= laserDanger * 400 + mineDanger * 22 + fragDanger + bodyBlock + muzzleDanger * 24 + gatlingWallDanger;

    if (view.phase !== 'end') {
      const h1 = (me.heading + pol.t0 * TANK_TURN) & ANG_MASK;
      const pathWeight = needKillsForTimeout ? 3.8 : protectTimeoutLead ? 1.5 : 2.5;
      score += snapFireBonus[pol.t0 + 1];
      if (interceptMissile) {
        score -= Math.abs(headingDiff(h1, wantAimHeading)) * 0.55;
      } else if (me.gatlingLeft > 0) {
        if (losTarget) score -= Math.abs(headingDiff(h1, wantAimHeading)) * 0.4;
        if (pol.m0 === -1) score += 14;
      } else if (losTarget && losDist < 250 && !protectTimeoutLead) {
        const aimErr = Math.abs(headingDiff(h1, wantAimHeading));
        score -= aimErr * 0.45;
        const endDist = Math.hypot(losTarget.x - st.x, losTarget.y - st.y);
        const idealMin = needKillsForTimeout ? 55 : 75;
        const idealMax = needKillsForTimeout ? 135 : 165;
        if (endDist < idealMin) score -= (idealMin - endDist) * 0.45;
        else if (endDist > idealMax) score -= (endDist - idealMax) * 0.38;
      } else if (bestLaserHeading >= 0) {
        score += cumPathGain * 1.4;
        score -= Math.abs(headingDiff(h1, bestLaserHeading)) * 0.4;
      } else if (bestBounceHeading >= 0 && bestBounceScore > 250) {
        score += cumPathGain * 1.6;
        score -= Math.abs(headingDiff(h1, bestBounceHeading)) * 0.28;
      } else {
        score += cumPathGain * pathWeight;
        const hErr1 = Math.abs(headingDiff(h1, wantMoveHeading));
        score -= hErr1 * 0.06;
        if (pol.m0 !== 0) score += 8;
      }

      const tc = cellIndexFast(grid, st.x, st.y);
      if (grid.deg[tc] === 1 && crateGoal !== tc) score -= 45;
      const [tcx, tcy] = maze.cellCenter(tc);
      const wallOffset = Math.hypot(st.x - tcx, st.y - tcy);
      if (wallOffset > 21) score -= (wallOffset - 21) * 0.55;
    } else {
      score += Math.min(minClear, 90) * 12;
      if (me.gatlingLeft > 0) {
        score += rayWallDist(walls, st.x, st.y, st.h, 240, 2.5) * 6;
      }
    }

    if (mem.stuck >= 10 && pol.m0 === 0) score -= 500;

    if (score > bestScore) {
      bestScore = score;
      bestPolicy = pol;
    }
  }

  const move = bestPolicy ? bestPolicy.m0 : 0;
  const turn = bestPolicy ? bestPolicy.t0 : 0;

  const postStep = { x: me.x, y: me.y, h: me.heading };
  simTankStep(grid, postStep, move, turn);

  let fire = false;
  if (me.shellId) {
    const sh = view.shots.find((s) => s.id === me.shellId);
    if (sh && sh.age >= rules.fragArmTicks) {
      const dSelf = Math.hypot(sh.x - postStep.x, sh.y - postStep.y);
      let minFoeD = 1e9;
      let foeLos = false;
      for (let i = 0; i < foes.length; i++) {
        const fd = Math.hypot(sh.x - foes[i].x, sh.y - foes[i].y);
        if (fd < minFoeD) {
          minFoeD = fd;
          foeLos = fd < 130 && raycastLOS(walls, sh.x, sh.y, foes[i].x - sh.x, foes[i].y - sh.y, 1.8);
        }
      }
      const losBack = raycastLOS(walls, sh.x, sh.y, postStep.x - sh.x, postStep.y - sh.y, 1.8);
      const selfSafe = dSelf > 245 || (!losBack && dSelf > 110);
      if (selfSafe && ((minFoeD < 120 && foeLos) || minFoeD < 82 || sh.ttl <= 12 || (sh.age > 32 && minFoeD > 140))) {
        fire = true;
      }
    }
  } else if (view.phase !== 'end' && me.cooldown === 0 && me.gatlingLeft === 0) {
    const w = me.weapon;
    if (w === null && me.bulletsOut < rules.maxBullets) {
      if (interceptMissile) {
        const leadT = Math.min(10, interceptMissileDist / 6.5);
        const mx = interceptMissile.x + interceptMissile.vx * leadT - postStep.x;
        const my = interceptMissile.y + interceptMissile.vy * leadT - postStep.y;
        if (Math.abs(headingDiff(postStep.h, headingOf(mx, my))) <= 75) {
          if (isShotFireSafe(grid, walls, postStep.x, postStep.y, postStep.h, 3.2, rules.bulletSpeed, rules.bulletBounces, 50, foes, seat, true)) {
            fire = true;
          }
        }
      }
      if (!fire && foes.length > 0) {
        const hitInfo = traceBounceShot(walls, postStep.x, postStep.y, postStep.h, foes, rules.bulletSpeed, 2, 340);
        if (hitInfo) {
          const maxNormOut = rules.maxBullets - (homingMissiles.length > 0 ? 1 : 0);
          const allowDirect = hitInfo.bounces === 0 && (
            hitInfo.dist < 140 ? me.bulletsOut < maxNormOut :
            hitInfo.dist < 290 ? me.bulletsOut < Math.min(maxNormOut, 4) :
            me.bulletsOut < 3
          );
          const allowB1 = hitInfo.bounces === 1 && hitInfo.dist < 275 && me.bulletsOut < (needKillsForTimeout || hitInfo.dist < 180 ? 3 : 2);
          const allowB2 = hitInfo.bounces === 2 && hitInfo.dist < 195 && me.bulletsOut < (needKillsForTimeout ? 2 : 1);
          if (allowDirect || allowB1 || allowB2) {
            if (isShotFireSafe(grid, walls, postStep.x, postStep.y, postStep.h, 3.2, rules.bulletSpeed, rules.bulletBounces, 32, foes, seat, hitInfo.bounces === 0)) {
              fire = true;
            }
          }
        }
      }
    } else if (w === 'laser') {
      const lr = evalLaserShot(walls, postStep.x, postStep.y, postStep.h, foes, seat);
      if (lr.safeSelf && lr.hitFoe && (lr.bounces <= 2 && lr.dist < 380)) {
        let lockSafe = true;
        const ux = COS[postStep.h];
        const uy = SIN[postStep.h];
        for (let t = 1; t <= 18; t++) {
          const segs = timeline[t];
          for (let s = 0; s < segs.length; s++) {
            if (segs[s].ignoreOwner) continue;
            if (sweepObb(segs[s].x0, segs[s].y0, segs[s].dx, segs[s].dy, postStep.x, postStep.y, ux, uy, HL, HW, segs[s].r + 1.8) >= 0) {
              lockSafe = false;
              break;
            }
          }
          if (!lockSafe) break;
        }
        if (lockSafe) fire = true;
      }
    } else if (w === 'gatling') {
      if (losTarget && losDist < 200) {
        const want = headingOf(losTarget.x - postStep.x, losTarget.y - postStep.y);
        if (Math.abs(headingDiff(postStep.h, want)) <= 90) {
          if (isGatlingStartSafe(grid, walls, postStep.x, postStep.y, postStep.h, foes, seat, losDist)) {
            fire = true;
          }
        }
      }
    } else if (w === 'frag') {
      const hasClear65 = raycastLOS(walls, postStep.x, postStep.y, COS[postStep.h] * 68, SIN[postStep.h] * 68, 5.2);
      if (hasClear65) {
        if (losTarget && losDist > 90 && losDist < 380) {
          const want = headingOf(losTarget.x - postStep.x, losTarget.y - postStep.y);
          if (Math.abs(headingDiff(postStep.h, want)) <= 75) fire = true;
        } else if (bestFoe) {
          const dBest = maze.distance(myCell, cellIndexFast(grid, bestFoe.x, bestFoe.y));
          if (dBest >= 1 && dBest <= 3 && Math.abs(headingDiff(postStep.h, wantMoveHeading)) <= 90) {
            if (rayWallDist(walls, postStep.x, postStep.y, postStep.h, 110, 5.2) >= 105) fire = true;
          }
        }
      }
    } else if (w === 'missile') {
      if (bestFoe && isMissileLaunchSafe(maze, walls, postStep.x, postStep.y, postStep.h, foes, seat)) {
        fire = true;
      }
    } else if (w === 'mine') {
      // Never cluster mines near existing mines or box ourselves in
      if (bestScore > 0 && grid.deg[myCell] >= 2) {
        const spaced = view.mines.every((m) => Math.hypot(m.x - postStep.x, m.y - postStep.y) > 95);
        const foeNear = bestFoe && maze.distance(myCell, cellIndexFast(grid, bestFoe.x, bestFoe.y)) <= 4;
        if (spaced && foeNear && !losTarget) {
          fire = true;
        }
      }
    }
  }

  let mask = 0;
  if (move > 0) mask |= 1;
  else if (move < 0) mask |= 2;
  if (turn < 0) mask |= 4;
  else if (turn > 0) mask |= 8;
  if (fire) mask |= 16;
  return mask;
}
