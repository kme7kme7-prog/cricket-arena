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
    coreFile: 'tank/core/sim.js',
    seats: 2,
    maps: ['m1', 'm2', 'm3'],
    cap: 1800,
    practiceCap: 600,
    minValidGames: 162,
    minIterationGames: 18,
    holdoutGames: 54,
    iterationDesc: '54 局拉丁方（3 档 × 3 对手 × 3 地图-种子格 × 2 席）',
    fullDesc: '162 局全量（9 对手 × 3 种子 × 3 地图 × 2 席）',
    versionDesc: '18 局冒烟（seed 101 / m2 × 9 对手 × 2 席）',
    apiKind: 'classic',
    opponents: [
      {id: 'duel-rookie', name: '入门新兵', tier: 'rookie', group: 'rookie', file: 'duel-rookie.js'},
      {id: 'duel-patrol', name: '巡逻哨兵', tier: 'rookie', group: 'rookie', file: 'duel-patrol.js'},
      {id: 'duel-guard', name: '守家卫兵', tier: 'rookie', group: 'rookie', file: 'duel-guard.js'},
      {id: 'duel-raider', name: '突击手', tier: 'midline', group: 'midline', file: 'duel-raider.js'},
      {id: 'duel-defender', name: '稳健守卫', tier: 'midline', group: 'midline', file: 'duel-defender.js'},
      {id: 'duel-flanker', name: '侧翼穿插', tier: 'midline', group: 'midline', file: 'duel-flanker.js'},
      {id: 'duel-hunter', name: '猎杀强手', tier: 'strong', group: 'strong', file: 'duel-hunter.js'},
      {id: 'duel-sieger', name: '攻城专家', tier: 'strong', group: 'strong', file: 'duel-sieger.js'},
      {id: 'duel-tactician', name: '综合战术家', tier: 'strong', group: 'strong', file: 'duel-tactician.js'},
    ],
    latinSquare: {
      rookie: [[101, 'm1'], [202, 'm2'], [303, 'm3']],
      midline: [[101, 'm2'], [202, 'm3'], [303, 'm1']],
      strong: [[101, 'm3'], [202, 'm1'], [303, 'm2']],
    },
    scoring: null,
  },
  'classic-brawl': {
    title: '经典四人坦克乱斗（Classic Brawl Tanks 2.6.0）',
    rules: 'cricket-arena/tank-brawl-2.6.0',
    coreFile: 'tank/core/brawl.js',
    seats: 4,
    maps: ['crossroads', 'islands', 'ruins'],
    cap: 600,
    practiceCap: 600,
    minValidGames: 108,
    minIterationGames: 12,
    holdoutGames: 36,
    iterationDesc: '36 局拉丁方（3 档 × 3 地图-种子格 × 4 席）',
    fullDesc: '108 局全量（3 档 × 3 种子 × 3 地图 × 4 席）',
    versionDesc: '12 局冒烟（seed 101 / islands × 3 档 × 4 席）',
    apiKind: 'brawl',
    opponents: [
      {id: 'rookie-01', name: '乱斗新兵 A', tier: 'rookie', group: 'rookie', file: 'rookie-01.js'},
      {id: 'rookie-02', name: '乱斗巡逻 B', tier: 'rookie', group: 'rookie', file: 'rookie-02.js'},
      {id: 'rookie-03', name: '乱斗守卫 C', tier: 'rookie', group: 'rookie', file: 'rookie-03.js'},
      {id: 'midline-01', name: '中位基线 A', tier: 'midline', group: 'midline', file: 'midline-01.js'},
      {id: 'midline-02', name: '中位基线 B', tier: 'midline', group: 'midline', file: 'midline-02.js'},
      {id: 'midline-03', name: '中位基线 C', tier: 'midline', group: 'midline', file: 'midline-03.js'},
      {id: 'strong-01', name: '强敌侧切手', tier: 'strong', group: 'strong', file: 'strong-01.js'},
      {id: 'strong-02', name: '强敌尖刀手', tier: 'strong', group: 'strong', file: 'strong-02.js'},
      {id: 'strong-03', name: '强敌控场家', tier: 'strong', group: 'strong', file: 'strong-03.js'},
    ],
    latinSquare: {
      rookie: [[101, 'crossroads'], [202, 'islands'], [303, 'ruins']],
      midline: [[101, 'islands'], [202, 'ruins'], [303, 'crossroads']],
      strong: [[101, 'ruins'], [202, 'crossroads'], [303, 'islands']],
    },
    scoring: null,
  },
  'maze-ffa': {
    title: '四人迷宫坦克动荡（Maze Tanks 4P FFA 1.1.0）',
    rules: 'cricket-arena/maze-tanks-1.1.0/ffa',
    coreFile: 'maze/engine/engine.js',
    seats: 4,
    maps: ['set-a', 'set-b', 'set-c'],
    cap: 7,
    practiceCap: 7,
    minValidGames: 108,
    minIterationGames: 12,
    holdoutGames: 36,
    iterationDesc: '36 局拉丁方（3 档 × 3 种子组 × 4 席）',
    fullDesc: '108 局全量（3 档 × 3 种子 × 3 组别 × 4 席）',
    versionDesc: '12 局冒烟（seed 101 / set-b × 3 档 × 4 席）',
    apiKind: 'maze',
    opponents: [
      {id: 'random', name: '随机混沌', tier: 'rookie', group: 'rookie', file: 'random.js'},
      {id: 'crawler', name: '慢速漫游', tier: 'rookie', group: 'rookie', file: 'crawler.js'},
      {id: 'camper-bait', name: '蹲角靶标', tier: 'rookie', group: 'rookie', file: 'camper-bait.js'},
      {id: 'hunter', name: '直冲猎手', tier: 'midline', group: 'midline', file: 'hunter.js'},
      {id: 'crate-runner', name: '道具争夺者', tier: 'midline', group: 'midline', file: 'crate-runner.js'},
      {id: 'flanker', name: '侧翼闪避者', tier: 'midline', group: 'midline', file: 'flanker.js'},
      {id: 'ricochet', name: '几何反弹手', tier: 'strong', group: 'strong', file: 'ricochet.js'},
      {id: 'apex-striker', name: '顶点突击手', tier: 'strong', group: 'strong', file: 'apex-striker.js'},
      {id: 'vortex-sniper', name: '预判狙击手', tier: 'strong', group: 'strong', file: 'vortex-sniper.js'},
    ],
    latinSquare: {
      rookie: [[101, 'set-a'], [202, 'set-b'], [303, 'set-c']],
      midline: [[101, 'set-b'], [202, 'set-c'], [303, 'set-a']],
      strong: [[101, 'set-c'], [202, 'set-a'], [303, 'set-b']],
    },
    // Configurable host-level tiebreak rule (frozen maze-tanks-1.1.0 core untouched).
    scoring: {
      primary: 'roundWins',
      tiebreak: ['kills', '-deaths', 'survival'],
      note: '主机侧可配置决胜顺序（不修改冻结引擎）：先比 7 回合胜场数，同分再依次比击杀数、少阵亡、存活回合数；鼓励主动击杀、遏制消极蹲角。',
    },
  },
};

function makePolicy(v) {
  const obj = {
    schema: 'cricket-arena/authoring-policy/3',
    version: v.rules + '/guided-v1.0',
    seats: v.seats,
    minIterationGames: v.minIterationGames,
    practice: {cap: v.practiceCap, seed: 11, size: v.maps[0]},
    iteration: {seed: 101, size: v.maps[1]},
    iterationSweep: {
      games: v.seats === 2 ? 54 : 36,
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
      tiers: ['rookie', 'midline', 'strong'],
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
node tools/export.mjs --entry <作品>
node tools/verify-export.mjs --entry <作品>
\`\`\`

## 性能与安全红线

- 单步墙钟预算 **50ms**；在 \`evaluate --jobs\` 多进程并行负载下存在 CPU 竞争，建议将 \`check-bot.mjs\` 单步最大耗时控制在 **< 20ms**（理想 < 5ms）。
- 只写 \`entries/<作品代号>/\`。不修改引擎、规则、工具、陪练、清单或 manifest，不访问网络，不做 git 操作。
- 严禁针对公开种子 \`101/202/303\` 编写硬编码特化或逆向种子绕过不确定性；正式评审与留出均使用独立种子。
- 允许阅读陪练思路，禁止克隆结构。每个有意义版本在 \`strategy.md\` 与 \`iteration-log.jsonl\` 记录 假设 → 改动 → 结果 → 下一个假设。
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

## 观察对象 \`view\` 字段

- \`view.tick\`, \`view.round\`, \`view.roundTick\`, \`view.scores\`（各席累计回合胜场数组）
- \`view.me\`：\`{ seat, alive, x, y, heading, dirX, dirY, vx, vy, cooldown, weapon, charges, bulletsOut, gatlingLeft, shellId }\`
  - **注意**：朝向字段是 \`me.heading\`（整数 \`0..4095\`，对应弧度 \`heading * 2*Math.PI / 4096\`），**不是** \`me.angle\`！
- \`view.tanks\`：4 辆坦克数组（同 \`me\` 结构）
- \`view.shots\`：在飞弹药 \`{ id, owner, kind, x, y, vx, vy, speed, radius, ttl, bounces, ownerSafe }\`
- \`view.mines\`：已埋地雷 \`{ id, owner, x, y, radius, armed, armIn, ttl, ownerSafe }\`
- \`view.crates\`：场上道具箱 \`{ id, cell, x, y, weapon }\`（weapon ∈ \`gatling/laser/frag/missile/mine\`）
- \`view.maze\`：\`{ cols, rows, cell, walls, cellAt(x,y), cellCenter(cell), open(c,r,dir), distance(a,b) }\`（\`dir: 0=东, 1=南, 2=西, 3=北\`）
- \`view.rules\`：完整规则常量（速度、转向角速度 \`tankTurn=52\`、最大同时子弹 \`maxBullets=5\`、反弹次数 \`bulletBounces=6\` 等）

## 禁用项

沙箱静态检查禁止 \`import/require/process/eval/Date/performance/setTimeout/fetch/globalThis/async/await/Promise/Function/arguments\`；源码上限 65,536 字节。确定性随机请直接调用 \`Math.random()\`（已由每席独立播种）。
` : `# Bot API — ${v.title}

## 导出协议（同步全局函数 \`decide(state)\`）

\`\`\`js
function decide(state) {
  // 返回 { move, fire, intent? }
  // move ∈ 'up' | 'right' | 'down' | 'left' | 'stay'
  // fire: boolean
  // intent: 可选调试标签字符串
  return { move: 'up', fire: false, intent: 'advance' };
}
\`\`\`

${isBrawl ? `## 观察对象 \`state\` 字段（4 人乱斗 2.6.0）

- \`state.tick\`, \`state.maxTicks\`（600）, \`state.map\`（26×26 整数二维数组：\`0=空地 1=砖墙 2=钢墙 3=水域 4=草丛 5=基地\`）
- \`state.self\`：\`{ id, x, y, dir, lives, hp, onField, fireCooldown, respawnTimer, invulnTimer }\`（坦克占 2×2 格，\`(x,y)\` 为左上角）
- \`state.radar\`：视野内目标 \`{ tanks, bullets }\`（草丛隐身与视野范围由核心 \`radar.js\` 决定）
- \`state.arena\`：\`{ safeZone: { min, max }, nextShrinkTick, zoneDamage }\`（缩圈毒区边界；越界会持续扣血！）
- \`state.scores\`：各席当前得分、击杀与阵亡统计
` : `## 观察对象 \`state\` 字段（1v1 经典对决 2.3.0）

- \`state.tick\`, \`state.maxTicks\`（1800）, \`state.map\`（26×26 整数二维数组：\`0=空地 1=砖墙 2=钢墙 3=水域 4=草丛 5=基地\`）
- \`state.self\`：\`{ side, x, y, dir, lives, onField, fireCooldown, respawnTimer, invulnTimer }\`（坦克占 2×2 格，\`(x,y)\` 为左上角）
- \`state.base\` / \`state.enemyBase\`：双方基地坐标与血量 \`{ x, y, hp }\`（满血 5，归零即判负）
- \`state.radar\`：己方坦克视野内敌军与子弹 \`{ tanks, bullets }\`
- \`state.baseRadar\`：己方基地周边预警雷达 \`{ tanks, bullets }\`
`}
## 沙箱规则

源码不超过 65,536 字节，必须定义同步函数 \`decide(state)\`，禁止非确定性/宿主 API（\`Date/process/require/import/eval/Function/async/Promise\` 等）。
`;

  const rules = isMaze ? `# 规则说明 — ${v.title}

- **赛制**：4 人自由混战（FFA），每局打满 **7 回合（rounds=7）**；每回合动态生成新迷宫（7–10 列 × 7–10 行，随机破除 30% 内部墙体形成环路），4 辆坦克随机分散出生。
- **物理与弹道**：连续 2D 刚体 + OBB 碰撞，50 ticks/s；普通子弹最多反弹 **6 次**、存活 10 秒（500 ticks）、每车最多同时 5 发；**子弹会击杀发射者自己**（离开炮口保护期后反弹回身即自爆）。
- **道具系统**：每回合 150 ticks 首次刷新道具箱，之后每 300 ticks 刷新，包含 5 种武器：\`gatling\`（20 发连射）、\`laser\`（12 格瞬发反弹激光）、\`frag\`（二次按火引爆 24 片破片）、\`missile\`（追踪导弹）、\`mine\`（3 颗延迟触发地雷）。
- **单回合胜负**：仅剩 1 辆坦克存活并撑过 3 秒收尾期（\`postRoundTicks=150\`）即得 1 分；全灭或达到 3000 ticks 上限该回合平局（无人得分）。
- **整局排名与反消极蹲角决胜（主机可配置策略）**：
  - 冻结引擎 \`maze-tanks-1.1.0\` 逐字节保留不动；
  - 整局按 **\`[回合胜场数, 击杀数, -阵亡数, 存活回合数]\`** 依次比较排名（配置在 \`bot-authoring/authoring-policy.json\` 的 \`scoring.tiebreak\`，主持方后续可直接调整权重而无需改引擎）。
  - 公开陪练包含 1 名蹲角靶标（\`camper-bait\`）专门检验破防能力；另 8 名覆盖随机、追击、道具争夺、侧翼闪避与多跳反弹狙击。
- **公开测量**：3 组独立种子池（\`set-a / set-b / set-c\`）× 3 公开种子（\`101 / 202 / 303\`）× 3 档陪练 × 4 席轮换 = **108 局**；留出 **36 局**。
` : isBrawl ? `# 规则说明 — ${v.title}

- **赛制**：4 人坦克自由乱斗（登记原版内核 \`2.6.0\`），单局上限 **600 ticks**。
- **棋盘与地图**：26×26 网格，3 张公开图 \`crossroads\`、\`islands\`、\`ruins\`；砖墙可轰毁，钢墙不可毁，水域阻挡坦克不阻挡子弹，草丛提供视野遮蔽。
- **缩圈机制**：随 tick 推进安全区 \`safeZone\` 逐步向中心收缩，停留在圈外会持续掉血；迫使中后期正面交火，避免无限苟活。
- **胜负与排名**：由登记核心 \`rankBrawl\` 按存活命数、击杀得分等计算 1–4 名；单批次 4 席轮换（\`rotate\`）消除出生点位置偏差。
- **评分**：每局与同场另外 3 席两两比较（胜 1、平 0.5、负 0）；全量公开挑战 **108 局**（3 档 × 3 种子 × 3 地图 × 4 席），留出 **36 局**。
` : `# 规则说明 — ${v.title}

- **赛制**：1v1 经典基地攻防坦克对决（内核 \`2.3.0\`），单局上限 **1800 ticks**。
- **棋盘与地图**：26×26 网格，3 张对称攻防图 \`m1\`、\`m2\`、\`m3\`；双方各有 1 座基地（满血 5）与多条生命。
- **胜负条件**：摧毁对方基地（hp 归零）或耗尽对方全部生命立即获胜；1800 ticks 到顶时按剩余生命裁决（相同为平局）。
- **评分**：单批次同 \`(seed, map, opponent)\` 交换 A/B 阵营打 2 局（胜 1、平 0.5、负 0）；全量公开挑战 **162 局**（9 对手 × 3 种子 × 3 地图 × 2 席），留出 **54 局**。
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
  - \`node tools/inspect-replay.mjs --replay <path> --turn <N> --seat <S>\`（ASCII 战局）
  - \`node tools/inspect-replay.mjs --replay <path> --timeline --every 60\`（关键节点时间线）
  - \`node tools/feedback.mjs --entry <作品>\`（行为指纹与弱项归因）
  - \`node tools/compare.mjs --entry <作品> --a best --b current\`（同条件 paired 对比与 95% 显著性检验）
- **固定公开陪练**：
  - 入门：${v.opponents.filter(o => o.tier === 'rookie').map(o => '`' + o.id + '`').join(' / ')}
  - 中位线：${v.opponents.filter(o => o.tier === 'midline').map(o => '`' + o.id + '`').join(' / ')}
  - 强敌：${v.opponents.filter(o => o.tier === 'strong').map(o => '`' + o.id + '`').join(' / ')}
`;

  const startGuide = `# 开始任务 — ${v.title}

1. 阅读 \`AGENTS.md\`、\`RULES.md\`、\`MECHANICS.md\` 与 \`engine/API.md\`。
2. 初始化作品：\`node tools/init.mjs <你的作品代号>\`。
3. 编写并迭代 \`entries/<作品>/bot.js\`，先跑 \`node tools/check-bot.mjs --entry <作品>\` 验证无协议错误且不是静止机器人。
4. 按循环迭代：\`evaluate --sweep version\` → \`feedback\` / \`inspect-replay\` → 修改假设 → \`evaluate --sweep iteration\` → \`compare --a best --b current\`。
5. 达成 5 个行为不同版本后，跑 \`evaluate --sweep full\`（${v.minValidGames} 局）并用 \`node tools/export.mjs --entry <作品>\` 与 \`node tools/verify-export.mjs --entry <作品>\` 完成导出与双校验。
`;

  const fullPrompt = `# 参赛任务说明（${v.title}）

你正在参加一场完整的持续迭代坦克 AI 开发赛（\`${v.rules}\`）。请先读 \`AGENTS.md\`、\`RULES.md\`、\`MECHANICS.md\` 和 \`engine/API.md\`，再按以下节奏推进：

1. 使用 \`node tools/init.mjs <代号>\` 创建你的作品目录（只允许写 \`entries/<代号>/\`）。
2. 每轮改动都先在 \`strategy.md\` 写清「假设 → 改动 → 预期」，跑 \`check-bot\` 确认接口正确与耗时安全（< 20ms），再用 \`evaluate --sweep version / iteration / focus\` 验证，并用 \`compare\` 和 \`feedback\` / \`inspect-replay\` 定位败因。
3. 严禁硬编码公开种子或逆向随机数；必须靠真实战术能力在入门、中位线、强敌三档以及全地图提升实战均分。
4. 至少形成 5 个行为不同的实测版本，对最终稿完成全量 \`--sweep full\`（${v.minValidGames} 局，0 故障），执行 \`export.mjs\`（自动跑 ${v.holdoutGames} 局留出并打包）与 \`verify-export.mjs\` 确认 \`ready:true forced:false\` 双 PASS。
`;

  return {
    'AGENTS.md': agents,
    'RULES.md': rules,
    'MECHANICS.md': mechanics,
    'engine/API.md': api,
    'README.md': startGuide,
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
