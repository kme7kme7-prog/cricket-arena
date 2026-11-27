import {createHash} from 'node:crypto';
export const sha256 = value => createHash('sha256').update(value).digest('hex');
export function projectOld(observation, seat, maxTurns) {
  const flat = field => observation[field].flatMap(row => row.map(Boolean));
  const fog = flat('fog_cells'), mountains = flat('mountains'), structures = flat('structures_in_fog');
  const owned = flat('owned_cells'), opponent = flat('opponent_cells');
  const visible = observation.visible_cells.flat();
  return {
    apiVersion: 'aob-generals-bot/1', rulesVersion: 'aob-generals-ffa-1.0.0', mode: 'ffa',
    players: 2, maxTurns,
    rules: {generalTrade: false, fogRadius: 1, structureGrowthEvery: 2, landGrowthEvery: 50,
      diagonalMovement: false, suddenDeathTurn: 1200, attritionStartTurn: 1400, attritionInterval: 10, attritionPct: 2},
    h: observation.armies.length, w: observation.armies[0].length, turn: observation.timestep, player: seat,
    armies: observation.armies.flat(), land: observation.owned_land_count, army: observation.owned_army_count,
    enemy_land: observation.opponent_land_count, enemy_army: observation.opponent_army_count,
    owned, opponent, neutral: flat('neutral_cells'), fog, mountains,
    structures_in_fog: structures, castles: flat('castles'), generals: flat('generals'),
    visible,
    owners: observation.owners.flat(),
  };
}
export function oldToAction(action, h, w) {
  if (action === null || action === undefined) return [1, 0, 0, 0, 0];
  if (!Array.isArray(action) || action.length !== 4 || !action.slice(0, 3).every(Number.isInteger)) return null;
  const [r,c,d,s] = action;
  if (r < 0 || r >= h || c < 0 || c >= w || d < 0 || d > 3) return null;
  return [0, r, c, d, s ? 1 : 0];
}
