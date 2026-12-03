#!/usr/bin/env node
// 擂台机封面的四场对局，写到 web/machine/featured/cover-*.json（和 web/showcase/ 同一种压缩格式）。
//
//   node tools/build-machine-cover.mjs
//
//   将军棋 1  GPT-6 Astra 对 GPT-6.1 Sol，种子 42（最开始那版封面的对阵）
//   将军棋 2  GPT-5.6 Sol 对 GPT-6 Astra，种子 12087
//             两场都是现在引擎上重打的新对局（当时的回放帧已回收、引擎也更新过），照实写种子和结果；
//             画面左右镜像，让灰方（0 号席）在左上、橙方（1 号席）在右下。规则对称，镜像不改变对局。
//   迷宫坦克  #165594，IronGuard 对 ApexDrift 种子 duel-u5c（上一版封面那场），重打后终局哈希和存档一致；
//             这两个陪练 bot 分别是 SWE-2 和 Kimi K3.1 Pro 跑出来的，封面上显示模型名（只改显示名，回放和 bot 本身不动）
//   坦克大战  #2DAF10，四人乱斗 crossroads 种子 171：MiniMax M78 Max / DeepSeek V4.1 Flash / Grok 4.7 / Gemini 4 Hydrogen
//             （都是第一赛季的参赛 bot），重打后和存档逐项对得上
//
// 所有 bot 代码按 sha256 钉死；有人一步没走、或者重打结果和存档对不上，就拒绝生成。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {fileURLToPath, pathToFileURL} from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'web', 'machine', 'featured');
const {runMatchTask} = await import(pathToFileURL(path.join(ROOT, 'node-kit', 'lib', 'direct-match.mjs')).href);

const BOTS = {
  astra: {id: 'trial-astra-high', name: 'GPT-6 Astra', api: 'show1', file: 'starter/training/legacy/bots/trial-astra-high.js', sha256: '94507a387c573164b95b9bae0fd45939fa0abe6cd8d32ba09eeb0e456bd3c475'},
  sol61: {id: 'trial-sol61-high', name: 'GPT-6.1 Sol', api: 'show1', file: 'starter/training/legacy/bots/trial-sol61-high.js'},
  sol: {id: 'coach:sol', name: 'GPT-5.6 Sol', file: 'starter-standard/coaches/sol.js', sha256: 'ce76ab0ecda8998fc60d7249e1ddacbe48e7ea2d1b3ac7f7e4278c6107a05dc7'},
  minimax: {id: 'minimax-m78-max', name: 'MiniMax M78 Max', file: 'entries/season-1/minimax-m78-max/tank-brawl/bot.js', sha256: 'ef2b5da354b8a7b31a1270bd284ddf02967733f1e4a91b1e290c62d852391fe5'},
  deepseek: {id: 'deepseek-v4.1-flash-1017', name: 'DeepSeek V4.1 Flash', file: 'entries/season-1/deepseek-v4.1-flash-1017/tank-brawl/bot.js', sha256: '8656b793fdb0151e710160ed4985af838b20dad122093f655d3f6c64242a35c0'},
  grok: {id: 'grok-4.7-xhigh', name: 'Grok 4.7', file: 'entries/season-1/grok-4.7-xhigh/tank-brawl/bot.js', sha256: 'a25c5025a8ed5837f3dea5eb2ebeeacffd606b43a5ae1688ff3d18821836feb8'},
  gemini: {id: 'gemini-4-hydrogen-xhigh', name: 'Gemini 4 Hydrogen', file: 'entries/season-1/gemini-4-hydrogen-xhigh/tank-brawl/bot.js', sha256: '6bae70defdcd001f7db834f99f30dbd279339ef4488c2a6a1f8ef0cc26d57ad3'},
  iron: {id: 'iron-guard', name: 'IronGuard', label: 'SWE-2', file: 'games/maze-tanks/bots/iron-guard.mjs', short: '2d34942c20e07b40'},
  apexDrift: {id: 'apex-drift', name: 'ApexDrift', label: 'Kimi K3.1 Pro', file: 'games/maze-tanks/bots/apex-drift.mjs', short: 'c19bbcf7d32e3a6f'},
};
function source(key) {
  const b = BOTS[key], code = fs.readFileSync(path.join(ROOT, b.file), 'utf8');
  const sha = crypto.createHash('sha256').update(code).digest('hex');
  if (b.sha256 && sha !== b.sha256) throw new Error(`${b.file} sha256 对不上（${sha}）`);
  if (b.short && !sha.startsWith(b.short)) throw new Error(`${b.file} 和存档里的 bot 不是同一份（${sha.slice(0, 16)}）`);
  return {id: b.id, name: b.name, code, sha256: sha, ...(b.api ? {api: b.api} : {})};
}
const write = (name, obj) => {
  const text = JSON.stringify(obj);
  fs.writeFileSync(path.join(OUT, name), text);
  return `${name}  ${(text.length / 1024).toFixed(0)} KB`;
};

// ---------------------------------------------------------------- 将军棋
const TER = {plain: 0, mountain: 1, city: 2, general: 3};
const code = (c) => (TER[c.terrain] ?? 0) * 16 + (c.owner + 1) * 2 + (c.supplied && c.owner >= 0 ? 1 : 0);
async function generals(name, seed, keys, expect) {
  const m = await runMatchTask({track: 'duel-standard', seed, sources: keys.map(source)});
  const idle = m.seats.filter((x) => !(x.acted > 0)).map((x) => x.name);
  if (idle.length) throw new Error(`种子 ${seed}：有选手一步都没走（接口没接上）：${idle.join('、')}`);
  if (m.turns !== expect.turns) throw new Error(`种子 ${seed}：打了 ${m.turns} 回合，和挑的时候（${expect.turns}）不一样`);
  const W = m.width, H = m.height, N = W * H;
  const mirror = (i) => Math.floor(i / W) * W + (W - 1 - (i % W)); // 左右镜像
  const cells = m.frameBase.cells.map((c) => ({...c}));
  const pc = new Array(N), pa = new Array(N);
  for (let i = 0; i < N; i++) { pc[mirror(i)] = code(cells[i]); pa[mirror(i)] = cells[i].army || 0; }
  const c0 = pc.slice(), a0 = pa.slice(), turns = [m.frameBase.turn ?? 0], d = [];
  for (const delta of m.frameDeltas) {
    for (const [i, c] of delta.changes) cells[i] = c;
    const row = [];
    for (let i = 0; i < N; i++) {
      const j = mirror(i), k = code(cells[i]), a = cells[i].army || 0;
      if (k !== pc[j] || a !== pa[j]) { row.push(j, k, a); pc[j] = k; pa[j] = a; }
    }
    d.push(row);
    turns.push(delta.turn);
  }
  const land = [0, 0];
  for (const c of cells) if (c.owner >= 0) land[c.owner]++;
  const winner = land[0] && !land[1] ? 0 : land[1] && !land[0] ? 1 : -1;
  if (winner !== expect.winner) throw new Error(`种子 ${seed}：胜者对不上`);
  const names = keys.map((k) => BOTS[k].name), last = turns[turns.length - 1];
  return write(name, {
    enc: 'showcase-generals-1', id: `cover-${seed}`, mode: 'duel-standard', rules: m.rules, seed, mirrored: 'x',
    width: W, height: H, winner, result: `第 ${last} 回合，${names[winner]} 夺下对方主城`,
    title: `${names[0]} 对 ${names[1]}（种子 ${seed}）`,
    note: '现在引擎上重打的一场（当时的回放帧已回收）；画面左右镜像，灰方在左上、橙方在右下。',
    seats: keys.map((k, i) => ({name: BOTS[k].name, seat: i, id: BOTS[k].id, rank: i === winner ? 1 : 2})),
    turns, c0, a0, d,
  });
}

// ---------------------------------------------------------------- 坦克大战 #2DAF10
async function tanks() {
  const keys = ['minimax', 'deepseek', 'grok', 'gemini'];
  const m = await runMatchTask({track: 'tank-brawl', seed: 171, mapId: 'crossroads', sources: keys.map(source)});
  // 存档（artifacts/arena/matches.json 里的 2daf1082b143b9fc）：520 拍、214 条事件、各车名次/积分/击毁/阵亡
  const want = {ticks: 520, events: 214, seats: [['A', 3, 9, 2, 3], ['B', 2, 11, 3, 3], ['C', 4, 0, 0, 3], ['D', 1, 24, 6, 2]]};
  const got = {ticks: m.ticks, events: (m.events || []).length, seats: m.seats.map((s) => [s.side, s.rank, s.points, s.kills, s.deaths])};
  if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error('坦克 #2DAF10 重打结果和存档对不上：' + JSON.stringify(got));
  const frames = [];
  let prev = '';
  for (const f of m.frames) { const s = JSON.stringify(f.map), o = {...f}; if (s === prev) delete o.map; prev = s; frames.push(o); }
  const seats = m.seats.map((s) => ({name: s.name, model: s.name, id: s.id, side: s.side, seat: s.seat,
    rank: s.rank, points: s.points, kills: s.kills, deaths: s.deaths, damage: s.damage, status: s.status}));
  const winnerSeat = (m.seats.find((s) => s.rank === 1) || {}).seat ?? -1;
  return write('cover-tanks.json', {
    enc: 'showcase-tanks-1', ok: true, id: '2daf1082b143b9fc', mode: 'tank-brawl', rules: m.rules, title: m.title,
    result: m.result, winner: winnerSeat, winnerName: (seats[winnerSeat] || {}).name || '',
    mapId: 'crossroads', seed: 171, width: m.width || 26, height: m.height || 26,
    ticks: m.ticks, sampled: false, stride: 1, seats, events: m.events, frames,
  });
}

// ---------------------------------------------------------------- 迷宫坦克 #165594
async function maze() {
  const keys = ['iron', 'apexDrift'];
  const m = await runMatchTask({track: 'maze-duel', seed: 'duel-u5c', sources: keys.map(source)});
  const r = m.result;
  // 存档（artifacts/arena/maze-matches.json 里的 165594ac365594）：0:6、5570 拍、终局哈希 54cfb6c16f91d913
  if (r.finalHash !== '54cfb6c16f91d913' || r.ticks !== 5570) throw new Error('迷宫 #165594 重打结果和存档对不上：' + r.finalHash);
  const names = keys.map((k) => BOTS[k].label || BOTS[k].name);
  return write('cover-maze.json', {
    enc: 'showcase-maze-1', id: '165594ac365594',
    match: {
      id: '165594ac365594', mode: 'duel', rules: 'cricket-arena/maze-tanks-1.3.0/duel', rulesVersion: r.rulesVersion, seed: 'duel-u5c',
      seats: keys.map((k, i) => ({name: names[i], id: BOTS[k].id, seat: i})),
      scores: r.scores, winner: r.winner, winnerName: names[r.winner], roundResults: r.roundResults, ticks: r.ticks,
      result: `${names[0]} ${r.scores[0]} : ${r.scores[1]} ${names[1]}`,
    },
    replay: m.replay,
  });
}

console.log(await generals('cover-generals-1.json', 42, ['astra', 'sol61'], {turns: 420, winner: 0}));
console.log(await generals('cover-generals-2.json', 12087, ['sol', 'astra'], {turns: 921, winner: 1}));
console.log(await tanks());
console.log(await maze());
