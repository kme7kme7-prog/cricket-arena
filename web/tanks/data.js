// 坦克大战的数据层：大厅和自由对战页共用。
//
//   四人榜  /api/tanks/brawl/state + /api/tanks/brawl/matches（真实数据）
//   双人榜  /api/tanks/duel/state，接口还没有时用占位数据（按模型 id 固定生成，刷新不变）
//   总榜    前端算：总分 = (双人分 × 双人场数 + 四人分 × 四人场数) ÷ 总场数
//
// 后端补双人榜时，/api/tanks/duel/state 返回和四人榜同样的结构即可：
//   {standings: [{id, name, elo, played, wins, draws, losses, kills, deaths, faults, provisional, placementGames}]}
// 双人对局列表接 /api/tanks/duel/matches（结构同 /api/tanks/brawl/matches），有了就会进抽屉的历史对局。

export const MAPS = {crossroads: '十字猎场', islands: '四桥孤岛', ruins: '环形废墟'};
const LOGOS = [
  ['GLM', 'zai.svg'], ['GPT', 'openai.svg'], ['DeepSeek', 'deepseek.ico'], ['Kimi', 'kimi.ico'],
  ['Claude', 'claude.png'], ['Gemini', 'google.png'], ['LongCat', 'longcat.svg'], ['MiniMax', 'minimax.ico'], ['MiMo', 'mimo.png'],
];
export const logoOf = (model) => { const hit = LOGOS.find(([p]) => String(model || '').startsWith(p)); return hit ? `/tanks/brands/${hit[1]}` : null; };
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const cleanEffort = (e) => { const s = String(e || '').trim(); return !s || s.toLowerCase() === 'default' ? '' : s; };
export const markInner = (b) => (b.logo ? `<img src="${b.logo}" alt="">` : esc(b.model.slice(0, 1).toUpperCase()));
export const markHtml = (b, cls = '') => `<span class="bot-mark ${cls}" aria-hidden="true">${markInner(b)}</span>`;
export const dateShort = (v) => {
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString('zh-CN', {month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit'});
};

export const getJson = (url) => fetch(url, {signal: AbortSignal.timeout(15000), headers: {accept: 'application/json'}})
  .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`${url} → ${r.status}`))));

// 字符串 → 0..1 的固定伪随机（占位数据用，同一个 id 每次都一样）
function rand01(str, salt) {
  let h = 2166136261 ^ salt;
  for (const c of String(str)) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); }
  h ^= h >>> 13; h = Math.imul(h, 0x5bd1e995); h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
}

// 一个模式的成绩：从榜单条目 + 对局列表算出表格和雷达要的数
function modeStats(st, history, lives) {
  const played = st?.played || 0, wins = st?.wins || 0, draws = st?.draws || 0, losses = st?.losses || 0;
  const kills = st?.kills ?? history.reduce((a, x) => a + (x.seat.kills || 0), 0);
  const deaths = st?.deaths ?? 0, faults = st?.faults || 0;
  return {
    elo: st?.elo ?? null, played, wins, draws, losses, kills, deaths, faults,
    provisional: Boolean(st?.provisional), placementGames: st?.placementGames || 12,
    winRate: played ? wins / played : 0,
    kpm: played ? kills / played : 0,
    surv: played ? Math.max(0, Math.min(1, 1 - deaths / (played * lives))) : 0,
    ptsAvg: history.length ? history.reduce((a, x) => a + (x.seat.points || 0), 0) / history.length : (played ? (kills / played) * 3.5 : 0),
    faultRate: played ? Math.min(1, faults / played) : 0,
    matches: history,
  };
}

// 占位的双人成绩：和四人分大致相关，再加一点按 id 固定的起伏
function placeholderDuel(id, brawl) {
  const r = (k) => rand01(id, k);
  const base = brawl.elo ?? 1800;
  const elo = Math.round(1500 + (base - 1500) * 0.82 + (r(1) - 0.5) * 260);
  const played = 36 + Math.floor(r(2) * 70);
  const winRate = Math.max(0.04, Math.min(0.94, 0.5 + (elo - 1900) / 1100 + (r(3) - 0.5) * 0.12));
  const wins = Math.round(played * winRate), draws = Math.floor(played * 0.04 * r(4)), losses = Math.max(0, played - wins - draws);
  const kills = Math.round(played * (0.6 + winRate * 2.2)), deaths = Math.round(played * (2.4 - winRate * 2));
  return {
    elo, played, wins, draws, losses, kills, deaths, faults: Math.floor(r(5) * 3),
    provisional: false, placementGames: 12, placeholder: true,
  };
}

function indexBy(list) {
  const m = new Map();
  for (const s of list || []) { m.set(String(s.id || '').toLowerCase(), s); m.set(String(s.name || '').toLowerCase(), s); }
  return m;
}
function historyMap(matchList) {
  const map = new Map();
  for (const m of matchList) for (const s of m.seats || []) {
    for (const key of new Set([s.id, s.name].filter(Boolean).map((k) => String(k).toLowerCase()))) {
      if (!map.has(key)) map.set(key, []);
      map.get(key).push({match: m, seat: s});
    }
  }
  return map;
}
const byTime = (a, b) => String(b.match.at || '').localeCompare(String(a.match.at || ''));

// 雷达五根轴：每个模式各算一份，按这个模式里有成绩的模型的极值归一
export const AXES = [
  {name: '胜率', desc: '赢下的场次占比', get: (m) => m.winRate, short: (v) => `${Math.round(v * 100)}%`},
  {name: '火力', desc: '场均击杀', get: (m) => m.kpm, short: (v) => v.toFixed(1)},
  {name: '生存', desc: '命平均留下多少', get: (m) => m.surv, short: (v) => `${Math.round(v * 100)}%`},
  {name: '得分', desc: '场均得分', get: (m) => m.ptsAvg, short: (v) => v.toFixed(1)},
  {name: '稳定', desc: '少出错（报错、超时）', get: (m) => 1 - m.faultRate, short: (v) => `${Math.round(v * 100)}%`},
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

// 三个榜：每个榜的分数和名次（只排有成绩的）
export const BOARD_SCORE = {
  total: (b) => b.total.score,
  duel: (b) => b.duel.elo,
  brawl: (b) => b.brawl.elo,
};
const playedIn = (b, board) => (board === 'total' ? b.total.played : b[board].played) > 0;
function rankBoards(list) {
  for (const board of Object.keys(BOARD_SCORE)) {
    const on = list.filter((b) => playedIn(b, board) && BOARD_SCORE[board](b) != null);
    on.sort((a, b) => BOARD_SCORE[board](b) - BOARD_SCORE[board](a));
    list.forEach((b) => { b.rank = b.rank || {}; b.rank[board] = null; });
    on.forEach((b, i) => { b.rank[board] = i + 1; });
  }
}

// 单例缓存：同一页面生命周期内，brawl/duel 对局列表最多只拉一次，和大厅预览共用
const matchesCache = {brawl: null, duel: null};
export function getCachedMatches(mode = 'brawl') {
  if (!matchesCache[mode]) {
    matchesCache[mode] = getJson(`/api/tanks/${mode}/matches?limit=500`).catch(() => ({matches: []}));
  }
  return matchesCache[mode];
}

export async function loadTankData() {
  // 首屏只等轻量的 state（~74 KB）和本地镜像 roster（~6 KB），不被历史对局阻塞
  const [brawlState, roster, duelState] = await Promise.allSettled([
    getJson('/api/tanks/brawl/state'),
    getJson('/tanks/local/roster.json'),
    getJson('/api/tanks/duel/state'),
  ]).then((rs) => rs.map((r) => (r.status === 'fulfilled' ? r.value : null)));

  const localList = Array.isArray(roster?.entries) ? roster.entries : [];
  const localById = new Map(localList.map((e) => [String(e.id).toLowerCase(), e]));
  const liveList = Array.isArray(brawlState?.roster) ? brawlState.roster : [];
  // 优先用中心服在线 roster（含 22 个旧款 + Season-1 实名新选手），用本地 roster 补全 reasoningEffort 与本地可玩标记
  const merged = [];
  const seen = new Set();
  for (const e of [...liveList, ...localList]) {
    const k = String(e.id || '').toLowerCase();
    if (!k || seen.has(k)) continue;
    seen.add(k);
    const loc = localById.get(k);
    merged.push({
      ...(loc || {}),
      ...e,
      id: e.id || loc?.id,
      name: e.name || loc?.name || e.id,
      model: (e.model && !/^v\d+\./i.test(e.model) && !/contestant/i.test(e.model))
        ? e.model
        : (loc?.model || e.name || e.id),
      effort: e.effort || loc?.reasoningEffort || loc?.effort || '',
      localPlayable: Boolean(loc),
    });
  }
  const entries = merged;
  const bStand = indexBy(brawlState?.standings), dStand = indexBy(duelState?.standings);
  const duelIsPlaceholder = !duelState;
  const find = (map, e) => map.get(String(e.id).toLowerCase()) || map.get(String(e.name || '').toLowerCase());

  const list = entries.map((e) => {
    const model = e.model || e.name || e.id;
    const brawl = modeStats(find(bStand, e), [], 3);
    const duelSt = duelIsPlaceholder ? placeholderDuel(e.id, brawl) : find(dStand, e);
    const duel = {...modeStats(duelSt, [], 3), placeholder: duelIsPlaceholder};
    const played = duel.played + brawl.played;
    const score = played
      ? Math.round(((duel.elo ?? 0) * duel.played + (brawl.elo ?? 0) * brawl.played) / played) : null;
    const total = {
      score, played, wins: duel.wins + brawl.wins,
      winRate: played ? (duel.wins + brawl.wins) / played : 0,
      matches: [],
    };
    return {id: e.id, name: e.name || e.id, model, effort: cleanEffort(e.effort || e.reasoningEffort), logo: logoOf(model), localPlayable: e.localPlayable !== false, duel, brawl, total};
  });

  const estBrawl = Math.round((brawlState?.standings || []).reduce((a, s) => a + (s.played || 0), 0) / 4);
  const estDuel = duelIsPlaceholder ? 0 : Math.round((duelState?.standings || []).reduce((a, s) => a + (s.played || 0), 0) / 2);
  const league = {duel: radarFor(list, 'duel'), brawl: radarFor(list, 'brawl')};
  rankBoards(list);
  return {
    bots: list, league, duelIsPlaceholder,
    matchesLoaded: false,
    raw: {brawlState, duelState},
    rules: {brawl: brawlState?.rules || null, duel: duelState?.rules || null},
    counts: {brawl: estBrawl, duel: estDuel},
    latest: {brawl: null, duel: null},
  };
}

// 后台补齐历史对局与真实场均得分（不阻塞首屏，且只拉一次）
export async function hydrateTankMatches(D) {
  if (!D || D.matchesLoaded) return D;
  const [brawlMatches, duelMatches] = await Promise.all([
    getCachedMatches('brawl'),
    D.duelIsPlaceholder ? Promise.resolve(null) : getCachedMatches('duel'),
  ]);
  const bList = brawlMatches?.matches || [], dList = duelMatches?.matches || [];
  const bHist = historyMap(bList), dHist = historyMap(dList);
  const find = (map, b) => map.get(String(b.id).toLowerCase()) || map.get(String(b.name || '').toLowerCase());
  const tag = (h, mode) => (h || []).slice().sort(byTime).map((x) => ({...x, mode}));

  for (const b of D.bots) {
    const bh = tag(find(bHist, b), 'brawl');
    const dh = tag(find(dHist, b), 'duel');
    b.brawl.matches = bh;
    if (bh.length) b.brawl.ptsAvg = bh.reduce((a, x) => a + (x.seat.points || 0), 0) / bh.length;
    b.duel.matches = dh;
    if (dh.length) b.duel.ptsAvg = dh.reduce((a, x) => a + (x.seat.points || 0), 0) / dh.length;
    b.total.matches = dh.length ? [...dh, ...bh].sort(byTime) : bh;
  }

  D.league.brawl = radarFor(D.bots, 'brawl');
  if (!D.duelIsPlaceholder) D.league.duel = radarFor(D.bots, 'duel');
  D.counts.brawl = brawlMatches?.total ?? (bList.length || D.counts.brawl);
  if (!D.duelIsPlaceholder) D.counts.duel = duelMatches?.total ?? (dList.length || D.counts.duel);
  D.latest.brawl = bList.find((m) => m.playable) || null;
  D.latest.duel = dList.find((m) => m.playable) || null;
  D.matchesLoaded = true;
  return D;
}
