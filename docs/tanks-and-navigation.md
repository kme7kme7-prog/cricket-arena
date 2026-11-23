# 坦克大战接入与两级导航

日期：2026-11-24
范围：把上一代项目的四人坦克引擎接进蛐蛐场，并把站点从「四个页面平铺」
改成「首页选游戏 → 游戏里选模式」两级。

---

## 一、接了什么东西

### 引擎（`games/tanks/engine/core/`）

从 `C:/proj/_old-show1/app/tanks/engine/core/` 逐字节复制，**没有改过任何一行**：

```
brawl.js  brawl-maps.js  constants.js  judge.js  maps.js
prng.js   radar.js       showcase.js   sim.js    stage.js
```

`stage.js` 是上一代项目自己新增的、用来支持可选地图与出生点的文件，
不在登记哈希里。`brawl.js` 依赖它，所以必须一起搬。

### 哈希核对（实测，不是转抄）

| 文件 | 状态 |
|---|---|
| `brawl-maps.js` `constants.js` `judge.js` `maps.js` `prng.js` `radar.js` `showcase.js` `sim.js` | 与上一代 `provenance.json` 登记一致（8 份） |
| `brawl.js` | **不符**。实测 `3547ccdc76e8ae71…`，登记 `430939e50d8e6fef…` |
| `stage.js` | **从未登记**（上一代新增文件） |
| `runner/brawl-replay.js` | **不符**，且**没有搬**（它依赖上一代浏览器观赛 UI，蛐蛐场用自己的渲染器） |
| `ui/brawl-audio.js` | 登记一致，与本次无关，未搬 |
| 22 份 bot | **全部一致**（实测逐份核对） |

**不符的处理方式**：不假装是原件。`games/tanks/provenance.json` 里每一份都写了
实测 `sha256`，不符的那些额外写 `registeredSha256` 和 `why`。页面的参赛指南里
直接读这份文件，把「哪几份改过、为什么」显示出来。

不符的原因是**上一代项目自己在登记之后改了 `brawl.js`**：它 import 了
`./stage.js`，加了可选地图与出生点支持（第 7/33/34/161/163/191 行）。
这是改过的版本，不是登记原件。蛐蛐场接的就是这个改过的版本。

### bot（`games/tanks/bots/`）

22 份，逐字节复制。`games/tanks/roster.json` 的哈希是**对复制后的文件实测**的，
不是抄 provenance——抄登记值会掩盖「复制时拷错了」这类错误。
`build-roster.cjs` 负责重新生成，不符时会写 `registeredSha256`。

### 引擎版本

`BRAWL_VERSION = '2.6.0'`，规则串 `cricket-arena/tanks-brawl-2.6.0`，
600 拍、四人、26×26、交叉节点排。

---

## 二、性能：慢的从来不是引擎

### 实测四段

| 测量项 | 数值 |
|---|---:|
| 引擎单独跑完一整场（4 个空 bot，600 拍） | **6.7 ms** |
| 一局完整四人局（4 个真 bot，450–600 拍） | **670 ms**（安静机器）～950 ms（有并发时） |
| 单个 worker 往返 + 决策 | 0.246 ms |
| `structuredClone(视野)` | 0.117 ms |

拆开一局 401 拍的耗时：

```
视野构建     16 ms   (0.04 ms/拍)
克隆 + 决策 983 ms   (2.45 ms/拍)   ← 99% 在这里
stepBrawl    29 ms   (0.07 ms/拍)
snapshot      3 ms   (0.01 ms/拍)
```

**引擎占 0.07 ms/拍。** 剩下的全是 bot 自己的搜索逻辑，这是应该的——bot 的计算
本来就该是主体。

### 关键发现：`vm.runInContext` 是当时最贵的一行

第一版用 `vm.createContext` + `vm.runInContext` 把 bot 装进沙箱。实测：

| 加载方式 | `tank26` | `harrier` | `vector` | `viper-longcat` |
|---|---:|---:|---:|---:|
| `vm.runInContext` | 1.130 ms | 3.042 ms | 1.886 ms | 1.615 ms |
| `new Function` | 0.127 ms | 0.196 ms | 0.281 ms | 0.110 ms |
| **倍数** | 8.9× | 15.5× | 6.7× | 14.7× |

`vm` 把代码编译进一个**独立的 V8 context**，跨 context 调用拿不到同一份优化
缓存，JIT 基本失效。一局 2400 次决策，这就是 **4,607 ms 对 731 ms** 的差别。

改成 `new Function` 之后：

- 第一场实测：4,607 ms → **731 ms**
- 现在安静机器上：**670 ms / 500 拍**

**决策结果完全一致**：同一批 200 个状态、6 份 bot、两种加载器，1200 次决策
逐字节相同（0 差异）。所以这不是「换了算法换来了速度」，只是换掉了 JIT 的障碍。

### 护栏一条都没少

| 护栏 | 值 | 实现位置 |
|---|---|---|
| 每次决策硬超时 | 2,000 ms | `SeatRunner.ask()` 里的 `setTimeout` → `kill()` |
| 单局上限 | 60,000 ms | `playBrawl` 循环内 |
| 内存上限 | 200 MB | `new Worker(..., {resourceLimits})` |
| 线程回收 | 一定执行 | `finally` 里四个 runner 全部 `kill()` |
| 源码校验 | SHA-256 | `loadTankRoster()`，不符的不执行 |
| 连续失败判负 | 5 次 | `MAX_FAULTS` |

用户明确要求「全部标记为可信、速度优先、不分级」，所以没有回退到 QuickJS 的
路径。这里要说清楚代价：**`new Function` 不是安全边界**。它把 `require` /
`process` / `globalThis` / `fetch` / `setTimeout` 等影射成参数（调用时传
`undefined`），但 sloppy 模式下用 `this` 拿到全局仍然绕得过去。真正的护栏是
「只跑登记过的 bot」+「超时 kill 整条线程」这两层。

### 为什么之前测出 12 秒

`_verify/08-tank-performance.md` 里量到的是 QuickJS 沙箱：4.26 ms/决策。
那是解释执行，没有 JIT。同一份代码在 V8 里是 0.09 ms。**这不是配置问题，
是沙箱选型问题**——所以 Rust 重写引擎完全没有帮助（引擎只占 0.07 ms/拍）。

---

## 三、接口差异（两套都保留）

| | 将军棋 | 坦克 |
|---|---|---|
| 入口 | `module.exports.act(obs)` | 裸 `function decide(state)` |
| 动作 | `[row,col,dir,split]` | `{move, fire, intent?}` |
| 每局 | 回合制，一次决策 | 600 拍，每拍一次 |
| 席位 | 2 或 4 | 4 |

`games/tanks/adapter.cjs` 是翻译层。它把加载、视野、动作归一、帧生成都收在
一起，主干只认适配器。

**入口必须两种都能取。** 坦克 bot 声明的是裸函数，源码里没有 `module.exports`。
加载器从作用域里取 `decide`；也接受挂到 `module.exports.decide` 的写法，
但找不到就**直接抛错**——否则每一拍都返回 `undefined`，被兜成 `stay`，
最后表现为「四辆车全程站着不动，打满 600 拍平局」，这种故障不声不响。

动作归一：认不出的 `move` 兜成 `stay`，非布尔的 `fire` 兜成 `false`，
同时返回 `ok:false` 让调用方记一次故障。这样「垃圾动作」和「故意等待」分得开。

---

## 四、路由

### 新增

```
GET  /api/games                        所有游戏及各自模式（含局数/人数）
GET  /api/tanks/brawl/state            坦克榜 + 选手库 + 护栏数值
GET  /api/tanks/brawl/matches          对局列表（只有摘要，不含帧）
GET  /api/tanks/brawl/replay?id=       一局回放（完整快照帧）
POST /api/tanks/brawl/match            现场打一局
GET  /api/tanks/brawl/roster           选手名单
GET  /api/tanks/brawl/manifest         引擎来源与哈希
GET  /api/generals/standard/state      将军棋原版榜（别名）
GET  /api/generals/supply/state        将军棋断粮榜（别名）
GET  /api/generals/ffa/state           将军棋四人榜（别名）
```

### 老端点一个都没删

`/api/elo` `/api/ffa` `/api/state` `/api/match` `/api/gallery` 全部照旧。
别名不是重写：`/api/generals/ffa/state` 内部调 `ffa-arena.ffaStandings`，
`/api/generals/standard/state` 内部调同一个 `computeElo`。两个入口永远同源。

### 踩到并修掉的坑

`includes` 做规则串匹配是错的。`'standard'` 是 `'ffa-standard'` 的子串，
所以 `/api/generals/standard/state` 会把四人混战的对局也捞进来，`computeElo`
又把四席记录整条跳过 —— 症状是「6 场已记录，0 位选手」。改成精确匹配
`duel-<mode>-` 之后正常。

同一个坑在 `/api/games` 的 `tally()` 里也出现过一次：用 `cricket-arena` 当
将军棋的特征串，结果把 `cricket-arena/tanks-brawl-...` 也算进了将军棋，
首页显示将军棋 4 场而实际是 0 场。改成 `/(duel|ffa)-/` 之后正常。

---

## 五、前端

### 两级导航

```
/                     首页：选游戏（/portal.html，另一个 worker 做的）
├── /tanks/           坦克：榜单 + 最近一局 + 对局记录 + 参赛指南
└── /generals/        将军棋：选三个变体
      ├── /generals/standard/  → 1v1 原版
      ├── /generals/supply/    → 断粮
      └── /generals/ffa/       → 四人混战
```

`arena.cjs` 的 `serveStatic` 里加了一张 `PAGE_ALIAS` 表，把新路径指到已有的
页面文件。老路径 `/watch/` `/ladder/` `/ffa/` `/classic/` 全部照旧。

### 视觉

- 颜色只用 `web/classic/web/style.css` 的变量，**没有新增任何色值**
- 坦克页的地形色（砖/钢/河/草）是从既有纸墨色域里取的画法，不是界面配色；
  纸面与墨色各一套，切换主题时重画
- 四席标识色沿用 `web/ffa/style.css` 的 `.seat` 序列（赭红/蓝绿/土黄/灰紫），
  两页对同一个席位是同一个颜色
- 衬线标题 `Georgia, 'Songti SC', SimSun, serif`，圆角一律 `3px`，
  分隔线 `1px solid var(--line)`
- 分区编号 `01 / RANKING`、`02 / LAST BATTLE` 沿用 ladder 的体系

### 坦克战场渲染

将军棋一帧是 324 个 cell，坦克一帧是完整快照（地图 + 四车 + 子弹 + 安全区），
所以坦克页自己画，不经过 `show1-board.js`。同一个 `drawBattle()` 既画 416px 的
预览也画 520px 的回放。

---

## 六、验证

```bash
node --check tools/arena.cjs          # OK
node --check tools/games-api.cjs      # OK
for f in web/*.js web/*/*.js; do node --check "$f"; done   # 全部 OK

node _verify/tank-smoke.cjs           # 一局真打，输出耗时/拍数/faults
(cd training/authoring-v3/ffa/workspace && node tools/check-workspace.mjs)
# PASS workspace integrity
# rules cricket-arena/ffa-standard-1.0.0 · core 1b5d7deb…
# files 51 · opponents 6
```

冻结核心 SHA 恒为 `1b5d7debef3ce563430655a76bd62cad4211bf9b7d1d6cd7575e9a615d3a8e0f`，
本次没有动过。

截图：`_verify/shots/`
- `tanks-lead.png` 坦克页（1440px）
- `tanks-replay.png` 回放弹窗（播放到 459 拍）
- `tanks-narrow.png` 窄屏 492px
- `tanks-ink.png` 墨色主题
- `tanks-guide.png` 参赛指南
- `nav-home.png` 首页选游戏
- `nav-generals.png` 将军棋选变体

---

## 七、没做的事

1. **坦克只有一种模式。** 上一代项目只有 brawl，没有做「双人坦克」之类的变体。
   要做就另开一个模式，不动现在这个。
2. **坦克没有投稿入口。** 选手库是 22 份已登记的稿；接收新投稿要另一套隔离
   （不可信代码得回 QuickJS 慢路径），这次没做。
3. **总分/综合排名没做。** `_verify/09-multi-game-design.md` 里说过理由：
   加权没有依据，缺席也没法定义。现在只做「每个游戏独立排名」。
4. **`runner/brawl-replay.js` 没有搬。** 它依赖上一代浏览器 UI，蛐蛐场用自己
   的渲染器。
