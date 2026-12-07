// 将军棋大厅的数据层：把三套真实排位接口合并成一份模型档案。
//
//   1v1 原版  /api/elo?rules=standard
//   四人混战  /api/ffa
//   断粮      /api/elo?rules=supply
//
// 四人混战接口的 id 是 slug（例如 gemini-4-hydrogen-xhigh），所以跨模式合并
// 一律使用 name.toLowerCase()，只有 name 缺失时才退回 id.toLowerCase()。

export const MODE_ORDER = ['standard', 'ffa', 'supply'];
export const MODE_LABEL = {standard: '原版', ffa: '四人', supply: '断粮'};
export const MODE_PATH = {standard: '/generals/standard/', ffa: '/generals/ffa/', supply: '/generals/supply/'};

const ENDPOINTS = {
  standard: '/api/generals/standard/state',
  ffa: '/api/generals/ffa/state',
  supply: '/api/generals/supply/state',
};

const LOGOS = [
  ['GLM', 'zai.svg'], ['GPT', 'openai.svg'], ['DeepSeek', 'deepseek.ico'], ['Kimi', 'kimi.ico'],
  ['Claude', 'claude.png'], ['Gemini', 'google.png'], ['LongCat', 'longcat.svg'], ['MiniMax', 'minimax.ico'], ['MiMo', 'mimo.png'],
];
export const logoOf = (model) => {
  const hit = LOGOS.find(([p]) => String(model || '').startsWith(p));
  return hit ? `/tanks/brands/${hit[1]}` : null;
};

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
export const markInner = (b) => (b.logo ? `<img src="${b.logo}" alt="">` : esc(String(b.model || b.name || '?').slice(0, 1).toUpperCase()));
export const markHtml = (b, cls = '') => `<span class="bot-mark ${cls}" aria-hidden="true">${markInner(b)}</span>`;

export const getJson = (url) => fetch(url, {signal: AbortSignal.timeout(15000), headers: {accept: 'application/json'}})
  .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`${url} → ${r.status}`))));

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const keyOf = (name, id) => String(name || id || '').trim().replace(/\s+/g, ' ').toLowerCase();

function emptyMode() {
  return {
    played: 0, wins: 0, draws: 0, losses: 0,
    elo: null, peak: null, history: [],
    provisional: false, placementGames: 12, rank: null,
    avgRank: null, msPerTurn: null, winRate: 0,
  };
}

function readHistory(list) {
  return (Array.isArray(list) ? list : []).map((x) => ({
    at: String(x?.at || ''),
    elo: num(x?.elo),
    rank: num(x?.rank),
  })).filter((x) => x.elo != null);
}

function readModeRow(raw, fallbackRank) {
  const played = Math.max(0, Math.round(num(raw?.played) ?? 0));
  const wins = Math.max(0, Math.round(num(raw?.wins) ?? 0));
  const draws = Math.max(0, Math.round(num(raw?.draws) ?? 0));
  const losses = Math.max(0, Math.round(num(raw?.losses) ?? 0));
  return {
    played, wins, draws, losses,
    elo: num(raw?.elo),
    peak: num(raw?.peak),
    history: readHistory(raw?.history),
    provisional: Boolean(raw?.provisional),
    placementGames: Math.max(1, Math.round(num(raw?.placementGames) ?? 12)),
    rank: num(raw?.rank) ?? fallbackRank,
    avgRank: num(raw?.avg_rank),
    msPerTurn: num(raw?.ms_per_turn),
    winRate: played ? wins / played : 0,
  };
}

function newBot(key) {
  return {
    key,
    id: key,
    name: '',
    model: '',
    logo: null,
    ids: new Set(),
    names: new Set(),
    modes: Object.fromEntries(MODE_ORDER.map((mode) => [mode, emptyMode()])),
    total: {score: null, played: 0, wins: 0, draws: 0, losses: 0, winRate: 0, peak: null},
    rank: {total: null, standard: null, ffa: null, supply: null},
  };
}

function finishBot(bot) {
  const modes = MODE_ORDER.map((mode) => bot.modes[mode]);
  const active = modes.filter((m) => m.played > 0);
  const weighted = active.filter((m) => m.elo != null);
  const weightedPlayed = weighted.reduce((sum, m) => sum + m.played, 0);
  bot.total = {
    score: weightedPlayed ? weighted.reduce((sum, m) => sum + m.elo * m.played, 0) / weightedPlayed : null,
    played: active.reduce((sum, m) => sum + m.played, 0),
    wins: active.reduce((sum, m) => sum + m.wins, 0),
    draws: active.reduce((sum, m) => sum + m.draws, 0),
    losses: active.reduce((sum, m) => sum + m.losses, 0),
    winRate: 0,
    peak: active.length ? Math.max(...active.map((m) => m.peak ?? -Infinity)) : null,
  };
  if (!Number.isFinite(bot.total.peak)) bot.total.peak = null;
  bot.total.winRate = bot.total.played ? bot.total.wins / bot.total.played : 0;
  bot.model = bot.name || bot.id;
  bot.logo = logoOf(bot.model);
  return bot;
}

export async function loadGeneralsData() {
  const results = await Promise.all(MODE_ORDER.map(async (mode) => {
    try {
      return {mode, data: await getJson(ENDPOINTS[mode]), error: null};
    } catch (error) {
      return {mode, data: null, error};
    }
  }));

  const byKey = new Map();
  const errors = [];
  for (const result of results) {
    if (result.error) {
      errors.push({mode: result.mode, error: result.error});
      continue;
    }
    const rows = Array.isArray(result.data?.standings) ? result.data.standings : [];
    rows.forEach((raw, index) => {
      const key = keyOf(raw?.name, raw?.id);
      if (!key) return;
      let bot = byKey.get(key);
      if (!bot) {
        bot = newBot(key);
        byKey.set(key, bot);
      }
      const rawId = String(raw?.id || '').trim();
      const rawName = String(raw?.name || '').trim();
      if (rawId) bot.ids.add(rawId);
      if (rawName) bot.names.add(rawName);
      if (!bot.name) bot.name = rawName || rawId || key;
      bot.modes[result.mode] = readModeRow(raw, index + 1);
    });
  }

  const bots = [...byKey.values()].map(finishBot);
  if (!bots.length && errors.length) throw errors[0].error;

  for (const mode of MODE_ORDER) {
    for (const bot of bots) bot.rank[mode] = bot.modes[mode].played > 0 ? bot.modes[mode].rank : null;
  }
  const totalRanked = bots
    .filter((b) => b.total.played > 0 && b.total.score != null)
    .sort((a, b) => (b.total.score - a.total.score) || (b.total.played - a.total.played) || a.name.localeCompare(b.name, 'zh-CN'));
  totalRanked.forEach((bot, index) => { bot.rank.total = index + 1; });

  bots.sort((a, b) => (a.rank.total ?? 999) - (b.rank.total ?? 999) || a.name.localeCompare(b.name, 'zh-CN'));
  return {bots, errors, loadedAt: new Date().toISOString()};
}
