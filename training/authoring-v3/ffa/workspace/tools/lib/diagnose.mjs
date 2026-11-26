import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import {roster} from './common.mjs';

// Turn a batch of finished games into sentences an author can act on. "胜率
// 43%" is a number; "对铁壁时你 58:12 领先领地，却在第 900 回合前没去打主城，
// 最后被反推" is a diagnosis. Everything here is derived from recorded games:
// nothing is invented when a signal is missing, the line is simply omitted.

const TIER_LABEL = {rookie: '入门', midline: '中位线', strong: '强敌'};
const nameOf = id => roster().opponents.find(item => item.id === id)?.name ?? id;
const tierOf = id => roster().opponents.find(item => item.id === id)?.tier ?? null;
const pct = value => value === null || value === undefined ? '-' : (value * 100).toFixed(1) + '%';

// frames are snapshot() objects: owners/armies/generals/cities are base64
// typed arrays, so counts have to be decoded rather than read as text.
function decode(b64, Bytes) {
  const buf = Buffer.from(b64 || '', 'base64');
  const view = new Bytes(buf.buffer, buf.byteOffset, Math.floor(buf.length / Bytes.BYTES_PER_ELEMENT));
  return view;
}

function boardOf(frame, size) {
  const owners = decode(frame.o, Int8Array);
  const armies = decode(frame.a, Uint32Array);
  const generals = decode(frame.g, Uint8Array);
  const cities = decode(frame.c, Uint8Array);
  return {owners, armies, generals, cities, size, turn: frame.t};
}

function stats(frame, seat, size) {
  const {owners, armies, generals, cities} = boardOf(frame, size);
  let land = 0, army = 0, generalCells = [];
  for (let i = 0; i < owners.length; i++) {
    if (owners[i] !== seat) continue;
    land++;
    army += armies[i];
    if (generals[i]) generalCells.push(i);
  }
  return {land, army, generalCells, cities: cities.reduce((n, c, i) => n + (c && owners[i] === seat ? 1 : 0), 0)};
}

export function loadReplay(replayFile) {
  return JSON.parse(zlib.gunzipSync(fs.readFileSync(replayFile)).toString('utf8'));
}

// One game -> the handful of facts that make it explainable.
function describeGame(game, replay) {
  const seat = game.seats.indexOf('current');
  if (seat < 0) return null;
  const rivals = game.seats.filter((_, i) => i !== seat);
  const size = game.size;
  const facts = {id: game.id, seat, seats: game.seats, rivals, size, seed: game.requested_seed, turns: game.turns,
    reason: game.reason, winner: game.winner, ranks: game.ranks, won: game.winner === seat,
    points: game.ranks.reduce((sum, other, i) => i === seat ? sum : sum +
      (game.ranks[seat] < other ? 1 : game.ranks[seat] === other ? 0.5 : 0), 0)};

  if (replay?.frames?.length) {
    const seat = game.seats.indexOf('current');
    // If we were eliminated, the final frame shows us owning nothing. The
    // interesting board is the last frame we were still alive: that is where a
    // land lead that was never converted into a general attack is visible.
    let lastAlive = replay.frames.at(-1);
    for (let i = replay.frames.length - 1; i >= 0; i--) {
      const owner = decode(replay.frames[i].o, Int8Array);
      if (owner.includes(seat)) { lastAlive = replay.frames[i]; break; }
    }
    const hover = stats(lastAlive, seat, size);
    const last = replay.frames.at(-1);
    const mine = stats(last, seat, size);
    const enemies = rivals.map(id => {
      const rivalSeat = game.seats.indexOf(id);
      const other = stats(lastAlive, rivalSeat, size);
      return {id, seat: rivalSeat, land: other.land, army: other.army, cities: other.cities,
        alive: !(lastAlive.eliminated?.[rivalSeat])};
    }).filter(e => e.alive);
    facts.land = hover.land;
    facts.army = hover.army;
    facts.finalLand = mine.land;
    facts.general = hover.generalCells[0] ?? null;
    facts.enemies = enemies;
    facts.aliveAtEnd = mine.land > 0;
    // Capture events tell us who eliminated whom, and when. That is the turn the
    // lead changed, which is the single most useful line for an author.
    const captures = (replay.frames || []).flatMap(frame => (frame.events || [])
      .filter(event => event.type === 'capture')).map(event => ({...event}));
    const myDeath = captures.find(event => event.target === seat);
    facts.captures = captures;
    facts.diedAt = myDeath ? myDeath.t : null;
    facts.killedBy = myDeath && myDeath.by !== undefined ? game.seats[myDeath.by] ?? null : null;
    // A strong but unconverted position: more land than every survivor, yet no
    // enemy general was ever taken.
    const myKills = captures.filter(event => event.by === seat).length;
    facts.myKills = myKills;
    facts.unconverted = !facts.won && myKills === 0 && hover.land > 0 &&
      hover.land >= Math.max(0, ...enemies.map(e => e.land)) && enemies.length > 0;

    // Behavior fingerprint: what the bot actually did, move by move, rather
    // than what strategy.md says it does. A plan to "send controlled attack
    // parties" means nothing when every move is all-but-one-out; this is the
    // measurement that would have caught that contradiction in minutes.
    if (Array.isArray(replay.moves) && replay.moves.length) {
      const fp = {moves: 0, split: 0, attack: 0, reinforce: 0, attackSize: 0,
        fromGeneral: 0, generalLeftBehind: 0, fracSum: 0};
      const width = size;
      const limit = Math.min(replay.moves.length, replay.frames.length - 1);
      for (let t = 0; t < limit; t++) {
        const action = replay.moves[t]?.[seat];
        if (!action) continue;
        const frame = replay.frames[t];
        if (!frame) continue;
        const armies = decode(frame.a, Uint32Array);
        const owners = decode(frame.o, Int8Array);
        const generalsNow = decode(frame.g, Uint8Array);
        const [r, c, d, split] = action;
        const src = r * width + c;
        const army = armies[src];
        if (!army || army <= 1) continue;
        const toMove = split ? Math.floor(army / 2) : army - 1;
        if (toMove <= 0) continue;
        const dr = r + [-1, 1, 0, 0][d], dc = c + [0, 0, -1, 1][d];
        const dst = dr * width + dc;
        fp.moves++;
        if (split) fp.split++;
        fp.fracSum += toMove / army;
        if (dst >= 0 && dst < owners.length && owners[dst] === seat) fp.reinforce++;
        else { fp.attack++; fp.attackSize += toMove; }
        if (generalsNow[src]) {
          fp.fromGeneral++;
          fp.generalLeftBehind += army - toMove;
        }
      }
      facts.fingerprint = fp;
    }
  }
  return facts;
}

export function collect(dir, stage, sha, batchesFn) {
  const rows = batchesFn(dir, stage).filter(row => !sha || row.candidate === sha);
  const games = [];
  for (const row of rows) {
    const report = row.report;
    for (const game of report.games || []) {
      const replayInfo = (report.replays || []).find(item => item.id === game.id);
      let replay = null;
      if (replayInfo) {
        const file = path.join(path.dirname(row.file), ...replayInfo.file.split('/'));
        if (fs.existsSync(file)) replay = loadReplay(file);
      }
      const described = describeGame(game, replay);
      if (!described) continue;
      // `id` was reused by describeGame for the game id; keep it and add tier.
      games.push({...described, entry: dir, tier: described.rivals.map(tierOf).filter(Boolean)});
    }
  }
  return games;
}

// Group facts into the sentences the author actually needs.
export function narrate(games, cfg) {
  const lines = [];
  if (!games.length) return ['还没有可分析的挑战局。先跑 node tools/evaluate.mjs --entry <作品> --stage challenge --sweep version。'];

  const byTier = new Map();
  for (const game of games) {
    const tiers = [...new Set(game.rivals.map(tierOf).filter(Boolean))];
    const tier = tiers[0] || 'unknown';
    const bucket = byTier.get(tier) || {games: 0, points: 0, wins: 0, unconverted: 0, diedEarly: 0, survived: 0};
    bucket.games++;
    bucket.points += game.points;
    bucket.wins += game.won ? 1 : 0;
    if (game.unconverted) bucket.unconverted++;
    if (game.diedAt !== null && game.diedAt !== undefined && game.diedAt < 600) bucket.diedEarly++;
    // "到顶存活" must mean still alive at the cap, not merely that the game
    // later reached the cap; v1 mislabeled games where the author had already
    // been eliminated.
    if (game.reason === 'turn-limit' && game.aliveAtEnd) bucket.survived++;
    byTier.set(tier, bucket);
  }

  lines.push('按档位：');
  for (const tier of ['rookie', 'midline', 'strong']) {
    const bucket = byTier.get(tier);
    if (!bucket) continue;
    lines.push('  ' + (TIER_LABEL[tier] || tier).padEnd(4) + ' ' + bucket.games + ' 局，得分率 ' +
      pct(bucket.points / (bucket.games * 3)) + '，独胜 ' + bucket.wins + '，到顶存活 ' + bucket.survived +
      (bucket.unconverted ? '，领地领先却没收割 ' + bucket.unconverted : ''));
  }

  // Per-rival: only the pairwise comparison against that one opponent counts,
  // otherwise every rival in a batch shows the same number and nothing is
  // actionable. Deaths are attributed to the rival that actually took the
  // general, so the three rivals in a batch do not all show the same turn.
  const byRival = new Map();
  for (const game of games) {
    for (const id of game.rivals) {
      const rivalSeat = game.seats.indexOf(id);
      const bucket = byRival.get(id) || {games: 0, points: 0, wins: 0, unconverted: 0,
        diedAt: [], kills: 0, lostTo: 0, mate: 0};
      bucket.games++;
      const mine = game.ranks[game.seat], theirs = game.ranks[rivalSeat];
      bucket.points += mine < theirs ? 1 : mine === theirs ? 0.5 : 0;
      if (game.winner === game.seat) bucket.wins++;
      if (game.unconverted) bucket.unconverted++;
      if (game.killedBy === id && game.diedAt) bucket.diedAt.push(game.diedAt);
      const captures = game.captures || [];
      if (captures.some(event => event.by === game.seat && event.target === rivalSeat)) bucket.kills++;
      if (captures.some(event => event.by === rivalSeat && event.target === game.seat)) bucket.lostTo++;
      byRival.set(id, bucket);
    }
  }
  const rivals = [...byRival.entries()].map(([id, bucket]) => ({id, ...bucket,
    rate: bucket.points / bucket.games})).sort((a, b) => a.rate - b.rate);

  if (rivals.length) {
    lines.push('', '按陪练（从最打不过开始；得分率只算与这一位的两两比较）：');
    for (const rival of rivals.slice(0, 5)) {
      const bits = [nameOf(rival.id) + '(' + (TIER_LABEL[tierOf(rival.id)] || '?') + ')',
        rival.games + ' 局', '对它得分率 ' + pct(rival.rate)];
      if (rival.kills) bits.push('你夺下它的主城 ' + rival.kills + ' 次');
      if (rival.diedAt.length) bits.push('它第 ' + rival.diedAt.join('/') + ' 回合拿下你的主城');
      lines.push('  ' + bits.join('，'));
    }
  }

  // Behavior fingerprint aggregation: implementation-level truth that does
  // not depend on what the author claims the bot does.
  const fpGames = games.filter(game => game.fingerprint && game.fingerprint.moves > 0);
  if (fpGames.length) {
    const total = {moves: 0, split: 0, attack: 0, reinforce: 0, attackSize: 0,
      fromGeneral: 0, generalLeftBehind: 0, fracSum: 0};
    for (const game of fpGames) {
      for (const key of Object.keys(total)) total[key] += game.fingerprint[key];
    }
    const attackMean = total.attack ? total.attackSize / total.attack : 0;
    const lines2 = ['', '行为指纹（' + fpGames.length + ' 局实测动作，不按 strategy.md 的说法）：'];
    lines2.push('  每局平均有效动作 ' + (total.moves / fpGames.length).toFixed(0) +
      '，半军使用率 ' + pct(total.split / Math.max(1, total.moves)) +
      '，进攻/增援比 ' + (total.reinforce ? (total.attack / total.reinforce).toFixed(2) : '∞'));
    if (total.attack) {
      lines2.push('  进攻平均每次派出 ' + attackMean.toFixed(1) + ' 兵' +
        '，移动平均派出源头兵力的 ' + pct(total.fracSum / Math.max(1, total.moves)));
    }
    if (total.fromGeneral) {
      lines2.push('  从主城出动 ' + total.fromGeneral + ' 次，平均只留下 ' +
        (total.generalLeftBehind / total.fromGeneral).toFixed(1) + ' 兵守将');
    }
    lines.push(...lines2);
  }

  // The concrete diagnosis lines: exactly what went wrong, in plain words.
  const findings = [];
  if (fpGames.length) {
    const totalMoves = fpGames.reduce((sum, game) => sum + game.fingerprint.moves, 0);
    const totalSplit = fpGames.reduce((sum, game) => sum + game.fingerprint.split, 0);
    const totalFromGeneral = fpGames.reduce((sum, game) => sum + game.fingerprint.fromGeneral, 0);
    const totalLeftBehind = fpGames.reduce((sum, game) => sum + game.fingerprint.generalLeftBehind, 0);
    if (totalMoves > 200 && totalSplit / totalMoves < 0.01) {
      findings.push('半军使用率只有 ' + pct(totalSplit / totalMoves) +
        ' —— 几乎所有移动都是除留 1 兵外倾巢而出。如果策略里写了“控制派兵量”“留守”“分批推进”，那是实现没有兑现假设；想用半军必须用 split 字段。');
    }
    if (totalFromGeneral > 50 && totalLeftBehind / totalFromGeneral < 2) {
      findings.push('从主城出动 ' + totalFromGeneral + ' 次，平均只留 ' +
        (totalLeftBehind / totalFromGeneral).toFixed(1) +
        ' 兵 —— 主城实际上不设防，与任何 reserve/留守设计直接矛盾。');
    }
  }
  const strongGames = games.filter(game => game.rivals.some(id => tierOf(id) === 'strong'));
  const swallowed = strongGames.filter(game => game.unconverted);
  if (swallowed.length) {
    const sample = swallowed.slice().sort((a, b) => (b.land - b.army) - (a.land - a.army))[0];
    const top = Math.max(...(sample.enemies || []).map(e => e.land), 0);
    findings.push('对强敌有 ' + swallowed.length + '/' + strongGames.length +
      ' 局在自己还活着时领地不落后却没夺下主城：例如 ' + sample.id + ' 第 ' + sample.diedAt +
      ' 回合出局前，你占有 ' + sample.land + ' 格、对手最多 ' + top +
      ' 格 —— 兵停在了边境，没有形成指向敌将的集中推进。');
  }
  const early = games.filter(game => game.diedAt !== null && game.diedAt !== undefined && game.diedAt < 400);
  if (early.length) {
    findings.push(early.length + ' 局在 400 回合前被淘汰（最早第 ' +
      Math.min(...early.map(g => g.diedAt)) + ' 回合）—— 开局扩张没有留驻将兵力，或第一波反推没有接住。');
  }
  const noKills = strongGames.length && strongGames.every(game => (game.myKills ?? 0) === 0);
  if (noKills) {
    findings.push('对强敌从未夺下任何主城 —— 你的战术目标停在「占地」，没有把「找主城并集兵」作为独立目标。');
  }
  const thin = games.filter(game => game.land && game.army / game.land < 3);
  if (thin.length > games.length / 2) {
    findings.push(thin.length + '/' + games.length + ' 局结束时平均每格兵力不足 3 —— 摊得太薄，遇到反推就崩。');
  }
  const capped = games.filter(game => game.reason === 'turn-limit');
  if (capped.length) {
    findings.push(capped.length + '/' + games.length + ' 局打到 1,800 回合上限仍未分胜负 —— 中后期缺少决定性的集中兵力。');
    // Timeout attribution: a cap game where the author was alive and ahead on
    // land is a conversion failure worth its own line, not generic noise. This
    // is also the evidence base for any future host-side rules discussion,
    // measured here rather than asserted.
    const aheadAtCap = capped.filter(game => game.aliveAtEnd && game.land > 0 &&
      (game.enemies || []).length > 0 && game.land >= Math.max(...game.enemies.map(e => e.land)));
    if (aheadAtCap.length) {
      findings.push('其中 ' + aheadAtCap.length + ' 局到顶时你仍存活且领地不落后于任何存活对手 —— 领先没有转化为斩杀（敌将堡垒化或集兵不足），这种残局只按平局计分。');
    }
  }
  if (!findings.length) findings.push('这一批没有明显的崩盘特征；问题更可能在策略细节，继续对比版本间得分率。');

  lines.push('', '诊断：');
  for (const finding of findings.slice(0, 5)) lines.push('  · ' + finding);

  // Next steps, ordered by expected value. These name real file/command paths.
  const weakest = rivals[0];
  const next = [];
  if (weakest) next.push('先把 ' + nameOf(weakest.id) + '（对它得分率 ' + pct(weakest.rate) +
    '）当主目标，用 --opponents ' + [weakest.id, ...rivals.slice(1, 3).map(r => r.id)].join(',') +
    ' 固定对手，改动前后的差值才可比。');
  if (swallowed.length) next.push('给「找主城并集兵」单独立一层逻辑：边境只留守军，后方兵力沿最短路送到敌方主城；判断标准是「我是否在 1,800 回合内拿下过任意主城」。');
  if (early.length) next.push('前 400 回合每一步检查主城守军是否 ≥ 22，避免开局被一波带走。');
  if (thin.length > games.length / 2) next.push('减少同时铺开的战线：同一时间只推 1–2 个方向，让后方攒出 40+ 的拳头兵力。');
  if (!next.length) next.push('读 REPORT.md 里每个种子的地图，挑你最差的那张图复盘。');
  lines.push('', '下一步建议：');
  next.forEach((line, i) => lines.push('  ' + (i + 1) + '. ' + line));
  return lines;
}
