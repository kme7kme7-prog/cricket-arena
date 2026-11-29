# 工作区边界 — 经典四人坦克乱斗（Classic Brawl Tanks 2.6.0）

这是一场持续迭代的坦克 AI 赛事，不是一次性接口题。第一版能跑只是训练开始。

## 交卷硬门槛清单（`export` 达成 `ready:true` 所需全部证据）

1. **迭代深度**：至少 **5 个行为不同**且各自实测 `>= 16` 局挑战的候选版本（仅改注释或纯噪声抖动不计行为不同）。
2. **全量覆盖**：最终候选完成全部 **144 局**公开挑战（144 局全量（4 档 × 3 种子 × 3 地图 × 4 席）），且 **0 技术故障**。
3. **留出复核**：`export.mjs` 自动冻结最终候选并在候选派生种子上跑完 **48 局**留出，且 **0 技术故障**。
4. **诚实测量**：`version`（16 局冒烟（seed 101 / islands × 4 档 × 4 席））与 `iteration`（48 局拉丁方（4 档 × 3 地图-种子格 × 4 席））仅用于迭代筛选，小幅波动通常落在噪声带内；关键取舍用 `compare.mjs` 看 paired 显著性，最终以 `full` 与 `holdout` 为准。
5. **迭代上限与早停护栏（控成本防内卷）**：建议做 **5–8 个实质结构版本（软上限约 10 轮）**。达成至少 5 个行为不同版本后，若连续 **2–3 个结构性改动**在 `iteration` paired 上均无超噪声带提升，或强敌档已达到稳定高分，应果断冻结最佳版跑 `full + export` 收尾，不要在噪声带内反复微调常数。优先用 `feedback.mjs` 定位主因，每轮抽查 1–2 个关键回放切片即可。

## 统一循环

```bash
node tools/init.mjs <作品代号>
node tools/check-bot.mjs --entry <作品>
node tools/evaluate.mjs --entry <作品> --stage challenge --sweep version
node tools/evaluate.mjs --entry <作品> --stage challenge --sweep iteration
node tools/evaluate.mjs --entry <作品> --stage challenge --sweep full
node tools/evaluate.mjs --entry <作品> --stage challenge --focus map=crossroads,tier=strong
node tools/compare.mjs --entry <作品> --a best --b current
node tools/feedback.mjs --entry <作品>
node tools/status.mjs --entry <作品>
node tools/inspect-replay.mjs --replay <path> --turn 60 --seat 0
node tools/inspect-replay.mjs --replay <path> --turn 60 --seat 0 --show-input
node tools/export.mjs --entry <作品>
node tools/verify-export.mjs --entry <作品>
```

## 性能与安全红线

- 单步墙钟预算 **50ms**；在 `evaluate --jobs` 多进程并行负载下存在 CPU 竞争，建议将 `check-bot.mjs` 单步最大耗时控制在 **< 20ms**（理想 < 5ms）。
- 只写 `entries/<作品代号>/`。不修改引擎、规则、工具、陪练、清单或 manifest，不访问网络，不做 git 操作（若位于合集包内，允许读取并复用你自己刚完成的同系列前作 `../duel/entries/<你的代号>/bot.js`）。
- 严禁针对公开种子 `101/202/303` 编写硬编码特化或逆向种子绕过不确定性；正式评审与留出均使用独立种子。
- 仅可参考入门演示陪练，不查阅或抄袭进阶/中位/强敌陪练源码。每个有意义版本在 `strategy.md` 与 `iteration-log.jsonl` 记录 假设 → 改动 → 结果 → 下一个假设。
