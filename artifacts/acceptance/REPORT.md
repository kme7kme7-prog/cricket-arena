# 参赛工作区防偷懒改造 —— 交付说明

日期：2026-11-24
工作目录：`C:/proj/cricket-arena`

## 一、验收命令结果

```
$ cd training/authoring-v3/ffa/workspace && node tools/check-workspace.mjs
PASS workspace integrity
rules cricket-arena/ffa-standard-1.0.0 · core 1b5d7debef3ce563430655a76bd62cad4211bf9b7d1d6cd7575e9a615d3a8e0f
files 57 · opponents 9
```

core SHA-256 前 16 位：`1b5d7debef3ce563`（与冻结值完全一致，未改动）

## 二、门槛具体数值

全部写在 `bot-authoring/authoring-policy.json`，代码里不藏数字；
`tools/status.mjs` 打印同一份数字，`tools/submit.mjs` 用同一份数字拒绝。

| 项目 | 数值 | 说明 |
|---|---|---|
| 有效挑战局 | 108 | 27 批 = 9 陪练 × 3 种子 × 3 尺寸，每批 4 局（本人 + 三陪练，rotate 四席各打一次） |
| 行为不同的实测版本 | 8 | 每版至少 12 局挑战；动作流指纹相同的版本不算 |
| 连续无提升放行 | 9 | 连续 9 个行为不同版本都没超出噪声带，加 `--claim-exhausted` |
| 噪声带 | z = 1.96 | 二项分布置信区间，不是固定阈值 |
| 留出 | 24 局 | |
| 种子 | 101 / 202 / 303 | |
| 地图尺寸 | 14 / 18 / 22 | |

噪声带实测值（得分率 50% 处）：
- 12 局（36 次比较）：±23 分
- 108 局（324 次比较）：±8 分
- 181 局（543 次比较）：±6 分

`noiseBand(pA,nA,pB,nB,z) = z * sqrt(pA(1-pA)/nA + pB(1-pB)/nB)`

放行必须满足其一：
1. **improved**：最终候选比首个实测版本高出噪声带；
2. **exhausted**：连续 9 次无提升，且作者显式 `--claim-exhausted`。

## 三、两条（实为三条）验收路径实测

日志：`artifacts/acceptance/path-A-lazy.log`、`path-B-diligent.log`、`path-C-improved.log`
复现：`node training/authoring-v3/ffa/dev/accept.mjs --case lazy|diligent|improved`

### 路径 A：偷懒的 AI（只跑 1 批 4 局就想交）

结果：**被拒，退出码 1**，7 项未达成，逐条给出还差多少与下一步命令：

```
有效挑战局 4/108（还差 104）
不同种子 1/3（还差 2）
地图尺寸 1/3（还差 2）
陪练 3/9（还差 6）
档位 1/3（还差 2）
行为不同的实测版本 0/8
所选候选还没有留出
```

### 路径 B：努力但无提升（108 局打满 + 9 个行为不同版本全在噪声内）

`status` 输出：门槛全部 OK，`连续无实质提升 9/9`。
- 不带 `--claim-exhausted` → **被拒**（明确要求显式声明）
- 24 局留出 → 通过
- 带 `--claim-exhausted` → **放行**，`passed_by: exhausted`，`versions: 10`，`plateau_streak: 9`

### 路径 C：有真实提升（额外验证 improved 通道）

弱基线 108 局得分率 36.6%；强化版 108 局得分率 **73.6%**。
`status` 标记：`提升 ±7.1 分`，实际差值 37 分，远超噪声带。
- 不带 `--claim-exhausted` → **放行**，`passed_by: improved`，`versions: 9`，`plateau_streak: 0`

三条路径产出的 ZIP 都通过：
- `node tools/verify-export.mjs <zip>` → `PASS export`
- 包内 `verify-export.mjs` 自查 → `PASS host intake`
- `node tools/verify-entry.mjs <entry>` → 全部 PASS

## 四、新增/改动的陪练

原来 6 个 → 现在 **9 个**，分三档。档位由九人循环赛的实测得分率决定
（4 个种子 × 平衡循环赛设计，每档每种子四席轮换）：

| 档位 | 陪练 | 实测得分率 |
|---|---|---|
| 入门 rookie | 蝗虫 0.417 / 闪电战 0.440 / 铁壁 0.331 | 原有 3 个 |
| 中位线 midline | 月澄 0.581 / Terra 0.534 / Sol 0.443 | 原有 3 个 |
| 强敌 strong | 星渡 0.620 / 潮汐锋 0.667 / 巡衡 0.552 | **新增 3 个** |

新增 3 个来自 `web/classic/bots/` 的展览陪练（trial-astra-high、trial-sol56-high、
trial-sol61-high），已去掉 CommonJS 导出包装以适配 show1 单脚本接口，
放到 `bot-authoring/opponents/`，哈希写入清单与 manifest。

**关键设计**：数量本身不解决偷懒。真正让人忙起来的是
「每个陪练打多个种子、换边打」——9 × 3 种子 × 3 尺寸 = 27 批 = 108 局，
比「24 个陪练各打 1 局」有用得多。

## 五、代码改动

| 文件 | 改动 |
|---|---|
| `tools/lib/analysis.mjs` | **新** 唯一门槛判定源：噪声带、行为去重、连续无提升扫描、覆盖率检查 |
| `tools/lib/diagnose.mjs` | **新** 把回放翻译成诊断：按档位/陪练拆分、丢城回合、领地领先未收割 |
| `tools/submit.mjs` | 硬门槛，拒绝时逐条打印缺口 + 可复制命令 |
| `tools/status.mjs` | 进度条、连续无提升次数、版本轨迹、下一步命令 |
| `tools/evaluate.mjs` | `--sweep version`（固定 12 局，版本间可比）/ `--sweep full`（108 局）/ `--tier` |
| `tools/feedback.mjs` | 控制台只打印诊断结论 + 下一步建议，完整数字写 `feedback/latest.md` |
| `tools/lib/batch.mjs` | 档位化陪练池；批次目录名保持 ZIP 安全；返回真实批次目录 |
| `tools/holdout.mjs` | 不再重建批次目录名（此前会指向不存在的目录） |
| `tools/verify-entry.mjs` | 候选数量从 policy 读取，不再硬编码 4 |
| `tools/lib/common.mjs` | `TIERS`、`tierRoster()` |
| `开始任务.md` / `AGENTS.md` / `README.md` / `完整提示词.md` | 明确「这是一场比赛」「108 局门槛」「允许几十上百次迭代」「无提升退出通道」 |

开发者工具放在 `training/authoring-v3/ffa/dev/`（**工作区外**）：
- `unit.mjs` 门槛数学单测（无需跑对局）
- `accept.mjs` 三条验收路径
- `variants.mjs`、`strong-astra.js` 合成作者素材

`training/authoring-v3/ffa/seal-workspace.mjs` 也在工作区外：
作者无法在工作区内重新签名 manifest，把改过的引擎变成「自检通过」。

## 六、过程中发现并修掉的真实缺陷

1. **holdout 目录名不匹配**：批次目录加入对手三人组后，`holdout.mjs` 仍按旧规则
   重建路径，指向不存在的目录。改为由 `runStage` 返回真实 `batchDir`。
2. **ZIP 校验失败**：批次目录名含 `+`，`export-verify` 只接受 `[A-Za-z0-9._-]`。
   改为 `seed-<n>-size-<n>-<tier>`。
3. **门槛数字自相矛盾**：原定 54 局但完整覆盖必然产出 108 局，两者不等价。
   改为 108，与「9 × 3 种子 × 3 尺寸 = 27 批 × 4 局」严格等价。
4. **文档噪声带数字夸大**：文档写 ±13 分，实际按二项分布算是 ±11（54 局）/ ±8（108 局）。
   已按实测值更正。
5. **exhausted 通道可隐式放行**：原先连续 9 次无提升即自动放行，
   改为必须显式 `--claim-exhausted`，让「主动收手」留下记录。

## 七、未改动 / 需注意

- 冻结核心 `engine/engine/core-runtime.js` 未动，SHA 恒为 `1b5d7deb…`。
- 未做递归删除；所有清理都是逐文件删除。
- 未提交 git，diff 留在工作区供审阅。
- `_verify/14-weak-opponents.md` 是项目既有的诊断笔记（非本次产物），保留未动。
