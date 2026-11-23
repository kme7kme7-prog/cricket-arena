# 批量对局

> 原文件已丢失。`_kits/recovered-sources/` 里保留了几个残片，
> 但现行实现已改为 `tools/arena.cjs`。

## 现有残片

`_kits/recovered-sources/` 里有 8 个文件：

| 文件 | 大小 | 说明 |
|---|---:|---|
| `arena_local.py` | 15,991 | 旧 Python 竞技场（依赖 JAX，不可用） |
| `submissions.py` | 10,383 | 投稿收件箱 |
| `bulk_matches.js` | 9,726 | 批量对局调度 |
| `bulk_maps.py` | 1,121 | 批量地图生成 |
| `bulk_replay.js` | 3,329 | 批量回放导出 |
| `bulk_worker.js` | 1,928 | worker 线程 |
| `bulk_backend.cjs` | 2,226 | 后端胶水 |
| `supply_engine.py` | 7,769 | 断粮规则的 Python 实现 |

这些是源码残片，不是可运行系统：`arena_local.py` 需要的 JAX、
numpy 和 `third_party/generals-bots` 都已经不存在。

## 现在的做法

`tools/arena.cjs` 的 `playDuel()` 是单局函数，批量就是循环调用它：

```js
for (const seed of seeds) {
  const match = await playDuel({rules, blue, red, seed, maxTurns});
  store.addMatch(match);
}
```

## 规模参考

之前的设计目标：

| 项 | 数字 |
|---|---:|
| 每个模型常规赛 | 30 个对手 × 100 张图 = 3,000 场 |
| 80 个模型全榜 | 120,000 场 |
| 双人 Elo 单局 | 同图换边两局算一组 |
| 回放保留 | 热门局预生成完整回放，其余点开再重演 |

## 性能注意

一局 14×14、270 回合的双人对局，实测约 13 秒（含 bot 沙箱往返）。
批量跑要按这个量级估算，不要假设它能瞬间跑完几万局。
