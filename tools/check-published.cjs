'use strict';
// Guard the published starter kits against accidental edits.
//
// During this session an entrant AI edited `starter-standard/bot.js` - a
// published artefact whose ZIP hash is an external promise - instead of its own
// copy under `contestants/`. It was invisible until someone compared the file to
// the ZIP two hours later.
//
// This walks the three published kits, compares every file against the ZIP that
// was actually published, and reports any drift. Run it before committing and
// any time a worker has been running unattended.
//
// Usage:
//   node tools/check-published.cjs          report only
//   node tools/check-published.cjs --strict exit 1 on any drift
const {execFileSync} = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const KITS = [
  {dir: 'starter', zip: 'starter.zip'},
  {dir: 'starter-standard', zip: 'starter-standard.zip'},
  {dir: 'starter-ffa', zip: 'starter-ffa.zip'},
];

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

// Extract a zip into a temp dir using Node only, so this runs anywhere without
// unzip on PATH. Node 22 has no built-in unzip, so fall back to the platform
// tools when present and say so clearly when neither exists.
function extract(zipPath, dest) {
  const attempts = [
    ['unzip', ['-o', '-q', zipPath, '-d', dest]],
    ['7z', ['x', '-y', `-o${dest}`, zipPath]],
  ];
  for (const [cmd, args] of attempts) {
    try {
      execFileSync(cmd, args, {stdio: 'pipe', timeout: 60_000});
      return true;
    } catch {
      /* try the next one */
    }
  }
  return false;
}

function walk(dir, base = dir, out = []) {
  for (const entry of fs.readdirSync(dir, {withFileTypes: true})) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, base, out);
    else if (entry.isFile()) out.push(path.relative(base, full).split(path.sep).join('/'));
  }
  return out;
}

const strict = process.argv.includes('--strict');
let driftCount = 0;
let checkedTotal = 0;

for (const kit of KITS) {
  const dirPath = path.join(ROOT, kit.dir);
  const zipPath = path.join(ROOT, '_kits', kit.zip);
  if (!fs.existsSync(dirPath)) {
    console.log(`  ${kit.dir.padEnd(18)} 目录不存在，跳过`);
    continue;
  }
  if (!fs.existsSync(zipPath)) {
    console.log(`  ${kit.dir.padEnd(18)} 缺少 ${kit.zip}，无法比对`);
    continue;
  }

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-'));
  let ok = false;
  try {
    ok = extract(zipPath, tmp);
    if (!ok) {
      console.log(`  ${kit.dir.padEnd(18)} 没有可用的解压工具（unzip / 7z），跳过`);
      continue;
    }

    // The zip may or may not wrap everything in a single top-level dir.
    const entries = fs.readdirSync(tmp).filter((n) => n !== '__MACOSX');
    const rootInsideZip = entries.length === 1 && fs.statSync(path.join(tmp, entries[0])).isDirectory()
      ? path.join(tmp, entries[0])
      : tmp;

    const zipFiles = new Set(walk(rootInsideZip));
    const diskFiles = new Set(walk(dirPath));

    const onlyOnDisk = [...diskFiles].filter((f) => !zipFiles.has(f)).sort();
    const onlyInZip = [...zipFiles].filter((f) => !diskFiles.has(f)).sort();

    const changed = [];
    for (const rel of [...diskFiles].filter((f) => zipFiles.has(f)).sort()) {
      checkedTotal++;
      const a = fs.readFileSync(path.join(dirPath, rel));
      const b = fs.readFileSync(path.join(rootInsideZip, rel));
      if (sha256(a) !== sha256(b)) changed.push({rel, was: b.length, now: a.length});
    }

    const clean = changed.length === 0 && onlyOnDisk.length === 0 && onlyInZip.length === 0;
    const count = changed.length + onlyOnDisk.length + onlyInZip.length;
    driftCount += count;

    console.log(`  ${kit.dir.padEnd(18)} ${clean ? 'PASS' : 'DRIFT'}  ${diskFiles.size} 个文件`);
    for (const c of changed) {
      console.log(`      改动  ${c.rel}  ${c.was} -> ${c.now} bytes`);
    }
    for (const f of onlyOnDisk) console.log(`      多出  ${f}`);
    for (const f of onlyInZip) console.log(`      缺失  ${f}`);
  } finally {
    // Delete file-by-file, bottom-up. This project was once destroyed by a
    // recursive delete, so no recursive helper is used anywhere in this repo.
    try {
      const remove = (p) => {
        if (fs.statSync(p).isDirectory()) {
          for (const n of fs.readdirSync(p)) remove(path.join(p, n));
          fs.rmdirSync(p);
        } else {
          fs.unlinkSync(p);
        }
      };
      remove(tmp);
    } catch {
      /* temp dir cleanup is best effort */
    }
  }
}

console.log('');
if (driftCount === 0) {
  console.log(`  RESULT: PASS — ${checkedTotal} 个已发布文件与 ZIP 逐字节一致`);
} else {
  console.log(`  RESULT: DRIFT — ${driftCount} 处不一致。已发布的包不该被改。`);
  console.log('  若要改规则或引擎，改 contestants/ 下的工作区，或重新发布新版本 ZIP。');
  if (strict) process.exitCode = 1;
}
