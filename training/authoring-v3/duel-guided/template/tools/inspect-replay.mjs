import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import {fileURLToPath} from 'node:url';
import {decodeFrame, validateReplay} from '../engine/engine/replay.js';
import E from '../engine/engine/core.js';

// Official replay inspector. It reads only the frozen engine and the replay;
// no engine file is patched or duplicated here.

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIRS = [[-1, 0], [1, 0], [0, -1], [0, 1]];
const DIR_NAMES = ['上', '下', '左', '右'];

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith('--')) continue;
    const raw = argv[i].slice(2);
    if (raw.includes('=')) {
      const at = raw.indexOf('=');
      args[raw.slice(0, at)] = raw.slice(at + 1);
      continue;
    }
    if (argv[i + 1] && !argv[i + 1].startsWith('--')) args[raw] = argv[++i];
    else args[raw] = true;
  }
  return args;
}

const boolArg = value => value === true || ['1', 'true', 'yes', 'on'].includes(String(value).toLowerCase());
const intArg = (value, name) => {
  const n = Number(value);
  if (!Number.isInteger(n)) throw new Error(name + ' 必须是整数');
  return n;
};

function usage() {
  return [
    '用法:',
    '  node tools/inspect-replay.mjs --replay <path/to/game.json.gz> [--seat <0..3>] [--turn <N> | --from <A> --to <B>] [--radius <R>] [--every <N>] [--events] [--json]',
    '  node tools/inspect-replay.mjs --replay <path/to/game.json.gz> --timeline [--every <N>] [--json]',
    '  node tools/inspect-replay.mjs --entry <name> --batch <batchIdOrDir> --game <gameId> [同上]',
  ].join('\n');
}

function readJsonBytes(file) {
  const bytes = fs.readFileSync(file);
  const plain = bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b
    ? zlib.gunzipSync(bytes)
    : bytes;
  return JSON.parse(plain.toString('utf8').replace(/^\uFEFF/, ''));
}

function loadReplay(file) {
  const replay = readJsonBytes(file);
  if (!replay?.meta && replay?.frames && replay?.terminal) {
    throw new Error('这是导出包中的摘要回放，缺少完整 meta；请使用原 evaluations/**/replays/*.json.gz 完整回放');
  }
  validateReplay(replay);
  return replay;
}

function isDir(file) {
  try { return fs.statSync(file).isDirectory(); } catch { return false; }
}

function scanBatchDirs(entryDir) {
  const evaluations = path.join(entryDir, 'evaluations');
  const out = [];
  if (!isDir(evaluations)) return out;
  for (const stage of fs.readdirSync(evaluations)) {
    const stageDir = path.join(evaluations, stage);
    if (!isDir(stageDir)) continue;
    for (const candidate of fs.readdirSync(stageDir)) {
      const candidateDir = path.join(stageDir, candidate);
      if (!isDir(candidateDir)) continue;
      for (const batch of fs.readdirSync(candidateDir)) {
        const batchDir = path.join(candidateDir, batch);
        if (isDir(batchDir)) out.push({stage, candidate, batch, dir: batchDir});
      }
    }
  }
  return out;
}

function findBatchDir(entryName, batchArg) {
  const entryDir = path.join(root, 'entries', entryName);
  if (!isDir(entryDir)) throw new Error('作品目录不存在：entries/' + entryName);
  for (const candidate of [path.resolve(String(batchArg)), path.resolve(root, String(batchArg))]) {
    if (isDir(candidate)) return candidate;
  }
  const matches = scanBatchDirs(entryDir).filter(item => item.batch === batchArg);
  if (!matches.length) throw new Error('找不到批次：' + batchArg);
  if (matches.length > 1) {
    throw new Error('批次名不唯一：' + batchArg + '；请传完整目录，候选：' + matches.map(item => item.dir).join('；'));
  }
  return matches[0].dir;
}

function replayFromBatch(entryName, batchArg, gameId) {
  const batchDir = findBatchDir(entryName, batchArg);
  const reportFile = path.join(batchDir, 'report.json');
  if (fs.existsSync(reportFile)) {
    const report = readJsonBytes(reportFile);
    const item = (report.replays || []).find(row => row.id === gameId);
    if (item) {
      const file = path.join(batchDir, ...String(item.file).split('/'));
      if (fs.existsSync(file)) return file;
    }
  }
  for (const name of [gameId + '.json.gz', gameId + '.json']) {
    for (const file of [path.join(batchDir, 'replays', name), path.join(batchDir, name)]) {
      if (fs.existsSync(file)) return file;
    }
  }
  throw new Error('批次 ' + batchDir + ' 中找不到对局 ' + gameId + ' 的完整回放');
}

function resolveReplayFile(args) {
  if (args.replay) return path.resolve(String(args.replay));
  if (args.entry && args.batch && args.game) return replayFromBatch(String(args.entry), String(args.batch), String(args.game));
  throw new Error(usage());
}

function entrant(meta, seat) {
  return meta.entrants?.[seat] ?? {id: 'seat' + seat, name: meta.bots?.[seat] ?? 'seat' + seat};
}

function seatName(meta, seat) {
  const item = entrant(meta, seat);
  return item.name && item.id && item.name !== item.id ? item.id + ' ' + item.name : (item.name ?? item.id ?? '#' + seat);
}

function defaultSeat(meta) {
  const byId = (meta.entrants || []).findIndex(item => item?.id === 'current');
  return byId >= 0 ? byId : 0;
}

function statsOf(decoded, seat) {
  let land = 0, army = 0, cities = 0, generalArmy = 0, maxArmyStack = 0;
  for (let i = 0; i < decoded.owners.length; i++) {
    if (decoded.owners[i] !== seat) continue;
    land++;
    army += decoded.armies[i];
    maxArmyStack = Math.max(maxArmyStack, decoded.armies[i]);
    if (decoded.cities[i]) cities++;
    if (decoded.generals[i]) generalArmy = decoded.armies[i];
  }
  return {land, army, cities, generalArmy, maxArmyStack};
}

function allStats(decoded, n) {
  return Array.from({length: n}, (_, seat) => ({seat, ...statsOf(decoded, seat),
    eliminated: !!decoded.eliminated?.[seat]}));
}

function replayEvents(replay) {
  const events = [];
  for (const frame of replay.frames) {
    for (const event of frame.events || []) events.push({...event, t: event.t ?? event.turn});
  }
  const firstEliminated = Array(replay.meta.n).fill(null);
  replay.frames.forEach((frame, index) => {
    (frame.eliminated || []).forEach((out, seat) => {
      if (out && firstEliminated[seat] === null) firstEliminated[seat] = index;
    });
  });
  firstEliminated.forEach((turn, seat) => {
    if (turn === null) return;
    if (!events.some(event => event.target === seat && event.t === turn)) {
      events.push({type: 'eliminated', target: seat, t: turn, derived: true});
    }
  });
  return events.sort((a, b) => (a.t - b.t) || String(a.type).localeCompare(String(b.type)));
}

function eventText(replay, event) {
  const meta = replay.meta;
  const target = seatName(meta, event.target);
  if (event.type === 'capture') {
    return 't' + event.t + ' capture：#' + event.by + ' ' + seatName(meta, event.by) +
      ' 夺下 #' + event.target + ' ' + target + ' 主城（cell ' + event.cell + '）';
  }
  if (event.type === 'eliminated') return 't' + event.t + ' eliminated：#' + event.target + ' ' + target + ' 已被淘汰';
  if (event.type === 'sudden-death') return 't' + event.t + ' sudden-death：' +
    (event.phase === 'reveal-no-income' ? '全图可见并停止产兵' : '疲劳衰减开始');
  return 't' + event.t + ' ' + event.type + '：#' + event.target + ' ' + target;
}

function checkpointTurns(replay) {
  const meta = replay.meta;
  const turns = [0, 50, 100, 200, 400, 600, 800, 1200, meta.turns];
  for (const event of replayEvents(replay)) {
    if (event.type !== 'capture') continue;
    turns.push(event.t - 1, event.t, event.t + 1);
  }
  return [...new Set(turns.filter(t => Number.isInteger(t) && t >= 0 && t <= meta.turns))].sort((a, b) => a - b);
}

function checkpoints(replay) {
  return checkpointTurns(replay).map(turn => ({
    turn,
    seats: allStats(decodeFrame(replay.frames[turn], replay.meta), replay.meta.n),
  }));
}

function suddenPhase(turn) {
  if (turn >= 1400) return 'attrition';
  if (turn >= 1200) return 'reveal-no-income';
  return 'normal';
}

function suddenPhaseText(turn) {
  const phase = suddenPhase(turn);
  if (phase === 'attrition') return '1400+ 疲劳衰减期';
  if (phase === 'reveal-no-income') return '1200+ 决战期（全图可见、停止产兵）';
  return '常规期';
}

function timelineTurns(replay, every, from = 0, to = replay.meta.turns) {
  const turns = new Set([from, to]);
  const start = Math.ceil(from / every) * every;
  for (let turn = start; turn <= to; turn += every) turns.add(turn);
  for (const event of replayEvents(replay)) {
    if (!['capture', 'sudden-death'].includes(event.type)) continue;
    if (event.t >= from && event.t <= to) turns.add(event.t);
  }
  return [...turns].filter(turn => turn >= 0 && turn < replay.frames.length).sort((a, b) => a - b);
}

function buildTimeline(replay, every, from = 0, to = replay.meta.turns) {
  const events = replayEvents(replay).filter(event => event.t >= from && event.t <= to);
  return {
    every,
    from,
    to,
    phase_note: 'normal=常规期；reveal-no-income=1200+ 全图可见并停止产兵；attrition=1400+ 疲劳衰减',
    event_turns_included: 'capture 与 sudden-death 事件回合始终包含，即使它们不是 every 的整数倍',
    events,
    points: timelineTurns(replay, every, from, to).map(turn => ({
      turn,
      phase: suddenPhase(turn),
      seats: allStats(decodeFrame(replay.frames[turn], replay.meta), replay.meta.n),
    })),
  };
}

function timelineStatText(item) {
  const base = statText(item);
  return item.eliminated ? base : base + ' 堆' + item.maxArmyStack;
}

function renderTimelineCurve(replay, timeline) {
  const lines = ['资源时间线（地/兵/城/将/堆=土地/总兵/城市/主城守军/最大单格兵堆；每席一段）:'];
  for (const point of timeline.points) {
    lines.push('  t' + String(point.turn).padStart(4) + ' [' + suddenPhaseText(point.turn) + ']  ' +
      point.seats.map(timelineStatText).join('  |  '));
  }
  lines.push('', '事件:');
  if (!timeline.events.length) lines.push('  无');
  else for (const event of timeline.events) lines.push('  ' + eventText(replay, event));
  return lines;
}

function statText(item) {
  if (item.eliminated) return '#' + item.seat + ' 淘汰';
  return '#' + item.seat + ' 地' + item.land + ' 兵' + item.army + ' 城' + item.cities + ' 将' + item.generalArmy;
}

function metaSummary(meta) {
  return {
    schema: meta.schema,
    rules: meta.rules,
    variantVersion: meta.variantVersion,
    n: meta.n,
    size: meta.h,
    h: meta.h,
    w: meta.w,
    seed: meta.seed,
    requestedSeed: meta.requestedSeed,
    terrainSeed: meta.terrainSeed,
    turns: meta.turns,
    maxTurns: meta.maxTurns,
    reason: meta.reason,
    winner: meta.winner,
    winner_bot: meta.winner_bot,
    ranks: meta.ranks,
    bots: meta.bots,
    entrants: meta.entrants,
    faults: meta.faults,
    clean: meta.clean,
    complete: meta.complete,
  };
}

function renderMeta(replay, file) {
  const meta = replay.meta;
  const lines = ['回放: ' + file,
    'seed ' + (meta.requestedSeed ?? meta.seed) + '（terrain ' + meta.seed + '），size ' + meta.h + '×' + meta.w +
    '，turns ' + meta.turns + '/' + meta.maxTurns + '，结局 ' + meta.reason + '，胜者 ' +
    (meta.winner >= 0 ? '#' + meta.winner + ' ' + seatName(meta, meta.winner) : '无')];
  lines.push('席位: ' + Array.from({length: meta.n}, (_, seat) => {
    const rank = meta.ranks?.[seat];
    return '#' + seat + ' ' + seatName(meta, seat) + (rank ? '（名次 ' + rank + '）' : '');
  }).join('；'));
  return lines;
}

function renderTimeline(replay) {
  const events = replayEvents(replay);
  if (!events.length) return ['关键事件: 无 capture/forfeit/resign/elimination 事件'];
  return ['关键事件时间线:', ...events.map(event => '  ' + eventText(replay, event))];
}

function renderCheckpoints(replay) {
  const lines = ['检查点（土地/兵力/城市/主城守军）:'];
  for (const point of checkpoints(replay)) {
    lines.push('  t' + String(point.turn).padStart(4) + '  ' + point.seats.map(statText).join('  |  '));
  }
  return lines;
}

function typedEqual(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function stateAt(replay, target) {
  const meta = replay.meta;
  const state = E.createGame({n: meta.n, size: meta.h, seed: meta.seed, maxTurns: meta.maxTurns});
  for (let turn = 0; turn < target; turn++) {
    const actions = replay.moves[turn];
    if (!Array.isArray(actions) || actions.length !== meta.n) throw new Error('回放动作缺失：turn ' + turn);
    E.tick(state, actions);
  }
  return state;
}

function verifySync(replay, state, target) {
  const decoded = decodeFrame(replay.frames[target], replay.meta);
  const same = typedEqual(state.owner, decoded.owners) && typedEqual(state.army, decoded.armies) &&
    typedEqual(state.isGeneral, decoded.generals) && typedEqual(state.isCity, decoded.cities) &&
    state.eliminated.length === decoded.eliminated.length &&
    state.eliminated.every((value, index) => value === decoded.eliminated[index]);
  return {same, decoded};
}

function rows(flat, h, w) {
  return Array.from({length: h}, (_, i) => flat.slice(i * w, (i + 1) * w));
}

function modernView2D(view) {
  const grid = flat => rows(flat, view.h, view.w);
  return {
    armies: grid(view.armies),
    owned_cells: grid(view.owned),
    opponent_cells: grid(view.opponent),
    neutral_cells: grid(view.neutral),
    mountains: grid(view.mountains),
    fog_cells: grid(view.fog),
    structures_in_fog: grid(view.structures_in_fog),
    castles: grid(view.castles),
    generals: grid(view.generals),
    visible_cells: grid(view.visible),
    owners: grid(view.owners),
    player: view.player,
    players: view.players,
    owned_land_count: view.land,
    owned_army_count: view.army,
    opponent_land_count: view.enemy_land,
    opponent_army_count: view.enemy_army,
    timestep: view.turn,
    rules_version: view.variantVersion,
    supplied_own_cells: view.supplied ? grid(view.supplied) : undefined,
  };
}

function armyShort(value) {
  const n = Number(value) || 0;
  if (n < 1000) return String(n).padStart(3, '0');
  if (n < 100000) return Math.round(n / 1000) + 'k';
  return Math.round(n / 1000) + 'k';
}

function centerFor(state, seat) {
  let best = null, bestArmy = -1;
  for (let i = 0; i < state.owner.length; i++) {
    if (state.owner[i] === seat && state.isGeneral[i]) {
      return {r: Math.floor(i / state.W), c: i % state.W, kind: '主城'};
    }
    if (state.owner[i] === seat && state.army[i] > bestArmy) {
      best = i;
      bestArmy = state.army[i];
    }
  }
  if (best !== null) return {r: Math.floor(best / state.W), c: best % state.W, kind: '活跃格'};
  for (let i = 0; i < state.owner.length; i++) {
    if (state.army[i] > bestArmy) { best = i; bestArmy = state.army[i]; }
  }
  return {r: Math.floor((best ?? 0) / state.W), c: (best ?? 0) % state.W, kind: '全局'};
}

function asciiBoard(view2, state, radius) {
  const h = view2.armies.length, w = view2.armies[0]?.length ?? 0;
  let r0 = 0, r1 = h - 1, c0 = 0, c1 = w - 1, center = null;
  if (radius !== null && radius !== undefined) {
    center = centerFor(state, view2.player);
    r0 = Math.max(0, center.r - radius);
    r1 = Math.min(h - 1, center.r + radius);
    c0 = Math.max(0, center.c - radius);
    c1 = Math.min(w - 1, center.c + radius);
  }
  const lines = [];
  lines.push('     ' + Array.from({length: c1 - c0 + 1}, (_, i) => String(c0 + i).padEnd(5)).join(' '));
  for (let r = r0; r <= r1; r++) {
    const cells = [];
    for (let c = c0; c <= c1; c++) {
      let text;
      if (!view2.visible_cells[r][c]) text = '?????';
      else if (view2.mountains[r][c] || view2.owners[r][c] === -2) text = '#####';
      else {
        const owner = view2.owners[r][c];
        const army = armyShort(view2.armies[r][c]);
        if (owner >= 0) {
          const unsupplied = view2.supplied_own_cells && view2.supplied_own_cells[r][c] === false;
          const mark = unsupplied ? '!' : view2.generals[r][c] ? 'G' : view2.castles[r][c] ? 'C' : '-';
          text = String(owner) + mark + army;
        } else if (view2.castles[r][c]) text = 'NC' + army;
        else text = '.....';
      }
      cells.push(text.padEnd(5));
    }
    lines.push(String(r).padStart(3) + '  ' + cells.join(' '));
  }
  return {lines, center, window: {r0, r1, c0, c1}};
}

function describeAction(action, state, seat, turn) {
  if (!action) return {seat, turn, action: null, text: '不动'};
  const [r, c, d, split] = action;
  const src = r * state.W + c;
  const dr = r + DIRS[d][0], dc = c + DIRS[d][1];
  const dst = dr * state.W + dc;
  const army = state.army[src] ?? 0;
  const half = !!split;
  const moving = half ? Math.floor(army / 2) : Math.max(0, army - 1);
  const left = Math.max(0, army - moving);
  return {
    seat,
    turn,
    action: [r, c, d, half ? 1 : 0],
    from: {r, c},
    to: {r: dr, c: dc},
    direction: DIR_NAMES[d],
    split: half ? 1 : 0,
    armyBefore: army,
    moving,
    leftBehind: left,
    text: '(' + r + ',' + c + ') → (' + dr + ',' + dc + ') ' + DIR_NAMES[d] + '，' +
      (half ? '半军(split=1)' : '全出(split=0)') + '，带 ' + moving + ' / 留 ' + left,
  };
}

function movesAt(replay, state, turn) {
  if (turn >= replay.moves.length) return [];
  return replay.moves[turn].map((action, seat) => describeAction(action, state, seat, turn));
}

function movesRange(replay, from, to, every = 1) {
  const state = stateAt(replay, from);
  const rows = [];
  const eventTurns = new Set(replayEvents(replay)
    .filter(event => ['capture', 'sudden-death'].includes(event.type)).map(event => event.t));
  for (let turn = from; turn < Math.min(to, replay.moves.length); turn++) {
    const actions = replay.moves[turn].map((action, seat) => describeAction(action, state, seat, turn));
    if (every === 1 || turn === from || turn % every === 0 || eventTurns.has(turn)) rows.push({turn, phase: suddenPhase(turn), actions});
    E.tick(state, replay.moves[turn]);
  }
  return rows;
}

function resourcesAt(replay, turn) {
  return allStats(decodeFrame(replay.frames[turn], replay.meta), replay.meta.n);
}

function resourceSummary(replay, beforeTurn, afterTurn) {
  const before = resourcesAt(replay, beforeTurn);
  const after = resourcesAt(replay, afterTurn);
  return after.map((now, seat) => {
    const old = before[seat];
    return {
      seat,
      turn: afterTurn,
      ...now,
      delta: {
        land: now.land - old.land,
        army: now.army - old.army,
        cities: now.cities - old.cities,
        generalArmy: now.generalArmy - old.generalArmy,
      },
      comparedToTurn: beforeTurn,
    };
  });
}

function deltaText(item) {
  const sign = value => value > 0 ? '+' + value : String(value);
  return '#' + item.seat + ' 地' + item.land + '(' + sign(item.delta.land) + ') 兵' + item.army +
    '(' + sign(item.delta.army) + ') 城' + item.cities + '(' + sign(item.delta.cities) + ') 将' + item.generalArmy +
    '(' + sign(item.delta.generalArmy) + ')';
}

function eventsBetween(replay, from, to) {
  return replayEvents(replay).filter(event => event.t >= from && event.t <= to);
}

function renderMoves(moves) {
  if (!moves.length) return ['  终局之后没有动作。'];
  return moves.map(move => '  #' + move.seat + ' ' + move.text);
}

function buildInspection(replay, file, options) {
  const meta = replay.meta;
  const detail = options.turn !== null || options.from !== null;
  // In summary JSON mode the machine-readable view is the terminal board; in
  // text summary mode this object is not rendered, but keeping one well-defined
  // turn makes the JSON contract stable.
  const target = options.turn !== null ? options.turn : options.to !== null ? options.to : meta.turns;
  const state = stateAt(replay, target);
  const sync = verifySync(replay, state, target);
  if (!sync.same) throw new Error('回放帧与冻结核心精确重放不一致：turn ' + target);
  const view = E.viewFor(state, options.seat);
  const modernView = modernView2D(view);
  const board = asciiBoard(modernView, state, options.radius);
  const range = detail
    ? (options.turn !== null ? {from: target, to: target} : {from: options.from, to: options.to})
    : {from: Math.max(0, target - 1), to: target};
  const moves = !detail ? [] : options.turn !== null ? movesAt(replay, state, target) : movesRange(replay, range.from, range.to, options.every ?? 1);
  const events = detail ? eventsBetween(replay, range.from, range.to) : replayEvents(replay);
  const resourceBefore = !detail ? Math.max(0, target - 1) : options.turn !== null ? Math.max(0, target - 1) : range.from;
  const resources = resourceSummary(replay, resourceBefore, target);
  return {
    schema: 'cricket-arena/duel-replay-inspection/1',
    mode: detail ? (options.turn !== null ? 'turn' : 'range') : 'summary',
    file,
    meta: metaSummary(meta),
    seat: options.seat,
    seat_name: seatName(meta, options.seat),
    turn: target,
    from: options.turn !== null ? null : range.from,
    to: options.turn !== null ? null : range.to,
    radius: options.radius,
    every: options.every ?? 1,
    phase: suddenPhase(target),
    phase_text: suddenPhaseText(target),
    sudden_death: {
      active: target >= 1200,
      reveal_no_income: target >= 1200,
      attrition: target >= 1400,
      note: suddenPhaseText(target),
    },
    modernView,
    moves,
    events,
    checkpoints: detail ? undefined : checkpoints(replay),
    resources,
    summary: {
      replay_engine_sync: true,
      view_note: 'modernView 与 engine/shared.mjs 的现代五整数 bot 输入一致；owners 中 -3 为迷雾；断粮版 ASCII 用 ! 标出未连回主城的己方格',
      board_window: board.window,
      board_center: board.center,
      resource_comparison: resourceBefore + ' -> ' + target,
    },
    ascii: board.lines,
  };
}

function buildTimelineInspection(replay, file, every, from, to) {
  return {
    schema: 'cricket-arena/duel-replay-timeline/1',
    mode: 'timeline',
    file,
    meta: metaSummary(replay.meta),
    timeline: buildTimeline(replay, every, from, to),
    summary: {
      curve_note: '每个 point.seats 元素含 land/army/cities/generalArmy/maxArmyStack；capture 与 sudden-death 事件回合始终包含',
      sudden_death_phases: {
        normal: '0–1199 常规期',
        'reveal-no-income': '1200–1399 全图可见并停止产兵',
        attrition: '1400+ 疲劳衰减',
      },
    },
  };
}

function renderDetail(result, replay, eventsOnly) {
  const meta = replay.meta;
  const lines = renderMeta(replay, result.file);
  lines.push('观察席位: #' + result.seat + ' ' + result.seat_name +
    '；冻结核心重放与回放帧一致（turn ' + result.turn + '）；阶段：' + result.phase_text);
  if (eventsOnly) {
    lines.push('', ...renderTimeline(replay));
    return lines.join('\n');
  }
  if (result.mode === 'range') lines.push('区间: turn ' + result.from + ' → ' + result.to + '；下方棋盘为终点 turn ' + result.to + ' 动作前状态（state before action at turn ' + result.to + '）' +
    (result.every > 1 ? '；动作每 ' + result.every + ' 回合抽样（capture/sudden-death 事件回合始终保留）' : ''));
  else lines.push('回合: turn ' + result.turn + '；下方棋盘为 turn ' + result.turn + ' 动作前状态（state before turn ' + result.turn + ' → ' + (result.turn + 1) + ' action）');
  lines.push('', '棋盘（state before turn ' + result.turn + ' action；0G042=席位0主城42兵；0C/NC=城市；0!=断粮格；#####=山；?????=迷雾；' +
    (result.radius !== null && result.radius !== undefined ? 'radius ' + result.radius + ' 局部窗口' : '整图') + '）:');
  lines.push(...result.ascii.map(line => '  ' + line));
  lines.push('', '动作:');
  if (result.mode === 'turn') {
    lines.push(...renderMoves(result.moves));
  } else {
    for (const row of result.moves) {
      lines.push('  turn ' + row.turn + ':');
      lines.push(...renderMoves(row.actions));
    }
  }
  lines.push('', '事件:');
  if (!result.events.length) lines.push('  无');
  else for (const event of result.events) lines.push('  ' + eventText(replay, event));
  lines.push('', '资源变化（' + result.summary.resource_comparison + '）:');
  for (const item of result.resources) lines.push('  ' + deltaText(item));
  lines.push('', '席位说明: ' + Array.from({length: meta.n}, (_, seat) => '#' + seat + ' ' + seatName(meta, seat)).join('；'));
  return lines.join('\n');
}

function renderTimelineInspection(replay, result) {
  const lines = renderMeta(replay, result.file);
  lines.push('时间线: turn ' + result.timeline.from + ' → ' + result.timeline.to +
    '，every ' + result.timeline.every + '；capture/sudden-death 事件回合始终包含');
  lines.push('', ...renderTimelineCurve(replay, result.timeline));
  return lines.join('\n');
}

function renderSummary(replay, file, eventsOnly) {
  const lines = renderMeta(replay, file);
  lines.push('', ...renderTimeline(replay));
  if (!eventsOnly) lines.push('', ...renderCheckpoints(replay));
  return lines.join('\n');
}

try {
  const args = parseArgs(process.argv.slice(2));
  if (!args.replay && !(args.entry && args.batch && args.game)) throw new Error(usage());
  const file = resolveReplayFile(args);
  if (!fs.existsSync(file)) throw new Error('回放文件不存在：' + file);
  const replay = loadReplay(file);
  const meta = replay.meta;

  if (args.turn !== undefined && (args.from !== undefined || args.to !== undefined)) throw new Error('--turn 与 --from/--to 只能选一种');
  if ((args.from === undefined) !== (args.to === undefined)) throw new Error('--from 与 --to 必须同时使用');
  const turn = args.turn === undefined ? null : intArg(args.turn, '--turn');
  const from = args.from === undefined ? null : intArg(args.from, '--from');
  const to = args.to === undefined ? null : intArg(args.to, '--to');
  const radius = args.radius === undefined ? null : intArg(args.radius, '--radius');
  const timelineMode = boolArg(args.timeline);
  const every = args.every === undefined ? (timelineMode ? 25 : 1) : intArg(args.every, '--every');
  const seat = args.seat === undefined ? defaultSeat(meta) : intArg(args.seat, '--seat');
  if (seat < 0 || seat >= meta.n) throw new Error('--seat 必须在 0..' + (meta.n - 1) + ' 之间');
  for (const [name, value] of [['--turn', turn], ['--from', from], ['--to', to]]) {
    if (value !== null && (value < 0 || value > meta.turns)) throw new Error(name + ' 必须在 0..' + meta.turns + ' 之间');
  }
  if (from !== null && to <= from) throw new Error('--to 必须大于 --from');
  if (radius !== null && radius < 1) throw new Error('--radius 必须为正整数');
  if (!Number.isInteger(every) || every < 1 || every > 500) throw new Error('--every 必须为 1..500 的整数');
  if (timelineMode && turn !== null) throw new Error('--timeline 不能与 --turn 同用；可用 --from/--to 限定时间线范围');

  const detail = turn !== null || from !== null;
  const eventsOnly = boolArg(args.events);
  const result = timelineMode
    ? buildTimelineInspection(replay, file, every, from ?? 0, to ?? meta.turns)
    : buildInspection(replay, file, {seat, turn, from, to, radius, every});
  if (boolArg(args.json)) {
    const clean = JSON.parse(JSON.stringify(result, (key, value) => value === undefined ? undefined : value));
    console.log(JSON.stringify(clean, null, 2));
  } else if (timelineMode) {
    console.log(renderTimelineInspection(replay, result));
  } else if (detail) {
    console.log(renderDetail(result, replay, eventsOnly));
  } else {
    console.log(renderSummary(replay, file, eventsOnly));
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
