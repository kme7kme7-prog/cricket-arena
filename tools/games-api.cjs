'use strict';
// 多游戏平台的游戏注册表与分层路由。
//
// 为什么单独一个文件：tools/arena.cjs 已经被多个 worker 改过，那边每一行
// 都是别人的上下文。这里把「游戏 → 模式」的两级结构、坦克的调度与榜单、
// 以及 /api/games 全部收进来，arena.cjs 里只加一句 mount。
//
// 路由分层（老端点全部保留为别名，一个都没删）：
//
//   GET  /api/games                      所有游戏及各自模式
//   GET  /api/tanks/brawl/state          坦克榜单
//   POST /api/tanks/brawl/match          现场打一局
//   GET  /api/tanks/brawl/replay?id=     回放
//   GET  /api/generals/:mode/state       将军棋三变体（别名到既有实现）
//   GET  /api/generals/:mode/replay      同上
//
// 别名不是重写：/api/generals/standard/state 内部直接读 store.matches 走
// 同一套 computeElo，/api/generals/ffa/state 复用 ffa-arena 的 ffaStandings。
// 这样两个入口永远同源，不会因为「新路径忘记同步」而给出两个分数。

const path = require('node:path');
const fs = require('node:fs');

const ROOT = path.join(__dirname, '..');
const TANKS_DIR = path.join(ROOT, 'games', 'tanks');

// 坦克调度器是 CJS，直接 require。require 失败（比如引擎文件缺失）不应该
// 让整个竞技场起不来，所以包一层：坦克相关的端点会报明确的错，将军棋
// 的三个页面照常工作。
let tanks = null;
let tanksError = null;
try {
  tanks = require(path.join(TANKS_DIR, 'match.cjs'));
} catch (error) {
  tanksError = String((error && error.message) || error);
}

// ---------------------------------------------------------------- registry
//
// 游戏的元信息写在这里而不是散在路由里，因为首页、/api/games 和每个游戏
// 自己的页面都要用同一份描述。加第三个游戏时只在这里加一条。
const GAMES = [
  {
    id: 'tanks',
    name: '坦克大战',
    subtitle: '四人同时、弹道与走位',
    summary: '四辆坦克同场，600 拍内抢补给、躲炮弹、争夺安全区。每拍四个 bot 各决策一次。',
    href: '/tanks/',
    accent: 'accent',
    modes: [
      {id: 'brawl', name: '四人坦克', summary: '唯一的坦克模式：四人同时混战。', players: 4, href: '/tanks/'},
    ],
  },
  {
    id: 'generals',
    name: '将军棋',
    subtitle: '回合制、领地扩张',
    summary: '两个或四个 bot 在棋盘上争地、分兵、夺城。三个变体，各自独立排名。',
    href: '/generals/',
    accent: 'green',
    modes: [
      {id: 'standard', name: '1v1 原版', summary: '两人对局，夺取对方主城即胜。', players: 2, href: '/generals/standard/'},
      {id: 'ffa', name: '四人混战', summary: '四席各有自己的视野，山与城在雾中保留静态提示。', players: 4, href: '/generals/ffa/'},
      {id: 'supply', name: '断粮', summary: '领土与己方主城连通时才产兵。', players: 2, href: '/generals/supply/'},
    ],
  },
];

const findGame = (id) => GAMES.find((g) => g.id === id) || null;
const findMode = (gameId, modeId) => {
  const g = findGame(gameId);
  if (!g) return null;
  const m = g.modes.find((x) => x.id === modeId);
  return m ? {game: g, mode: m} : null;
};

// ---------------------------------------------------------------- tanks api

function tankMatches(store) {
  if (!tanks) return [];
  return (store.matches || []).filter((m) => tanks.isTankMatch(m));
}

function tankReplayBody(m) {
  const frame = m.frames[0];
  return {
    width: frame && frame.map ? frame.map[0].length : 0,
    height: frame && frame.map ? frame.map.length : 0,
    rules: m.rules,
    title: m.title || (m.seats || []).map((s) => s.name).join(' / '),
    result: m.result,
    seed: m.seed,
    mapId: m.mapId,
    ticks: m.ticks,
    elapsedMs: m.elapsedMs,
    sampled: Boolean(m.sampled),
    stride: m.stride || 1,
    // 四席的最终战绩（名次、分数、击杀、故障）比帧更重要：观赛页要在
    // 播放之前就告诉人这一局谁赢了、赢在哪。
    seats: m.seats,
    // 帧格式与将军棋不同：坦克一帧是完整快照（地图 + 四辆车 + 子弹 +
    // 安全区），不是 324 个格子。前端的坦克展示器按 tick 播放。
    frames: m.frames,
  };
}

// 主入口。返回 true 表示这条路径归这里处理，false 表示不是。
// 之所以要 async：坦克的一局是同步打完再返回的（几百毫秒到两秒），
// 而读请求体要用 await readBody。arena.cjs 那边已经 await 了本函数。
async function mountGamesApi({json, res, url, store, req, computeElo, ffaStandings, readBody}) {
  const p = url.pathname;
  const method = (req && req.method) ? req.method : 'GET';

  // ---- 注册表 ------------------------------------------------------------
  if (p === '/api/games') {
    // 榜单条数写进注册表：首页要显示「这个游戏有多少人、打了多少场」，
    // 不该由前端自己去打四个端点再拼起来。
    const tankList = tankMatches(store);
    const tankBoard = tanks ? tanks.tankStandings(tankList) : [];
    const ffaList = (store.matches || []).filter((m) => typeof m.rules === 'string' && m.rules.includes('ffa'));
    const ffaBoard = ffaStandings ? ffaStandings(ffaList) : [];
    const duelRated = (store.matches || []).filter(
      (m) => m.rated !== false && Array.isArray(m.seats) && m.seats.length === 2,
    );
    const duelBoard = computeElo ? computeElo(duelRated) : [];

    const stats = {
      tanks: {players: tankBoard.length, matches: tankList.filter((m) => m.rated !== false).length},
      generals: {
        ffa: {players: ffaBoard.length, matches: ffaList.filter((m) => m.rated !== false).length},
        standard: {players: duelBoard.length, matches: duelRated.length},
        supply: {players: duelBoard.length, matches: duelRated.length},
      },
    };

    return json(res, 200, {
      games: GAMES.map((g) => ({
        ...g,
        modes: g.modes.map((m) => ({
          ...m,
          players: m.players,
          entrants: (stats[g.id] && stats[g.id][m.id] && stats[g.id][m.id].players) || 0,
          played: (stats[g.id] && stats[g.id][m.id] && stats[g.id][m.id].matches) || 0,
        })),
      })),
      note: '每个游戏、每个模式独立排名。同一个模型在将军棋和坦克上的名次互不影响。',
    }), true;
  }

  // ---- 坦克 --------------------------------------------------------------
  if (p.startsWith('/api/tanks')) {
    if (!tanks) {
      return json(res, 503, {ok: false, error: '坦克引擎未加载：' + tanksError}), true;
    }

    if (p === '/api/tanks/brawl/state') {
      const list = tankMatches(store);
      const board = tanks.tankStandings(list);
      const roster = tanks.loadTankRoster();
      // 榜单为空时把可用选手报出来：页面要能说清楚「为什么是空的」，
      // 而不是显示一个空表格。
      return json(res, 200, {
        ok: true,
        game: 'tanks',
        mode: 'brawl',
        rules: tanks.RULES,
        standings: board,
        note: '共 ' + board.length + ' 位选手 · '
          + list.filter((m) => m.rated !== false).length + ' 场已记录的四人坦克局',
        roster: roster.map((b) => ({
          id: b.id, name: b.name, model: b.model, effort: b.effort, sha256: b.sha256.slice(0, 16),
        })),
        seats: tanks.SEATS,
        mapId: 'crossroads',
        limits: {
          actionMs: tanks.ACTION_TIMEOUT_MS,
          matchMs: tanks.MATCH_TIMEOUT_MS,
          memoryMb: tanks.OLD_GEN_MB,
        },
      }), true;
    }

    if (p === '/api/tanks/brawl/replay') {
      const id = url.searchParams.get('id');
      const list = tankMatches(store);
      const withFrames = list.filter((m) => Array.isArray(m.frames) && m.frames.length);
      const m = id ? list.find((x) => x.id === id) || null : withFrames[0] || null;
      if (!m) {
        const roster = tanks.loadTankRoster();
        return json(res, 200, {
          ok: false,
          width: 0, height: 0, frames: [], seats: [],
          message: list.length
            ? '已记录的坦克局帧都被回收成摘要了（只保留最近 40 局完整帧）。'
            : '坦克还没有记录的对局。选手库里有 ' + roster.length + ' 份坦克稿（'
              + roster.slice(0, 6).map((b) => b.name).join('、') + ' 等），用 POST /api/tanks/brawl/match 打一局。',
        }), true;
      }
      if (!Array.isArray(m.frames) || !m.frames.length) {
        return json(res, 200, {
          ok: false,
          width: 0, height: 0, seats: m.seats || [], frames: [],
          result: m.result,
          message: '这一局的帧已被回收，只剩摘要：' + m.result,
        }), true;
      }
      return json(res, 200, {ok: true, ...tankReplayBody(m)}), true;
    }

    if (p === '/api/tanks/brawl/match') {
      if (method !== 'POST') return json(res, 405, {ok: false, error: '需要 POST'}), true;
      let body = {};
      if (typeof readBody === 'function') {
        try {
          const raw = await readBody(req);
          body = raw && raw.length ? JSON.parse(raw.toString('utf8')) : {};
        } catch {
          return json(res, 400, {ok: false, error: '请求体必须是 JSON'}), true;
        }
      }

      const roster = tanks.loadTankRoster();
      if (roster.length < tanks.SEATS) {
        return json(res, 503, {ok: false, error: '坦克选手库不足四位（现有 ' + roster.length + ' 位）'}), true;
      }

      // 四个 id 都给就用给的；没给就按已有对局数取下一个席位排列，
      // 保证连续点击不会永远拿到同一个排列。
      const pickById = (id) => roster.find((b) => b.id === id) || null;
      let chosen;
      if (Array.isArray(body.seats) && body.seats.length === tanks.SEATS) {
        chosen = body.seats.map(pickById);
        if (chosen.some((b) => !b)) {
          return json(res, 400, {ok: false, error: '有未知的坦克选手：'
            + body.seats.filter((id, i) => !chosen[i]).join('、')}), true;
        }
      } else {
        const played = tankMatches(store).length;
        // 默认席位池先按名字排序再取前四，避免永远只有同四辆车上场。
        const pool = [...roster].sort((a, b) => a.id.localeCompare(b.id)).slice(0, tanks.SEATS);
        chosen = tanks.seatsInOrder(pool, played % 24);
      }

      const seedParam = Number.isInteger(body.seed) ? body.seed : (Number(url.searchParams.get('seed')) || 2);
      const mapId = typeof body.mapId === 'string' ? body.mapId : 'crossroads';
      const rotation = tankMatches(store).length % 24;

      // 一局 600 拍要几百毫秒到一两秒，页面点一下等得起，所以同步返回
      // 结果，不学四人将军棋那样挂异步。这也让「实测耗时」能直接读到。
      let match;
      try {
        match = await tanks.playBrawl({seats: chosen, seed: seedParam, mapId, rotation});
      } catch (error) {
        return json(res, 500, {ok: false, error: String((error && error.message) || error)}), true;
      }

      const id = recordTankMatch(store, match);
      return json(res, 200, {
        ok: true,
        id,
        ...tankReplayBody(match),
        faults: match.faults,
        events: match.events.slice(0, 60),
      }), true;
    }

    if (p === '/api/tanks/brawl/manifest') {
      const prov = readTankProvenance();
      return json(res, 200, {
        ok: true,
        rules: tanks.RULES,
        seats: tanks.SEATS,
        provenance: prov,
        roster: tanks.loadTankRoster().map((b) => ({
          id: b.id, name: b.name, model: b.model, effort: b.effort, sha256: b.sha256,
        })),
      }), true;
    }

    return json(res, 404, {ok: false, error: '未知坦克接口：' + p}), true;
  }

  // ---- 将军棋别名 --------------------------------------------------------
  //
  // 这些路径只是把老数据换个名字摆出来，不重新实现任何计分。
  //   /api/generals/standard/state → 与 /api/elo?rules=standard 同源
  //   /api/generals/supply/state   → 与 /api/elo?rules=supply   同源
  //   /api/generals/ffa/state      → 与 /api/ffa                同源
  const generals = /^\/api\/generals\/([a-z]+)(\/[a-z]+)?$/.exec(p);
  if (generals) {
    const mode = generals[1];
    const tail = generals[2] || '/state';
    if (!findMode('generals', mode)) {
      return json(res, 404, {ok: false, error: '未知将军棋模式：' + mode}), true;
    }

    if (tail === '/state') {
      if (mode === 'ffa') {
        const list = (store.matches || []).filter(
          (m) => typeof m.rules === 'string' && m.rules.includes('ffa'),
        );
        const board = ffaStandings ? ffaStandings(list) : [];
        return json(res, 200, {
          ok: true, game: 'generals', mode: 'ffa',
          standings: board,
          note: '共 ' + board.length + ' 位选手 · ' + list.filter((m) => m.rated !== false).length + ' 场四人局',
        }), true;
      }
      const rules = mode === 'supply' ? 'supply' : 'standard';
      const list = (store.matches || []).filter(
        (m) => m.rated !== false && (!rules || String(m.rules || '').includes(rules)),
      );
      const board = computeElo ? computeElo(list) : [];
      return json(res, 200, {
        ok: true, game: 'generals', mode,
        standings: board,
        note: '共 ' + board.length + ' 位选手 · ' + list.length + ' 场已记录',
      }), true;
    }

    if (tail === '/replay') {
      const id = url.searchParams.get('id');
      const m = id ? store.match(id) : null;
      if (!m) return json(res, 404, {ok: false, error: '找不到这份回放'}), true;
      if (!m.frames) return json(res, 410, {ok: false, error: '这份回放的帧已被回收'}), true;
      const side = Math.round(Math.sqrt(m.frames[0].cells.length));
      return json(res, 200, {
        ok: true,
        width: side, height: side,
        rules: m.rules, title: (m.seats || []).map((s) => s.name).join(' 对 '),
        result: m.result, seats: m.seats, frames: m.frames,
      }), true;
    }

    return json(res, 404, {ok: false, error: '未知路径：' + p}), true;
  }

  return false;
}

// store.addMatch 用 frames.length 当回合数，坦克一帧是完整快照、抽样之后
// 那个数会偏小，所以额外补上真实 tick 数与耗时。
function recordTankMatch(store, match) {
  const id = store.addMatch(match);
  const stored = store.match(id);
  if (stored) {
    stored.rules = match.rules;
    stored.mapId = match.mapId;
    stored.title = match.title;
    stored.ticks = match.ticks;
    stored.turns = match.ticks;
    stored.elapsedMs = match.elapsedMs;
    stored.msPerTick = match.msPerTick;
    stored.sampled = match.sampled;
    stored.stride = match.stride;
    stored.stopReason = match.stopReason;
    stored.winner = match.winner;
    stored.faults = match.faults;
    stored.rotation = match.rotation;
    stored.seatOrder = 'r' + match.rotation;
    try {
      store.save('matches', 'matches.json');
    } catch {}
  }
  return id;
}

function readTankProvenance() {
  try {
    return JSON.parse(fs.readFileSync(path.join(TANKS_DIR, 'provenance.json'), 'utf8'));
  } catch {
    return null;
  }
}

module.exports = {
  mountGamesApi,
  GAMES,
  findGame,
  findMode,
  tankMatches,
  recordTankMatch,
  readTankProvenance,
  tanksAvailable: () => Boolean(tanks),
  tanksError: () => tanksError,
};
