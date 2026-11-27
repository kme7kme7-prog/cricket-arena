import E from './engine/core.js';
import {decodeFrame} from './engine/replay.js';
export const VARIANT = 'cricket-arena/ffa-standard-2.0.0';
export function mapSeed(seed, size) {
  const floor = Math.max(4, Math.floor(size * 0.6));
  for (let attempt = 0; attempt < 24; attempt++) {
    const candidate = (seed + Math.imul(attempt, 0x9e3779b9)) >>> 0;
    const state = E.createGame({n: 4, size, seed: candidate});
    const starts = [0, 1, 2, 3].map(i => state.owner.indexOf(i));
    const fair = starts.every((a, i) => starts.slice(i + 1).every(b => {
      const distance = Math.abs(Math.floor(a / size) - Math.floor(b / size)) + Math.abs(a % size - b % size);
      const walking = E._bfsDist(a, b, cell => state.owner[cell] !== -2, size, size);
      return distance >= floor && Number.isFinite(walking) && walking >= floor;
    }));
    if (fair) return candidate;
  }
  throw Error(`种子 ${seed} 在 24 次尝试后仍未达到四席出生距离 ${floor}`);
}

export function modernSource(source) {
  return `
const __candidateBot = (() => {
  const module = {exports:{}}, exports = module.exports;
  ${source}
  if (typeof module.exports.act !== 'function') throw Error('bot.js 必须导出 act');
  module.exports.reset?.();
  return module.exports;
})();
function act(v) {
  const rows = flat => Array.from({length:v.h}, (_, i) => flat.slice(i*v.w,(i+1)*v.w));
  const action = __candidateBot.act({
    armies: rows(v.armies), owned_cells: rows(v.owned), opponent_cells: rows(v.opponent),
    neutral_cells: rows(v.neutral), mountains: rows(v.mountains), fog_cells: rows(v.fog),
    structures_in_fog: rows(v.structures_in_fog), castles: rows(v.castles), generals: rows(v.generals),
    visible_cells: rows(v.visible), owners: rows(v.owners), player: v.player, players: v.players,
    owned_land_count:v.land, owned_army_count:v.army,
    opponent_land_count:v.enemy_land, opponent_army_count:v.enemy_army,
    timestep:v.turn, rules_version:v.variantVersion
  });
  if (!Array.isArray(action) || action.length!==5 || !Array.from(action).every(Number.isInteger)
      || ![0,1].includes(action[0]) || ![0,1].includes(action[4]) || action[1]<0 || action[1]>=v.h ||
      action[2]<0 || action[2]>=v.w || action[3]<0 || action[3]>3) throw Error('五整数动作越界或编码错误');
  return action[0] ? null : [action[1],action[2],action[3],Boolean(action[4])];
}`;
}

export function ranks(replay) {
  const elimination = Array(replay.meta.n).fill(Infinity);
  for (const frame of replay.frames) {
    frame.eliminated.forEach((out, i) => {
      if (out && elimination[i] === Infinity) elimination[i] = frame.t;
    });
  }
  if (replay.meta.reason === 'all-forfeit') return null;
  const final = decodeFrame(replay.frames.at(-1), replay.meta);
  const survivors = elimination.flatMap((turn, seat) => turn === Infinity && !final.eliminated[seat] ? [seat] : []);
  const totals = new Map(survivors.map(seat => [seat, E.terminalTotals(final.owners, final.armies, final.cities, seat)]));
  return elimination.map((turn, seat) => {
    if (totals.has(seat)) {
      const mine = totals.get(seat);
      return 1 + survivors.filter(other => other !== seat && E.compareTerminalTotals(totals.get(other), mine) < 0).length;
    }
    return 1 + survivors.length + elimination.filter((other, otherSeat) =>
      otherSeat !== seat && Number.isFinite(other) && other > turn).length;
  });
}

