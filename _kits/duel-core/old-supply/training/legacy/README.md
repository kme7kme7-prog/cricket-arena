# Show1 公开对手与兼容接口

## 离线练习

```sh
node train.js legacy-list
node train.js legacy --group easy --out runs/basic
node train.js legacy --group hard --out runs/advanced
node train.js legacy --opponents luna-sentinel --seeds 11,37 --sizes 14,18 --slots 0,1 --turns 600 --out runs/luna
node train.js legacy --opponents trial-astra-high --out runs/classic
```

先建输出目录的父目录（例如 `runs`）。每批写入一个全新的 `--out`，包含 `report.json` 和每局可导入观赛页的 JSON 回放。默认 14×14、种子 12010、参赛者换蓝红两席、上限 600 回合。分组和显式 ID 可同用，指定时对手须属于分组。每批最多 24 局，回合上限可设 1–1000。技术故障从胜平负分开，报告记录座位、阶段、回合和错误种类，故障局保留到出错前的棋盘。选手动作预算是 500 ms，旧 Worker 的外层超时额外留出最多 50 ms 通讯余量。每局在回合边界检查 45 秒总预算，实际耗时会受本机负载影响。

这些可选旧陪练参数用于兼容 Show1 评测和策略诊断，**不是**固定六局练习或正式比赛凭证。固定六局另用 1,800 回合、每次动作 2 秒和单局 60 秒；旧陪练仍保持 600 默认／1,000 自选上限、500 ms 和 45 秒。

`legacy` 采用原评测器的分组、指定种子／尺寸／席位、逐局回放及报告思路。14×14 的 12010、18×18 的 12011 与 22×22 的 12012 复用固定公开地图。其他尺寸或种子由随附 Show1 v1.2 生成器生成，复核通路和曼哈顿距离均至少 `max(4, floor(边长 × 0.6))`。至多 16 次，不足时报错。报告列出实际地形种子、来源和地图哈希。比赛由当前工作区规则结算。

同一工作区、同一阶段可成功练习 32 个源码哈希，和固定六场共用。可选陪练另限 32 个成功批次及 64 次实际启动。故障和已开始的中断只记一次启动，释放成功稿件和成功批次的额度。相同源码与配置直接显示原报告路径，换 `--out`、选项顺序或别名均复用。确认要重新计算故障批次时，加 `--retry` 并指定新目录。未写完报告的中断批次可换目录恢复。状态见 `node train.js status`。可用 `node train.js run <哈希>` 对成功的可选稿件补跑固定六场，再用 `node train.js submit <哈希>` 导出固定凭证。

| 组 | 原 ID | 发布名或作品名 |
| --- | --- | --- |
| 基础 easy | `random`, `locust`, `blitz`, `fortress` | baseline-01 至 baseline-04 |
| 进阶 hard | `luna-sentinel`, `sol-vanguard`, `terra-bastion` | baseline-05 月盾·边境猎手、baseline-06 霁锋、baseline-07 土垒先机 |
| 经典 classic | `trial-astra-high`, `trial-sol61-high`, `trial-luna6-max`, `trial-terra56-high`, `trial-sol56-high` | 星渡、巡衡、月澄·锋城共振、边境潮汐、潮汐锋 |

## 主机调用

```js
const legacy = require('./training/legacy/index.cjs');
const metadata = legacy.listEntries('classic');
const entry = legacy.getEntry('trial-astra-high'); // 元数据、原件 Buffer bytes、旧运行器用 code
const opponent = await legacy.createOpponent(entry.id, { seed: 12010, seat: 1, maxTurns: 600 });
try {
  const action = await opponent.act(core.observe(state, 1));
  // 将 action 与另一席基于同一回合视野得到的动作一起交给 core.step。
} finally {
  await opponent.close();
}
```

每个工厂调用创建独立的一局，使用原 Worker 的固定随机流。随机种子为 `(seed ^ Math.imul(seat+1, 0x9e3779b9)) >>> 0`，旧脚本的顶层记忆只在该局内保留。旧协议在调用 `act(view)` 时自行判断是否需要重置。当前参赛脚本通过原有 `module.exports` 接口运行，Worker 加载前把 `Math.random` 初始化为地图种子，每局可调用一次 `reset()`。Worker 是本机超时和故障隔离措施，请使用可信脚本。

`projectView(observation, seat, maxTurns)` 将同一棋盘的当前二维观察按照行优先展开为旧协议，不换行列和方向。旧索引为 `row * w + col`，行向下、列向右，座位 0 蓝、1 红。只有本方本回合可见的格子能看到兵力和所有者。未知所有者为 −3、可见山为 −2、可见中立为 −1。雾中障碍保留统一掩码。两席总兵力和领地统计沿用当前观察。`translateAction(action, h, w)` 将旧 `null` 或 `[row,col,direction,halfBoolean]` 转为现在的 `null` 或 `[0,row,col,direction,split0or1]`。方向为 0 上、1 下、2 左、3 右。投影的 `apiVersion`、`rulesVersion` 及 `mode=ffa` 是旧 bot 的协议兼容标记。

## 原件来源

七份陪练来自本机归档的《Generals-参赛工作区-v1.2》`training/`，五份经典作品来自 Show1 发布树 `public/generals/bots/`（`6f30e30c83495b11f724ddc4acc5ecdc4f4f9a6b`）。`roster.json` 原样来自同一发布树，记录原 ID、作者/模型和 SHA-256。两处取来的原件逐字节匹配登记的 SHA-256。内核、旧 Worker、接口说明和陪练来源记录见 `upstream/`。旧评测实测人数、打法和历史成绩以其原件为准，当前练习仅两席。

`upstream/LICENSE-JAX.txt` 保留旧内核附带的许可。陪练和作品的作者标注保留原记录，内核许可未被当作策略脚本的再授权依据。此处用于经授权的本地离线复用，未作对外发布。
