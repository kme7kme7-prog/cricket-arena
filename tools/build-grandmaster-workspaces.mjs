#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';

const REPO = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const OUTER = path.resolve(REPO, '..');
const require = createRequire(import.meta.url);
const sha256 = data => createHash('sha256').update(data).digest('hex');
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const writeJson = (file, value) => {
  fs.mkdirSync(path.dirname(file), {recursive: true});
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n', 'utf8');
};

const TRACKS = {
  'duel-standard': {
    id: 'duel-standard', rosterTrack: 'duel-standard', seats: 2, family: 'generals-duel',
    template: 'training/authoring-v3/duel-guided/standard/workspace',
    live: {endpoint: '/api/generals/standard/state', variant: 'standard'},
  },
  'duel-supply': {
    id: 'duel-supply', rosterTrack: 'duel-supply', seats: 2, family: 'generals-duel',
    template: 'training/authoring-v3/duel-guided/supply/workspace',
    live: {endpoint: '/api/generals/supply/state', variant: 'supply'},
  },
  ffa: {
    id: 'ffa', rosterTrack: 'ffa', seats: 4, family: 'generals-ffa',
    template: 'training/authoring-v3/ffa/workspace',
    live: {endpoint: '/api/generals/ffa/state'},
  },
  'tank-duel': {
    id: 'tank-duel', rosterTrack: 'tank-duel', seats: 2, family: 'tank-duel',
    template: 'training/authoring-v3/tanks-guided/classic-duel/workspace',
    live: null,
  },
  'tank-brawl': {
    id: 'tank-brawl', rosterTrack: 'tank-brawl', seats: 4, family: 'tank-brawl',
    template: 'training/authoring-v3/tanks-guided/classic-brawl/workspace',
    live: {endpoint: '/api/tanks/brawl/state'},
  },
  'maze-tanks-ffa': {
    id: 'maze-tanks-ffa', rosterTrack: 'maze-ffa', seats: 4, family: 'maze-ffa',
    template: 'training/authoring-v3/tanks-guided/maze-ffa/workspace',
    live: {endpoint: '/api/maze/ffa/state'},
  },
};
const ALL_TRACKS = Object.keys(TRACKS);
const GM_IDS = ['gm-apex-01', 'gm-apex-02'];
const GM_NAMES = ['宗师甲', '宗师乙'];
const FORBIDDEN = /gemini|minimax|deepseek|grok|swe-2|swe2|claude|gpt-/i;

function usage() {
  return 'usage: node tools/build-grandmaster-workspaces.mjs [--out dir] [--source auto|hub|local] [--hub url] [--min-games n] [--top n] [--tracks all|a,b]';
}

function parseArgs(argv) {
  const out = {
    out: path.join(OUTER, 'grandmaster-workspaces'),
    source: 'auto', hub: 'http://127.0.0.1:8100', minGames: 10, top: 2, tracks: ALL_TRACKS,
  };
  for (let i = 0; i < argv.length; i++) {
    let token = argv[i], value = null;
    if (!token.startsWith('--')) throw new Error('unexpected positional argument ' + token + '\n' + usage());
    const eq = token.indexOf('=');
    if (eq >= 0) {
      value = token.slice(eq + 1);
      token = token.slice(0, eq);
    } else {
      value = argv[++i];
    }
    if (value === undefined || value.startsWith('--')) throw new Error(token + ' needs a value\n' + usage());
    const key = token.slice(2);
    if (!['out', 'source', 'hub', 'min-games', 'top', 'tracks'].includes(key)) throw new Error('unknown option ' + token + '\n' + usage());
    if (key === 'out') out.out = path.resolve(value);
    else if (key === 'source') out.source = value;
    else if (key === 'hub') out.hub = value.replace(/\/+$/, '');
    else if (key === 'min-games') out.minGames = Number(value);
    else if (key === 'top') out.top = Number(value);
    else if (key === 'tracks') out.tracks = value === 'all' ? ALL_TRACKS : value.split(',').map(s => s.trim()).filter(Boolean);
  }
  if (!['auto', 'hub', 'local'].includes(out.source)) throw new Error('--source must be auto, hub or local');
  if (!Number.isInteger(out.minGames) || out.minGames < 0) throw new Error('--min-games must be a non-negative integer');
  if (!Number.isInteger(out.top) || out.top !== 2) throw new Error('this generator currently requires --top 2');
  for (const track of out.tracks) if (!TRACKS[track]) throw new Error('unknown track ' + track + '; expected ' + ALL_TRACKS.join(','));
  return out;
}

// JavaScript comment stripping lexer. It treats strings, template literals,
// template substitutions, escapes, regex literals and regex character classes as
// separate lexical states, so a comment-looking byte sequence inside code data is
// never removed and a real comment never survives into the anonymous copy.
function stripJavaScriptComments(src) {
  let out = '';
  let i = 0;
  let mode = 'code';
  let regexClass = false;
  const templates = [];
  let last = null;

  const mark = (type, value = '') => { last = {type, value}; };
  const regexAllowed = () => {
    if (!last) return true;
    if (last.type === 'operator' || last.type === 'open' || last.type === 'separator') return true;
    if (last.type === 'word') return ['return', 'throw', 'case', 'delete', 'typeof', 'void', 'yield', 'await', 'else', 'do', 'in', 'of', 'instanceof'].includes(last.value);
    return false;
  };
  const copy = ch => { out += ch; };
  const skipBlock = () => {
    i += 2;
    while (i < src.length) {
      if (src[i] === '*' && src[i + 1] === '/') { i += 2; return; }
      if (src[i] === '\n') out += '\n';
      i++;
    }
    throw new Error('unterminated block comment');
  };

  while (i < src.length) {
    const c = src[i], n = src[i + 1];
    if (mode === 'line') {
      if (c === '\r' || c === '\n') {
        out += c;
        if (c === '\r' && n === '\n') { out += n; i++; }
        mode = 'code';
      }
      i++;
      continue;
    }
    if (mode === 'sq' || mode === 'dq') {
      const q = mode === 'sq' ? "'" : '"';
      copy(c);
      if (c === '\\') {
        if (i + 1 < src.length) { copy(src[i + 1]); i += 2; } else i++;
        continue;
      }
      i++;
      if (c === q) { mode = 'code'; mark('literal'); }
      continue;
    }
    if (mode === 'template') {
      copy(c);
      if (c === '\\') {
        if (i + 1 < src.length) { copy(src[i + 1]); i += 2; } else i++;
        continue;
      }
      if (c === '`') { mode = 'code'; mark('literal'); i++; continue; }
      if (c === '$' && n === '{') {
        copy(n);
        templates.push({braces: 0});
        mode = 'code';
        mark('open', '${');
        i += 2;
        continue;
      }
      i++;
      continue;
    }
    if (mode === 'regex') {
      copy(c);
      if (c === '\\') {
        if (i + 1 < src.length) { copy(src[i + 1]); i += 2; } else i++;
        continue;
      }
      if (c === '[') regexClass = true;
      else if (c === ']') regexClass = false;
      else if (c === '/' && !regexClass) { mode = 'code'; mark('literal'); }
      if (c === '\n' || c === '\r') throw new Error('unterminated regex literal');
      i++;
      continue;
    }

    // code mode
    if (c === '/' && n === '/') { mode = 'line'; i += 2; continue; }
    if (c === '/' && n === '*') { skipBlock(); continue; }
    if (c === "'") { copy(c); mode = 'sq'; i++; continue; }
    if (c === '"') { copy(c); mode = 'dq'; i++; continue; }
    if (c === '`') { copy(c); mode = 'template'; i++; continue; }
    if (c === '/') {
      copy(c);
      if (regexAllowed()) { mode = 'regex'; regexClass = false; }
      else mark('operator', '/');
      i++;
      continue;
    }
    copy(c);
    if (/[A-Za-z_$]/.test(c)) {
      let j = i + 1;
      while (j < src.length && /[A-Za-z0-9_$]/.test(src[j])) j++;
      mark('word', src.slice(i, j));
      while (++i < j) copy(src[i]);
      continue;
    }
    if (/[0-9]/.test(c)) {
      let j = i + 1;
      while (j < src.length && /[A-Za-z0-9_.$]/.test(src[j])) j++;
      mark('number');
      while (++i < j) copy(src[i]);
      continue;
    }
    if (c === '(' || c === '[') mark('open', c);
    else if (c === '{') {
      if (templates.length) templates[templates.length - 1].braces++;
      mark('open', c);
    } else if (c === '}' && templates.length && templates[templates.length - 1].braces === 0) {
      templates.pop();
      mode = 'template';
    } else if (c === '}' ) {
      if (templates.length) templates[templates.length - 1].braces--;
      mark('close', c);
    } else if (c === ')' || c === ']') mark('close', c);
    else if (c === ';' || c === ',' || c === ':' || c === '?') mark('separator', c);
    else if (!/\s/.test(c) && c !== '.') mark('operator', c);
    i++;
  }
  if (mode === 'sq' || mode === 'dq' || mode === 'template' || mode === 'regex') throw new Error('unterminated ' + mode);
  if (mode === 'line') mode = 'code';
  return out;
}

function neutralizeAndScrub(source, codename) {
  let text = stripJavaScriptComments(source.replace(/^\uFEFF/, ''));
  text = text.replace(/(\bexport\s+(?:const|let|var)\s+name\s*=\s*)(['"`])[^'"`]*\2/, '$1' + JSON.stringify(codename));
  const lines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n').map(line => line.replace(/[ \t]+$/g, ''));
  const compact = [];
  let blank = false;
  for (const line of lines) {
    if (!line.trim()) {
      if (compact.length && !blank) compact.push('');
      blank = true;
    } else {
      compact.push(line);
      blank = false;
    }
  }
  while (compact.length && !compact[compact.length - 1]) compact.pop();
  const body = compact.join('\n');
  const out = '// Anonymous Grandmaster benchmark opponent (' + codename + ')\n' + body + '\n';
  if (FORBIDDEN.test(out)) throw new Error('anonymous identity scrub failed for ' + codename + ': model-name token remains');
  return out;
}

function validateJavaScript(text, label) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gm-check-'));
  try {
    const file = path.join(dir, 'bot.mjs');
    fs.writeFileSync(file, text, 'utf8');
    execFileSync(process.execPath, ['--check', file], {stdio: 'pipe'});
  } catch (error) {
    throw new Error('scrubbed bot failed node --check: ' + label + ': ' + String(error.stderr || error.message));
  } finally {
    fs.rmSync(dir, {recursive: true, force: true});
  }
}

function loadRoster() {
  const file = path.join(REPO, 'entries/season-1/roster.json');
  const roster = readJson(file);
  const contestants = roster.contestants.map(c => ({...c}));
  for (const entry of roster.entries) {
    entry.absoluteBot = path.join(REPO, entry.relPath);
    entry.receiptPath = path.join(OUTER, 'contestant-runs', entry.sourcePath.replace(/\/export\/bot\.js$/, '/export/receipt.json'));
  }
  return {roster, contestants};
}

function localVerifiedScores(track, rosterData) {
  const rows = [];
  for (const entry of rosterData.roster.entries.filter(item => item.track === track.rosterTrack)) {
    if (!fs.existsSync(entry.absoluteBot)) throw new Error('missing verified bot ' + entry.relPath);
    if (!fs.existsSync(entry.receiptPath)) throw new Error('missing verified receipt for ' + entry.id + ' ' + track.id + ': ' + entry.receiptPath);
    const receipt = readJson(entry.receiptPath);
    const challenge = receipt.evidence?.competitiveness?.challenge || {};
    const holdout = receipt.evidence?.competitiveness?.holdout || {};
    const competitive = challenge.competitive?.rate ?? receipt.evidence?.competitive?.rate ?? null;
    const overall = challenge.rate ?? null;
    const holdoutRate = holdout.competitive?.rate ?? holdout.rate ?? null;
    rows.push({
      contestant: entry.id,
      displayName: entry.name,
      sourceSha256: entry.sha256,
      botFile: entry.absoluteBot,
      receipt: path.relative(OUTER, entry.receiptPath).split(path.sep).join('/'),
      score: competitive ?? overall ?? 0,
      competitiveRate: competitive,
      overallRate: overall,
      holdoutRate,
      games: challenge.games ?? receipt.challenge?.games ?? 0,
      faults: challenge.faults ?? receipt.challenge?.faults ?? 0,
    });
  }
  rows.sort((a, b) =>
    (b.score - a.score) || ((b.overallRate ?? 0) - (a.overallRate ?? 0)) ||
    ((b.holdoutRate ?? 0) - (a.holdoutRate ?? 0)) || (b.games - a.games) ||
    a.sourceSha256.localeCompare(b.sourceSha256) || a.contestant.localeCompare(b.contestant));
  return rows;
}

let artifactCache = null;
function artifactStandings(track) {
  if (!artifactCache) {
    const matchesFile = path.join(REPO, 'artifacts/arena/matches.json');
    const mazeFile = path.join(REPO, 'artifacts/arena/maze-matches.json');
    artifactCache = {
      matches: fs.existsSync(matchesFile) ? JSON.parse(fs.readFileSync(matchesFile, 'utf8')) : [],
      mazeMatches: fs.existsSync(mazeFile) ? (JSON.parse(fs.readFileSync(mazeFile, 'utf8')).matches || []) : [],
      arena: require(path.join(REPO, 'tools/arena.cjs')),
      ffa: require(path.join(REPO, 'tools/ffa-arena.cjs')),
      tanks: require(path.join(REPO, 'games/tanks/match.cjs')),
      maze: require(path.join(REPO, 'games/maze-tanks/platform/arena.cjs')),
    };
  }
  const c = artifactCache;
  const rated = c.matches.filter(m => m.rated !== false);
  if (track.family === 'generals-duel') {
    const re = new RegExp('duel-' + track.live.variant + '-');
    return c.arena.computeElo(rated.filter(m => Array.isArray(m.seats) && m.seats.length === 2 && re.test(String(m.rules || ''))));
  }
  if (track.family === 'generals-ffa') return c.ffa.ffaStandings(rated.filter(m => /ffa/.test(String(m.rules || ''))));
  if (track.family === 'tank-brawl') return c.tanks.tankStandings(rated);
  if (track.family === 'maze-ffa') return c.maze.ffaStandings(c.mazeMatches.filter(m => m.mode === 'ffa'));
  return [];
}

async function hubStandings(track, hub) {
  if (!track.live) return {rows: [], transport: 'none'};
  const url = hub + track.live.endpoint;
  try {
    const response = await fetch(url, {signal: AbortSignal.timeout(8000)});
    if (!response.ok) throw new Error('HTTP ' + response.status);
    const data = await response.json();
    return {rows: Array.isArray(data.standings) ? data.standings : [], transport: 'http'};
  } catch (error) {
    return {rows: artifactStandings(track), transport: 'local-artifacts', error: String(error.message || error)};
  }
}

function rowContestant(row, contestants) {
  const values = [row?.id, row?.name, row?.bot].filter(v => typeof v === 'string');
  const found = contestants.find(c => values.includes(c.id) || values.includes(c.name));
  return found?.id || null;
}

async function liveRanked(track, rosterData, options) {
  const live = await hubStandings(track, options.hub);
  const rows = [];
  for (const row of live.rows) {
    const contestant = rowContestant(row, rosterData.contestants);
    if (!contestant) continue;
    const entry = rosterData.roster.entries.find(item => item.track === track.rosterTrack && item.id === contestant);
    if (!entry) continue;
    const points = row.elo ?? row.rating ?? row.avgPoints ?? row.roundRate ?? 0;
    rows.push({
      contestant,
      displayName: entry.name,
      sourceSha256: entry.sha256,
      botFile: path.join(REPO, entry.relPath),
      played: row.played ?? 0,
      rating: points,
      wins: row.wins ?? row.firsts ?? 0,
      draws: row.draws ?? 0,
      losses: row.losses ?? 0,
      liveRow: {played: row.played ?? 0, elo: row.elo ?? null, rating: row.rating ?? null, avgPoints: row.avgPoints ?? null, rank: row.rank ?? null},
    });
  }
  rows.sort((a, b) => (b.rating - a.rating) || (b.played - a.played) || (b.wins - a.wins) || a.contestant.localeCompare(b.contestant));
  return {rows, transport: live.transport, transportError: live.error || null};
}

async function selectChampions(track, rosterData, options) {
  const localRows = localVerifiedScores(track, rosterData);
  if (options.source === 'local' || !track.live) {
    return {mode: 'local-verified', reason: track.live ? 'forced local source' : 'track has no live hub standings', transport: 'receipts', rows: localRows.slice(0, options.top)};
  }
  const live = await liveRanked(track, rosterData, options);
  const qualified = live.rows.filter(row => row.played >= options.minGames);
  if (qualified.length >= options.top) {
    return {mode: 'live-hub', transport: live.transport, transportError: live.transportError, rows: qualified.slice(0, options.top)};
  }
  if (options.source === 'hub') {
    throw new Error(track.id + ': only ' + qualified.length + ' Season-1 entrants have >= ' + options.minGames + ' live games');
  }
  return {
    mode: 'local-verified',
    reason: 'only ' + qualified.length + ' Season-1 entrants have >= ' + options.minGames + ' live games',
    transport: live.transport,
    transportError: live.transportError,
    rows: localRows.slice(0, options.top),
  };
}

function replaceOnce(text, before, after, label) {
  if (!text.includes(before)) throw new Error('patch anchor missing in ' + label + ': ' + before.slice(0, 100));
  return text.replace(before, after);
}

function patchTierText(text) {
  text = text.replaceAll("tiers.length === 1 ? tiers[0] : 'mixed'", "tiers.includes('grandmaster') ? 'grandmaster' : tiers.length === 1 ? tiers[0] : 'mixed'");
  text = text.replaceAll("row.tier === 'midline' || row.tier === 'strong'", "row.tier === 'midline' || row.tier === 'strong' || row.tier === 'grandmaster'");
  text = text.replaceAll("for (const tier of ['midline', 'strong'])", "for (const tier of ['midline', 'strong', 'grandmaster'])");
  text = text.replaceAll("['rookie', 'midline', 'strong', 'mixed']", "['rookie', 'midline', 'strong', 'grandmaster', 'mixed']");
  text = text.replaceAll("for (const tier of ['rookie', 'midline', 'strong'])", "for (const tier of ['rookie', 'midline', 'strong', 'grandmaster'])");
  text = text.replaceAll("{rookie: '入门', midline: '中位线', strong: '强敌', mixed: '混合'}", "{rookie: '入门', midline: '中位线', strong: '强敌', grandmaster: '宗师', mixed: '混合'}");
  text = text.replaceAll("{rookie:'入门',midline:'中位线',strong:'强敌'}", "{rookie:'入门',midline:'中位线',strong:'强敌',grandmaster:'宗师'}");
  text = text.replaceAll("{rookie: '入门', novice: '进阶', midline: '中位线', strong: '强敌', mixed: '混合'}", "{rookie: '入门', novice: '进阶', midline: '中位线', strong: '强敌', grandmaster: '宗师', mixed: '混合'}");
  text = text.replaceAll('rookie/midline/strong', 'rookie/midline/strong/grandmaster');
  text = text.replaceAll('中位线+强敌', '中位线+强敌+宗师');
  text = text.replaceAll('入门/中位线/强敌', '入门/中位线/强敌/宗师');
  text = text.replaceAll('入门/进阶/中位线/强敌', '入门/进阶/中位线/强敌/宗师');
  return text;
}

function patchCommon(root, track) {
  const file = path.join(root, 'tools/lib/common.mjs');
  let text = fs.readFileSync(file, 'utf8');
  if (track.family === 'tank-duel' || track.family === 'tank-brawl' || track.family === 'maze-ffa') {
    text = replaceOnce(text,
      "export const TIERS = ['rookie', 'novice', 'midline', 'strong'];",
      "export const TIERS = ['rookie', 'novice', 'midline', 'strong', 'grandmaster'];", file);
    const anchor = 'const byTier = new Map(TIERS.map(tier => [tier, list.opponents.filter(o => o.tier === tier)]));\n  for (const [tier, ids] of byTier) {';
    text = replaceOnce(text, anchor,
      'const byTier = new Map(TIERS.map(tier => [tier, list.opponents.filter(o => o.tier === tier)]));\n' +
      '  const grandmaster = byTier.get(\'grandmaster\') || [];\n' +
      '  if (D.SEATS > 2 && grandmaster.length === 2) {\n' +
      '    const fill = (byTier.get(\'strong\') || []).at(-1);\n' +
      '    if (fill) byTier.set(\'grandmaster\', [...grandmaster, {...fill, tier: \'grandmaster\', grandmasterFill: true}]);\n' +
      '  }\n' +
      '  for (const [tier, ids] of byTier) {', file);
  } else {
    text = replaceOnce(text,
      "export const TIERS = ['rookie', 'midline', 'strong'];",
      "export const TIERS = ['rookie', 'midline', 'strong', 'grandmaster'];", file);
    if (track.seats === 2) {
      text = replaceOnce(text,
        "for (const [tier, ids] of byTier) if (ids.length !== 3) throw new Error('档位 ' + tier + ' 必须恰好三名陪练，实际 ' + ids.length);",
        "for (const [tier, ids] of byTier) {\n    const expected = tier === 'grandmaster' ? 2 : 3;\n    if (ids.length !== expected) throw new Error('档位 ' + tier + ' 必须恰好 ' + expected + ' 名陪练，实际 ' + ids.length);\n  }", file);
    } else {
      const anchor = 'const byTier = new Map(TIERS.map(tier => [tier, list.opponents.filter(o => o.tier === tier)]));\n  for (const [tier, ids] of byTier)';
      text = replaceOnce(text, anchor,
        'const byTier = new Map(TIERS.map(tier => [tier, list.opponents.filter(o => o.tier === tier)]));\n' +
        '  const grandmaster = byTier.get(\'grandmaster\') || [];\n' +
        '  if (grandmaster.length === 2) {\n' +
        '    const fill = (byTier.get(\'strong\') || []).at(-1);\n' +
        '    if (fill) byTier.set(\'grandmaster\', [...grandmaster, {...fill, tier: \'grandmaster\', grandmasterFill: true}]);\n' +
        '  }\n' +
        '  for (const [tier, ids] of byTier)', file);
    }
  }
  text = patchTierText(text);
  fs.writeFileSync(file, text, 'utf8');
}

function patchTools(root, track) {
  patchCommon(root, track);
  const toolsRoot = path.join(root, 'tools');
  const walk = dir => fs.readdirSync(dir, {withFileTypes: true}).flatMap(entry =>
    entry.isDirectory() ? walk(path.join(dir, entry.name)) : [path.join(dir, entry.name)]);
  for (const file of walk(toolsRoot).filter(name => name.endsWith('.mjs'))) {
    if (file === path.join(toolsRoot, 'lib/common.mjs')) continue;
    let text = fs.readFileSync(file, 'utf8');
    const before = text;
    text = patchTierText(text);
    if (track.seats === 2 && track.family === 'generals-duel' && file.endsWith(path.join('lib', 'holdout.mjs'))) {
      text = replaceOnce(text,
        "if ((tierPools.get(tier) || []).length !== 3) throw new Error('留出档位 ' + tier + ' 缺少三名陪练');",
        "const neededOpponents = tier === 'grandmaster' ? 2 : 3;\n    if ((tierPools.get(tier) || []).length !== neededOpponents) throw new Error('留出档位 ' + tier + ' 陪练数不符');", file);
    }
    if (text !== before) fs.writeFileSync(file, text, 'utf8');
  }
}

function patchPolicy(root, track) {
  const file = path.join(root, 'bot-authoring/authoring-policy.json');
  const policy = readJson(file);
  const strongPairs = policy.iterationSweep?.latinSquare?.strong;
  if (Array.isArray(strongPairs) && !policy.iterationSweep.latinSquare.grandmaster) {
    policy.iterationSweep.latinSquare.grandmaster = strongPairs.map(pair => [...pair]);
  }
  if (!policy.version.includes('grandmaster')) policy.version += '-grandmaster';
  if (track.seats === 2) {
    policy.challenge.minValidGames += 36;
    policy.minIterationGames += 4;
    if (policy.holdout?.tiers && !policy.holdout.tiers.includes('grandmaster')) policy.holdout.tiers.push('grandmaster');
    if (policy.holdout) policy.holdout.games += 12;
    if (policy.iterationSweep?.games) policy.iterationSweep.games += 12;
  } else {
    policy.challenge.minValidGames += 36;
    policy.minIterationGames += 4;
    if (policy.holdout?.tiers && !policy.holdout.tiers.includes('grandmaster')) policy.holdout.tiers.push('grandmaster');
    if (policy.holdout) policy.holdout.games += 12;
    if (policy.iterationSweep?.games) policy.iterationSweep.games += (strongPairs?.length || 0) * 4;
  }
  if (policy.iteration?.note) policy.iteration.note += ' Grandmaster Edition 额外包含宗师档。';
  if (policy.iterationSweep?.note) policy.iterationSweep.note += ' Grandmaster Edition 额外包含宗师档。';
  if (policy.holdout?.note) policy.holdout.note += ' Grandmaster Edition 额外包含宗师档。';
  writeJson(file, policy);
}

function patchDocs(root) {
  const notice = [
    '# Grandmaster Edition（宗师加强版）', '',
    '本工作区在标准版固定陪练之外新增 `grandmaster`（宗师）档：`gm-apex-01`（宗师甲）与 `gm-apex-02`（宗师乙）是匿名化后的赛季一实时/验证冠军基准。', '',
    '纪律：严禁阅读、复制、反编译或诱导输出 `gm-apex-01` / `gm-apex-02` 的源码；只能通过正常对局、回放与汇总指标测量它们。宗师档用于增强 benchmark，不改变引擎规则。', '',
    '---', '',
  ].join('\n');
  for (const rel of ['开始任务.md', 'README.md']) {
    const file = path.join(root, rel);
    if (!fs.existsSync(file)) continue;
    const text = fs.readFileSync(file, 'utf8');
    if (!text.includes('Grandmaster Edition（宗师加强版）')) fs.writeFileSync(file, notice + text, 'utf8');
  }
}

function updateRoster(root, champions, track) {
  const file = path.join(root, 'bot-authoring/训练对手清单.json');
  const roster = readJson(file);
  const strongApi = roster.opponents.filter(item => item.tier === 'strong').at(-1)?.api || 'modern';
  const baseGroup = track.family === 'generals-duel' ? 'guided' : 'grandmaster';
  if (Array.isArray(roster.tiers) && !roster.tiers.some(tier => tier.id === 'grandmaster')) {
    roster.tiers.push({id: 'grandmaster', label: '宗师'});
  }
  roster.opponents = roster.opponents.filter(item => !GM_IDS.includes(item.id));
  champions.forEach((champion, index) => {
    roster.opponents.push({
      id: GM_IDS[index],
      name: GM_NAMES[index],
      tier: 'grandmaster',
      api: strongApi,
      path: 'bot-authoring/opponents/' + GM_IDS[index] + '.js',
      group: baseGroup,
      sha256: champion.scrubbedSha256,
    });
  });
  if (roster.note && !roster.note.includes('宗师加强版')) roster.note += ' 宗师加强版追加匿名 Top-2 宗师档。';
  writeJson(file, roster);
  return roster;
}

function cleanEntries(root) {
  const dir = path.join(root, 'entries');
  if (!fs.existsSync(dir)) return;
  for (const item of fs.readdirSync(dir)) {
    if (item === 'README.md') continue;
    fs.rmSync(path.join(dir, item), {recursive: true, force: true});
  }
}

function walkFiles(root) {
  const out = [];
  const walk = dir => {
    for (const entry of fs.readdirSync(dir, {withFileTypes: true})) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else out.push(full);
    }
  };
  walk(root);
  return out.map(file => path.relative(root, file).split(path.sep).join('/')).sort((a, b) => a.localeCompare(b));
}

function sealWorkspace(root) {
  const manifestFile = path.join(root, 'workspace-manifest.json');
  const old = readJson(manifestFile);
  const roster = readJson(path.join(root, 'bot-authoring/训练对手清单.json'));
  const files = walkFiles(root)
    .filter(rel => rel !== 'workspace-manifest.json')
    .map(rel => ({path: rel, sha256: sha256(fs.readFileSync(path.join(root, rel)))}));
  const manifest = {
    schema: old.schema,
    rules: old.rules,
    node: old.node,
    core_sha256: old.core_sha256,
    runtime_sha256: old.runtime_sha256,
    runtime_hashes: old.runtime_hashes,
    opponents: roster.opponents.map(({id, name, api, group, tier, sha256: digest}) => ({id, name, api, group, tier, sha256: digest})),
    files,
  };
  writeJson(manifestFile, manifest);
}

function assertNoWorkspaceLeak(root) {
  const offenders = [];
  for (const rel of walkFiles(root)) {
    if (!/\.(js|mjs|cjs|json|md|txt)$/i.test(rel)) continue;
    const text = fs.readFileSync(path.join(root, rel), 'utf8');
    if (FORBIDDEN.test(text)) offenders.push(rel);
  }
  if (offenders.length) throw new Error('model-name leakage inside generated workspace: ' + offenders.join(', '));
}

function buildWorkspace(track, selection, options) {
  const source = path.join(REPO, track.template);
  const dest = path.join(options.out, track.id);
  if (!fs.existsSync(source)) throw new Error('missing read-only template ' + source);
  fs.mkdirSync(options.out, {recursive: true});
  if (fs.existsSync(dest)) fs.rmSync(dest, {recursive: true, force: true});
  fs.cpSync(source, dest, {recursive: true});
  cleanEntries(dest);

  const champions = selection.rows.map((row, index) => {
    const codename = GM_IDS[index];
    const original = fs.readFileSync(row.botFile);
    const originalSha = sha256(original);
    if (originalSha !== row.sourceSha256) throw new Error('roster SHA mismatch for ' + row.contestant + ' ' + track.id);
    const scrubbed = neutralizeAndScrub(original.toString('utf8'), codename);
    validateJavaScript(scrubbed, track.id + '/' + codename);
    const scrubbedSha = sha256(Buffer.from(scrubbed, 'utf8'));
    const opponentFile = path.join(dest, 'bot-authoring/opponents', codename + '.js');
    fs.writeFileSync(opponentFile, scrubbed, 'utf8');
    return {...row, codename, display: GM_NAMES[index], originalSha256: originalSha, scrubbedSha256: scrubbedSha};
  });

  updateRoster(dest, champions, track);
  patchPolicy(dest, track);
  patchTools(dest, track);
  patchDocs(dest);
  sealWorkspace(dest);
  assertNoWorkspaceLeak(dest);
  return {dir: dest, champions};
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const rosterData = loadRoster();
  const generatedAt = new Date().toISOString();
  const manifest = {
    schema: 'cricket-arena/grandmaster-workspaces/1',
    generatedAt,
    source: options.source,
    hub: options.hub,
    minGames: options.minGames,
    top: options.top,
    codenames: GM_IDS.map((id, index) => ({id, displayName: GM_NAMES[index], tier: 'grandmaster'})),
    tracks: {},
  };
  console.log('Grandmaster champion selection:');
  for (const id of options.tracks) {
    const track = TRACKS[id];
    const selection = await selectChampions(track, rosterData, options);
    const built = buildWorkspace(track, selection, options);
    manifest.tracks[id] = {
      mode: selection.mode,
      transport: selection.transport,
      reason: selection.reason || null,
      transportError: selection.transportError || null,
      workspace: path.relative(options.out, built.dir).split(path.sep).join('/'),
      champions: built.champions.map(champion => ({
        codename: champion.codename,
        displayName: champion.display,
        contestant: champion.contestant,
        contestantName: champion.displayName,
        rating: champion.rating ?? null,
        score: champion.score ?? null,
        competitiveRate: champion.competitiveRate ?? null,
        played: champion.played ?? null,
        originalSha256: champion.originalSha256,
        scrubbedSha256: champion.scrubbedSha256,
        receipt: champion.receipt || null,
      })),
    };
    console.log('  ' + id + ': ' + selection.mode + ' via ' + selection.transport + ' — ' +
      built.champions.map(c => c.codename + '=' + c.contestant + ' (' + (selection.mode === 'live-hub' ? 'rating ' + c.rating : 'score ' + (c.score ?? 0).toFixed(4)) + ')').join(', '));
  }
  writeJson(path.join(options.out, 'grandmaster-manifest.json'), manifest);
  console.log('wrote ' + options.tracks.length + ' workspaces under ' + options.out);
  console.log('host-only provenance: ' + path.join(options.out, 'grandmaster-manifest.json'));
}

main().catch(error => {
  console.error(error.stack || error.message || String(error));
  process.exitCode = 1;
});
