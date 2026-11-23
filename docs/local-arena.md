# 本地竞技场

> 原 `tools/arena_local.py` 已随目录清空丢失。它依赖 JAX、numpy 和
> `third_party/generals-bots`，这些在本机都不存在。现在的实现是
> `tools/arena.cjs`，纯 Node，零依赖，复用已冻结的引擎。

## 跑起来

```bash
node tools/arena.cjs          # http://127.0.0.1:8100/
```

同时提供静态页面和 API。

## 引擎来源

不重写规则。每一局都由仓库里已经冻结并校验过的内核来打：

| 模式 | 内核 |
|---|---|
| 双人原版 | `starter-standard/training/core/standard.js` |
| 双人断粮 | `starter/training/core/supply.js` |
| 四人混战 | `starter-ffa/engine/core.js` |

## 接口

```
GET  /api/bots                    可用选手（陪练 + 已接受的投稿）
GET  /api/demo                    演一局教学局
POST /api/match {blue,red,seed}   现场打一局
GET  /api/gallery[?rules=]        已记录的对局
GET  /api/gallery/replay?id=      某局回放
GET  /api/trial|elo|ffa ?rules=   榜单
GET  /api/rotation                调度器状态
POST /api/invite                  上传 bot.js
```

`/api/match` 返回的就是前端直接能画的格式：

```json
{ "width":14, "height":14, "rules":"…", "result":"第 270 回合，红方夺取对方主城",
  "seats":[{"name":"蝗虫"},{"name":"闪电战"}],
  "frames":[{"turn":0,"cells":[{"terrain":"plain","owner":-1,"army":0,
             "supplied":true,"visible":[true,true]}]}] }
```

## 沙箱

每个动作都在一个**新 worker 线程**里跑：

- 2 秒硬超时，超时就 `terminate()`，所以截止时间是真的
- 内存上限 128 MB
- 没有网络、没有文件系统

崩溃、超时、非法动作都记进 `faults[]`，不静默吞掉。

## 两种 bot 接口

内核 `observe()` 给的是二维行（`armies[row][col]`），这是起始包里 `bot.js` 读的。
经典陪练要的是 Show1 的扁平接口（`h`/`w` + 一维数组）。

竞技场把**两种字段同时放进同一个观察对象**，所以两种稿子都不用改。

动作也一样：经典稿返回 `[row, col, dir, splitBool]`，内核要
`[pass, row, col, dir, splitInt]`，中间做一次转换；认不出来就当等待。

## 存储

```
artifacts/arena/matches.json        对局记录（最近 40 局保留完整帧）
artifacts/arena/submissions.json    已接受的投稿
artifacts/arena/submissions/*.js    投稿脚本本体
```

这些是运行产物，不进版本库。

## 已验证

```
POST /api/match {"blue":"locust","red":"blitz","seed":12010}
  -> 200, 271 帧, 4.3 MB, faults [0,0]
     "第 270 回合，红方夺取对方主城", 终局 blue=0 red=76

POST /api/invite  上传 starter-standard/bot.js 为「月澄测试稿」
  -> 存入，名字往返正确，出现在选手库，能和 locust 打满 600 回合（73 格对 1 格）

node tools/verify-supply.cjs
  -> PASS，原版 0 格断供，断粮 3 格断供
```

断粮规则的隔离验证单独成工具，因为**实战对局验不出它**：
贪婪扩张总把领地连成一片，连成一片就不会断供。详见 `_verify/05-supply-rule.md`。
