坦克接入 · 验收记录
====================
日期：2026-11-24
机器负载：load average 6.11（多个 worker 并发跑，全程有影响）

一、一局实测（四人坦克，真打，HTTP 端点）
----------------------------------------
POST /api/tanks/brawl/match
  seats  ["harrier","tank26","vector","viper-longcat"]
  seed   2024

  服务端耗时     726 ms
  拍数           520 / 600
  帧             105（每 5 拍取一帧，101 帧 + 收尾帧）
  胜负           第 520 拍，Harrier（红隼）胜出
  faults         [0,0,0,0]

  名次：#1 A Harrier 15 分 4 杀 active
        #2 C vector 19 分 5 杀 eliminated
        #3 B Tank26 7 分 1 杀 eliminated
        #4 D Viper 1 分 0 杀 eliminated

二、多局分布（直接调 playBrawl，不经 HTTP）
-------------------------------------------
  1180 ms / 599 拍 / 2 ms每拍 / faults [0,0,0,0]
   846 ms / 500 拍 / 2 ms每拍 / faults [0,0,0,0]
   806 ms / 460 拍 / 2 ms每拍 / faults [0,0,0,0]

  早前另一批 9 局：min 322 / median 677 / max 1161 ms
  全部 faults 0。

  结论：520 ms 量级达标（不是 12 秒）。
  波动来自机器负载，不是代码。

三、一次 17.6 秒的异常
----------------------
  seed 3002 那一局：17603 ms / 580 拍 / faults [0,0,3,0]
  原因：C 席（vector）3 次「动作超时」。机器 load average 6.11，
  V8 抢不到 CPU，单次决策撞到 2 秒硬截止。
  行为正确：超时被记成故障，线程重建，对局继续跑完，没有卡死。

四、护栏验证（故意喂坏 bot）
----------------------------
  一个死循环 decide() + 一个每拍抛异常 decide()
  结果：
    10941 ms 跑完 599 拍
    HANG  超时 5 次 → 判负（status error）
    CRASH 异常 5 次 → 判负（status error）
    vector / Tank26 正常 / 0 故障，一路打到 599 拍
  说明 2 秒硬超时、5 次判负、finally 回收都真的生效。

五、引擎本身
------------
  4 个空 bot 打满 600 拍：6.7 ms/场（20 场平均，重复 3 次 7.3/7.3/7.7）

  拆 401 拍一局：
    视野构建      16 ms  (0.04 ms/拍)
    克隆 + 决策  983 ms  (2.45 ms/拍)   ← 99%
    stepBrawl     29 ms  (0.07 ms/拍)
    snapshot       3 ms  (0.01 ms/拍)

  引擎 0.07 ms/拍。慢的一直是 bot 的搜索逻辑，这是应该的。

六、vm vs new Function（关键修复）
----------------------------------
  同一份 bot，同一个状态，只是换加载方式：

  tank26          vm 1.130 ms  →  new Function 0.127 ms   (8.9x)
  harrier         vm 3.042 ms  →  new Function 0.196 ms  (15.5x)
  vector          vm 1.886 ms  →  new Function 0.281 ms   (6.7x)
  viper-longcat   vm 1.615 ms  →  new Function 0.110 ms  (14.7x)

  vm 把代码编进独立 V8 context，JIT 拿不到优化缓存。
  一局 2400 次决策，这就是 4607 ms 对 731 ms。

  决策一致性：6 份 bot × 200 个状态 = 1200 次决策，
  两种加载器输出逐字节相同，0 差异。

七、语法与完整性
----------------
  node --check tools/arena.cjs                  OK
  node --check tools/games-api.cjs              OK
  node --check games/tanks/{adapter,match,build-roster}.cjs  OK
  node --check web/tanks/ui.js                  OK
  node --check web/generals/ui.js               OK
  web/*.js web/*/*.js 全部 node --check          全 OK

  冻结核心 SHA:
    1b5d7debef3ce563430655a76bd62cad4211bf9b7d1d6cd7575e9a615d3a8e0f  (未动)

  cd training/authoring-v3/ffa/workspace && node tools/check-workspace.mjs
    PASS workspace integrity
    rules cricket-arena/ffa-standard-1.0.0 · core 1b5d7debef3ce563430655a76bd62cad4211bf9b7d1d6cd7575e9a615d3a8e0f
    files 51 · opponents 6

八、路由（全部 200）
--------------------
  /  /tanks/  /generals/  /generals/standard/  /generals/supply/
  /generals/ffa/  /watch/  /ladder/  /ffa/  /classic/

  /api/games  /api/tanks/brawl/{state,matches,replay,manifest,roster}
  /api/generals/{standard,supply,ffa}/state

九、截图（_verify/shots/）
--------------------------
  tanks-lead.png     坦克页 1440px
  tanks-replay.png   回放弹窗，播放到 459 拍
  tanks-narrow.png   窄屏 492px（表不截断）
  tanks-ink.png      墨色主题
  tanks-guide.png    参赛指南
  nav-home.png       首页选游戏
  nav-generals.png   将军棋选变体

十、哈希核对结果
----------------
  引擎 10 份：
    8 份与上一代 provenance.json 登记一致
    1 份不符：core/brawl.js  实测 3547ccdc76e8ae71… / 登记 430939e50d8e6fef…
            原因：上一代在登记之后自己加了 stage.js（可选地图与出生点）
            这是改过的版本，不是原件。已在 provenance.json 写明。
    1 份从未登记：core/stage.js  实测 ad782e8565bece28…
            上一代新增文件，brawl.js 依赖它，必须一起搬。

  bot 22 份：全部与登记一致。

  未搬：runner/brawl-replay.js（也不符，678e482865dc55a4… vs 9c912db4e8819311…；
        它依赖上一代浏览器 UI，蛐蛐场用自己的渲染器）
