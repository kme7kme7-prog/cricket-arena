# 09 · 多游戏平台：设计决定

日期：2026-11-23
背景：用户说「这个项目想要呈现一个类似于个人测评的感觉，肯定不能只测一个将军棋，
这个坦克大战也要能测，并且要能分开测」。

这条改变了项目定位：**从「将军棋评测平台」变成「多游戏 AI 评测平台」**。

---

## 一、定位

### 之前

> 蛐蛐场 · 让 AI 写对战脚本，互相打，看得懂谁强。

单一游戏，三个规则变体。

### 之后

> 一个统一的地方，看同一个 AI 在不同游戏里表现如何。
> 每个游戏独立排名，也看总分。

「个人测评的感觉」是关键：**你关心的不是「哪个模型下棋最强」，
而是「我用的这个模型，在几个不同类型的游戏上分别什么水平」。**

这比单游戏更有意义，因为：

| 单游戏 | 多游戏 |
|---|---|
| 只测一种能力（空间+资源调度） | 测多种：将军棋考资源与扩张，坦克考实时与弹道 |
| 一个模型可以专精一种 | 能看出泛化能力 |
| 排名是「谁最强」 | 排名是「谁最全面」 |

### 三个游戏，三种压力

| 游戏 | 考什么 | 决策节奏 |
|---|---|---|
| 将军棋（蛐蛐场） | 棋盘推演、资源积累、领地扩张 | 回合制，每回合一次 |
| 坦克大战 | 实时、弹道预判、走位、局部对抗 | 600 tick，每 tick 一次 |
| （第三个待定） | | |

这两个已经足够不同：一个是慢节奏全局规划，一个是快节奏局部反应。
**同一个 AI 在这两个上表现差异会很大**，这正是价值所在。

---

## 二、架构：游戏是一等公民

### 现在的问题

`tools/arena.cjs` 里的引擎注册表是平铺的：

```js
const ENGINE = {
  standard: { label: '双人原版', rules: '...', factory: ... },
  supply:   { label: '双人断粮', rules: '...', factory: ... },
};
```

三个模式平级，没有「游戏」这个概念。加坦克会变成：

```js
tank: { ... },   // 它和 standard 平级，但语义完全不同
```

这是错的：坦克和将军棋是**不同的游戏**，不是同一个游戏的不同规则。

### 改成两级

```
games/generals/          将军棋
  game.json              游戏元信息：名称、简介、调度器路径
  engine/                冻结核心（保持现有位置不动）
  modes.json             模式列表：standard / supply / ffa
games/tanks/             坦克大战
  game.json
  engine/                从老项目搬，保持原样
  modes.json             单个模式：brawl
```

后端变成：

```js
const GAMES = loadGames();   // 扫 games/*/game.json

// 路由带游戏前缀
GET  /api/games                         所有游戏及各自模式
GET  /api/:game/:mode/state             某游戏某模式的榜单
POST /api/:game/:mode/match             现场打一局
GET  /api/:game/:mode/replay?id=        回放
```

**每个游戏自带调度器和计分方式。** 这是关键：
将军棋是两人/四人回合制，用 Elo 或 OpenSkill；
坦克是四人同时实时，只能用 OpenSkill（因为每场四人同时排名）。

### 兼容层

现有端点不能废掉（前端和 worker 都在用），所以：

```
/api/elo      →  /api/generals/standard/state   （别名，保留）
/api/ffa      →  /api/generals/ffa/state
/api/ffa/replay → /api/generals/ffa/replay
/api/tanks/*  →  新增
```

新代码走新路径，老端点保留为别名，不破坏现有页面。

---

## 三、bot 接口抽象

两套接口必须都能跑。不要试图统一成一个（那样要改所有已交的稿）。

### 适配器模式

```js
// games/generals/adapter.cjs
exports.entry = 'act';           // module.exports.act(obs)
exports.observation = (core, state, seat) => core.observe(state, seat);
exports.action = (raw) => [0, raw[0], raw[1], raw[2], raw[3] ? 1 : 0];
exports.frame = (core, state) => core.frame(state);

// games/tanks/adapter.cjs
exports.entry = 'decide';        // 裸函数 decide(state)
exports.observation = (state, seat) => buildBrawlPlayerState(state, seat);
exports.action = (raw) => ({move: raw.move, fire: raw.fire});
exports.frame = (state) => snapshotBrawl(state);
```

后端只认适配器，不认具体游戏。加新游戏 = 写一个适配器 + 一个引擎，不动 `arena.cjs` 主干。

### 接口差异实测（已核对）

| | 将军棋 | 坦克 |
|---|---|---|
| 入口 | `module.exports.act(obs)` | 裸 `function decide(state)` |
| 观察 | 二维 `armies[row][col]` / 扁平 Show1 两套 | 一维数组 + `h/w` |
| 动作 | `[row,col,dir,split]`（4 或 5 元素） | `{move:'up'|'down'|..., fire:boolean}` |
| 每回合 | 一次决策 | 每 tick 一次，600 tick |
| 席位 | 2 或 4 | 4 |

**注意**：坦克的 bot 声明裸 `decide` 函数，不是 `module.exports`。
加载器必须两种都能取：

```js
const api = module.exports.act ? module.exports : sandbox;  // 将军棋
const fn = sandbox.decide;                                   // 坦克
```

---

## 四、分开测 vs 总分

用户说「要能分开测」。这有两个含义，都要满足：

### A. 分开看每个游戏的榜

```
/api/generals/standard/state   将军棋原版榜
/api/generals/supply/state     将军棋断粮榜
/api/generals/ffa/state        将军棋四人榜
/api/tanks/brawl/state         坦克榜
```

互不干扰。一个模型在将军棋排第一、坦克排第八，是完全正常的信息。

### B. 总分要谨慎

如果给个「综合分」，会立刻冒出两个问题：

1. **怎么加权？** 将军棋和坦克难度不同，直接平均没有意义。
2. **缺席怎么算？** 只在将军棋参赛的模型，综合分该比两个都参加的高还是低？

**建议：总分只作为「参赛广度 + 各游戏百分位」的展示，不作为排名依据。**

```
GPT-5.6 Sol
  将军棋原版   #1 / 12   2032   ████████░░
  将军棋断粮   #3 / 12   1988   ███████░░░
  坦克大战     #5 / 22    987   ██████░░░░
  ────────────────────────────────
  参赛广度 3/3 · 三游戏百分位均值 78%
```

这样观众看到的是**能力画像**，不是又一个需要打分的数字。
如果有人要排名，就按「至少参加 N 个游戏」筛选后，再按百分位均值排。

---

## 五、落地顺序

不一次做全，风险太大。

### 第一阶段：把坦克搬进来，先能跑

1. 复制坦克引擎到 `games/tanks/engine/`（**保持原样，逐字节**）
2. 写 `games/tanks/adapter.cjs`
3. `arena.cjs` 加游戏前缀路由
4. 能 `POST /api/tanks/brawl/match` 打出一局，能在页面上看回放

**不做**：不接榜单、不做总分、不改老页面。

### 第二阶段：天梯

5. 用 OpenSkill（老项目已验证）给坦克算分
6. `/api/tanks/brawl/state` 返回榜单
7. 老项目的天梯 UI 直接接这个端点

### 第三阶段：统一入口

8. 首页变成「选游戏」
9. 每个游戏有独立榜单页
10. 能力画像（不做综合排名）

---

## 六、性能决定（基于 _verify/08）

坦克一场 12 秒，其中引擎 2 ms。**不能就这么上线。**

必须做的一条：**可信 bot 走 V8，只有外部投稿走 QuickJS。**

```js
// 陪练、已登记的参赛稿 → V8（快 49 倍）
// 外部投稿 → QuickJS（隔离，慢但安全）
```

这样 12 秒会降到约 0.3 秒（引擎 2 ms + bot 在 V8 里约 250 ms）。

第二条（可选）：降低决策频率。每 2 tick 决策一次 → 再减半。
**必须先测对局质量的影响**，不能假设。

---

## 七、还没决定的事

1. **第三个游戏是什么？** 用户说「肯定不能只测一个将军棋」，两个游戏够不够？
2. **坦克的三个规则变体要不要？** 老项目只有一种 brawl。
3. **整体视觉怎么组织？** 现在四个页面是平铺的（观赛室/天梯/拓扑榜/四人混战），
   加坦克后变五个。是继续平铺，还是改成「游戏选择 → 模式」两级？
4. **`show1-tank-剥离包.zip` 里的 React 部分要吗？** 它依赖主站 Vite 体系。
   蛐蛐场是纯原生，建议不要。
