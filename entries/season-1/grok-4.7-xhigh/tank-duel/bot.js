// grok-4-7-xhigh duel v6
// Step by manhattan so routes cannot ping-pong. Shoot a blocker before the last base hit.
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

function moveResult(map, x, y, dir, en) {
  const cells = entered(x, y, dir);
  for (let i = 0; i < 4; i += 2) {
    const cx = cells[i];
    const cy = cells[i + 1];
    if (terrainBlocks(map, cx, cy)) return { x, y, dir, moved: false };
    if (en && cx >= en.x && cx <= en.x + 1 && cy >= en.y && cy <= en.y + 1) return { x, y, dir, moved: false };
  }
  const nx = x + DD[dir][0];
  const ny = y + DD[dir][1];
  if (en && overlap(nx, ny, en.x, en.y)) return { x, y, dir, moved: false };
  return { x: nx, y: ny, dir, moved: true };
}

function muzzle(x, y, dir) {
  if (dir === 0) return [x, y - 1];
  if (dir === 1) return [x + 2, y];
  if (dir === 2) return [x, y + 2];
  return [x - 1, y];
}

function cast(map, x, y, dir, en, enemyBase, ownBase) {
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
    if (t === 5) {
      if (enemyBase && cx >= enemyBase.x && cx < enemyBase.x + 2 && cy >= enemyBase.y && cy < enemyBase.y + 2) return { kind: 'enemyBase', x: cx, y: cy };
      if (ownBase && cx >= ownBase.x && cx < ownBase.x + 2 && cy >= ownBase.y && cy < ownBase.y + 2) return { kind: 'ownBase', x: cx, y: cy };
      return { kind: 'base', x: cx, y: cy };
    }
    if (en && en.inv <= 0 && cx >= en.x && cx <= en.x + 1 && cy >= en.y && cy <= en.y + 1) return { kind: 'tank' };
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
    const cx = cells[i];
    const cy = cells[i + 1];
    if (cx >= x && cx <= x + 1 && cy >= y && cy <= y + 1) return true;
  }
  return false;
}

function bfs(map, sx, sy, block, en) {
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
      const r = moveResult(map, x, y, d, en);
      if (!r.moved) continue;
      if (blocked(block, r.x, r.y)) continue;
      const k = r.y * G + r.x;
      if (dist[k] !== -1) continue;
      dist[k] = base + 1;
      parent[k] = y * G + x;
      q.push(r.x, r.y);
    }
  }
  return { dist, parent };
}

function blocked(blocks, x, y) {
  if (!blocks) return false;
  if (blocks.x !== undefined) return blocks.x === x && blocks.y === y;
  for (let i = 0; i < blocks.length; i++) if (blocks[i].x === x && blocks[i].y === y) return true;
  return false;
}

function firstDir(parent, sx, sy, tx, ty) {
  const sk = sy * G + sx;
  let cur = ty * G + tx;
  if (cur === sk) return -1;
  if (parent[cur] === -1) return -2;
  let guard = 0;
  while (parent[cur] !== -1 && parent[cur] !== sk) {
    cur = parent[cur];
    if (++guard > 700) return -2;
  }
  if (parent[cur] !== sk) return -2;
  const x = cur % G;
  const y = (cur / G) | 0;
  if (x === sx && y === sy - 1) return 0;
  if (x === sx + 1 && y === sy) return 1;
  if (x === sx && y === sy + 1) return 2;
  if (x === sx - 1 && y === sy) return 3;
  return -2;
}

function attackTiles(base) {
  const y = base.y < 13 ? base.y + 2 : base.y - 2;
  return [{ x: base.x, y }, { x: base.x + 1, y }];
}

function defendTiles(base) {
  const y = base.y < 13 ? base.y + 3 : base.y - 3;
  return [{ x: base.x, y }, { x: base.x + 1, y }];
}

function aimFor(kind, x, y, state) {
  if (kind === 'defend') {
    return state.base.y > y ? 0 : 2;
  }
  return state.enemyBase.y < y ? 0 : 2;
}

function badAlign(x, y, en) {
  const dx = x - en.x;
  const dy = y - en.y;
  const adx = dx < 0 ? -dx : dx;
  const ady = dy < 0 ? -dy : dy;
  if (adx < 2 && ady < 2) return true;
  if (adx >= 2 && (dy === 0 || dy === -1)) return true;
  if (ady >= 2 && (dx === 0 || dx === -1)) return true;
  return false;
}

function laneScore(x, y, en) {
  const xr = x - en.x;
  const yr = y - en.y;
  if ((xr < 0 ? -xr : xr) < 2 && (yr < 0 ? -yr : yr) < 2) return -400;
  let s = 0;
  const vSep = (yr < 0 ? -yr : yr) >= 2;
  const hSep = (xr < 0 ? -xr : xr) >= 2;
  if (vSep && xr === 1) s += 70;
  else if (vSep && xr === 0) s += 22;
  else if (vSep && xr === -1) s -= 75;
  if (hSep && yr === 1) s += 70;
  else if (hSep && yr === 0) s += 22;
  else if (hSep && yr === -1) s -= 75;
  const c = cheb(x, y, en.x, en.y);
  if (c >= 2 && c <= 4) s += 18;
  else if (c > 9) s -= 12;
  return s;
}

function axisTiles(map, en, eb, ob, plus) {
  const out = [];
  const vx = plus ? en.x + 1 : en.x;
  if (vx >= 0 && vx <= 24) {
    for (let y = 0; y <= 24; y++) {
      if ((y > en.y ? y - en.y : en.y - y) < 2) continue;
      if (!stand(map, vx, y) || cheb(vx, y, en.x, en.y) > 6) continue;
      const dir = en.y < y ? 0 : 2;
      const hit = cast(map, vx, y, dir, en, eb, ob);
      if (hit.kind === 'tank') out.push({ x: vx, y, dir });
    }
  }
  const hy = plus ? en.y + 1 : en.y;
  if (hy >= 0 && hy <= 24) {
    for (let x = 0; x <= 24; x++) {
      if ((x > en.x ? x - en.x : en.x - x) < 2) continue;
      if (!stand(map, x, hy) || cheb(x, hy, en.x, en.y) > 6) continue;
      const dir = en.x < x ? 3 : 1;
      const hit = cast(map, x, hy, dir, en, eb, ob);
      if (hit.kind === 'tank') out.push({ x, y: hy, dir });
    }
  }
  return out;
}

function clearFightTiles(map, en, eb, ob) {
  const plus = axisTiles(map, en, eb, ob, true);
  if (plus.length) return plus;
  return axisTiles(map, en, eb, ob, false);
}

function enemyBeyondBrick(me, dir, en) {
  if (!en) return false;
  if (dir === 0 || dir === 2) {
    if (!(me.x === en.x || me.x === en.x + 1)) return false;
    if (dir === 0 && en.y >= me.y) return false;
    if (dir === 2 && en.y <= me.y) return false;
    const dy = me.y > en.y ? me.y - en.y : en.y - me.y;
    return dy <= 8;
  }
  if (!(me.y === en.y || me.y === en.y + 1)) return false;
  if (dir === 1 && en.x <= me.x) return false;
  if (dir === 3 && en.x >= me.x) return false;
  const dx = me.x > en.x ? me.x - en.x : en.x - me.x;
  return dx <= 8;
}

function freshEnemy(state) {
  if (!mem.enemy || state.enemy.respawnTicks > 0) return null;
  if (state.tick - mem.enemy.tick > 10) return null;
  return mem.enemy;
}

function seenEnemy(state) {
  const en = freshEnemy(state);
  if (!en || !en.seen) return null;
  return en;
}

function noteEnemy(state) {
  const t = (state.radar.tanks && state.radar.tanks[0]) || (state.baseRadar.tanks && state.baseRadar.tanks[0]) || null;
  if (t) {
    mem.enemy = { x: t.x, y: t.y, dir: t.dir, inv: t.invincibleTicks | 0, tick: state.tick, seen: 1 };
  } else if (mem.enemy) {
    mem.enemy.seen = 0;
  }
}

function allBullets(state) {
  const out = [];
  const lists = [state.radar.bullets || [], state.baseRadar.bullets || []];
  for (let li = 0; li < lists.length; li++) {
    const list = lists[li];
    for (let i = 0; i < list.length; i++) {
      const b = list[i];
      let dup = false;
      for (let j = 0; j < out.length; j++) {
        if (out[j].x === b.x && out[j].y === b.y && out[j].dir === b.dir) dup = true;
      }
      if (!dup) out.push(b);
    }
  }
  return out;
}

function syncOwn(state, me) {
  const map = state.map;
  if (mem.pending) {
    const p = fly(map, mem.pending.x, mem.pending.y, mem.pending.dir);
    mem.own = p ? { x: p[0], y: p[1], dir: mem.pending.dir } : null;
    mem.pending = null;
  } else if (mem.own) {
    const p = fly(map, mem.own.x, mem.own.y, mem.own.dir);
    mem.own = p ? { x: p[0], y: p[1], dir: mem.own.dir } : null;
  }
  if (!mem.own) return;
  const seen = allBullets(state);
  let match = false;
  for (let i = 0; i < seen.length; i++) {
    const b = seen[i];
    if (b.x === mem.own.x && b.y === mem.own.y && b.dir === mem.own.dir) match = true;
  }
  const nearSelf = cheb(me.x, me.y, mem.own.x, mem.own.y) <= 6;
  const nearBase = cheb(state.base.x, state.base.y, mem.own.x, mem.own.y) <= 5;
  if (!match && (nearSelf || nearBase)) mem.own = null;
}

function hostileBullets(state) {
  const seen = allBullets(state);
  const out = [];
  for (let i = 0; i < seen.length; i++) {
    const b = seen[i];
    if (mem.own && b.x === mem.own.x && b.y === mem.own.y && b.dir === mem.own.dir) continue;
    out.push(b);
  }
  return out;
}

function wantFire(state, me) {
  if (me.fireCooldown > 0 || me.respawnTicks > 0 || mem.own) return false;
  const en = seenEnemy(state);
  const hit = cast(state.map, me.x, me.y, me.dir, en, state.enemyBase, state.base);
  if (hit.kind === 'ownBase' || hit.kind === 'steel' || hit.kind === 'oob' || hit.kind === 'none') return false;
  if (hit.kind === 'enemyBase') return state.enemyBase.shieldTicks <= 1;
  if (hit.kind === 'tank') return me.invincibleTicks <= 8;
  if (hit.kind === 'brick' && me.invincibleTicks <= 0 && enemyBeyondBrick(me, me.dir, en)) return true;
  return false;
}

function selectTarget(state, me, en) {
  const attacks = attackTiles(state.enemyBase);
  const defends = defendTiles(state.base);
  const onAttack = attacks.some(c => c.x === me.x && c.y === me.y);
  const alert = !!(state.base.alert || (state.baseRadar.tanks && state.baseRadar.tanks.length));
  const known = !!(en && (en.seen || state.tick - en.tick <= 4));
  const nearHome = !!(known && cheb(en.x, en.y, state.base.x, state.base.y) <= 8);
  const late = state.tick >= 1550;
  const lifeLead = me.lives - state.enemy.lives;
  const finishing = state.enemyBase.hp <= 2 && state.enemyBase.hp <= state.base.hp;
  if (finishing && onAttack) return { cells: attacks, kind: 'attack', intent: 'siege' };
  if (finishing && known && cheb(me.x, me.y, en.x, en.y) <= 3) {
    const fights = clearFightTiles(state.map, en, state.enemyBase, state.base);
    if (fights.length) return { cells: fights, kind: 'fight', intent: 'pursue' };
  }
  if (finishing) return { cells: attacks, kind: 'attack', intent: 'siege' };
  if (onAttack && known && state.enemyBase.hp > 1 && badAlign(me.x, me.y, en) && cheb(me.x, me.y, en.x, en.y) <= 6) {
    const fights = clearFightTiles(state.map, en, state.enemyBase, state.base);
    if (fights.length) return { cells: fights, kind: 'fight', intent: 'pursue' };
  }
  if ((alert || nearHome) && state.base.hp < state.enemyBase.hp && !onAttack) {
    if (known) {
      const fights = clearFightTiles(state.map, en, state.enemyBase, state.base);
      if (fights.length) return { cells: fights, kind: 'fight', intent: 'defend' };
    }
    return { cells: defends, kind: 'defend', intent: 'defend' };
  }
  if (late && lifeLead > 0 && state.base.hp > 1 && !onAttack) return { cells: defends, kind: 'defend', intent: 'defend' };
  if (known) {
    const blocking = attacks.some(c => overlap(c.x, c.y, en.x, en.y));
    const close = cheb(me.x, me.y, en.x, en.y) <= 4;
    if ((blocking || close) && !onAttack) {
      const fights = clearFightTiles(state.map, en, state.enemyBase, state.base);
      if (fights.length) return { cells: fights, kind: 'fight', intent: 'pursue' };
    }
  }
  return { cells: attacks, kind: 'attack', intent: 'siege' };
}

function chooseCell(map, me, cells, block, en, threat, pred) {
  const search = bfs(map, me.x, me.y, block, en);
  let best = null;
  for (let i = 0; i < cells.length; i++) {
    const c = cells[i];
    if (c.x < 0 || c.y < 0 || c.x > 24 || c.y > 24) continue;
    if (!stand(map, c.x, c.y)) continue;
    if (blocked(block, c.x, c.y)) continue;
    if (en && en.seen && overlap(c.x, c.y, en.x, en.y)) continue;
    let gx = c.x;
    let gy = c.y;
    if (c.dir !== undefined) {
      const ax = c.x - DD[c.dir][0];
      const ay = c.y - DD[c.dir][1];
      if (stand(map, ax, ay) && !(en && en.seen && overlap(ax, ay, en.x, en.y))) {
        gx = ax;
        gy = ay;
      }
    }
    let d = search.dist[gy * G + gx];
    if (d < 0 && (gx !== c.x || gy !== c.y)) {
      gx = c.x;
      gy = c.y;
      d = search.dist[gy * G + gx];
    }
    if (d < 0) continue;
    let penalty = 0;
    const sd = firstDir(search.parent, me.x, me.y, gx, gy);
    if (sd >= 0) {
      const pose = moveResult(map, me.x, me.y, sd, en && en.seen ? en : null);
      if (pose.moved && covered(threat, pose.x, pose.y)) penalty = 40;
      else if (pose.moved && covered(pred, pose.x, pose.y)) penalty = 6;
    }
    const rank = d + penalty;
    const flank = (c.x - 13) * mem.flank;
    if (!best || rank < best.rank || (rank === best.rank && flank > best.flank)) best = { x: c.x, y: c.y, d, rank, flank, dir: c.dir };
  }
  return { best, parent: search.parent };
}

function plan(state, me, threat, pred, future, future2, far) {
  const map = state.map;
  const en = freshEnemy(state);
  const seen = en && en.seen ? en : null;
  const tracked = en && state.tick - en.tick <= 4 ? en : null;
  const body = tracked;
  let target = selectTarget(state, me, tracked);
  let block = null;
  if (mem.blocks && mem.blocks.length) block = mem.blocks;
  let picked = chooseCell(map, me, target.cells, block, body, threat, pred);
  if (!picked.best) picked = chooseCell(map, me, target.cells, null, null, threat, pred);
  if (target.kind === 'fight' && picked.best && picked.best.d > 12) picked = { best: null, parent: picked.parent };
  if (!picked.best && target.kind !== 'attack') {
    target = { cells: attackTiles(state.enemyBase), kind: 'attack', intent: 'siege' };
    picked = chooseCell(map, me, target.cells, null, null, threat, pred);
  }
  let goalX = picked.best ? picked.best.x : me.x;
  let goalY = picked.best ? picked.best.y : me.y;
  let aim = picked.best && picked.best.dir !== undefined ? picked.best.dir : aimFor(target.kind, goalX, goalY, state);
  let commit = null;
  if (picked.best && picked.best.dir !== undefined) {
    const dir = picked.best.dir;
    const ax = picked.best.x - DD[dir][0];
    const ay = picked.best.y - DD[dir][1];
    const onShot = me.x === picked.best.x && me.y === picked.best.y;
    const onApproach = me.x === ax && me.y === ay;
    const approachReach = (me.x === ax && me.y === ay) || picked.parent[ay * G + ax] !== -1;
    const approachOk = approachReach && stand(map, ax, ay) && !(body && overlap(ax, ay, body.x, body.y));
    aim = dir;
    if (onShot && me.dir === dir) {
      const live = cast(map, me.x, me.y, dir, tracked, state.enemyBase, state.base);
      if (live.kind === 'tank' || live.kind === 'enemyBase') commit = 'stay';
      else if (approachOk) { goalX = ax; goalY = ay; }
    } else if (onApproach) commit = DIRS[dir];
    else if (!onShot && approachOk) { goalX = ax; goalY = ay; }
    else if (onShot) commit = DIRS[dir];
  }
  const goalDist = picked.best ? bfs(map, goalX, goalY, block, body).dist : null;
  const onAttack = target.kind === 'attack' && attackTiles(state.enemyBase).some(c => c.x === me.x && c.y === me.y);
  const onDefend = target.kind === 'defend' && defendTiles(state.base).some(c => c.x === me.x && c.y === me.y);
  if (onAttack) aim = aimFor('attack', me.x, me.y, state);
  if (onDefend) aim = aimFor('defend', me.x, me.y, state);
  const moves = ['stay', 'up', 'right', 'down', 'left'];
  let best = null;
  for (let i = 0; i < moves.length; i++) {
    const mv = moves[i];
    let pose;
    if (mv === 'stay') pose = { x: me.x, y: me.y, dir: me.dir, moved: false };
    else pose = moveResult(map, me.x, me.y, DIRS.indexOf(mv), body);
    let s = 0;
    const inv = me.invincibleTicks | 0;
    if (inv <= 0 && covered(threat, pose.x, pose.y)) s -= 100000;
    else if (inv <= 0 && covered(pred, pose.x, pose.y)) s -= 480;
    if (inv <= 1 && covered(future, pose.x, pose.y)) s -= 280;
    if (inv <= 2 && covered(future2, pose.x, pose.y)) s -= 120;
    if (goalDist && pose.moved) {
      const d0 = goalDist[me.y * G + me.x];
      const d1 = goalDist[pose.y * G + pose.x];
      if (d0 >= 0 && d1 >= 0 && d1 < d0) s += 140;
    }
    if (mem.prev && mv === mem.back) s -= 50;
    if (commit && mv === commit) s += 210;
    const campTile = attackTiles(state.enemyBase).some(c => c.x === pose.x && c.y === pose.y);
    const campUnsafe = !!(seen && campTile && state.enemyBase.hp > 1 && badAlign(pose.x, pose.y, seen) && cheb(pose.x, pose.y, seen.x, seen.y) <= 6 && inv <= 0);
    if (campUnsafe) s -= 220;
    const hereUnsafe = !!(seen && state.enemyBase.hp > 1 && badAlign(me.x, me.y, seen) && cheb(me.x, me.y, seen.x, seen.y) <= 6 && inv <= 0);
    if (onAttack && !hereUnsafe) {
      const faced = me.dir === aim;
      if (faced && mv === 'stay') s += 280;
      else if (!faced && mv === DIRS[aim]) s += pose.moved ? 40 : 240;
    } else if (onDefend) {
      if (me.dir === aim && mv === 'stay') s += 200;
      else if (mv === DIRS[aim] && !pose.moved) s += 170;
    }
    if (seen && cheb(me.x, me.y, seen.x, seen.y) <= 8) s += laneScore(pose.x, pose.y, seen);
    if (mv === 'stay' && seen && me.dir === aim) {
      const hit = cast(map, me.x, me.y, me.dir, seen, state.enemyBase, state.base);
      if (hit.kind === 'tank' && laneScore(me.x, me.y, seen) >= 40) s += 160;
    }
    const faceHit = cast(map, pose.x, pose.y, pose.dir, null, state.enemyBase, state.base);
    if (faceHit.kind === 'ownBase') s -= 200;
    if (!best || s > best.s) best = { s, move: mv, pose };
  }
  return { move: best.move, pose: best.pose, intent: target.intent };
}

function decide(state) {
  const me = state.self;
  if (!mem || state.tick < mem.tick || mem.mapId !== state.mapId || mem.bx !== state.base.x || mem.by !== state.base.y) {
    mem = {
      tick: -1,
      mapId: state.mapId,
      bx: state.base.x,
      by: state.base.y,
      flank: (state.random & 1) ? 1 : -1,
      pending: null,
      own: null,
      enemy: null,
      blocks: [],
      desired: null,
      still: 0,
      px: me.x,
      py: me.y,
      forceSiege: 0,
      lock: null,
      prev: null,
      back: null,
    };
  }
  if (mem.desired && (mem.desired.x !== me.x || mem.desired.y !== me.y) && me.x === mem.px && me.y === mem.py) {
    const camp = attackTiles(state.enemyBase).concat(defendTiles(state.base));
    let protect = false;
    for (let i = 0; i < camp.length; i++) if (camp[i].x === mem.desired.x && camp[i].y === mem.desired.y) protect = true;
    if (!protect) {
      const keep = [];
      const list = mem.blocks || [];
      for (let i = 0; i < list.length; i++) if (state.tick <= list[i].until) keep.push(list[i]);
      keep.push({ x: mem.desired.x, y: mem.desired.y, until: state.tick + 36 });
      mem.blocks = keep.length > 8 ? keep.slice(keep.length - 8) : keep;
    }
  }
  mem.tick = state.tick;
  noteEnemy(state);
  if (me.respawnTicks > 0) {
    mem.pending = null;
    mem.own = null;
    mem.px = me.x;
    mem.py = me.y;
    mem.desired = null;
    return { move: 'stay', fire: false, intent: 'hold' };
  }
  syncOwn(state, me);
  const hostile = hostileBullets(state);
  const threat = [];
  const future = [];
  const future2 = [];
  const far = [];
  for (let i = 0; i < hostile.length; i++) {
    const b = hostile[i];
    pushSweep(state.map, b.x, b.y, b.dir, threat, 4);
    pushSweep(state.map, b.x, b.y, b.dir, far, 8);
    const landed = fly(state.map, b.x, b.y, b.dir);
    if (!landed) continue;
    pushSweep(state.map, landed[0], landed[1], b.dir, future, 4);
    const landed2 = fly(state.map, landed[0], landed[1], b.dir);
    if (landed2) pushSweep(state.map, landed2[0], landed2[1], b.dir, future2, 4);
  }
  const pred = [];
  const seen = seenEnemy(state);
  if (seen && seen.inv <= 0) {
    const m = muzzle(seen.x, seen.y, seen.dir);
    if (m[0] >= 0 && m[1] >= 0 && m[0] < G && m[1] < G) pushSweep(state.map, m[0], m[1], seen.dir, pred);
  }
  const chosen = plan(state, me, threat, pred, future, future2, far);
  const fire = wantFire(state, me);
  if (fire) {
    const m = muzzle(me.x, me.y, me.dir);
    mem.pending = { x: m[0], y: m[1], dir: me.dir };
  }
  if (me.x === mem.px && me.y === mem.py) mem.still++;
  else mem.still = 0;
  if (mem.still > 16 && !fire && me.fireCooldown === 0 && chosen.intent !== 'siege') {
    mem.forceSiege = state.tick + 28;
    mem.still = 0;
    mem.blocks = [];
  }
  if (mem.still > 28) {
    mem.flank = -mem.flank;
    mem.still = 0;
    mem.blocks = [];
    mem.forceSiege = state.tick + 20;
  }
  mem.px = me.x;
  mem.py = me.y;
  mem.prev = chosen.move;
  mem.back = chosen.move === 'up' ? 'down' : chosen.move === 'down' ? 'up' : chosen.move === 'left' ? 'right' : chosen.move === 'right' ? 'left' : null;
  mem.desired = { move: chosen.move, x: chosen.pose.x, y: chosen.pose.y };
  return { move: chosen.move, fire, intent: chosen.intent };
}
