'use strict';
// 本地观赛室的天梯适配层。
//
// 老天梯页（_old-show1/tools/tank-ladder）是照着“有账号、有投稿、有远程计算队列”
// 的完整赛事后端写的：/api/state /api/versions /api/queue /api/batches /api/activate
// /api/session /api/export /api/preview /api/matches/{id}/replay。
// 蛐蛐场只有本机记录：store.matches + computeElo + loadRoster。
//
// 这一层把已有数据组装成老页面要的形状，并且对不支持的能力返回明确的中文说明。
// 不用 404：404 到了页面上就是“点了没反应”，说不清楚是没权限还是没实现。
//
// 单独成文件是为了不和 tools/arena.cjs 里的对局调度改动互相覆盖；调用方只需要
// 在 handleApi 开头加一句挂载即可。本文件不改变任何既有端点的行为。
const crypto = require('node:crypto');

const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex');

// 老页面会调的、本地没有的东西。每条都说清楚“为什么没有”和“本地怎么代替”，
// 而不是让按钮静默失败。
const UNSUPPORTED = {
  '/api/versions':
    '本地观赛室没有账号与投稿队列，此功能未启用。想加新选手，把 bot.js 放进 ' +
    'training/authoring-v3/*/workspace/entries/<名字>/，刷新后即可在观赛室约战。',
  '/api/queue':
    '本地观赛室没有远程计算队列，也没有“暂停/取消”可操作：对局是在观赛室页面里即时打完的。',
  '/api/batches':
    '本地观赛室不安排 12 场轮换赛。想多跑几场，请到观赛室逐个约战，每场都会记进天梯。',
  '/api/activate':
    '本地观赛室没有“主力作品”的概念：同一份代码的所有对局都记在同一个天梯上。',
};

// 规则长名 → 界面短名。只做展示映射，不改任何判分。
function rulesLabel(rules) {
  if (String(rules).includes('supply')) return '断粮';
  if (String(rules).includes('standard')) return '原版';
  return String(rules || '对局');
}

function orderChronological(matches) {
  return [...matches].sort((a, b) => String(a.at || '').localeCompare(String(b.at || '')));
}

// 一场对局里有哪些人能吃到分。只有两人局进天梯，四人混战不在这一层的范围内。
function ratedSeats(match) {
  if (match.rated === false) return false;
  if (!Array.isArray(match.seats) || match.seats.length !== 2) return false;
  const decided = /蓝方|红方|平/.test(String(match.result || ''));
  return decided;
}

// 每场的分数变化：对局前缀各算一次天梯，前后差值就是这一场的涨跌。
// 这样涨跌与 /api/elo 的排名永远一致，不在这一层另写一套 Elo 公式。
function matchDeltas({store, computeElo}) {
  const rated = orderChronological(store.matches.filter(ratedSeats));
  const table = (rows) => new Map(rows.map((r) => [r.name, r]));
  const deltas = new Map();
  for (let k = 0; k < rated.length; k++) {
    const before = table(computeElo(rated.slice(0, k)));
    const after = table(computeElo(rated.slice(0, k + 1)));
    const seatDelta = rated[k].seats.map((seat) => {
      const prev = before.get(seat.name);
      const next = after.get(seat.name);
      const from = prev ? prev.elo : 2000;
      return next ? next.elo - from : 0;
    });
    deltas.set(rated[k], seatDelta);
  }
  return deltas;
}

function buildRankings({store, computeElo, loadRoster, mode}) {
  let bots = [];
  try {
    bots = loadRoster();
  } catch {
    bots = [];
  }
  const byName = new Map(bots.map((b) => [b.name, b]));
  const sourceOf = (bot) =>
    bot.kind === 'entry' ? '参赛稿' : bot.kind === 'exhibition' ? '旧例赛' : '教练';

  // 与 /api/elo 一致：只看计入天梯的双人局。四人混战在 store.matches 里
  // 也是 rated，但席位是四个，进不了这里的两栏天梯，不能拿来算名次。
  //
  // mode 区分双人原版与双人断粮。两种规则是两套分，不能混在一个榜里，
  // 否则同一份稿在两个规则下的成绩会互相抵消。
  const wantRules = mode === 'supply' ? 'duel-supply' : 'duel-standard';
  return computeElo(store.matches.filter((m) =>
    m.rated !== false &&
    m.seats?.length === 2 &&
    String(m.rules || '').includes(wantRules)
  )).map((r) => {
    const bot = byName.get(r.name);
    // 老页面的字段名照旧保留，本地没有的（模型名、思考强度、击杀、得分）留空，
    // 由页面显示成“—”。宁可空着，也不要填一个看起来很像真的数字。
    return {
      id: r.id,
      name: r.name,
      model: '',
      effort: '',
      source: bot ? sourceOf(bot) : '未知来源',
      tier: bot?.tier || '',
      official: Boolean(bot),
      games: r.played,
      rating: r.elo,
      peak: r.peak,
      provisional: r.provisional,
      placementGames: r.placementGames,
      winRate: r.played ? r.wins / r.played : 0,
      avgKills: null,
      avgPoints: null,
      number: 1,
      sha: bot ? sha256(bot.code).slice(0, 16) : '',
      faults: 0,
      wins: r.wins,
      draws: r.draws,
      losses: r.losses,
      rank: r.rank,
    };
  });
}

function buildMatches({store, computeElo, mode}) {
  const deltas = matchDeltas({store, computeElo});
  const out = [];
  // 只列当前模式的对局。原版和断粮混在一起列，会让场边席播一局
  // 和你正在看的榜无关的比赛。
  const wantRules = mode === 'supply' ? 'duel-supply' : 'duel-standard';
  for (const m of store.matches) {
    if (!Array.isArray(m.seats) || m.seats.length !== 2) continue;
    if (!String(m.rules || '').includes(wantRules)) continue;
    const seatDelta = deltas.get(m) || [0, 0];
    const blueWon = /蓝方/.test(String(m.result || ''));
    const redWon = /红方/.test(String(m.result || ''));
    const rows = m.seats.map((seat, i) => {
      const win = blueWon ? i === 0 : redWon ? i === 1 : null;
      return {
        seat: i,
        rank: win === null ? 1 : win ? 1 : 2,
        name: seat.name,
        result: win === null ? '平' : win ? '胜' : '负',
        delta: Math.round(seatDelta[i] || 0),
      };
    });
    out.push({
      id: m.id,
      mapId: String(m.seed),
      seed: m.seed,
      created: m.at,
      rules: rulesLabel(m.rules),
      turns: m.turns,
      result: m.result,
      rated: m.rated !== false,
      // 只有最近 40 场保留完整帧；更早的对局仍在榜上，但点开没有东西可看，
      // 所以这里先告诉页面，让它把“回放”标成“帧已回收”而不是给个死按钮。
      playable: Boolean(m.hasReplay || (m.frames && m.frames.length)),
      rows,
    });
  }
  // 最新的在前，和 /api/state 的 matches 顺序一致。
  return out.sort((a, b) => String(b.created || '').localeCompare(String(a.created || '')));
}

function replayBody(match) {
  const cells = match.frames?.[0]?.cells?.length || 0;
  const side = Math.round(Math.sqrt(cells));
  return {
    width: side,
    height: side,
    rules: match.rules,
    title: match.seats.map((s) => s.name).join(' 对 '),
    result: match.result,
    seats: match.seats,
    seed: match.seed,
    mapId: String(match.seed),
    // 帧格式就是 /api/elo/replay 的格式，前端用同一块棋盘绘制。
    frames: match.frames,
  };
}

module.exports = function mountStateApi({json, res, url, store, computeElo, loadRoster}) {
  const p = url.pathname;
  // 只要自己那一组路径，别的路由原样返回 false 让调用方继续。
  if (!p.startsWith('/api/')) return false;

  if (Object.prototype.hasOwnProperty.call(UNSUPPORTED, p)) {
    json(res, 200, {ok: false, error: UNSUPPORTED[p]});
    return true;
  }

  if (p === '/api/state') {
    // ?mode=supply 看断粮榜，其余看原版榜。两种规则是两套分，不能混合。
    const modeParam = url.searchParams.get('mode');
    const mode = modeParam === 'supply' ? 'supply' : 'standard';
    const rankings = buildRankings({store, computeElo, loadRoster, mode});
    const matches = buildMatches({store, computeElo, mode});
    const seeds = [...new Set(matches.map((m) => m.mapId))];
    json(res, 200, {
      ok: true,
      rankings,
      matches,
      // 没有登录、没有投稿、没有远程队列：这两项永远是空的，页面也不再展示它们。
      mine: [],
      jobs: [],
      counts: {
        entries: rankings.length,
        // 本页是两人天梯，四人混战有自己的页面，不混算。
        matches: matches.length,
        total: store.matches.length,
        maps: seeds.length,
        // 口径与实力榜一致：只数真正进了天梯的两人计分局。
        rated: store.matches.filter(ratedSeats).length,
      },
      maps: seeds.map((id) => ({id, name: '种子 ' + id})),
      profile: '本地观赛室 · 蛐蛐场规则',
      // 老页面用这两个字段决定是否显示“自动排位”。本地没有调度器。
      automatic: {enabled: false},
      nodeOnline: false,
      updated: new Date().toISOString(),
    });
    return true;
  }

  if (p === '/api/session') {
    // 本地没有身份体系，但页面初始化会要一个名字来填页脚。
    json(res, 200, {ok: true, name: '本地观赛室', csrf: '', user: null});
    return true;
  }

  if (p === '/api/export') {
    const body = {
      exported: new Date().toISOString(),
      profile: '本地观赛室 · 蛐蛐场规则',
      note: '本地导出的天梯成绩：只含名次与比分，不含任何选手源代码。',
      rankings: buildRankings({store, computeElo, loadRoster}).map((r) => ({
        rank: r.rank,
        name: r.name,
        source: r.source,
        rating: r.rating,
        games: r.games,
        wins: r.wins,
        draws: r.draws,
        losses: r.losses,
        provisional: r.provisional,
        sha: r.sha,
      })),
      matches: buildMatches({store, computeElo}).slice(0, 60),
    };
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': 'attachment; filename="cricket-ladder.json"',
    });
    res.end(JSON.stringify(body, null, 2) + '\n');
    return true;
  }

  if (p === '/api/preview') {
    // 老页面在还没有任何对局时会向这里要一张“战场预览”。本地能给的只有最近一场。
    const latestSummary = store.matches.find((m) => (m.hasReplay || m.frames) && m.seats?.length === 2);
    const latest = latestSummary && typeof store.loadReplay === 'function' ? store.loadReplay(latestSummary.id) : latestSummary;
    if (!latest) {
      json(res, 200, {
        ok: false,
        error: '还没有记录的对局。到观赛室约一场，回放会出现在这里。',
        frames: [],
      });
      return true;
    }
    json(res, 200, replayBody(latest));
    return true;
  }

  const replay = /^\/api\/matches\/([^/]+)\/replay$/.exec(p);
  if (replay) {
    const id = decodeURIComponent(replay[1]);
    const m = typeof store.loadReplay === 'function' ? store.loadReplay(id) : store.match(id);
    if (!m) {
      json(res, 404, {ok: false, error: '找不到这份回放。'});
      return true;
    }
    if (!m.frames || !m.frames.length) {
      json(res, 200, {
        ok: false,
        error: '这场对局的回放文件已被回收，比分仍在天梯里。',
      });
      return true;
    }
    json(res, 200, replayBody(m));
    return true;
  }

  return false;
};
