// Collision primitives. Pure functions, no allocation in the hot paths:
// results are written into the exported scratch object `hit`.

export const hit = { t: 0, axis: 0, inside: false };

const EPS_T = 1e-9;

/**
 * Sweep point p by displacement d (t in [0,1]) against box [x0,y0,x1,y1].
 * Returns true on hit and fills `hit`:
 *   hit.t     time of entry (0 if the point already starts inside)
 *   hit.axis  1 = entered through an x-face (vertical side), 2 = y-face, 3 = exact corner
 *   hit.inside  true if p started strictly inside the box
 */
export function sweepBox(px, py, dx, dy, x0, y0, x1, y1) {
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
  if (tEnter < -EPS_T) { hit.t = 0; hit.inside = true; hit.axis = tx0 > ty0 ? 1 : 2; return true; }
  hit.t = tEnter < 0 ? 0 : tEnter;
  hit.inside = false;
  const diff = tx0 - ty0;
  hit.axis = (diff < 1e-12 && diff > -1e-12) ? 3 : diff > 0 ? 1 : 2;
  return true;
}

/**
 * Sweep a circle centre against an oriented box (tank hull) inflated by r.
 * (cx, cy) box centre, (ux, uy) unit forward axis, hl / hw half length / width.
 * Returns entry time in [0,1], or -1 if no hit. Starting inside counts as t = 0.
 */
export function sweepObb(px, py, dx, dy, cx, cy, ux, uy, hl, hw, r) {
  const rx = px - cx, ry = py - cy;
  const lx = rx * ux + ry * uy, ly = -rx * uy + ry * ux;
  const ldx = dx * ux + dy * uy, ldy = -dx * uy + dy * ux;
  const ex = hl + r, ey = hw + r;
  if (!sweepBox(lx, ly, ldx, ldy, -ex, -ey, ex, ey)) return -1;
  return hit.t;
}

/** Is point (px,py) within distance r of the oriented box? */
export function circleHitsObb(px, py, r, cx, cy, ux, uy, hl, hw) {
  const rx = px - cx, ry = py - cy;
  let lx = rx * ux + ry * uy, ly = -rx * uy + ry * ux;
  const qx = lx > hl ? lx - hl : lx < -hl ? lx + hl : 0;
  const qy = ly > hw ? ly - hw : ly < -hw ? ly + hw : 0;
  return qx * qx + qy * qy < r * r;
}

export const mtv = { x: 0, y: 0 };

/**
 * SAT test oriented box vs axis-aligned rect. On overlap writes the minimum
 * translation (to apply to the oriented box) into `mtv` and returns true.
 */
export function obbVsRect(cx, cy, ux, uy, hl, hw, x0, y0, x1, y1) {
  const ex = (x1 - x0) / 2, ey = (y1 - y0) / 2;
  const rx = (x0 + x1) / 2, ry = (y0 + y1) / 2;
  const ax = ux < 0 ? -ux : ux, ay = uy < 0 ? -uy : uy;
  const dx = cx - rx, dy = cy - ry;
  // axis X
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
  let best = px, bx = dx < 0 ? -1 : 1, by = 0;
  if (py < best) { best = py; bx = 0; by = dy < 0 ? -1 : 1; }
  if (pu < best) { best = pu; const s = du < 0 ? -1 : 1; bx = s * ux; by = s * uy; }
  if (pv < best) { best = pv; const s = dv < 0 ? -1 : 1; bx = -s * uy; by = s * ux; }
  const push = best + 1e-6;
  mtv.x = bx * push; mtv.y = by * push;
  return true;
}

/**
 * SAT test between two oriented boxes. On overlap writes into `mtv` the
 * translation to apply to box A (box B should get the opposite) and returns true.
 */
export function obbVsObb(ax_, ay_, aux, auy, ahl, ahw, bx_, by_, bux, buy, bhl, bhw) {
  const dx = bx_ - ax_, dy = by_ - ay_;
  const axes = [aux, auy, -auy, aux, bux, buy, -buy, bux];
  let best = Infinity, nx = 0, ny = 0;
  for (let k = 0; k < 8; k += 2) {
    const lx = axes[k], ly = axes[k + 1];
    const ra = ahl * Math.abs(aux * lx + auy * ly) + ahw * Math.abs(-auy * lx + aux * ly);
    const rb = bhl * Math.abs(bux * lx + buy * ly) + bhw * Math.abs(-buy * lx + bux * ly);
    const d = dx * lx + dy * ly;
    const o = ra + rb - Math.abs(d);
    if (o <= 0) return false;
    if (o < best) { best = o; const s = d < 0 ? 1 : -1; nx = s * lx; ny = s * ly; }
  }
  const push = best + 1e-6;
  mtv.x = nx * push; mtv.y = ny * push;
  return true;
}
