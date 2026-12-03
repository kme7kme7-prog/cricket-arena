#!/usr/bin/env node
// Import the verified v2.0 contestant exports into the repo-local season store.
//
// The source of truth outside this repository is ../contestant-runs/.  A bot is
// imported only from submissions/<source-sha>/export/bot.js when that export has
// a readiness or receipt record with ready:true.  Scratch files and unverified
// candidate drafts are never read by this script.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {fileURLToPath} from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const RUNS = path.resolve(ROOT, '..', 'contestant-runs');
const OUT = path.join(ROOT, 'entries', 'season-1');

export const CONTESTANTS = Object.freeze([
  Object.freeze({id: 'gemini-4-hydrogen-xhigh', name: 'Gemini 4 Hydrogen'}),
  Object.freeze({id: 'swe-2.1-max', name: 'SWE-2.1 Max'}),
  Object.freeze({id: 'swe-2-max', name: 'SWE-2 Max'}),
  Object.freeze({id: 'deepseek-v4.1-flash-1017', name: 'DeepSeek V4.1 Flash'}),
  Object.freeze({id: 'grok-4.7-xhigh', name: 'Grok 4.7'}),
  Object.freeze({id: 'swe-2-flash-max', name: 'SWE-2 Flash'}),
  Object.freeze({id: 'minimax-m78-max', name: 'MiniMax M78 Max'}),
]);

// maze-duel deliberately reuses the maze-tanks-ffa export: the authoring-v3
// maze bot interface is seat-count agnostic.  tank-duel is archived for future
// use but is not one of the six active scheduler tracks.
const TRACK_SPECS = Object.freeze([
  Object.freeze({track: 'duel-standard', bases: ['duel-standard/entries', 'generals-classic-suite/duel/entries'], active: true}),
  Object.freeze({track: 'duel-supply', bases: ['duel-supply/entries'], active: true}),
  Object.freeze({track: 'ffa', bases: ['ffa/entries', 'generals-classic-suite/ffa/entries'], active: true}),
  Object.freeze({track: 'tank-brawl', bases: ['tank-brawl/entries', 'tanks-classic-suite/brawl/entries'], active: true}),
  Object.freeze({track: 'maze-duel', bases: ['maze-tanks-ffa/entries'], active: true, sharedSource: 'maze-tanks-ffa'}),
  Object.freeze({track: 'maze-ffa', bases: ['maze-tanks-ffa/entries'], active: true, sharedSource: 'maze-tanks-ffa'}),
  Object.freeze({track: 'tank-duel', bases: ['tank-duel/entries', 'tanks-classic-suite/duel/entries'], active: false, archive: true}),
]);

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const slash = (p) => p.replace(/\\/g, '/');

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function metadataFor(exportDir, submissionSha) {
  const readiness = readJson(path.join(exportDir, 'readiness.json'));
  const receipt = readJson(path.join(exportDir, 'receipt.json'));
  const candidates = [];
  for (const [kind, row] of [['readiness', readiness], ['receipt', receipt]]) {
    if (!row || row.ready !== true) continue;
    if (row.source_sha256 && row.source_sha256 !== submissionSha) continue;
    const stamp = row.generated_at || (row.evidence && row.evidence.at) || row.at || '';
    candidates.push({
      kind,
      ready: true,
      generatedAt: stamp,
      time: Date.parse(stamp) || 0,
      sourceSha256: row.source_sha256 || submissionSha,
    });
  }
  candidates.sort((a, b) => b.time - a.time || (a.kind === 'readiness' ? -1 : 1));
  return candidates[0] || null;
}

function findVerifiedExports(baseDir) {
  const out = [];
  if (!fs.existsSync(baseDir)) return out;
  for (const entryEnt of fs.readdirSync(baseDir, {withFileTypes: true})) {
    if (!entryEnt.isDirectory()) continue;
    const submissionsDir = path.join(baseDir, entryEnt.name, 'submissions');
    if (!fs.existsSync(submissionsDir)) continue;
    for (const subEnt of fs.readdirSync(submissionsDir, {withFileTypes: true})) {
      if (!subEnt.isDirectory() || !/^[a-f0-9]{64}$/i.test(subEnt.name)) continue;
      const submissionDir = path.join(submissionsDir, subEnt.name);
      const exportDir = path.join(submissionDir, 'export');
      const botFile = path.join(exportDir, 'bot.js');
      if (!fs.existsSync(botFile)) continue;
      const meta = metadataFor(exportDir, subEnt.name.toLowerCase());
      if (!meta) continue;
      out.push({
        entryId: entryEnt.name,
        submissionSha: subEnt.name.toLowerCase(),
        submissionDir,
        exportDir,
        botFile,
        ...meta,
      });
    }
  }
  return out;
}

function latestVerifiedExport(contestant, spec) {
  const all = [];
  for (const relBase of spec.bases) {
    const base = path.join(RUNS, contestant.id, relBase);
    for (const row of findVerifiedExports(base)) all.push({...row, base, relBase});
  }
  if (!all.length) {
    throw new Error(contestant.id + ' / ' + spec.track + '：没有找到 ready:true 的 verified export');
  }
  all.sort((a, b) => b.time - a.time || a.submissionSha.localeCompare(b.submissionSha));
  return all[0];
}

function zipEvidence(submissionDir) {
  const zips = fs.readdirSync(submissionDir, {withFileTypes: true})
    .filter((ent) => ent.isFile() && ent.name.toLowerCase().endsWith('.zip'))
    .map((ent) => path.join(submissionDir, ent.name))
    .sort();
  if (!zips.length) return {sourceZip: null, sourceZipSha256: null};
  const file = zips[0];
  return {
    sourceZip: slash(path.relative(RUNS, file)),
    sourceZipSha256: sha256(fs.readFileSync(file)),
  };
}

function writeFileAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), {recursive: true});
  const tmp = file + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, file);
}

function importOne(contestant, spec) {
  const picked = latestVerifiedExport(contestant, spec);
  const code = fs.readFileSync(picked.botFile);
  const relPath = slash(path.join('entries', 'season-1', contestant.id, spec.track, 'bot.js'));
  const dest = path.join(ROOT, relPath);
  writeFileAtomic(dest, code);
  const zip = zipEvidence(picked.submissionDir);
  return {
    id: contestant.id,
    name: contestant.name,
    track: spec.track,
    relPath,
    sha256: sha256(code),
    bytes: code.length,
    sourceZip: zip.sourceZip,
    sourceSha256: picked.submissionSha,
    sourceZipSha256: zip.sourceZipSha256,
    sourceGeneratedAt: picked.generatedAt || null,
    sourceVerification: picked.kind,
    sourcePath: slash(path.relative(RUNS, picked.botFile)),
    active: Boolean(spec.active),
    archive: Boolean(spec.archive),
    sharedSource: spec.sharedSource || null,
  };
}

export function importContestants() {
  if (!fs.existsSync(RUNS)) throw new Error('缺少 contestant-runs 目录：' + RUNS);
  const entries = [];
  for (const contestant of CONTESTANTS) {
    for (const spec of TRACK_SPECS) entries.push(importOne(contestant, spec));
  }

  const roster = {
    schema: 'cricket-arena/season-roster/1',
    season: 'season-1',
    generatedAt: new Date().toISOString(),
    sourceRoot: slash(path.relative(ROOT, RUNS)) || '.',
    policy: {
      activeTracks: TRACK_SPECS.filter((x) => x.active).map((x) => x.track),
      archiveTracks: TRACK_SPECS.filter((x) => x.archive).map((x) => x.track),
      legacyDefault: 'excluded except tank-brawl legacy bots',
      legacyEnvOverride: 'NODE_INCLUDE_LEGACY_ROSTER=1',
    },
    contestants: CONTESTANTS.map((x) => ({...x})),
    entries,
  };
  writeFileAtomic(path.join(OUT, 'roster.json'), JSON.stringify(roster, null, 2) + '\n');
  return roster;
}

function main() {
  const roster = importContestants();
  const activeTracks = roster.policy.activeTracks;
  const counts = Object.fromEntries(activeTracks.map((track) => [
    track,
    roster.entries.filter((row) => row.track === track).length,
  ]));
  const maxBytes = Math.max(...roster.entries.map((row) => row.bytes));
  console.log('imported entries: ' + roster.entries.length);
  for (const track of activeTracks) console.log('  ' + track + ': ' + counts[track]);
  console.log('  tank-duel archive: ' + roster.entries.filter((row) => row.track === 'tank-duel').length);
  console.log('largest bot: ' + maxBytes + ' bytes');
  console.log('roster: ' + path.join(OUT, 'roster.json'));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error('import-contestants failed: ' + String((error && error.message) || error));
    process.exit(1);
  }
}
