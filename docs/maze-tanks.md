# 迷宫坦克（Maze Tanks）接入

日期：2026-11-27
范围：把 maze-tanks 作为第三个游戏接进蛐蛐场，并建立全站共用的设计层。

---

## 一、它是什么

坦克动荡风格的对战：对称迷宫、连续物理、子弹撞墙反弹（打中自己也算）。
bot 是单个 `.mjs` 文件，导出 `act(view, seat)`，每拍（1/50 秒）调用一次。

和「坦克大战」（`games/tanks`，网格四人 brawl）是两套完全独立的引擎，规则、
接口、观赛方式都不同，所以作为独立的第三个游戏，而不是坦克大战的一个模式。

| 模式 | 规则串 | 说明 |
|---|---|---|
| 1v1 对决 | `cricket-arena/maze-tanks-1.0.0/duel` | 180° 对称地图，7 回合 |
| 四人乱斗 | `cricket-arena/maze-tanks-1.0.0/ffa` | 90° 对称地图，7 回合 |

引擎规则版本 `maze-tanks-1.0.0`（`games/maze-tanks/engine/rules.js` 的
`RULES_VERSION`）。改任何模拟代码都要递增它，旧回放会被拒绝而不是被悄悄算错。

## 二、目录

```
games/maze-tanks/            maze-tanks 项目本体（可独立运行）
  engine/                    纯逻辑引擎，Node 与浏览器共用，逐字节确定
  runner/                    调用 bot、计时、回放
  bots/                      3 个示例 bot：random < hunter < ricochet
  match.mjs batch.mjs        单场 / 多核批量
  selftest.mjs               25 项自测
  play/ serve.mjs            独立的浏览器页（不经过竞技场）
  README.md                  完整规则与 bot 编写手册
  platform/                  接入蛐蛐场的平台层
    arena.cjs                选手库、调度、存储、榜单、HTTP 接口
    worker.mjs               在 worker 线程里跑对局
    roster.json              选手库（sha256 加载时实测）
web/maze/                    观赛页
  index.html style.css ui.js 页面
  player.js                  回放播放器（浏览器内重算 + 快照拖动）
  stage.js                   带特效的渲染器
web/site.css site.js         全站设计层与顶栏
```

## 三、数据流

1. `POST /api/maze/:mode/match` → 调度器在 **worker 线程**里跑（竞技场主线程
   不会被 bot 卡住）→ 结果写入 `artifacts/arena/maze-matches.json`。
2. 回放只存「配置 + 每拍动作 + 检查点哈希」，一场 7 回合约 8 KB。最近 600 局
   保留回放，摘要最多 5000 条。
3. 浏览器从 `/maze-engine/` 加载**同一份引擎文件**，逐拍重算回放，核对每个
   检查点和终局哈希，页面上显示「✓ 哈希校验通过」。
4. 空库首次启动时，后台跑 12 局 1v1 + 6 局四人（真实计算，标记为种子局），
   页面不会是空的。设 `MAZE_AUTOSEED=0` 可关闭。

## 四、接口

```
GET  /api/maze/duel/state       榜单（Elo）、合计、选手库、队列状态
GET  /api/maze/ffa/state        榜单（名次积分 3/2/1/0 的平均）
GET  /api/maze/:mode/matches    对局摘要（?limit=，最多 200）
GET  /api/maze/replay?id=       一局回放（不带 id 取最新一局）
POST /api/maze/:mode/match      {bots?: [id...], seed?, count? ≤ 24}
GET  /api/maze/roster           选手库
GET  /api/maze/bot-source?id=   选手源码（参赛指南里「看源码」）
GET  /maze-engine/...           只开放 engine/*.js、runner/runner.js、bots/*.mjs
```

`/api/games` 的目录里新增 `maze`，局数与人数来自平台层自己的存储。

## 五、观赛页的特效

全部从引擎状态和事件推导，不反向影响模拟：插值移动、履带纹随里程滚动、
炮管后坐、炮口闪光、发光曳光弹拖尾、反弹火花、激光多层辉光、导弹尾焰与烟迹、
爆炸（闪光 + 两道冲击波 + 火焰 + 烟 + 碎片 + 屏幕震动）、焦痕与冒烟残骸、
地雷呼吸灯、漂浮道具箱、拾取光环与飘字、回合开场扫光。特效按播放速度走
（慢放即子弹时间），暂停时冻结。

## 六、设计层（web/site.css / site.js）

- 保留纸面 + 墨色的品牌底子，提高对比度（`--muted` 加深、正文 14px），卡片
  6–14px 圆角加轻微抬升，比赛画面统一放进深色舞台（`--stage`）。
- 顶栏全站统一：品牌 / 将军棋 / 坦克大战 / 迷宫坦克 / 教学 / 主题。页面放
  `<div id="site-bar" data-game="…">` 并引入 `site.js` 即可。
- 老页面保留一个隐藏的 `#theme` 按钮：顶栏切主题时转交给它，原有的画布重画
  逻辑照常生效。
- `classic/web/style.css` 给裸 `main` / `footer` 写了全局规则（三栏网格、sticky
  底栏），新页面用 `.page` / `.site-foot`，设计层里统一中和。

## 七、验证

```bash
cd games/maze-tanks && node selftest.mjs          # 25/25
node tools/check-encoding.cjs                     # PASS
(cd training/authoring-v3/ffa/workspace && node tools/check-workspace.mjs)  # PASS，冻结核心未动
node tools/arena.cjs                              # 打开 /、/maze/、/tanks/、/generals/
```

浏览器里实测过：首页实时回放、迷宫页回放/拖动/倍速/全屏、两个模式、现场开打、
看源码、纸面与墨色主题、375px 窄屏；控制台无报错。

## 八、没做的事

1. **没有投稿入口。** 选手库只有 3 份示例 bot；接收外部投稿需要走
   `runner/isolated.mjs` 的隔离模式（worker + 硬超时），这次没接。
2. **四人模式选手不足 4 份**，同一 bot 会同时坐两个席位（显示为 `名字·席位号`）。
3. 回放页不提供「切换某一方视野」——这是完全信息游戏，没有迷雾。
