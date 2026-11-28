import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import * as D from '../../engine/driver.mjs';

export const root = fileURLToPath(new URL('../../', import.meta.url));
export const hash = data => createHash('sha256').update(data).digest('hex');
export const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));
export const writeJson = (file, value) => fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n', {flag: 'wx'});
export const appendJsonl = (file, value) => fs.appendFileSync(file, JSON.stringify(value) + '\n');
export const roster = () => readJson(path.join(root, 'bot-authoring/训练对手清单.json'));
export const TIERS = ['rookie', 'novice', 'midline', 'strong'];
export const TIER_LABEL = {rookie: '入门', novice: '进阶', midline: '中位线', strong: '强敌', mixed: '混合'};
// In 4-seat modes each tier holds exactly 3 rivals (1 entrant + 3 same-tier rivals);
// in 2-seat modes each tier holds 1+ rivals played individually.
export const tierRoster = () => {
  const list = roster();
  const byTier = new Map(TIERS.map(tier => [tier, list.opponents.filter(o => o.tier === tier)]));
  for (const [tier, ids] of byTier) {
    if (D.SEATS === 2) {
      if (ids.length < 1) throw new Error('档位 ' + tier + ' 至少需要 1 名陪练，实际 ' + ids.length);
    } else if (ids.length !== D.SEATS - 1) {
      throw new Error('档位 ' + tier + ' 必须恰好 ' + (D.SEATS - 1) + ' 名陪练，实际 ' + ids.length);
    }
  }
  return byTier;
};

// The shipped policy is the only one authors use. A verifier may point
// F4F_TEST_POLICY at a temporary file with lower thresholds; every affected
// report records test_policy so such evidence can never pass as a real pilot.
export const policy = () => {
  const file = process.env.F4F_TEST_POLICY
    ? path.resolve(process.env.F4F_TEST_POLICY)
    : path.join(root, 'bot-authoring/authoring-policy.json');
  const value = readJson(file);
  value.__file = file;
  return value;
};

export function safeUnder(parentDir, input) {
  const target = path.resolve(parentDir, input);
  const rel = path.relative(parentDir, target);
  if (!rel || rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) throw new Error('路径必须位于指定目录内');
  let probe = target;
  while (!fs.existsSync(probe)) probe = path.dirname(probe);
  const realParent = fs.realpathSync(parentDir);
  const realProbe = fs.realpathSync(probe);
  const within = path.relative(realParent, realProbe);
  if (within === '..' || within.startsWith('..' + path.sep) || path.isAbsolute(within)) throw new Error('路径经链接跳出目录');
  if (fs.existsSync(target) && fs.lstatSync(target).isSymbolicLink()) throw new Error('不接受符号链接');
  return target;
}

export function checkWorkspace() {
  if (Number(process.versions.node.split('.')[0]) < 22) throw new Error('需要 Node.js 22 或更新版本');
  const manifest = readJson(path.join(root, 'workspace-manifest.json'));
  for (const item of manifest.files) {
    if (item.path === 'workspace-manifest.json') continue;
    if (hash(fs.readFileSync(safeUnder(root, item.path))) !== item.sha256) throw new Error('固定文件已改变：' + item.path);
  }
  for (const item of manifest.opponents || []) {
    const op = roster().opponents.find(o => o.id === item.id);
    if (!op || op.sha256 !== item.sha256) throw new Error('陪练清单与工作区承诺不同：' + item.id);
  }
  return manifest;
}

export function entryDir(name) {
  if (!/^[a-z][a-z0-9-]{0,39}$/.test(name || '')) throw new Error('作品代号须为小写英文、数字或连字符');
  if (roster().opponents.some(item => item.id === name)) throw new Error('作品代号不能占用陪练名');
  return path.join(root, 'entries', name);
}

export function readCandidate(name) {
  const dir = entryDir(name), file = path.join(dir, 'bot.js');
  if (!fs.existsSync(file)) throw new Error('作品缺少 bot.js');
  const bytes = fs.readFileSync(file);
  if (!bytes.length || bytes.length > 65536) throw new Error('bot.js 须为 1–65536 UTF-8 字节');
  new TextDecoder('utf-8', {fatal: true}).decode(bytes);
  return {dir, file, bytes, sha256: hash(bytes)};
}

export function opponentBytes(item) {
  const bytes = fs.readFileSync(safeUnder(root, item.path));
  if (hash(bytes) !== item.sha256) throw new Error('陪练源码摘要不符：' + item.id);
  return bytes;
}
