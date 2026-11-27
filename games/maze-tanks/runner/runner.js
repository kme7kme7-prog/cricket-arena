// Match runner shared by Node (match.mjs / batch.mjs / selftest.mjs) and the
// browser (play/). It drives the pure engine, calls bots synchronously with
// time limits, clamps bad actions, and records a replay.
// No IO here: loading bot files is the caller's job (see node-loader.mjs).

import { createMatch, step, getView, hashState, sanitizeAction, RULES, RULES_VERSION } from '../engine/engine.js';
import { makeRandomFn } from '../engine/rng.js';

export const REPLAY_FORMAT = 'maze-tanks-replay';
export const REPLAY_FORMAT_VERSION = 1;
const CODE = '0123456789abcdefghijklmnopqrstuv'; // one char per tick per seat (5-bit action)

export const DEFAULT_LIMITS = Object.freeze({
  stepMs: 50,        // a single act() call slower than this is a timeout: its action is discarded (tank idles that tick)
  enforce: true,     // false = only measure/report slow calls, never discard (fully deterministic data generation)
  maxTimeouts: 100,  // after this many discarded calls the bot is disabled for the rest of the match
  maxErrors: 20,     // same for thrown exceptions / bad return values
  resetMs: 2000,     // reset() time limit (exceeding it disables the bot)
});

const now = () => performance.now();

/**
 * seats: array (one per player) of either
 *   { kind: 'bot', name, bot }   where bot = { act(view, seat), reset?(info) }
 *   { kind: 'external', name }   actions supplied to stepOnce() (keyboard, network...)
 */
export class MatchRunner {
  /**
   * actEvery = k: bots are asked for a decision only every k-th tick; in between
   * their last movement/turn keys are held (fire is not repeated). k = 1 (default)
   * asks every tick. k > 1 cuts bot CPU time by ~k for large data runs; it is
   * the same for every seat, so it stays fair. Replays store the per-tick
   * actions actually applied, so they are unaffected.
   */
  constructor({ config, seats, limits = {}, record = true, checkpointEvery = 0, actEvery = 1 }) {
    this.state = createMatch(config);
    this.config = this.state.config;
    if (seats.length !== this.config.players) throw new Error(`need ${this.config.players} seats, got ${seats.length}`);
    if (!Number.isInteger(actEvery) || actEvery < 1 || actEvery > 50) throw new Error('actEvery must be an integer 1..50');
    this.seats = seats;
    this.limits = { ...DEFAULT_LIMITS, ...limits };
    this.record = record;
    this.checkpointEvery = checkpointEvery;
    this.actEvery = actEvery;
    this.held = seats.map(() => 0);   // last decided action per seat (for actEvery > 1)
    this.codes = seats.map(() => []);
    this.events = [];
    this.pending = [];                // runner events not yet returned by stepOnce()
    this.checkpoints = [];
    const n = seats.length;
    this.stats = seats.map(() => ({ calls: 0, totalMs: 0, maxMs: 0, timeouts: 0, errors: 0, disabled: false }));
    this.randoms = seats.map((_, i) => makeRandomFn(this.config.seed, 1000 + i));
    for (let i = 0; i < n; i++) {
      const s = seats[i];
      if (s.kind !== 'bot' || typeof s.bot.reset !== 'function') continue;
      const info = { seat: i, players: n, rounds: this.config.rounds, actEvery, rules: RULES, rulesVersion: RULES_VERSION };
      const r = this.callBot(i, () => s.bot.reset(info));
      if (!r.ok || r.ms > this.limits.resetMs) this.disable(i, r.ok ? `reset() took ${r.ms.toFixed(1)} ms` : `reset() threw: ${r.err}`);
    }
  }

  get over() { return this.state.over; }

  /** Run fn with Math.random replaced by this seat's seeded generator. */
  callBot(seat, fn) {
    const orig = Math.random;
    Math.random = this.randoms[seat];
    const t0 = now();
    try {
      const value = fn();
      return { ok: true, value, ms: now() - t0 };
    } catch (e) {
      return { ok: false, err: String(e && e.message || e).slice(0, 200), fatal: !!(e && e.fatal), ms: now() - t0 };
    } finally {
      Math.random = orig;
    }
  }

  disable(seat, why) {
    const st = this.stats[seat];
    if (st.disabled) return;
    st.disabled = true;
    this.log({ type: 'botDisabled', seat, reason: why });
  }

  log(ev) {
    const e = { tick: this.state.tick, ...ev };
    if (this.record) this.events.push(e);
    this.pending.push(e);
  }

  /**
   * Decide actions for every seat and advance one tick. external[i] = action for
   * external seats. Returns this tick's engine events, preceded by any runner
   * events (botTimeout / botError / botDisabled) raised since the last call.
   */
  stepOnce(external = []) {
    const state = this.state;
    if (state.over) return [];
    const n = this.seats.length;
    const acts = new Array(n).fill(0);
    // decision ticks are aligned to the round start, so nothing carries over between rounds
    const decide = this.actEvery === 1 || state.roundTick % this.actEvery === 0;
    for (let i = 0; i < n; i++) {
      const seat = this.seats[i];
      if (!state.tanks[i].alive) continue;
      if (seat.kind !== 'bot') { acts[i] = sanitizeAction(external[i]); continue; }
      const st = this.stats[i];
      if (st.disabled) continue;
      if (!decide) { acts[i] = this.held[i] & 15; continue; } // hold movement keys, never repeat fire
      this.held[i] = 0;
      const view = getView(state, i);
      const r = this.callBot(i, () => seat.bot.act(view, i));
      st.calls++; st.totalMs += r.ms; if (r.ms > st.maxMs) st.maxMs = r.ms;
      if (!r.ok) {
        st.errors++;
        this.log({ type: 'botError', seat: i, error: r.err });
        if (r.fatal) this.disable(i, r.err);
        else if (st.errors > this.limits.maxErrors) this.disable(i, 'too many errors');
        continue;
      }
      if (r.ms > this.limits.stepMs) {
        st.timeouts++;
        this.log({ type: 'botTimeout', seat: i, ms: Math.round(r.ms * 100) / 100, discarded: this.limits.enforce });
        if (this.limits.enforce) {
          if (st.timeouts > this.limits.maxTimeouts) this.disable(i, 'too many timeouts');
          continue;
        }
      }
      acts[i] = this.held[i] = sanitizeAction(r.value);
    }
    if (this.record) for (let i = 0; i < n; i++) this.codes[i].push(CODE[acts[i]]);
    const evs = step(state, acts);
    if (this.record) {
      for (const e of evs) this.events.push({ tick: state.tick, ...e });
      if (this.checkpointEvery > 0 && state.tick % this.checkpointEvery === 0) this.checkpoints.push([state.tick, hashState(state)]);
    }
    if (this.pending.length === 0) return evs;
    const out = this.pending.concat(evs);
    this.pending = [];
    return out;
  }

  /** Run to completion (with a hard tick cap as a last-resort safety net). */
  runToEnd() {
    const cap = this.config.rounds * (RULES.roundMaxTicks + RULES.postRoundTicks + 10) + 10;
    while (!this.state.over && this.state.tick < cap) this.stepOnce();
    if (!this.state.over) throw new Error('match did not terminate (engine bug)');
    return this.result();
  }

  result() {
    const s = this.state;
    return {
      rulesVersion: RULES_VERSION,
      seed: this.config.seed,
      players: this.config.players,
      rounds: this.config.rounds,
      actEvery: this.actEvery,
      bots: this.seats.map((x) => x.name),
      scores: s.scores.slice(),
      winner: s.winner,
      ticks: s.tick,
      roundResults: s.roundResults.slice(),
      finalHash: hashState(s),
      botStats: this.stats.map((x) => ({
        calls: x.calls, avgMs: x.calls ? +(x.totalMs / x.calls).toFixed(4) : 0, maxMs: +x.maxMs.toFixed(3),
        timeouts: x.timeouts, errors: x.errors, disabled: x.disabled,
      })),
    };
  }

  replay() {
    const res = this.result();
    return {
      format: REPLAY_FORMAT,
      formatVersion: REPLAY_FORMAT_VERSION,
      rulesVersion: RULES_VERSION,
      seed: this.config.seed,
      config: this.config,
      actEvery: this.actEvery, // informational: the actions below are already per tick
      bots: res.bots,
      ticks: this.state.tick,
      actions: this.codes.map((c) => c.join('')),
      events: this.events,
      checkpoints: this.checkpoints,
      result: { scores: res.scores, winner: res.winner, roundResults: res.roundResults, finalHash: res.finalHash },
    };
  }
}

/** Convenience: run a whole bot-vs-bot match. bots[i] = { name, bot }. */
export function runMatch({ config, bots, limits, record = true, checkpointEvery = 0, actEvery = 1 }) {
  const r = new MatchRunner({ config, seats: bots.map((b) => ({ kind: 'bot', name: b.name, bot: b.bot })), limits, record, checkpointEvery, actEvery });
  const result = r.runToEnd();
  return { result, replay: record ? r.replay() : null };
}

/** Decode replay action char back to bitmask. */
export function decodeAction(ch) { return CODE.indexOf(ch); }

/**
 * Re-simulate a replay from its seed + actions only.
 * Returns { ok, reason, state, finalHash }. onTick(state) is called after each tick.
 */
export function replayMatch(replay, { onTick } = {}) {
  if (!replay || replay.format !== REPLAY_FORMAT) return { ok: false, reason: 'not a replay file' };
  if (replay.rulesVersion !== RULES_VERSION) return { ok: false, reason: `rules version mismatch: replay ${replay.rulesVersion}, engine ${RULES_VERSION}` };
  const state = createMatch(replay.config);
  const n = state.config.players;
  const cps = new Map((replay.checkpoints || []).map(([t, h]) => [t, h]));
  const acts = new Array(n);
  for (let t = 0; t < replay.ticks; t++) {
    for (let i = 0; i < n; i++) acts[i] = decodeAction(replay.actions[i][t]);
    step(state, acts);
    if (onTick) onTick(state);
    const want = cps.get(state.tick);
    if (want !== undefined && want !== hashState(state)) return { ok: false, reason: `checkpoint mismatch at tick ${state.tick}`, state };
  }
  const finalHash = hashState(state);
  const ok = state.over && finalHash === replay.result.finalHash;
  return { ok, reason: ok ? 'ok' : `final hash ${finalHash} != recorded ${replay.result.finalHash}`, state, finalHash };
}
