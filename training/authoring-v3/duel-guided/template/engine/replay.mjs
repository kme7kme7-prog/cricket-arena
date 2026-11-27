import fs from 'node:fs';
import zlib from 'node:zlib';

export function decodeBytes(text, length, Type) {
  const buf = Buffer.from(text, 'base64');
  if (Type === Int8Array) {
    if (buf.length !== length) throw new Error('owner frame length differs');
    const out = new Int8Array(length);
    for (let i = 0; i < length; i++) out[i] = buf.readInt8(i);
    return out;
  }
  if (buf.length !== length * 4) throw new Error('army frame length differs');
  const out = new Int32Array(length);
  for (let i = 0; i < length; i++) out[i] = buf.readInt32LE(i * 4);
  return out;
}
export function decodeMask(text, length) {
  const buf = Buffer.from(text, 'base64');
  if (buf.length !== length) throw new Error('mask frame length differs');
  return Uint8Array.from(buf, x => x ? 1 : 0);
}
export function decodeFrame(frame, meta) {
  const n = meta.h * meta.w;
  return {
    t: frame.t,
    owners: decodeBytes(frame.o, n, Int8Array),
    armies: decodeBytes(frame.a, n, Int32Array),
    generals: decodeMask(frame.g, n),
    cities: decodeMask(frame.c, n),
    eliminated: frame.eliminated || [],
    events: frame.events || [],
  };
}
export function validateReplay(data) {
  const m = data?.meta;
  if (!m || m.schema !== 'cricket-arena/duel-replay/1') throw new Error('not a duel guided replay');
  if (m.n !== 2 || m.h < 8 || m.h > 26 || m.w !== m.h || !Number.isInteger(m.turns) || m.turns < 0) throw new Error('invalid replay meta');
  if (!Number.isInteger(m.winner) || m.winner < -1 || m.winner > 1) throw new Error('invalid winner');
  if (!Array.isArray(data.frames) || data.frames.length !== m.turns + 1) throw new Error('incomplete replay frames');
  if (!Array.isArray(data.moves) || data.moves.length !== m.turns) throw new Error('incomplete replay moves');
  if (!Array.isArray(data.events)) throw new Error('missing replay events');
  const cells = m.h * m.w;
  data.frames.forEach((frame, i) => {
    if (frame.t !== i) throw new Error('frame turn mismatch');
    const decoded = decodeFrame(frame, m);
    if (decoded.owners.length !== cells || decoded.armies.length !== cells) throw new Error('frame size mismatch');
    if (!Array.isArray(frame.eliminated) || frame.eliminated.length !== 2) throw new Error('invalid eliminated flags');
  });
  return data;
}
export function readReplay(file) {
  const bytes = fs.readFileSync(file);
  const plain = bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b ? zlib.gunzipSync(bytes) : bytes;
  return validateReplay(JSON.parse(plain.toString('utf8').replace(/^\uFEFF/, '')));
}
export function writeReplay(file, replay) {
  validateReplay(replay);
  const raw = Buffer.from(JSON.stringify(replay) + '\n', 'utf8');
  fs.writeFileSync(file, zlib.gzipSync(raw, {level: 9}), {flag: 'wx'});
  return raw;
}
export function snapshotMatches(frame, state, meta) {
  const decoded = decodeFrame(frame, meta);
  const same = (a,b) => a.length === b.length && Array.from(a).every((v,i) => v === b[i]);
  return decoded.t === state.time && same(decoded.owners,state.owner) && same(decoded.armies,state.army) &&
    same(decoded.generals,state.isGeneral) && same(decoded.cities,state.isCity) &&
    decoded.eliminated.length === 2 && decoded.eliminated.every((v,i) => v === state.eliminated[i]);
}
export function verifyDeterministic(replay, core) {
  validateReplay(replay);
  const meta = replay.meta;
  const state = core.createGame({grid: meta.grid, maxTurns: meta.maxTurns});
  for (let turn = 0; turn < replay.frames.length; turn++) {
    if (!snapshotMatches(replay.frames[turn], state, meta)) throw new Error('replay diverges at turn ' + turn);
    if (turn < replay.moves.length) core.step(state, replay.moves[turn]);
  }
  if (state.time !== meta.turns || state.winner !== meta.winner || state.reason !== meta.reason || !state.done) throw new Error('terminal state mismatch');
  return {turns: state.time, winner: state.winner, reason: state.reason};
}
