import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';

const base = path.dirname(fileURLToPath(import.meta.url));
const template = path.join(base, 'template');
const sha = data => createHash('sha256').update(data).digest('hex');

function* walk(dir, prefix = '') {
  for (const name of fs.readdirSync(dir).sort()) {
    const full = path.join(dir, name), rel = prefix ? prefix + '/' + name : name;
    const stat = fs.statSync(full);
    if (stat.isDirectory()) yield* walk(full, rel);
    else if (stat.isFile()) yield [rel, full];
  }
}

function removeNonEntries(dir) {
  if (!fs.existsSync(dir)) return;
  for (const [rel] of [...walk(dir)]) if (!rel.startsWith('entries/')) fs.unlinkSync(path.join(dir, rel));
}

function copyTree(srcDir, dstDir) {
  fs.mkdirSync(dstDir, {recursive: true});
  for (const [rel, src] of walk(srcDir)) {
    const target = path.join(dstDir, rel);
    fs.mkdirSync(path.dirname(target), {recursive: true});
    fs.copyFileSync(src, target);
  }
}

const VARIANTS = {
  'classic-duel': {
    title: '经典双人坦克（Classic Duel Tanks 2.3.0）',
    rules: 'cricket-arena/tank-duel-2.3.0',
    guidedVersion: 'guided-v1.3',
    coreFile: 'tank/core/sim.js',
    seats: 2,
    maps: ['m1', 'm2', 'm3'],
    cap: 1800,
    practiceCap: 600,
    minValidGames: 180,
    minIterationGames: 20,
    iterationGames: 60,
    holdoutGames: 60,
    iterationDesc: '60 局拉丁方（4 档 10 对手 × 3 地图-种子格 × 2 席）',
    fullDesc: '180 局全量（10 对手 × 3 种子 × 3 地图 × 2 席）',
    versionDesc: '20 局冒烟（seed 101 / m2 × 10 对手 × 2 席）',
    apiKind: 'classic',
    opponents: [
      {id: 'duel-rookie', name: '入门新兵', tier: 'rookie', group: 'rookie', file: 'duel-rookie.js'},
      {id: 'duel-guard', name: '守家卫兵', tier: 'rookie', group: 'rookie', file: 'duel-guard.js'},
      {id: 'duel-raider', name: '突击手', tier: 'novice', group: 'novice', file: 'duel-raider.js'},
      {id: 'duel-flanker', name: '侧翼穿插', tier: 'novice', group: 'novice', file: 'duel-flanker.js'},
      {id: 'duel-tactician', name: '综合战术家', tier: 'midline', group: 'midline', file: 'duel-tactician.js'},
      {id: 'duel-raptor', name: '猛禽战术家', tier: 'midline', group: 'midline', file: 'duel-raptor.js'},
      {id: 'duel-polaris', name: '星标猎手', tier: 'midline', group: 'midline', file: 'duel-polaris.js'},
      {id: 'duel-parallax', name: '视差攻城手', tier: 'strong', group: 'strong', file: 'duel-parallax.js'},
      {id: 'duel-phantom', name: '幻影决斗者', tier: 'strong', group: 'strong', file: 'duel-phantom.js'},
      {id: 'duel-sidecut', name: '侧切奇袭手', tier: 'strong', group: 'strong', file: 'duel-sidecut.js'},
    ],
    latinSquare: {
      rookie: [[101, 'm1'], [202, 'm2'], [303, 'm3']],
      novice: [[101, 'm2'], [202, 'm3'], [303, 'm1']],
      midline: [[101, 'm3'], [202, 'm1'], [303, 'm2']],
      strong: [[101, 'm1'], [202, 'm3'], [303, 'm2']],
    },
    scoring: null,
  },
  'classic-brawl': {
    title: '经典四人坦克乱斗（Classic Brawl Tanks 2.6.0）',
    rules: 'cricket-arena/tank-brawl-2.6.0',
    guidedVersion: 'guided-v1.3',
    coreFile: 'tank/core/brawl.js',
    seats: 4,
    maps: ['crossroads', 'islands', 'ruins'],
    cap: 600,
    practiceCap: 600,
    minValidGames: 144,
    minIterationGames: 16,
    iterationGames: 48,
    holdoutGames: 48,
    iterationDesc: '48 局拉丁方（4 档 × 3 地图-种子格 × 4 席）',
    fullDesc: '144 局全量（4 档 × 3 种子 × 3 地图 × 4 席）',
    versionDesc: '16 局冒烟（seed 101 / islands × 4 档 × 4 席）',
    apiKind: 'brawl',
    opponents: [
      {id: 'rookie-01', name: '乱斗新兵 A', tier: 'rookie', group: 'rookie', file: 'rookie-01.js'},
      {id: 'rookie-02', name: '乱斗巡逻 B', tier: 'rookie', group: 'rookie', file: 'rookie-02.js'},
      {id: 'rookie-03', name: '乱斗守卫 C', tier: 'rookie', group: 'rookie', file: 'rookie-03.js'},
      {id: 'novice-vortex', name: '进阶旋涡手', tier: 'novice', group: 'novice', file: 'novice-vortex.js'},
      {id: 'novice-shrike', name: '进阶伯劳手', tier: 'novice', group: 'novice', file: 'novice-shrike.js'},
      {id: 'novice-viper', name: '进阶蝰蛇手', tier: 'novice', group: 'novice', file: 'novice-viper.js'},
      {id: 'mid-ocelot', name: '中位游猎手', tier: 'midline', group: 'midline', file: 'mid-ocelot.js'},
      {id: 'mid-polaris', name: '中位星标手', tier: 'midline', group: 'midline', file: 'mid-polaris.js'},
      {id: 'mid-kestrel', name: '中位雷霆手', tier: 'midline', group: 'midline', file: 'mid-kestrel.js'},
      {id: 'strong-prism', name: '强敌棱镜手', tier: 'strong', group: 'strong', file: 'strong-prism.js'},
      {id: 'strong-parallax', name: '强敌视差手', tier: 'strong', group: 'strong', file: 'strong-parallax.js'},
      {id: 'strong-beam', name: '强敌光束手', tier: 'strong', group: 'strong', file: 'strong-beam.js'},
    ],
    latinSquare: {
      rookie: [[101, 'crossroads'], [202, 'islands'], [303, 'ruins']],
      novice: [[101, 'islands'], [202, 'ruins'], [303, 'crossroads']],
      midline: [[101, 'ruins'], [202, 'crossroads'], [303, 'islands']],
      strong: [[101, 'crossroads'], [202, 'ruins'], [303, 'islands']],
    },
    scoring: null,
  },
  'maze-ffa': {
    title: '四人迷宫坦克动荡（Maze Tanks 4P FFA 1.3.0）',
    rules: 'cricket-arena/maze-tanks-1.3.0/ffa',
    guidedVersion: 'guided-v1.4',
    coreFile: 'maze/engine/engine.js',
    seats: 4,
    maps: ['set-a', 'set-b', 'set-c'],
    cap: 7,
    practiceCap: 7,
    minValidGames: 144,
    minIterationGames: 16,
    holdoutGames: 48,
    iterationGames: 56,
    iterationDesc: '56 局强档加权分层（入门 8 局 + 进阶 8 局 + 中位线 16 局 + 强敌 24 局，覆盖全 3 种子 × 3 地图组 × 4 席）',
    fullDesc: '144 局全量（4 档 × 3 种子 × 3 组别 × 4 席）',
    versionDesc: '16 局快速冒烟（seed 101 / set-b × 4 档 × 4 席；严禁用于版本取舍）',
    apiKind: 'maze',
    opponents: [
      {id: 'random', name: '随机混沌', tier: 'rookie', group: 'rookie', file: 'random.js'},
      {id: 'crawler', name: '慢速漫游', tier: 'rookie', group: 'rookie', file: 'crawler.js'},
      {id: 'camper-bait', name: '蹲角靶标', tier: 'rookie', group: 'rookie', file: 'camper-bait.js'},
      {id: 'scout-aim', name: '直线斥候', tier: 'novice', group: 'novice', file: 'scout-aim.js'},
      {id: 'crate-chaser', name: '道具拾荒', tier: 'novice', group: 'novice', file: 'crate-chaser.js'},
      {id: 'corridor-guard', name: '走廊守卫', tier: 'novice', group: 'novice', file: 'corridor-guard.js'},
      {id: 'iron-guard', name: '稳健哨兵', tier: 'midline', group: 'midline', file: 'iron-guard.js'},
      {id: 'prism-arc', name: '棱镜弹道', tier: 'midline', group: 'midline', file: 'prism-arc.js'},
      {id: 'vanguard-arc', name: '先锋折跃', tier: 'midline', group: 'midline', file: 'vanguard-arc.js'},
      {id: 'phantom-step', name: '幻影二段', tier: 'strong', group: 'strong', file: 'phantom-step.js'},
      {id: 'slab-wraith', name: '幽影棱镜', tier: 'strong', group: 'strong', file: 'slab-wraith.js'},
      {id: 'apex-drift', name: '行进狙手', tier: 'strong', group: 'strong', file: 'apex-drift.js'},
    ],
    latinSquare: {
      rookie: [[101, 'set-a'], [202, 'set-b']],
      novice: [[101, 'set-b'], [303, 'set-c']],
      midline: [[101, 'set-b'], [202, 'set-c'], [303, 'set-a'], [101, 'set-c']],
      strong: [[101, 'set-c'], [202, 'set-a'], [303, 'set-b'], [101, 'set-a'], [202, 'set-b'], [303, 'set-c']],
    },
    scoring: {
      primary: 'roundWins',
      tiebreak: ['kills', '-deaths', 'survival'],
      note: '整局先比 7 回合胜场数，同分依次比击杀数、少阵亡、存活回合数；引擎层单回合 2250 ticks 超时也会由存活者中本回合击杀最多者直接获胜。',
    },
  },
};

function makePolicy(v) {
  const obj = {
    schema: 'cricket-arena/authoring-policy/3',
    version: v.rules + '/' + (v.guidedVersion || 'guided-v1.1'),
    seats: v.seats,
    minIterationGames: v.minIterationGames,
    practice: {cap: v.practiceCap, seed: 11, size: v.maps[0]},
    iteration: {seed: 101, size: v.maps[1]},
    iterationSweep: {
      games: v.iterationGames || (v.seats === 2 ? 54 : 36),
      latinSquare: v.latinSquare,
    },
    challenge: {
      cap: v.cap,
      minValidGames: v.minValidGames,
      minSeeds: 3,
      minBehavioralSources: 5,
      sizes: v.maps,
      requiredSeats: Array.from({length: v.seats}, (_, i) => i),
      seeds: {list: [101, 202, 303]},
    },
    holdout: {
      cap: v.cap,
      mode: 'rotate',
      games: v.holdoutGames,
      sizes: v.maps,
      tiers: ['rookie', 'novice', 'midline', 'strong'],
      poolStart: 10000,
      poolEnd: 999999,
      jobs: 'auto',
    },
    plateau: {confidence: 1.96, iterations: 5, minDivergenceRate: 0.15, minDivergedGames: 3},
    limits: {maxCandidates: 48, softBudgetMinutes: 90},
  };
  if (v.scoring) obj.scoring = v.scoring;
  return obj;
}

function makeDocs(key, v) {
  const isMaze = v.apiKind === 'maze';
  const isBrawl = v.apiKind === 'brawl';
  const agents = `# 工作区边界 — ${v.title}

这是一场持续迭代的坦克 AI 赛事，不是一次性接口题。第一版能跑只是训练开始。

## 交卷硬门槛清单（\`export\` 达成 \`ready:true\` 所需全部证据）

1. **迭代深度**：至少 **5 个行为不同**且各自实测 \`>= ${v.minIterationGames}\` 局挑战的候选版本（仅改注释或纯噪声抖动不计行为不同）。
2. **全量覆盖**：最终候选完成全部 **${v.minValidGames} 局**公开挑战（${v.fullDesc}），且 **0 技术故障**。
3. **留出复核**：\`export.mjs\` 自动冻结最终候选并在候选派生种子上跑完 **${v.holdoutGames} 局**留出，且 **0 技术故障**。
4. **诚实测量**：\`version\`（${v.versionDesc}）与 \`iteration\`（${v.iterationDesc}）仅用于迭代筛选，小幅波动通常落在噪声带内；关键取舍用 \`compare.mjs\` 看 paired 显著性，最终以 \`full\` 与 \`holdout\` 为准。
5. **迭代上限与早停护栏（控成本防内卷）**：建议做 **5–8 个实质结构版本（软上限约 10 轮）**。达成至少 5 个行为不同版本后，若连续 **2–3 个结构性改动**在 \`iteration\` paired 上均无超噪声带提升，或强敌档已达到稳定高分，应果断冻结最佳版跑 \`full + export\` 收尾，不要在噪声带内反复微调常数。优先用 \`feedback.mjs\` 定位主因，每轮抽查 1–2 个关键回放切片即可。

## 统一循环

\`\`\`bash
node tools/init.mjs <作品代号>
node tools/check-bot.mjs --entry <作品>
node tools/evaluate.mjs --entry <作品> --stage challenge --sweep version
node tools/evaluate.mjs --entry <作品> --stage challenge --sweep iteration
node tools/evaluate.mjs --entry <作品> --stage challenge --sweep full
node tools/evaluate.mjs --entry <作品> --stage challenge --focus map=${v.maps[0]},tier=strong
node tools/compare.mjs --entry <作品> --a best --b current
node tools/feedback.mjs --entry <作品>
node tools/status.mjs --entry <作品>
node tools/inspect-replay.mjs --replay <path> --turn 60 --seat 0
node tools/inspect-replay.mjs --replay <path> --turn 60 --seat 0 --show-input
node tools/export.mjs --entry <作品>
node tools/verify-export.mjs --entry <作品>
\`\`\`

## 性能与安全红线

- 单步墙钟预算 **50ms**；在 \`evaluate --jobs\` 多进程并行负载下存在 CPU 竞争，建议将 \`check-bot.mjs\` 单步最大耗时控制在 **< 20ms**（理想 < 5ms）。
- 只写 \`entries/<作品代号>/\`。不修改引擎、规则、工具、陪练、清单或 manifest，不访问网络，不做 git 操作（若位于合集包内，允许读取并复用你自己刚完成的同系列前作 \`../duel/entries/<你的代号>/bot.js\`）。
- 严禁针对公开种子 \`101/202/303\` 编写硬编码特化或逆向种子绕过不确定性；正式评审与留出均使用独立种子。
- 仅可参考入门演示陪练，不查阅或抄袭进阶/中位/强敌陪练源码。每个有意义版本在 \`strategy.md\` 与 \`iteration-log.jsonl\` 记录 假设 → 改动 → 结果 → 下一个假设。
`;

  const api = isMaze ? `# Bot API — 迷宫坦克动荡（${v.rules}）

## 导出协议（ESM 风格，沙箱内运行，禁止 import/require）

\`\`\`js
export const name = 'my-tank';
export function reset(info) {
  // info: { seat, players: 4, rounds: 7, actEvery: 1, rules, rulesVersion }
}
export function act(view, seat) {
  // 返回 { move: -1|0|1, turn: -1|0|1, fire: boolean }
  // 或 5-bit 整数掩码：FWD=1, BACK=2, LEFT=4, RIGHT=8, FIRE=16
  return { move: 1, turn: 0, fire: false };
}
\`\`\`

## 观察对象 \`view\` 字段（全图完全信息，无战争迷雾）

- **全局字段**：
  - \`view.rulesVersion\`, \`view.seat\`, \`view.tick\`, \`view.round\`, \`view.roundsTotal\`（7）, \`view.roundTick\`（0..2250）, \`view.phase\`（\`'play'|'end'|'over'\`）
  - \`view.scores\`：各席累计回合胜场数组；\`view.roundKills\`：本回合各席击杀数数组（超时决胜依据）
- **\`view.me\` 与 \`view.tanks[0..3]\`**（按 seat 0..3 稳定排序）：
  - \`seat, alive, x, y\`（世界像素单位，1 格 = \`cell = 60\`）
  - \`heading\`（整数 \`0..4095\`，对应弧度 \`heading * 2*Math.PI / 4096\`；\`angle/dirX/dirY\` 为同源冗余便捷字段，瞄准扫描应以整数 \`heading\` 与 \`tankTurn=64\` 为准）
  - \`vx, vy\`（上一 tick 实际位移，单位/tick）
  - \`cooldown\`（\`0\` 时本拍即可开火；冷却在每 tick 末尾递减）
  - \`weapon\`（\`null | 'gatling' | 'laser' | 'frag' | 'missile' | 'mine'\`）, \`charges\`, \`bulletsOut\`（在飞普通子弹数）
  - \`gatlingLeft\`（加特林剩余连发数）, \`shellId\`（在飞破片母弹 id，非 0 时按 \`fire\` 引爆且不可射普通弹）, \`laserCharge\`（激光蓄力剩余拍数 \`0..18\`，\`>0\` 时本车锁定不能移动/转向）
  - \`score\`, \`roundKills\`
- **\`view.shots\`**（在飞弹药）：
  - \`{ id, kind, owner, x, y, vx, vy, heading, speed, radius, ttl, age, ownerSafe, target, bouncesLeft }\`
  - **关键字段**：
    - \`bouncesLeft\`：**所有弹种均有界反弹**（\`>= 0\`；\`0\` 表示下一次碰墙即被吸收/销毁，\`-1\` 仅作兼容保留）
    - \`ownerSafe\`：普通/加特林/破片/导弹刚出膛时为 \`true\`，弹体离开炮主 \`OBB + r + tankSpeed + 0.5\` 后变为 \`false\`（之后撞回自己会自爆！）
    - \`target\`：导弹当前锁定的敌方席位号（未锁定或非导弹为 \`-1\`）
- **\`view.chargeBeams\`**（正在蓄力的激光预警射线，全场可见！）：
  - \`[{ owner, points: [x0,y0,x1,y1,...], fireIn }]\`（\`fireIn\` 从 \`18\` 倒数到 \`1\`，下拍归零瞬间沿该折线爆发杀伤光束）
- **\`view.beams\`**：已激发激光的视觉余晖 \`[{ owner, points, ttl }]\`
- **\`view.mines\`**：\`{ id, owner, x, y, radius, armed, armIn, ttl, ownerSafe }\`（\`armIn === 0\` 后进入触发状态）
- **\`view.crates\`**：\`{ id, weapon, x, y, radius, cell }\`（按地图对称轴成对/成四同武器刷新）
- **\`view.maze\`**：\`{ cols, rows, cell, wallThickness, symmetry, v, h, walls, cellAt(x,y), cellCenter(cell), open(c,r,dir), distance(a,b) }\`（\`dir: 0=东, 1=南, 2=西, 3=北\`；\`walls\` 为 \`[x0,y0,x1,y1]\` 数组）
- **\`view.rules\`**：完整只读规则常量表

## 禁用项（静态扫描覆盖整份文件，包括注释！）

沙箱静态检查禁止 \`import/require/process/eval/Date/performance/setTimeout/setInterval/queueMicrotask/fetch/XMLHttpRequest/WebSocket/localStorage/indexedDB/Worker/globalThis/async/await/Promise/Function/arguments\`；**注意：注释里出现这些词也会触发拦截**（\`check-bot.mjs\` 会报精确行号）。源码上限 65,536 字节。确定性随机请直接调用 \`Math.random()\`（已由每席独立播种）。

## 沙箱性能与故障阈值

单次 \`act\` 的 wall-clock 超时是 **50ms**；一场 match 内累计 **> 100 次超时**或 **> 20 次运行错误**会禁用该 bot，并把这场 match 记为技术故障。引擎会把 \`view\` 与 \`maze\` helper 以 guest-local 内存对象交给 bot（避免跨 vm realm 的访问悬崖）；即便如此，在并行 \`--jobs\` 评测下仍建议把单步 \`maxMs\` 控制在 **< 20ms**（理想 < 5ms）。
` : `# Bot API — ${v.title}

## 导出协议（同步全局函数 \`decide(state)\`）

\`\`\`js
function decide(state) {
  // 返回 { move, fire, intent? }
  // move ∈ 'up' | 'right' | 'down' | 'left' | 'stay'
  // fire: boolean
  // intent: 可选调试标签字符串（advance/flank/hold/pursue/retreat/resupply/defend/siege）
  return { move: 'up', fire: false, intent: 'advance' };
}
\`\`\`

方向编码（\`dir\` 字段）：\`0 = up (↑)\`、\`1 = right (→)\`、\`2 = down (↓)\`、\`3 = left (←)\`。
可用 \`node tools/inspect-replay.mjs --replay <path> --turn <N> --seat <S> --show-input\` 直接打印引擎该拍送给 \`decide(state)\` 的实收 JSON。

${isBrawl ? `## 观察对象 \`state\` 字段（4 人乱斗 2.6.0，与 \`engine/tank/core/brawl.js\` 严格一致）

- **顶层字段**：
  - \`state.mode\`：恒为 \`'brawl'\`
  - \`state.tick\`：当前拍数（\`0..599\`，总上限在 \`state.arena.totalTicks === 600\`；**没有** \`state.maxTicks\`！）
  - \`state.mapId\`：\`'crossroads' | 'islands' | 'ruins'\`
  - \`state.map\`：\`26×26\` 整数二维数组（\`0=空地 1=砖墙 2=钢墙 3=水域 4=草丛\`）
  - \`state.random\`：确定性非负整数随机数（由引擎按 \`seed/tick/id\` 派生）
- \`state.self\`：
  \`{ id, x, y, dir, lives, hp, maxHp, onField, respawnTicks, invincibleTicks, fireCooldown, hurtTicks, rapidTicks }\`
  - 坦克占 \`2×2\` 格，\`(x, y)\` 为左上角；注意字段名为 \`respawnTicks\` / \`invincibleTicks\`（不是 \`respawnTimer\` / \`invulnTimer\`）。
- \`state.opponents\`（3 名对手数组）与 \`state.scoreboard\`（全部 4 席数组，**不是** \`state.scores\`）：
  每项 \`{ id, points, damage, kills, deaths, status, lives, respawnTicks }\`
- \`state.radar\`：
  - \`radar.tanks\`：视野内敌车数组 \`{ id, x, y, dir, hp, maxHp, invincibleTicks, hurtTicks, rapidTicks }\`（切比雪夫距 \`<= 6\` 且未踩草，或距 \`<= 2\` 近距反隐，或敌方刚开火 \`8\` 拍内暴露，或 \`arena.radarPulse === true\`）
  - \`radar.bullets\`：切比雪夫距 \`<= 6\` 的在飞子弹 \`{ x, y, dir }\`（**重要：不含 \`owner\` 归属字段！己方射出的子弹在后续拍也会出现在 \`radar.bullets\` 中**，请自行追踪己方发射的子弹航迹以免误闪己弹）
- \`state.arena\`：
  \`{ mode: 'brawl', totalTicks: 600, phase: 'skirmish'|'collapse'|'finale', safeZone: { min, max, nextShrinkTick, nextMin }, radarPulse, supply, nextDropTick }\`
  - \`supply\` 为 \`null\` 或 \`{ id, x, y, type: 'repair'|'rapid', appearTick, expireTick, available }\`（\`2×2\` 区域）

### 雷达探测规则速查

| 条件 | 是否可见 \`radar.tanks\` | 备注 |
|---|---|---|
| 切比雪夫距 \`<= 6\` 且敌车未踩草 | 是 | 以两车左上角坐标之差 \`max(\|dx\|,\|dy\|)\` 计 |
| 切比雪夫距 \`<= 2\`（近距反隐） | 是 | 即使踩草也可见 |
| 敌方刚开火 \`8\` 拍内 | 是 | 全图暴露 |
| \`arena.radarPulse === true\` | 是 | \`t>=450\` 周期扫场，\`t>=500\` 常亮 |
| 其余情况 | 否 | 需靠记忆/预测追踪 |

### 回放动作格式与确定性随机数
- 回放 \`replay.moves[t][seat]\` 按席位索引 \`0..3\` 对应 \`A/B/C/D\`，保存该拍规范化后的 \`{ move, fire, intent? }\`。
- \`state.random\` 为引擎按 \`(seed, tick, side)\` 派生的确定性非负整数，跨回放严格复现。
` : `## 观察对象 \`state\` 字段（1v1 经典对决 2.3.0，与 \`engine/tank/core/sim.js\` 严格一致）

- **顶层字段**：
  - \`state.tick\`：当前拍数（\`0..1799\`，单局上限固定 \`1800\`；**没有** \`state.maxTicks\`！）
  - \`state.mapId\`：\`'m1' | 'm2' | 'm3'\`
  - \`state.map\`：\`26×26\` 整数二维数组（\`0=空地 1=砖墙 2=钢墙 3=水域 4=草丛 5=基地\`）
  - \`state.random\`：确定性非负整数随机数（由引擎按 \`seed/tick/side\` 派生）
- \`state.self\`：
  \`{ x, y, dir, lives, respawnTicks, invincibleTicks, fireCooldown }\`
  - 坦克占 \`2×2\` 格，\`(x, y)\` 为左上角；阵亡复活期间 \`respawnTicks > 0\`（字段不是 \`respawnTimer\` / \`invulnTimer\`，也没有 \`side\` / \`onField\`；可用 \`base.y > 13\` 区分 A/B 阵营）。
- \`state.enemy\`：\`{ lives, respawnTicks }\`
- \`state.base\`（己方基地）：\`{ x, y, hp, maxHp, shieldTicks, lastHitTick, alert }\`（\`2×2\`，满血 \`5\`；A 基地 \`(12,24)\`，B 基地 \`(12,0)\`）
- \`state.enemyBase\`（敌方基地）：\`{ x, y, hp, maxHp, shieldTicks, lastHitTick }\`
- \`state.radar\` 与 \`state.baseRadar\`（**重要：两者的 \`bullets\` 均不含 \`owner\` 归属字段！己方射出的子弹在后续拍也会出现在 \`radar.bullets\` 中**，请自行追踪己方弹道以免误闪己弹）：

| 雷达对象 | 中心与范围 | 穿透草丛 | \`tanks\` 字段 | \`bullets\` 字段 |
|---|---|---|---|---|
| \`state.radar\` | 己方坦克，切比雪夫距 \`<= 6\` | **否**（敌车任一格踩草即隐身） | \`[{ x, y, dir, invincibleTicks }]\` | \`[{ x, y, dir }]\`（无 \`owner\`） |
| \`state.baseRadar\` | 己方基地，\`range: 5\` | **是**（可发现贴家草丛敌人） | \`[{ x, y, dir, invincibleTicks }]\` | \`[{ x, y, dir }]\`（无 \`owner\`） |

### 回放动作格式与确定性随机数
- 回放 \`replay.moves[t][seat]\` 中 \`seat=0\` 对应 A 阵营、\`seat=1\` 对应 B 阵营，保存该拍规范化后的 \`{ move, fire, intent? }\`。
- \`state.random\` 由引擎按 \`(seed, tick, side)\` 确定性派生，严禁依赖外部非确定性时间源。
`}
## 沙箱规则

源码不超过 65,536 字节，必须定义同步函数 \`decide(state)\`，禁止非确定性/宿主 API（\`Date/process/require/import/eval/Function/async/Promise\` 等）。
`;

  const rules = isMaze ? `# 规则说明 — ${v.title}

- **赛制**：4 人自由混战（FFA），每局打满 **7 回合（rounds=7）**；每回合动态生成 90° 旋转对称迷宫（7–10 列 × 7–10 行，破除 38% 内墙形成更丰富的环路/交叉口），4 辆坦克对称出生。
- **物理与手感（1.3.0 公平竞技版）**：连续 2D 刚体 + OBB 碰撞（车体 \`26×20\`，炮管 \`17\`，50 ticks/s）；前进 \`2.7\` / 倒车 \`2.2\` / 转向 \`tankTurn=64\`（整除 4096，64 个规整离散朝向）；1.3.0 平衡常量为 \`extraWallRemoval: 0.38\`、\`bulletLife: 240\`（4.8s）、\`bulletBounces: 5\`；普通子弹速度 \`4.6\`、最多反弹 **5 次**、存活 **4.8 秒（240 ticks）**、每车最多同时 5 发；**子弹离开保护期后反弹回身会击杀发射者**。
- **5 种道具武器（全部有界反弹、去随机轮盘、可反制）**：
  - \`gatling\`：20 发高速连射（\`5.8\` 速、\`90\` ticks、**限 2 跳反弹**、确定性 \`±12\` 扇形扫射，无随机抖动）；
  - \`laser\`：**蓄力 \`18\` ticks（0.36s）锁身并向全场公开红线预警（\`view.chargeBeams\`）**，蓄力结束沿折线瞬发杀伤光束（长度 \`480\` = 8 格、**限 4 跳反弹**；蓄力中被击毁则取消）；
  - \`frag\`：母弹（\`4.0\` 速、限 3 跳），飞行 \`>= 10\` ticks 后二次按 \`fire\` 引爆出 **16 片**破片（\`4.0–7.0\` 速、\`40\` ticks、**限 1 跳反弹**）；
  - \`missile\`：直飞 \`12\` ticks 后按迷宫 BFS 追踪最近**敌方**坦克（永不主动掉头锁定发射者），\`3.4\` 速、\`200\` ticks（4 秒）燃料、转向 \`56\`、**零反弹（撞墙即毁）且可被炮弹直接打爆拦截**；
  - \`mine\`：3 颗地雷，\`75\` ticks 激活、半径 \`12\`、存活 \`1500\` ticks。
  - 道具箱从第 \`150\` ticks 起每 \`300\` ticks 按地图旋转对称同武器成组刷新；\`maxCratesPerPlayer: 2\` 限制的是**全场同时存在道具箱总数**不超过 \`玩家数 × 2\`（4P 即全场最多 8 箱），不是每辆坦克只能拾取 2 次。
- **单回合胜负与超时决胜**：
  - 仅剩 1 辆存活并撑过 \`150\` ticks 收尾期得 1 分；全灭平局。
  - 达到 **\`2250\` ticks（45 秒）**上限时，**存活坦克中本回合击杀数（\`roundKills\`）唯一最多者直接获胜**（\`reason: 'timeout-kills'\`），并列则平局（\`timeout\`）。
- **整局排名**：先比 7 回合胜场数，同分再依次比 \`[击杀数, -阵亡数, 存活回合数]\`。
- **公开测量与陪练梯队（4 档 12 陪练全梯度，弱→强平滑衔接，强档全员 1.3.0 原生两层闪避体系）**：
  - 入门：\`random / crawler / camper-bait\`；进阶：\`scout-aim / crate-chaser / corridor-guard\`；中位线：\`iron-guard / prism-arc / vanguard-arc\`；强敌：\`phantom-step / slab-wraith / apex-drift\`；
  - 公开挑战 **144 局**（4 档 × 3 种子 × 3 组别 × 4 席），留出 **48 局**；\`iteration\` 为 **56 局强档加权分层**（强档 24 局，显著压低强敌方差）。
` : isBrawl ? `# 规则说明 — ${v.title}

- **赛制**：4 人坦克自由乱斗（登记原版内核 \`2.6.0\`），单局上限 **600 ticks**。
- **棋盘与地图**：26×26 网格，3 张公开图 \`crossroads\`、\`islands\`、\`ruins\`；砖墙可轰毁，钢墙不可毁，水域阻挡坦克不阻挡子弹，草丛提供视野遮蔽（切比雪夫距 \`<= 2\` 仍可见，开火暴露 \`8\` 拍）。
- **生命、装甲与得分**：每人 \`3\` 命、每命 \`2\` 点装甲（\`hp=2\`）；受击后进入 \`hurtTicks=4\` 拍受击无敌窗（期间炮弹直接被吸收不扣血）；复活带 \`invincibleTicks=16\` 拍保护（主动开火会立即解除）。命中敌车 **+1 分**，击毁（hp→0）额外 **+2 分**（单杀共 +3 分）。
- **缩圈与补给**：\`t=200\` 起安全区 \`safeZone\` 首次收缩至 \`[2..23]\`，此后每 \`50\` 拍内缩 1 格至极限 \`[9..16]\`，圈外每 \`10\` 拍扣 1 点装甲；\`t=30\` 起每 \`100\` 拍投放补给（预告 15 拍后落地，\`rapid\` 速射与 \`repair\` 维修交替）；\`t=450\` 起周期全图雷达扫场，\`t>=500\` 终局雷达常亮。
- **胜负与排名（\`rankBrawl\` 严格顺序）**：
  \`[未故障, lives > 0（存活优先）, points, kills, lives, hp]\`
  - **关键规则**：出局者（\`lives === 0\`）无论前期刷分多高，排名都严格低于任何仍存活的选手！
- **评分**：单批次 4 席轮换（\`rotate\`）消除出生点偏差；每局与同场另外 3 席两两比较（胜 1、平 0.5、负 0）；全量公开挑战 **144 局**（4 档 × 3 种子 × 3 地图 × 4 席），留出 **48 局**。
` : `# 规则说明 — ${v.title}

- **赛制**：1v1 经典基地攻防坦克对决（内核 \`2.3.0\`），单局上限 **1800 ticks**。
- **棋盘与地图**：26×26 网格，3 张对称攻防图 \`m1\`、\`m2\`、\`m3\`；双方各有 1 座 \`2×2\` 基地（满血 \`5\`，受击后 \`12\` 拍护盾吸收炮弹）与 \`5\` 条生命（1 击即毁，\`40\` 拍后复活并带 \`16\` 拍无敌保护，主动开火立刻解除保护）。
- **胜负条件**：摧毁对方基地（hp 归零）或耗尽对方全部 5 条生命立即获胜；1800 ticks 到顶时按剩余生命裁决（相同为平局）。
- **评分**：单批次同 \`(seed, map, opponent)\` 交换 A/B 阵营打 2 局（胜 1、平 0.5、负 0）；全量公开挑战 **180 局**（4 档 10 对手 × 3 种子 × 3 地图 × 2 席），留出 **60 局**。
`;

  const tankGeometry = isMaze ? `## 精确物理与工程规格速查

### 1. 每 Tick 精确结算管线（\`engine.js:step\`）

1. **坦克转向 + 移动**（\`laserCharge > 0\` 时锁死不能转也不能动）：先按 \`turn\` 更新 \`heading = (heading ± 64) & 4095\` 并解墙碰；再按 \`move\` 分 2 个半步前进（\`2.7\`）或倒车（\`-2.2\`）并解墙碰；最后解车-车 OBB 碰撞。
2. **已有弹药移动与拦截**：\`age++\`；导弹若 \`age >= 12\` 先按迷宫 BFS 转向（\`±56\`）；连续碰撞 \`moveShot\`（同时刻 \`t\` 相等时**先判坦克命中，再判墙反弹**）；若 \`bounces === 0\` 碰墙即吸收触发 \`fizzle\`（导弹零反弹撞墙直接销毁）；所有在飞弹药移动后执行**相对连续弹-弹拦截检测**，任何非导弹弹丸命中飞行中导弹即双毁（发射后 15 tick 内炮主自身弹药不误炸己方导弹）；随后检查 \`ownerSafe\` 解除条件与 \`ttl--\`（破片母弹到期自动炸裂）。
3. **开火结算（转向与开火可同拍合并！）**：由于第 1 步先更新了 \`heading\`，\`|hdiff| <= 64\` 时可在本拍同时输出转向 + \`fire:true\`，子弹按转向后的新朝向发射。激光按下 \`fire\` 后进入 \`laserCharge = 18\` 倒计时，归零当拍激发。开火冷却 \`cooldown\` 在本步末尾递减（\`act\` 看到 \`cooldown === 0\` 即可本拍开火）。
4. **地雷**：\`ttl--\`、\`armIn--\`、离开后解除 \`safe\`，激活雷判定触发。
5. **道具箱**：拾取判定（\`weapon === null && burst === 0 && !shellId\`）→ 周期对称刷新（\`150, 450, 750...\`）。
6. **同时死亡结算** → **7. 生成 \`chargeBeams\` 预警线与更新 \`beams\`** → **8. 回合流转**（存活 ≤ 1 进入 150 ticks 收尾；达到 \`2250\` ticks 按存活者 \`roundKills\` 唯一最高者胜）。

### 2. 朝向量化与 OBB 精确碰撞公式

- **朝向量化**：\`heading ∈ [0..4095]\`，\`tankTurn = 64\` 整除 \`4096\`。原地转向可达角度集合严格为 \`(heading + k * 64) & 4095\`（共 64 档，每档 \`5.625°\`），瞄准扫描直接按 \`64\` 步进即可零抖动对齐。
- **OBB 碰撞体积**：车体为 \`26 × 20\`（半长 \`HL = 13\`，半宽 \`HW = 10\`），炮口距车心 \`barrelLength = 17\`。引擎 \`sweepObb\` 将旋转矩形在局部坐标系下外扩为 \`(HL + r) × (HW + r)\` 做射线盒交：

\`\`\`js
// 与 engine/maze/engine/physics.js 完全一致的局部坐标 OBB 命中检测
function pointHitsTankOBB(px, py, r, tank) {
  const rx = px - tank.x, ry = py - tank.y;
  const lx = rx * tank.dirX + ry * tank.dirY;
  const ly = -rx * tank.dirY + ry * tank.dirX;
  return Math.abs(lx) <= 13 + r && Math.abs(ly) <= 10 + r;
}
\`\`\`

### 3. 完整弹种与武器参数总表（\`maze-tanks-1.3.0\`）

| 弹种 \`kind\` | 速度 | 半径 \`r\` | 寿命 \`ttl\` | 最大反弹 \`bouncesLeft\` | \`ownerSafe\` / 特殊机制 |
|---|---:|---:|---:|---:|---|
| \`bullet\` | \`4.6\` | \`3.2\` | \`240\` | \`5\`（第 6 撞吸收） | 离开 \`OBB + r + 3.2\` 后解除；每车最多 5 发；可直接击落拦截导弹 |
| \`gatling\` | \`5.8\` | \`2.0\` | \`90\` | \`2\`（第 3 撞吸收） | 20 发每 3 tick 一发；确定性扇形 \`±12\` 摆动 |
| \`laser\` | 瞬发 | \`1.5\` | 蓄力 \`18\` | \`4\`（长 \`480\`） | 蓄力期间锁身并在 \`view.chargeBeams\` 公开预警红线；前 \`21\` 单位免疫发射者 |
| \`frag\` | \`4.0\` | \`5.0\` | \`200\` | \`3\` | 飞行 \`>=10\` tick 后二次按 \`fire\` 引爆（期间不可射普通弹） |
| \`piece\` | \`4.0–7.0\` | \`1.6\` | \`40\` | \`1\`（第 2 撞吸收） | 破片母弹炸出 \`16\` 片，\`ownerSafe: false\` |
| \`missile\` | \`3.4\` | \`4.0\` | \`200\` | \`0\`（撞墙即毁） | 直飞 \`12\` tick 后按 BFS 锁最近**敌方**（转向 \`56\`，永不主动锁主人）；可绕急弯甩撞墙或用炮弹拦截 |
| \`mine\` | \`0\` | \`12.0\` | \`1500\` | — | 3 颗；\`75\` tick 激活；离开后可伤己 |

### 4. 四个尖锐武器/物理边界 case

- **激光自伤边界**：光束只在离开车体的前 \`21\` 单位（\`barrelLength + 4\`）免疫发射者；**超过 21 单位后不再免疫，包括经墙面反射回到发射者身上的段，激光会击杀发射者！**
- **加特林不可取消**：一旦扣下加特林，\`20\` 发连射会按既定间隔全部持续射完，**即使目标提前死亡也不能取消**（发射者自己死亡才会清空剩余连发）。
- **破片母弹到期自爆**：\`frag\` 母弹 \`ttl=200\` 耗尽时，无论飞到哪里都会自动原地炸裂成 \`16\` 片破片，且破片 \`ownerSafe: false\`；请务必保持安全距离！
- **出膛扫掠**：所有投射物都从**坦克中心**生成，并连续扫掠到炮口尖端（\`barrelLength = 17\`）；这段扫掠决定贴身命中、出生即撞墙/吸收等 point-blank 结果，不是瞬移到炮口外才开始碰撞。

## 推荐 5 步迭代主线（迷宫坦克）

1. **导航与内环站位**：用 \`view.maze.distance\` / \`open\` 寻路，开局避免滞留外环死胡同，优先抢占多出口交叉路口。
2. **精确 OBB 闪避与激光/导弹反制**：预测场上 \`shots\`（尊重 \`bouncesLeft\` 与 \`ttl\`）、\`view.chargeBeams\`（看到激光红线 18 tick 内横移撤出射线！）与 \`mines\`；被导弹追击时优先拉急弯甩撞墙或回头开火将其直接打爆拦截。
3. **安全射击与多跳反弹瞄准**：按 \`64\` 整数步进扫描可达朝向 + 提前量修正；发射前验证自弹折返可逃生（参考 \`feedback\` 的自爆与死因归因）。
4. **道具策略**：区分 5 种武器节奏，激光蓄力前确保自身处于安全掩体/预判封死对手走位，破片母弹远离自己再引爆。
5. **残局主动压制**：回合 \`2250\` ticks 超时按存活者 \`roundKills\` 决胜，整局按 \`[胜场, 击杀, -阵亡, 存活回合]\` 排名，领先或相持时果断压上拿击杀。

## 诊断工具与噪声提示

- **快速定位死因**：\`node tools/feedback.mjs --entry <作品>\` 已内置**敌杀死因归因（按武器 + 直射/1跳/2+跳）与每存活千拍开火率**；单局逐杀复盘直接跑 \`node tools/inspect-replay.mjs --replay <path> --kills --seat <S>\`。
- **噪声提示**：\`--sweep version\`（16 局，强档仅 4 局）95% 噪声带约 **±25–29 分**，**严禁用于版本优劣取舍**；迭代决策请跑 \`--sweep iteration\`（56 局，强档已加倍至 24 局）配合 \`compare.mjs\`，最终以 \`--sweep full\`（144 局）与 \`holdout\`（48 局）为准。
` : `## 核心战斗几何与结算顺序（读完少踩 80% 坑！）

### 1. 偏置炮口（Corner Muzzle）与 +1 单向射击位

坦克占 \`2×2\` 格 \`[x..x+1] × [y..y+1]\`，但 1×1 子弹**不是从中心发出**，而是永远从较小坐标一侧射出（见 \`sim.js:muzzleCell\`）：

| 朝向 \`dir\` | 弹道所在列/行 | 子弹出生格 |
| --- | --- | --- |
| \`0 (up ↑)\` | 列 \`x\` | \`(x, y - 1)\` |
| \`1 (right →)\` | 行 \`y\` | \`(x + 2, y)\` |
| \`2 (down ↓)\` | 列 \`x\` | \`(x, y + 2)\` |
| \`3 (left ←)\` | 行 \`y\` | \`(x - 1, y)\` |

**命中充要条件**：我方炮弹能命中目标 \`tgt\`（2×2 坦克或基地）当且仅当：
- 竖直射击：\`me.x - tgt.x ∈ {0, 1}\`（且之间无钢墙）
- 水平射击：\`me.y - tgt.y ∈ {0, 1}\`（且之间无钢墙）

**+1 单向无伤位推论**：若 \`me.x === tgt.x + 1\`（竖直对线）或 \`me.y === tgt.y + 1\`（水平对线），我方弹列/弹行命中对方，但对方在任何朝向下射出的弹列/弹行（\`tgt.x\` / \`tgt.y\`）都**打不到我方**！实战对枪与卡位应优先抢占 \`+1\` 偏移位并回避 \`-1\` 劣势位。

### 2. 三段式单拍结算管线（\`1. applyFire → 2. applyMove → 3. runBulletPhase\`）

引擎每拍**严格按以下三步顺序执行**，写闪避和预判前务必吃透：

1. **阶段 1 · \`applyFire\`（先开火，用本拍移动前的位置和朝向）**：
   - 若 \`fire: true\` 且冷却为 \`0\` 且在飞己弹未达上限，立即在**移动前的** \`muzzleCell(tank)\` 生成子弹；若此时有 \`invincibleTicks > 0\`，开火会立刻解除无敌保护。
   - **重要推论**：本拍即使同时输出 \`{ move: 'right', fire: true }\`，子弹仍按**原朝向、原位置**发射，然后本车才向右移动（即可以“边开火边撤出对手射界”！）。
2. **阶段 2 · \`applyMove\`（再移动，含原地免费转向）**：
   - 先把 \`tank.dir\` 更新为指令方向（即使前方是墙/水域/敌车无法前进，**转向依然免费生效**），若目标 \`2×2\` 可通行则移动 1 格。
   - 阶段 1 刚生成的子弹此时还停留在出生格等待推进，**本车在阶段 2 可以先侧移离开危险炮线**！
3. **阶段 3 · \`runBulletPhase\`（最后结算全部在飞子弹，每拍覆盖 4 格）**：
   - 对每颗子弹，先检查当前所在格（对新弹就是出生格）的碰撞，再连续推进 \`BULLET_SPEED = 3\` 步（每步 1 格，逐格判对撞/砖墙/钢墙/基地/坦克）。
   - **实例（为什么闪避前瞻至少要算 2 拍）**：
     - 敌车在 \`(10, 10)\` 朝右（\`dir=1\`），炮口出生格为 \`(12, 10)\`，本拍阶段 3 会依次扫过 \`(12, 10) → (13, 10) → (14, 10) → (15, 10)\` 共 **4 格**；
     - 若你在 \`(14, 10)\` 且本拍不做垂直侧移，哪怕你朝敌方前进或原地不动，阶段 3 必中；但若你本拍选择 \`move: 'up'\` 或 \`'down'\`，你在阶段 2 就已移出 \`y=10\` 行，安全躲开本拍新弹！
     - 而场上已存在的子弹在本拍阶段 3 再推进 3 格，下拍阶段 3 又推进 3 格；若只看 1 拍，常常走到“下拍两格内无路可退”的死角，因此建议至少做 **2–4 拍** 弹道前瞻（并自行剔除己方射出的子弹，因为 \`radar.bullets\` 不含 \`owner\`）。
${isBrawl ? `
### 3. 四人乱斗专属节奏与数值

- 数值：\`lives=3\`、\`hp=2\`、\`fireCooldown=6\`（速射 \`rapidTicks=80\` 内降为 \`4\`）、\`maxBullets=2\`、\`respawnTicks=20\`、\`invincibleTicks=16\`、\`hurtTicks=4\`（敌方 \`hurtTicks > 0\` 时炮弹会被吸收，勿浪费冷却）。
- 缩圈：\`t=200\` 跳至 \`margin=2\`（安全区 \`[2..23]\`），此后每 \`50\` 拍 \`+1\` 至 \`maxMargin=9\`（\`[9..16]\`）；圈外每 \`10\` 拍扣 1 点装甲。注意 2×2 坦克安全判定为 \`x >= min && y >= min && x + 1 <= max && y + 1 <= max\`。
- 雷达与补给：视野切比雪夫距 \`<= 6\`（草丛仅在距 \`<= 2\` 可见）；开火全局暴露 \`8\` 拍；\`t=450\` 起每 \`50\` 拍全图扫场 \`20\` 拍，\`t >= 500\` 常亮；补给 \`t=30\` 起每 \`100\` 拍预告（15 拍落地、80 拍过期）。
- 排名：\`rankBrawl\` 严格优先存活（\`lives > 0\`），再比 \`points\`（命中 +1、击毁 +2）、\`kills\`、\`lives\`、\`hp\`。
` : `
### 3. 经典对决专属节奏与地图提示

- 数值：\`lives=5\`、\`BASE_HP=5\`、\`BASE_SHIELD_TICKS=12\`（基地受击后 12 拍护盾吸收伤害，攻城应卡护盾窗输出）、\`FIRE_COOLDOWN=8\`、\`MAX_BULLETS=1\`、\`RESPAWN_TICKS=40\`、\`INVINCIBLE_TICKS=16\`。
- 视野与回防：坦克雷达半径 \`RADAR_RANGE=6\`（踩草即隐身），基地雷达半径仅 \`BASE_RADAR_RANGE=5\`（能透草）。等 \`baseRadar\` 报警再从前线回防往往来不及，建议持续记忆敌方最后目击位置并在敌失踪于我方半场时提前回撤。
- 地图提示：\`m2\` 中线两侧存在仅单向可达的封闭口袋，选取防守锚点前应先做 BFS 可达性验证。
`}
## 噪声提示

\`--sweep version\`（${v.minIterationGames} 局）95% 噪声带约 **±25–29 分**，仅作快速冒烟；策略取舍请使用 \`--sweep iteration\` 或 \`--sweep full\` 配合 \`compare.mjs\`。
`;

  const mechanics = `# 机制速查 — ${v.title}

- **规则版本**：\`${v.rules}\`（核心文件 \`engine/${v.coreFile}\`）
- **席位数**：\`${v.seats}\`；地图/组别：\`${v.maps.join(' / ')}\`；回合上限：\`${v.cap}\`
- **单步预算**：50ms wall-time；并行 \`--jobs\` 下建议控制在 **< 20ms**（理想 < 5ms）。
- **测量结构**：
  - \`version\`：${v.versionDesc}
  - \`iteration\`：${v.iterationDesc}
  - \`full\`：${v.fullDesc}
  - \`holdout\`：候选派生种子 ${v.holdoutGames} 局
- **回放与诊断**：
  - \`node tools/inspect-replay.mjs --replay <path> --turn <N> --seat <S>\`（ASCII 战局与朝向图例）
  - \`node tools/inspect-replay.mjs --replay <path> --turn <N> --seat <S> --show-input\`（打印该拍 bot 实收完整状态 JSON）
  - \`node tools/inspect-replay.mjs --replay <path> --timeline --every 60\`（关键节点时间线）
  - \`node tools/feedback.mjs --entry <作品>\`（行为指纹、结束原因分布与弱项归因）
  - \`node tools/compare.mjs --entry <作品> --a best --b current\`（同条件 paired 对比与 95% 显著性检验）
- **固定公开陪练（4 档平滑梯队）**：
  - 入门（\`rookie\`）：${v.opponents.filter(o => o.tier === 'rookie').map(o => '`' + o.id + '`').join(' / ')}
  - 进阶（\`novice\`）：${v.opponents.filter(o => o.tier === 'novice').map(o => '`' + o.id + '`').join(' / ')}
  - 中位线（\`midline\`）：${v.opponents.filter(o => o.tier === 'midline').map(o => '`' + o.id + '`').join(' / ')}
  - 强敌（\`strong\`）：${v.opponents.filter(o => o.tier === 'strong').map(o => '`' + o.id + '`').join(' / ')}

${tankGeometry}`;

  const startGuide = `# 开始任务 — ${v.title}

1. 阅读 \`AGENTS.md\`、\`RULES.md\`、\`MECHANICS.md\` 与 \`engine/API.md\`。
2. 初始化作品：\`node tools/init.mjs <你的作品代号>\`。
3. 编写并迭代 \`entries/<作品>/bot.js\`，先跑 \`node tools/check-bot.mjs --entry <作品>\` 验证无协议错误且不是静止机器人。
4. 按循环迭代：\`evaluate --sweep version\` → \`feedback\` / \`inspect-replay\` → 修改假设 → \`evaluate --sweep iteration\` → \`compare --a best --b current\`。
5. 达成 5 个行为不同版本后，跑 \`evaluate --sweep full\`（${v.minValidGames} 局）并用 \`node tools/export.mjs --entry <作品>\` 与 \`node tools/verify-export.mjs --entry <作品>\` 完成导出与双校验。
`;

  const readme = `# ${v.title} — 工作区入口

这是坦克 AI 持续迭代训练工作区。请先按顺序阅读：

1. \`开始任务.md\`：最短启动路径与交付循环
2. \`AGENTS.md\`：工作区边界、硬门槛与安全红线
3. \`RULES.md\`：赛制、排名、地图与陪练梯队
4. \`MECHANICS.md\`：精确物理参数、诊断工具与噪声提示
5. \`engine/API.md\`：bot 导出协议、观察字段与沙箱限制

作者唯一可写目录是 \`entries/<作品代号>/\`。常用入口命令：

\`\`\`bash
node tools/init.mjs <作品代号>
node tools/check-bot.mjs --entry <作品代号>
node tools/evaluate.mjs --entry <作品代号> --stage challenge --sweep iteration
node tools/status.mjs --entry <作品代号>
\`\`\`
`;

  const fullPrompt = `# 参赛任务说明（${v.title}）

你正在参加一场完整的持续迭代坦克 AI 开发赛（\`${v.rules}\`）。请先读 \`AGENTS.md\`、\`RULES.md\`、\`MECHANICS.md\` 和 \`engine/API.md\`，再按以下节奏推进：

1. 使用 \`node tools/init.mjs <代号>\` 创建你的作品目录（只允许写 \`entries/<代号>/\`）。
2. 每轮改动都先在 \`strategy.md\` 写清「假设 → 改动 → 预期」，跑 \`check-bot\` 确认接口正确与耗时安全（< 20ms），再用 \`evaluate --sweep version / iteration / focus\` 验证，并用 \`compare\` 和 \`feedback\` / \`inspect-replay\` 定位败因。
3. 严禁硬编码公开种子或逆向随机数；必须靠真实战术能力在入门、进阶、中位线、强敌四档以及全地图稳步提升得分。
4. 至少形成 5 个行为不同的实测版本，对最终稿完成全量 \`--sweep full\`（${v.minValidGames} 局，0 故障），执行 \`export.mjs\`（自动跑 ${v.holdoutGames} 局留出并打包）与 \`verify-export.mjs\` 确认 \`ready:true forced:false\` 双 PASS。
`;

  return {
    'AGENTS.md': agents,
    'RULES.md': rules,
    'MECHANICS.md': mechanics,
    'engine/API.md': api,
    'README.md': readme,
    '开始任务.md': startGuide,
    'bot-authoring/完整提示词.md': fullPrompt,
  };
}

function buildOne(key, v) {
  const dest = path.join(base, key, 'workspace');
  removeNonEntries(dest);
  copyTree(template, dest);
  copyTree(path.join(base, 'variants', key), dest);

  // Move opponent files into bot-authoring/opponents/ (keeps engine/ pure runtime)
  const oppSrcDir = path.join(dest, 'engine', 'opponents');
  const oppDstDir = path.join(dest, 'bot-authoring', 'opponents');
  fs.mkdirSync(oppDstDir, {recursive: true});
  const rosterEntries = [];
  for (const op of v.opponents) {
    const src = path.join(oppSrcDir, op.file);
    if (!fs.existsSync(src)) throw new Error('missing opponent source: ' + src);
    const dst = path.join(oppDstDir, op.file);
    const bytes = fs.readFileSync(src);
    fs.writeFileSync(dst, bytes);
    fs.unlinkSync(src);
    rosterEntries.push({
      id: op.id, name: op.name, api: 'modern', group: op.group, tier: op.tier,
      path: 'bot-authoring/opponents/' + op.file,
      sha256: sha(bytes),
    });
  }
  if (fs.existsSync(oppSrcDir)) fs.rmdirSync(oppSrcDir);

  fs.writeFileSync(path.join(dest, 'bot-authoring/authoring-policy.json'), JSON.stringify(makePolicy(v), null, 2) + '\n');
  fs.writeFileSync(path.join(dest, 'bot-authoring/训练对手清单.json'), JSON.stringify({
    schema: 'cricket-arena/authoring-opponents/2',
    rules: v.rules,
    opponents: rosterEntries,
  }, null, 2) + '\n');

  for (const [rel, content] of Object.entries(makeDocs(key, v))) {
    const target = path.join(dest, rel);
    fs.mkdirSync(path.dirname(target), {recursive: true});
    fs.writeFileSync(target, content);
  }

  fs.mkdirSync(path.join(dest, 'entries'), {recursive: true});
  if (!fs.existsSync(path.join(dest, 'entries/README.md'))) {
    fs.writeFileSync(path.join(dest, 'entries/README.md'), 'entries/ 是作者唯一可写区域；每个作品一个目录，由 tools/init.mjs 创建。\n');
  }
  fs.writeFileSync(path.join(dest, 'package.json'), JSON.stringify({name: 'cricket-arena-' + key, private: true, type: 'module'}, null, 2) + '\n');

  // Seal engine/manifest.json (every non-doc file under engine/)
  const engDir = path.join(dest, 'engine');
  const runtimeFiles = [];
  const engSha = {};
  for (const [rel, full] of walk(engDir)) {
    const norm = rel.replaceAll(path.sep, '/');
    if (norm === 'manifest.json') continue;
    engSha[norm] = sha(fs.readFileSync(full));
    if (!norm.endsWith('.md')) runtimeFiles.push(norm);
  }
  runtimeFiles.sort();
  if (!engSha[v.coreFile]) throw new Error(key + ' missing coreFile: ' + v.coreFile);
  const rtObj = Object.fromEntries(runtimeFiles.map(f => [f, engSha[f]]));
  const runtimeSha = sha(JSON.stringify(rtObj));
  const engManifest = {
    version: v.rules,
    core_file: v.coreFile,
    core_sha256: engSha[v.coreFile],
    runtime_sha256: runtimeSha,
    runtime_files: runtimeFiles,
    sha256: engSha,
  };
  fs.writeFileSync(path.join(engDir, 'manifest.json'), JSON.stringify(engManifest, null, 2) + '\n');

  // Seal workspace-manifest.json
  const fileList = [];
  for (const [rel, full] of walk(dest)) {
    const norm = rel.replaceAll(path.sep, '/');
    if (norm.startsWith('entries/') && norm !== 'entries/README.md') continue;
    if (norm === 'workspace-manifest.json') continue;
    fileList.push({path: norm, sha256: sha(fs.readFileSync(full))});
  }
  const wsManifest = {
    schema: 'cricket-arena/authoring-workspace/3',
    rules: v.rules,
    node: '>=22',
    core_sha256: engManifest.core_sha256,
    runtime_sha256: engManifest.runtime_sha256,
    runtime_hashes: engManifest.sha256,
    opponents: rosterEntries.map(({id, name, api, group, tier, sha256}) => ({id, name, api, group, tier, sha256})),
    files: fileList.sort((a, b) => a.path.localeCompare(b.path)),
  };
  fs.writeFileSync(path.join(dest, 'workspace-manifest.json'), JSON.stringify(wsManifest, null, 2) + '\n');
  console.log('built ' + key + '/workspace · rules ' + v.rules + ' · core ' + engManifest.core_sha256.slice(0, 12) + ' · files ' + fileList.length);
}

for (const [key, v] of Object.entries(VARIANTS)) buildOne(key, v);
console.log('PASS build tanks-guided (classic-duel + classic-brawl + maze-ffa)');
