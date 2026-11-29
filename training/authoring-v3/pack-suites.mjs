import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {fileURLToPath, pathToFileURL} from 'node:url';

const BASE = path.dirname(fileURLToPath(import.meta.url));
const DIST = path.join(BASE, 'dist');
const sha = data => createHash('sha256').update(data).digest('hex');

function runChecker(workspace) {
  const result = spawnSync(process.execPath, [path.join(workspace, 'tools/check-workspace.mjs')], {cwd: workspace, encoding: 'utf8'});
  if (result.status !== 0 || !(result.stdout || '').includes('PASS workspace integrity')) {
    throw new Error('check-workspace failed in ' + workspace + '\n' + result.stdout + result.stderr);
  }
}

function copyWorkspace(workspace, destDir) {
  runChecker(workspace);
  const manifest = JSON.parse(fs.readFileSync(path.join(workspace, 'workspace-manifest.json'), 'utf8'));
  const files = manifest.files.map(item => item.path);
  if (!files.includes('entries/README.md')) files.push('entries/README.md');
  if (!files.includes('workspace-manifest.json')) files.push('workspace-manifest.json');
  const seen = new Set();
  for (const rel of files.sort()) {
    if (!/^[A-Za-z0-9._\/\u4e00-\u9fff-]+$/.test(rel) || rel.includes('..')) throw new Error('unsafe manifest path ' + rel);
    if (seen.has(rel)) throw new Error('duplicate manifest path ' + rel);
    seen.add(rel);
    const src = path.join(workspace, rel);
    const dst = path.join(destDir, rel);
    if (!fs.existsSync(src)) throw new Error('manifest file missing ' + rel);
    if (!['entries/README.md', 'workspace-manifest.json'].includes(rel) &&
        sha(fs.readFileSync(src)) !== manifest.files.find(item => item.path === rel)?.sha256) {
      throw new Error('manifest hash mismatch ' + rel);
    }
    fs.mkdirSync(path.dirname(dst), {recursive: true});
    fs.copyFileSync(src, dst);
  }
  return seen.size;
}

const SUITES = [
  {
    zipName: 'generals-classic-suite-v1.0.zip',
    readme: `# 经典将军棋合集赛道（双人原版 3.1.0 + 四人混战 2.0.0）

本合集包内包含两个独立子工作区，共用相似的战争迷雾、城池经济与斩将底座，请**分别产出并导出两份参赛作品**：

- \`duel/\`：双人原版将军棋（\`cricket-arena/duel-standard-3.1.0\`，162 局全量 + 54 局留出）
- \`ffa/\`：四人混战将军棋（\`cricket-arena/ffa-standard-2.0.0\`，108 局全量 + 36 局留出）

## 推荐执行方式（省 token、避免上下文膨胀）

1. **先完成 \`duel/\`**：进入 \`duel/\` 目录阅读 \`开始任务.md\` 与 \`AGENTS.md\`，完成初始化、迭代、\`full\`、\`export\` 与 \`verify-export\`。
2. **复用自己前作完成 \`ffa/\`**：进入 \`ffa/\` 目录时，**允许直接读取并复用你自己刚完成的 \`../duel/entries/<你的代号>/bot.js\`** 里的寻路、经济评估与防斩思路，再针对 4 人混战（多敌方、斩将继承滚雪球、决战时刻）做增量适配与迭代。
3. **允许派发子代理**：若你的运行环境支持子代理，强烈建议把 \`duel/\` 与 \`ffa/\` 交给独立干净上下文的子代理依次或分工完成（把完成后的 \`duel\` 源码路径提供给 \`ffa\` 子代理参考），避免单会话上下文过度膨胀。
4. **软迭代上限与早停护栏**：每个子工作区建议做 **5–8 个实质结构版本（软上限约 10 轮）**。达成至少 5 个行为不同版本后，若连续 **2–3 个结构性改动**在 \`iteration\` paired 上均无超噪声带提升，或强敌档已达到稳定高分，应直接冻结最佳版跑 \`full + export\` 收尾，不要在噪声带内反复微调常数。优先看 \`feedback.mjs\` 定位主因，每轮抽查 1–2 个关键回放切片即可。

## 纪律提醒

- 两个子工作区各自只写各自的 \`entries/<作品代号>/\`，不修改引擎、工具、陪练或 manifest。
- 仅可参考各子工作区的入门演示陪练与**你自己写的同系列前作**，不查阅或抄袭中位/强敌陪练源码。
- 最终两份交付分别位于 \`duel/entries/<代号>/\` 与 \`ffa/entries/<代号>/\`，请各自通过 \`node tools/verify-export.mjs --entry <代号>\`。
`,
    subs: [
      {dir: 'duel', workspace: path.join(BASE, 'duel-guided/standard/workspace')},
      {dir: 'ffa', workspace: path.join(BASE, 'ffa/workspace')},
    ],
  },
  {
    zipName: 'tanks-classic-suite-v1.0.zip',
    readme: `# 经典坦克合集赛道（双人攻防 2.3.0 + 四人乱斗 2.6.0）

本合集包内包含两个独立子工作区，共用 26×26 网格、偏置炮口（Corner Muzzle）与三段单拍结算管线（\`applyFire → applyMove → runBulletPhase\`），请**分别产出并导出两份参赛作品**：

- \`duel/\`：经典双人坦克对决（\`cricket-arena/tank-duel-2.3.0\`，180 局全量 + 60 局留出）
- \`brawl/\`：经典四人坦克乱斗（\`cricket-arena/tank-brawl-2.6.0\`，144 局全量 + 48 局留出）

## 推荐执行方式（省 token、避免上下文膨胀）

1. **先完成 \`duel/\`**：进入 \`duel/\` 目录阅读 \`开始任务.md\` 与 \`AGENTS.md\`，完成初始化、迭代、\`full\`、\`export\` 与 \`verify-export\`。
2. **复用自己前作完成 \`brawl/\`**：进入 \`brawl/\` 目录时，**允许直接读取并复用你自己刚完成的 \`../duel/entries/<你的代号>/bot.js\`** 里的偏置炮口几何、己弹追踪与 2–4 拍闪避底座，再针对 4 人乱斗（\`state.arena.safeZone\` 缩圈、\`hp=2/hurtTicks=4\`、补给与存活优先排名）做适配与迭代。
3. **允许派发子代理**：若你的运行环境支持子代理，强烈建议把 \`duel/\` 与 \`brawl/\` 交给独立干净上下文的子代理依次或分工完成（把完成后的 \`duel\` 源码路径提供给 \`brawl\` 子代理参考），避免单会话上下文过度膨胀。
4. **软迭代上限与早停护栏**：每个子工作区建议做 **5–8 个实质结构版本（软上限约 10 轮）**。达成至少 5 个行为不同版本后，若连续 **2–3 个结构性改动**在 \`iteration\` paired 上均无超噪声带提升，或强敌档已达到稳定高分，应直接冻结最佳版跑 \`full + export\` 收尾，不要在噪声带内反复微调常数。优先看 \`feedback.mjs\` 定位主因，每轮抽查 1–2 个关键回放切片即可。

## 纪律提醒

- 两个子工作区各自只写各自的 \`entries/<作品代号>/\`，不修改引擎、工具、陪练或 manifest。
- 仅可参考各子工作区的入门演示陪练与**你自己写的同系列前作**，不查阅或抄袭进阶/中位/强敌陪练源码。
- 最终两份交付分别位于 \`duel/entries/<代号>/\` 与 \`brawl/entries/<代号>/\`，请各自通过 \`node tools/verify-export.mjs --entry <代号>\`。
`,
    subs: [
      {dir: 'duel', workspace: path.join(BASE, 'tanks-guided/classic-duel/workspace')},
      {dir: 'brawl', workspace: path.join(BASE, 'tanks-guided/classic-brawl/workspace')},
    ],
  },
];

async function packSuite(suite) {
  const {createZip} = await import(pathToFileURL(path.join(BASE, 'duel-guided/standard/workspace/tools/lib/zip.mjs')).href);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cricket-suite-pack-'));
  try {
    const stage = path.join(tmp, 'suite');
    fs.mkdirSync(stage, {recursive: true});
    fs.writeFileSync(path.join(stage, 'README.md'), suite.readme, 'utf8');
    let totalFiles = 1;
    for (const sub of suite.subs) {
      totalFiles += copyWorkspace(sub.workspace, path.join(stage, sub.dir));
    }
    fs.mkdirSync(DIST, {recursive: true});
    const zip = path.join(DIST, suite.zipName);
    if (fs.existsSync(zip)) fs.unlinkSync(zip);
    createZip(stage, zip);
    const first = fs.readFileSync(zip);
    const zip2 = path.join(DIST, suite.zipName + '.repeat');
    if (fs.existsSync(zip2)) fs.unlinkSync(zip2);
    createZip(stage, zip2);
    const second = fs.readFileSync(zip2);
    fs.unlinkSync(zip2);
    if (!first.equals(second)) throw new Error(suite.zipName + ' is not deterministic');
    return {zipName: suite.zipName, zip, bytes: first.length, sha256: sha(first), files: totalFiles};
  } finally {
    fs.rmSync(tmp, {recursive: true, force: true});
  }
}

for (const suite of SUITES) {
  const row = await packSuite(suite);
  console.log(row.zipName.padEnd(34) + ' ' + row.bytes + ' bytes · sha256 ' + row.sha256 + ' · files ' + row.files);
}
console.log('PASS deterministic suite packing');
