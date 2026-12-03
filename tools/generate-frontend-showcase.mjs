#!/usr/bin/env node
// Generate the standalone frontend showcase replay pack.
// Writes only to ../frontend-showcase (outside this git repository).

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {createRequire} from 'node:module';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {performance} from 'node:perf_hooks';
import {runMatchTask} from '../node-kit/lib/direct-match.mjs';

const require = createRequire(import.meta.url);
const {expandDeltaFrames} = require('../node-kit/lib/delta-frames.cjs');
const {computeElo} = require('./arena.cjs');
const {ffaStandings} = require('./ffa-arena.cjs');
const tankMatch = require('../games/tanks/match.cjs');
const mazeArena = require('../games/maze-tanks/platform/arena.cjs');
const tankAdapter = require('../games/tanks/adapter.cjs');

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const OUT_ROOT = path.resolve(ROOT, '..', 'frontend-showcase');
const REPLAY_DIR = path.join(OUT_ROOT, 'replays');
const CONTESTANT_RUNS = path.resolve(ROOT, '..', 'contestant-runs');
const ARENA_DIR = path.join(ROOT, 'artifacts', 'arena');

const GENERATED_AT = new Date().toISOString();
const TANK_SIDES = ['A', 'B'];

const MODE_META = {
  'duel-standard': {label: '将军棋 · 双人原版', players: 2, count: 2, frameType: 'expanded cells frames'},
  'duel-supply': {label: '将军棋 · 双人断粮', players: 2, count: 2, frameType: 'expanded cells frames'},
  ffa: {label: '将军棋 · 四人混战', players: 4, count: 4, frameType: 'expanded cells frames'},
  'tank-duel': {label: '经典坦克 · 1v1 拆家', players: 2, count: 2, frameType: 'expanded tank snapshots'},
  'tank-brawl': {label: '经典坦克 · 四人乱斗', players: 4, count: 4, frameType: 'expanded tank snapshots'},
  'maze-duel': {label: '迷宫坦克 · 1v1', players: 2, count: 2, frameType: 'seed + per-tick action stream'},
  'maze-ffa': {label: '迷宫坦克 · 四人乱斗', players: 4, count: 4, frameType: 'seed + per-tick action stream'},
};

const MODE_ORDER = ['duel-standard', 'duel-supply', 'ffa', 'tank-duel', 'tank-brawl', 'maze-duel', 'maze-ffa'];

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function sha256(text) {
  return crypto.createHash('sha256').update(String(text), 'utf8').digest('hex');
}

function stableId(...parts) {
  return crypto.createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 14);
}

function writeJson(file, value, pretty = false) {
  const text = JSON.stringify(value, null, pretty ? 2 : 0) + '\n';
  fs.writeFileSync(file, text, 'utf8');
  return Buffer.byteLength(text);
}

function loadSeasonRoster() {
  const roster = readJson(path.join(ROOT, 'entries', 'season-1', 'roster.json'));
  const entries = roster.entries.map((entry) => {
    const file = path.join(ROOT, entry.relPath);
    const code = fs.readFileSync(file, 'utf8');
    const actual = sha256(code);
    if (entry.sha256 && actual !== entry.sha256) throw new Error(`${entry.relPath} sha256 mismatch`);
    return {...entry, file, code, sha256: actual};
  });
  return {...roster, entries};
}

function seasonFilter(roster) {
  const names = new Set(roster.contestants.map((c) => c.name));
  const ids = new Set(roster.contestants.map((c) => c.id));
  return {names, ids};
}

function computeLiveStandings(roster) {
  const {names, ids} = seasonFilter(roster);
  const matches = readJson(path.join(ARENA_DIR, 'matches.json'));
  const mazeMatches = readJson(path.join(ARENA_DIR, 'maze-matches.json')).matches || [];

  const duel = (kind) => {
    const re = new RegExp('duel-' + kind + '-');
    const list = matches.filter((m) => m.rated !== false && Array.isArray(m.seats) && m.seats.length === 2 && re.test(String(m.rules || '')));
    return computeElo(list).filter((r) => names.has(r.name));
  };
  const ffaList = matches.filter((m) => /ffa/.test(String(m.rules || '')));
  const tankList = matches.filter(tankMatch.isTankMatch);
  const mazeDuelList = mazeMatches.filter((m) => m.mode === 'duel');
  const mazeFfaList = mazeMatches.filter((m) => m.mode === 'ffa');

  return {
    'duel-standard': duel('standard'),
    'duel-supply': duel('supply'),
    ffa: ffaStandings(ffaList).filter((r) => names.has(r.name)),
    'tank-brawl': tankMatch.tankStandings(tankList).filter((r) => names.has(r.name)),
    'maze-duel': mazeArena.duelStandings(mazeDuelList).filter((r) => ids.has(r.id)),
    'maze-ffa': mazeArena.ffaStandings(mazeFfaList).filter((r) => ids.has(r.id)),
  };
}

function tankDuelVerificationTable(roster) {
  return roster.entries.filter((e) => e.track === 'tank-duel').map((entry) => {
    const parts = String(entry.sourceZip || '').split('/');
    const at = parts.indexOf('submissions');
    const latestFile = at >= 0
      ? path.join(CONTESTANT_RUNS, ...parts.slice(0, at + 1), 'latest.json')
      : null;
    let latest = null;
    if (latestFile && fs.existsSync(latestFile)) {
      try { latest = readJson(latestFile); } catch { latest = null; }
    }
    const challenge = latest?.challenge_summary || {};
    const holdout = latest?.holdout_summary || {};
    return {
      name: entry.name,
      id: entry.id,
      games: challenge.games || 0,
      rate: Number.isFinite(challenge.rate) ? challenge.rate : -1,
      strongRate: Number.isFinite(challenge?.by_tier?.strong?.rate) ? challenge.by_tier.strong.rate : -1,
      holdoutRate: Number.isFinite(holdout.rate) ? holdout.rate : -1,
      ready: latest?.ready === true,
      latestFile,
    };
  }).sort((a, b) => b.rate - a.rate || b.strongRate - a.strongRate || b.holdoutRate - a.holdoutRate || a.name.localeCompare(b.name));
}

function rankPositionMap(standings, key) {
  const map = new Map();
  for (const row of standings || []) {
    const k = key(row);
    if (!map.has(k)) map.set(k, map.size);
  }
  return map;
}

function selectBots(roster, standings, track, count) {
  let positions;
  if (track === 'tank-duel') positions = rankPositionMap(standings, (r) => r.name);
  else if (track.startsWith('maze-')) positions = rankPositionMap(standings, (r) => r.id);
  else positions = rankPositionMap(standings, (r) => r.name);

  const score = (entry) => positions.has(track.startsWith('maze-') ? entry.id : entry.name)
    ? positions.get(track.startsWith('maze-') ? entry.id : entry.name)
    : 999;
  const picked = roster.entries
    .filter((entry) => entry.track === track)
    .sort((a, b) => score(a) - score(b) || a.name.localeCompare(b.name))
    .slice(0, count);
  if (picked.length !== count) throw new Error(`${track} season-1 bots insufficient: ${picked.length}/${count}`);
  const anonymous = picked.filter((entry) => !entry.name || /anonymous|bot[-_ ]?\d/i.test(entry.name));
  if (anonymous.length) throw new Error(`${track} anonymous bot selected: ${anonymous.map((e) => e.name).join(', ')}`);
  return picked;
}

function orderSources(selected, order) {
  return order.map((index) => selected[index]);
}

function directSources(entries) {
  return entries.map((entry) => ({id: entry.id, name: entry.name, sha256: entry.sha256, code: entry.code}));
}

function finalExpandCells(match, track, seed, entries) {
  const frames = expandDeltaFrames(match.frameBase, match.frameDeltas);
  if (!frames.length) throw new Error(`${track} seed ${seed} expanded to zero frames`);
  const out = {
    schema: 'cricket-arena/frontend-showcase-replay/1',
    showcase: true,
    generatedAt: GENERATED_AT,
    id: stableId(track, seed, entries.map((e) => e.id), match.result),
    mode: track,
    ...match,
    seed,
    frameEncoding: 'expanded-frames-v1',
    sourceFrameEncoding: 'delta-v1',
    frameCount: frames.length,
    frames,
  };
  delete out.frameBase;
  delete out.frameDeltas;
  return out;
}

function finalExpandBrawl(match, seed, mapId, entries) {
  const frames = tankMatch.expandFrames(match.frames);
  if (!frames.length || frames.some((f) => !Array.isArray(f.map))) throw new Error(`tank-brawl ${mapId}/${seed} has sparse frames after expansion`);
  return {
    schema: 'cricket-arena/frontend-showcase-replay/1',
    showcase: true,
    generatedAt: GENERATED_AT,
    id: stableId('tank-brawl', seed, mapId, entries.map((e) => e.id), match.result),
    mode: 'tank-brawl',
    ...match,
    seed,
    mapId,
    frameEncoding: 'expanded-snapshot-v1',
    sourceFrameEncoding: 'sparse-map-snapshot-v1',
    frameCount: frames.length,
    frames,
  };
}

async function runGenerals(track, selected, specs) {
  const out = [];
  const usedSeeds = new Set();
  for (const spec of specs) {
    const entries = orderSources(selected, spec.order);
    let chosen = null;
    let first = null;
    for (const seed of spec.candidates) {
      if (usedSeeds.has(seed)) continue;
      const match = await runMatchTask({track, seed, sources: directSources(entries)});
      const ideal = /夺取/.test(match.result) && match.turns >= 150 && match.turns <= 700;
      if (!first) first = {seed, match};
      if (ideal) {
        chosen = {seed, match};
        break;
      }
    }
    if (!chosen) chosen = first;
    if (!chosen) throw new Error(`${track} has no candidate seeds`);
    usedSeeds.add(chosen.seed);
    out.push(finalExpandCells(chosen.match, track, chosen.seed, entries));
  }
  return out;
}

async function runFfa(selected) {
  const specs = [
    {seed: 11, order: [0, 1, 2, 3]},
    {seed: 23, order: [1, 2, 3, 0]},
  ];
  const out = [];
  for (const spec of specs) {
    const entries = orderSources(selected, spec.order);
    const match = await runMatchTask({track: 'ffa', seed: spec.seed, sources: directSources(entries)});
    out.push(finalExpandCells(match, 'ffa', spec.seed, entries));
  }
  return out;
}

async function runTankBrawl(selected) {
  const specs = [
    {seed: 202, mapId: 'crossroads', order: [0, 1, 2, 3]},
    {seed: 307, mapId: 'islands', order: [1, 2, 3, 0]},
  ];
  const out = [];
  for (const spec of specs) {
    const entries = orderSources(selected, spec.order);
    const match = await runMatchTask({track: 'tank-brawl', seed: spec.seed, mapId: spec.mapId, sources: directSources(entries)});
    out.push(finalExpandBrawl(match, spec.seed, spec.mapId, entries));
  }
  return out;
}

function augmentClassicTankFrame(frame) {
  for (const side of TANK_SIDES) {
    const tank = frame.tanks?.[side];
    if (tank && tank.hp === undefined) {
      tank.hp = tank.onField === 1 ? 1 : 0;
      tank.maxHp = 1;
    }
  }
  return frame;
}

async function runClassicTankDuel(entries, {seed, mapId}) {
  const [{createBattle, stepTick, buildPlayerState, snapshot}, {judgeLives}, {TOTAL_TICKS}] = await Promise.all([
    import(pathToFileURL(path.join(ROOT, 'games', 'tanks', 'engine', 'core', 'sim.js')).href),
    import(pathToFileURL(path.join(ROOT, 'games', 'tanks', 'engine', 'core', 'judge.js')).href),
    import(pathToFileURL(path.join(ROOT, 'games', 'tanks', 'engine', 'core', 'constants.js')).href),
  ]);

  const state = createBattle(mapId, 'classic');
  state.seed = seed >>> 0;
  const adapters = entries.map((entry) => tankAdapter.load(entry.code));
  const frames = [augmentClassicTankFrame(snapshot(state, [], []))];
  const moves = [];
  const events = [];
  const faults = [0, 0];
  const lastError = [null, null];
  const stats = entries.map(() => ({calls: 0, totalMs: 0, maxMs: 0}));
  let result = '';
  let reason = '';
  let technical = null;
  const started = performance.now();

  while (state.tick < TOTAL_TICKS && !result) {
    const actions = [];
    for (const [seat, side] of TANK_SIDES.entries()) {
      const t0 = performance.now();
      let converted = {ok: true, action: {move: 'stay', fire: false}};
      try {
        const raw = adapters[seat].decide(buildPlayerState(state, side));
        converted = tankAdapter.action(raw);
        if (!converted.ok) {
          faults[seat]++;
          if (!lastError[seat]) lastError[seat] = '非法动作：' + JSON.stringify(raw).slice(0, 180);
        }
      } catch (error) {
        faults[seat]++;
        lastError[seat] = String((error && error.message) || error).slice(0, 240);
        technical = {seat, side, error: lastError[seat]};
      }
      const dt = performance.now() - t0;
      stats[seat].calls++;
      stats[seat].totalMs += dt;
      if (dt > stats[seat].maxMs) stats[seat].maxMs = dt;
      actions.push(converted.action);
    }
    if (technical) {
      result = technical.side === 'A' ? 'B' : 'A';
      reason = 'error';
      events.push({tick: state.tick, kind: 'error', side: technical.side, x: -1, y: -1, text: `${technical.side} 技术故障：${technical.error}`});
      break;
    }

    const stepped = stepTick(state, actions[0], actions[1]);
    moves.push(actions.map((a) => ({...a})));
    events.push(...stepped.events);
    frames.push(augmentClassicTankFrame(stepped.frame));
    if (stepped.end) {
      result = stepped.end.result;
      reason = stepped.end.reason;
      break;
    }
    state.tick++;
  }

  if (!result) {
    const timed = judgeLives(state.tanks.A.lives, state.tanks.B.lives);
    result = timed.result;
    reason = 'ticks';
    events.push({tick: Math.max(0, state.tick - 1), kind: 'end', side: result === 'draw' ? '' : result, x: -1, y: -1, text: result === 'draw' ? '平局（回合时间结束）' : `${result} 获胜（回合时间结束）`});
  }

  const winner = result === 'draw' ? null : result === 'A' ? 0 : 1;
  const winnerName = winner === null ? null : entries[winner].name;
  const ticks = frames.length - 1;
  const resultText = result === 'draw'
    ? `第 ${ticks} 拍，平局（${reason === 'ticks' ? '回合时间结束' : reason}）`
    : `第 ${ticks} 拍，${winnerName} 获胜（${reason === 'base' ? '基地被毁' : reason === 'lives' ? '命耗尽' : reason === 'ticks' ? '回合时间结束' : '异常'}）`;
  const elapsedMs = Math.round(performance.now() - started);

  return {
    schema: 'cricket-arena/frontend-showcase-replay/1',
    showcase: true,
    generatedAt: GENERATED_AT,
    id: stableId('tank-duel', seed, mapId, entries.map((e) => e.id), result, ticks),
    mode: 'tank-duel',
    rules: 'cricket-arena/tank-duel-2.3.0',
    label: '经典坦克 · 1v1 拆家',
    title: `经典坦克 1v1 · ${entries.map((e) => e.name).join(' 对 ')}（地图 ${mapId}，种子 ${seed}）`,
    width: 26,
    height: 26,
    seed,
    mapId,
    result: resultText,
    resultCode: result,
    reason,
    winner,
    winnerName,
    ticks,
    turns: ticks,
    maxTicks: TOTAL_TICKS,
    elapsedMs,
    msPerTick: ticks > 0 ? Math.round(elapsedMs / ticks) : elapsedMs,
    sampled: false,
    stride: 1,
    frameEncoding: 'expanded-snapshot-v1',
    frameCount: frames.length,
    seats: entries.map((entry, seat) => ({
      name: entry.name,
      id: entry.id,
      seat,
      side: TANK_SIDES[seat],
      sha256: entry.sha256,
      faults: faults[seat],
      lastError: lastError[seat],
      calls: stats[seat].calls,
      avgMs: stats[seat].calls ? +(stats[seat].totalMs / stats[seat].calls).toFixed(4) : 0,
      maxMs: +stats[seat].maxMs.toFixed(3),
    })),
    faults,
    moves,
    events,
    frames,
  };
}

async function runTankDuel(selected) {
  const specs = [
    {seed: 202501, mapId: 'm1', order: [0, 1]},
    {seed: 202502, mapId: 'm2', order: [1, 0]},
  ];
  const out = [];
  for (const spec of specs) out.push(await runClassicTankDuel(orderSources(selected, spec.order), spec));
  return out;
}

function finalMaze(match, track, seed, entries) {
  const rules = track === 'maze-ffa' ? 'cricket-arena/maze-tanks-1.3.0/ffa' : 'cricket-arena/maze-tanks-1.3.0/duel';
  return {
    schema: 'cricket-arena/frontend-showcase-replay/1',
    showcase: true,
    generatedAt: GENERATED_AT,
    id: stableId(track, seed, entries.map((e) => e.id), match.result.finalHash),
    mode: track,
    rules,
    rulesVersion: match.result.rulesVersion,
    label: MODE_META[track].label,
    seed: match.seed,
    rounds: match.rounds,
    seats: match.seats,
    scores: match.result.scores,
    winner: match.result.winner,
    winnerName: match.result.winner === null ? null : entries[match.result.winner].name,
    roundResults: match.result.roundResults,
    replay: match.replay,
    result: match.result,
    ticks: match.result.ticks,
    elapsedMs: match.elapsedMs,
    frameEncoding: 'action-stream-v1',
    frameCount: match.result.ticks,
  };
}

async function runMaze(track, selected, specs) {
  const out = [];
  for (const spec of specs) {
    const entries = orderSources(selected, spec.order);
    const match = await runMatchTask({track, seed: spec.seed, rounds: 7, sources: directSources(entries)});
    out.push(finalMaze(match, track, spec.seed, entries));
  }
  return out;
}

function oneLine(value) {
  return JSON.stringify(value);
}

function modeTable(rows) {
  return rows.map((row) => `| ${row.join(' | ')} |`).join('\n');
}

function makeDocumentation(bundle, modeSummaries) {
  const ds1 = bundle.get('duel-standard-1').data;
  const dsup1 = bundle.get('duel-supply-1').data;
  const ffa1 = bundle.get('ffa-1').data;
  const td1 = bundle.get('tank-duel-1').data;
  const tb1 = bundle.get('tank-brawl-1').data;
  const md1 = bundle.get('maze-duel-1').data;
  const mf1 = bundle.get('maze-ffa-1').data;
  const dsCell = ds1.frames[0].cells.find((c) => c.terrain === 'general') || ds1.frames[0].cells[0];
  const dsSupplyCell = dsup1.frames[1].cells.find((c) => c.owner >= 0) || dsup1.frames[1].cells[0];
  const ffaCell = ffa1.frames[0].cells.find((c) => c.terrain === 'general') || ffa1.frames[0].cells[0];
  const tdFrame0 = td1.frames[0];
  const tbFrame0 = tb1.frames[0];
  const mazeRoundStart = md1.replay.events.find((e) => e.type === 'roundStart') || md1.replay.events[0];

  const overviewRows = modeSummaries.map((m) => [
    `\`${m.id}\``, m.label, `${m.players}p`, `\`${m.rulesVersion}\``,
    m.matches.map((x) => `\`${x.file}\``).join('<br>'), m.frameType,
  ]);

  return `# Frontend Rules & Replay Format Guide

生成时间：${GENERATED_AT}<br>
数据目录：\`${OUT_ROOT}\`<br>
生成器：\`cricket-arena/tools/generate-frontend-showcase.mjs\`

这份文档只描述本次 \`frontend-showcase\` 里真实生成的 14 个回放。字段示例均从生成后的 JSON 直接摘取或按实际文件核实；不要拿旧版训练包或网页缓存格式套用到这批文件。

## 1. 7 个模式总览

| 模式 | 中文名 | 人数 | 规则版本 | 回放文件 | 每帧/回放结构 |
|---|---|---:|---|---|---|
${modeTable(overviewRows)}

通用约定：

- 所有文件都是**未压缩 UTF-8 JSON**，可直接 \`JSON.parse\`。
- 所有将军棋与经典坦克回放都已经展开为完整帧：前端不需要实现 \`delta-v1\` 或稀疏地图补丁解码。
- \`seats[]\` 是显示名与座位的唯一权威顺序；请使用真名（例如 Gemini 4 Hydrogen），不要按文件名猜测。
- \`faults\` 或迷宫的 \`errors/timeouts/disabled\` 在本包全部为 0；若未来非 0，应在封面 demo 中直接排除该回放。

## 2. 将军棋三模式（duel-standard / duel-supply / ffa）

### 2.1 棋盘与回合

- 双人模式地图尺寸由种子确定为 14、18 或 22 的正方形；本次实际文件：
  - \`duel-standard-1.json\`：${ds1.width}×${ds1.height}，${ds1.turns} 回合；
  - \`duel-standard-2.json\`：${bundle.get('duel-standard-2').data.width}×${bundle.get('duel-standard-2').data.height}，${bundle.get('duel-standard-2').data.turns} 回合；
  - \`duel-supply-1.json\`：${dsup1.width}×${dsup1.height}，${dsup1.turns} 回合；
  - \`duel-supply-2.json\`：${bundle.get('duel-supply-2').data.width}×${bundle.get('duel-supply-2').data.height}，${bundle.get('duel-supply-2').data.turns} 回合。
- 四人混战 \`ffa\` 在本地竞技场直接对局中固定为 ${ffa1.width}×${ffa1.height}，600 回合上限。
- 地形类型只有四种：\`plain\`（平地）、\`mountain\`（山地，不可进入）、\`city\`（城市）、\`general\`（主将/主城格）。
- 产兵以冻结引擎为准：己方主将和城市每 2 回合 +1；己方全部领地每 50 回合再 +1。也就是说 1 座城的产能约等于 25 块普通地（城市 0.5 兵/回合，普通地 0.02 兵/回合）。本包使用的 node-kit 竞技场规则没有训练工作区 v2/v3 的 1100/1200/1400 决战时刻。
- 移动攻击遵循将军棋结算：默认除留守 1 兵外全部出动，split 时派出 \`floor(army/2)\`；攻击兵力必须**严格大于**防守兵力才占领，相等时防守方守住且防守格变 0 兵。
- 主将/主城被夺后，被斩方全部领地转归攻击方且兵力减半上取整。

### 2.2 回放 JSON 结构

这批文件已经把竞技场内部的 \`delta-v1\` 展开：

\`\`\`json
{
  "frameEncoding": "expanded-frames-v1",
  "sourceFrameEncoding": "delta-v1",
  "frameCount": ${ds1.frameCount},
  "frames": [
    {"turn": 0, "cells": ["..."]}
  ]
}
\`\`\`

- \`frames[i].turn\` 是真实回合号；本包 stride=1，逐回合完整记录。
- \`frames[i].cells\` 按**行优先 row-major** 排列，索引为 \`row * width + col\`。
- 每格精确字段：

\`\`\`json
${oneLine(dsCell)}
\`\`\`

字段含义：

- \`terrain\`: \`plain | mountain | city | general\`。
- \`owner\`: \`-1\` 表示中立或山地；否则是座位号（双人 \`0/1\`，四人 \`0/1/2/3\`）。注意本格式不把山地写成 \`-2\`，山地靠 \`terrain:"mountain"\` 判断。
- \`army\`: 这一格当前兵力；山地通常为 0。
- \`supplied\`: 双人原版中，所有己方格为 true，中立/山地为 false；双人断粮中，只有仍与己方主将通过同色正交连通格相连的己方格为 true；四人混战引擎没有断粮机制，本字段恒为 true（包括中立格，渲染时应忽略中立格上的它）。
- \`visible\`: 每个座位一个布尔值。双人是 \`[seat0可见, seat1可见]\`，四人是四项。回放本身是上帝视角全量真相，\`visible\` 只用于画雾或做选手视角封面，不影响 \`owner/army\` 的完整性。

断粮实际样例（来自 \`duel-supply-1.json\` 第 1 帧）：

\`\`\`json
${oneLine(dsSupplyCell)}
\`\`\`

四人实际样例（来自 \`ffa-1.json\` 初始帧）：

\`\`\`json
${oneLine(ffaCell)}
\`\`\`

### 2.3 duel-supply 断粮规则

\`duel-supply\` 与 \`duel-standard\` 共用同一冻结将军棋内核，差别只在供给 eligibility：从每个存活主将出发，沿**同 owner、上下左右**连通的格子才是 supplied。被切断的己方格在 \`supplied=false\` 时不参与产兵（既不吃城市/主将 +1，也不吃全领地 +1）。前端渲染建议：

- 正常 supplied 格用座位主色；
- \`owner>=0 && supplied=false\` 的格降低饱和度或加斜线/断链图标；
- 不要用 \`visible\` 反推 supplied，二者是独立信息。

### 2.4 ffa 四人名次

本次 \`ffa\` 使用 \`${ffa1.rules}\`，四人同图混战。名次按 Arena 直接对局实现：被淘汰者排在存活者之后，淘汰越晚越好；仍未淘汰或同回合淘汰时先比领地数，再比总兵力，完全相同才并列。\`seats[i].rank/land/troops/eliminatedAt\` 已在回放顶层给出，前端不需要重新判定。

## 3. 经典坦克 1v1 拆家（tank-duel）

### 3.1 规则要点

- 网格固定 **26×26**。地形整数编码：\`0\` 空地、\`1\` 砖墙（子弹可打掉）、\`2\` 钢墙（阻挡子弹）、\`3\` 水域（挡坦克不挡子弹）、\`4\` 草丛（可通行、影响雷达隐蔽）、\`5\` 基地。
- 双方基地固定为 2×2：A 在 \`(12,24)\`，B 在 \`(12,0)\`；初始 HP 都是 5。基地被命中后 HP -1，并有 12 拍护盾；HP 到 0 即败。
- 坦克也是 2×2，坐标 \`x/y\` 是左上角整数格；方向编码 \`0=上, 1=右, 2=下, 3=左\`。
- 经典 1v1 是一击毁伤：引擎权威状态使用 \`lives\`（初始 5）而不是多格装甲 HP。为了前端统一画血条，本包在每帧坦克对象里补了展示用 \`hp/maxHp\`：在场上为 \`1/1\`，离场为 \`0/1\`；不要把它误读成四人乱斗的 2 点装甲。
- 坦克被击毁后若还有命，40 拍复活；复活后有 16 拍无敌，主动开火会提前解除保护。
- 子弹每拍飞 3 格，普通子弹同时间最多 1 颗，开火冷却 8 拍；子弹可以打砖、打坦克、打基地，也会与子弹对撞。
- 总时长 1800 拍。先拆掉对方基地或让对方命耗尽者胜；到顶按剩余命数裁决，完全相同才平局。

### 3.2 tank-duel JSON 结构

\`tank-duel-1.json\` 的顶层关键字段是：

\`\`\`json
{
  "mode": "tank-duel",
  "rules": "cricket-arena/tank-duel-2.3.0",
  "mapId": "m1",
  "seed": 202501,
  "winner": ${td1.winner},
  "winnerName": ${oneLine(td1.winnerName)},
  "reason": "base | lives | ticks | error",
  "ticks": ${td1.ticks},
  "stride": 1,
  "frameCount": ${td1.frameCount},
  "moves": [{"move":"up","fire":false}],
  "events": ["..."],
  "frames": ["..."]
}
\`\`\`

\`frames[0]\` 是开局完整快照；之后每个 tick 一帧，且每帧都带完整 \`map\`（本包已展开，不需要用 \`brickBreaks\` 修图）。第一帧的实际结构（地图本体省略显示）：

\`\`\`json
${oneLine({
  tick: tdFrame0.tick,
  map: 'number[26][26]',
  tanks: tdFrame0.tanks,
  bases: tdFrame0.bases,
  bullets: tdFrame0.bullets,
  brickBreaks: tdFrame0.brickBreaks,
  traces: tdFrame0.traces,
})}
\`\`\`

渲染对应关系：

- \`tanks.A/B.x,y,dir\`：2×2 车体左上角与朝向；\`lives\` 剩余命；\`respawnTicks\` 复活倒计时；\`invincibleTicks\` 无敌；\`fireCooldown\` 开火冷却；\`onField\` 是否在场。
- \`bases.A/B.x,y,hp,maxHp,shieldTicks,lastHitTick,alert\`：基地位置、耐久、护盾和警报。
- \`bullets[]\`：当前仍存活子弹，\`dir\` 与坦克方向同编码。
- \`brickBreaks[]\`：这一拍刚被打掉的砖（动画特效用）；地图本身已经更新。
- \`traces[]\`：这一拍子弹轨迹，形状为 \`{owner, dir, cells:[{x,y}...]}\`；做拖尾和命中闪光应优先用它，而不是自己推弹道。

## 4. 经典坦克四人乱斗（tank-brawl）

- 同为 26×26 网格与相同地形编码，但没有基地；四席固定 side \`A/B/C/D\`，出生角分别为左下、左上、右上、右下。
- 每席初始 3 命、2 点装甲 HP。命中造成 1 点伤害并得 1 分；击毁额外 +2 分。HP 到 0 扣 1 命并离场，20 拍后在安全区内复活。
- 600 拍上限。第 200 拍开始缩圈，安全区边界先收 2 格，以后每 50 拍再收 1 格，最多收到第 9 格；第 450 拍进入 finale，第 500 拍雷达常亮。危险区每 10 拍扣 1 装甲。
- 补给按周期预告、落地、过期：类型在 \`rapid\`（速射，80 拍冷却缩短）与 \`repair\`（维修，恢复 1 装甲）间交替。
- 本包通过 \`expandFrames\` 把稀疏地图帧展开，**每帧都有完整 \`map\`**。

\`tank-brawl-1.json\` 初始帧结构（地图本体省略显示）：

\`\`\`json
${oneLine({
  tick: tbFrame0.tick,
  map: 'number[26][26]',
  tanks: tbFrame0.tanks,
  scores: tbFrame0.scores,
  arena: tbFrame0.arena,
  bullets: tbFrame0.bullets,
  brickBreaks: tbFrame0.brickBreaks,
  traces: tbFrame0.traces,
})}
\`\`\`

前端重点：

- \`arena.safeZone = ${oneLine(tbFrame0.arena.safeZone)}\`：用 \`min/max\` 画安全区边框，\`nextShrinkTick\` 做倒计时。
- \`arena.supply\`：补给箱位置、类型、\`appearTick/expireTick/available\`。
- \`scores.A/B/C/D\`：\`points/damage/kills/deaths/status\`；最终名次已在顶层 \`seats[].rank\`。
- \`events[]\` 是稀疏事件流，最多 400 条，含 \`fire/brick/armorHit/frag/death/respawn/zone/supply*/end\`；帧内 \`traces\` 才是一拍子弹轨迹。

## 5. 迷宫坦克 / 坦克动荡（maze-duel / maze-ffa）

### 5.1 为什么不是 frames[]

迷宫坦克是连续 2D 物理游戏：\`x/y\` 是浮点世界坐标，车体朝向 \`heading\` 是 0..4095 的整数角（4096 为一整圈），炮弹会按连续扫掠碰撞在墙上反弹，离开车体保护后也可能自伤。逐帧存完整状态会非常庞大，所以官方格式存**确定性动作流**：

\`\`\`json
{
  "format": "maze-tanks-replay",
  "formatVersion": 1,
  "rulesVersion": "maze-tanks-1.3.0",
  "seed": ${oneLine(md1.seed)},
  "config": ${oneLine(md1.replay.config)},
  "ticks": ${md1.replay.ticks},
  "actions": ["每席一串，1 字符=1 tick"],
  "events": ["稀疏事件"],
  "checkpoints": [[500, "hash"]],
  "result": {"scores": ${oneLine(md1.scores)}, "winner": ${md1.winner}, "roundResults": ["..."]}
}
\`\`\`

实际首个事件（来自 \`maze-duel-1.json\`）：

\`\`\`json
${oneLine(mazeRoundStart)}
\`\`\`

### 5.2 前端重放方法

1. 浏览器加载项目已有的 \`/maze-engine/\` 同一份引擎（不要另写物理近似）。
2. \`createMatch(replay.config)\` 创建初始状态。
3. 对 \`t = 0 .. replay.ticks-1\`：每个席位取 \`replay.actions[seat][t]\`，按 5 bit 动作解码；位定义为 \`1=前进, 2=后退, 4=左转, 8=右转, 16=开火\`，然后调用 \`step(state, actions)\`。
4. 每步后状态就是完整画面：\`state.maze\`、\`state.tanks[].x/y/heading/alive/weapon/charges\`、\`state.shots\`、\`state.mines\`、\`state.crates\`、\`state.beams\`、\`state.chargeBeams\`。
5. 用 \`hashState(state)\` 对照 \`checkpoints\`；最终必须等于 \`replay.result.finalHash\`。不一致说明引擎版本或解码错了，应停止播放而不是硬猜。
6. 字符解码表是 \`0123456789abcdefghijklmnopqrstuv\`，字符下标即动作 bitmask。

### 5.3 规则速查

- 50 tick/s；每格迷宫宽 60 world units，墙厚 6。
- 双人迷宫约 7–10 列 × 6–8 行；四人迷宫约 7–10 列 × 7–10 行，每小局重新生成迷宫与出生点。
- 普通炮弹速度 4.6、寿命 240 tick、最多反弹 5 次；同席最多 5 发，开火冷却 8 tick。
- 道具箱从第 150 tick 首次出现，之后约每 300 tick 刷新；武器包括 \`gatling/laser/frag/missile/mine\`。
- 每场 7 小局。小局最长 2250 tick；最后存活者或击杀最多者赢小局，平局不得分。总分高者赢整场，同分为 \`winner:null\`。
- \`roundResults[]\` 已记录每小局 \`round/winner/reason/ticks\`；顶层 \`scores\` 是总小局分。

本次迷宫文件：

- \`maze-duel-1.json\`：${md1.ticks} tick，比分 ${md1.scores.join(':')}，胜者席位 ${md1.winner}。
- \`maze-ffa-1.json\`：${mf1.ticks} tick，比分 ${mf1.scores.join(':')}，胜者席位 ${mf1.winner}。

## 6. 推荐渲染取舍

- 封面 demo 不要逐格写实重画所有文本；将军棋用 ownership 色块 + army 数字 + city/general 图标即可，坦克用矢量车体/炮弹/拖尾。
- 所有模式都已在回放中保存真实座位。做旋转视角时不要改变 \`seats[]\` 原始顺序，只改变 camera transform。
- 如果只需要 15–30 秒封面，可按真实时间抽帧播放，但不要跳读事件：坦克的 \`traces/events\` 与迷宫的击杀事件是爆炸、护盾、补给高光的主要来源。
`;
}

function expectedFiles() {
  const files = [];
  for (const mode of MODE_ORDER) for (const n of [1, 2]) files.push(`${mode}-${n}`);
  return files;
}

function validateReplay(key, data) {
  const problems = [];
  const mode = key.replace(/-[12]$/, '');
  if (data.mode !== mode) problems.push(`mode ${data.mode} != ${mode}`);
  const seatNames = (data.seats || []).map((s) => s.name);
  if (seatNames.some((name) => !name || /anonymous|bot[-_ ]?\d/i.test(name))) problems.push('anonymous seat name');

  if (Array.isArray(data.faults) && data.faults.some((n) => n !== 0)) problems.push('nonzero faults ' + JSON.stringify(data.faults));
  if ((data.seats || []).some((s) => (s.errors || 0) !== 0 || (s.timeouts || 0) !== 0 || s.disabled)) problems.push('maze bot errors/timeouts/disabled');
  if ((data.seats || []).some((s) => (s.faults || 0) !== 0)) problems.push('seat faults');

  if (mode.startsWith('maze-')) {
    if (!data.replay || data.replay.format !== 'maze-tanks-replay') problems.push('missing maze replay');
    else {
      const players = mode === 'maze-ffa' ? 4 : 2;
      if (!Array.isArray(data.replay.actions) || data.replay.actions.length !== players) problems.push('maze action seat count');
      else if (data.replay.actions.some((a) => typeof a !== 'string' || a.length !== data.replay.ticks)) problems.push('maze action length mismatch');
      if (!Array.isArray(data.roundResults) || data.roundResults.length !== 7) problems.push('maze rounds != 7');
    }
  } else {
    if (!Array.isArray(data.frames) || data.frames.length < 2) problems.push('missing frames');
    if (data.frameCount !== data.frames.length) problems.push('frameCount mismatch');
    if (mode === 'tank-duel' || mode === 'tank-brawl') {
      if (data.frames.some((f) => !Array.isArray(f.map) || f.map.length !== 26 || f.map.some((row) => row.length !== 26))) problems.push('tank frame map missing/not 26x26');
      if (!Array.isArray(data.events)) problems.push('missing events');
    } else {
      const cells = data.width * data.height;
      if (data.frames.some((f) => !Array.isArray(f.cells) || f.cells.length !== cells)) problems.push('generals frame cells missing/wrong size');
    }
  }
  return problems;
}

function summarizeSaved(mode, key, file, bytes, data) {
  const base = {
    file: 'replays/' + file,
    bytes,
    seats: (data.seats || []).map((s) => ({seat: s.seat, side: s.side, name: s.name, id: s.id, rank: s.rank})),
    result: data.result,
    seed: data.seed,
    frameCount: data.frameCount,
  };
  if (mode.startsWith('maze-')) {
    base.rounds = data.rounds;
    base.ticks = data.ticks;
    base.scores = data.scores;
    base.winner = data.winner;
    base.winnerName = data.winnerName;
  } else if (mode === 'tank-duel' || mode === 'tank-brawl') {
    base.ticks = data.ticks;
    base.mapId = data.mapId;
    base.winner = data.winnerName || data.winner || null;
    if (mode === 'tank-brawl') base.stopReason = data.stopReason;
  } else {
    base.turns = data.turns;
  }
  return base;
}

async function main() {
  if (!fs.existsSync(path.join(ROOT, 'web')) || !fs.existsSync(path.join(ROOT, 'training'))) {
    throw new Error('unexpected repository layout; refusing to write showcase');
  }
  fs.mkdirSync(REPLAY_DIR, {recursive: true});

  console.log('[showcase] loading season roster and live standings');
  const roster = loadSeasonRoster();
  const standings = computeLiveStandings(roster);
  standings['tank-duel'] = tankDuelVerificationTable(roster);

  const selected = {};
  for (const mode of MODE_ORDER) {
    selected[mode] = selectBots(roster, standings[mode], mode, MODE_META[mode].count);
    console.log(`[showcase] ${mode}: ${selected[mode].map((e) => e.name).join(' / ')}`);
  }

  const jobs = new Map();
  jobs.set('duel-standard', await runGenerals('duel-standard', selected['duel-standard'], [
    {order: [0, 1], candidates: [12495, 12363, 12088, 12456, 12276]},
    {order: [1, 0], candidates: [12341, 12276, 12649, 12108, 12495]},
  ]));
  jobs.set('duel-supply', await runGenerals('duel-supply', selected['duel-supply'], [
    {order: [0, 1], candidates: [12363, 12428, 12518, 12638, 12729]},
    {order: [1, 0], candidates: [12385, 12251, 12448, 12502, 12655]},
  ]));
  jobs.set('ffa', await runFfa(selected.ffa));
  jobs.set('tank-duel', await runTankDuel(selected['tank-duel']));
  jobs.set('tank-brawl', await runTankBrawl(selected['tank-brawl']));
  jobs.set('maze-duel', await runMaze('maze-duel', selected['maze-duel'], [
    {seed: 'showcase-duel-a', order: [0, 1]},
    {seed: 'showcase-duel-b', order: [1, 0]},
  ]));
  jobs.set('maze-ffa', await runMaze('maze-ffa', selected['maze-ffa'], [
    {seed: 'showcase-ffa-a', order: [0, 1, 2, 3]},
    {seed: 'showcase-ffa-b', order: [1, 2, 3, 0]},
  ]));

  const bundle = new Map();
  const problems = [];
  for (const mode of MODE_ORDER) {
    const matches = jobs.get(mode);
    if (!matches || matches.length !== 2) throw new Error(`${mode} generated ${matches ? matches.length : 0}/2 matches`);
    for (const [index, data] of matches.entries()) {
      const key = `${mode}-${index + 1}`;
      const file = `${key}.json`;
      const abs = path.join(REPLAY_DIR, file);
      const bytes = writeJson(abs, data);
      const parsed = readJson(abs);
      const issues = validateReplay(key, parsed);
      problems.push(...issues.map((x) => `${key}: ${x}`));
      bundle.set(key, {key, mode, file, abs, bytes, data: parsed});
      console.log(`[showcase] wrote ${key} (${(bytes / 1024 / 1024).toFixed(2)} MiB)`);
    }
  }

  const expected = expectedFiles();
  const actual = [...bundle.keys()].sort();
  if (JSON.stringify(actual) !== JSON.stringify(expected.sort())) problems.push('expected replay file set mismatch');
  if (problems.length) throw new Error('showcase validation failed:\n' + problems.join('\n'));

  const modeSummaries = MODE_ORDER.map((mode) => {
    const first = bundle.get(`${mode}-1`).data;
    const rows = [1, 2].map((n) => {
      const item = bundle.get(`${mode}-${n}`);
      return summarizeSaved(mode, item.key, item.file, item.bytes, item.data);
    });
    return {
      id: mode,
      label: MODE_META[mode].label,
      players: MODE_META[mode].players,
      rulesVersion: first.rules,
      frameType: MODE_META[mode].frameType,
      selectedBots: selected[mode].map((e) => ({id: e.id, name: e.name, sha256: e.sha256})),
      rankingSource: mode === 'tank-duel'
        ? 'contestant-runs verified full-sweep challenge_summary (archive track)'
        : mode.startsWith('maze-')
          ? 'artifacts/arena/maze-matches.json live standings'
          : 'artifacts/arena/matches.json live standings',
      rankingEvidence: (standings[mode] || []).slice(0, MODE_META[mode].count + 2).map((r) => ({
        name: r.name,
        id: r.id,
        rank: r.rank,
        elo: r.elo,
        rating: r.rating,
        avgPoints: r.avgPoints,
        played: r.played,
        challengeRate: r.rate,
      })),
      matches: rows,
    };
  });

  const index = {
    schema: 'cricket-arena/frontend-showcase-index/1',
    generatedAt: GENERATED_AT,
    generator: 'cricket-arena/tools/generate-frontend-showcase.mjs',
    outputRoot: OUT_ROOT,
    replayCount: bundle.size,
    validation: {replayFiles: 14, botFaults: 0, expandedFrames: true, namedSeason1Bots: true},
    modes: modeSummaries,
  };
  writeJson(path.join(OUT_ROOT, 'index.json'), index, true);

  const doc = makeDocumentation(bundle, modeSummaries);
  fs.writeFileSync(path.join(OUT_ROOT, 'FRONTEND_RULES_AND_REPLAY_SPEC.md'), doc, 'utf8');

  console.log('\n[showcase] summary');
  for (const mode of modeSummaries) {
    for (const [i, match] of mode.matches.entries()) {
      const metric = mode.id.startsWith('maze-') ? `${match.rounds} rounds/${match.ticks} ticks` : mode.id.startsWith('tank-') ? `${match.ticks} ticks` : `${match.turns} turns`;
      console.log(`${mode.id}-${i + 1}\t${mode.selectedBots.map((b) => b.name).join(' / ')}\t${metric}\t${(match.bytes / 1024 / 1024).toFixed(2)} MiB`);
    }
  }
  console.log(`[showcase] OK: ${bundle.size}/14 replay files, 0 bot faults, output ${OUT_ROOT}`);
}

main().catch((error) => {
  console.error(error && error.stack ? error.stack : error);
  process.exitCode = 1;
});
