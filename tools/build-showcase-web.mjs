#!/usr/bin/env node
// 把 frontend-showcase 里的 14 场示例回放压成网页直接能用的小文件，写到 web/showcase/。
//
//   node tools/build-showcase-web.mjs [示例包目录]
//
// 示例包默认在仓库旁边的 ../frontend-showcase（由 tools/generate-frontend-showcase.mjs 生成）。
// 网页上的封面、大厅预览和观战室都只播这批示例对局，不再读实时接口。
//
//   将军棋  原文件每回合存整盘格子对象（最大 18 MB），这里改成「第 0 回合整盘 + 之后每回合只记变了的格子」
//   坦克    原文件每拍都带整张 26×26 地图，这里只在地图变了的那一拍留地图（和 /api/tanks/brawl/replay 同一格式）
//   迷宫    本来就只存动作流，原样带上，网页用同一份引擎重算并逐段校验哈希
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.resolve(process.argv[2] || path.join(ROOT, '..', 'frontend-showcase'));
const OUT = path.join(ROOT, 'web', 'showcase');

const index = JSON.parse(fs.readFileSync(path.join(SRC, 'index.json'), 'utf8'));
fs.mkdirSync(OUT, {recursive: true});

const MODE = {
  'duel-standard': {game: 'generals', label: '1v1 原版'},
  'duel-supply': {game: 'generals', label: '1v1 断粮'},
  ffa: {game: 'generals', label: '四人混战'},
  'tank-duel': {game: 'tanks', label: '1v1 拆家'},
  'tank-brawl': {game: 'tanks', label: '四人乱斗'},
  'maze-duel': {game: 'maze', label: '1v1 对决'},
  'maze-ffa': {game: 'maze', label: '四人乱斗'},
};
const TER = {plain: 0, mountain: 1, city: 2, general: 3};

const write = (name, obj) => {
  const text = JSON.stringify(obj);
  fs.writeFileSync(path.join(OUT, name), text);
  return text.length;
};

function buildGenerals(r, key) {
  const N = r.width * r.height, frames = r.frames;
  if (!frames?.length || frames[0].cells.length !== N) throw new Error(`${key}: 帧格式对不上`);
  // code = 地形×16 + (owner+1)×2 + supplied
  const code = (c) => (TER[c.terrain] ?? 0) * 16 + (c.owner + 1) * 2 + (c.supplied && c.owner >= 0 ? 1 : 0);
  const c0 = frames[0].cells.map(code), a0 = frames[0].cells.map((c) => c.army || 0);
  const d = [];
  let pc = c0, pa = a0;
  for (let f = 1; f < frames.length; f++) {
    const cells = frames[f].cells, row = [], nc = new Array(N), na = new Array(N);
    for (let i = 0; i < N; i++) {
      const k = code(cells[i]), a = cells[i].army || 0;
      nc[i] = k; na[i] = a;
      if (k !== pc[i] || a !== pa[i]) row.push(i, k, a);
    }
    d.push(row);
    pc = nc; pa = na;
  }
  // 胜者：双人局最后一帧还有地的那一家；四人局按顶层名次
  const last = frames[frames.length - 1].cells, land = r.seats.map(() => 0);
  for (const c of last) if (c.owner >= 0) land[c.owner]++;
  let winner = -1;
  if (r.seats.length === 2) { if (land[0] && !land[1]) winner = 0; else if (land[1] && !land[0]) winner = 1; }
  else { const top = r.seats.find((s) => s.rank === 1); winner = top ? top.seat : -1; }
  const turn = frames[frames.length - 1].turn;
  const result = r.seats.length === 2
    ? (winner >= 0 ? `第 ${turn} 回合，${r.seats[winner].name} 夺下对方主城` : r.result)
    : (winner >= 0 ? `${turn >= (r.maxTurns || 600) ? `打满 ${turn} 回合` : `第 ${turn} 回合收官`}，${r.seats[winner].name} 排第一` : r.result);
  return {
    enc: 'showcase-generals-1', id: key, mode: r.mode, rules: r.rules, seed: r.seed,
    width: r.width, height: r.height, winner, result,
    seats: r.seats.map((s) => ({name: s.name, seat: s.seat, id: s.id, rank: s.rank ?? (winner < 0 ? null : s.seat === winner ? 1 : 2), land: s.land, troops: s.troops, eliminatedAt: s.eliminatedAt})),
    turns: frames.map((f) => f.turn), c0, a0, d,
  };
}

function buildTanks(r, key) {
  const frames = [];
  let prev = '';
  for (const f of r.frames) {
    const m = JSON.stringify(f.map), out = {...f};
    if (m === prev) delete out.map;
    prev = m;
    frames.push(out);
  }
  const duel = r.mode === 'tank-duel';
  const seats = r.seats.map((s) => {
    const o = {name: s.name, model: s.name, id: s.id, side: s.side, seat: s.seat};
    if (duel) {
      const lastT = r.frames[r.frames.length - 1].tanks[s.side], lastB = r.frames[r.frames.length - 1].bases[s.side];
      Object.assign(o, {rank: r.winner === s.seat ? 1 : r.winner == null ? 1 : 2, lives: lastT.lives, baseHp: lastB.hp});
    } else {
      Object.assign(o, {rank: s.rank, points: s.points, kills: s.kills, deaths: s.deaths, damage: s.damage, status: s.status});
    }
    return o;
  });
  const winnerSeat = duel ? r.winner : (r.seats.find((s) => s.rank === 1) || {}).seat ?? -1;
  return {
    enc: 'showcase-tanks-1', ok: true, id: key, mode: r.mode, rules: r.rules, title: r.title,
    result: r.result, reason: r.reason, winner: winnerSeat ?? -1, winnerName: r.winnerName || (seats[winnerSeat] || {}).name || '',
    mapId: r.mapId, seed: r.seed, width: r.width || 26, height: r.height || 26,
    ticks: r.ticks, sampled: false, stride: 1, seats, events: r.events, frames,
  };
}

function buildMaze(r, key) {
  const players = r.seats.length;
  const result = players === 2
    ? `${r.seats[0].name} ${r.scores[0]} : ${r.scores[1]} ${r.seats[1].name}`
    : `${r.winnerName || r.seats[r.winner]?.name || ''} 拿下 ${r.scores[r.winner] ?? 0} 小局`;
  return {
    enc: 'showcase-maze-1', id: key,
    match: {
      id: key, mode: players === 2 ? 'duel' : 'ffa', rules: r.rules, rulesVersion: r.rulesVersion, seed: r.seed,
      seats: r.seats.map((s) => ({name: s.name, id: s.id, seat: s.seat})),
      scores: r.scores, winner: r.winner, winnerName: r.winnerName, roundResults: r.roundResults, ticks: r.ticks, result,
    },
    replay: r.replay,
  };
}

const games = {generals: [], tanks: [], maze: []};
let total = 0;
for (const mode of index.modes) {
  const meta = MODE[mode.id];
  if (!meta) { console.warn(`跳过未知模式 ${mode.id}`); continue; }
  mode.matches.forEach((m, n) => {
    const key = `${mode.id}-${n + 1}`;
    const r = JSON.parse(fs.readFileSync(path.join(SRC, m.file), 'utf8'));
    const faults = Array.isArray(r.faults) ? r.faults.reduce((a, b) => a + b, 0) : (r.faults || 0);
    const mazeBad = (r.seats || []).some((s) => s.errors || s.timeouts || s.disabled);
    if (faults || mazeBad) { console.warn(`${key} 有 bot 出错，不放进示例`); return; }
    const data = meta.game === 'generals' ? buildGenerals(r, key) : meta.game === 'tanks' ? buildTanks(r, key) : buildMaze(r, key);
    const bytes = write(`${key}.json`, data);
    total += bytes;
    const seats = meta.game === 'maze' ? data.match.seats : data.seats;
    games[meta.game].push({
      id: key, mode: mode.id, modeLabel: meta.label, players: mode.players, rules: mode.rulesVersion,
      file: `/showcase/${key}.json`, bytes,
      title: r.title || `${mode.label} · ${seats.map((s) => s.name).join(' / ')}`,
      result: meta.game === 'maze' ? data.match.result : data.result,
      winner: meta.game === 'maze' ? data.match.winner : data.winner,
      seed: r.seed, mapId: r.mapId ?? null,
      length: meta.game === 'generals' ? r.turns : r.ticks,
      seats: seats.map((s) => ({name: s.name, id: s.id, seat: s.seat, side: s.side, rank: s.rank})),
    });
    console.log(`${key.padEnd(18)} ${String((bytes / 1024).toFixed(0)).padStart(6)} KB  ← ${(m.bytes / 1024 / 1024).toFixed(1)} MB`);
  });
}
const idx = {
  schema: 'cricket-arena/showcase-web/1', builtAt: new Date().toISOString(),
  source: {generatedAt: index.generatedAt, generator: index.generator},
  ranking: Object.fromEntries(index.modes.map((m) => [m.id, m.rankingEvidence || []])),
  games,
};
write('index.json', idx);
console.log(`共 ${Object.values(games).flat().length} 场，${(total / 1024 / 1024).toFixed(2)} MB → ${path.relative(ROOT, OUT)}`);
