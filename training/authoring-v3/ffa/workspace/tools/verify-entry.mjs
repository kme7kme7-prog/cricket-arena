import fs from 'node:fs';
import path from 'node:path';
import {verifyExport} from './lib/export-verify.mjs';
import {policy} from './lib/common.mjs';

// Host intake for an author's whole entries/<作品>/ directory.
// Read-only with respect to bot.js: it is hashed, never required or executed.

const args = process.argv.slice(2);
const input = args.find(a => !a.startsWith('--'));
if (!input) {
  console.error('用法: node tools/verify-entry.mjs <解压后的 entries/<作品> 目录>');
  process.exit(1);
}
const dir = path.resolve(input);
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const lines = [];
const bad = [];
const record = (ok, label, detail = '') => {
  lines.push((ok ? 'PASS ' : 'FAIL ') + label + (detail ? ' | ' + detail : ''));
  if (!ok) bad.push(label);
};

try {
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw new Error('作品目录不存在');
  const candidates = path.join(dir, 'candidates');
  record(fs.existsSync(candidates), '作品包含 candidates/');
  for (const name of ['bot.js', 'strategy.md', 'iteration-log.jsonl']) {
    record(fs.existsSync(path.join(dir, name)), '作品包含 ' + name);
  }

  const frozen = [];
  if (fs.existsSync(candidates)) {
    for (const name of fs.readdirSync(candidates).sort()) {
      if (!/^[a-f0-9]{64}$/.test(name)) { record(false, '候选目录名必须是源码 SHA', name); continue; }
      const folder = path.join(candidates, name);
      const source = path.join(folder, 'bot.js');
      if (!fs.existsSync(source)) { record(false, '候选缺少 bot.js', name.slice(0, 12)); continue; }
      frozen.push({sha: name, folder, source});
    }
  }
  // Read the bar from the shipped policy instead of repeating a constant here:
  // the two used to drift, and a host checking 4 would accept a pilot that the
  // author-side gate refuses.
  const minSources = policy().challenge.minBehavioralSources;
  record(frozen.length >= minSources, '至少 ' + minSources + ' 个冻结候选', String(frozen.length));

  const crypto = await import('node:crypto');
  for (const item of frozen) {
    const digest = crypto.createHash('sha256').update(fs.readFileSync(item.source)).digest('hex');
    record(digest === item.sha, '候选原字节与 SHA 一致', item.sha.slice(0, 12));
    const snapshot = path.join(item.folder, 'snapshot.json');
    if (!fs.existsSync(snapshot)) { record(false, '候选缺少 snapshot.json', item.sha.slice(0, 12)); continue; }
    const data = readJson(snapshot);
    record(data.sha256 === item.sha, '冻结快照记录同一源码', item.sha.slice(0, 12));
    record(data.runtime?.rules === 'cricket-arena/ffa-standard-1.0.0', '冻结快照规则版本', data.runtime?.rules ?? 'missing');
    record(data.runtime?.core_sha256 === '1b5d7debef3ce563430655a76bd62cad4211bf9b7d1d6cd7575e9a615d3a8e0f',
      '冻结快照核心 SHA', data.runtime?.core_sha256 ?? 'missing');
  }

  const submissions = path.join(dir, 'submissions');
  const packages = [];
  if (fs.existsSync(submissions)) {
    for (const sha of fs.readdirSync(submissions).sort()) {
      const exportDir = path.join(submissions, sha, 'export');
      if (fs.existsSync(path.join(exportDir, 'manifest.json'))) packages.push(exportDir);
    }
  }
  record(packages.length > 0, '至少一份提交导出', String(packages.length));
  for (const pkg of packages) {
    try {
      const summary = verifyExport(pkg);
      record(true, '提交导出自查', summary.source_sha256.slice(0, 12) + ' · ' + summary.reports + ' 份报告 · ' + summary.replays + ' 份回放');
    } catch (error) {
      record(false, '提交导出自查', error.message);
    }
  }

  const holdoutDir = path.join(dir, 'evaluations', 'holdout');
  if (fs.existsSync(holdoutDir)) {
    for (const name of fs.readdirSync(holdoutDir)) {
      const folder = path.join(holdoutDir, name);
      if (!fs.statSync(folder).isDirectory()) continue;
      for (const file of fs.readdirSync(folder).filter(f => f.endsWith('.json'))) {
        const text = fs.readFileSync(path.join(folder, file), 'utf8');
        if (text.includes('C:\\') || text.includes('/Users/')) record(false, '留出材料含本机绝对路径', path.join(name, file));
      }
    }
  }

  const ledgerFile = path.join(dir, 'iteration-log.jsonl');
  if (fs.existsSync(ledgerFile)) {
    const ledger = fs.readFileSync(ledgerFile, 'utf8').split(/\r?\n/).filter(Boolean)
      .map(line => { try { return JSON.parse(line); } catch { return null; } }).filter(Boolean);
    const last = [...ledger].reverse().find(entry => entry.sha256);
    record(!!last && frozen.some(item => item.sha === last.sha256), '账本最后一条对应冻结候选', last?.sha256?.slice(0, 12) ?? 'empty');
    record(!ledger.some(entry => JSON.stringify(entry).includes('C:\\') || JSON.stringify(entry).includes('/Users/')),
      '账本不含本机绝对路径');
  }
} catch (error) {
  record(false, '收件检查失败', error.message);
}
console.log(lines.join('\n'));
if (bad.length) process.exitCode = 1;
