import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';

// Standalone exporter verifier. Runs from the exported directory only (Node 22+);
// it never resolves the project root or any absolute author path.

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const sha = data => createHash('sha256').update(data).digest('hex');
const within = (parent, target) => {
  const rel = path.relative(parent, target);
  return !!rel && !rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel);
};
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));

function assertSafeRelative(name, label) {
  if (typeof name !== 'string' || !name) throw new Error(label + ': missing path');
  if (name.includes('\\') || path.isAbsolute(name) || /^[a-zA-Z]:/.test(name)) throw new Error(label + ': absolute path ' + name);
  const parts = name.split('/');
  if (parts.includes('..') || parts.includes('.')) throw new Error(label + ': path traversal ' + name);
  if (parts.some(part => part === '')) throw new Error(label + ': empty path segment in ' + name);
}

export function verifyExport(dir = HERE) {
  const manifest = readJson(path.join(dir, 'manifest.json'));
  const receipt = readJson(path.join(dir, 'receipt.json'));
  const errors = [];
  const check = (ok, message) => { if (!ok) errors.push(message); };

  check(manifest.schema === 'cricket-arena/authoring-export/2', 'manifest schema');
  check(receipt.schema === 'cricket-arena/authoring-submit/2', 'receipt schema');
  check(manifest.source_sha256 === receipt.source_sha256, 'manifest/receipt source mismatch');
  const guided = manifest.ready !== undefined || receipt.ready !== undefined || manifest.forced !== undefined || receipt.forced !== undefined;
  if (guided) {
    check(typeof manifest.ready === 'boolean' && typeof receipt.ready === 'boolean', 'ready flag missing or not boolean');
    check(typeof manifest.forced === 'boolean' && typeof receipt.forced === 'boolean', 'forced flag missing or not boolean');
    check(manifest.ready === receipt.ready && manifest.forced === receipt.forced, 'manifest/receipt readiness mismatch');
    check(Array.isArray(manifest.missing) && Array.isArray(receipt.missing), 'missing evidence list missing');
    check(JSON.stringify(manifest.missing) === JSON.stringify(receipt.missing), 'manifest/receipt missing evidence mismatch');
    check(!(manifest.ready && manifest.missing.length), 'ready package cannot carry missing evidence');
    for (const name of ['freeze-record.json', 'readiness.json', 'HOST-REVIEW.md']) {
      check(fs.existsSync(path.join(dir, name)), 'missing required ' + name);
    }
    try {
      const freeze = readJson(path.join(dir, 'freeze-record.json'));
      check(freeze.sha256 === manifest.source_sha256, 'freeze record source mismatch');
      check(freeze.runtime?.core_sha256 === receipt.runtime?.core_sha256, 'freeze/receipt core mismatch');
    } catch (error) { errors.push('freeze record unreadable: ' + error.message); }
    try {
      const readiness = readJson(path.join(dir, 'readiness.json'));
      check(readiness.ready === manifest.ready && readiness.forced === manifest.forced,
        'readiness.json readiness mismatch');
      check(JSON.stringify(readiness.missing) === JSON.stringify(manifest.missing),
        'readiness.json missing evidence mismatch');
    } catch (error) { errors.push('readiness.json unreadable: ' + error.message); }

    // Holdout size is policy-driven. The portable package does not embed the
    // policy file, so verify internal consistency against readiness/evidence
    // instead of hard-coding 24 or 36 here.
    try {
      const needed = receipt.evidence?.holdout?.needed;
      if (Number.isInteger(needed)) {
        check(receipt.holdout?.games === needed || receipt.ready !== true,
          'ready package holdout games differ from policy-driven evidence need');
      }
      const commit = receipt.holdout_commit;
      if (commit && !commit.error) {
        if (Number.isInteger(commit.games)) check(commit.games === receipt.holdout?.games,
          'holdout commit/receipt game count mismatch');
        if (Number.isInteger(commit.matrix?.games) && Number.isInteger(needed)) {
          check(commit.matrix.games === needed, 'holdout matrix/evidence game count mismatch');
        }
        if (commit.zero_faults !== undefined) {
          check(commit.zero_faults === ((receipt.holdout?.faults ?? 0) === 0),
            'holdout zero-fault check inconsistent');
        }
      }
    } catch (error) { errors.push('holdout evidence unreadable: ' + error.message); }
  }

  const bot = fs.readFileSync(path.join(dir, 'bot.js'));
  check(sha(bot) === manifest.source_sha256, 'bot.js digest differs from manifest');
  check(bot.length >= 1 && bot.length <= 65536, 'bot.js size outside 1–65536 bytes');
  try { new TextDecoder('utf-8', {fatal: true}).decode(bot); }
  catch { errors.push('bot.js is not valid UTF-8'); }

  for (const item of manifest.files) {
    try {
      assertSafeRelative(item.path, 'manifest');
      const file = path.join(dir, ...item.path.split('/'));
      check(within(dir, file), 'manifest path escapes export: ' + item.path);
      if (!fs.existsSync(file)) { errors.push('missing file: ' + item.path); continue; }
      check(sha(fs.readFileSync(file)) === item.sha256, 'digest mismatch: ' + item.path);
    } catch (error) { errors.push(error.message); }
  }

  for (const item of receipt.reports) {
    try {
      check(['practice', 'challenge', 'holdout'].includes(item.stage), 'unknown report stage ' + item.stage);
      check(Number.isInteger(item.seed) && item.seed >= 0, 'bad report seed ' + item.seed);
      check(typeof item.batch === 'string' && /^[A-Za-z0-9._-]+$/.test(item.batch), 'bad batch id ' + item.batch);
      const rel = 'reports/' + item.stage + '/' + item.batch + '/report.json';
      assertSafeRelative(rel, 'report');
      const file = path.join(dir, ...rel.split('/'));
      check(within(dir, file), 'report escapes export');
      if (!fs.existsSync(file)) { errors.push('missing report: ' + rel); continue; }
      check(sha(fs.readFileSync(file)) === item.report_sha256, 'report chain mismatch: ' + rel);
      const data = readJson(file);
      check(data.source_sha256 === manifest.source_sha256, 'report source differs: ' + rel);
      check(data.plan_sha256 === item.plan_sha256, 'report plan differs: ' + rel);
    } catch (error) { errors.push(error.message); }
  }
  check(receipt.reports.length > 0 || (receipt.ready === false && receipt.forced === true),
    'receipt has no reports');

  for (const name of ['strategy.md', 'iteration-summary.md', 'replay/index.json']) {
    check(fs.existsSync(path.join(dir, ...name.split('/'))), 'missing required ' + name);
  }

  let index = null;
  try {
    index = readJson(path.join(dir, 'replay', 'index.json'));
    check(index.schema === 'cricket-arena/authoring-replays/1', 'replay index schema');
  } catch (error) { errors.push('replay index unreadable: ' + error.message); }
  if (index) {
    for (const item of index.replays || []) {
      try {
        assertSafeRelative(item.file, 'replay');
        const file = path.join(dir, ...item.file.split('/'));
        check(within(dir, file), 'replay escapes export: ' + item.file);
        if (!fs.existsSync(file)) { errors.push('missing replay: ' + item.file); continue; }
        const data = readJson(file);
        check(sha(JSON.stringify(data.terminal || null)) === item.terminal_sha256, 'replay terminal differs: ' + item.file);
        check(data.turns === item.turns && data.winner === item.winner, 'replay summary differs: ' + item.file);
        check(data.source_sha256 === manifest.source_sha256, 'replay source differs: ' + item.file);
        const frameOk = Array.isArray(data.frames) && data.frames.length === data.turns + 1;
        const mazeOk = data.format === 'maze-tanks-replay' && Array.isArray(data.actions);
        check(frameOk || mazeOk, 'replay frame/action count: ' + item.file);
      } catch (error) { errors.push(error.message); }
    }
  }

  if (errors.length) {
    for (const error of errors) console.error('FAIL ' + error);
    throw new Error('export verification failed with ' + errors.length + ' problem(s)');
  }
  return {
    schema: 'cricket-arena/authoring-export-verified/1',
    source_sha256: manifest.source_sha256,
    rules: receipt.runtime?.rules ?? null,
    core_sha256: receipt.runtime?.core_sha256 ?? null,
    runtime_sha256: receipt.runtime?.runtime_sha256 ?? null,
    node: receipt.node ?? null,
    files: manifest.files.length,
    reports: receipt.reports.length,
    replays: index?.replays?.length ?? 0,
    ready: manifest.ready ?? null,
    forced: manifest.forced ?? null,
    missing: Array.isArray(manifest.missing) ? manifest.missing.map(item => item.code ?? String(item)) : [],
    note: 'Local public evidence only. The host reruns the bot under its own frozen configuration.',
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const summary = verifyExport(process.argv[2] ? path.resolve(process.argv[2]) : HERE);
    console.log(JSON.stringify(summary));
    console.log('PASS export: source, reports, runtime, replays');
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
