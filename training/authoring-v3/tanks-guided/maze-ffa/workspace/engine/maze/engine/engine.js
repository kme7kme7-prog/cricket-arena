// The simulation. Pure logic: no DOM, no Canvas, no IO, no clocks, no
// Math.random. The whole game lives in one JSON-serializable `state` object;
// `step(state, actions)` advances it by exactly one tick.

import { RULES, RULES_VERSION, ACT } from './rules.js';
import { rngCreate, rngInt, rngFloat } from './rng.js';
import { SIN, COS, ANG_MASK, HALF, UNIT_TO_RAD, headingOf, headingDiff } from './detmath.js';
import { generateMaze, chooseSpawns, allPairs, cellOf, cellOrbit, openDir } from './maze.js';
import { hit, sweepBox, sweepObb, circleHitsObb, obbVsRect, obbVsObb, mtv } from './physics.js';

const R = RULES;
const HL = R.tankLength / 2, HW = R.tankWidth / 2;

// ---------------------------------------------------------------- config ---

export function normalizeConfig(cfg = {}) {
  const players = cfg.players === undefined ? 2 : cfg.players | 0;
  if (players < 2 || players > 4) throw new Error('players must be 2..4');
  const rounds = cfg.rounds === undefined ? R.defaultRounds : cfg.rounds | 0;
  if (rounds < 1 || rounds > 100000) throw new Error('rounds must be >= 1');
  const seed = cfg.seed === undefined ? 1 : cfg.seed;
  if (typeof seed !== 'string' && typeof seed !== 'number') throw new Error('seed must be string or number');
  return { players, rounds, seed: typeof seed === 'number' ? seed : String(seed) };
}

// ------------------------------------------------------------- lifecycle ---

/** Create a new match state. config: { seed, players (2-4), rounds }. */
export function createMatch(config) {
  const cfg = normalizeConfig(config);
  const state = {
    rulesVersion: RULES_VERSION,
    config: cfg,
    rng: rngCreate(cfg.seed),
    tick: 0,
    round: 0,
    roundTick: 0,
    phase: 'play',          // 'play' | 'end' (last man standing, grace period) | 'over'
    endTimer: 0,
    allDead: false,         // everyone died: the round is decided (draw), only the tail is left
    scores: new Array(cfg.players).fill(0),
    roundKills: new Array(cfg.players).fill(0),
    roundResults: [],
    over: false,
    winner: null,
    maze: null,
    tanks: [],
    shots: [],
    mines: [],
    crates: [],
    beams: [],
    chargeBeams: [],
    nextId: 1,
    nextCrateTick: 0,
    events: [],
  };
  startRound(state);
  return state;
}

function startRound(state) {
  state.round++;
  state.roundTick = 0;
  state.phase = 'play';
  state.endTimer = 0;
  state.allDead = false;
  state.roundKills = new Array(state.config.players).fill(0);
  const maze = generateMaze(state.rng, R, state.config.players);
  state.maze = maze;
  const spawns = chooseSpawns(state.rng, maze, state.config.players);
  state.tanks = spawns.map((s, seat) => {
    const c = s.cell % maze.cols, r = (s.cell / maze.cols) | 0;
    return {
      seat, alive: true,
      x: (c + 0.5) * maze.cell, y: (r + 0.5) * maze.cell,
      heading: s.heading, vx: 0, vy: 0,
      cooldown: 0,
      weapon: null,      // null | 'gatling' | 'laser' | 'frag' | 'missile' | 'mine'
      charges: 0,
      burst: 0,          // gatling shots still to fire
      burstNext: 0,
      shellId: 0,        // live frag shell waiting for detonation (0 = none)
      laserCharge: 0,    // ticks remaining while telegraphing a locked laser shot
    };
  });
  state.shots = [];
  state.mines = [];
  state.crates = [];
  state.beams = [];
  state.chargeBeams = [];
  state.nextCrateTick = R.crateFirstTick;
  state.events.push({ type: 'roundStart', round: state.round, cols: maze.cols, rows: maze.rows });
}

function finishRound(state, winner, reason) {
  if (winner !== null) state.scores[winner]++;
  state.roundResults.push({ round: state.round, winner, reason, ticks: state.roundTick });
  state.events.push({ type: 'roundEnd', round: state.round, winner, reason, scores: state.scores.slice() });
  if (state.round >= state.config.rounds) {
    state.over = true;
    state.phase = 'over';
    let best = -1, who = null;
    for (let i = 0; i < state.scores.length; i++) {
      if (state.scores[i] > best) { best = state.scores[i]; who = i; }
      else if (state.scores[i] === best) who = null;
    }
    state.winner = who;
    state.events.push({ type: 'matchEnd', winner: who, scores: state.scores.slice() });
  } else {
    startRound(state);
  }
}

// --------------------------------------------------------------- actions ---

/**
 * Convert anything a bot returned into a valid action bitmask (0..31).
 * Accepts an integer bitmask or { move, turn, fire } where
 *   move  > 0 forward, < 0 backward;  turn  < 0 counter-clockwise, > 0 clockwise.
 * Anything malformed is clamped / treated as "do nothing".
 */
export function sanitizeAction(a) {
  if (typeof a === 'number') {
    if (!Number.isInteger(a) || a < 0) return 0;
    a = a & 31;
    if ((a & 3) === 3) a &= ~3;   // forward+back cancel
    if ((a & 12) === 12) a &= ~12; // left+right cancel
    return a;
  }
  if (a === null || typeof a !== 'object') return 0;
  let m = 0;
  const mv = typeof a.move === 'number' ? a.move : 0;
  const tn = typeof a.turn === 'number' ? a.turn : 0;
  if (mv > 0) m |= ACT.FWD; else if (mv < 0) m |= ACT.BACK;
  if (tn < 0) m |= ACT.LEFT; else if (tn > 0) m |= ACT.RIGHT;
  if (a.fire === true || a.fire === 1) m |= ACT.FIRE;
  return m;
}

// ------------------------------------------------------------------ step ---

/**
 * Advance one tick. `actions[seat]` is a bitmask or action object (sanitized
 * here). Returns the array of events produced during this tick (also stored
 * in state.events).
 */
export function step(state, actions) {
  state.events = [];
  if (state.over) return state.events;
  state.tick++;
  state.roundTick++;
  const tanks = state.tanks;
  const n = tanks.length;
  const acts = new Array(n);
  for (let i = 0; i < n; i++) acts[i] = sanitizeAction(actions ? actions[i] : 0);
  const kills = []; // {victim, killer, weapon}

  // 1. tanks: rotate + move, collide with walls, then with each other
  const start = tanks.map((t) => [t.x, t.y, t.heading]);
  for (let i = 0; i < n; i++) {
    const t = tanks[i];
    if (!t.alive || t.laserCharge > 0) { t.vx = 0; t.vy = 0; continue; }
    const a = acts[i];
    const ox = t.x, oy = t.y;
    if (a & ACT.LEFT) t.heading = (t.heading - R.tankTurn) & ANG_MASK;
    else if (a & ACT.RIGHT) t.heading = (t.heading + R.tankTurn) & ANG_MASK;
    resolveTankWalls(state, t);
    let sp = 0;
    if (a & ACT.FWD) sp = R.tankSpeed; else if (a & ACT.BACK) sp = -R.tankReverseSpeed;
    if (sp !== 0) {
      const dx = COS[t.heading] * sp * 0.5, dy = SIN[t.heading] * sp * 0.5;
      for (let s = 0; s < 2; s++) { t.x += dx; t.y += dy; resolveTankWalls(state, t); }
    }
    t.vx = t.x - ox; t.vy = t.y - oy;
  }
  // tank vs tank: split the push evenly, then re-resolve walls; iterate so a
  // tank pinned against a wall ends up pushing the other one away
  for (let iter = 0; iter < 4; iter++) {
    let any = false;
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
      const a = tanks[i], b = tanks[j];
      if (!a.alive || !b.alive) continue;
      if (obbVsObb(a.x, a.y, COS[a.heading], SIN[a.heading], HL, HW, b.x, b.y, COS[b.heading], SIN[b.heading], HL, HW)) {
        const mx = mtv.x / 2, my = mtv.y / 2;
        a.x += mx; a.y += my; b.x -= mx; b.y -= my;
        any = true;
      }
    }
    if (!any) break;
    for (let i = 0; i < n; i++) if (tanks[i].alive) resolveTankWalls(state, tanks[i]);
  }
  // still overlapping (two tanks wedged in a cell too small for both)? then neither
  // of them moves this tick: restore their start-of-tick pose
  for (let pass = 0; pass < 2; pass++) for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
    const a = tanks[i], b = tanks[j];
    if (!a.alive || !b.alive) continue;
    if (!obbVsObb(a.x, a.y, COS[a.heading], SIN[a.heading], HL - 0.05, HW - 0.05, b.x, b.y, COS[b.heading], SIN[b.heading], HL - 0.05, HW - 0.05)) continue;
    for (const t of [a, b]) { const s0 = start[t.seat]; t.x = s0[0]; t.y = s0[1]; t.heading = s0[2]; t.vx = 0; t.vy = 0; }
  }

  // 2. existing projectiles move (missiles steer first; record start pos for swept interception)
  const shots = state.shots;
  const survivors = [];
  const prevPos = [];
  const spawned = [];
  for (let k = 0; k < shots.length; k++) {
    const s = shots[k];
    const x0 = s.x, y0 = s.y;
    s.age++;
    if (s.kind === 'missile') steerMissile(state, s);
    const victim = moveShot(state, s, s.speed, s.safe ? s.owner : -1, null);
    if (victim >= 0) {
      kills.push({ victim, killer: s.owner, weapon: s.kind, bounces: s.wb, shot: s.id });
      onShotGone(state, s);
      continue;
    }
    if (s.spent) {
      state.events.push({ type: 'fizzle', id: s.id, x: s.x, y: s.y });
      onShotGone(state, s);
      continue;
    }
    if (s.safe) {
      const o = tanks[s.owner];
      // stay owner-safe until the shell is clear of the hull by more than one tank step;
      // otherwise a tank driving forward right after firing runs into its own shell
      // (it moves before shots do) the very tick the shell leaves the barrel.
      if (!o.alive || !circleHitsObb(s.x, s.y, s.r + R.tankSpeed + 0.5, o.x, o.y, COS[o.heading], SIN[o.heading], HL, HW)) s.safe = false;
    }
    s.ttl--;
    if (s.ttl <= 0) {
      if (s.kind === 'frag') detonate(state, s, spawned);
      onShotGone(state, s);
      continue;
    }
    survivors.push(s);
    prevPos.push(x0, y0);
  }
  // 2b. projectile-vs-missile interception (continuous relative swept circle test, zero tunneling)
  if (survivors.length > 1) {
    const dead = new Uint8Array(survivors.length);
    for (let i = 0; i < survivors.length; i++) {
      if (dead[i] || survivors[i].kind !== 'missile') continue;
      const m = survivors[i];
      const mx0 = prevPos[i * 2], my0 = prevPos[i * 2 + 1];
      const mdx = m.x - mx0, mdy = m.y - my0;
      for (let j = 0; j < survivors.length; j++) {
        if (i === j || dead[j]) continue;
        const b = survivors[j];
        if (b.kind === 'missile') continue;
        // brief grace so a tank firing a bullet right behind its own just-launched missile doesn't self-pop it
        if (b.owner === m.owner && m.age < 15) continue;
        const bx0 = prevPos[j * 2], by0 = prevPos[j * 2 + 1];
        const rx = bx0 - mx0, ry = by0 - my0;
        const dvx = (b.x - bx0) - mdx, dvy = (b.y - by0) - mdy;
        const dv2 = dvx * dvx + dvy * dvy;
        let t = dv2 > 1e-12 ? -(rx * dvx + ry * dvy) / dv2 : 0;
        if (t < 0) t = 0; else if (t > 1) t = 1;
        const cx = rx + dvx * t, cy = ry + dvy * t;
        const rad = m.r + b.r;
        if (cx * cx + cy * cy <= rad * rad) {
          dead[i] = 1; dead[j] = 1;
          state.events.push({ type: 'missileIntercept', id: m.id, shot: b.id, by: b.owner, x: mx0 + mdx * t, y: my0 + mdy * t });
          onShotGone(state, m);
          onShotGone(state, b);
          break;
        }
      }
    }
    state.shots = survivors.filter((_, idx) => !dead[idx]);
  } else {
    state.shots = survivors;
  }

  // 3. firing
  const GATLING_FAN = [0, 0.5, -0.5, 1, -1, 0.3, -0.3, 0.8, -0.8, 0.2];
  for (let i = 0; i < n; i++) {
    const t = tanks[i];
    if (!t.alive) continue;
    const fire = (acts[i] & ACT.FIRE) !== 0;
    if (t.laserCharge > 0) {
      t.laserCharge--;
      if (t.laserCharge === 0) {
        fireLaser(state, t, kills);
        t.weapon = null; t.charges = 0;
        t.cooldown = R.fireCooldown;
      }
      continue;
    }
    if (t.burst > 0) {
      if (state.roundTick >= t.burstNext) {
        const idx = R.gatlingShots - t.burst;
        const spreadOff = Math.round(GATLING_FAN[idx % GATLING_FAN.length] * R.gatlingSpread);
        const h = (t.heading + spreadOff) & ANG_MASK;
        launch(state, t, 'gatling', h, R.gatlingSpeed, R.gatlingRadius, R.gatlingLife, kills);
        t.burst--;
        t.burstNext = state.roundTick + R.gatlingInterval;
        if (t.burst === 0) { t.weapon = null; t.cooldown = R.fireCooldown; }
      }
      continue;
    }
    if (t.shellId) {
      if (fire) {
        const shell = state.shots.find((s) => s.id === t.shellId);
        if (shell && shell.age >= R.fragArmTicks) {
          detonate(state, shell, spawned);
          state.shots.splice(state.shots.indexOf(shell), 1);
          onShotGone(state, shell);
          t.cooldown = R.fireCooldown;
        }
      }
      continue;
    }
    if (!fire || t.cooldown > 0) continue;
    const w = t.weapon;
    if (w === null) {
      let live = 0;
      for (const s of state.shots) if (s.owner === i && s.kind === 'bullet') live++;
      if (live >= R.maxBullets) continue;
      launch(state, t, 'bullet', t.heading, R.bulletSpeed, R.bulletRadius, R.bulletLife, kills);
      t.cooldown = R.fireCooldown;
    } else if (w === 'gatling') {
      t.burst = R.gatlingShots;
      t.burstNext = state.roundTick;
      i--; // fire the first gatling round this very tick
      t.cooldown = 0;
      continue;
    } else if (w === 'laser') {
      if (R.laserChargeTicks > 0) {
        t.laserCharge = R.laserChargeTicks;
        state.events.push({ type: 'laserCharge', seat: t.seat, ticks: R.laserChargeTicks });
      } else {
        fireLaser(state, t, kills);
        t.weapon = null; t.charges = 0;
        t.cooldown = R.fireCooldown;
      }
    } else if (w === 'frag') {
      const s = launch(state, t, 'frag', t.heading, R.fragSpeed, R.fragRadius, R.fragLife, kills);
      t.weapon = null; t.charges = 0;
      if (s) t.shellId = s.id;
      t.cooldown = R.fireCooldown;
    } else if (w === 'missile') {
      launch(state, t, 'missile', t.heading, R.missileSpeed, R.missileRadius, R.missileLife, kills);
      t.weapon = null; t.charges = 0;
      t.cooldown = R.fireCooldown;
    } else if (w === 'mine') {
      state.mines.push({ id: state.nextId++, owner: i, x: t.x, y: t.y, armIn: R.mineArmTicks, ttl: R.mineLife, safe: true });
      t.charges--;
      if (t.charges <= 0) { t.weapon = null; t.charges = 0; }
      t.cooldown = R.fireCooldown;
    }
  }
  for (const s of spawned) state.shots.push(s);
  // cooldown ticks down at the END of the tick: a bot seeing cooldown === 0 can fire now
  for (let i = 0; i < n; i++) if (tanks[i].cooldown > 0) tanks[i].cooldown--;

  // 4. mines
  if (state.mines.length) {
    const keep = [];
    for (const m of state.mines) {
      m.ttl--;
      if (m.armIn > 0) m.armIn--;
      if (m.safe) {
        const o = tanks[m.owner];
        if (!o.alive || !circleHitsObb(m.x, m.y, R.mineRadius, o.x, o.y, COS[o.heading], SIN[o.heading], HL, HW)) m.safe = false;
      }
      let boom = false;
      if (m.armIn <= 0) {
        for (const t of tanks) {
          if (!t.alive || (m.safe && t.seat === m.owner)) continue;
          if (circleHitsObb(m.x, m.y, R.mineRadius, t.x, t.y, COS[t.heading], SIN[t.heading], HL, HW)) {
            kills.push({ victim: t.seat, killer: m.owner, weapon: 'mine' });
            boom = true;
          }
        }
      }
      if (boom) state.events.push({ type: 'mineBoom', id: m.id, x: m.x, y: m.y });
      else if (m.ttl > 0) keep.push(m);
    }
    state.mines = keep;
  }

  // 5. crates: pickup, then spawn
  if (state.crates.length) {
    const keep = [];
    for (const c of state.crates) {
      let taker = -1, bestD = Infinity;
      for (const t of tanks) {
        if (!t.alive || t.weapon !== null || t.burst > 0 || t.shellId) continue;
        if (!circleHitsObb(c.x, c.y, R.crateRadius, t.x, t.y, COS[t.heading], SIN[t.heading], HL, HW)) continue;
        const d = (t.x - c.x) * (t.x - c.x) + (t.y - c.y) * (t.y - c.y);
        if (d < bestD) { bestD = d; taker = t.seat; }
      }
      if (taker >= 0) {
        const t = tanks[taker];
        t.weapon = c.weapon;
        t.charges = c.weapon === 'mine' ? R.mineCharges : 1;
        state.events.push({ type: 'pickup', seat: taker, weapon: c.weapon, id: c.id });
      } else keep.push(c);
    }
    state.crates = keep;
  }
  if (state.phase === 'play' && state.roundTick >= state.nextCrateTick) {
    state.nextCrateTick += R.crateInterval;
    spawnCrates(state);
  }

  // 6. deaths (simultaneous)
  for (const k of kills) {
    const t = tanks[k.victim];
    if (!t.alive) continue;
    t.alive = false;
    t.vx = 0; t.vy = 0; t.burst = 0; t.laserCharge = 0;
    if (k.killer !== k.victim && state.roundKills) state.roundKills[k.killer]++;
    state.events.push({ type: 'kill', victim: k.victim, killer: k.killer, weapon: k.weapon, bounces: k.bounces || 0, shot: k.shot || 0, x: t.x, y: t.y });
  }

  // 7. visuals (beam afterglow + active laser charge telegraphs)
  if (state.beams.length) {
    for (const b of state.beams) b.ttl--;
    state.beams = state.beams.filter((b) => b.ttl > 0);
  }
  state.chargeBeams = [];
  for (const t of tanks) {
    if (t.alive && t.laserCharge > 0) {
      state.chargeBeams.push({ owner: t.seat, pts: previewLaser(state, t), fireIn: t.laserCharge });
    }
  }

  // 8. round flow
  let alive = 0, last = null;
  for (const t of tanks) if (t.alive) { alive++; last = t.seat; }
  if (state.phase === 'play') {
    if (alive <= 1) { state.phase = 'end'; state.endTimer = R.postRoundTicks; }
    else if (state.roundTick >= R.roundMaxTicks) {
      // Timeout tiebreak: unique alive tank with the most round kills wins; otherwise draw.
      let bestK = -1, leader = null;
      for (const t of tanks) {
        if (!t.alive) continue;
        const rk = state.roundKills ? state.roundKills[t.seat] : 0;
        if (rk > bestK) { bestK = rk; leader = t.seat; }
        else if (rk === bestK) leader = null;
      }
      finishRound(state, leader, leader !== null ? 'timeout-kills' : 'timeout');
    }
  }
  if (state.phase === 'end') {
    state.endTimer--;
    // the last death still gets a short tail on its own map before the next round
    // starts (it used to switch maps on the very tick of the final kill)
    if (alive === 0 && !state.allDead) { state.allDead = true; state.endTimer = Math.min(state.endTimer, R.drawTailTicks); }
    if (state.endTimer <= 0) finishRound(state, alive === 0 ? null : last, alive === 0 ? 'draw' : 'survivor');
  }
  return state.events;
}

// --------------------------------------------------------------- helpers ---

function resolveTankWalls(state, t) {
  const walls = state.maze.walls;
  const ux = COS[t.heading], uy = SIN[t.heading];
  const reach = HL + HW; // conservative radius for broad phase
  for (let iter = 0; iter < 4; iter++) {
    let moved = false;
    for (let k = 0; k < walls.length; k++) {
      const w = walls[k];
      if (t.x + reach < w[0] || t.x - reach > w[2] || t.y + reach < w[1] || t.y - reach > w[3]) continue;
      if (obbVsRect(t.x, t.y, ux, uy, HL, HW, w[0], w[1], w[2], w[3])) {
        t.x += mtv.x; t.y += mtv.y; moved = true;
      }
    }
    if (!moved) return;
  }
}

/**
 * Move a projectile `dist` units along its heading with continuous collision:
 * bounces off walls (possibly several times per tick) and stops on the first
 * tank it touches. `immune` = seat that cannot be hit (owner grace) or -1.
 * Optional `pts` collects the polyline (used for lasers).
 * Returns the seat that was hit, or -1.
 */
function moveShot(state, s, dist, immune, pts) {
  const walls = state.maze.walls;
  const tanks = state.tanks;
  const r = s.r;
  let remaining = dist;
  for (let bounce = 0; bounce <= R.maxBouncesPerTick + (pts ? 40 : 0); bounce++) {
    const dx = COS[s.h] * remaining, dy = SIN[s.h] * remaining;
    const minx = (dx < 0 ? s.x + dx : s.x) - r, maxx = (dx < 0 ? s.x : s.x + dx) + r;
    const miny = (dy < 0 ? s.y + dy : s.y) - r, maxy = (dy < 0 ? s.y : s.y + dy) + r;
    let bestT = 2, bestAxis = 0;
    for (let k = 0; k < walls.length; k++) {
      const w = walls[k];
      if (maxx < w[0] || minx > w[2] || maxy < w[1] || miny > w[3]) continue;
      if (sweepBox(s.x, s.y, dx, dy, w[0] - r, w[1] - r, w[2] + r, w[3] + r)) {
        if (hit.inside) continue; // cannot happen with the outward nudge; never trap a shot
        if (hit.t < bestT) { bestT = hit.t; bestAxis = hit.axis; }
        else if (hit.t === bestT && hit.axis !== bestAxis) bestAxis = 3;
      }
    }
    let victim = -1, victimT = 2;
    for (let k = 0; k < tanks.length; k++) {
      const t = tanks[k];
      if (!t.alive || k === immune) continue;
      const tt = sweepObb(s.x, s.y, dx, dy, t.x, t.y, COS[t.heading], SIN[t.heading], HL, HW, r);
      if (tt >= 0 && tt < victimT) { victimT = tt; victim = k; }
    }
    if (victim >= 0 && victimT <= bestT) {
      s.x += dx * victimT; s.y += dy * victimT;
      if (pts) pts.push(s.x, s.y);
      return victim;
    }
    if (bestT > 1) {
      s.x += dx; s.y += dy;
      if (pts) pts.push(s.x, s.y);
      return -1;
    }
    s.x += dx * bestT; s.y += dy * bestT;
    if (pts) pts.push(s.x, s.y);
    // bounce budget (normal bullets): the wall contact past the last allowed
    // bounce absorbs the shot instead of reflecting it. -1 / absent = no limit.
    if (s.bounces === 0) { s.spent = true; return -1; }
    if (s.bounces > 0) s.bounces--;
    s.wb++;
    // reflect + nudge out of the face we hit
    if (bestAxis === 1) { s.x -= (dx > 0 ? 1e-7 : -1e-7); s.h = (HALF - s.h) & ANG_MASK; }
    else if (bestAxis === 2) { s.y -= (dy > 0 ? 1e-7 : -1e-7); s.h = (-s.h) & ANG_MASK; }
    else { s.x -= (dx > 0 ? 1e-7 : -1e-7); s.y -= (dy > 0 ? 1e-7 : -1e-7); s.h = (s.h + HALF) & ANG_MASK; }
    remaining *= (1 - bestT);
    if (remaining <= 1e-9) return -1;
  }
  return -1;
}

function bouncesForKind(kind) {
  if (kind === 'bullet') return R.bulletBounces;
  if (kind === 'gatling') return R.gatlingBounces;
  if (kind === 'frag') return R.fragBounces;
  if (kind === 'piece') return R.fragPieceBounces;
  if (kind === 'missile') return R.missileBounces;
  return -1;
}

/** Create a projectile at the tank centre and trace it out to the muzzle. */
function launch(state, t, kind, h, speed, r, life, kills) {
  const s = { id: state.nextId++, kind, owner: t.seat, x: t.x, y: t.y, h, speed, r, ttl: life, age: 0, safe: true, target: -1, bounces: bouncesForKind(kind), wb: 0 };
  const victim = moveShot(state, s, R.barrelLength, t.seat, null);
  if (victim >= 0) { kills.push({ victim, killer: t.seat, weapon: kind, bounces: s.wb, shot: s.id }); return null; }
  if (s.spent) { state.events.push({ type: 'fizzle', id: s.id, x: s.x, y: s.y }); return null; }
  state.shots.push(s);
  return s;
}

function onShotGone(state, s) {
  if (s.kind === 'frag') {
    const o = state.tanks[s.owner];
    if (o && o.shellId === s.id) o.shellId = 0;
  }
}

function detonate(state, shell, out) {
  const nP = R.fragPieces;
  for (let k = 0; k < nP; k++) {
    const h = (((k * 4096) / nP | 0) + rngInt(state.rng, -40, 40)) & ANG_MASK;
    const sp = R.fragPieceSpeedMin + rngFloat(state.rng) * (R.fragPieceSpeedMax - R.fragPieceSpeedMin);
    out.push({ id: state.nextId++, kind: 'piece', owner: shell.owner, x: shell.x, y: shell.y, h, speed: sp, r: R.fragPieceRadius, ttl: R.fragPieceLife, age: 0, safe: false, target: -1, bounces: R.fragPieceBounces, wb: 0 });
  }
  state.events.push({ type: 'fragBoom', id: shell.id, x: shell.x, y: shell.y });
}

function cleanPolyline(pts) {
  const clean = [pts[0], pts[1]];
  for (let k = 2; k < pts.length; k += 2) {
    if (pts[k] !== clean[clean.length - 2] || pts[k + 1] !== clean[clean.length - 1]) clean.push(pts[k], pts[k + 1]);
  }
  return clean;
}

/** Trace a wall-only laser preview polyline (ignoring tanks) for the charge telegraph. */
function previewLaser(state, t) {
  const pts = [t.x, t.y];
  const walls = state.maze.walls;
  const r = R.laserRadius;
  let x = t.x, y = t.y, h = t.heading, remaining = R.laserLength, bouncesLeft = R.laserBounces;
  for (let iter = 0; iter <= R.laserBounces + 2 && remaining > 1e-9; iter++) {
    const dx = COS[h] * remaining, dy = SIN[h] * remaining;
    const minx = (dx < 0 ? x + dx : x) - r, maxx = (dx < 0 ? x : x + dx) + r;
    const miny = (dy < 0 ? y + dy : y) - r, maxy = (dy < 0 ? y : y + dy) + r;
    let bestT = 2, bestAxis = 0;
    for (let k = 0; k < walls.length; k++) {
      const w = walls[k];
      if (maxx < w[0] || minx > w[2] || maxy < w[1] || miny > w[3]) continue;
      if (sweepBox(x, y, dx, dy, w[0] - r, w[1] - r, w[2] + r, w[3] + r)) {
        if (hit.inside) continue;
        if (hit.t < bestT) { bestT = hit.t; bestAxis = hit.axis; }
        else if (hit.t === bestT && hit.axis !== bestAxis) bestAxis = 3;
      }
    }
    if (bestT > 1) { x += dx; y += dy; pts.push(x, y); break; }
    x += dx * bestT; y += dy * bestT; pts.push(x, y);
    if (bouncesLeft === 0) break;
    if (bouncesLeft > 0) bouncesLeft--;
    if (bestAxis === 1) { x -= (dx > 0 ? 1e-7 : -1e-7); h = (HALF - h) & ANG_MASK; }
    else if (bestAxis === 2) { y -= (dy > 0 ? 1e-7 : -1e-7); h = (-h) & ANG_MASK; }
    else { x -= (dx > 0 ? 1e-7 : -1e-7); y -= (dy > 0 ? 1e-7 : -1e-7); h = (h + HALF) & ANG_MASK; }
    remaining *= (1 - bestT);
  }
  return cleanPolyline(pts);
}

function fireLaser(state, t, kills) {
  const pts = [t.x, t.y];
  const s = { x: t.x, y: t.y, h: t.heading, r: R.laserRadius, bounces: R.laserBounces, wb: 0 };
  // owner is immune for the first stretch (while the beam leaves the hull)
  const grace = R.barrelLength + 4;
  let victim = moveShot(state, s, grace, t.seat, pts);
  if (victim < 0 && !s.spent) victim = moveShot(state, s, R.laserLength - grace, -1, pts);
  if (victim >= 0) kills.push({ victim, killer: t.seat, weapon: 'laser', bounces: s.wb });
  state.beams.push({ owner: t.seat, pts: cleanPolyline(pts), ttl: R.laserShowTicks });
  state.events.push({ type: 'laser', seat: t.seat });
}

function steerMissile(state, s) {
  if (s.age < R.missileStraightTicks) return;
  const maze = state.maze;
  const D = allPairs(maze);
  const N = maze.cols * maze.rows;
  const mc = cellOf(maze, s.x, s.y);
  let target = -1, bestD = Infinity, bestE = Infinity;
  // Homing only targets enemies (never actively U-turns onto its launcher;
  // direct self-collision after ownerSafe clears still kills).
  for (const t of state.tanks) {
    if (!t.alive || t.seat === s.owner) continue;
    const d = D[mc * N + cellOf(maze, t.x, t.y)];
    if (d < 0) continue;
    const e = (t.x - s.x) * (t.x - s.x) + (t.y - s.y) * (t.y - s.y);
    if (d < bestD || (d === bestD && e < bestE)) { bestD = d; bestE = e; target = t.seat; }
  }
  s.target = target;
  if (target < 0) return;
  const tt = state.tanks[target];
  const tc = cellOf(maze, tt.x, tt.y);
  let wx = tt.x, wy = tt.y;
  if (tc !== mc) {
    const c = mc % maze.cols, r = (mc / maze.cols) | 0;
    const DC = [1, 0, -1, 0], DR = [0, 1, 0, -1];
    let bestN = -1, bestNE = Infinity;
    for (let d = 0; d < 4; d++) {
      if (!openDir(maze, c, r, d)) continue;
      const nb = (r + DR[d]) * maze.cols + c + DC[d];
      if (D[nb * N + tc] !== D[mc * N + tc] - 1) continue;
      const cx = (c + DC[d] + 0.5) * maze.cell, cy = (r + DR[d] + 0.5) * maze.cell;
      const e = (cx - tt.x) * (cx - tt.x) + (cy - tt.y) * (cy - tt.y);
      if (e < bestNE) { bestNE = e; bestN = nb; wx = cx; wy = cy; }
    }
  }
  const want = headingOf(wx - s.x, wy - s.y);
  const diff = headingDiff(s.h, want);
  const turn = diff > R.missileTurn ? R.missileTurn : diff < -R.missileTurn ? -R.missileTurn : diff;
  s.h = (s.h + turn) & ANG_MASK;
}

function spawnCrates(state) {
  const maze = state.maze;
  const players = state.config.players;
  const N = maze.cols * maze.rows;
  const orbitSize = maze.sym === 'rot180' ? 2 : maze.sym === 'rot90' ? 4 : 1;
  if (state.crates.length + orbitSize > R.maxCratesPerPlayer * players) return;
  const weapon = R.weapons[rngInt(state.rng, 0, R.weapons.length - 1)];
  for (let tries = 0; tries < 12; tries++) {
    const cell = rngInt(state.rng, 0, N - 1);
    const orb = cellOrbit(maze, cell);
    if (new Set(orb).size !== orb.length) continue;
    let ok = true;
    for (const oc of orb) {
      const cx = (oc % maze.cols + 0.5) * maze.cell, cy = (((oc / maze.cols) | 0) + 0.5) * maze.cell;
      for (const c of state.crates) if (c.cell === oc) ok = false;
      for (const t of state.tanks) {
        if (!t.alive) continue;
        if ((t.x - cx) * (t.x - cx) + (t.y - cy) * (t.y - cy) < (maze.cell * 1.2) ** 2) ok = false;
      }
    }
    if (!ok) continue;
    for (const oc of orb) {
      const cx = (oc % maze.cols + 0.5) * maze.cell, cy = (((oc / maze.cols) | 0) + 0.5) * maze.cell;
      const id = state.nextId++;
      state.crates.push({ id, weapon, cell: oc, x: cx, y: cy });
      state.events.push({ type: 'crate', id, weapon, x: cx, y: cy });
    }
    return;
  }
}

// ------------------------------------------------------------------ view ---

const mazeViews = new WeakMap();

/** Bot-facing maze view (frozen data + helper functions). Exported for the isolated runner. */
export function mazeView(maze) {
  let mv = mazeViews.get(maze);
  if (mv) return mv;
  const D = allPairs(maze);
  const N = maze.cols * maze.rows;
  mv = Object.freeze({
    cols: maze.cols, rows: maze.rows, cell: maze.cell, wallThickness: maze.t, symmetry: maze.sym,
    v: Object.freeze(maze.v.slice()),
    h: Object.freeze(maze.h.slice()),
    walls: Object.freeze(maze.walls.map((w) => Object.freeze(w.slice()))),
    cellAt: (x, y) => cellOf(maze, x, y),
    cellCenter: (i) => [(i % maze.cols + 0.5) * maze.cell, (((i / maze.cols) | 0) + 0.5) * maze.cell],
    open: (c, r, dir) => openDir(maze, c, r, dir),
    distance: (a, b) => (a >= 0 && a < N && b >= 0 && b < N ? D[a * N + b] : -1),
  });
  mazeViews.set(maze, mv);
  return mv;
}

function tankView(state, t) {
  return {
    seat: t.seat, alive: t.alive, x: t.x, y: t.y,
    heading: t.heading, angle: t.heading * UNIT_TO_RAD, dirX: COS[t.heading], dirY: SIN[t.heading],
    vx: t.vx, vy: t.vy,
    cooldown: t.cooldown, weapon: t.weapon, charges: t.charges,
    gatlingLeft: t.burst, shellId: t.shellId, laserCharge: t.laserCharge || 0,
    bulletsOut: countBullets(state, t.seat),
    score: state.scores[t.seat],
    roundKills: state.roundKills ? state.roundKills[t.seat] : 0,
  };
}

function countBullets(state, seat) {
  let n = 0;
  for (const s of state.shots) if (s.owner === seat && s.kind === 'bullet') n++;
  return n;
}

/**
 * The observation a bot receives. Fresh objects every call (bots may mutate
 * them freely); the maze sub-object is shared and frozen.
 */
export function getView(state, seat) {
  const tanks = state.tanks.map((t) => tankView(state, t));
  return {
    rulesVersion: state.rulesVersion,
    seat,
    tick: state.tick,
    round: state.round,
    roundsTotal: state.config.rounds,
    roundTick: state.roundTick,
    phase: state.phase,
    scores: state.scores.slice(),
    roundKills: state.roundKills ? state.roundKills.slice() : state.tanks.map(() => 0),
    me: tanks[seat],
    tanks,
    shots: state.shots.map((s) => ({
      id: s.id, kind: s.kind, owner: s.owner, x: s.x, y: s.y,
      vx: COS[s.h] * s.speed, vy: SIN[s.h] * s.speed, heading: s.h, speed: s.speed,
      radius: s.r, ttl: s.ttl, age: s.age, ownerSafe: s.safe, target: s.target, bouncesLeft: s.bounces,
    })),
    mines: state.mines.map((m) => ({ id: m.id, owner: m.owner, x: m.x, y: m.y, radius: R.mineRadius, armed: m.armIn <= 0, armIn: m.armIn, ttl: m.ttl, ownerSafe: m.safe })),
    crates: state.crates.map((c) => ({ id: c.id, weapon: c.weapon, x: c.x, y: c.y, radius: R.crateRadius, cell: c.cell })),
    beams: state.beams.map((b) => ({ owner: b.owner, points: b.pts.slice(), ttl: b.ttl })),
    chargeBeams: (state.chargeBeams || []).map((b) => ({ owner: b.owner, points: b.pts.slice(), fireIn: b.fireIn })),
    maze: mazeView(state.maze),
    rules: R,
  };
}

// --------------------------------------------------------------- hashing ---

/** 64-bit (two FNV-1a lanes) hex digest of the full state. */
export function hashState(state) {
  const s = JSON.stringify(state);
  let h1 = 0x811c9dc5, h2 = 0x050c5d1f;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 16777619);
    h2 = Math.imul(h2 ^ c, 2246822519);
  }
  return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
}

export { RULES, RULES_VERSION, ACT };
