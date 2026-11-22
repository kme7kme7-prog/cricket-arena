# 蛐蛐场（cricket-arena）项目交接说明

最后更新：2026-11-23
本文件写给**接手这个工作区的 agent**。先完整读完，再动手。

---

## 0. 一句话现状

这是一套「让 AI 设计对战算法并自动评测」的平台（Generals.io 风格的对战引擎 + 训练/评测流水线 + 观战前端）。
2026-11-21 21:38，原工作区 `D:/Workspace/cricket-arena` 被本会话之外的进程整体清空。
现在这份是**抢救后的残存**：训练流水线和四人评测核心完好，前端和文档大面积缺失。
**你的任务是把它恢复到当时的状态。**

---

## 1. 这个项目是什么

三层结构：

```
引擎层      engine/          对战规则内核，纯 Node，无外部依赖
训练层      training/        「作者工作区」：AI 写 bot → 评测 → 提交
展示层      web/             观战前端（主页 / 天梯 / 四人 / 经典版）
```

核心概念：
- **多人对战**：双人（duel，standard/supply 两种规则）、四人（ffa）
- **作者工作区**：每个参赛作品是一个 `entries/<name>/` 目录，含 `bot.js`、`strategy.md`、`candidates/`、`evaluations/`
- **评测**：challenge（练习/挑战）、holdout（留出，防过拟合）、practice
- **定稿核心**：规则内核必须逐字节一致，**绝不能自造规则**

---

## 2. 目录现状

### 2.1 完好的部分（不要动）

| 路径 | 状态 |
|---|---|
| `training/authoring-v3/ffa/workspace/` | ✅ 四人作者工作区，自检通过 |
| `training/authoring-v3/duel/` | ✅ 双人模块 |
| `training/authoring-v3/common/` | ✅ 共用库 |
| `tools/build_authoring_v3_duel.py` | ✅ |
| `tools/verify_authoring_v3_duel.py` | ✅ |
| `web/classic/web/`（7 个文件） | ✅ 原样恢复，见 §4 |

**四人核心校验（重要基线）：**

```
training/authoring-v3/ffa/workspace/engine/engine/core-runtime.js
sha256 = 1b5d7debef3ce563430655a76bd62cad4211bf9b7d1d6cd7575e9a615d3a8e0f
```

自检命令：
```bash
cd training/authoring-v3/ffa/workspace && node tools/check-workspace.mjs
# 期望：PASS workspace integrity
#       rules cricket-arena/ffa-standard-1.0.0 · core 1b5d7deb…
#       files 51 · opponents 6
```

### 2.2 缺失的部分（需重建）

**前端**（最急，见 `_rebuild/frontend/`）：

| 文件 | 原大小 | 说明 |
|---|---:|---|
| `web/index.html` | 8,661 | 主页 |
| `web/app.js` | 33,932 | 主页主逻辑 |
| `web/style.css` | 5,496 | 主页样式 |
| `web/show1-board.js` | 7,333 | 棋盘绘制 |
| `web/watch-events.js` | 2,131 | 观战事件流 |
| `web/ladder/style.css` | 28,794 | 天梯样式 |
| `web/ladder/ui.js` | 10,778 | 天梯逻辑 |
| `web/ladder/index.html` | 3,995 | 天梯页 |
| `web/ffa/index.html` | 2,285 | 四人页 |
| `web/ffa/ui.js` | 4,115 | 四人逻辑 |
| `web/ffa/style.css` | 1,737 | 四人样式 |
| `web/classic/index.html` | 7,269 | 经典版主页 |
| `web/classic/roster.json` | 5,955 | 阵容清单 |
| `web/classic/bots/*` | 3–12K × 12 | 陪练 bot |
| `web/classic/engine/*` | 9 个文件 | 浏览器端引擎 |

**文档**：
- `README.md`、`AGENTS.md`、`PROJECT_BRIEF.md`
- `docs/` 整个目录（原有 24 个文件，含 `handoff.md` 47KB、`engine-survey.md` 27KB、
  `auto-league.md`、`bulk-matches.md`、`elo-ladder.md`、`show1-arena.md`、`show1-reuse.md`、
  `training-core.md`、`local-arena.md`、`supply-rule.md`、`map-generation.md` 等）

**其他**：
- `third_party/generals-bots`（上游引擎依赖）
- `rust-engine/`
- `starter/`、`starter-standard/`（参赛起始包，但 `_kits/` 里有 ZIP）
- `examples/`
- `tools/` 里大部分 Python 工具（`league.py`、`elo_ladder.py`、`arena_local.py`、
  `build_starters.py`、`submissions.py`、`bulk_*.py/js`）—— `_kits/recovered-sources/` 里有部分残片

**不可恢复**：`artifacts/` 里的历届赛季数据（10,080 局、6,144 局留出）。
不要伪造，只能标注为不可恢复。

---

## 3. 包内其他目录

| 目录 | 内容 |
|---|---|
| `_rebuild/frontend/` | **前端重建素材包，先读它的 README.md 和 STATUS.md** |
| `_kits/` | 三份已发布 ZIP（`starter*.zip`，SHA 可验证）+ 四人引擎 kit + 双人核心 + 找回的源码残片 |
| `_kits/recovered-sources/` | `arena_local.py`、`submissions.py`、`bulk_matches.js`、`bulk_maps.py`、`bulk_replay.js`、`supply_engine.py`、`bulk_worker.js`、`bulk_backend.cjs` |
| `_INCIDENT-20261121.md` | 删库事件取证记录（谁做了什么、哪些还活着、恢复原则） |
| `CHECKSUMS.txt` | 全包 SHA-256（346 条） |

### 关于 smoke 评测产物

原来的 `training/authoring-v3/ffa/workspace/entries/smoke/`（2 MB，98 个文件）
已从主包移出，单独放在同目录的 **`smoke-run-evidence.zip`**。

原因：它的哈希目录名有 64 字符，嵌套四层后路径达 184 字符，
用 Windows 自带解压器会报「路径太长 / 0x80010135」。

如果你想看当时那次自检的完整证据链（freeze 记录、每局 seed、回放），
把那个 ZIP 解到 `training/authoring-v3/ffa/workspace/entries/` 下即可。
**不解也不影响任何功能**——`check-workspace.mjs` 的 `files 51` 基线不含它。

### 解压注意

主包最长路径 118 字符，正常解压不会触发 Windows 的 260 上限。
如果仍然报错，用 7-Zip 或 `Expand-Archive` 代替资源管理器自带解压。

### 三份发布 ZIP 的 SHA-256（用于确认核心未被篡改）

```
c83a644c3adcf2a967638a195c355423465aa6da994e5753feefe7d9594cf0f2  starter-standard.zip
090719ec912a33e7530f50e13d27ce3300dd589ee4badc7bf29b86924b327540  starter.zip
c3221dd68457cac0e84f14676815e9c01af2603960b1314e6d9226b35159db3b  starter-ffa.zip
```

---

## 4. 已原样恢复的前端文件

`web/classic/web/` 下这 7 个是**真实原始字节**（不是重建），从
`~/.codex/worktrees/generals-release/Show1/public/generals/web` 复制而来：

| 文件 | 大小 | SHA-256 前 16 位 |
|---|---:|---|
| `app.js` | 26,605 | `2a1bc2902c65b9d7` |
| `style.css` | 20,893 | `d7fb30b678d05bfb` |
| `tutorial.js` | 13,534 | `174051b3d991deff` |
| `lessons.js` | 9,675 | `3efbb820f2c52697` |
| `render.js` | 8,065 | `48052e1c0c8c2b81` |
| `tutorial.css` | 6,473 | `d17032bc57fe570c` |
| `lesson-motion.js` | 3,002 | `5c90a73b616e6f51` |

**注意**：这是 2026-10-14 / 10-16 的版本。cricket-arena 在 11-18 之后还有增量修改，
所以它们是「高度接近的基底」，不是删库前最后一刻的字节。

重建前端**一定先读** `_rebuild/frontend/README.md`，里面有：
- 哪些能直接拷贝、哪些必须重建
- 风格变量体系（米黄纸张 + 墨绿 + 赭红）
- 类名清单和页面结构
- 一份 6,063 字节的 `index.html` 上半部原文（`02_CONVERSATION_EVIDENCE/04_.../BODY__index_html_upper.html`）

---

## 5. 建议的恢复顺序

按「先能跑，再补全，最后美化」：

### 第 1 步：确认基线
```bash
cd training/authoring-v3/ffa/workspace && node tools/check-workspace.mjs
```
必须 PASS 且核心为 `1b5d7deb…`。不 PASS 就先停下排查，不要在坏基线上继续。

### 第 2 步：补回参赛起始包
把 `_kits/starter*.zip` 解到项目根，这三个是已发布产物，SHA 见 §3。

### 第 3 步：前端骨架
1. 先复制 `_rebuild/frontend/01_KNOWN_GOOD_RESTORED/*` 到 `web/classic/web/`（已完成，核对即可）
2. 用 `BODY__index_html_upper.html` 作基底补完 `web/index.html`
   （缺 footer 和联赛区段）
3. 补 `web/style.css`：可参考 `BODY__style.css`（11-19 23:33 的全文）
4. `web/app.js`：以 `classic/web/app.js`（26,605）为基底，参考
   `02_CONVERSATION_EVIDENCE/01–03` 里的 Replace 补丁
5. `show1-board.js` / `watch-events.js`：无素材，按职责重写
   - `show1-board.js` 负责 canvas 棋盘绘制（地形、兵力数字、动画）
   - `watch-events.js` 负责观战事件流（`.event-log`、`#moments`）
6. `ladder/` 和 `ffa/` 两个子站：素材最少，靠风格一致性重建

### 第 4 步：补文档
`docs/` 下每个 md 的**标题和意图**可以从下面这份清单恢复（原文件已丢失，内容需重写）：

```
handoff.md            项目交接（47KB，最重要的历史记录）
engine-survey.md      引擎调研（27KB）
auto-league.md        自动联赛
bulk-matches.md       批量对局
elo-ladder.md         天梯算法
elo-official-ab.md    ELO 官方 A/B
elo-topology.md       ELO 拓扑
ffa-candidate.md      四人候选
ffa-publication.md    四人发布
league.md             联赛
local-arena.md        本地竞技场
local-match.md        本地对局
local-training.md     本地训练
map-generation.md     地图生成
platform-performance.md  平台性能
rust-backend.md       Rust 后端
show1-arena.md        Show1 竞技场
show1-reuse.md        Show1 复用（前端来源就是这个）
strategy-compare.md   策略对比
supply-qa.md          断粮规则 QA
supply-rule.md        断粮规则
training-core.md      训练核心
training-perf.md      训练性能
authoring-workspace-v3.md  作者工作区 v3
```

### 第 5 步：补齐工具
`tools/` 下 `_kits/recovered-sources/` 有 8 个残片，其余需重写。

---

## 6. 硬性约束（违反就是事故）

1. **不要改定稿核心**。`core-runtime.js` 的 SHA 必须保持 `1b5d7deb…`。
   如果重建会导致核心变化，停下来报告，不要自己决定。
2. **不要伪造历史数据**。丢失的赛季数据、回放、战绩一律标为不可恢复。
3. **不要凭想象设计前端**。风格锚点是 `style.css` 的 CSS 变量，抄它。
4. **写文件用项目内的工具，不要用 `rmdir /s /q` 之类递归删除**。
   原项目就是被一次外部递归清空毁掉的。
5. **改动要提交 git**。这份目录已有 `.git`，历史里有一条
   `recover: surviving tree after external wipe` 的提交，保留它。

---

## 7. 环境

- Node **22+**（当前 v24.22.1，通过）
- Python 3.11.9
- 引擎层零外部依赖，纯 Node
- 前端是原生 HTML/CSS/JS，无构建步骤，无框架

---

## 8. 验证清单

做完后至少确认：

```bash
# 1. 四人工作区自检
cd training/authoring-v3/ffa/workspace && node tools/check-workspace.mjs

# 2. 核心 SHA
sha256sum training/authoring-v3/ffa/workspace/engine/engine/core-runtime.js
# 期望 1b5d7debef3ce563430655a76bd62cad4211bf9b7d1d6cd7575e9a615d3a8e0f

# 3. 前端语法
cd web/classic/web && for f in *.js; do node --check "$f"; done

# 4. 前端能起
#    用任意静态服务器指向 web/ 目录，打开 /、/ladder/、/ffa/、/classic/
```

---

## 9. 遇到不确定时

- 前端重建细节 → `_rebuild/frontend/README.md` + `STATUS.md`
- 删库事件经过 → `_INCIDENT-20261121.md`
- 三份发布包是否被篡改 → 比对 §3 的 SHA
- 核心是否还是定稿 → 比对 `1b5d7deb…`

**最重要的一条**：宁可少做一个页面，也不要把核心改坏。
