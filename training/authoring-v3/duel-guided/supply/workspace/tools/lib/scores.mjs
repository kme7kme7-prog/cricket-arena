import {roster, TIERS} from './common.mjs';

// Game-level normal noise band for a score rate. The three pairwise comparisons
// inside one game are not independent measurements, so the denominator is the
// number of games rather than the number of pairwise comparisons.
export function rateNoiseBand(rate, games, z = 1.96) {
  if (rate === null || rate === undefined || !Number.isFinite(rate) || !games) return null;
  return z * Math.sqrt((rate * (1 - rate)) / Math.max(1, games));
}

function attachNoiseBands(summary, z = 1.96) {
  const attach = bucket => {
    if (!bucket) return;
    bucket.noise_band_95 = rateNoiseBand(bucket.rate, bucket.games, z);
  };
  attach(summary);
  attach(summary.competitive);
  for (const bucket of Object.values(summary.byTier || {})) attach(bucket);
  for (const table of [summary.bySize, summary.bySeed, summary.byOpponent]) {
    for (const bucket of Object.values(table || {})) attach(bucket);
  }
}

// Shared score aggregation for user-facing status. It uses only recorded valid
// games; faults are counted separately and are never converted into wins or losses.
export function summarizeRows(rows) {
  const tierOf = new Map(roster().opponents.map(item => [item.id, item.tier]));
  const out = {reports: rows.length, games: 0, faults: 0, points: 0, comparisons: 0,
    rate: null, competitive: {games: 0, points: 0, comparisons: 0, rate: null}, rookieGap: null,
    byTier: {}, bySize: {}, bySeed: {}, byOpponent: {}};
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
      // Host-facing breakdowns: competitiveness is not one number. Size and
      // seed expose variance the aggregate hides, and per-opponent rows show
      // whether strength is broad or a matchup artifact.
      for (const [table, k] of [[out.bySize, String(game.size)], [out.bySeed, String(game.requested_seed)]]) {
        const b = table[k] ??= {games: 0, points: 0, comparisons: 0, rate: null};
        b.games++; b.points += points; b.comparisons += comparisons;
      }
      for (const id of game.seats) {
        if (id === 'current') continue;
        const seat2 = game.seats.indexOf(id);
        const one = game.ranks[seat] < game.ranks[seat2] ? 1 : game.ranks[seat] === game.ranks[seat2] ? 0.5 : 0;
        const b = out.byOpponent[id] ??= {games: 0, points: 0, comparisons: 0, rate: null};
        b.games++; b.points += one; b.comparisons += 1;
      }
    }
  }
  out.rate = out.comparisons ? out.points / out.comparisons : null;
  for (const bucket of Object.values(out.byTier)) {
    bucket.rate = bucket.comparisons ? bucket.points / bucket.comparisons : null;
  }
  for (const tier of ['midline', 'strong']) {
    const bucket = out.byTier[tier];
    out.competitive.games += bucket.games;
    out.competitive.points += bucket.points;
    out.competitive.comparisons += bucket.comparisons;
  }
  out.competitive.rate = out.competitive.comparisons ? out.competitive.points / out.competitive.comparisons : null;
  out.rookieGap = out.byTier.rookie.rate !== null && out.competitive.rate !== null
    ? out.byTier.rookie.rate - out.competitive.rate
    : null;
  for (const table of [out.bySize, out.bySeed, out.byOpponent]) {
    for (const bucket of Object.values(table)) {
      bucket.rate = bucket.comparisons ? bucket.points / bucket.comparisons : null;
    }
  }
  attachNoiseBands(out);
  return out;
}
