import {roster, TIERS} from './common.mjs';

// Shared score aggregation for user-facing status. It uses only recorded valid
// games; faults are counted separately and are never converted into wins or losses.
export function summarizeRows(rows) {
  const tierOf = new Map(roster().opponents.map(item => [item.id, item.tier]));
  const out = {reports: rows.length, games: 0, faults: 0, points: 0, comparisons: 0,
    rate: null, byTier: {}};
  for (const tier of TIERS) out.byTier[tier] = {games: 0, points: 0, comparisons: 0, rate: null};
  out.byTier.mixed = {games: 0, points: 0, comparisons: 0, rate: null};

  for (const row of rows) {
    const report = row.report;
    out.faults += (report.faults || []).length;
    for (const game of report.games || []) {
      const seat = (game.seats || []).indexOf('current');
      if (seat < 0) continue;
      let points = 0, comparisons = 0;
      for (let i = 0; i < game.ranks.length; i++) {
        if (i === seat) continue;
        comparisons++;
        points += game.ranks[seat] < game.ranks[i] ? 1 : game.ranks[seat] === game.ranks[i] ? 0.5 : 0;
      }
      out.games++;
      out.points += points;
      out.comparisons += comparisons;
      const tiers = [...new Set(game.seats.filter(id => id !== 'current').map(id => tierOf.get(id)).filter(Boolean))];
      const key = tiers.length === 1 ? tiers[0] : 'mixed';
      const bucket = out.byTier[key];
      bucket.games++;
      bucket.points += points;
      bucket.comparisons += comparisons;
    }
  }
  out.rate = out.comparisons ? out.points / out.comparisons : null;
  for (const bucket of Object.values(out.byTier)) {
    bucket.rate = bucket.comparisons ? bucket.points / bucket.comparisons : null;
  }
  return out;
}
