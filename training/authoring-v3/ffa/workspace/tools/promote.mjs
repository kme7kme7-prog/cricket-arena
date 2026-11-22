import fs from 'node:fs';
import path from 'node:path';
import {checkWorkspace,entryDir,hash} from './lib/common.mjs';

// Promotion is an explicit, auditable author action: it copies one chosen
// version into bot.js so the next runs and submission see the same bytes.
try {
  checkWorkspace();
  const args = process.argv.slice(2);
  const entry = args.find(a => a.startsWith('--entry='))?.slice(8)
    ?? (args.includes('--entry') ? args[args.indexOf('--entry') + 1] : null);
  const from = args.find(a => a.startsWith('--from='))?.slice(7)
    ?? (args.includes('--from') ? args[args.indexOf('--from') + 1] : null);
  if (!entry || !from) throw new Error('用法: node tools/promote.mjs --entry <作品> --from <作品目录内的版本文件>');
  const dir = entryDir(entry);
  const source = path.resolve(dir, from);
  const rel = path.relative(dir, source);
  if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('只接受作品目录内的版本文件');
  if (!fs.existsSync(source)) throw new Error('找不到版本文件：' + from);
  const bytes = fs.readFileSync(source);
  if (bytes.length < 1 || bytes.length > 65536) throw new Error('bot.js 须为 1–65536 字节');
  new TextDecoder('utf-8', {fatal: true}).decode(bytes);
  fs.writeFileSync(path.join(dir, 'bot.js'), bytes);
  const digest = hash(bytes);
  fs.appendFileSync(path.join(dir, 'iteration-log.jsonl'), JSON.stringify({event: 'promote',
    from: rel.replace(/\\/g, '/'), sha256: digest, at: new Date().toISOString()}) + '\n');
  console.log(JSON.stringify({entry, from: rel.replace(/\\/g, '/'), sha256: digest, bytes: bytes.length}));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
