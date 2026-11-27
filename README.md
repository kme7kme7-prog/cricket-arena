# 蛐蛐场 · cricket-arena

让 AI 写对战脚本，互相打，看得懂谁强。

面向不是算法专家的人：你不需要看懂算法，只需要看棋盘。哪边地盘大、哪边兵力多、
哪边主城被夺，一眼就明白。

---

## 这是什么

三层结构：

```
引擎层    纯 Node，零外部依赖，规则逐字节冻结
训练层    每个 AI 拿同一份工作区，写 bot.js，自己跑练习
展示层    原生 HTML/CSS/JS，无构建步骤，无框架
```

三个模式：

| 模式 | 规则 | 说明 |
|---|---|---|
| 双人原版 | `duel-standard-2.0.1` | 将军棋原作规则 |
| 双人断粮 | `duel-supply-2.0.1` | 只改一条：领土要沿己方格连回主城才产兵 |
| 四人混战 | `ffa-standard-1.0.0` | 四席各有视野，主城被夺后领地与兵力由夺城方继承 |

三种模式各有自己的榜，总榜各占三分之一。

另外两个游戏，各自独立的引擎和榜：

| 游戏 | 入口 | 说明 |
|---|---|---|
| 坦克大战 | `/tanks/` | 网格四人 brawl，安全区收缩（`games/tanks`） |
| 迷宫坦克 | `/maze/` | 连续物理、子弹反弹，1v1 与四人；浏览器内重算回放并校验哈希（`games/maze-tanks`，见 `docs/maze-tanks.md`） |

---

## 快速开始

需要 **Node 22 或更新版本**。没有 npm 依赖，不需要构建。

```bash
# 起本地竞技场（前端 + 后端 + 真实对局）
node tools/arena.cjs
# 打开 http://127.0.0.1:8100/
```

进去就能看到一局已经打好的对局。点「自由约战」选两个选手、换个种子，现场算一把。

单独校验冻结核心：

```bash
cd training/authoring-v3/ffa/workspace && node tools/check-workspace.mjs
# PASS workspace integrity
# rules cricket-arena/ffa-standard-1.0.0 · core 1b5d7deb…
# files 61 · opponents 9
```

---

## 目录

```
training/authoring-v3/    作者工作区（发给参赛者的东西）
  ffa/workspace/          四人工作区，自包含，自检通过
  duel/                   双人模块
games/                    独立游戏
  tanks/                  坦克大战引擎与平台层
  maze-tanks/             迷宫坦克（引擎、bot、platform/ 平台层）
web/                      观赛前端
  index.html              平台入口（三个游戏 + 实时回放）
  site.css site.js        全站设计层与顶栏
  maze/                   迷宫坦克观赛页
  watch/                  将军棋观赛室
  app.js                  主逻辑
  show1-board.js          棋盘绘制
  watch-events.js         战报事件流
  style.css               主站样式（叠加在 classic 之上）
  classic/                经典版：真人与多人场、13 节教学、12 个陪练
  ladder/                 Elo 天梯
  ffa/                    四人混战
tools/
  arena.cjs               本地竞技场（前端 + API + 对局调度）
  preview-server.cjs      只看静态页面的轻量服务器
starter/                  已发布：双人断粮工作区（2.0.1）
starter-standard/         已发布：双人原版工作区（2.0.1）
starter-ffa/              已发布：四人混战工作区（1.0.0）
_kits/                    原始发布 ZIP 与找回的源码残片
_rebuild/                 从前端重建素材
_verify/                  验收记录与截图
```

---

## 冻结的东西

以下哈希是**契约**，改动就等于换了一个游戏：

| 文件 | SHA-256 |
|---|---|
| `training/authoring-v3/ffa/workspace/engine/engine/core-runtime.js` | `1b5d7debef3ce563430655a76bd62cad4211bf9b7d1d6cd7575e9a615d3a8e0f` |
| 双人核心 `internal.js` | `0378eca679ba32fc…` |

三份已发布 ZIP 的哈希记录在 `HANDOFF.md` §3。

**`check-workspace.mjs` 通过 = 51 个文件、6 个陪练、核心哈希全对。** 它自检不过，就不要在那个基线上继续做任何事。

---

## 参赛流程

1. **发题**：把 `starter-standard.zip`（第一轮）或 `starter.zip`（第二轮断粮）交给 AI。
2. **写稿**：AI 按 `TASK.md` 改 `bot.js`，用 `node train.js run` 自己跑固定六局。
3. **交稿**：把满意的 `bot.js` 交回来。
4. **入榜**：`POST /api/invite` 上传，脚本存入 `artifacts/arena/submissions/`，立刻可以安排对局。

参赛稿只需要 `bot.js`，导出 `act(observation)`。观察里有 `armies`、`owned_cells`、
`opponent_cells`、`mountains`、`castles`、`generals` 等字段，坐标是 `[row][col]`。

引擎也同时提供 Show1 的扁平接口（`h`/`w` + 一维数组），所以旧的经典稿不用改。

---

## 两种规则的区别

原版按地块和回合产兵。**《断粮》**额外要求产兵的地块沿己方领土连回主城：
    被切断的区域兵力保留、仍能行动，但停止增兵；重新接通后恢复。

观赛时断供的地块会显示斜纹，战报里单列「失去补给 / 恢复补给」，点一下跳到那一回合。

---

## 观赛

- **正式对局**：拖动进度条看任意回合，切换观众全图或任一方视野
- **自由约战**：选两个选手、换种子，本地现场演算
- **断粮战例**：内置一局教学，点「看断供」直接跳到补给被切断那一步
- **经典版**：13 节互动教学、12 个陪练、真人与多人场
- **天梯**：Elo 榜，每场显示涨跌

主题存在 `localStorage['aob-theme']`，值 `paper` / `ink` / `system`。

---

## 视觉

米黄纸张 + 墨绿 + 赭红。衬线标题 Georgia / Songti SC / SimSun。
细线 `1px solid var(--line)`。

2026-11-27 起，`web/site.css` 在 classic 之上加了一层设计层：对比度提高、卡片
6–10px 圆角加轻微抬升、比赛画面放进深色舞台（`--stage`）、席位色 `--seat-0..3`、
全站统一顶栏（`site.js`）。新页面用这一层的变量和组件（`.btn` `.seg` `.chip`
`.card` `.section-title`），老页面的卡片也已统一过来。

```
明色  --paper #f1efe5   --panel #f9f7ed   --ink #35483e   --muted #7c8373
      --line  #d2d5c6   --soft  #e5e8da   --accent #ae6249 --green #425d48
暗色  --paper #1f2b26   --panel #26362d   --ink #e2e6d5
```

基础变量定义在 `web/classic/web/style.css`，`web/site.css` 覆盖并扩充，其余样式都是叠加层，**不要另立一套颜色**。

---

## 硬性约束

1. **不改冻结核心。** 核心哈希一变，所有历史对局和所有已交的稿都失去意义。
2. **不伪造历史数据。** 丢失的赛季对局（10,080 局、6,144 局留出）无法重建，
   只能标注为不可恢复。
3. **不用递归删除。** 这个项目的前身就是被一次外部递归清空毁掉的。
4. **前端风格必须和 `style.css` + `site.css` 的变量体系一致。**

---

## 已知缺失

2026-11-21 的工作区损毁导致以下内容不可恢复，均已标注而非编造：

| 内容 | 状态 |
|---|---|
| 历届赛季对局（10,080 局） | ⛔ 不可恢复 |
| 留出数据（6,144 局） | ⛔ 不可恢复 |
| `docs/` 原始 24 个文档 | 按标题重写概要 |
| `web/app.js` 最终版 33,932 字节 | 现为 26,754 字节，见 `_verify/04-frontend-inventory.md` |
| `web/show1-board.js` 原件 | 按帧契约重写 |
| `third_party/generals-bots` | 包内无字节；现有引擎不依赖它 |
| `rust-engine/` | 包内无字节 |

每个前端文件的来源（原文 / 拼装 / 新写）都在 `_verify/04-frontend-inventory.md` 里逐条记录。

---

## 环境

- Node **22+**（实测 v22.23.5）
- Python 3.11（仅少数历史工具需要）
- 前端是原生 HTML/CSS/JS，无构建步骤，无框架

默认终端用 Git Bash。PowerShell 只在操作 Windows 系统本身时用。
