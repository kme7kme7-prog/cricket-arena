'use strict';
// Watch the published kits while entrants are working.
//
// Twice now a contestant AI wrote to `starter-standard/bot.js` - a published
// artefact - instead of its own copy under `contestants/`. The first time it
// went unnoticed for two hours. The second time it was caught only because a
// commit check happened to run.
//
// A published ZIP hash is an external promise, so this cannot be left to
// noticing. This polls the kits and, when a file drifts, restores it from git
// and records what happened.
//
// Usage:
//   node tools/watch-published.cjs              watch until stopped
//   node tools/watch-published.cjs --once       single check, exit 1 on drift
//   node tools/watch-published.cjs --interval 30
//
// Deleting is never recursive here either: files are restored with `git
// checkout`, not removed.
const {execFileSync} = require('node:child_process');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const KITS = ['starter', 'starter-standard', 'starter-ffa'];

const args = process.argv.slice(2);
const once = args.includes('--once');
const intervalArg = args.indexOf('--interval');
const intervalSec = intervalArg >= 0 ? Number(args[intervalArg + 1]) || 30 : 30;

const git = (cmd) => {
  try {
    return execFileSync('git', cmd, {cwd: ROOT, encoding: 'utf8', timeout: 30_000}).trim();
  } catch {
    return '';
  }
};

// Only paths under the published kits are considered.
function dirtyKits() {
  const status = git(['status', '--porcelain', '--', ...KITS]);
  if (!status) return [];
  return status
    .split('\n')
    .map((line) => line.slice(3).trim())
    .filter(Boolean)
    .filter((file) => KITS.some((k) => file.startsWith(`${k}/`)));
}

function scan({restore}) {
  const dirty = dirtyKits();
  if (!dirty.length) return {dirty: [], restored: []};

  const stamp = new Date().toISOString();
  console.log(`\n  ${stamp}  发现 ${dirty.length} 个已发布文件被改动：`);
  for (const file of dirty) {
    let size = '?';
    try {
      size = require('node:fs').statSync(path.join(ROOT, file)).size;
    } catch {
      size = 'missing';
    }
    console.log(`    ${file}  (${size} bytes)`);
  }

  if (!restore) return {dirty, restored: []};

  // Restore exactly the files git reports, one by one.
  const restored = [];
  for (const file of dirty) {
    try {
      execFileSync('git', ['checkout', '--', file], {cwd: ROOT, timeout: 30_000});
      restored.push(file);
    } catch {
      console.log(`    恢复失败：${file}`);
    }
  }
  console.log(`    已从 git 恢复 ${restored.length} 个文件（已发布的包是承诺，不能改）`);
  return {dirty, restored};
}

if (once) {
  const result = scan({restore: false});
  if (result.dirty.length) {
    console.log('\n  RESULT: DRIFT — 已发布的包被改动。');
    console.log('  跑 node tools/watch-published.cjs 可以自动恢复。');
    process.exitCode = 1;
  } else {
    console.log('  RESULT: PASS — 已发布的包没有被改动');
  }
} else {
  console.log(`  监控已发布的包（每 ${intervalSec} 秒一次，Ctrl+C 停止）`);
  console.log(`  监控范围：${KITS.join(' / ')}`);
  console.log('  发现改动会自动从 git 恢复，并打印出来。\n');
  const loop = () => {
    scan({restore: true});
    setTimeout(loop, intervalSec * 1000);
  };
  loop();
}
