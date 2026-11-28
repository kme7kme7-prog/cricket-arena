#!/usr/bin/env node
// Automated acceptance tests.   node selftest.mjs        (exit code 0 = all passed)
//   --quick   fewer fuzz ticks / matches (for a fast smoke run)

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createMatch, step, getView, hashState, sanitizeAction, RULES, RULES_VERSION, ACT } from './engine/engine.js';
import { SIN, COS, ANG, detAtan2, headingOf } from './engine/detmath.js';
import { buildWallRects, bfs, cellOf, cellOrbit } from './engine/maze.js';
import { obbVsRect, obbVsObb } from './engine/physics.js';
import { rngCreate, rngInt } from './engine/rng.js';
import { runMatch, replayMatch, MatchRunner } from './runner/runner.js';
import { loadBots, loadBot } from './runner/node-loader.mjs';
import { loadIsolatedBots } from './runner/isolated.mjs';

process.chdir(path.dirname(fileURLToPath(import.meta.url))); // bot paths below are relative to this folder
const QUICK = process.argv.includes('--quick');
const results = [];
const t00 = performance.now();

async function test(name, fn) {
  const t0 = performance.now();
  try {
    const detail = await fn();
    results.push({ name, ok: true });
    console.log(`PASS  ${name}${detail ? '  — ' + detail : ''}  (${Math.round(performance.now() - t0)} ms)`);
  } catch (e) {
    results.push({ name, ok: false });
    console.log(`FAIL  ${name}\n      ${String(e && e.stack || e).split('\n').slice(0, 4).join('\n      ')}`);
  }
}
function assert(cond, msg) { if (!cond) throw new Error(msg || 'assertion failed'); }

const HL = RULES.tankLength / 2, HW = RULES.tankWidth / 2;
const BOTS = ['bots/random.mjs', 'bots/hunter.mjs', 'bots/ricochet.mjs'];

/** A state with a hand-made maze (all inner walls open unless listed). */
function customState({ cols = 6, rows = 4, vWalls = [], hWalls = [], tanks }) {
  const st = createMatch({ seed: 'custom', players: tanks.length, rounds: 1 });
  const v = new Array(rows * (cols + 1)).fill(0), h = new Array((rows + 1) * cols).fill(0);
  for (let r = 0; r < rows; r++) { v[r * (cols + 1)] = 1; v[r * (cols + 1) + cols] = 1; }
  for (let c = 0; c < cols; c++) { h[c] = 1; h[rows * cols + c] = 1; }
  for (const [c, r] of vWalls) v[r * (cols + 1) + c] = 1;
  for (const [c, r] of hWalls) h[r * cols + c] = 1;
  const maze = { cols, rows, cell: RULES.cell, t: RULES.wallThickness, sym: 'none', v, h, walls: [] };
  maze.walls = buildWallRects(maze);
  st.maze = maze;
  st.tanks = tanks.map((t, seat) => ({ seat, alive: true, x: t.x, y: t.y, heading: t.heading || 0, vx: 0, vy: 0, cooldown: 0, weapon: null, charges: 0, burst: 0, burstNext: 0, shellId: 0, laserCharge: 0 }));
  st.roundKills = new Array(tanks.length).fill(0);
  st.chargeBeams = [];
  st.nextCrateTick = 1e9; // no crates in unit tests
  return st;
}
function addShot(st, { x, y, h, owner = 0, kind = 'bullet', speed = RULES.bulletSpeed, r = RULES.bulletRadius, ttl = RULES.bulletLife, safe = false, bounces = -1 }) {
  const s = { id: st.nextId++, kind, owner, x, y, h, speed, r, ttl, age: 0, safe, target: -1, bounces, wb: 0 };
  st.shots.push(s);
  return s;
}
function insideWall(st, x, y, r) {
  for (const w of st.maze.walls) if (x > w[0] - r + 1e-6 && x < w[2] + r - 1e-6 && y > w[1] - r + 1e-6 && y < w[3] + r - 1e-6) return true;
  return false;
}

// ------------------------------------------------------------ determinism --

await test('deterministic trig tables & atan2', () => {
  for (let h = 0; h < ANG; h++) {
    assert(COS[(2048 - h) & 4095] === -COS[h] && SIN[(2048 - h) & 4095] === SIN[h], 'x-mirror identity');
    assert(SIN[(-h) & 4095] === -SIN[h] || (SIN[h] === 0), 'y-mirror identity');
    assert(Math.abs(SIN[h] - Math.sin(h * 2 * Math.PI / ANG)) < 1e-14, 'sin accuracy');
  }
  let worst = 0;
  const r = rngCreate('atan');
  for (let i = 0; i < 20000; i++) {
    const x = (rngInt(r, 0, 2000000) - 1000000) / 1000, y = (rngInt(r, 0, 2000000) - 1000000) / 1000;
    worst = Math.max(worst, Math.abs(detAtan2(y, x) - Math.atan2(y, x)));
  }
  assert(worst < 1e-12, `atan2 error ${worst}`);
  for (let h = 0; h < ANG; h += 7) assert(headingOf(COS[h] * 100, SIN[h] * 100) === h, 'headingOf roundtrip');
  return `max atan2 error ${worst.toExponential(1)}`;
});

await test('same seed + same bots twice => byte-identical replay & result (2p/3p/4p)', async () => {
  const combos = [['bots/ricochet.mjs', 'bots/hunter.mjs'], ['bots/hunter.mjs', 'bots/ricochet.mjs', 'bots/random.mjs'], ['bots/ricochet.mjs', 'bots/random.mjs', 'bots/hunter.mjs', 'bots/ricochet.mjs']];
  const out = [];
  for (const files of combos) {
    const run = async () => runMatch({ config: { seed: 'det-' + files.length, players: files.length, rounds: 3 }, bots: await loadBots(files), limits: { enforce: false }, checkpointEvery: 100 });
    const a = await run(), b = await run();
    // botTimeout events are wall-clock observations (with enforce:false the action
    // is still used); a busy machine can log one in one run and not the other.
    const sim = (r) => JSON.stringify({ ...r, events: r.events.filter((e) => e.type !== 'botTimeout') });
    const ja = sim(a.replay), jb = sim(b.replay);
    assert(ja === jb, `${files.length}p replays differ`);
    const ra = { ...a.result, botStats: null }, rb = { ...b.result, botStats: null }; // botStats hold wall-clock timings
    assert(JSON.stringify(ra) === JSON.stringify(rb), 'results differ');
    out.push(`${files.length}p ${a.result.ticks} ticks ${a.result.finalHash}`);
  }
  return out.join(', ');
});

await test('different seeds => different matches', async () => {
  const a = runMatch({ config: { seed: 1, rounds: 2 }, bots: await loadBots(BOTS.slice(1)), limits: { enforce: false }, record: false }).result;
  const b = runMatch({ config: { seed: 2, rounds: 2 }, bots: await loadBots(BOTS.slice(1)), limits: { enforce: false }, record: false }).result;
  assert(a.finalHash !== b.finalHash);
});

await test('state is plain JSON: a JSON-cloned state continues identically', () => {
  const st = createMatch({ seed: 'clone', players: 3, rounds: 3 });
  const r = rngCreate('c');
  const acts = () => [0, 1, 2].map(() => rngInt(r, 0, 31));
  for (let i = 0; i < 400 && !st.over; i++) step(st, acts());
  const json = JSON.stringify(st);
  const clone = JSON.parse(json);
  assert(JSON.stringify(clone) === json, 'round trip changed the state');
  for (let i = 0; i < 1500; i++) { const a = acts(); step(st, a); step(clone, a); }
  assert(hashState(st) === hashState(clone), 'clone diverged');
  return `hash ${hashState(st)} after ${st.tick} ticks`;
});

await test('replay re-simulation reproduces every checkpoint and the final state', async () => {
  const { replay, result } = runMatch({ config: { seed: 'replay', rounds: 5 }, bots: await loadBots(['bots/ricochet.mjs', 'bots/hunter.mjs']), checkpointEvery: 25 });
  const text = JSON.stringify(replay);
  const back = JSON.parse(text);
  const r = replayMatch(back);
  assert(r.ok, r.reason);
  assert(r.finalHash === result.finalHash);
  // frame-by-frame: compare against a live re-run tick by tick
  const live = createMatch(back.config);
  let t = 0;
  replayMatch(back, { onTick: (s) => { const a = back.actions.map((str) => '0123456789abcdefghijklmnopqrstuv'.indexOf(str[t])); step(live, a); t++; if (t % 97 === 0) assert(hashState(live) === hashState(s), `frame ${t} differs`); } });
  // tampering is detected
  const bad = JSON.parse(text);
  const k = Math.floor(bad.ticks / 2);
  bad.actions[0] = bad.actions[0].slice(0, k) + (bad.actions[0][k] === 'g' ? '1' : 'g') + bad.actions[0].slice(k + 1);
  assert(!replayMatch(bad).ok, 'tampered replay passed');
  return `${replay.ticks} ticks, ${replay.checkpoints.length} checkpoints, replay ${(text.length / 1024).toFixed(1)} KB`;
});

await test('isolated (worker) bots behave exactly like in-process bots', async () => {
  const cfg = { seed: 'iso', rounds: 2 };
  const a = runMatch({ config: cfg, bots: await loadBots(['bots/ricochet.mjs', 'bots/random.mjs']), limits: { enforce: false }, record: false }).result;
  const ib = await loadIsolatedBots(['bots/ricochet.mjs', 'bots/random.mjs'], cfg.seed);
  const b = runMatch({ config: cfg, bots: ib, limits: { enforce: false }, record: false }).result;
  ib.forEach((x) => x.bot.close());
  assert(a.finalHash === b.finalHash, `${a.finalHash} vs ${b.finalHash}`);
});

// ------------------------------------------------------------- mechanics ---

await test('bullet reflects off a vertical wall: angle mirrored, speed kept', () => {
  const st = customState({ tanks: [{ x: 30, y: 30 }, { x: 330, y: 210 }] });
  const s = addShot(st, { x: 200, y: 120, h: 256 }); // 22.5 deg, heading east-south-east -> right border at x = 360-3
  let bounced = false, prevH = s.h;
  for (let i = 0; i < 60; i++) {
    step(st, [0, 0]);
    const cur = st.shots.find((q) => q.id === s.id);
    if (!cur) break;
    if (cur.h !== prevH) { bounced = true; assert(cur.h === ((2048 - 256) & 4095), `heading after bounce ${cur.h}`); break; }
    prevH = cur.h;
  }
  assert(bounced, 'never bounced');
  assert(s.speed === RULES.bulletSpeed);
});

await test('bullet into a concave corner at 45 deg comes straight back', () => {
  // bullet in top-left area travelling north-west (heading 2560) into the (0,0) corner
  const st = customState({ tanks: [{ x: 300, y: 200 }, { x: 330, y: 210 }] });
  const s = addShot(st, { x: 40, y: 40, h: 2560 });
  for (let i = 0; i < 20; i++) step(st, [0, 0]);
  const cur = st.shots.find((q) => q.id === s.id);
  assert(cur && cur.h === ((2560 + 2048) & 4095), `heading ${cur && cur.h}`);
});

await test('bounce cap: a normal bullet survives rules.bulletBounces wall hits, the next one absorbs it', () => {
  // a 2-cell-wide room (120 units): the classic wall-to-wall ping-pong
  const st = customState({ cols: 2, rows: 4, tanks: [{ x: 30, y: 30 }, { x: 90, y: 210 }] });
  const s = addShot(st, { x: 60, y: 120, h: 0, bounces: RULES.bulletBounces });
  let bounces = 0, prevH = s.h, gone = -1, fizzled = false;
  for (let i = 0; i < RULES.bulletLife && gone < 0; i++) {
    step(st, [0, 0]);
    if (st.events.some((e) => e.type === 'fizzle' && e.id === s.id)) fizzled = true;
    const cur = st.shots.find((q) => q.id === s.id);
    if (!cur) { gone = i; break; }
    if (cur.h !== prevH) { bounces++; prevH = cur.h; }
  }
  assert(bounces === RULES.bulletBounces, `bounced ${bounces} times`);
  assert(gone > 0 && gone < RULES.bulletLife - 1, `gone at tick ${gone}`);
  assert(fizzled, 'no fizzle event');
  // a bullet fired through the engine carries the budget and shows it to bots
  const st2 = customState({ tanks: [{ x: 30, y: 30 }, { x: 330, y: 210 }] });
  step(st2, [ACT.FIRE, 0]);
  const v = getView(st2, 0).shots[0];
  assert(v && v.bouncesLeft === RULES.bulletBounces, `bouncesLeft ${v && v.bouncesLeft}`);
  return `${bounces} bounces, absorbed after ${gone} ticks (life ${RULES.bulletLife})`;
});

await test('last death in the post-round still gets a tail on its own map before the next round', () => {
  const st = createMatch({ seed: 'tail', players: 2, rounds: 3 });
  st.nextCrateTick = 1e9;
  // kill seat 1 with a shell right next to it -> last man standing -> 'end' phase
  const [a, b] = st.tanks;
  addShot(st, { x: b.x - 20, y: b.y, h: 0, owner: 0 });
  let t1 = -1, t0 = -1, endAt = -1, reason = null, maze0 = st.maze;
  for (let i = 0; i < 400 && endAt < 0; i++) {
    step(st, [0, 0]);
    for (const e of st.events) {
      if (e.type === 'kill' && e.victim === 1) { t1 = st.tick; addShot(st, { x: a.x - 20, y: a.y, h: 0, owner: 1 }); }
      if (e.type === 'kill' && e.victim === 0) t0 = st.tick;
      if (e.type === 'roundEnd') { endAt = st.tick; reason = e.reason; }
    }
    if (endAt < 0) assert(st.maze === maze0, 'map changed before the round ended');
  }
  assert(t1 > 0 && t0 > t1, `kills ${t1} ${t0}`);
  assert(reason === 'draw', `reason ${reason}`);
  assert(endAt - t0 === RULES.drawTailTicks, `round ended ${endAt - t0} ticks after the last death`);
  return `last death at ${t0}, round ended ${endAt - t0} ticks later`;
});

await test('no tunnelling: shots never end a tick inside a wall or across a walled edge (fuzz)', () => {
  const r = rngCreate('tunnel');
  let checks = 0, bounces = 0;
  const games = QUICK ? 10 : 40;
  for (let g = 0; g < games; g++) {
    const st = createMatch({ seed: 'tun' + g, players: 2 + (g % 3), rounds: 1 });
    st.nextCrateTick = 1e9;
    // spray bullets of every kind from random points in random directions
    for (let k = 0; k < 40; k++) {
      const c = rngInt(r, 0, st.maze.cols - 1), rr = rngInt(r, 0, st.maze.rows - 1);
      const kind = ['bullet', 'gatling', 'piece', 'frag', 'missile'][k % 5];
      const speed = kind === 'piece' ? RULES.fragPieceSpeedMax : kind === 'gatling' ? RULES.gatlingSpeed : RULES.bulletSpeed;
      addShot(st, { x: (c + 0.2 + 0.6 * (rngInt(r, 0, 999) / 999)) * 60, y: (rr + 0.2 + 0.6 * (rngInt(r, 0, 999) / 999)) * 60, h: rngInt(r, 0, 4095), kind, speed, r: kind === 'frag' ? RULES.fragRadius : 2, ttl: 400, owner: 0 });
    }
    st.tanks.forEach((t) => { t.x = -1000; t.y = -1000; }); // tanks out of the way so shots live long
    const prev = new Map(st.shots.map((s) => [s.id, [s.x, s.y, s.h]]));
    for (let i = 0; i < 300; i++) {
      st.tanks.forEach((t) => { t.alive = true; });
      step(st, st.tanks.map(() => 0));
      for (const s of st.shots) {
        checks++;
        assert(!insideWall(st, s.x, s.y, s.r), `shot ${s.kind} inside wall at ${s.x},${s.y}`);
        const p = prev.get(s.id);
        if (p) {
          if (p[2] !== s.h) bounces++;
          const a = cellOf(st.maze, p[0], p[1]), b = cellOf(st.maze, s.x, s.y);
          if (a !== b) {
            const ca = a % st.maze.cols, ra = (a / st.maze.cols) | 0, cb = b % st.maze.cols, rb = (b / st.maze.cols) | 0;
            if (Math.abs(ca - cb) + Math.abs(ra - rb) === 1) {
              const dir = cb > ca ? 0 : rb > ra ? 1 : cb < ca ? 2 : 3;
              const open = (dir === 0 ? st.maze.v[ra * (st.maze.cols + 1) + ca + 1] : dir === 2 ? st.maze.v[ra * (st.maze.cols + 1) + ca] : dir === 1 ? st.maze.h[(ra + 1) * st.maze.cols + ca] : st.maze.h[ra * st.maze.cols + ca]) === 0;
              assert(open, `shot crossed a wall between cells ${a} and ${b}`);
            }
          }
        }
        prev.set(s.id, [s.x, s.y, s.h]);
      }
    }
  }
  return `${checks} shot-ticks checked, ${bounces} bounces`;
});

await test('tanks never penetrate walls or each other (random driving fuzz)', () => {
  const r = rngCreate('drive');
  let worst = 0, checks = 0;
  const games = QUICK ? 6 : 24;
  for (let g = 0; g < games; g++) {
    const players = 2 + (g % 3);
    const st = createMatch({ seed: 'drive' + g, players, rounds: 1 });
    st.nextCrateTick = 1e9;
    const hold = new Array(players).fill(0);
    for (let i = 0; i < 1500; i++) {
      if (i % 20 === 0) for (let k = 0; k < players; k++) hold[k] = rngInt(r, 0, 15); // never fire
      step(st, hold);
      if (st.over || st.round > 1) break;
      for (const t of st.tanks) {
        checks++;
        for (const w of st.maze.walls) assert(!obbVsRect(t.x, t.y, COS[t.heading], SIN[t.heading], HL - 0.01, HW - 0.01, w[0], w[1], w[2], w[3]), 'tank inside wall');
        assert(t.x > 0 && t.y > 0 && t.x < st.maze.cols * 60 && t.y < st.maze.rows * 60, 'tank left the maze');
      }
      for (let a = 0; a < players; a++) for (let b = a + 1; b < players; b++) {
        const A = st.tanks[a], B = st.tanks[b];
        if (obbVsObb(A.x, A.y, COS[A.heading], SIN[A.heading], HL - 0.6, HW - 0.6, B.x, B.y, COS[B.heading], SIN[B.heading], HL - 0.6, HW - 0.6)) worst++;
      }
    }
  }
  assert(worst === 0, `${worst} tank-tank overlaps deeper than 0.6`);
  return `${checks} tank-ticks checked`;
});

await test('hit detection: head-on shot hits at the predicted tick; near-miss misses, near-hit hits', () => {
  // target tank facing north (heading 3072) => its hitbox is 22 wide along x, 28 long along y
  const hitTick = (dy) => {
    const st = customState({ cols: 8, rows: 3, tanks: [{ x: 30, y: 90 }, { x: 330, y: 90 + dy, heading: 3072 }] });
    addShot(st, { x: 100, y: 90, h: 0, owner: 0 });
    for (let i = 1; i <= 120; i++) {
      const ev = step(st, [0, 0]);
      if (ev.some((e) => e.type === 'kill' && e.victim === 1)) return i;
      if (ev.some((e) => e.type === 'kill')) return -2;
    }
    return -1;
  };
  // centre 330, half-width HW, bullet radius 3.2 => contact when bullet x reaches 330 - (HW + r)
  const expected = Math.ceil((330 - HW - RULES.bulletRadius - 100) / RULES.bulletSpeed);
  const t0 = hitTick(0);
  assert(t0 === expected, `head-on hit at tick ${t0}, expected ${expected}`);
  const edge = HL + RULES.bulletRadius; // lateral half extent (length axis is along y)
  assert(hitTick(edge - 0.3) > 0, 'grazing shot inside the hitbox missed');
  assert(hitTick(edge + 0.3) === -1, 'shot outside the hitbox hit');
  return `impact tick ${t0}`;
});

await test('fast shots cannot skip through a tank between ticks', () => {
  const st = customState({ cols: 8, rows: 3, tanks: [{ x: 30, y: 90 }, { x: 250, y: 90, heading: 1024 }] });
  // fastest projectile in the game, thinnest target profile (tank seen side-on => 22 wide)
  addShot(st, { x: 100, y: 90, h: 0, speed: RULES.fragPieceSpeedMax, r: RULES.fragPieceRadius, kind: 'piece', ttl: 200 });
  let killed = false;
  for (let i = 0; i < 60 && !killed; i++) killed = step(st, [0, 0]).some((e) => e.type === 'kill' && e.victim === 1);
  assert(killed);
});

await test('own bullet: no instant self-kill when firing, but a ricochet can kill its owner', () => {
  // tank 0 faces east, 1.5 cells from the right wall of a 3x1 corridor: it fires, bullet comes back
  const st = customState({ cols: 3, rows: 1, tanks: [{ x: 90, y: 30, heading: 0 }, { x: 30, y: 30, heading: 0 }] });
  st.tanks[1].alive = true;
  const ev1 = step(st, [16, 0]);
  assert(!ev1.some((e) => e.type === 'kill'), 'killed on firing');
  let killer = null;
  for (let i = 0; i < 100 && killer === null; i++) for (const e of step(st, [0, 0])) if (e.type === 'kill') killer = e;
  assert(killer && killer.victim === 0 && killer.killer === 0, 'expected the owner to be killed by its own ricochet');
  // firing while driving forward (or turning) must never run the tank into its own shell
  for (const turn of [0, 4, 8]) for (let lag = 0; lag < 6; lag++) {
    const s2 = customState({ cols: 10, rows: 3, tanks: [{ x: 40, y: 90, heading: 0 }, { x: 570, y: 30 }] });
    for (let i = 0; i < lag; i++) step(s2, [1 | turn, 0]);
    let dead = false;
    for (let i = 0; i < 30; i++) for (const e of step(s2, [(i === 0 ? 16 : 0) | 1 | turn, 0])) if (e.type === 'kill') dead = true;
    assert(!dead, `drove into its own shell (turn ${turn}, lag ${lag})`);
  }
});

await test('gun limits: max 5 live bullets, cooldown between shots', () => {
  const st = customState({ cols: 10, rows: 10, tanks: [{ x: 300, y: 300, heading: 0 }, { x: 30, y: 30 }] });
  let fired = 0;
  for (let i = 0; i < 120; i++) { step(st, [16 | 8, 0]); }
  fired = st.shots.filter((s) => s.owner === 0 && s.kind === 'bullet').length;
  assert(fired === RULES.maxBullets, `live bullets ${fired}`);
  const st2 = customState({ cols: 10, rows: 10, tanks: [{ x: 300, y: 300, heading: 0 }, { x: 30, y: 30 }] });
  for (let i = 0; i < RULES.fireCooldown; i++) step(st2, [16, 0]);
  assert(st2.shots.length === 1, 'cooldown not respected');
});

await test('every weapon works: gatling burst, laser kill, frag split, homing missile, mine', () => {
  const mk = (weapon, enemyX = 270) => {
    const st = customState({ cols: 8, rows: 3, tanks: [{ x: 30, y: 90, heading: 0 }, { x: enemyX, y: 90, heading: 1024 }] });
    st.tanks[0].weapon = weapon; st.tanks[0].charges = weapon === 'mine' ? RULES.mineCharges : 1;
    return st;
  };
  // gatling: 20 shots
  let st = mk('gatling', 450);
  st.tanks[1].x = 450; st.tanks[1].y = 150;
  let gat = 0;
  for (let i = 0; i < 80; i++) { step(st, [i === 0 ? 16 : 0, 0]); gat = Math.max(gat, st.shots.filter((s) => s.kind === 'gatling').length); }
  assert(st.tanks[0].weapon === null && gat >= 10, `gatling peak ${gat}`);
  // laser: telegraphs for laserChargeTicks, then fires and kills along the corridor
  st = mk('laser');
  const ev0 = step(st, [16, 0]);
  assert(!ev0.some((e) => e.type === 'kill'), 'laser killed during charge telegraph');
  assert(st.tanks[0].laserCharge === RULES.laserChargeTicks && st.chargeBeams.length === 1, 'laser did not enter charge telegraph');
  let laserKilled = false;
  for (let i = 0; i < RULES.laserChargeTicks; i++) {
    const ev = step(st, [0, 0]);
    if (ev.some((e) => e.type === 'kill' && e.victim === 1 && e.weapon === 'laser')) laserKilled = true;
  }
  assert(laserKilled, 'laser did not kill after charge completed');
  // frag: fire, detonate with 2nd press => fragPieces pieces (with capped bounces)
  st = mk('frag', 450);
  st.tanks[1].y = 150;
  step(st, [16, 0]);
  for (let i = 0; i < RULES.fragArmTicks + 1; i++) step(st, [0, 0]);
  step(st, [16, 0]);
  const pieces = st.shots.filter((s) => s.kind === 'piece');
  assert(pieces.length === RULES.fragPieces, `pieces ${pieces.length}`);
  assert(pieces.every((p) => p.bounces === RULES.fragPieceBounces), 'frag piece bounce cap mismatch');
  // missile: fired AWAY from the enemy (north, enemy is behind a wall to the east) but homes in and kills it
  st = customState({ cols: 5, rows: 5, vWalls: [[2, 1], [2, 2], [2, 3]], tanks: [{ x: 90, y: 150, heading: 3072 }, { x: 210, y: 150, heading: 1024 }] });
  st.tanks[0].weapon = 'missile'; st.tanks[0].charges = 1;
  let mk2 = null;
  for (let i = 0; i < RULES.missileLife + 10 && !mk2; i++) for (const e of step(st, [i === 0 ? 16 : 0, 0])) if (e.type === 'kill') mk2 = e;
  assert(mk2 && mk2.victim === 1 && mk2.weapon === 'missile', `missile result ${JSON.stringify(mk2)}`);
  // mine: drop, drive away, enemy drives over it after arming
  st = mk('mine', 450);
  st.tanks[0].x = 150;
  step(st, [16, 0]);
  assert(st.mines.length === 1 && st.mines[0].x === 150, 'mine not dropped');
  st.tanks[0].x = 30;               // owner leaves
  st.tanks[1].heading = 2048;       // enemy drives west over the mine (arrives after it armed)
  let boom = null;
  for (let i = 0; i < 200 && !boom; i++) for (const e of step(st, [0, 1])) if (e.type === 'kill') boom = e;
  assert(boom && boom.victim === 1 && boom.weapon === 'mine', `mine result ${JSON.stringify(boom)}`);
});

await test('v1.2 balance caps: gatling bounce limit, missile wall-crash & bullet interception, timeout kills tiebreak', () => {
  // gatling bounce cap
  const gSt = customState({ cols: 2, rows: 3, tanks: [{ x: 30, y: 90, heading: 0 }, { x: 90, y: 150 }] });
  gSt.tanks[0].weapon = 'gatling'; gSt.tanks[0].charges = 1;
  step(gSt, [16, 0]);
  const gs = gSt.shots.find((s) => s.kind === 'gatling');
  assert(gs && gs.bounces === RULES.gatlingBounces, `gatling bounces ${gs && gs.bounces}`);
  // missile crashes on 1st wall impact (missileBounces=0) & never actively targets owner
  const mSt = customState({ cols: 2, rows: 3, tanks: [{ x: 30, y: 30, heading: 0 }, { x: 90, y: 150 }] });
  mSt.tanks[1].alive = false;
  const ms = addShot(mSt, { x: 60, y: 90, h: 0, owner: 0, kind: 'missile', speed: RULES.missileSpeed, r: RULES.missileRadius, ttl: RULES.missileLife, bounces: RULES.missileBounces });
  let mBounces = 0, prevH = ms.h, mFizzled = false;
  for (let i = 0; i < RULES.missileLife; i++) {
    mSt.phase = 'play';
    step(mSt, [0, 0]);
    if (mSt.events.some((e) => e.type === 'fizzle' && e.id === ms.id)) { mFizzled = true; break; }
    const cur = mSt.shots.find((q) => q.id === ms.id);
    if (!cur) break;
    assert(cur.target !== 0, 'missile actively targeted its owner');
    if (cur.h !== prevH) { mBounces++; prevH = cur.h; }
  }
  assert(mBounces === RULES.missileBounces && mFizzled, `missile bounced ${mBounces}, fizzled=${mFizzled}`);
  // bullet shoots down an incoming missile head-on (no tunneling even at closing speed 8.0)
  const iSt = customState({ cols: 6, rows: 3, tanks: [{ x: 30, y: 90, heading: 0 }, { x: 330, y: 90, heading: 2048 }] });
  const m2 = addShot(iSt, { x: 100, y: 90, h: 0, owner: 0, kind: 'missile', speed: RULES.missileSpeed, r: RULES.missileRadius, ttl: RULES.missileLife, bounces: 0 });
  const b2 = addShot(iSt, { x: 240, y: 90, h: 2048, owner: 1, kind: 'bullet', speed: RULES.bulletSpeed, r: RULES.bulletRadius, ttl: RULES.bulletLife, bounces: 6 });
  let intercepted = false;
  for (let i = 0; i < 40 && !intercepted; i++) {
    const ev = step(iSt, [0, 0]);
    if (ev.some((e) => e.type === 'missileIntercept' && e.id === m2.id && e.shot === b2.id)) intercepted = true;
  }
  assert(intercepted && iSt.shots.length === 0, `missile interception failed (intercepted=${intercepted}, remaining=${iSt.shots.length})`);
  // timeout tiebreak: alive tank with strictly more roundKills wins; tied survivors draw
  const tSt = customState({ cols: 5, rows: 3, tanks: [{ x: 30, y: 30 }, { x: 270, y: 150 }, { x: 150, y: 90 }] });
  tSt.roundKills = [2, 0, 3];
  tSt.tanks[2].alive = false; // dead tank with 3 kills cannot win timeout over alive tanks
  tSt.roundTick = RULES.roundMaxTicks - 1;
  const evT = step(tSt, [0, 0, 0]);
  const re = evT.find((e) => e.type === 'roundEnd');
  assert(re && re.winner === 0 && re.reason === 'timeout-kills', `timeout-kills got ${JSON.stringify(re)}`);
});

await test('power-up crates spawn symmetrically and can be picked up', () => {
  const st = createMatch({ seed: 'crates', players: 2, rounds: 1 });
  for (let i = 0; i < RULES.crateFirstTick; i++) step(st, [0, 0]);
  assert(st.crates.length === 2, `crates ${st.crates.length}`);
  const [a, b] = st.crates;
  assert(a.weapon === b.weapon && cellOrbit(st.maze, a.cell)[1] === b.cell, 'crate pair not symmetric');
  st.tanks[0].x = a.x; st.tanks[0].y = a.y;
  const ev = step(st, [0, 0]);
  assert(ev.some((e) => e.type === 'pickup' && e.seat === 0) && st.tanks[0].weapon === a.weapon);
});

await test('mazes: connected, symmetric for 2p (180 deg) and 4p (90 deg), fair spawns', () => {
  let n = 0;
  for (let g = 0; g < (QUICK ? 50 : 300); g++) {
    const players = 2 + (g % 3);
    const st = createMatch({ seed: 'maze' + g, players, rounds: 1 });
    const m = st.maze, N = m.cols * m.rows;
    const d = bfs(m, 0);
    for (let i = 0; i < N; i++) assert(d[i] >= 0, 'unreachable cell');
    if (m.sym !== 'none') {
      for (let i = 0; i < N; i++) {
        const orb = cellOrbit(m, i);
        const di = bfs(m, i), dj = bfs(m, orb[1]);
        for (let j = 0; j < N; j++) assert(di[j] === dj[cellOrbit(m, j)[1]], 'maze not symmetric');
      }
      const cells = st.tanks.map((t) => cellOf(m, t.x, t.y));
      for (let k = 1; k < players; k++) assert(cellOrbit(m, cells[0])[k] === cells[k], 'spawns not symmetric');
      const step0 = m.sym === 'rot180' ? 2048 : 1024;
      for (let k = 1; k < players; k++) assert(st.tanks[k].heading === ((st.tanks[0].heading + k * step0) & 4095), 'spawn headings not symmetric');
    }
    n++;
  }
  return `${n} mazes`;
});

await test('bad actions are clamped, never crash', () => {
  const weird = [null, undefined, NaN, -1, 1.5, 99, 'fire', {}, { move: 'x' }, { move: Infinity, turn: -Infinity, fire: 'yes' }, [1, 2], () => 1, 31, 3, 12];
  for (const w of weird) { const a = sanitizeAction(w); assert(Number.isInteger(a) && a >= 0 && a <= 31 && (a & 3) !== 3 && (a & 12) !== 12, `bad sanitize for ${String(w)}`); }
  const st = createMatch({ seed: 'weird', players: 2 });
  for (let i = 0; i < 300; i++) step(st, [weird[i % weird.length], weird[(i * 7) % weird.length]]);
  step(st, undefined);
  step(st, []);
});

// ------------------------------------------------------------- bots / runner

await test('example bots: round robin incl. seat swaps and 3p/4p, no errors, all terminate', async () => {
  const pairs = [];
  for (let a = 0; a < BOTS.length; a++) for (let b = 0; b < BOTS.length; b++) if (a !== b) pairs.push([BOTS[a], BOTS[b]]);
  const games = [];
  const reps = QUICK ? 1 : 4;
  for (let k = 0; k < reps; k++) for (const p of pairs) games.push(p);           // 6 x reps two-player games
  games.push([BOTS[0], BOTS[1], BOTS[2]], [BOTS[2], BOTS[2], BOTS[1], BOTS[0]], BOTS.slice(1).concat(BOTS.slice(1)));
  const wins = {};
  let ticks = 0, draws = 0;
  const t0 = performance.now();
  for (let i = 0; i < games.length; i++) {
    const files = games[i];
    const bots = await loadBots(files);
    const { result } = runMatch({ config: { seed: 'rr' + i, players: files.length, rounds: 5 }, bots, record: false });
    for (const s of result.botStats) assert(s.errors === 0 && !s.disabled, `bot error in game ${i}: ${JSON.stringify(result.botStats)}`);
    assert(result.ticks <= 5 * (RULES.roundMaxTicks + RULES.postRoundTicks + 2), 'match too long');
    ticks += result.ticks;
    if (result.winner === null) draws++; else wins[result.bots[result.winner]] = (wins[result.bots[result.winner]] || 0) + 1;
  }
  const secs = (performance.now() - t0) / 1000;
  return `${games.length} matches, ${ticks} ticks in ${secs.toFixed(1)} s; wins ${JSON.stringify(wins)}, draws ${draws}`;
});

await test('runner survives broken bots: throws, garbage, slow, missing reset', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mt-bots-'));
  fs.writeFileSync(path.join(dir, 'thrower.mjs'), 'export function act(v){ if (v.tick % 3 === 0) throw new Error("nope"); return 7; }');
  fs.writeFileSync(path.join(dir, 'garbage.mjs'), 'export function act(v){ return [null, "x", {move:NaN}, -3, 1e9, {fire:"yes"}][v.tick % 6]; }');
  fs.writeFileSync(path.join(dir, 'slow.mjs'), 'export function act(v){ if (v.tick % 50 === 1) { const t = performance.now(); while (performance.now() - t < 70) {} } return {move:1, turn:1, fire:true}; }');
  fs.writeFileSync(path.join(dir, 'mutator.mjs'), 'export function act(v){ v.tanks.length = 0; v.shots.push(1); try { v.maze.walls.length = 0; } catch {} try { v.rules.tps = 1; } catch {} return {move:1}; }');
  const files = ['thrower', 'garbage', 'slow', 'mutator'].map((n) => path.join(dir, n + '.mjs'));
  const r = runMatch({ config: { seed: 'broken', players: 4, rounds: 2 }, bots: await loadBots(files) });
  const st = r.result.botStats;
  assert(st[0].errors > 0 && st[0].disabled, 'thrower not disabled');
  assert(st[1].errors === 0, 'garbage should be clamped, not errors');
  assert(st[2].timeouts > 0, 'slow bot timeouts not recorded');
  assert(RULES.tps === 50, 'rules were mutated');
  assert(replayMatch(r.replay).ok, 'replay of broken-bot match failed');
  // stepOnce() hands runner events (botError...) to live callers such as the browser feed
  const live = new MatchRunner({ config: { seed: 'broken2', players: 2, rounds: 1 }, seats: (await loadBots([files[0], files[1]])).map((b) => ({ kind: 'bot', ...b })) });
  let seen = 0;
  for (let k = 0; k < 10; k++) seen += live.stepOnce().filter((e) => e.type === 'botError').length;
  assert(seen === live.stats[0].errors && seen > 0, `stepOnce returned ${seen} botError events, runner counted ${live.stats[0].errors}`);
  fs.rmSync(dir, { recursive: true, force: true });
  return `thrower disabled after ${st[0].errors} errors, slow bot ${st[2].timeouts} timeouts`;
});

await test('--act-every k: bots asked every k-th tick, moves held, fire never repeated, replay exact', async () => {
  const play = async (k) => runMatch({ config: { seed: 'every', players: 2, rounds: 2 }, bots: await loadBots(['bots/hunter.mjs', 'bots/ricochet.mjs']), limits: { enforce: false }, checkpointEvery: 250, actEvery: k });
  const base = await play(1);
  const k1 = await play(1);
  assert(k1.result.finalHash === base.result.finalHash, 'actEvery = 1 must equal the default');
  const k3 = await play(3);
  assert(replayMatch(k3.replay).ok, 'replay of an actEvery = 3 match failed');
  // walk the recorded actions: off-decision ticks repeat the movement bits and never fire
  const st = createMatch(k3.replay.config);
  const acts = k3.replay.actions.map((s) => [...s].map((c) => parseInt(c, 32)));
  let offTicks = 0;
  for (let t = 0; t < k3.replay.ticks; t++) {
    if (st.roundTick % 3 !== 0) {
      for (let i = 0; i < 2; i++) {
        if (!st.tanks[i].alive) continue;
        assert((acts[i][t] & 16) === 0, `seat ${i} fired on a non-decision tick ${t}`);
        assert(acts[i][t] === (acts[i][t - 1] & 15), `seat ${i} changed its action on a non-decision tick ${t}`);
      }
      offTicks++;
    }
    step(st, [acts[0][t], acts[1][t]]);
  }
  const ratio = k3.result.botStats[1].calls / base.result.botStats[1].calls;
  return `bot calls x${ratio.toFixed(2)} of k = 1 (per tick played: ${(k3.result.botStats[1].calls / k3.result.ticks).toFixed(2)}), ${offTicks} held ticks checked`;
});

await test('--isolate mode kills an infinite loop and the match still finishes', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mt-loop-'));
  fs.writeFileSync(path.join(dir, 'loop.mjs'), 'let n = 0; export function act(v){ if (++n === 5) for(;;){} return {turn:1}; }');
  const bots = await loadIsolatedBots([path.join(dir, 'loop.mjs'), 'bots/random.mjs'], 'loop', { hardMs: 300 });
  const t0 = performance.now();
  const { result } = runMatch({ config: { seed: 'loop', rounds: 1 }, bots, record: false });
  bots.forEach((b) => b.bot.close());
  fs.rmSync(dir, { recursive: true, force: true });
  assert(result.botStats[0].disabled, 'loop bot not disabled');
  return `finished in ${Math.round(performance.now() - t0)} ms`;
});

await test('CLI: match.mjs (replay + --verify + --isolate) and batch.mjs end to end', async () => {
  const { execFileSync } = await import('node:child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mt-cli-'));
  const run = (args) => execFileSync(process.execPath, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], cwd: path.dirname(fileURLToPath(import.meta.url)) });
  const rep = path.join(dir, 'r.json');
  const out = JSON.parse(run(['match.mjs', 'bots/hunter.mjs', 'bots/random.mjs', '--seed', '5', '--rounds', '2', '--out', rep, '--json']));
  assert(out.rounds === 2 && fs.existsSync(rep), 'match.mjs did not write the replay');
  const ver = JSON.parse(run(['match.mjs', '--verify', rep]));
  assert(ver.ok, 'match.mjs --verify rejected a fresh replay');
  fs.writeFileSync(path.join(dir, 'loop.mjs'), 'let n = 0; export function act(v){ if (++n === 3) for(;;){} return {turn:1}; }');
  const iso = JSON.parse(run(['match.mjs', path.join(dir, 'loop.mjs'), 'bots/random.mjs', '--isolate', '--hard-ms', '300', '--rounds', '1', '--no-replay', '--json']));
  assert(iso.botStats[0].disabled, 'match.mjs --isolate did not stop the infinite loop');
  const jl = path.join(dir, 'b.jsonl');
  run(['batch.mjs', 'bots/hunter.mjs', 'bots/random.mjs', '--games', '6', '--workers', '2', '--swap', '--rounds', '2', '--no-time-limit', '--out', jl]);
  const lines = fs.readFileSync(jl, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert(lines.length === 6, `batch wrote ${lines.length} results`);
  // batch results are independent of worker count / order: rerun one match alone and compare
  const one = lines.find((l) => l.match === 3);
  const solo = runMatch({ config: { seed: 'batch-3', players: 2, rounds: 2 }, bots: await loadBots(one.bots.map((b) => `bots/${b}.mjs`)), limits: { enforce: false }, record: false }).result;
  assert(solo.finalHash === one.finalHash, 'batch result differs from a standalone run of the same seed');
  fs.rmSync(dir, { recursive: true, force: true });
});

await test('each seat gets an isolated module instance (same file twice)', async () => {
  const a = await loadBot('bots/random.mjs', 0), b = await loadBot('bots/random.mjs', 1);
  assert(a.bot.act !== b.bot.act);
});

// ----------------------------------------------------------- performance ---

await test('performance (informational)', async () => {
  const st = createMatch({ seed: 'perf', players: 2, rounds: 1000 });
  const r = rngCreate('perf');
  const hold = [0, 0];
  let ticks = 0;
  const t0 = performance.now();
  while (performance.now() - t0 < 1500) {
    if (st.tick % 25 === 0) { hold[0] = rngInt(r, 0, 15); hold[1] = rngInt(r, 0, 15); }
    step(st, [hold[0] | (rngInt(r, 0, 40) === 0 ? 16 : 0), hold[1] | (rngInt(r, 0, 40) === 0 ? 16 : 0)]);
    getView(st, 0); getView(st, 1);
    ticks++;
  }
  const tps = ticks / ((performance.now() - t0) / 1000);
  return `engine+views ${Math.round(tps)} ticks/s on one core (= ${(tps / RULES.tps).toFixed(0)}x real time)`;
});

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed in ${((performance.now() - t00) / 1000).toFixed(1)} s  (rules ${RULES_VERSION}, node ${process.version})`);
process.exit(failed.length ? 1 : 0);
