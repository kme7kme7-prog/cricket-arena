// Replay player: re-simulates a maze-tanks replay in the browser with the very
// same engine the server used (/maze-engine/ is games/maze-tanks/ on disk).
// Seeking uses JSON snapshots every SNAP ticks, so scrubbing anywhere is cheap.

import { createMatch, step, hashState } from '/maze-engine/engine/engine.js';

const CODE = '0123456789abcdefghijklmnopqrstuv';
const SNAP = 250;

export class ReplayPlayer {
  constructor(replay) {
    this.replay = replay;
    this.players = replay.config.players;
    this.total = replay.ticks;
    this.acts = replay.actions.map((s) => {
      const a = new Uint8Array(s.length);
      for (let i = 0; i < s.length; i++) a[i] = CODE.indexOf(s[i]);
      return a;
    });
    this.snaps = new Map();
    this.timeline = { rounds: [], kills: [], verified: null, reason: '' };
    this.scan();
    this.state = createMatch(replay.config);
    this.tick = 0;
  }

  /** One fast pass over the whole match: snapshots, round boundaries, kills, hash check. */
  scan() {
    const st = createMatch(this.replay.config);
    const cps = new Map((this.replay.checkpoints || []).map(([t, h]) => [t, h]));
    this.snaps.set(0, JSON.stringify(st));
    this.timeline.rounds.push({ round: 1, start: 0, end: null, winner: null, reason: null });
    const acts = new Array(this.players);
    let ok = true, reason = 'ok';
    for (let t = 0; t < this.total; t++) {
      for (let i = 0; i < this.players; i++) acts[i] = this.acts[i][t];
      const evs = step(st, acts);
      for (const e of evs) {
        if (e.type === 'kill') this.timeline.kills.push({ tick: st.tick, victim: e.victim, killer: e.killer, weapon: e.weapon, bounces: e.bounces || 0 });
        else if (e.type === 'roundEnd') {
          const r = this.timeline.rounds[this.timeline.rounds.length - 1];
          r.end = st.tick; r.winner = e.winner; r.reason = e.reason;
        } else if (e.type === 'roundStart') this.timeline.rounds.push({ round: e.round, start: st.tick, end: null, winner: null, reason: null });
      }
      if (st.tick % SNAP === 0) this.snaps.set(st.tick, JSON.stringify(st));
      const want = cps.get(st.tick);
      if (ok && want !== undefined && want !== hashState(st)) { ok = false; reason = `检查点 ${st.tick} 哈希不一致`; }
    }
    const last = this.timeline.rounds[this.timeline.rounds.length - 1];
    if (last.end === null) last.end = this.total;
    if (ok && this.replay.result && this.replay.result.finalHash && hashState(st) !== this.replay.result.finalHash) { ok = false; reason = '终局哈希不一致'; }
    this.timeline.verified = ok;
    this.timeline.reason = reason;
    this.final = st;
  }

  get done() { return this.tick >= this.total; }

  /** Advance one tick; returns engine events. */
  advance() {
    if (this.done) return [];
    const acts = new Array(this.players);
    for (let i = 0; i < this.players; i++) acts[i] = this.acts[i][this.tick];
    const evs = step(this.state, acts);
    this.tick++;
    return evs;
  }

  seek(target) {
    target = Math.max(0, Math.min(this.total, target | 0));
    if (target < this.tick || target - this.tick > SNAP) {
      let base = 0;
      for (const t of this.snaps.keys()) if (t <= target && t > base) base = t;
      if (!(target >= this.tick && this.tick > base)) {
        this.state = JSON.parse(this.snaps.get(base));
        this.tick = base;
      }
    }
    while (this.tick < target) this.advance();
  }

  roundAt(tick) {
    const rs = this.timeline.rounds;
    for (let i = rs.length - 1; i >= 0; i--) if (tick >= rs[i].start) return rs[i];
    return rs[0];
  }
}
