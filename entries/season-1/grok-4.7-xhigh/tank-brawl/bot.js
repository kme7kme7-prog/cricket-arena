// grok-4-7-xhigh brawl v1
// Stay inside the shrinking zone, take a +1 shot, and do not spend a bullet on hurt armor.
const DIRS = ['up', 'right', 'down', 'left'];
const DD = [[0, -1], [1, 0], [0, 1], [-1, 0]];
const G = 26;

let mem = null;

function cheb(ax, ay, bx, by) {
  const dx = ax > bx ? ax - bx : bx - ax;
  const dy = ay > by ? ay - by : by - ay;
  return dx > dy ? dx : dy;
}

function stand(map, x, y) {
  if (x < 0 || y < 0 || x + 1 >= G || y + 1 >= G) return false;
  for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) {
    const t = map[y + dy][x + dx];
    if (t === 1 || t === 2 || t === 3 || t === 5) return false;
  }
  return true;
}

function overlap(ax, ay, bx, by) {
  return ax < bx + 2 && ax + 2 > bx && ay < by + 2 && ay + 2 > by;
}

function inZone(x, y, zone) {
  return x >= zone.min && y >= zone.min && x + 1 <= zone.max && y + 1 <= zone.max;
}

function entered(x, y, dir) {
  if (dir === 0) return [x, y - 1, x + 1, y - 1];
  if (dir === 1) return [x + 2, y, x + 2, y + 1];
  if (dir === 2) return [x, y + 2, x + 1, y + 2];
  return [x - 1, y, x - 1, y + 1];
}

function terrainBlocks(map, x, y) {
  if (x < 0 || y < 0 || x >= G || y >= G) return true;
  const t = map[y][x];
  return t === 1 || t === 2 || t === 3 || t === 5;
}

function bulletStops(map, x, y) {
  if (x < 0 || y < 0 || x >= G || y >= G) return true;
  const t = map[y][x];
  return t === 1 || t === 2 || t === 5;
}

function bodyHit(enemies, x, y) {
  if (!enemies) return false;
  for (let i = 0; i < enemies.length; i++) {
    const e = enemies[i];
    if (x >= e.x && x <= e.x + 1 && y >= e.y && y <= e.y + 1) return true;
  }
  return false;
}

function moveResult(map, x, y, dir, enemies) {
  const cells = entered(x, y, dir);
  for (let i = 0; i < 4; i += 2) {
    const cx = cells[i];
    const cy = cells[i + 1];
    if (terrainBlocks(map, cx, cy) || bodyHit(enemies, cx, cy)) return { x, y, dir, moved: false };
  }
  const nx = x + DD[dir][0];
  const ny = y + DD[dir][1];
  if (bodyHit(enemies, nx, ny) || overlapAny(enemies, nx, ny)) return { x, y, dir, moved: false };
  return { x: nx, y: ny, dir, moved: true };
}

function overlapAny(enemies, x, y) {
  if (!enemies) return false;
  for (let i = 0; i < enemies.length; i++) if (overlap(x, y, enemies[i].x, enemies[i].y)) return true;
  return false;
}

function muzzle(x, y, dir) {
  if (dir === 0) return [x, y - 1];
  if (dir === 1) return [x + 2, y];
  if (dir === 2) return [x, y + 2];
  return [x - 1, y];
}

function cast(map, x, y, dir, enemies) {
  const m = muzzle(x, y, dir);
  let cx = m[0];
  let cy = m[1];
  const dx = DD[dir][0];
  const dy = DD[dir][1];
  for (let n = 0; n < 28; n++) {
    if (cx < 0 || cy < 0 || cx >= G || cy >= G) return { kind: 'oob' };
    const t = map[cy][cx];
    if (t === 2) return { kind: 'steel' };
    if (t === 1) return { kind: 'brick', x: cx, y: cy };
    if (enemies) {
      for (let i = 0; i < enemies.length; i++) {
        const e = enemies[i];
        if ((e.inv | 0) > 0) continue;
        if (cx >= e.x && cx <= e.x + 1 && cy >= e.y && cy <= e.y + 1) return { kind: 'tank', tank: e };
      }
    }
    cx += dx;
    cy += dy;
  }
  return { kind: 'none' };
}

function fly(map, x, y, dir) {
  if (x < 0 || y < 0 || x >= G || y >= G) return null;
  if (bulletStops(map, x, y)) return null;
  let cx = x;
  let cy = y;
  const dx = DD[dir][0];
  const dy = DD[dir][1];
  for (let i = 0; i < 3; i++) {
    cx += dx;
    cy += dy;
    if (cx < 0 || cy < 0 || cx >= G || cy >= G) return null;
    if (bulletStops(map, cx, cy)) return null;
  }
  return [cx, cy];
}

function pushSweep(map, x, y, dir, out, steps) {
  let cx = x;
  let cy = y;
  const dx = DD[dir][0];
  const dy = DD[dir][1];
  const n = steps || 4;
  for (let step = 0; step < n; step++) {
    if (step > 0) {
      cx += dx;
      cy += dy;
    }
    if (cx < 0 || cy < 0 || cx >= G || cy >= G) return;
    out.push(cx, cy);
    if (bulletStops(map, cx, cy)) return;
  }
}

function covered(cells, x, y) {
  for (let i = 0; i < cells.length; i += 2) {
    if (cells[i] >= x && cells[i] <= x + 1 && cells[i + 1] >= y && cells[i + 1] <= y + 1) return true;
  }
  return false;
}

function blocked(blocks, x, y) {
  if (!blocks) return false;
  for (let i = 0; i < blocks.length; i++) if (blocks[i].x === x && blocks[i].y === y) return true;
  return false;
}

function bfs(map, sx, sy, enemies, blocks) {
  const dist = new Int16Array(G * G);
  const parent = new Int16Array(G * G);
  for (let i = 0; i < dist.length; i++) {
    dist[i] = -1;
    parent[i] = -1;
  }
  if (!stand(map, sx, sy)) return { dist, parent };
  const q = [sx, sy];
  dist[sy * G + sx] = 0;
  for (let qi = 0; qi < q.length; qi += 2) {
    const x = q[qi];
    const y = q[qi + 1];
    const base = dist[y * G + x];
    for (let d = 0; d < 4; d++) {
      const r = moveResult(map, x, y, d, enemies);
      if (!r.moved || blocked(blocks, r.x, r.y)) continue;
      const k = r.y * G + r.x;
      if (dist[k] !== -1) continue;
      dist[k] = base + 1;
      parent[k] = y * G + x;
      q.push(r.x, r.y);
    }
  }
  return { dist, parent };
}

function axisTiles(map, en, zone) {
  const out = [];
  const vx = en.x + 1;
  if (vx >= 0 && vx <= 24) {
    for (let y = 0; y <= 24; y++) {
      if ((y > en.y ? y - en.y : en.y - y) < 2) continue;
      if (!stand(map, vx, y) || !inZone(vx, y, zone) || cheb(vx, y, en.x, en.y) > 6) continue;
      const dir = en.y < y ? 0 : 2;
      const hit = cast(map, vx, y, dir, [en]);
      if (hit.kind === 'tank') out.push({ x: vx, y, dir });
    }
  }
  const hy = en.y + 1;
  if (hy >= 0 && hy <= 24) {
    for (let x = 0; x <= 24; x++) {
      if ((x > en.x ? x - en.x : en.x - x) < 2) continue;
      if (!stand(map, x, hy) || !inZone(x, hy, zone) || cheb(x, hy, en.x, en.y) > 6) continue;
      const dir = en.x < x ? 3 : 1;
      const hit = cast(map, x, hy, dir, [en]);
      if (hit.kind === 'tank') out.push({ x, y: hy, dir });
    }
  }
  return out;
}

function activeZone(state) {
  const z = state.arena.safeZone;
  if (z.nextShrinkTick !== null && z.nextShrinkTick !== undefined && z.nextShrinkTick - state.tick <= 15) {
    const min = z.nextMin;
    return { min, max: 25 - min };
  }
  return { min: z.min, max: z.max };
}

function centerGoal(map, zone) {
  let best = null;
  let bestD = 999;
  for (let y = zone.min; y <= zone.max - 1 && y <= 24; y++) {
    for (let x = zone.min; x <= zone.max - 1 && x <= 24; x++) {
      if (!stand(map, x, y)) continue;
      const d = Math.abs(x - 12) + Math.abs(y - 12);
      if (d < bestD) {
        bestD = d;
        best = { x, y };
      }
    }
  }
  return best || { x: 12, y: 12 };
}

function noteEnemies(state) {
  const seen = state.radar.tanks || [];
  const ids = {};
  for (let i = 0; i < seen.length; i++) {
    const t = seen[i];
    ids[t.id] = 1;
    mem.foes[t.id] = {
      id: t.id, x: t.x, y: t.y, dir: t.dir, inv: t.invincibleTicks | 0,
      hurt: t.hurtTicks | 0, hp: t.hp | 0, tick: state.tick, seen: 1,
    };
  }
  const keys = Object.keys(mem.foes);
  for (let i = 0; i < keys.length; i++) {
    const id = keys[i];
    if (!ids[id]) mem.foes[id].seen = 0;
    if (state.tick - mem.foes[id].tick > 8) delete mem.foes[id];
  }
}

function liveFoes() {
  const out = [];
  const keys = Object.keys(mem.foes);
  for (let i = 0; i < keys.length; i++) {
    const e = mem.foes[keys[i]];
    if (e.seen || mem.tick - e.tick <= 4) out.push(e);
  }
  return out;
}

function syncOwn(state, me) {
  const map = state.map;
  const flown = [];
  const list = mem.own || [];
  for (let i = 0; i < list.length; i++) {
    const p = fly(map, list[i].x, list[i].y, list[i].dir);
    if (p) flown.push({ x: p[0], y: p[1], dir: list[i].dir });
  }
  if (mem.pending) {
    const p = fly(map, mem.pending.x, mem.pending.y, mem.pending.dir);
    if (p) flown.push({ x: p[0], y: p[1], dir: mem.pending.dir });
    mem.pending = null;
  }
  const seen = state.radar.bullets || [];
  const kept = [];
  for (let i = 0; i < flown.length; i++) {
    const b = flown[i];
    let match = false;
    for (let j = 0; j < seen.length; j++) {
      if (seen[j].x === b.x && seen[j].y === b.y && seen[j].dir === b.dir) match = true;
    }
    if (match || cheb(me.x, me.y, b.x, b.y) > 6) kept.push(b);
  }
  mem.own = kept;
}

function hostileBullets(state) {
  const seen = state.radar.bullets || [];
  const out = [];
  for (let i = 0; i < seen.length; i++) {
    const b = seen[i];
    let mine = false;
    for (let j = 0; j < mem.own.length; j++) {
      if (mem.own[j].x === b.x && mem.own[j].y === b.y && mem.own[j].dir === b.dir) mine = true;
    }
    if (!mine) out.push(b);
  }
  return out;
}

function wantFire(state, me, enemies) {
  if (me.fireCooldown > 0 || me.respawnTicks > 0 || !me.onField) return false;
  if ((mem.own ? mem.own.length : 0) >= 2) return false;
  if ((me.invincibleTicks | 0) > 8) return false;
  const hit = cast(state.map, me.x, me.y, me.dir, enemies);
  if (hit.kind !== 'tank') return false;
  if ((hit.tank.hurt | 0) > 0) return false;
  if ((hit.tank.inv | 0) > 0) return false;
  return true;
}

function pickGoal(state, me, zone, enemies, blocks) {
  const map = state.map;
  let best = null;
  for (let i = 0; i < enemies.length; i++) {
    const en = enemies[i];
    if (cheb(me.x, me.y, en.x, en.y) > 7) continue;
    const tiles = axisTiles(map, en, zone);
    const search = bfs(map, me.x, me.y, enemies, blocks);
    for (let k = 0; k < tiles.length; k++) {
      const c = tiles[k];
      const ax = c.x - DD[c.dir][0];
      const ay = c.y - DD[c.dir][1];
      let gx = c.x;
      let gy = c.y;
      if (stand(map, ax, ay) && inZone(ax, ay, zone) && !overlapAny(enemies, ax, ay)) {
        gx = ax;
        gy = ay;
      }
      const d = search.dist[gy * G + gx];
      if (d < 0 || d > 14) continue;
      if (!best || d < best.d) best = { x: c.x, y: c.y, gx, gy, d, dir: c.dir, kind: 'fight' };
    }
  }
  if (best) return best;
  const box = state.arena.supply;
  const wantRepair = me.hp < me.maxHp;
  const wantRapid = (me.rapidTicks | 0) === 0 && enemies.length === 0;
  if (box && inZone(box.x, box.y, zone) && stand(map, box.x, box.y) && (wantRepair || wantRapid)) {
    const soon = box.available || box.appearTick - state.tick <= 12;
    if (soon) return { x: box.x, y: box.y, gx: box.x, gy: box.y, d: 0, kind: 'supply' };
  }
  const c = centerGoal(map, zone);
  return { x: c.x, y: c.y, gx: c.x, gy: c.y, d: 0, kind: 'center' };
}

function plan(state, me, zone, enemies, threat, pred) {
  const map = state.map;
  const blocks = mem.blocks || [];
  const goal = pickGoal(state, me, zone, enemies, blocks);
  const goalDist = bfs(map, goal.gx, goal.gy, enemies, blocks).dist;
  let commit = null;
  let aim = goal.dir;
  if (goal.dir !== undefined) {
    const onShot = me.x === goal.x && me.y === goal.y;
    const onApproach = me.x === goal.gx && me.y === goal.gy && (goal.gx !== goal.x || goal.gy !== goal.y);
    if (onShot && me.dir === goal.dir) {
      const live = cast(map, me.x, me.y, goal.dir, enemies);
      if (live.kind === 'tank' && (live.tank.hurt | 0) === 0) commit = 'stay';
    } else if (onApproach) commit = DIRS[goal.dir];
    aim = goal.dir;
  }
  const moves = ['stay', 'up', 'right', 'down', 'left'];
  let best = null;
  for (let i = 0; i < moves.length; i++) {
    const mv = moves[i];
    let pose;
    if (mv === 'stay') pose = { x: me.x, y: me.y, dir: me.dir, moved: false };
    else pose = moveResult(map, me.x, me.y, DIRS.indexOf(mv), enemies);
    if (pose.moved && blocked(blocks, pose.x, pose.y)) pose = { x: me.x, y: me.y, dir: DIRS.indexOf(mv), moved: false };
    let s = 0;
    const inv = me.invincibleTicks | 0;
    if (!inZone(pose.x, pose.y, zone)) s -= 8000;
    if (inv <= 0 && covered(threat, pose.x, pose.y)) s -= 100000;
    else if (inv <= 0 && covered(pred, pose.x, pose.y)) s -= 420;
    if (goalDist && pose.moved) {
      const d0 = goalDist[me.y * G + me.x];
      const d1 = goalDist[pose.y * G + pose.x];
      if (d0 >= 0 && d1 >= 0 && d1 < d0) s += 150;
    }
    if (commit && mv === commit) s += 220;
    if (aim !== undefined && mv === 'stay' && me.dir === aim && me.x === goal.x && me.y === goal.y) s += 80;
    if (!best || s > best.s) best = { s, move: mv, pose };
  }
  const intent = goal.kind === 'fight' ? 'pursue' : goal.kind === 'supply' ? 'resupply' : 'advance';
  return { move: best.move, pose: best.pose, intent };
}

function decide(state) {
  const me = state.self;
  if (!mem || state.tick < mem.tick || mem.mapId !== state.mapId) {
    mem = { tick: -1, mapId: state.mapId, foes: {}, own: [], pending: null, blocks: [], px: me.x, py: me.y, desired: null, still: 0 };
  }
  mem.tick = state.tick;
  if (me.respawnTicks > 0 || !me.onField) {
    mem.own = [];
    mem.pending = null;
    mem.px = me.x;
    mem.py = me.y;
    return { move: 'stay', fire: false, intent: 'hold' };
  }
  noteEnemies(state);
  syncOwn(state, me);
  const zone = activeZone(state);
  const enemies = liveFoes();
  const bodies = [];
  for (let i = 0; i < enemies.length; i++) if (enemies[i].seen) bodies.push(enemies[i]);
  const hostile = hostileBullets(state);
  const threat = [];
  const pred = [];
  for (let i = 0; i < hostile.length; i++) pushSweep(state.map, hostile[i].x, hostile[i].y, hostile[i].dir, threat, 4);
  for (let i = 0; i < bodies.length; i++) {
    const e = bodies[i];
    if ((e.hurt | 0) > 0 || (e.inv | 0) > 0) continue;
    const m = muzzle(e.x, e.y, e.dir);
    if (m[0] >= 0 && m[1] >= 0 && m[0] < G && m[1] < G) pushSweep(state.map, m[0], m[1], e.dir, pred, 4);
  }
  const chosen = plan(state, me, zone, bodies.length ? bodies : enemies, threat, pred);
  const fire = wantFire(state, me, bodies);
  if (fire) {
    const m = muzzle(me.x, me.y, me.dir);
    mem.pending = { x: m[0], y: m[1], dir: me.dir };
  }
  if (mem.desired && (mem.desired.x !== me.x || mem.desired.y !== me.y) && me.x === mem.px && me.y === mem.py) {
    const keep = [];
    for (let i = 0; i < mem.blocks.length; i++) if (state.tick <= mem.blocks[i].until) keep.push(mem.blocks[i]);
    keep.push({ x: mem.desired.x, y: mem.desired.y, until: state.tick + 20 });
    mem.blocks = keep.length > 8 ? keep.slice(keep.length - 8) : keep;
  } else if (me.x !== mem.px || me.y !== mem.py) {
    const keep = [];
    for (let i = 0; i < mem.blocks.length; i++) if (state.tick <= mem.blocks[i].until) keep.push(mem.blocks[i]);
    mem.blocks = keep;
  }
  mem.px = me.x;
  mem.py = me.y;
  mem.desired = { x: chosen.pose.x, y: chosen.pose.y };
  return { move: chosen.move, fire, intent: chosen.intent };
}
