// 双人局执行器：跑在计算节点上，用包里自带的引擎，不依赖仓库目录。
//
// 规则不是在这里重写的：每一局都由冻结内核执行
//   standard  engines/duel/standard.js  → internal.js（SHA 0378eca6…）
//   supply    engines/duel/supply.js    → internal.js（同一份内核 + 断粮连通性）
// 这里只负责：发观察、收动作、按整局推进、抽样记帧。
//
// 两种稿件接口这个项目都有，必须按稿件来源区分（不能猜）：
//   native  起始包与参赛稿的接口，armies[row][col]，动作 [pass,row,col,dir,split]
//   show1   经典展示稿的接口，amies[i] 一维 + h/w，动作 [row,col,dir,splitBool]
// 把两种形状塞进同一个对象曾经让经典稿一兵不动（读不到二维数组就当无事发生，
// 于是每局都是平局、零故障）。所以形状在开局前定一次，之后不再变。

import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {SeatRunner, killAll} from './sandbox.mjs';

const require = createRequire(import.meta.url);
const {duelMapForSeed, generateFallbackGrid} = require('./duel-map-gen.cjs');
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_DIR = path.join(HERE, '..', 'engines', 'duel');

const ACTION_TIMEOUT_MS = 2000;
const MATCH_TIMEOUT_MS = 90000; // 单局硬上限，超时按当前局面收尾
const MAX_STORED_FRAMES = 120; // 与四人局一致的抽样上限

// engines/duel 是 CJS（起始包原本就是），只加载一次并缓存。
const engineCache = new Map();
function engineFor(rules) {
  if (engineCache.has(rules)) return engineCache.get(rules);
  const file = rules === 'supply' ? 'supply.js' : 'standard.js';
  const mod = require(path.join(ENGINE_DIR, file));
  engineCache.set(rules, mod);
  return mod;
}

function maps() {
  return require(path.join(ENGINE_DIR, 'maps.json')).maps || [];
}

const RULES_ID = {
  standard: 'cricket-arena/duel-standard-2.0.1',
  supply: 'cricket-arena/duel-supply-2.0.1',
};
const LABEL = {standard: '双人原版', supply: '双人断粮'};

// ---------------------------------------------------------------- views

const flat = (rows) => (Array.isArray(rows) && Array.isArray(rows[0]) ? rows.flat() : rows);

// show1 稿子读一维 + h/w；字段名沿用 Show1 观赛器的老名字。
function toShow1View(observation, seat, maxTurns = 1800) {
  const h = observation.armies.length;
  const w = observation.armies[0].length;
  const flag = (rows) => (rows ? flat(rows).map((v) => (v ? 1 : 0)) : null);
  const owned = flat(observation.owned_cells);
  const opponent = flat(observation.opponent_cells);
  const fog = flag(observation.fog_cells);
  const visible = observation.visible_cells
    ? flag(observation.visible_cells)
    : (fog ? fog.map((f) => (f ? 0 : 1)) : new Array(h * w).fill(1));
  const view = {
    apiVersion: 'aob-generals-bot/1',
    rulesVersion: 'aob-generals-ffa-1.0.0',
    mode: 'ffa',
    players: 2,
    player: seat,
    maxTurns,
    rules: {
      generalTrade: false,
      fogRadius: 1,
      structureGrowthEvery: 2,
      landGrowthEvery: 50,
      diagonalMovement: false,
    },
    h,
    w,
    turn: observation.timestep ?? 0,
    armies: flat(observation.armies),
    owned: flag(observation.owned_cells),
    opponent: flag(observation.opponent_cells),
    neutral: flag(observation.neutral_cells),
    fog,
    visible,
    mountains: flag(observation.mountains),
    castles: flag(observation.castles),
    generals: flag(observation.generals),
    structures_in_fog: flag(observation.structures_in_fog),
    owners: owned.map((v, i) => (v ? seat : opponent[i] ? 1 - seat : -1)),
    land: observation.owned_land_count ?? 0,
    army: observation.owned_army_count ?? 0,
    enemy_land: observation.opponent_land_count ?? 0,
    enemy_army: observation.opponent_army_count ?? 0,
    max: {h, w},
  };
  if (observation.supplied_own_cells) view.supplied = flag(observation.supplied_own_cells);
  return view;
}

function toNativeDuelView(observation, seat, maxTurns, rules) {
  // 与 direct-match.mjs 同一份适配语义：authoring-v3 参赛稿读取
  // visible_cells / owners / player / players / maxTurns，冻结内核不输出
  // 这些表现层字段，这里补齐而不改内核。隐藏格 owner=-3，山地=-2，中立=-1。
  if (observation.visible_cells && observation.owners && Number.isInteger(observation.player)) return observation;
  const h = observation.armies.length;
  const w = observation.armies[0].length;
  const visibleRows = new Array(h);
  const ownerRows = new Array(h);
  for (let r = 0; r < h; r++) {
    visibleRows[r] = new Array(w);
    ownerRows[r] = new Array(w);
    for (let c = 0; c < w; c++) {
      const visible = !(observation.fog_cells[r][c] || observation.structures_in_fog[r][c]);
      visibleRows[r][c] = visible;
      ownerRows[r][c] = !visible ? -3
        : observation.mountains[r][c] ? -2
          : observation.owned_cells[r][c] ? seat
            : observation.opponent_cells[r][c] ? 1 - seat
              : -1;
    }
  }
  return {
    ...observation,
    visible_cells: visibleRows,
    owners: ownerRows,
    player: seat,
    players: 2,
    maxTurns,
    rules_version: 'cricket-arena/duel-' + rules + '-2.0.1',
    rules: {generalTrade: false, fogRadius: 1, structureGrowthEvery: 2, landGrowthEvery: 50, diagonalMovement: false},
  };
}

const viewFor = (observation, seat, source, maxTurns, rules) =>
  source && source.api === 'show1' ? toShow1View(observation, seat, maxTurns) : toNativeDuelView(observation, seat, maxTurns, rules);

// ---------------------------------------------------------------- actions

// 统一成内核要的 [pass,row,col,dir,splitInt]。认不出来返回 null（= 等待），
// 由调用方决定这是"故意等待"还是"稿件出错"。
function toCoreAction(action) {
  if (action === null || action === undefined) return {ok: true, action: null, waited: true};
  if (!Array.isArray(action)) return {ok: false, action: null};
  if (action.length === 5) {
    const [pass, row, col, dir, split] = action;
    if (![pass, row, col, dir, split].every(Number.isInteger)) return {ok: false, action: null};
    if (pass !== 0 && pass !== 1) return {ok: false, action: null};
    if (split !== 0 && split !== 1) return {ok: false, action: null};
    if (dir < 0 || dir > 3) return {ok: false, action: null};
    return {ok: true, action: [pass, row, col, dir, split], waited: pass === 1};
  }
  if (action.length === 4) {
    const [row, col, dir, split] = action;
    if (![row, col, dir].every(Number.isInteger)) return {ok: false, action: null};
    if (dir < 0 || dir > 3) return {ok: false, action: null};
    return {ok: true, action: [0, row, col, dir, split ? 1 : 0], waited: false};
  }
  return {ok: false, action: null};
}

// ---------------------------------------------------------------- maps

// 与竞技场同样的地图来源：起始包 maps.json 里已发布的练习图，按 seed 命中。
// 找不到就按 seed 造一张对称备份图 —— 仍然是真实可打的棋盘，不是伪造对局。
function mapFor(rules, seed, core) {
  return duelMapForSeed(seed, maps());
}

function fallbackGrid(size, seed) {
  return generateFallbackGrid(seed);
}

// ---------------------------------------------------------------- run

// task 形状（协调器下发）：
//   { taskId, game, mode, seed, seats:[id,id], maxTurns, rotation, sources:[...] }
// 返回的物件就是竞技场的对局格式，能直接进天梯与观赛页。
export async function playDuelTask(task, {log = () => {}} = {}) {
  const rules = task.mode === 'supply' ? 'supply' : 'standard';
  const core = engineFor(rules);
  if (!core) throw new Error('未知对局规则：' + rules);
  const seats = Array.isArray(task.sources) ? task.sources : [];
  if (seats.length !== 2) throw new Error('双人局需要恰好两个选手源码包');

  const seed = Number.isInteger(task.seed) ? task.seed : 12010;
  const maxTurns = Number.isInteger(task.maxTurns) && task.maxTurns > 0 ? Math.min(task.maxTurns, 1800) : 600;
  const state = core.createGame(mapFor(rules, seed, core));
  const runners = seats.map((s) => new SeatRunner(s.name || s.id, s.code, {actionTimeoutMs: ACTION_TIMEOUT_MS}));

  // 抽样记帧：600 回合的完整帧有几十 MB，而回放只需要看得懂的密度。
  const stride = Math.max(1, Math.ceil((maxTurns + 1) / MAX_STORED_FRAMES));
  const frames = [];
  // 真实动作计数：故意等待（返回 null）不算。用来识别"整局一次都没动过"
  // 的稿件 —— 那种稿子不报错，只会把每一局跑成平局。
  const acted = [0, 0];
  const started = Date.now();
  let result = '';
  let turns = 0;

  try {
    for (;;) {
      if (state.time === 0 || state.time % stride === 0) frames.push(core.frame(state));

      if (state.done || state.winner >= 0) {
        result =
          state.winner >= 0
            ? '第 ' + state.time + ' 回合，' + (state.winner === 0 ? '蓝方' : '红方') + '夺取对方主城'
            : '打满 ' + state.time + ' 回合，判平';
        break;
      }
      if (state.time >= maxTurns) {
        result = '打满 ' + maxTurns + ' 回合，判平';
        break;
      }
      if (Date.now() - started > MATCH_TIMEOUT_MS) {
        result = '超过单局 ' + Math.round(MATCH_TIMEOUT_MS / 1000) + ' 秒上限，判平';
        break;
      }

      const replies = await Promise.all(
        seats.map((source, seat) =>
          state.eliminated[seat]
            ? Promise.resolve({ok: true, action: null})
            : runners[seat].ask(viewFor(core.observe(state, seat), seat, source, maxTurns, rules))
        )
      );

      const actions = [];
      for (let seat = 0; seat < 2; seat++) {
        const reply = replies[seat];
        if (!reply.ok) {
          runners[seat].fault(reply.error);
          actions.push(null);
          continue;
        }
        const converted = toCoreAction(reply.action);
        if (!converted.ok) {
          runners[seat].fault('非法动作：' + JSON.stringify(reply.action));
          actions.push(null);
          continue;
        }
        actions.push(converted.action);
      }

      // 先记账再推进："稿件给了一个非等待动作"在这里就知道；那个动作是否
      // 真的能执行由引擎判定。两者分工清楚。
      for (let seat = 0; seat < 2; seat++) {
        const action = actions[seat];
        if (Array.isArray(action) && action[0] === 0) acted[seat]++;
      }

      core.step(state, actions);
      turns = state.time;
    }
  } finally {
    killAll(runners);
  }

  // 收尾帧：抽样步长不一定落在最后一回合，最后局面必须留下。
  const last = frames.length ? frames[frames.length - 1].turn : -1;
  if (state.time !== last) frames.push(core.frame(state));

  const elapsedMs = Date.now() - started;
  if (!turns) turns = state.time;

  return {
    width: state.W,
    height: state.H,
    rules: RULES_ID[rules],
    title:
      LABEL[rules] +
      ' · ' +
      seats.map((s) => s.name || s.id).join(' 对 ') +
      '（种子 ' +
      seed +
      '）',
    result,
    seed,
    turns,
    maxTurns,
    elapsedMs,
    msPerTurn: turns > 0 ? Math.round(elapsedMs / turns) : elapsedMs,
    sampled: stride > 1,
    stride,
    rotation: Number.isInteger(task.rotation) ? task.rotation : 0,
    seats: seats.map((s, i) => ({
      name: s.name || s.id,
      seat: i,
      id: s.id,
      faults: runners[i].faults,
      acted: acted[i],
      lastError: runners[i].lastError,
    })),
    faults: runners.map((r) => r.faults),
    acted,
    frames,
  };
}
