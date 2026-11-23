# 四人混战发布

> 原文件已丢失，本文按现存产物重写。

## 已发布

`starter-ffa.zip` — SHA-256 `c3221dd68457cac0e84f14676815e9c01af2603960b1314e6d9226b35159db3b`

规则 `cricket-arena/ffa-standard-1.0.0`，核心
`core-runtime.js` SHA `1b5d7debef3ce563430655a76bd62cad4211bf9b7d1d6cd7575e9a615d3a8e0f`。

## 包内 31 个文件

```
README.md / TASK.md / COACHES.md / bot.js / package.json
manifest.json            22 个文件的哈希
engine/                  8 个文件（core、worker、replay、runtime、API）
opponents/               蝗虫、闪电战、铁壁 + roster.json
coaches/                 Luna、Sol、Sol6、Terra + roster.json
ffa.mjs / match.mjs / shared.mjs / child.mjs / budget.mjs
verify.mjs               自检
```

## 自检

```bash
cd starter-ffa && node verify.mjs
PASS F-01 … exact frame equality
PASS F-02 … both ABIs
PASS chase, cycle, mutual, equal strength, 2/3/4 contested, inheritance, ranking, growth, eight-turn priority
PASS source UTF-8 65536/65537, 24 positions × six and stable RNG by entrant
```

## 三方一致

引擎在磁盘上出现三次，8 个文件全部逐字节相同：

| 文件 | 三处哈希前 16 位 |
|---|---|
| core-runtime.js | `1b5d7debef3ce563` |
| core.js | `31024a14cb1d9df1` |
| runtime.js | `41b4de25727470bd` |
| replay.js | `25980e5f81c3c4ca` |
| bot-worker.js | `642c7fa7aee71ac2` |
| browser-worker.js | `3c559afc56b0fa92` |
| API.md | `33ea0b5e45505257` |
| LICENSE-JAX.txt | `c616dbd4408af717` |

三处是：`starter-ffa/engine/`、`_kits/cricket-ffa-final-1121-qa3/engine/`、
`training/authoring-v3/ffa/workspace/engine/engine/`。

## 四席规则要点

- 四席各自从同一回合初棋盘获得己方观察，己方任意格周围一圈可见
- 开局山和城在雾中保留静态结构提示；真实夺将形成的城市只在可见时显示
- 主城被占后变城，其余领地和各格半数向上取整的兵力继承
- 同回合可连锁淘汰
- 全军至少留 1，半军向下取整
- 兵力严格大于守军才占领，等兵时守方保留格子

## 席位公平

四个出生位不可能完全对称。解决办法是**轮换**：4 个位置 × 全部排列，
按 24 种席位组合统计，而不是只打一局。计分时把位置因素算进去。
