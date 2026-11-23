# 老项目（坦克竞技场）可复用的东西

> 来源：`C:/proj/_old-show1/`，由 `show1-tank-剥离包.zip` 解压。
> 274 文件，是 ARENA OF BIAS 整个站点，坦克天梯是蛐蛐场要重建的那个东西的成熟版。

## 一、能直接搬的（按价值排序）

### 1. 天梯 UI — 最高价值

```
tools/tank-ladder/public/index.html   11.9 KB
tools/tank-ladder/public/ui.js        23.0 KB
tools/tank-ladder/public/style.css    28.3 KB
```

**纯原生 ES module，无框架、无构建步骤、自带 `:root` 变量。**

只有两个 import 需要替换，都是坦克专用：

```js
import { createRenderer } from '/render.mjs';                      // 坦克渲染
import { prepareEffects, recentEffects } from '/presentation.mjs'; // 坦克动效
```

蛐蛐场已有 `web/show1-board.js`（`window.CricketBoard = {drawFrame, describeCell, ...}`）可以顶上。

页面结构（保留）：实力榜 / 场边席（实时看） / 我的库 / 计算队列 / 对战记录 / 参赛指南。
编号系统 `01 / RANKING`、`02 / LIVE ARENA` 是这套 UI 的气质所在，别丢。

### 2. 席位轮换算法 — 直接照抄

`auto-scheduler.mjs` 里：

```js
const seed = randomBytes(4).readUInt32LE(), start = randomInt(4);
for (let rotation = 0; rotation < 4; rotation++) {
  const task = { mapId, seed, versions: picked.map(p => p.id),
    seats: Object.fromEntries(SIDES.map((side, i) => [side, (i + rotation + start) % 4])) };
}
```

**同一张图、同一个种子，跑 4 个 rotation，每个 bot 把四个角都坐一遍。**
这是四人局席位公平的正确做法，比我之前想的「24 种排列全跑」实际得多——4 次就能让每人在每个位置各待一次。

### 3. 欠场次优先的配对

```js
entrants.sort((a, b) => a.games - b.games || a.lastAnchor - b.lastAnchor || a.tie - b.tie);
```

先排场次最少的当锚点，再从**不同作者**里按同样规则挑另外三个。
`planned` 表记录本批次内已安排的出场，避免同一批里反复用同一个 bot。

### 4. 计分里的三个细节 — 值得照搬

`store.mjs`：

```js
if (rows.every(fault)) throw Error('四位选手全部运行失败，本场不计分。');
```

```js
const won = replay.winners.includes(row.id), credit = won ? 1 / replay.winners.length : 0;
```

```js
{ before: skill(players[i]), after: skill(updated[i]), delta: skill(updated[i]) - skill(players[i]) }
```

- **全员崩溃 → 本场不计分。** 不把「程序坏了」记成「输了一局」。
- **并列第一 → 平分胜利**（`1 / winners.length`）。
- **记录 before/after/delta**，观赛页能显示涨跌，这是观众最想看的信息之一。

### 5. OpenSkill 而不是 Elo

```js
// rating.mjs
import { rate, ordinal } from 'openskill';
export const skill = r => Math.round(1000 + 40 * ordinal(r));
export function updateRatings(players, ranks) {
  if (players.length !== 4 || ...) throw Error('Invalid four-player ranking');
  return rate(players.map(p => [{ mu: p.mu, sigma: p.sigma }]), { rank: ranks, tau: 0 }).map(r => r[0]);
}
```

初始 `mu=25, sigma=8.33`。**OpenSkill 天然支持多人同时排名**，Elo 本质是两人对战，
四人局用 Elo 只能勉强折算。四人混战应该用这个。

依赖：`openskill@5.0.1`（唯一的评分依赖）。

## 二、做得比我好的地方（要改自己的实现）

### 沙箱：我的是假的，他们的是真的

我是 `node:worker_threads` + `node:vm`。他们的注释直接点明：

```
// Guest code is interpreted inside WASM. No Node objects, callbacks, module
// loader, filesystem, network, or other contestants are exposed to the guest.
// Workers provide crash/whole-match containment, not the security boundary.
```

**`node:vm` 不是安全边界**——它挡不住逃逸。worker 只挡住崩溃和卡死。
如果蛐蛐场只跑自己信任的陪练，这没问题；**一旦接外部投稿，这就成了真问题**。

他们用 `quickjs-emscripten@0.32.0`：
- WASM 里解释执行，guest 拿不到任何 Node 对象
- `setMemoryLimit` + `setMaxStackSize`
- `setInterruptHandler` 做真超时（不是靠杀进程）
- 固定种子 LCG 替换 `Math.random`，**回放可重现**

最后这条尤其重要：我的实现里 bot 可以调 `Math.random()`，同一局重跑结果不同，
回放就不严格可重现。

### 回放体积

他们 `gzipSync(JSON.stringify(replay))` 存进 SQLite。
我的 demo 一局 375 回合是 5.9 MB 明文 JSON。压缩后应该能小一个数量级。

## 三、不搬的

| 东西 | 原因 |
|---|---|
| 坦克引擎 `core/brawl.js`、`stage.js` | 不同游戏 |
| `render.mjs`、`presentation.mjs` | 坦克渲染与弹道动效 |
| React 入口 `app/tank-ladder/entry.tsx` | 蛐蛐场是纯原生，不进 Vite |
| `globals.css`、`theme-tokens.css`（83 KB + 72 KB） | 主站 Tailwind 体系，蛐蛐场用自己的 8 个变量 |
| SQLite（`node:sqlite`） | 蛐蛐场用 JSON 文件够了，别为了优雅引入状态 |

## 四、可参考的真实参赛记录

`docs/games/generals-entries/` 有 5 份蛐蛐场（generals）投稿的完整记录：

```
trial-astra-high/    strategy.md + submission.json
trial-luna6-max/     strategy.md + submission.json
trial-sol56-high/    strategy.md + submission.json
trial-sol61-high/    strategy.md + submission.json
trial-terra56-high/  strategy.md + submission.json
```

这些是真实交过的稿，策略说明能告诉我们参赛者实际怎么想问题。
`docs/games/generals.md` 是规则文档。

## 五、结论

**UI 直接搬，席位轮换和计分细节直接照抄，沙箱和 RNG 的问题要记进待办。**

不能因为老项目成熟就整包照搬——它是坦克，蛐蛐场是将军棋，引擎和渲染完全不同。
但**凡是和「游戏是什么」无关的东西（怎么排对局、怎么保公平、怎么算分、怎么记账、
UI 怎么排），它都做得比现在的蛐蛐场好**，这些应该拿来用。
