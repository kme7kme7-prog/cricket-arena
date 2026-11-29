import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import {roster, root} from './common.mjs';
import {decodeFrame} from '../../engine/engine/replay.js';

// Turn a batch of finished games into sentences an author can act on. "胜率
// 43%" is a number; "对铁壁时你 58:12 领先领地，却在第 900 回合前没去打主城，
// 最后被反推" is a diagnosis. Everything here is derived from recorded games:
// nothing is invented when a signal is missing, the line is simply omitted.

const TIER_LABEL = {rookie: '入门', midline: '中位线', strong: '强敌', mixed: '混合'};
const CAUSE_LABEL = {
  'sudden-decap': '突发斩将',
  'economic-snowball': '经济差',
  'midlate-capture': '中后期',
  'cap-leading-unharvested': '领先打满',
  'cap-not-leading': '非领先打满',
  'other-decap': '其他斩将',
  'unknown-decap': '未知斩将',
};
const OUTCOME_KEYS = ['sudden-decap', 'economic-snowball', 'midlate-capture',
  'cap-leading-unharvested', 'cap-not-leading', 'other-decap', 'unknown-decap'];
const nameOf = id => roster().opponents.find(item => item.id === id)?.name ?? id;
const labelOf = id => {
  const name = nameOf(id);
  return name === id ? id : id + ' ' + name;
};
const tierOf = id => roster().opponents.find(item => item.id === id)?.tier ?? null;
const pct = value => value === null || value === undefined ? '-' : (value * 100).toFixed(1) + '%';
const clamp = (value, lo, hi) => Math.max(lo, Math.min(hi, value));

function decodedStats(decoded, seat) {
  let land = 0, army = 0, cities = 0, generalCells = [], generalArmy = 0;
  for (let i = 0; i < decoded.owners.length; i++) {
    if (decoded.owners[i] !== seat) continue;
    land++;
    army += decoded.armies[i];
    if (decoded.cities[i]) cities++;
    if (decoded.generals[i]) {
      generalCells.push(i);
      generalArmy = decoded.armies[i];
    }
  }
  return {land, army, cities, generalCells, generalArmy};
}

function seatStats(decoded, n) {
  return Array.from({length: n}, (_, seat) => decodedStats(decoded, seat));
}

export function loadReplay(replayFile) {
  const bytes = fs.readFileSync(replayFile);
  const plain = bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b
    ? zlib.gunzipSync(bytes)
    : bytes;
  return JSON.parse(plain.toString('utf8').replace(/^\uFEFF/, ''));
}

function pairPoints(game, rivalId) {
  const rivalSeat = game.seats.indexOf(rivalId);
  if (rivalSeat < 0) return 0;
  const mine = game.ranks[game.seat], theirs = game.ranks[rivalSeat];
  return mine < theirs ? 1 : mine === theirs ? 0.5 : 0;
}

function copyablePath(file) {
  if (!file) return null;
  const rel = path.relative(root, file);
  const inside = rel && !rel.startsWith('..') && !path.isAbsolute(rel);
  const shown = (inside ? rel : file).split(path.sep).join('/');
  return /\s/.test(shown) ? '"' + shown + '"' : shown;
}

function inspectCommand(file) {
  const shown = copyablePath(file);
  return shown ? 'node tools/inspect-replay.mjs --replay ' + shown : null;
}

function firstGeneralCell(decoded, seat) {
  for (let i = 0; i < decoded.owners.length; i++) {
    if (decoded.owners[i] === seat && decoded.generals[i]) return i;
  }
  return null;
}

function clearlyBehind(mine, other) {
  const landBehind = other.land >= Math.max(10, mine.land * 1.25);
  const armyBehind = other.army >= Math.max(25, mine.army * 1.25);
  const cityBehind = other.cities >= mine.cities + 1 && other.cities >= 2;
  return (landBehind && armyBehind) || (landBehind && cityBehind) || (armyBehind && cityBehind && other.land >= mine.land);
}

// Classify a capture using only board facts. The bot's intentions are unknown;
// the evidence is the defender's garrison curve and the two economies before the
// capture, never a guessed internal state.
function classifyDeath({replay, frameAt, seat, killerSeat, deathTurn}) {
  const n = replay.meta?.n ?? 2;
  const beforeIndex = Math.max(0, deathTurn - 1);
  const before = frameAt(beforeIndex);
  const initial = frameAt(0);
  const generalCell = firstGeneralCell(initial, seat);
  const allBefore = seatStats(before, n);
  const mine = allBefore[seat] ?? {land: 0, army: 0, cities: 0, generalArmy: 0};
  const killer = killerSeat !== null && killerSeat !== undefined
    ? allBefore[killerSeat]
    : {land: 0, army: 0, cities: 0, generalArmy: 0};

  let generalArmyBefore = 0, generalPeak20 = 0, generalDrawdown20 = 0;
  if (generalCell !== null && generalCell !== undefined) {
    const start = Math.max(0, beforeIndex - 19);
    const values = [];
    for (let t = start; t <= beforeIndex; t++) values.push(frameAt(t).armies[generalCell] ?? 0);
    generalArmyBefore = before.armies[generalCell] ?? 0;
    generalPeak20 = values.length ? Math.max(...values) : generalArmyBefore;
    generalDrawdown20 = Math.max(0, generalPeak20 - generalArmyBefore);
  }

  const checkpointTurns = [...new Set([
    50, 100, 200, 400, 600, 800, 1000, 1200,
    deathTurn - 100, deathTurn - 20, beforeIndex,
  ].filter(t => Number.isInteger(t) && t >= 0 && t < deathTurn && t < replay.frames.length))].sort((a, b) => a - b);
  const checkpoints = checkpointTurns.map(t => {
    const stats = seatStats(frameAt(t), n);
    const mineThen = stats[seat], killerThen = stats[killerSeat] ?? stats[seat];
    return {turn: t, mine: mineThen, killer: killerThen, behind: clearlyBehind(mineThen, killerThen)};
  });
  const behindCheckpoints = checkpoints.filter(item => item.behind).length;
  const lateStart = Math.max(80, deathTurn - 160);
  const behindLate = checkpoints.some(item => item.behind && item.turn >= lateStart);

  const lowGarrison = generalCell !== null && generalCell !== undefined && generalArmyBefore <= 10;
  const heavyDrawdown = generalDrawdown20 >= Math.max(10, generalPeak20 * 0.5);
  const economyNotCollapsed = mine.land >= 8 &&
    (mine.land >= killer.land * 0.55 || mine.army >= killer.army * 0.45);
  const sudden = lowGarrison && (heavyDrawdown || (generalArmyBefore <= 6 && economyNotCollapsed));
  const economic = behindCheckpoints >= 2 && (behindLate || deathTurn < 250 || behindCheckpoints >= 3);

  const cause = sudden ? 'sudden-decap' : economic ? 'economic-snowball' : 'midlate-capture';
  return {
    turn: deathTurn,
    killerSeat: killerSeat ?? null,
    cause,
    causeLabel: CAUSE_LABEL[cause],
    beforeTurn: beforeIndex,
    generalArmyBefore,
    generalPeak20,
    generalDrawdown20,
    economyNotCollapsed,
    mineBefore: {land: mine.land, army: mine.army, cities: mine.cities},
    killerBefore: {land: killer.land, army: killer.army, cities: killer.cities},
    behindCheckpoints,
    checkedCheckpoints: checkpoints.length,
    checkpointTurns: checkpoints.map(item => item.turn),
  };
}

function classifyTurnLimit({decodedFinal, seat, n}) {
  const stats = seatStats(decodedFinal, n);
  const mine = stats[seat];
  const enemies = stats
    .map((value, otherSeat) => ({...value, seat: otherSeat}))
    .filter((value, otherSeat) => otherSeat !== seat && !decodedFinal.eliminated?.[otherSeat] && value.land > 0);
  if (!mine.land || !enemies.length) return null;
  const maxEnemyLand = Math.max(...enemies.map(item => item.land));
  const maxEnemyArmy = Math.max(...enemies.map(item => item.army));
  const leading = mine.land >= maxEnemyLand * 0.95 && mine.army >= maxEnemyArmy * 0.95;
  const cause = leading ? 'cap-leading-unharvested' : 'cap-not-leading';
  return {
    cause,
    causeLabel: CAUSE_LABEL[cause],
    leading,
    mine: {land: mine.land, army: mine.army, cities: mine.cities},
    maxEnemyLand,
    maxEnemyArmy,
    definition: '领先按到顶时土地与总兵力均不低于最高存活对手的 95% 判定',
  };
}

// One game -> the handful of facts that make it explainable.
function describeGame(game, replay, context = {}) {
  const seat = game.seats.indexOf('current');
  if (seat < 0) return null;
  const rivals = game.seats.filter((_, i) => i !== seat);
  const size = game.size;
  const aliveAtEnd = Array.isArray(game.alive) ? game.alive.includes(seat) : null;
  const facts = {id: game.id, batch: context.batch ?? null, replayFile: context.file ?? null,
    replayCommand: inspectCommand(context.file), seat, seats: game.seats, rivals, size,
    seed: game.requested_seed, turns: game.turns, reason: game.reason, winner: game.winner,
    ranks: game.ranks, won: game.winner === seat,
    aliveAtEnd,
    enteredSuddenDeath: (game.turns ?? 0) >= 1200,
    enteredAttrition: (game.turns ?? 0) >= 1400,
    turnLimitOutcome: game.reason === 'turn-limit'
      ? (!aliveAtEnd ? 'eliminated-before-limit' : game.winner === seat ? 'adjudicated-win' : game.winner >= 0 ? 'adjudicated-loss' : 'true-tie')
      : null,
    suddenDeathDecapWins: 0,
    suddenDeathDecapLosses: 0,
    points: game.ranks.reduce((sum, other, i) => i === seat ? sum : sum +
      (game.ranks[seat] < other ? 1 : game.ranks[seat] === other ? 0.5 : 0), 0)};

  if (replay?.frames?.length) {
    const cache = new Map();
    const frameAt = t => {
      const turn = clamp(t, 0, replay.frames.length - 1);
      if (!cache.has(turn)) cache.set(turn, decodeFrame(replay.frames[turn], replay.meta));
      return cache.get(turn);
    };
    const n = replay.meta?.n ?? game.seats.length;

    // If we were eliminated, the final frame shows us owning nothing. The
    // interesting board is the last frame we were still alive: that is where a
    // land lead that was never converted into a general attack is visible.
    let lastAliveIndex = replay.frames.length - 1;
    for (let i = replay.frames.length - 1; i >= 0; i--) {
      if (frameAt(i).owners.includes(seat)) { lastAliveIndex = i; break; }
    }
    const lastAlive = frameAt(lastAliveIndex);
    const hover = decodedStats(lastAlive, seat);
    const finalDecoded = frameAt(replay.frames.length - 1);
    const mine = decodedStats(finalDecoded, seat);
    const enemies = rivals.map(id => {
      const rivalSeat = game.seats.indexOf(id);
      const other = decodedStats(lastAlive, rivalSeat);
      return {id, seat: rivalSeat, land: other.land, army: other.army, cities: other.cities,
        alive: !(lastAlive.eliminated?.[rivalSeat])};
    }).filter(e => e.alive);
    facts.land = hover.land;
    facts.army = hover.army;
    facts.finalLand = mine.land;
    facts.general = hover.generalCells[0] ?? null;
    facts.enemies = enemies;
    facts.aliveAtEnd = mine.land > 0 && !(finalDecoded.eliminated?.[seat]);

    // Capture events tell us who eliminated whom, and when. Elimination turns
    // are also read from the boolean frame flags so a non-capture ending never
    // gets silently called survival.
    const captures = replay.frames.flatMap(frame => (frame.events || [])
      .filter(event => event.type === 'capture')).map(event => ({...event}));
    const eliminationTurns = Array(n).fill(null);
    replay.frames.forEach((frame, index) => {
      (frame.eliminated || []).forEach((out, i) => {
        if (out && eliminationTurns[i] === null) eliminationTurns[i] = index;
      });
    });
    const myDeath = captures.find(event => event.target === seat);
    facts.captures = captures;
    facts.suddenDeathDecapWins = captures.filter(event => event.by === seat && (event.t ?? 0) >= 1200).length;
    facts.suddenDeathDecapLosses = captures.filter(event => event.target === seat && (event.t ?? 0) >= 1200).length;
    facts.diedAt = myDeath ? myDeath.t : eliminationTurns[seat];
    facts.killedBy = myDeath && myDeath.by !== undefined ? game.seats[myDeath.by] ?? null : null;
    facts.killedBySeat = myDeath?.by ?? null;

    if (facts.diedAt !== null && facts.diedAt !== undefined) {
      facts.death = classifyDeath({replay, frameAt, seat, killerSeat: facts.killedBySeat, deathTurn: facts.diedAt});
      facts.death.killerId = facts.killedBy;
      facts.outcomeCause = facts.death.cause;
    } else if (game.reason === 'turn-limit' && facts.aliveAtEnd) {
      facts.endgame = classifyTurnLimit({decodedFinal: finalDecoded, seat, n});
      facts.outcomeCause = facts.won ? 'won' : (facts.endgame?.cause ?? null);
    } else {
      facts.outcomeCause = facts.won ? 'won' : null;
    }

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
        fromGeneral: 0, generalLeftBehind: 0, fracSum: 0,
        earlyFromGeneral: 0, earlyGeneralLeftBehind: 0, earlyGeneralLeftBehindSamples: []};
      const width = size;
      const limit = Math.min(replay.moves.length, replay.frames.length - 1);
      for (let t = 0; t < limit; t++) {
        const action = replay.moves[t]?.[seat];
        if (!action) continue;
        const decoded = frameAt(t);
        const [r, c, d, split] = action;
        if (![r, c, d].every(Number.isInteger)) continue;
        const src = r * width + c;
        if (src < 0 || src >= decoded.owners.length) continue;
        const army = decoded.armies[src];
        if (!army || army <= 1) continue;
        const toMove = split ? Math.floor(army / 2) : army - 1;
        if (toMove <= 0) continue;
        const dr = r + [-1, 1, 0, 0][d], dc = c + [0, 0, -1, 1][d];
        const dst = dr * width + dc;
        fp.moves++;
        if (split) fp.split++;
        fp.fracSum += toMove / army;
        if (dst >= 0 && dst < decoded.owners.length && decoded.owners[dst] === seat) fp.reinforce++;
        else { fp.attack++; fp.attackSize += toMove; }
        if (decoded.generals[src]) {
          fp.fromGeneral++;
          fp.generalLeftBehind += army - toMove;
          if (t < 400) {
            fp.earlyFromGeneral++;
            fp.earlyGeneralLeftBehind += army - toMove;
            fp.earlyGeneralLeftBehindSamples.push(army - toMove);
          }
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
      let file = null;
      if (replayInfo) {
        file = path.join(path.dirname(row.file), ...replayInfo.file.split('/'));
        if (fs.existsSync(file)) replay = loadReplay(file);
        else file = null;
      }
      const described = describeGame(game, replay, {file, batch: row.batch});
      if (!described) continue;
      games.push({...described, entry: dir, tier: described.rivals.map(tierOf).filter(Boolean)});
    }
  }
  return games;
}

function emptyOutcomeDistribution() {
  return Object.fromEntries(OUTCOME_KEYS.map(key => [key, 0]));
}

function addReviewPick(map, game, reason) {
  if (!game?.replayCommand) return;
  const key = (game.batch || '') + '/' + game.id;
  const old = map.get(key);
  if (old) {
    if (!old.reasons.includes(reason)) old.reasons.push(reason);
    return;
  }
  map.set(key, {
    id: game.id,
    batch: game.batch,
    seed: game.seed,
    size: game.size,
    turns: game.turns,
    diedAt: game.diedAt ?? null,
    outcomeCause: game.outcomeCause ?? null,
    reasons: [reason],
    replayFile: copyablePath(game.replayFile),
    command: game.replayCommand,
  });
}

// Build the machine-readable diagnosis once; narrate() is only a rendering of
// this object, so console, Markdown and JSON cannot drift apart.
export function analyzeGames(games, cfg) {
  const endgame = {
    sudden_death_games: 0,
    attrition_games: 0,
    sudden_death_decap_wins: 0,
    sudden_death_decap_losses: 0,
    turn_limit: 0,
    adjudicated_win: 0,
    adjudicated_loss: 0,
    true_tie: 0,
    eliminated_before_limit: 0,
  };
  const byTier = new Map();
  const elimination = {
    buckets: {'[0,200)': 0, '[200,800)': 0, '[800+)': 0, survived: 0},
    before400: 0,
    earliest: null,
    deaths: 0,
    unknown: 0,
  };
  const causeCounts = Object.fromEntries([...OUTCOME_KEYS, 'won'].map(key => [key, 0]));

  for (const game of games) {
    if (game.enteredSuddenDeath) endgame.sudden_death_games++;
    if (game.enteredAttrition) endgame.attrition_games++;
    endgame.sudden_death_decap_wins += game.suddenDeathDecapWins ?? 0;
    endgame.sudden_death_decap_losses += game.suddenDeathDecapLosses ?? 0;
    if (game.reason === 'turn-limit') {
      endgame.turn_limit++;
      if (game.turnLimitOutcome === 'adjudicated-win') endgame.adjudicated_win++;
      else if (game.turnLimitOutcome === 'adjudicated-loss') endgame.adjudicated_loss++;
      else if (game.turnLimitOutcome === 'true-tie') endgame.true_tie++;
      else if (game.turnLimitOutcome === 'eliminated-before-limit') endgame.eliminated_before_limit++;
    }
    const tiers = [...new Set(game.rivals.map(tierOf).filter(Boolean))];
    const tier = tiers.length === 1 ? tiers[0] : 'mixed';
    const bucket = byTier.get(tier) || {games: 0, points: 0, comparisons: 0, wins: 0, unconverted: 0, diedEarly: 0, survived: 0};
    bucket.games++;
    bucket.points += game.points;
    bucket.comparisons += Math.max(1, game.rivals.length);
    bucket.wins += game.won ? 1 : 0;
    if (game.unconverted) bucket.unconverted++;
    if (game.diedAt !== null && game.diedAt !== undefined && game.diedAt < 600) bucket.diedEarly++;
    if (game.reason === 'turn-limit' && game.aliveAtEnd) bucket.survived++;
    byTier.set(tier, bucket);

    if (game.diedAt !== null && game.diedAt !== undefined) {
      elimination.deaths++;
      elimination.before400 += game.diedAt < 400 ? 1 : 0;
      elimination.earliest = elimination.earliest === null ? game.diedAt : Math.min(elimination.earliest, game.diedAt);
      if (game.diedAt < 200) elimination.buckets['[0,200)']++;
      else if (game.diedAt < 800) elimination.buckets['[200,800)']++;
      else elimination.buckets['[800+)']++;
    } else if (game.aliveAtEnd) {
      elimination.buckets.survived++;
    } else {
      elimination.unknown++;
    }
    if (game.outcomeCause && causeCounts[game.outcomeCause] !== undefined) causeCounts[game.outcomeCause]++;
  }

  const tiers = Object.fromEntries([...byTier.entries()].map(([tier, bucket]) => [tier, {
    ...bucket,
    rate: bucket.comparisons ? bucket.points / bucket.comparisons : null,
  }]));

  const byRival = new Map();
  for (const game of games) {
    for (const id of game.rivals) {
      const rivalSeat = game.seats.indexOf(id);
      const bucket = byRival.get(id) || {id, name: nameOf(id), label: labelOf(id), tier: tierOf(id),
        games: 0, points: 0, wins: 0, unconverted: 0, diedAt: [], kills: 0, lostTo: 0,
        decapitations: 0, outcomeDistribution: emptyOutcomeDistribution()};
      bucket.games++;
      const mine = game.ranks[game.seat], theirs = game.ranks[rivalSeat];
      bucket.points += mine < theirs ? 1 : mine === theirs ? 0.5 : 0;
      if (game.winner === game.seat) bucket.wins++;
      if (game.unconverted) bucket.unconverted++;
      const captures = game.captures || [];
      if (captures.some(event => event.by === game.seat && event.target === rivalSeat)) bucket.kills++;
      if (captures.some(event => event.by === rivalSeat && event.target === game.seat)) bucket.lostTo++;
      if (game.killedBy === id) {
        bucket.decapitations++;
        if (game.diedAt !== null && game.diedAt !== undefined) bucket.diedAt.push(game.diedAt);
        bucket.outcomeDistribution[game.death?.cause ?? 'unknown-decap']++;
      } else if (game.reason === 'turn-limit' && game.aliveAtEnd && !game.won) {
        bucket.outcomeDistribution[game.endgame?.cause ?? 'cap-not-leading']++;
      } else if (game.diedAt !== null && game.diedAt !== undefined) {
        bucket.outcomeDistribution['other-decap']++;
      }
      byRival.set(id, bucket);
    }
  }
  const rivals = [...byRival.values()].map(bucket => ({...bucket,
    rate: bucket.games ? bucket.points / bucket.games : null,
    diedAt: bucket.diedAt.sort((a, b) => a - b),
  })).sort((a, b) => (a.rate ?? 0) - (b.rate ?? 0));

  const reviewMap = new Map();
  const deaths = games.filter(game => game.diedAt !== null && game.diedAt !== undefined)
    .slice().sort((a, b) => a.diedAt - b.diedAt);
  if (deaths.length) addReviewPick(reviewMap, deaths[0], '最早被斩首');
  const strongLoss = games.filter(game => !game.won && game.rivals.some(id => tierOf(id) === 'strong'))
    .sort((a, b) => (a.points - b.points) || ((a.diedAt ?? 9999) - (b.diedAt ?? 9999)))[0];
  if (strongLoss) addReviewPick(reviewMap, strongLoss, '对强敌档失利');
  const weakest = rivals[0];
  if (weakest) {
    const weakestLoss = games.filter(game => game.rivals.includes(weakest.id) && pairPoints(game, weakest.id) < 1)
      .sort((a, b) => (pairPoints(a, weakest.id) - pairPoints(b, weakest.id)) ||
        ((a.diedAt ?? 9999) - (b.diedAt ?? 9999)))[0];
    if (weakestLoss) addReviewPick(reviewMap, weakestLoss, '对最弱项对手 ' + weakest.label + ' 失利');
  }
  const leadingCap = games.find(game => game.endgame?.cause === 'cap-leading-unharvested');
  if (leadingCap) addReviewPick(reviewMap, leadingCap, '领先到上限未收割');
  const economicDeath = games.find(game => game.death?.cause === 'economic-snowball');
  if (economicDeath) addReviewPick(reviewMap, economicDeath, '经济落后滚雪球样例');
  for (const game of games.slice().sort((a, b) => (a.points - b.points) || ((a.diedAt ?? 9999) - (b.diedAt ?? 9999)))) {
    if (reviewMap.size >= 5) break;
    addReviewPick(reviewMap, game, '低分关键局');
  }
  const reviewGames = [...reviewMap.values()].slice(0, 5);

  const fpGames = games.filter(game => game.fingerprint && game.fingerprint.moves > 0);
  const fingerprint = {games: fpGames.length, moves: 0, split: 0, attack: 0, reinforce: 0,
    attackSize: 0, fromGeneral: 0, generalLeftBehind: 0, fracSum: 0,
    earlyFromGeneral: 0, earlyGeneralLeftBehind: 0, earlyGeneralLeftBehindSamples: []};
  for (const game of fpGames) {
    const src = game.fingerprint;
    for (const key of ['moves', 'split', 'attack', 'reinforce', 'attackSize', 'fromGeneral',
      'generalLeftBehind', 'fracSum', 'earlyFromGeneral', 'earlyGeneralLeftBehind']) {
      fingerprint[key] += src[key] ?? 0;
    }
    fingerprint.earlyGeneralLeftBehindSamples.push(...(src.earlyGeneralLeftBehindSamples || []));
  }
  fingerprint.splitRate = fingerprint.moves ? fingerprint.split / fingerprint.moves : null;
  fingerprint.meanAttackSize = fingerprint.attack ? fingerprint.attackSize / fingerprint.attack : null;
  fingerprint.meanMovedFraction = fingerprint.moves ? fingerprint.fracSum / fingerprint.moves : null;
  fingerprint.meanGeneralLeftBehind = fingerprint.fromGeneral ? fingerprint.generalLeftBehind / fingerprint.fromGeneral : null;
  fingerprint.meanEarlyGeneralLeftBehind = fingerprint.earlyFromGeneral
    ? fingerprint.earlyGeneralLeftBehind / fingerprint.earlyFromGeneral : null;
  const earlySamples = fingerprint.earlyGeneralLeftBehindSamples.slice().sort((a, b) => a - b);
  fingerprint.medianEarlyGeneralLeftBehind = earlySamples.length
    ? (earlySamples.length % 2
      ? earlySamples[(earlySamples.length - 1) / 2]
      : (earlySamples[earlySamples.length / 2 - 1] + earlySamples[earlySamples.length / 2]) / 2)
    : null;

  return {
    schema: 'cricket-arena/ffa-diagnosis/2',
    games: games.length,
    tiers,
    elimination,
    endgame,
    causeCounts,
    rivals,
    fingerprint,
    reviewGames,
  };
}

function distributionText(distribution) {
  const parts = [];
  for (const key of OUTCOME_KEYS) {
    const count = distribution?.[key] ?? 0;
    if (count) parts.push((CAUSE_LABEL[key] ?? key) + ' ' + count);
  }
  return parts.length ? parts.join(' / ') : '无已归因败局';
}

// Group facts into the sentences the author actually needs.
export function narrate(games, cfg, analysis = analyzeGames(games, cfg)) {
  const lines = [];
  if (!games.length) return ['还没有可分析的挑战局。先跑 node tools/evaluate.mjs --entry <作品> --stage challenge --sweep version。'];

  lines.push('按档位：');
  for (const tier of ['rookie', 'midline', 'strong', 'mixed']) {
    const bucket = analysis.tiers[tier];
    if (!bucket) continue;
    lines.push('  ' + (TIER_LABEL[tier] || tier).padEnd(4) + ' ' + bucket.games + ' 局，得分率 ' +
      pct(bucket.rate) + '，独胜 ' + bucket.wins + '，到顶存活 ' + bucket.survived +
      (bucket.unconverted ? '，领地领先却没收割 ' + bucket.unconverted : ''));
  }

  const buckets = analysis.elimination.buckets;
  lines.push('', '淘汰回合分布：',
    '  [0,200) ' + buckets['[0,200)'] + ' 局，[200,800) ' + buckets['[200,800)'] +
    ' 局，[800+) ' + buckets['[800+)'] + ' 局，survived ' + buckets.survived +
    ' 局；400 回合前淘汰 ' + analysis.elimination.before400 + ' 局，最早淘汰回合 ' +
    (analysis.elimination.earliest ?? '无') + (analysis.elimination.unknown ? '；另有 ' + analysis.elimination.unknown + ' 局缺少淘汰证据' : ''));

  const endgame = analysis.endgame;
  lines.push('', '3.1.0 决战期统计：',
    '  进入 1200+ 决战期 ' + endgame.sudden_death_games + '/' + analysis.games +
    ' 局（全图可见且停止产兵），进入 1400+ 疲劳衰减 ' + endgame.attrition_games + ' 局；' +
    '决战期斩首胜 ' + endgame.sudden_death_decap_wins + ' / 斩首负 ' + endgame.sudden_death_decap_losses,
    '  1800 终局 ' + endgame.turn_limit + ' 局：裁决唯一胜 ' + endgame.adjudicated_win +
    '，裁决落败 ' + endgame.adjudicated_loss + '，真并列平局 ' + endgame.true_tie +
    (endgame.eliminated_before_limit ? '，到顶前已淘汰 ' + endgame.eliminated_before_limit : '') +
    '（按兵力/领地/城市顺序裁决；有明确 winner 的 1800 局不是平局）');

  if (analysis.rivals.length) {
    lines.push('', '按陪练（从最打不过开始；得分率只算与这一位的两两比较）：');
    for (const rival of analysis.rivals) {
      const bits = [rival.label + '(' + (TIER_LABEL[rival.tier] || '?') + ')',
        rival.games + ' 局', '对它得分率 ' + pct(rival.rate)];
      if (rival.kills) bits.push('你夺下它的主城 ' + rival.kills + ' 次');
      bits.push('它对你斩将 ' + rival.decapitations + ' 次');
      if (rival.diedAt.length) bits.push('回合 ' + rival.diedAt.join('/'));
      bits.push('结局分布：' + distributionText(rival.outcomeDistribution));
      lines.push('  ' + bits.join('，'));
    }
  }

  // Behavior fingerprint aggregation: implementation-level truth that does
  // not depend on what the author claims the bot does.
  const fp = analysis.fingerprint;
  if (fp.games) {
    const lines2 = ['', '行为指纹（' + fp.games + ' 局实测动作，不按 strategy.md 的说法）：'];
    lines2.push('  每局平均有效动作（协议上实际改变棋盘的非空移动） ' + (fp.moves / fp.games).toFixed(0) +
      '，半军使用率（split=1 的移动占比） ' + pct(fp.splitRate) +
      '，进攻/增援比（向敌方/中立格出兵 ÷ 向己方格调兵） ' + (fp.reinforce ? (fp.attack / fp.reinforce).toFixed(2) : '∞'));
    if (fp.attack) {
      lines2.push('  进攻平均每次派出 ' + fp.meanAttackSize.toFixed(1) + ' 兵' +
        '，移动平均派出源头兵力比例（派出兵力 ÷ 移动前源头兵力） ' + pct(fp.meanMovedFraction));
    }
    if (fp.fromGeneral) {
      const early = fp.earlyFromGeneral
        ? '；早期 0–400 回合留守中位数 ' + (fp.medianEarlyGeneralLeftBehind ?? 0).toFixed(1) +
          ' / 均值 ' + fp.meanEarlyGeneralLeftBehind.toFixed(1) + '（' + fp.earlyFromGeneral + ' 次）'
        : '；早期 0–400 回合没有从主城出动样本';
      lines2.push('  从主城出动 ' + fp.fromGeneral + ' 次，全场平均只留下 ' +
        fp.meanGeneralLeftBehind.toFixed(1) + ' 兵守将' + early);
    }
    lines.push(...lines2);
  }

  // The concrete diagnosis lines: exactly what went wrong, in plain words.
  const findings = [];
  if (fp.games) {
    if (fp.moves > 200 && fp.splitRate < 0.01) {
      findings.push('半军使用率只有 ' + pct(fp.splitRate) +
        ' —— 几乎所有移动都是除留 1 兵外倾巢而出。如果策略里写了“控制派兵量”“留守”“分批推进”，那是实现没有兑现假设；想用半军必须用 split 字段。');
    }
    if (fp.fromGeneral > 50 && fp.meanGeneralLeftBehind < 2) {
      findings.push('从主城出动 ' + fp.fromGeneral + ' 次，平均只留 ' +
        fp.meanGeneralLeftBehind.toFixed(1) +
        ' 兵 —— 主城实际上不设防，与任何 reserve/留守设计直接矛盾。');
    }
  }

  const deathGames = games.filter(game => game.death);
  const suddenGames = deathGames.filter(game => game.death.cause === 'sudden-decap');
  if (suddenGames.length) {
    const sample = suddenGames.slice().sort((a, b) => a.death.turn - b.death.turn)[0];
    findings.push(suddenGames.length + ' 局归因于突发斩将/守城被抽空：例如 ' + sample.id + ' 第 ' +
      sample.death.turn + ' 回合前 20 回合主城兵力峰值 ' + sample.death.generalPeak20 +
      '、被夺前只剩 ' + sample.death.generalArmyBefore + '；同期你还有 ' + sample.death.mineBefore.land +
      ' 格土地和 ' + sample.death.mineBefore.army + ' 总兵，并非全面崩盘。');
  }
  const economicGames = deathGames.filter(game => game.death.cause === 'economic-snowball');
  if (economicGames.length) {
    const sample = economicGames[0];
    findings.push(economicGames.length + ' 局归因于经济落后滚雪球：例如 ' + sample.id + ' 在 ' +
      sample.death.checkedCheckpoints + ' 个关键检查点中有 ' + sample.death.behindCheckpoints +
      ' 个土地/兵力/城市明显落后于击杀者，第 ' + sample.death.turn + ' 回合被收割。');
  }
  const midlateGames = deathGames.filter(game => game.death.cause === 'midlate-capture');
  if (midlateGames.length) {
    findings.push(midlateGames.length + ' 局属于中后期缠斗被夺将：没有同时满足“守军突降”或“持续经济大幅落后”的客观证据，更多是关键前线交换或方向选择输掉。');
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
      Math.min(...early.map(g => g.diedAt)) + ' 回合）—— 开局扩张与主城出兵节奏没有给第一波反推留出缓冲。');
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
    const capLeading = games.filter(game => game.endgame?.cause === 'cap-leading-unharvested' && !game.won);
    const capOther = games.filter(game => game.endgame?.cause === 'cap-not-leading' && !game.won);
    findings.push(capped.length + '/' + games.length + ' 局打到 1,800 回合上限：裁决唯一胜 ' +
      analysis.endgame.adjudicated_win + '，裁决落败 ' + analysis.endgame.adjudicated_loss +
      '，真并列平局 ' + analysis.endgame.true_tie +
      (analysis.endgame.eliminated_before_limit ? '，到顶前已淘汰 ' + analysis.endgame.eliminated_before_limit : '') +
      '；非胜局中 ' + capLeading.length +
      ' 局为领先到上限未收割，' + capOther.length +
      ' 局为非领先打满上限（领先按土地与总兵力均不低于最高存活对手 95% 判定；有 winner 的裁决局不按平局处理）。');
  }
  if (!findings.length) findings.push('这一批没有明显的崩盘特征；问题更可能在策略细节，继续对比版本间得分率。');

  lines.push('', '诊断：');
  for (const finding of findings.slice(0, 7)) lines.push('  · ' + finding);

  if (analysis.reviewGames.length) {
    lines.push('', '直连复盘（最多 5 场关键局；命令可直接复制执行）：');
    for (const game of analysis.reviewGames) {
      lines.push('  · ' + game.reasons.join('、') + '：' + game.id + '，seed ' + game.seed +
        '，size ' + game.size + '，' + game.turns + ' 回合' +
        (game.diedAt !== null && game.diedAt !== undefined ? '，第 ' + game.diedAt + ' 回合被淘汰' : ''));
      lines.push('    ' + game.command);
    }
  }

  // Next steps, ordered by expected value. These name real file/command paths.
  const weakest = analysis.rivals[0];
  const next = [];
  if (weakest) next.push('先把 ' + weakest.label + '（对它得分率 ' + pct(weakest.rate) +
    '）当主目标，用 --focus opponent=' + weakest.id +
    ' 定向测量；它会精确固定该对手并交换先手，改动前后的差值才可比。');
  if (swallowed.length) next.push('给「找主城并集兵」单独立一层逻辑：边境只留守军，后方兵力沿最短路送到敌方主城；判断标准是「我是否在 1,800 回合内拿下过任意主城」。');
  if (suddenGames.length || early.length) {
    next.push('主城出兵按协议语义调整：每次移动只能全出（split=0，协议自动留 1）或派出一半（split=1，floor 一半），无法指定精确留守数值；若 split=1 后主城留守仍偏低，应暂缓从主城出兵、等待偶数回合产兵脉冲，或改从非主城格调兵。');
  }
  if (economicGames.length) next.push('经济差败局先查前 100/200 回合占地与城市节奏，不要只修补终盘；用上面的 inspect-replay 命令对照击杀者在同一检查点的土地、兵力和城市数。');
  if (thin.length > games.length / 2) next.push('减少同时铺开的战线：同一时间只推 1–2 个方向，让后方攒出足够厚的拳头兵力。');
  if (!next.length) next.push('读 REPORT.md 里每个种子的地图，挑你最差的那张图复盘。');
  lines.push('', '下一步建议：');
  next.forEach((line, i) => lines.push('  ' + (i + 1) + '. ' + line));
  return lines;
}
