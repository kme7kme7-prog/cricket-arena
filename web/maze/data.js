// 迷宫坦克大厅数据层：真实读取 /api/maze/duel/state、/api/maze/ffa/state 与 /api/games。
// 总榜分数由前端计算：双人与四人的榜内名次分别归一，再按两个模式的参赛场数加权。

const LOGOS = [
  ['GLM', 'zai.svg'], ['GPT', 'openai.svg'], ['DeepSeek', 'deepseek.ico'], ['Kimi', 'kimi.ico'],
  ['Claude', 'claude.png'], ['Gemini', 'google.png'], ['LongCat', 'longcat.svg'], ['MiniMax', 'minimax.ico'], ['MiMo', 'mimo.png'],
];

export const logoOf = (model) => {
  const hit = LOGOS.find(([p]) => String(model || '').startsWith(p));
  return hit ? `/tanks/brands/${hit[1]}` : null;
};
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
export const markInner = (b) => (b.logo ? `<img src="${b.logo}" alt="">` : esc(b.model.slice(0, 1).toUpperCase()));
export const markHtml = (b, cls = '') => `<span class="bot-mark ${cls}" aria-hidden="true">${markInner(b)}</span>`;

export const getJson = (url) => fetch(url, {signal: AbortSignal.timeout(15000), headers: {accept: 'application/json'}})
  .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`${url} → ${r.status}`))));

const num = (v, fallback = 0) => (Number.isFinite(Number(v)) ? Number(v) : fallback);
const clamp01 = (v) => Math.max(0, Math.min(1, v));

function duelStats(s = {}) {
  const played = num(s.played), wins = num(s.wins), draws = num(s.draws), losses = num(s.losses);
  const winRate = Number.isFinite(s.winRate) ? s.winRate : (played ? wins / played : 0);
  const selfShare = clamp01(num(s.selfShare));
  return {
    rating: Number.isFinite(s.rating) ? s.rating : null,
    played, wins, draws, losses,
    winRate,
    winish: winRate,
    roundRate: clamp01(num(s.roundRate)),
    avgMs: num(s.avgMs),
    history: Array.isArray(s.history) ? s.history : [],
    killsPerMatch: num(s.killsPerMatch),
    bounceShare: clamp01(num(s.bounceShare)),
    selfShare,
    safeRate: 1 - selfShare,
  };
}

function ffaStats(s = {}) {
  const played = num(s.played), firsts = num(s.firsts);
  const crownRate = played ? firsts / played : 0;
  const selfShare = clamp01(num(s.selfShare));
  return {
    avgPoints: Number.isFinite(s.avgPoints) ? s.avgPoints : null,
    played, firsts,
    crownRate,
    winish: crownRate,
    roundRate: clamp01(num(s.roundRate)),
    avgMs: num(s.avgMs),
    killsPerMatch: num(s.killsPerMatch),
    bounceShare: clamp01(num(s.bounceShare)),
    selfShare,
    safeRate: 1 - selfShare,
  };
}

function indexStandings(list) {
  const map = new Map();
  for (const row of list || []) if (row && row.id) map.set(String(row.id), row);
  return map;
}

function mergeRoster(duelState, ffaState) {
  const map = new Map();
  for (const row of [...(duelState?.roster || []), ...(ffaState?.roster || [])]) {
    if (row && row.id && !map.has(String(row.id))) map.set(String(row.id), row);
  }
  return map;
}

function weighted(parts, key) {
  const total = parts.reduce((a, x) => a + x.played, 0);
  return total ? parts.reduce((a, x) => a + x[key] * x.played, 0) / total : 0;
}

function rankActive(list, mode, valueOf) {
  const active = list.filter((b) => b[mode].played > 0 && valueOf(b[mode]) != null)
    .sort((a, b) => valueOf(b[mode]) - valueOf(a[mode]));
  active.forEach((b, i) => { b.rank[mode] = i + 1; });
  return active.length;
}

const rankNorm = (rank, count) => (count <= 1 ? 1 : 1 - (rank - 1) / (count - 1));

function finishTotals(list, duelCount, ffaCount) {
  for (const b of list) {
    const parts = [];
    if (b.duel.played && b.rank.duel) parts.push({norm: rankNorm(b.rank.duel, duelCount), played: b.duel.played});
    if (b.ffa.played && b.rank.ffa) parts.push({norm: rankNorm(b.rank.ffa, ffaCount), played: b.ffa.played});
    const played = b.duel.played + b.ffa.played;
    const normTotal = parts.reduce((a, x) => a + x.played, 0);
    b.total = {
      score: normTotal ? Math.round((parts.reduce((a, x) => a + x.norm * x.played, 0) / normTotal) * 100) : null,
      played,
      wins: b.duel.wins + b.ffa.firsts,
      killsPerMatch: weighted([b.duel, b.ffa], 'killsPerMatch'),
      roundRate: weighted([b.duel, b.ffa], 'roundRate'),
      avgMs: weighted([b.duel, b.ffa], 'avgMs'),
      selfShare: weighted([b.duel, b.ffa], 'selfShare'),
    };
  }
  const active = list.filter((b) => b.total.played > 0 && b.total.score != null)
    .sort((a, b) => b.total.score - a.total.score);
  active.forEach((b, i) => { b.rank.total = i + 1; });
}

// 雷达五根轴：胜率/夺冠、击杀、反弹率、回合胜率、少误伤。
export const AXES = [
  {name: '胜率/夺冠', desc: '双人按整场胜率；四人按第一名占比', get: (m) => m.winish, short: (v) => `${Math.round(v * 100)}%`},
  {name: '击杀', desc: '平均每局击杀', get: (m) => m.killsPerMatch, short: (v) => v.toFixed(1)},
  {name: '反弹率', desc: '击杀里靠撞墙反弹打中的比例', get: (m) => m.bounceShare, short: (v) => `${Math.round(v * 100)}%`},
  {name: '回合胜率', desc: '赢下的小回合占比', get: (m) => m.roundRate, short: (v) => `${Math.round(v * 100)}%`},
  {name: '少误伤', desc: '1 − 被自己子弹击中造成的误伤比例', get: (m) => m.safeRate, short: (v) => `${Math.round(v * 100)}%`},
];

function radarFor(list, mode) {
  const active = list.filter((b) => b[mode].played > 0);
  const max = AXES.map((ax) => Math.max(1e-6, ...active.map((b) => ax.get(b[mode]))));
  for (const b of list) {
    const m = b[mode];
    m.radar = m.played ? AXES.map((ax, i) => Math.max(0.08, Math.min(1, ax.get(m) / max[i]))) : [0, 0, 0, 0, 0];
    m.axisRank = m.played ? AXES.map((ax) => 1 + active.filter((o) => ax.get(o[mode]) > ax.get(m)).length) : null;
  }
  const avg = AXES.map((_, i) => (active.length ? active.reduce((s, b) => s + b[mode].radar[i], 0) / active.length : 0.5));
  const avgRaw = AXES.map((ax) => (active.length ? active.reduce((s, b) => s + ax.get(b[mode]), 0) / active.length : 0));
  return {avg, avgRaw};
}

export const BOARD_SCORE = {
  total: (b) => b.total.score,
  duel: (b) => b.duel.rating,
  ffa: (b) => b.ffa.avgPoints,
};

export async function loadMazeData() {
  const [duelState, ffaState, games] = await Promise.allSettled([
    getJson('/api/maze/duel/state'),
    getJson('/api/maze/ffa/state'),
    getJson('/api/games'),
  ]).then((rs) => rs.map((r) => (r.status === 'fulfilled' ? r.value : null)));
  if (!duelState && !ffaState) throw new Error('迷宫坦克榜单接口暂时不可用');

  const dStand = indexStandings(duelState?.standings);
  const fStand = indexStandings(ffaState?.standings);
  const roster = mergeRoster(duelState, ffaState);
  const ids = [];
  const add = (id) => { if (id && !ids.includes(String(id))) ids.push(String(id)); };
  for (const row of duelState?.standings || []) add(row.id);
  for (const row of ffaState?.standings || []) add(row.id);
  for (const id of roster.keys()) add(id);

  const bots = ids.map((id) => {
    const dRow = dStand.get(id), fRow = fStand.get(id), meta = roster.get(id) || {};
    const model = dRow?.name || fRow?.name || meta.name || id;
    return {
      id,
      name: meta.name || model,
      model,
      title: meta.title || '',
      tier: meta.tier || '',
      logo: logoOf(model),
      rank: {total: null, duel: null, ffa: null},
      duel: duelStats(dRow),
      ffa: ffaStats(fRow),
      total: null,
    };
  });

  const duelRankCount = rankActive(bots, 'duel', (m) => m.rating);
  const ffaRankCount = rankActive(bots, 'ffa', (m) => m.avgPoints);
  finishTotals(bots, duelRankCount, ffaRankCount);

  const mazeGame = (games?.games || []).find((g) => g.id === 'maze') || null;
  const modePlayed = (mode) => mazeGame?.modes?.find((m) => m.id === mode)?.played;
  const stateMatches = (st) => st?.totals?.matches ?? Math.round((st?.standings || []).reduce((a, s) => a + num(s.played), 0) / Math.max(1, num(st?.players, 1)));
  const counts = {
    duel: num(modePlayed('duel'), stateMatches(duelState)),
    ffa: num(modePlayed('ffa'), stateMatches(ffaState)),
  };
  counts.total = counts.duel + counts.ffa;

  return {
    bots,
    league: {duel: radarFor(bots, 'duel'), ffa: radarFor(bots, 'ffa')},
    counts,
    entrants: num(mazeGame?.entrants, bots.length) || bots.length,
    active: {
      duel: bots.filter((b) => b.duel.played > 0).length,
      ffa: bots.filter((b) => b.ffa.played > 0).length,
    },
    raw: {duelState, ffaState, games},
    rules: {duel: duelState?.rules || null, ffa: ffaState?.rules || null},
  };
}
