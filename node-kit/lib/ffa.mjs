// 四人局执行器：同样只调用包内自带的冻结内核。
//
//   engines/ffa/engine/core-runtime.js  SHA 1b5d7deb…
//
// 内核给的是**一维**视野；现代四人稿读二维 armies[row][col]，旧版展示稿读
// 一维 + h/w。所以每局开打前按稿件 api 决定形状，动作也按 api 归一成内核要的
// [row,col,direction,splitBoolean]（4 元素，split 必须是布尔）。
//
// 四人内核没有 frame()，观赛页要的帧由这里从内核状态 + 四席视野拼出来。

import {createRequire} from 'node:module';
import {fileURLToPath, pathToFileURL} from 'node:url';
import path from 'node:path';
import {SeatRunner, killAll} from './sandbox.mjs';

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const FFA_DIR = path.join(HERE, '..', 'engines', 'ffa');
const ENGINE_FILE = path.join(FFA_DIR, 'engine', 'core.js');

const RULES = 'cricket-arena/ffa-standard-1.0.0';
const SEATS = 4;
const ACTION_TIMEOUT_MS = 2000;
const MATCH_TIMEOUT_MS = 90000;
const MAX_STORED_FRAMES = 120;

// starter-ffa 原本是 ESM，core.js 只有 export default；从 ESM 里 import 一次并缓存。
let enginePromise = null;
function engine() {
  if (!enginePromise) {
    enginePromise = import(pathToFileURL(ENGINE_FILE).href).then((m) => m.default || globalThis.GPEngine);
  }
  return enginePromise;
}

let mapSeedFn = null;
async function fairSeed(seed, size) {
  if (!mapSeedFn) {
    const mod = await import(pathToFileURL(path.join(FFA_DIR, 'shared.mjs')).href);
    mapSeedFn = mod.mapSeed;
  }
  return mapSeedFn(seed, size);
}

// ---------------------------------------------------------------- views

function toModernView(view) {
  const {h, w} = view;
  const rows = (flat) => {
    const out = new Array(h);
    for (let r = 0; r < h; r++) out[r] = Array.from(flat.slice(r * w, (r + 1) * w));
    return out;
  };
  return {
    apiVersion: view.apiVersion,
    rulesVersion: view.rulesVersion,
    variantVersion: view.variantVersion,
    mode: 'ffa',
    players: view.players,
    player: view.player,
    h,
    w,
    turn: view.turn,
    timestep: view.turn,
    maxTurns: view.maxTurns,
    rules: view.rules,
    armies: rows(view.armies),
    owned_cells: rows(view.owned),
    opponent_cells: rows(view.opponent),
    neutral_cells: rows(view.neutral),
    mountains: rows(view.mountains),
    fog_cells: rows(view.fog),
    structures_in_fog: rows(view.structures_in_fog),
    castles: rows(view.castles),
    generals: rows(view.generals),
    visible_cells: rows(view.visible),
    owners: rows(view.owners),
    owned_land_count: view.land,
    owned_army_count: view.army,
    opponent_land_count: view.enemy_land,
    opponent_army_count: view.enemy_army,
    rules_version: view.variantVersion,
  };
}

const viewFor = (view, source) => (source && source.api === 'show1' ? view : toModernView(view));

// ---------------------------------------------------------------- actions

function toCoreAction(action) {
  if (action === null || action === undefined) return {ok: true, action: null, waited: true};
  if (!Array.isArray(action)) return {ok: false, action: null};
  if (action.length === 5) {
    const [pass, row, col, dir, split] = action;
    if (![pass, row, col, dir, split].every(Number.isInteger)) return {ok: false, action: null};
    if (pass !== 0) return {ok: true, action: null, waited: true};
    if (row < 0 || col < 0 || dir < 0 || dir > 3 || (split !== 0 && split !== 1)) return {ok: false, action: null};
    return {ok: true, action: [row, col, dir, split === 1], waited: false};
  }
  if (action.length === 4) {
    const [row, col, dir, split] = action;
    if (![row, col, dir].every(Number.isInteger)) return {ok: false, action: null};
    if (typeof split !== 'boolean') return {ok: false, action: null};
    if (row < 0 || col < 0 || dir < 0 || dir > 3) return {ok: false, action: null};
    return {ok: true, action: [row, col, dir, split], waited: false};
  }
  return {ok: false, action: null};
}

// ---------------------------------------------------------------- frames

function buildFrame(state, views) {
  const {H, W, owner, army, isGeneral, isCity} = state;
  const size = H * W;
  const cells = new Array(size);
  for (let i = 0; i < size; i++) {
    const o = owner[i];
    const terrain = o === -2 ? 'mountain' : isGeneral[i] ? 'general' : isCity[i] ? 'city' : 'plain';
    const visible = new Array(state.N);
    for (let p = 0; p < state.N; p++) visible[p] = Boolean(views[p] && views[p].visible && views[p].visible[i]);
    cells[i] = {
      terrain,
      owner: o < 0 ? -1 : o,
      army: terrain === 'mountain' ? 0 : army[i],
      supplied: true, // 四人 1.0.0 没有断粮规则，画断供阴影会凭空造规则
      visible,
    };
  }
  return {turn: state.time, cells};
}

function landOf(state, seat) {
  let land = 0;
  let troops = 0;
  for (let i = 0; i < state.H * state.W; i++) {
    if (state.owner[i] === seat) {
      land++;
      troops += state.army[i];
    }
  }
  return {land, troops};
}

function rankSeats(state, eliminatedAt) {
  const stats = [];
  for (let seat = 0; seat < state.N; seat++) {
    const {land, troops} = landOf(state, seat);
    stats.push({seat, eliminatedAt: eliminatedAt[seat], land, troops});
  }
  const ordered = [...stats].sort((a, b) => {
    if (a.eliminatedAt !== b.eliminatedAt) return a.eliminatedAt > b.eliminatedAt ? -1 : 1;
    if (a.land !== b.land) return b.land - a.land;
    if (a.troops !== b.troops) return b.troops - a.troops;
    return a.seat - b.seat;
  });
  const ranks = new Array(state.N);
  let last = 0;
  let lastKey = null;
  ordered.forEach((s, i) => {
    const key = [s.eliminatedAt, s.land, s.troops].join('|');
    ranks[i] = key === lastKey ? last : i + 1;
    last = ranks[i];
    lastKey = key;
  });
  return ordered.map((s, i) => ({...s, rank: ranks[i]}));
}

// ---------------------------------------------------------------- run

// task 形状：{ taskId, mode:'ffa', seed, seats:[id,id,id,id], maxTurns, rotation, sources }
export async function playFfaTask(task, {log = () => {}} = {}) {
  const seats = Array.isArray(task.sources) ? task.sources : [];
  if (seats.length !== SEATS) throw new Error('四人混战需要恰好四席');
  const seed = Number.isInteger(task.seed) ? task.seed : 11;
  const maxTurns = Number.isInteger(task.maxTurns) && task.maxTurns > 0 ? Math.min(task.maxTurns, 1800) : 600;
  const size = 18;

  const E = await engine();
  const terrainSeed = await fairSeed(seed, size);
  const state = E.createGame({n: SEATS, size, seed: terrainSeed, maxTurns});

  const runners = seats.map((s) => new SeatRunner(s.name || s.id, s.code, {actionTimeoutMs: ACTION_TIMEOUT_MS}));
  const eliminatedAt = new Array(SEATS).fill(Infinity);
  const stride = Math.max(1, Math.ceil((maxTurns + 1) / MAX_STORED_FRAMES));
  const frames = [];
  // 真实动作计数：整局一次都没动过的稿子要能被查到。
  const acted = new Array(SEATS).fill(0);
  const started = Date.now();
  let result = '';
  let stopReason = '';
  let turns = 0;

  try {
    for (;;) {
      const views = [];
      for (let seat = 0; seat < SEATS; seat++) views.push(E.viewFor(state, seat));

      if (state.time === 0 || state.time % stride === 0) frames.push(buildFrame(state, views));

      if (state.done || state.winner >= 0) {
        stopReason = state.reason || 'done';
        result =
          state.winner >= 0
            ? '第 ' + state.time + ' 回合，' + (seats[state.winner].name || seats[state.winner].id) + ' 夺下最后一席'
            : '打满 ' + state.time + ' 回合，按领地与兵力排名';
        break;
      }
      if (Date.now() - started > MATCH_TIMEOUT_MS) {
        stopReason = 'node-timeout';
        result = '超过单局 ' + Math.round(MATCH_TIMEOUT_MS / 1000) + ' 秒上限，按当前局面排名';
        break;
      }

      const replies = await Promise.all(
        seats.map((source, seat) =>
          state.eliminated[seat]
            ? Promise.resolve({ok: true, action: null, waited: true})
            : runners[seat].ask(viewFor(views[seat], source))
        )
      );

      const actions = [];
      for (let seat = 0; seat < SEATS; seat++) {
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
        if (!converted.waited) {
          const bad = E.actionError(converted.action, state);
          if (bad) {
            runners[seat].fault(bad + '：' + JSON.stringify(reply.action));
            actions.push(null);
            continue;
          }
        }
        actions.push(converted.action);
        if (Array.isArray(converted.action)) acted[seat]++;
      }

      const before = [...state.eliminated];
      E.tick(state, actions);
      turns = state.time;
      for (let seat = 0; seat < SEATS; seat++) {
        if (!before[seat] && state.eliminated[seat] && eliminatedAt[seat] === Infinity) {
          eliminatedAt[seat] = state.time;
        }
      }
    }
  } finally {
    killAll(runners);
  }

  const lastTurn = frames.length ? frames[frames.length - 1].turn : -1;
  if (state.time !== lastTurn) {
    const views = [];
    for (let seat = 0; seat < SEATS; seat++) views.push(E.viewFor(state, seat));
    frames.push(buildFrame(state, views));
  }

  const elapsedMs = Date.now() - started;
  if (!turns) turns = state.time;
  const ranked = rankSeats(state, eliminatedAt);
  const rankBySeat = new Array(SEATS);
  for (const row of ranked) rankBySeat[row.seat] = row;

  return {
    width: state.W,
    height: state.H,
    rules: RULES,
    label: '四人混战',
    title:
      '四人混战 · ' +
      seats.map((s) => s.name || s.id).join(' / ') +
      '（种子 ' + seed + '）',
    result,
    stopReason,
    seed,
    terrainSeed,
    size,
    rotation: Number.isInteger(task.rotation) ? task.rotation : 0,
    maxTurns,
    turns,
    elapsedMs,
    msPerTurn: turns > 0 ? Math.round(elapsedMs / turns) : elapsedMs,
    sampled: stride > 1,
    stride,
    seats: seats.map((seat, i) => ({
      name: seat.name || seat.id,
      seat: i,
      id: seat.id,
      rank: rankBySeat[i].rank,
      land: rankBySeat[i].land,
      troops: rankBySeat[i].troops,
      eliminatedAt: Number.isFinite(rankBySeat[i].eliminatedAt) ? rankBySeat[i].eliminatedAt : null,
      faults: runners[i].faults,
      acted: acted[i],
      lastError: runners[i].lastError,
    })),
    faults: runners.map((r) => r.faults),
    acted,
    winner: state.winner >= 0 ? seats[state.winner].name || seats[state.winner].id : null,
    frames,
  };
}
