'use strict';
// The two-level game router: `/api/games`, `/api/tanks/brawl/*`, `/api/generals/:mode/*`.
//
// The site is organised as game → mode, so the API is too. Two rules shape the
// design here:
//
//   1. The old flat endpoints (`/api/elo`, `/api/ffa`, `/api/state`) must keep
//      working - the ladder page and the four-seat page are built on them.
//      The generals routes below are aliases onto those same implementations,
//      not a second scoring path.
//   2. A game with no engine reports available:false and explains itself. It
//      must not return zeroes, because "0 matches" reads as "nobody entered"
//      when the truth may be "this cannot run yet".

const path = require('node:path');
const fs = require('node:fs');

const ROOT = path.join(__dirname, '..');

// The catalogue drives both the portal page and the generals aliases.
const CATALOGUE = [
  {
    id: 'generals',
    name: '将军棋',
    blurb: '回合制领地争夺',
    href: '/ladder/',
    modes: [
      {id: 'standard', name: '1v1 原版', rules: 'cricket-arena/duel-standard-2.0.1',
        endpoint: '/api/elo?rules=standard'},
      {id: 'ffa', name: '四人混战', rules: 'cricket-arena/ffa-standard-1.0.0',
        endpoint: '/api/ffa'},
      {id: 'supply', name: '断粮', rules: 'cricket-arena/duel-supply-2.0.1',
        endpoint: '/api/elo?rules=supply'},
    ],
  },
  {
    id: 'tanks',
    name: '坦克大战',
    blurb: '四人同场实时对抗',
    href: '/tanks/',
    modes: [
      {id: 'brawl', name: '四人同场', rules: 'cricket-arena/tanks-brawl-2.6.0',
        endpoint: '/api/tanks/brawl/state'},
    ],
  },
  {
    id: 'maze',
    name: '迷宫坦克',
    blurb: '物理弹道，反弹击杀',
    href: '/maze/',
    modes: [
      {id: 'duel', name: '1v1 对决', rules: 'cricket-arena/maze-tanks-1.1.0/duel',
        endpoint: '/api/maze/duel/state'},
      {id: 'ffa', name: '四人乱斗', rules: 'cricket-arena/maze-tanks-1.1.0/ffa',
        endpoint: '/api/maze/ffa/state'},
    ],
  },
];

// A game is available when its engine is actually on disk. Checking the file
// rather than a flag means this fixes itself the moment an engine lands.
function engineReady(gameId) {
  if (gameId === 'generals') {
    return fs.existsSync(path.join(ROOT, 'starter-standard', 'training', 'core', 'standard.js'));
  }
  if (gameId === 'maze') {
    return fs.existsSync(path.join(ROOT, 'games', 'maze-tanks', 'engine', 'engine.js'));
  }
  if (gameId === 'tanks') {
    return fs.existsSync(path.join(ROOT, 'games', 'tanks', 'engine', 'core', 'brawl.js'));
  }
  return false;
}

function tally(matches, game) {
  const rules = game.modes.map((m) => m.rules);
  const mine = (matches || []).filter((m) => {
    const r = String(m.rules || '');
    if (rules.some((x) => r.includes(x))) return true;
    // 兼容旧记录时不能用 "cricket-arena" 当将军棋的特征串：坦克的规则也
    // 叫 cricket-arena/tanks-brawl-2.6.0，这样写会把坦克局算进将军棋。
    // 用更窄的记号：将军棋的三个变体都带 duel- 或 ffa-。
    if (game.id === 'generals') return /\b(duel|ffa)-/.test(r);
    return r.includes('tanks-brawl') || r.includes('tank/brawl');
  });
  const names = new Set();
  for (const m of mine) {
    for (const seat of m.seats || []) if (seat && seat.name) names.add(seat.name);
  }
  return {matches: mine.length, entrants: names.size};
}

// ---------------------------------------------------------------- tank helpers

function loadTankModule() {
  // Required lazily so the platform still boots when the tank engine is absent.
  const file = path.join(ROOT, 'games', 'tanks', 'match.cjs');
  if (!fs.existsSync(file)) return null;
  try {
    return require(file);
  } catch (error) {
    console.error('tank module failed to load:', error.message);
    return null;
  }
}

// ---------------------------------------------------------------- mount

let tankAutoSeedPromise = null;

function mountGamesApi({
  json, res, url, store, req,
  computeElo, ffaStandings, loadRoster, readBody, mazeStats,
} = {}) {
  const p = url.pathname;

  // ---- GET /api/games -----------------------------------------------------
  if (p === '/api/games') {
    const build = () => {
      const matches = Array.isArray(store?.matches) ? store.matches : [];

      // 每个模式自己的局数与人数。可按规则串精确筛：一局四人混战的 rules 是
      // cricket-arena/ffa-standard-1.0.0，双人原版是 duel-standard-2.0.1，
      // 断粮是 duel-supply-2.0.1，互不为子串（这里不用 includes 那种模糊
      // 匹配，"standard" 是 "ffa-standard" 的子串，会算错）。
      const modeTally = (rules) => {
        const mine = matches.filter((m) => String(m.rules || '') === rules);
        const names = new Set();
        for (const m of mine) for (const seat of m.seats || []) if (seat && seat.name) names.add(seat.name);
        return {played: mine.length, entrants: names.size};
      };

      const games = CATALOGUE.map((game) => {
        const available = engineReady(game.id);
        // 迷宫坦克有自己的存储（回放只存动作），数字从它的平台层取。
        if (game.id === 'maze') {
          const st = available && typeof mazeStats === 'function' ? mazeStats() : null;
          return {
            id: game.id, name: game.name, blurb: game.blurb, href: game.href, available: Boolean(st),
            modes: game.modes.map((m) => ({id: m.id, name: m.name, rules: m.rules,
              played: st ? st.modes[m.id].played : 0, entrants: st ? st.modes[m.id].entrants : 0})),
            matches: st ? st.matches : 0,
            entrants: st ? st.entrants : 0,
          };
        }
        const {matches: played, entrants} = available
          ? tally(matches, game)
          : {matches: 0, entrants: 0};
        return {
          id: game.id,
          name: game.name,
          blurb: game.blurb,
          href: game.href,
          available,
          // 两级导航的第二级：每个模式的局数与人数。将军棋页面靠这两个数字
          // 告诉人三个变体各自现在有多少数据，而不是三个空卡。
          modes: game.modes.map((m) => {
            const t = available ? modeTally(m.rules) : {played: 0, entrants: 0};
            return {id: m.id, name: m.name, rules: m.rules, played: t.played, entrants: t.entrants};
          }),
          matches: played,
          entrants,
        };
      });
      const live = games.filter((g) => g.available);
      return {
        games,
        totalMatches: live.reduce((n, g) => n + g.matches, 0),
        totalEntrants: live.reduce((n, g) => n + g.entrants, 0),
        updated: new Date().toISOString(),
      };
    };
    const body = store && typeof store.cachedResponse === 'function'
      ? store.cachedResponse('games-overview', build, {version: 'ttl-' + Math.floor(Date.now() / 1000)})
      : build();
    json(res, 200, body);
    return true;
  }


  // ---- GET /api/generals/:mode/state -------------------------------------
  // Aliases onto the existing implementations so there is exactly one place
  // that computes a general's rating.
  //
  // 规则串必须精确匹配，不能用 includes。这里"standard"是"ffa-standard"
  // 的子串，用 includes 的话 /api/generals/standard/state 会把四人混战的
  // 对局也捞进来（它们每条都会匹配上 standard），然后 computeElo 又把
  // 四席的记录整条跳过 —— 结果是「6 场已记录，0 位选手」。这个 bug 真的
  // 出现过，所以改成「取规则串里最后一段的第二个字段」。
  const generals = /^\/api\/generals\/(standard|supply|ffa)\/state$/.exec(p);
  if (generals && (req?.method || 'GET') === 'GET') {
    const mode = generals[1];
    const build = () => {
      const matches = Array.isArray(store?.matches) ? store.matches : [];
      if (mode === 'ffa') {
        const ffaOnly = matches.filter((m) => /ffa/.test(String(m.rules || '')));
        const standings = typeof ffaStandings === 'function' ? ffaStandings(ffaOnly) : [];
        return {
          game: 'generals', mode, standings,
          note: `共 ${standings.length} 位选手 · ${ffaOnly.filter((m) => m.rated !== false).length} 场已记录`,
        };
      }
      // duel 规则形如 cricket-arena/duel-standard-2.0.1 与
      // cricket-arena/duel-supply-2.0.1，只看 /duel-<variant>- 这一段。
      const list = matches.filter((m) => m.rated !== false
        && Array.isArray(m.seats) && m.seats.length === 2
        && new RegExp('duel-' + mode + '-').test(String(m.rules || '')));
      const standings = typeof computeElo === 'function' ? computeElo(list) : [];
      return {
        game: 'generals', mode, standings,
        note: `共 ${standings.length} 位选手 · ${list.length} 场已记录`,
      };
    };
    const body = store && typeof store.cachedResponse === 'function'
      ? store.cachedResponse('generals-state:' + mode, build)
      : build();
    json(res, 200, body);
    return true;
  }

  // ---- /api/tanks/brawl/* -------------------------------------------------
  if (p === '/api/tanks/brawl/state' || p === '/api/tanks/brawl/replay'
      || p === '/api/tanks/brawl/matches' || p === '/api/tanks/brawl/manifest'
      || p === '/api/tanks/brawl/match' || p === '/api/tanks/brawl/roster'
      || p === '/api/tanks/brawl/bot-source') {
    const tanks = loadTankModule();
    if (!tanks) {
      json(res, 503, {
        ok: false,
        error: '坦克引擎尚未接入。把引擎放到 games/tanks/engine/ 之后此接口会自动可用。',
      });
      return true;
    }

    // 引擎来源与哈希。
    //
    // 页面在参赛指南里要如实写出「哪几份改过」。上一代项目在登记之后自己
    // 扩展了可选地图与出生点，所以 11 份里有 2 份与登记不符，这件事必须
    // 能查到，而不是被当成「全部逐字节一致」含糊过去。
    if (p === '/api/tanks/brawl/manifest') {
      const file = path.join(ROOT, 'games', 'tanks', 'provenance.json');
      if (!fs.existsSync(file)) {
        json(res, 404, {ok: false, error: '没有登记文件'});
        return true;
      }
      try {
        json(res, 200, JSON.parse(fs.readFileSync(file, 'utf8')));
      } catch (error) {
        json(res, 500, {ok: false, error: String(error.message)});
      }
      return true;
    }

    if (p === '/api/tanks/brawl/state') {
      const build = () => {
        const list = (store.matches || []).filter(tanks.isTankMatch);
        const standings = tanks.tankStandings(list);
        const roster = tanks.loadTankRoster();
        return {
          game: 'tanks', mode: 'brawl',
          rules: tanks.RULES,
          standings,
          // 榜单为空时把可用选手报出来，页面才能说清楚「为什么是空的」，
          // 而不是给一个没有解释的空表格。
          roster: roster.map((b) => ({
            id: b.id, name: b.name, model: b.model || '',
            effort: b.effort || '', sha256: String(b.sha256 || '').slice(0, 16),
          })),
          note: standings.length
            ? `${standings.length} 位选手 · ${list.filter((m) => m.rated !== false).length} 场已记录`
            : `还没有记录的对局。选手库里有 ${roster.length} 份坦克稿，`
              + '用 POST /api/tanks/brawl/match 现场打一局。',
          limits: {
            actionMs: tanks.ACTION_TIMEOUT_MS,
            matchMs: tanks.MATCH_TIMEOUT_MS,
            memoryMb: tanks.OLD_GEN_MB,
          },
        };
      };
      json(res, 200, store && typeof store.cachedResponse === 'function'
        ? store.cachedResponse('tank-brawl-state', build)
        : build());
      return true;
    }

    if (p === '/api/tanks/brawl/roster') {
      const roster = tanks.loadTankRoster();
      json(res, 200, {
        bots: roster.map((b) => ({id: b.id, name: b.name, model: b.model || ''})),
      });
      return true;
    }

    if (p === '/api/tanks/brawl/bot-source') {
      const want = url.searchParams.get('id') || '';
      const b = tanks.loadTankRoster().find((x) => x.id === want || x.name === want);
      if (!b) {
        json(res, 404, {ok: false, error: '没有这个选手'});
        return true;
      }
      json(res, 200, {
        ok: true,
        id: b.id,
        name: b.name,
        model: b.model || b.name,
        sha256: b.sha256,
        source: b.code,
      });
      return true;
    }

    if (p === '/api/tanks/brawl/matches') {
      // 回放列表。支持 ?limit=N（默认 500，上限 2000）与 ?bot=<id|name> 过滤，
      // 避免全量 5000+ 局一次回传数 MB JSON。
      let mine = (store.matches || []).filter(tanks.isTankMatch);
      const botParam = (url.searchParams.get('bot') || '').trim();
      if (botParam) {
        const roster = tanks.loadTankRoster();
        const found = roster.find((x) => x.id === botParam || x.name === botParam);
        const matchKeys = new Set([botParam]);
        if (found) {
          matchKeys.add(found.id);
          matchKeys.add(found.name);
        }
        mine = mine.filter((m) => (m.seats || []).some((s) => matchKeys.has(s.name) || matchKeys.has(s.id)));
      }
      const total = mine.length;
      const rawLimit = url.searchParams.get('limit');
      const parsedLimit = rawLimit == null || rawLimit === '' ? 500 : Number(rawLimit);
      const limit = Number.isFinite(parsedLimit) && parsedLimit > 0
        ? Math.min(2000, Math.max(1, Math.floor(parsedLimit)))
        : 500;
      const page = mine.slice(0, limit);
      json(res, 200, {
        ok: true,
        total,
        matches: page.map((m) => ({
          id: m.id,
          at: m.at,
          title: m.title || (m.seats || []).map((s) => s.name).join(' / '),
          result: m.result,
          mapId: m.mapId,
          seed: m.seed,
          ticks: m.ticks,
          elapsedMs: m.elapsedMs,
          rated: m.rated !== false,
          // playable 让页面能区分「点开有东西看」与「帧已回收」。
          playable: Boolean(m.hasReplay || (Array.isArray(m.frames) && m.frames.length)),
          seats: (m.seats || []).map((s) => ({
            name: s.name, side: s.side, rank: s.rank,
            points: s.points, kills: s.kills, status: s.status,
          })),
        })),
      });
      return true;
    }

    if (p === '/api/tanks/brawl/replay') {
      const id = url.searchParams.get('id');
      const mine = (store.matches || []).filter(tanks.isTankMatch);
      const playable = mine.filter((m) => m.hasReplay || (Array.isArray(m.frames) && m.frames.length));
      const sendReplay = (match) => {
        if (!match || !Array.isArray(match.frames) || !match.frames.length) {
          json(res, 200, {
            ...(match || {}),
            frames: [],
            ok: false,
            error: match ? '这一局的回放文件已被回收，只剩摘要' : (mine.length ? '找不到这一局回放' : '还没有记录的对局'),
          });
          return;
        }
        // 坦克的一帧是完整快照，不是将军棋那种 cells 数组，所以尺寸和
        // 回合号都要显式给出来，前端不该自己去数 map.length。
        const first = match.frames[0];
        json(res, 200, {
          ok: true,
          id: match.id,
          at: match.at,
          width: first.map ? first.map[0].length : 0,
          height: first.map ? first.map.length : 0,
          rules: match.rules,
          title: match.title || (match.seats || []).map((s) => s.name).join(' / '),
          result: match.result,
          mapId: match.mapId,
          seed: match.seed,
          ticks: match.ticks,
          elapsedMs: match.elapsedMs,
          sampled: Boolean(match.sampled),
          stride: match.stride || 1,
          seats: match.seats || [],
          events: match.events || [],
          frames: tanks.expandFrames(match.frames),
        });
      };

      let match = null;
      if (id) {
        const summary = mine.find((m) => m.id === id);
        match = summary ? store.loadReplay(id) : null;
      } else {
        match = playable[0] ? store.loadReplay(playable[0].id) : null;
      }
      if (!id && !match) {
        return (async () => {
          try {
            if (!tankAutoSeedPromise) {
              tankAutoSeedPromise = (async () => {
                const roster = tanks.loadTankRoster();
                if (roster.length < 4) return null;
                const seats = roster.slice(0, 4);
                const fresh = await tanks.playBrawl({seats, seed: 42, mapId: 'crossroads', maxTicks: 600});
                const newId = store.addMatch(fresh, {rated: false});
                const stored = store.match(newId);
                if (stored) {
                  stored.ticks = fresh.ticks;
                  stored.turns = fresh.ticks;
                  stored.mapId = fresh.mapId;
                  stored.elapsedMs = fresh.elapsedMs;
                  stored.msPerTurn = fresh.msPerTurn;
                  stored.sampled = fresh.sampled;
                  stored.stride = fresh.stride;
                  stored.winner = fresh.winner;
                  stored.faults = fresh.faults;
                  stored.title = fresh.title;
                  try {
                    if (typeof store.markMatchDirty === 'function') store.markMatchDirty(newId);
                    else store.save('matches', 'matches.json');
                  } catch {}
                }
                return (typeof store.loadReplay === 'function' ? store.loadReplay(newId) : null) || fresh;
              })().finally(() => { tankAutoSeedPromise = null; });
            }
            match = await tankAutoSeedPromise;
          } catch {}
          if (!match || !Array.isArray(match.frames) || !match.frames.length) {
            json(res, 200, {
              ok: false, frames: [],
              error: mine.length ? '历史对局回放文件已回收，点击「现场打一局」即可生成新回放' : '还没有记录的对局',
            });
            return true;
          }
          sendReplay(match);
          return true;
        })();
      }
      sendReplay(match);
      return true;
    }


    // POST /api/tanks/brawl/match
    if ((req?.method || 'GET') !== 'POST') {
      json(res, 405, {ok: false, error: '需要 POST'});
      return true;
    }
    return (async () => {
      let body = {};
      try {
        body = JSON.parse(await readBody(req, 1 << 20) || '{}');
      } catch {
        json(res, 400, {ok: false, error: '请求体不是合法 JSON'});
        return true;
      }
      const roster = tanks.loadTankRoster();
      const pick = (id, used) => {
        if (id) {
          const found = roster.find((b) => b.id === id);
          if (found) return found;
        }
        // 随机填位，但要避开已经选过的：引擎会拒绝同一选手重复入场，
        // 而「现场打一局」按钮不带 seats，四席全从这里抽。
        const free = roster.filter((b) => !used.has(b.id));
        const pool = free.length ? free : roster;
        return pool[Math.floor(Math.random() * pool.length)];
      };

      let seats;
      if (Array.isArray(body.seats) && body.seats.length === 4) {
        seats = body.seats.map((id) => pick(id, new Set()));
      } else {
        const used = new Set();
        seats = [];
        for (let i = 0; i < 4; i++) {
          const seat = pick(null, used);
          if (seat) used.add(seat.id);
          seats.push(seat);
        }
      }
      if (seats.some((s) => !s)) {
        json(res, 503, {ok: false, error: '坦克选手库为空'});
        return true;
      }
      const match = await tanks.playBrawl({
        seats,
        seed: Number.isInteger(body.seed) ? body.seed : 2,
        mapId: typeof body.mapId === 'string' ? body.mapId : undefined,
        maxTicks: Number.isInteger(body.maxTicks) ? body.maxTicks : 600,
      });
      const id = store.addMatch(match, {rated: body.rated !== false});
      // store.addMatch 把 turns 记成 frames.length - 1，坦克抽样后那个数
      // 没有意义，所以把真实拍数与地图补回去再落盘。
      const stored = store.match(id);
      if (stored) {
        stored.ticks = match.ticks;
        stored.turns = match.ticks;
        stored.mapId = match.mapId;
        stored.elapsedMs = match.elapsedMs;
        stored.msPerTick = match.msPerTick;
        stored.sampled = match.sampled;
        stored.stride = match.stride;
        stored.winner = match.winner;
        stored.faults = match.faults;
        stored.title = match.title;
        // 事件保留在 gzip 回放里，不写回 matches.ndjson 摘要。
        try {
          if (typeof store.markMatchDirty === 'function') store.markMatchDirty(id);
          else store.save('matches', 'matches.json');
        } catch {}
      }
      const first = match.frames[0];
      json(res, 200, {
        ok: true,
        id,
        width: first.map ? first.map[0].length : 0,
        height: first.map ? first.map.length : 0,
        rules: match.rules,
        title: match.title,
        result: match.result,
        mapId: match.mapId,
        seed: match.seed,
        ticks: match.ticks,
        elapsedMs: match.elapsedMs,
        sampled: match.sampled,
        stride: match.stride,
        seats: match.seats,
        faults: match.faults,
        events: match.events.slice(0, 60),
        frames: tanks.expandFrames(match.frames),
      });
      return true;
    })();
  }

  return false;
}

module.exports = {mountGamesApi, CATALOGUE, engineReady, tally};
