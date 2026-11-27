# Maze Tanks：迷宫坦克 AI 对战引擎

一个两到四人的迷宫坦克对战游戏：随机生成的迷宫里，坦克互相射击，子弹会在墙壁间反弹，自己的子弹也能打死自己；场上会刷出道具（加特林、激光、破片弹、追踪导弹、地雷）。每回合最后存活的坦克得 1 分。

这个项目的用途是**让 AI 写的 bot 互相对战**：

- **纯逻辑引擎**：同一份 JS 文件，在 Node 里无头跑，也在浏览器里跑；
- **完全确定**：同一个种子、同一批 bot，跑多少次结果都逐字节相同；
- **回放可验证**：回放文件只记录种子和每个 tick 的按键，靠它就能逐帧重建整场比赛；
- **bot 是一个 `.mjs` 文件**，导出一个同步函数 `act(view, seat)`；
- **零依赖**：不用 `npm install`，不需要构建，装了 Node 22+ 就能跑。

> 玩法参考了经典 Flash 游戏《坦克动荡 2》以及两个开源复刻（`Lander-Hatsune/simple-tank`、`OliverBryan/TankTroubleRecreation`），只参考了数值和手感，**两边的代码都没有复制**（前者没有许可证，后者依赖的 Box2D 不满足确定性要求）。本项目所有代码、迷宫生成和画面都是原创的。项目名用了中性的 Maze Tanks。

---

## 目录

1. [快速开始](#1-快速开始)
2. [目录结构](#2-目录结构)
3. [游戏规则](#3-游戏规则)
4. [公平性设计](#4-公平性设计)
5. [坐标、角度和单位](#5-坐标角度和单位)
6. [写一个 bot](#6-写一个-bot)
7. [view 字段手册（逐字段）](#7-view-字段手册逐字段)
8. [物理细节：怎样在 bot 里预测子弹](#8-物理细节怎样在-bot-里预测子弹)
9. [时间限制和违规处理](#9-时间限制和违规处理)
10. [命令行工具](#10-命令行工具)
11. [浏览器端](#11-浏览器端)
12. [确定性和回放](#12-确定性和回放)
13. [性能，以及为什么没用 Rust](#13-性能以及为什么没用-rust)
14. [集成到你们的平台](#14-集成到你们的平台)
15. [示例 bot](#15-示例-bot)
16. [设计决策和理由](#16-设计决策和理由)
17. [已知限制](#17-已知限制)
18. [selftest 输出](#18-selftest-输出)

---

## 1. 快速开始

前提：安装 [Node.js](https://nodejs.org/) 22 或更高版本。在终端里输入 `node --version`，能看到 `v22.x` 或更高就行。所有命令都在 `maze-tanks` 目录里运行。

```powershell
# 在浏览器里玩（然后打开 http://localhost:8080/）
node serve.mjs

# 无头跑一场 bot 对战，会生成回放文件
node match.mjs bots/ricochet.mjs bots/hunter.mjs --seed 42

# 校验一个回放文件
node match.mjs --verify replays/42-ricochet-vs-hunter.json

# 多核批量跑 1000 场（数据生成用）
node batch.mjs bots/ricochet.mjs bots/hunter.mjs --games 1000 --swap --out results.jsonl

# 自动化验收
node selftest.mjs
```

为什么需要 `serve.mjs`：Chrome 禁止 `file://` 页面加载 ES module，直接双击 `play/index.html` 打不开。`serve.mjs` 是一个 30 行左右、零依赖的静态文件服务器。

---

## 2. 目录结构

```
maze-tanks/
  README.md              本文件
  engine/                纯逻辑引擎：无 DOM、无 Canvas、无 IO、无时钟、不用 Math.random
    rules.js               全部数值常量 + 规则版本号
    engine.js              模拟主体：createMatch / step / getView / hashState
    maze.js                迷宫生成（对称）、出生点、寻路
    physics.js             碰撞几何（连续碰撞检测、SAT）
    detmath.js             确定性三角函数（不用 Math.sin/cos/atan2）
    rng.js                 种子随机数（sfc32）
    index.js               统一导出
  runner/                比赛驱动（调用 bot、计时、钳制动作、录回放）
    runner.js              Node 和浏览器共用
    node-loader.mjs        Node 下加载 bot 文件（每个席位独立的模块实例）
    isolated.mjs           Node 下的隔离模式：每个 bot 一个线程，可强杀死循环
  bots/                  示例 bot
    random.mjs             乱动乱打（下限基准、模糊测试）
    hunter.mjs             冲锋型：沿最短路追击，直线或一次反弹就开火
    ricochet.mjs           计算型：模拟多次反弹的弹道，预判躲避，保持距离
  match.mjs              无头比赛入口（单场），输出结果和回放
  batch.mjs              多线程批量比赛（数据生成、胜率统计）
  selftest.mjs           自动化验收
  serve.mjs              零依赖静态服务器
  play/                  浏览器端：键盘对战 + bot 席位 + 回放播放器
    index.html  app.js  render.js
```

五个角色各自独立：

| 角色 | 文件 |
|---|---|
| 纯引擎 | `engine/` |
| 示例 bot | `bots/` |
| 无头比赛入口 | `match.mjs`（单场）、`batch.mjs`（批量） |
| 自测入口 | `selftest.mjs` |
| 浏览器可玩入口 | `play/index.html`（通过 `serve.mjs` 打开） |

`runner/` 是引擎和外界之间的一层，负责调用 bot、计时、录回放，不含任何玩法逻辑。

---

## 3. 游戏规则

所有数值都在 `engine/rules.js` 里，下面列的是当前值。时间单位是 **tick**，每秒 50 个 tick；距离单位是「单位」，一个迷宫格子宽 60 单位。

### 3.1 比赛和回合

- 一场比赛有 2–4 名玩家，固定打 **N 个回合**（默认 7 个）。
- 每个回合开始时，用种子随机生成一个新迷宫，坦克出现在出生点。
- 回合进行中，只剩 1 辆或 0 辆坦克存活时，进入 **3 秒（150 tick）收尾期**。收尾期内游戏照常进行，场上的子弹仍然能打死幸存者。
  - 收尾期结束时还剩 1 辆坦克：它得 **1 分**；
  - 全部阵亡（同归于尽，或幸存者被反弹回来的子弹打死）：本回合没人得分；
  - 收尾期内所有坦克都死了：回合判平，再多跑 **1.2 秒（60 tick）** 才结束（让最后一次击毁留在它自己的地图上，不会在同一帧就切到下一张地图）。
- 一个回合最长 **60 秒（3000 tick）**。到时间还有 2 辆或以上存活：平局，没人得分。
- 打满 N 回合后，**总分最高者获胜**；最高分并列则整场平局（`winner = null`）。

### 3.2 迷宫

- 网格大小每回合随机：2 人局是 7–10 列 × 6–8 行，3 人局是 7–10 × 6–8，4 人局是 7–10 的正方形。
- 生成方法：先把所有格子之间都砌上墙，再用随机 Kruskal 算法拆墙，保证**所有格子都连通**；然后再随机拆掉剩下内墙的 30%，形成环路（迷宫不会全是死胡同）。
- 墙厚 6 单位，居中压在格子边界线上。
- **对称性**：2 人局的迷宫绕中心 180° 旋转对称，4 人局 90° 旋转对称，3 人局不对称（见[第 4 节](#4-公平性设计)）。

### 3.3 坦克

| 项目 | 数值 |
|---|---|
| 碰撞箱 | 长 28（沿炮管方向）× 宽 22 的旋转矩形，中心为坦克坐标 |
| 炮口 | 中心前方 18 单位 |
| 前进速度 | 2.7 单位/tick（每秒 2.25 格） |
| 后退速度 | 1.9 单位/tick |
| 转向速度 | 52 角度单位/tick（每秒约 229°） |

- 每个 tick 的动作是 5 个开关：前进、后退、左转、右转、开火。前进和后退同时按会互相抵消，左转和右转也一样。
- 结算顺序：先转向，再移动（移动拆成两个半步，每个半步后都把坦克从墙里推出来）。坦克**贴墙时会沿墙滑动**，不会卡死。
- 坦克之间有碰撞，会互相推开（各推一半）。如果两辆坦克挤在一个放不下的小格子里怎么都推不开，那这个 tick 它们都不动（回到 tick 开始时的位置）。

### 3.4 普通子弹

| 项目 | 数值 |
|---|---|
| 半径 / 速度 | 3.2 / 4.6 单位/tick |
| 寿命 | 500 tick（10 秒） |
| 反弹次数上限 | **6 次**：第 7 次碰墙时子弹被墙吸收（事件 `fizzle`） |
| 同时在场上限 | 每辆坦克 5 发 |
| 开火冷却 | 两次开火（任何武器）至少间隔 8 tick |

- 子弹从坦克中心出发，「飞」到炮口位置。如果炮管戳进了墙里，子弹会在这段路上就反弹，不会穿墙（这堵住了原版里贴墙射击可以穿墙的漏洞）。
- 子弹碰到墙会**完美反弹**（入射角等于反射角，速度不变）。正好打进墙角时，会原路弹回。
- 子弹最多反弹 6 次（`rules.bulletBounces`），第 7 次碰墙就消失。没有这个上限时，垂直打在两堵平行墙之间的子弹会来回弹满 10 秒，画面难看，也白占 5 发的名额。只限普通子弹；加特林、破片、导弹、激光不受影响。
- **自己的子弹也能打死自己**。只有一个例外：刚射出的子弹在离开自己的车身（外扩一个坦克步长）之前不会伤到自己——否则边开炮边前进的坦克会在子弹出膛那一刻撞上它。
- 子弹碰到任何坦克，坦克立即被摧毁，子弹消失。子弹之间不会互相碰撞。

### 3.5 道具

- 回合开始 3 秒后第一次刷道具箱，之后每 6 秒刷一次；场上道具箱总数不超过 `2 × 玩家数`。
- 2 人局每次成对刷出：两个箱子位于对称的格子里，内容相同。4 人局每次刷 4 个，3 人局每次刷 1 个。箱子不会刷在坦克 1.2 格以内。
- 坦克手里没有特殊武器时，车身碰到箱子就会拾取（同时碰到时，离箱子中心更近的坦克拿到）。持有特殊武器期间，开火键会使用这件武器，用完后恢复普通子弹。

| 武器 | 效果 |
|---|---|
| **加特林 `gatling`** | 按一下开火，自动连射 20 发小子弹（每 3 tick 一发，方向带 ±4° 随机散布）。小子弹半径 2，速度 5.8，寿命 110 tick。不占普通子弹的 5 发名额。 |
| **激光 `laser`** | 瞬间射出一道长 720 单位的光束，可以反弹多次，击毁路径上碰到的第一辆坦克。激光离开车身后也能打死自己。光束残影显示 20 tick，只是视觉效果。 |
| **破片弹 `frag`** | 射出一颗大炮弹（半径 5，速度 4.0）。炮弹飞行至少 10 tick 后再按开火就会引爆；炮弹寿命（200 tick）耗尽时也会自动引爆。爆炸生成 24 枚碎片向四周飞散（半径 1.6，速度 4–7，寿命 40 tick）。碎片也能打死自己。炮弹直接撞到坦克就直接击毁，不爆炸。 |
| **追踪导弹 `missile`** | 射出后先直飞 25 tick，然后自动追踪：沿迷宫最短路，飞向（按格子路径距离）最近的存活坦克，每 tick 最多转 64 单位（约 5.6°）。前 150 tick 不会把发射者当成目标；之后如果发射者离得最近，也会追发射者。导弹撞墙会反弹，寿命 600 tick。 |
| **地雷 `mine`** | 3 发。按开火在坦克中心放一颗地雷，75 tick 后布设完成（武装）。武装后任何坦克压上去都会被炸毁，包括放雷的人（放雷者在第一次离开地雷之前不会被炸）。寿命 1500 tick。对所有 bot 可见。 |

---

## 4. 公平性设计

这个比赛考的是算法能力，所以规则优先保证公平，其次才是还原原版：

1. **对称地图**。2 人局迷宫绕中心 180° 对称，两个出生点、出生朝向、每一对道具箱也都互为对称；4 人局 90° 旋转对称。所以没有哪个席位天生占优。selftest 会检查 300 张地图的对称性。
2. **同时结算**。所有 bot 看到的是同一个状态，所有动作同时生效；同一个 tick 内的击杀同时结算，所以存在同归于尽，不存在「席位 0 先开枪」的优势。
3. **出生点保持距离**。对称地图的出生点之间的路径距离至少是地图最大路径距离的一半（极少数地图凑不出这样的出生点，就取能找到的最远的一组）。
4. **随机性可复现**。地图、道具、加特林散布、破片方向全部来自比赛种子。bot 里的 `Math.random()` 也被替换成按种子和席位生成的随机数。
5. **完全信息**。bot 能看到全图：所有坦克、子弹、地雷、道具箱，没有视野遮挡。这样比的是决策和预测能力，而不是信息差；观众看到的也就是 bot 看到的。
6. **实测**：200 场 `ricochet` 镜像对战（同一个 bot 打自己），席位 0 赢 425 个回合，席位 1 赢 415 个，差异在统计误差范围内。

3 人局不存在把三个出生点互相映射的网格对称，所以出生点改为采样 300 组、选互相距离最分散的一组。3 人局的公平性只能尽量保证，正式比赛建议用 2 人局或 4 人局。

---

## 5. 坐标、角度和单位

```
  (0,0) ───────────► x
    │
    │      heading 0 = 正右（东）
    │      heading 1024 = 正下（南）
    ▼      heading 2048 = 正左（西）
    y      heading 3072 = 正上（北）
```

- 原点在迷宫左上角，**x 向右、y 向下**（和 Canvas 一致）。
- 迷宫宽 `cols × 60`，高 `rows × 60`。格子 `(c, r)` 占据 `[60c, 60c+60) × [60r, 60r+60)`，编号为 `r × cols + c`。
- **角度用整数**：`heading` 取值 0–4095，一圈 4096 个单位，**数值增大在屏幕上是顺时针旋转**。换成弧度是 `heading × 2π / 4096`，方向向量是 `(cos, sin)`。view 里直接给出了 `angle`（弧度）、`dirX`、`dirY`，不用自己换算。
- 「右转」（`turn: +1`）让 heading 增大，也就是顺时针转；「左转」（`turn: -1`）逆时针转。
- 为什么用整数角度：引擎里的三角函数是查表得到的，表用纯加减乘除构建，保证任何 JS 引擎上结果都逐位一致（ECMAScript 规范不保证 `Math.sin` 在不同引擎上结果相同）。

---

## 6. 写一个 bot

### 6.1 最小的 bot

在 `bots/` 下新建 `mybot.mjs`：

```js
// 可选：显示名（不写就用文件名）
export const name = 'mybot';

// 可选：每场比赛开始前调用一次
export function reset(info) {
  // info = { seat, players, rounds, actEvery, rules, rulesVersion }
}

// 必须：每个 tick 调用一次（自己的坦克阵亡后不再调用），同步返回动作
export function act(view, seat) {
  const me = view.me;
  const enemy = view.tanks.find((t) => t.alive && t.seat !== seat);
  if (!enemy) return { move: 0, turn: 0, fire: false };
  // 敌人方向对应的 heading（Math.atan2 的结果，换算成 0..4095）
  const want = Math.round(Math.atan2(enemy.y - me.y, enemy.x - me.x) / (2 * Math.PI) * 4096) & 4095;
  const diff = ((want - me.heading + 2048) & 4095) - 2048;   // -2048..2047，正数表示要顺时针转
  return {
    move: 0,
    turn: Math.abs(diff) < 26 ? 0 : diff > 0 ? 1 : -1,
    fire: Math.abs(diff) < 40 && me.cooldown === 0,
  };
}
```

然后运行：

```powershell
node match.mjs bots/mybot.mjs bots/hunter.mjs --seed 1
```

浏览器里刷新页面，`bot: mybot.mjs` 会自动出现在席位下拉框里（`serve.mjs` 会列出 `bots/` 下所有 `.mjs` 文件）。也可以用页面上的「加载本地 bot 文件」直接选文件。

### 6.2 返回值（动作）

推荐返回一个对象：

| 字段 | 取值 | 含义 |
|---|---|---|
| `move` | 数字：`> 0` 前进，`< 0` 后退，`0` 不动 | 只看正负号 |
| `turn` | 数字：`> 0` 顺时针（右转），`< 0` 逆时针（左转），`0` 不转 | 只看正负号 |
| `fire` | `true` 或 `1` 表示开火，其他值都不开火 | 按住不放也没关系，冷却由引擎负责 |

也可以返回一个 0–31 的整数位掩码：前进=1，后退=2，左转=4，右转=8，开火=16。

**非法值不会导致崩溃**：返回 `undefined`、字符串、`NaN`、负数等，一律当作「什么都不做」；对象里写错的字段会被忽略；`move` 和 `turn` 只看正负号。

「开火」的具体效果：
- 没有特殊武器：`cooldown === 0` 且场上自己的普通子弹少于 5 发时，射出一发；
- 持有特殊武器：使用这件武器（加特林开始连射、激光发射、地雷放下……）；
- 有一颗破片弹在飞：引爆它（炮弹需要已经飞了至少 10 tick）。

### 6.3 规则（写 bot 之前必读）

1. **单个文件，不能 import**。bot 要能在 Node 和浏览器里原样运行，所以不能 `import` 任何东西（包括 `node:fs`）。需要的工具函数直接写在文件里，示例 bot 都是这样做的，可以直接抄。
2. **必须同步返回**。不能用 `async` 或 Promise，返回 Promise 会被当成非法动作。
3. **可以使用模块级变量来记忆**。每个席位、每场比赛都会拿到一个全新的模块实例：同一个文件同时坐两个席位，两边的变量互不影响。`reset()` 每场比赛只调用一次，新回合开始可以通过 `view.round` 的变化来判断。
4. **`Math.random()` 是确定的**。runner 在调用你的 `act`/`reset` 期间，把 `Math.random` 换成了按「比赛种子 + 席位」生成的随机数。放心用，比赛可以复现。注意只在 `act`/`reset` **里面**调用才算：模块顶层代码（文件加载时执行的那部分）里调用的，以及提前存下来的 `const rnd = Math.random`，拿到的都是真随机数，会让比赛无法复现。
5. **不要依赖时间**（`Date.now()`、`performance.now()`）来做决策，否则比赛无法复现。如果只是用来控制自己的计算预算，那没问题，但要接受复现性的损失。
6. **view 可以随便改**。每个 tick 都是新生成的对象，改了不影响引擎。只有 `view.maze` 和 `view.rules` 是冻结的共享对象，改不动。
7. **时间预算**：单次 `act` 超过 50ms 视为超时（详见[第 9 节](#9-时间限制和违规处理)）。建议平均控制在 1ms 以内，示例 bot 是 0.01–0.1ms。
8. **不一定每个 tick 都会被调用**。用 `--act-every k` 跑比赛时（见[第 10 节](#10-命令行工具)），`act` 每 k 个 tick 才调用一次，中间的 tick 沿用你上次的移动和转向，但**不会重复开火**。`reset(info)` 的 `info.actEvery` 会告诉你 k 是多少。默认 k = 1，也就是每个 tick 都调用。

---

## 7. view 字段手册（逐字段）

`act(view, seat)` 的 `seat` 是你的席位号（0 起），和 `view.seat` 相同。下面每一项都是 view 的实际字段。坐标单位是「单位」，速度单位是「单位/tick」，时间单位是 tick。

### 7.1 顶层

| 字段 | 类型 | 说明 |
|---|---|---|
| `rulesVersion` | string | 规则版本号，当前为 `"maze-tanks-1.1.0"` |
| `seat` | int | 你的席位号 |
| `tick` | int | 整场比赛累计的 tick 数（从 0 开始，第一次调用时是 0） |
| `round` | int | 当前回合（从 1 开始） |
| `roundsTotal` | int | 本场比赛总回合数 |
| `roundTick` | int | 本回合已经过去的 tick 数（新回合第一次调用时是 0） |
| `phase` | string | `"play"`：正常进行；`"end"`：只剩 ≤1 辆坦克的 3 秒收尾期（这时你还活着，说明你是幸存者，小心反弹回来的子弹） |
| `scores` | int[] | 各席位当前总分 |
| `me` | Tank | 等于 `tanks[seat]` |
| `tanks` | Tank[] | 所有坦克（包括阵亡的），按席位排列 |
| `shots` | Shot[] | 场上所有飞行物（子弹、加特林弹、破片弹、碎片、导弹） |
| `mines` | Mine[] | 所有地雷 |
| `crates` | Crate[] | 所有道具箱 |
| `beams` | Beam[] | 激光残影（纯视觉，激光已经结算完毕，不会再伤人） |
| `maze` | Maze | 迷宫（冻结对象，同一回合内每次都是同一个对象） |
| `rules` | object | `engine/rules.js` 里的全部常量（冻结），例如 `rules.bulletSpeed`、`rules.tankTurn` |

### 7.2 Tank（`tanks[i]` / `me`）

| 字段 | 类型 | 说明 |
|---|---|---|
| `seat` | int | 席位号 |
| `alive` | bool | 是否存活 |
| `x`, `y` | number | 车身中心坐标 |
| `heading` | int 0–4095 | 车身和炮管朝向 |
| `angle` | number | 同一朝向的弧度：`heading × 2π / 4096` |
| `dirX`, `dirY` | number | 朝向单位向量，等于 `(cos angle, sin angle)` |
| `vx`, `vy` | number | 上一个 tick 内因自身移动产生的位移（被墙挡住、沿墙滑动后的实际位移）。可以用来预判敌人走位 |
| `cooldown` | int | 还要等几个 tick 才能开火；`0` 表示这个 tick 就能开火 |
| `weapon` | string 或 null | 持有的特殊武器：`"gatling"`、`"laser"`、`"frag"`、`"missile"`、`"mine"`，或 `null`（普通子弹） |
| `charges` | int | 特殊武器剩余次数（地雷最多 3，其他是 1；没有武器时为 0） |
| `gatlingLeft` | int | 加特林连射还剩几发（大于 0 表示正在连射，这期间开火键无效） |
| `shellId` | int | 正在飞的破片弹的 `id`，没有则为 0。不为 0 时，开火键的作用是「引爆」 |
| `bulletsOut` | int | 自己在场上的普通子弹数（达到 5 就不能再发普通子弹） |
| `score` | int | 总分（等于 `scores[seat]`） |

碰撞箱：以 `(x, y)` 为中心，沿 `(dirX, dirY)` 方向半长 14，垂直方向半宽 11（`rules.tankLength / 2`、`rules.tankWidth / 2`）。

### 7.3 Shot（`shots[i]`）

| 字段 | 类型 | 说明 |
|---|---|---|
| `id` | int | 唯一编号（同一场比赛内不会重复，随时间递增） |
| `kind` | string | `"bullet"` 普通子弹，`"gatling"` 加特林弹，`"frag"` 破片弹，`"piece"` 碎片，`"missile"` 导弹 |
| `owner` | int | 发射者席位号 |
| `x`, `y` | number | 圆心坐标 |
| `vx`, `vy` | number | 每 tick 的位移向量（不考虑反弹） |
| `heading` | int | 飞行方向（0–4095） |
| `speed` | number | 每 tick 飞行距离 |
| `radius` | number | 半径 |
| `ttl` | int | 剩余寿命（tick），归零就消失（破片弹归零时爆炸） |
| `age` | int | 已经飞了多少 tick |
| `ownerSafe` | bool | `true` 表示还没离开发射者的车身，这期间不会伤到发射者 |
| `bouncesLeft` | int | 普通子弹还能反弹几次（0 = 下一次碰墙就消失）；其他飞行物为 -1（不限） |
| `target` | int | 只对导弹有意义：当前追踪目标的席位号，-1 表示没有目标（还在直飞阶段，或者没有可追的坦克） |

### 7.4 Mine（`mines[i]`）

| 字段 | 类型 | 说明 |
|---|---|---|
| `id` | int | 编号 |
| `owner` | int | 放雷者席位 |
| `x`, `y` | number | 位置 |
| `radius` | number | 触发半径（10）：坦克车身与这个圆有重叠即触发 |
| `armed` | bool | 是否已武装 |
| `armIn` | int | 距离武装还有几个 tick |
| `ttl` | int | 剩余寿命 |
| `ownerSafe` | bool | 放雷者是否还没离开过这颗地雷（为 `true` 时放雷者不会被它炸） |

### 7.5 Crate（`crates[i]`）

| 字段 | 类型 | 说明 |
|---|---|---|
| `id` | int | 编号 |
| `weapon` | string | 箱子里的武器名 |
| `x`, `y` | number | 中心（总在格子中心） |
| `radius` | number | 拾取半径（12）：车身碰到这个圆即拾取 |
| `cell` | int | 所在格子编号 |

### 7.6 Beam（`beams[i]`）

| 字段 | 类型 | 说明 |
|---|---|---|
| `owner` | int | 发射者 |
| `points` | number[] | 折线顶点 `[x0, y0, x1, y1, ...]` |
| `ttl` | int | 残影还剩几个 tick |

### 7.7 Maze（`maze`）

| 字段 | 类型 | 说明 |
|---|---|---|
| `cols`, `rows` | int | 列数、行数 |
| `cell` | number | 格子边长（60） |
| `wallThickness` | number | 墙厚（6） |
| `symmetry` | string | `"rot180"`（2 人局）、`"rot90"`（4 人局）、`"none"`（3 人局） |
| `v` | int[] | 竖墙标志，长度 `rows × (cols+1)`：`v[r*(cols+1)+c] === 1` 表示格子 `(c,r)` 的**左边**有墙（`c === cols` 是最右侧边界） |
| `h` | int[] | 横墙标志，长度 `(rows+1) × cols`：`h[r*cols+c] === 1` 表示格子 `(c,r)` 的**上边**有墙（`r === rows` 是最下侧边界） |
| `walls` | number[][] | 墙体矩形列表 `[x0, y0, x1, y1]`（连续的墙段已经合并）。引擎做碰撞用的就是这些矩形 |
| `cellAt(x, y)` | 函数 → int | 坐标所在的格子编号（越界时夹到边上的格子） |
| `cellCenter(i)` | 函数 → [x, y] | 格子中心坐标 |
| `open(c, r, dir)` | 函数 → bool | 从格子 `(c,r)` 往 `dir` 方向（0=东，1=南，2=西，3=北）能不能走（中间没有墙，且没出界） |
| `distance(a, b)` | 函数 → int | 格子 a 到格子 b 的最短路径长度（按格子数）。全图已经预先算好，O(1) 查询 |

---

## 8. 物理细节：怎样在 bot 里预测子弹

想打出漂亮的反弹球、或者躲开子弹，就需要在 bot 里复现引擎的弹道计算。引擎（`engine/engine.js` 的 `moveShot`）的做法是：

1. 把每面墙矩形**向外扩大子弹半径 r**，得到 `[x0-r, y0-r, x1+r, y1+r]`。于是问题变成「一个点沿直线运动，碰到矩形」。注意：扩大后的角是直角，不是圆角。
2. 每个 tick，子弹要沿当前方向前进 `speed`。用射线和矩形求交（slab 法），找出最早碰到的那面墙：
   - 撞上竖直的面：x 方向速度取反，`heading = (2048 - heading) & 4095`；
   - 撞上水平的面：y 方向速度取反，`heading = (-heading) & 4095`；
   - 两个方向同时撞上（正好打进墙角）：原路返回，`heading = (heading + 2048) & 4095`；
   - 然后用这一 tick 剩下的距离继续前进。一个 tick 内最多反弹 8 次。
3. 同一段运动中也检查坦克：坦克碰撞箱同样扩大 r，在坦克自己的坐标系里做同样的射线求交。如果碰到坦克的时刻**早于或等于**碰到墙的时刻，就算命中。
4. 坦克在子弹之前移动：一个 tick 内先结算所有坦克的移动，再结算所有子弹。

示例 bot `ricochet.mjs` 里的 `castPath()` 就是这套算法的精简版，可以直接复制使用。示例 bot 用的是 `Math.cos`，和引擎的查表结果在 1e-15 量级上有差异，对预测没有影响。

一个 tick 内的结算顺序（`step()`）：

1. 所有坦克转向和移动，处理撞墙、坦克之间的碰撞；
2. 已有的飞行物移动（导弹先转向），检查命中，寿命减 1；
3. 处理开火（新子弹从车身中心飞到炮口）；
4. 地雷：武装倒计时，触发检查；
5. 道具箱：拾取，然后按时间刷新；
6. **同时结算本 tick 的所有阵亡**；
7. 开火冷却减 1；
8. 回合流程判断（进入收尾期、计分、开新回合）。

---

## 9. 时间限制和违规处理

| 情况 | 处理 |
|---|---|
| 单次 `act` 超过 `stepMs`（默认 **50ms**） | 记一次超时，**这一步的动作作废**（坦克这个 tick 不动），回放里记录 `botTimeout` 事件 |
| 超时累计超过 100 次 | 该 bot 本场比赛剩下的时间被禁用（坦克一直不动） |
| `act` 抛出异常 | 这一步什么都不做，记录 `botError`；累计超过 20 次后禁用 |
| `reset` 抛异常或超过 2 秒 | 直接禁用 |
| 返回非法值 | 钳制为合法动作（见 6.2），不算错误 |
| 死循环（只有 `--isolate` 模式能处理） | 超过 `--hard-ms`（默认 1000ms）后强制杀掉 bot 所在线程，并禁用该 bot，比赛继续 |

**两种运行模式**：

- **进程内（默认）**：bot 和引擎在同一个线程里，调用开销几乎为零，速度最快。缺点是 bot 一旦死循环，整个进程会卡住。
- **隔离模式（`--isolate`）**：每个 bot 跑在独立的 worker 线程里，主线程用 `Atomics.wait` 同步等待结果，最多等 `hardMs`。它能防住死循环，代价是每次调用多 0.2–0.5ms（序列化 view）。selftest 验证过，两种模式的比赛结果逐位一致。**跑来源不可信的 bot 时请加 `--isolate`。**

**计时和确定性的关系（重要）**：超时是按真实时间判断的，所以「动作作废」本身不可复现。机器忙的时候，同一个 bot 偶尔会超时，偶尔不会。为此做了三件事：

1. 上限放宽到 50ms。实测示例 bot 平均 0.01–0.1ms；单线程下 15691 次调用中只有 1 次超过 5ms。
2. 批量模式默认只用 `核数 − 1` 个 worker。实测 4 核虚拟机开 4 个 worker 时，调度抖动会让个别调用耗时达到 10–80ms。
3. 提供 `--no-time-limit`：照常计时和统计，但从不作废动作。这样比赛结果只取决于种子和 bot 代码，**100% 可复现**，适合大规模生成数据。

不管哪种模式，**回放都记录实际生效的动作**，所以回放永远能精确重建比赛。

---

## 10. 命令行工具

### `match.mjs`：单场比赛

```
node match.mjs <bot1.mjs> <bot2.mjs> [bot3] [bot4] [选项]
  --seed <s>        比赛种子（数字或字符串，默认 1）
  --rounds <n>      回合数（默认 7）
  --out <file>      回放保存路径（默认 replays/<种子>-<bot名>.json）
  --no-replay       不写回放
  --step-ms <ms>    单步时限（默认 50）
  --no-time-limit   只计时不作废动作
  --isolate         隔离模式（防死循环）
  --hard-ms <ms>    隔离模式的强杀时限（默认 1000）
  --act-every <k>   每 k 个 tick 才问一次 bot（默认 1），见下方说明
  --json            只输出一行 JSON 结果

node match.mjs --verify <replay.json>      # 校验回放，退出码 0 表示通过
```

席位按参数顺序分配：第一个 bot 是席位 0。输出示例（`rounds` 一行依次列出每个回合的赢家席位，`T` 表示超时平局，`=` 表示同归于尽）：

```
seed 42  rounds 7  ticks 2074  (0.30 s wall)
  seat 0  ricochet     score 6   avg 0.085 ms/act  max 5.209 ms  timeouts 0  errors 0
  seat 1  hunter       score 0   avg 0.054 ms/act  max 4.969 ms  timeouts 0  errors 0
  winner: seat 0 (ricochet)
  rounds: = 0 0 0 0 0 0   (T = timeout draw, = = both died)
  final hash ecebf0d29cbb77c8   replay -> replays\42-ricochet-vs-hunter.json
```

### `batch.mjs`：批量比赛

```
node batch.mjs <bot1.mjs> <bot2.mjs> [...] [选项]
  --games N          比赛场数（默认 100）
  --workers W        线程数（默认 CPU 核数 - 1）
  --rounds R         每场回合数（默认 7）
  --seed-prefix S    第 i 场的种子为 "S-i"（默认 "batch"）
  --swap             每场轮换席位（bot k 坐席位 (k+i) % n），抵消席位影响
  --out file.jsonl   每场结果一行 JSON（字段同 match.mjs --json）
  --replays dir      每场的回放都保存到这个目录
  --step-ms ms       单步时限
  --no-time-limit    只计时不作废（结果可复现，数据生成推荐）
  --isolate          隔离模式
  --act-every k      每 k 个 tick 才问一次 bot（默认 1），见下方说明
```

**结果和线程数无关**：每场比赛只由它自己的种子和 bot 文件决定。每个 worker 处理 300 场后会重建，防止模块缓存无限增长。

输出的胜率后面带有 `±x`，这是 95% 置信区间。比如 `52.0% ±3.1` 表示真实胜率大概率在 48.9%–55.1% 之间。两个 bot 的区间有重叠，就说明场数还不够，分不出谁强。场数翻 4 倍，区间缩小一半。

如果某个 worker 线程意外崩溃（比如 bot 在定时器里抛了异常），它正在跑的那场会计入 `failed`，其他比赛照常进行。

**`--act-every k`：用决策频率换速度**。默认每个 tick（每秒 50 次）都调用一次 bot。设成 k 之后，每 k 个 tick 才调用一次，中间的 tick 沿用上次的移动和转向，但不重复开火。bot 越重，提速越接近 k 倍（ricochet 镜像对战的实测见[第 13 节](#13-性能以及为什么没用-rust)）。代价是 bot 的反应变慢了，例如 k = 2 时反应间隔是 40ms，k = 3 时是 60ms，对人类来说仍然非常快。所有席位用同一个 k，所以依然公平；回放记录的是每个 tick 实际生效的动作，重放不受影响。**同一批数据请用同一个 k**，不同 k 下 bot 的胜率不能直接比较。

### `selftest.mjs`：自动验收

```
node selftest.mjs           # 完整版（约 10–40 秒，看机器负载）
node selftest.mjs --quick   # 快速版
```

### `serve.mjs`：浏览器服务

```
node serve.mjs [端口]       # 默认 8080
```

---

## 11. 浏览器端

`node serve.mjs`，然后打开 `http://localhost:8080/`。

- **新对局**：选玩家数、回合数、种子（留空则随机），给每个席位选「键盘」或「bot」，点「开始」。
- **键位**：
  - 键位 1：`W A S D` 移动，`Q` 开火
  - 键位 2：方向键移动，`M` 开火
  - 键位 3：`I J K L` 移动，`U` 开火
  - `P` 暂停
  - 人类玩家的开火是「按一下打一发」，按住不连发。如果按的时候炮还没冷却好，这次按键会保留 8 个 tick（160ms），冷却一结束就打出去，不会丢。
- **bot 席位**：下拉框会列出 `bots/` 里的所有文件；也可以用「加载本地 bot 文件」选任意 `.mjs` 文件。
- **速度**：只有 bot 对战时可以调速（0.25×–16×）；有人类玩家参与时固定为 1×。
- **回放**：「下载本局回放」保存当前比赛的回放；在「回放」那里选择一个回放 JSON 即可播放。加载时会先完整校验，进度条可以拖动（往回拖会从头重新模拟，很快）。
- 顶部显示每个席位的比分、当前武器和 bot 的平均耗时；左下的「战报」记录击杀、拾取、超时和报错。

---

## 12. 确定性和回放

### 12.1 保证了什么

- 引擎只用 IEEE-754 的基本运算（加减乘除、`Math.sqrt`、`Math.floor`、`Math.round`），以及 32 位整数运算（`Math.imul`）。这些运算的结果由规范精确规定，**任何符合规范的 JS 引擎上结果都逐位相同**。
- 三角函数用自己构建的查找表，`atan2` 用自己实现的纯算术版本（selftest 验证它和 `Math.atan2` 的误差小于 1e-12）。
- 随机数用 sfc32，状态是 4 个 uint32，放在 state 里。
- state 是纯 JSON：没有函数、没有循环引用、没有 class 实例。selftest 会把 state 用 `JSON.parse(JSON.stringify(...))` 克隆，再让原件和克隆体继续跑 1500 tick，比较结果是否一致。
- 实测：同一场比赛（包括 bot），Chromium 浏览器和 Node 跑出的最终哈希完全相同。

### 12.2 回放格式

```jsonc
{
  "format": "maze-tanks-replay",
  "formatVersion": 1,
  "rulesVersion": "maze-tanks-1.1.0",   // 规则版本不同时拒绝重放
  "seed": 42,
  "config": { "players": 2, "rounds": 7, "seed": 42 },
  "bots": ["ricochet", "hunter"],        // 仅供显示
  "ticks": 2389,
  "actions": ["0g8...", "41a..."],       // 每个席位一个字符串，每个字符是一个 tick 的动作
  "events": [ { "tick": 57, "type": "kill", "victim": 1, "killer": 0, "weapon": "bullet", "bounces": 2, "shot": 31, "x": 312.4, "y": 88.1 }, ... ],
  "checkpoints": [[500, "9f3c..."], [1000, "..."]],   // [tick, 状态哈希]
  "result": { "scores": [6, 0], "winner": 0, "roundResults": [...], "finalHash": "1c0a..." }
}
```

- `actions`：字符取自 `0123456789abcdefghijklmnopqrstuv`，字符在其中的下标就是 5 位动作掩码（前进 1、后退 2、左转 4、右转 8、开火 16）。这里记录的是**实际生效**的动作：超时作废、阵亡后的 tick 都记为 `0`。
- 重放时只用 `config` 和 `actions`：`createMatch(config)`，然后每个 tick 用 `actions` 推进一步，途中核对 `checkpoints`，最后核对 `finalHash`。`events` 和 `bots` 只是给人看的。
- 事件类型：`roundStart`、`roundEnd`、`matchEnd`、`kill`、`pickup`、`crate`、`laser`、`fragBoom`、`mineBoom`、`fizzle`（子弹用完反弹次数被墙吸收），以及 runner 产生的 `botTimeout`、`botError`、`botDisabled`。
- `kill` 事件带 `bounces`（这一枪撞墙反弹了几次后命中，地雷为 0）和 `shot`（飞行物 id）。观赛页用它画出致命一枪的完整弹道，榜单用它统计「反弹击杀」。
- 大小：一场 7 回合大约 5–20KB（上面 seed 42 那场是 7.5KB，重放校验耗时 45ms）。

---

## 13. 性能，以及为什么没用 Rust

测试环境：4 核虚拟机，Node 24。

| 测试 | 结果 |
|---|---|
| 引擎 + 每 tick 为 2 个 bot 生成 view，单核 | 约 6–15 万 tick/秒（相当于 1200–3000 倍实时） |
| `hunter` vs `random`，3 个 worker，100 场 | **44.6 场/秒**（7 回合一场） |
| `random` vs `random`，3 个 worker，200 场 | **141.6 场/秒** |
| `ricochet` vs `hunter`，3 个 worker，100 场 | **11.2 场/秒** |
| `ricochet` vs `ricochet`，3 个 worker，100 场 | **4.8 场/秒**（势均力敌，回合打得最久） |
| 4 人局（ricochet×2 + hunter + random），3 个 worker，40 场 | 3.8 场/秒 |

「每秒一局」的目标，在这台机器上用最重的示例 bot 也能达到。

**还要更快：`--act-every k`**（见第 10 节）。下面是 `ricochet` 镜像对战，同样 24 个种子、`--swap --no-time-limit`、3 个 worker：

| k | 每秒模拟 tick 数 | 场/秒 | 相对 k = 1 |
|---|---|---|---|
| 1（默认） | 13328 | 3.92 | 1× |
| 2 | 32052 | 4.98 | 2.4× |
| 3 | 52936 | 5.62 | 4.0× |

比较速度要看「每秒模拟 tick 数」，因为 k 不同时比赛的长短也不同。

**为什么不用 Rust 重写引擎**：Rust 工具链已经装好了（`rustc 1.100.0`），但实测之后决定不用：

1. **瓶颈在 bot**。`ricochet` 镜像对战中，每个 tick 两个 bot 一共花约 0.2ms，引擎只占约 0.01ms，**只有 5% 左右**。就算 Rust 引擎快到零耗时，整体也只能快 5%。bot 越复杂，这个比例越小（参加评测的 bot 通常比示例 bot 复杂得多）。
2. **bot 是 JS 写的**。Rust 引擎每个 tick 都要跨语言把 view 传给 JS，这个开销大概率比引擎本身还大。
3. **浏览器必须用同一份引擎**。用 Rust 的话，要么编译成 wasm（违反「无构建链」），要么维护两份实现，而让两份实现的浮点运算逐位一致非常困难。
4. 真正能提速的是**多核并行**：`batch.mjs` 已经做了，速度和核数成正比。如果需要更高吞吐，加 CPU 核数比换语言有效得多。

---

## 14. 集成到你们的平台

引擎 API（`engine/engine.js`，也可以从 `engine/index.js` 导入）：

```js
import { createMatch, step, getView, hashState, sanitizeAction, RULES, RULES_VERSION } from './engine/engine.js';

const state = createMatch({ seed: 42, players: 2, rounds: 7 }); // 纯 JSON 对象
while (!state.over) {
  const actions = [botA.act(getView(state, 0), 0), botB.act(getView(state, 1), 1)];
  const events = step(state, actions);     // 原地修改 state，返回本 tick 的事件
}
console.log(state.scores, state.winner, hashState(state));
```

- `createMatch(config)`：`config = { seed, players, rounds }`，seed 可以是数字或字符串。
- `step(state, actions)`：`actions[i]` 可以是动作对象或位掩码，会自动清洗。返回事件数组（同时存入 `state.events`）。
- `getView(state, seat)`：生成 bot 的 view。
- `hashState(state)`：64 位状态哈希（16 位十六进制字符串）。
- state 可以随时 `JSON.stringify` 存下来，再 `JSON.parse` 恢复后继续跑。

比赛驱动（`runner/runner.js`，Node 和浏览器通用）：

```js
import { MatchRunner, runMatch, replayMatch } from './runner/runner.js';

// 一次跑完
const { result, replay } = runMatch({ config, bots: [{ name, bot: { act, reset } }, ...] });

// 逐 tick 驱动（例如混合人类玩家或网络玩家）
const r = new MatchRunner({ config, seats: [{ kind: 'bot', name, bot }, { kind: 'external', name: 'human' }] });
r.stepOnce([undefined, humanAction]);   // external 席位的动作从这里传入；返回本 tick 的事件（含 botTimeout 等）
r.result(); r.replay();

// 可选参数：limits（时限，见第 9 节）、record（是否记录回放）、checkpointEvery、actEvery（见第 10 节）
runMatch({ config, bots, limits: { enforce: false }, record: false, actEvery: 2 });

// 校验回放
replayMatch(replayJson);   // → { ok, reason, state, finalHash }
```

Node 下加载 bot 文件：`runner/node-loader.mjs` 的 `loadBot(file, seat)`；隔离模式：`runner/isolated.mjs` 的 `loadIsolatedBots(files, seed, { hardMs })`。

**修改规则时**：改了 `rules.js` 或任何模拟代码，请递增 `RULES_VERSION`。回放会记录版本号，版本不一致时拒绝重放，避免旧回放被新规则悄悄算出另一个结果。

---

## 15. 示例 bot

| bot | 风格 | 平均耗时 | 实测强度 |
|---|---|---|---|
| `random` | 随机保持一个动作 5–35 tick，每 tick 有 8% 概率开火 | 0.01ms | 最弱，主要用来做下限基准和模糊测试 |
| `hunter` | 沿迷宫最短路冲向最近的敌人；有直线或一次反弹的射击机会就开火；开火前检查子弹会不会弹回来打到自己（近距离必中时跳过）；每个动作都先过一遍躲避检查；顺路捡道具；卡住时随机方向脱困 | 0.03–0.05ms | 对 `random` 100 战全胜 |
| `ricochet` | 在当前朝向 ±8 次转向内、只扫描原地转向能精确到达的角度，模拟最多 4 次反弹的弹道，打得中敌人且不会先打中自己才开火；预判敌人走位；用 9 种动作×18 tick 的推演来躲子弹；和敌人保持约 2 格距离；会用破片弹、导弹和地雷；子弹打光时不瞄准，继续走位和躲避 | 0.08–0.1ms | 对 `hunter` 100 战 99 胜 1 平 |

三个 bot 构成一个强度阶梯（random < hunter < ricochet），可以用来校准新 bot 的水平。它们的代码都有注释，可以作为写 bot 的起点。

---

## 16. 设计决策和理由

规则里不确定的地方，下面列出我的选择和理由：

| 决策 | 理由 |
|---|---|
| 50 tick/秒，连续碰撞检测 | 碰撞检测是连续的，子弹不会因为 tick 粗而穿墙，所以不需要更高的 tick 率；tick 率越低，bot 调用次数越少，整体越快 |
| 2 人局用 180° 对称地图 | 原版地图是完全随机的，席位之间会有运气差；对称地图消除了这一点，同时保留了迷宫的观感 |
| 固定回合数，而不是「先到 N 分」 | 每场比赛长度可预测，方便批量生成数据；双方打满同样多的回合 |
| 回合 60 秒超时判平 | 防止两个保守的 bot 永远躲着不打，所有比赛一定会结束 |
| 3 秒收尾期 | 还原原版的经典场面：「赢了但被自己的子弹打死」 |
| 子弹从车身中心出发 | 堵住原版贴墙射击能穿墙的漏洞（这类漏洞会被 bot 利用，有损公平） |
| 刚射出的子弹离开车身前不伤自己 | 否则贴着墙开火会瞬间自杀；离开车身后正常判定，自杀仍然是重要的游戏元素。保护范围外扩一个坦克步长：1.0.0 里边前进边开火会撞上自己刚出膛的子弹（坦克先动、子弹后动），实测占 hunter 自爆的七成 |
| 普通子弹最多反弹 6 次 | 1.0.0 里约 8% 的子弹飞行时间耗在两堵墙之间来回弹；1.0.0 里 7 次以上反弹的击杀约占普通子弹击杀的一成，多是长时间乱弹碰巧撞上；加上限后三组对阵（各 16 局）的胜负与 1.0.0 完全一致（都是强者 16 : 0），画面干净得多 |
| 激光是瞬间判定 | 简单、确定，而且有观赏性（反弹折线） |
| 导弹按迷宫路径追踪最近的坦克，前 3 秒不追发射者 | 还原原版「导弹可能反过来追你」的玩法，同时给发射者一个逃跑窗口 |
| 地雷对所有人可见 | 这是完全信息游戏：bot 能看到一切，观众也能看到一切 |
| 不做子弹之间的碰撞 | 与原版一致，也让弹道更容易预测 |
| 坦克之间有碰撞 | 防止两辆坦克重叠在一起，那样画面没法看；碰撞时两边各推一半，保证对称 |
| 整数角度（4096 等分） | 跨引擎确定性，以及反射计算精确（反射只是整数运算） |
| bot 的 `Math.random` 用种子替换 | 让带随机性的 bot 也能复现 |
| 时间上限 50ms，超时作废这一步 | 宽松到正常 bot 不会碰到，严格到能拦住失控的 bot；作废这一步而不是判负，因为对偶发的超时更宽容 |
| 3 人局不对称 | 不存在合适的网格对称；做了尽力而为的分散出生点，并在文档里说明 |

---

## 17. 已知限制

- **超时判定依赖真实时间**（见第 9 节），在负载很高的机器上可能出现偶发超时。需要绝对可复现时，请用 `--no-time-limit`。
- **进程内模式防不住死循环**，跑不可信的 bot 请用 `--isolate`。浏览器端没有隔离模式（浏览器里 bot 和页面在同一个线程）。
- bot 能用 `globalThis` 等手段干扰同一进程里的其他东西（比如改写 `Array.prototype`）。在进程内模式下这无法防住，正式比赛请用 `--isolate`，每个 bot 有自己的线程和全局环境。
- 3 人局只能做到近似公平。

---

## 18. selftest 输出

下面是在交付环境（4 核虚拟机，Windows 10，Node v24.21.0）上运行 `node selftest.mjs` 的完整输出：

```
PASS  deterministic trig tables & atan2  — max atan2 error 8.9e-16  (13 ms)
PASS  same seed + same bots twice => byte-identical replay & result (2p/3p/4p)  — 2p 896 ticks 03dd7e5a9e0a8438, 3p 751 ticks 419339542b363906, 4p 1210 ticks c476c1df830c2925  (1085 ms)
PASS  different seeds => different matches  (147 ms)
PASS  state is plain JSON: a JSON-cloned state continues identically  — hash cd23a512a4535000 after 165 ticks  (2 ms)
PASS  replay re-simulation reproduces every checkpoint and the final state  — 1610 ticks, 64 checkpoints, replay 7.0 KB  (217 ms)
PASS  isolated (worker) bots behave exactly like in-process bots  (301 ms)
PASS  bullet reflects off a vertical wall: angle mirrored, speed kept  (1 ms)
PASS  bullet into a concave corner at 45 deg comes straight back  (1 ms)
PASS  no tunnelling: shots never end a tick inside a wall or across a walled edge (fuzz)  — 480000 shot-ticks checked, 98294 bounces  (450 ms)
PASS  tanks never penetrate walls or each other (random driving fuzz)  — 108000 tank-ticks checked  (199 ms)
PASS  hit detection: head-on shot hits at the predicted tick; near-miss misses, near-hit hits  — impact tick 47  (1 ms)
PASS  fast shots cannot skip through a tank between ticks  (0 ms)
PASS  own bullet: no instant self-kill when firing, but a ricochet can kill its owner  (0 ms)
PASS  gun limits: max 5 live bullets, cooldown between shots  (1 ms)
PASS  every weapon works: gatling burst, laser kill, frag split, homing missile, mine  (2 ms)
PASS  power-up crates spawn symmetrically and can be picked up  (1 ms)
PASS  mazes: connected, symmetric for 2p (180 deg) and 4p (90 deg), fair spawns  — 300 mazes  (346 ms)
PASS  bad actions are clamped, never crash  (5 ms)
PASS  example bots: round robin incl. seat swaps and 3p/4p, no errors, all terminate  — 27 matches, 33710 ticks in 2.7 s; wins {"hunter":8,"ricochet":19}, draws 0  (2671 ms)
PASS  runner survives broken bots: throws, garbage, slow, missing reset  — thrower disabled after 21 errors, slow bot 2 timeouts  (366 ms)
PASS  --act-every k: bots asked every k-th tick, moves held, fire never repeated, replay exact  — bot calls x0.39 of k = 1 (per tick played: 0.27), 485 held ticks checked  (183 ms)
PASS  --isolate mode kills an infinite loop and the match still finishes  — finished in 315 ms  (405 ms)
PASS  CLI: match.mjs (replay + --verify + --isolate) and batch.mjs end to end  (1030 ms)
PASS  each seat gets an isolated module instance (same file twice)  (1 ms)
PASS  performance (informational)  — engine+views 136553 ticks/s on one core (= 2731x real time)  (1500 ms)

27/27 passed  (rules maze-tanks-1.1.0)   # 1.1.0 新增：反弹上限、收尾补帧两项
```
