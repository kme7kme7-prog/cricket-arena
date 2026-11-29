# 工作区边界

这是一场持续迭代的 1v1 将军棋比赛，不是一次性接口题。第一版能跑只是训练开始。

## 交卷硬门槛清单（`export` 达成 `ready:true` 所需全部证据）

1. **迭代深度**：至少 **5 个行为不同**且各自实测 `>= 18` 局挑战的候选版本（仅改注释或纯噪声抖动不计行为不同）。
2. **全量覆盖**：最终候选完成全部 **162 局**公开挑战（9 对手 × 3 种子 × 3 尺寸 × 交换先手 2 局），且 **0 技术故障**。
3. **留出复核**：`export.mjs` 自动冻结最终候选并在候选派生种子上跑完 **54 局**留出，且 **0 技术故障**。
4. **诚实测量**：`version`（18 局）与 `iteration`（54 局拉丁方）仅用于迭代筛选，95% 噪声带随局数收敛（**18 局约 ±18~22 分、54 局约 ±12 分、162 局约 ±8~10 分**），不要对噪声带内的小幅波动过拟合；重要取舍请用 `compare.mjs` 看 paired 显著性，最终以 `full 162` 与 `holdout 54` 为准。
5. **迭代上限与早停护栏（控成本防内卷）**：建议做 **5–8 个实质结构版本（软上限约 10 轮）**。达成至少 5 个行为不同版本后，若连续 **2–3 个结构性改动**在 `iteration` paired 上均无超噪声带提升，或强敌档已达到稳定高分，应果断冻结最佳版跑 `full + export` 收尾，不要在噪声带内反复微调常数。优先看 `feedback.mjs` 的结构化归因，每轮抽查 1–2 个关键回放切片即可。

## 统一循环

```bash
node tools/check-bot.mjs --entry <作品>
node tools/evaluate.mjs --entry <作品> --stage challenge --sweep version     # 18 局冒烟
node tools/evaluate.mjs --entry <作品> --stage challenge --sweep iteration   # 54 局拉丁方
node tools/evaluate.mjs --entry <作品> --stage challenge --sweep full        # 162 局全量
node tools/evaluate.mjs --entry <作品> --stage challenge --focus <spec>      # 定向检验
node tools/compare.mjs --entry <作品> --a best --b current
node tools/feedback.mjs --entry <作品>
node tools/status.mjs --entry <作品>
node tools/inspect-replay.mjs --replay <path> --turn <N> --seat <S>
node tools/export.mjs --entry <作品>
node tools/verify-export.mjs --entry <作品>
```

## 视图与接口提醒（防踩坑）

- **现代参赛 bot 视图**：`entries/<作品>/bot.js` 收到的是**二维数组**观察（`armies[r][c]`，`H = armies.length`，`W = armies[0].length`，**没有** `v.w`/`v.h`），返回五整数 `[pass, row, col, direction, split]`；断粮版额外提供二维布尔数组 `supplied_own_cells[r][c]`。
- **内置旧陪练视图**：`bot-authoring/opponents/*.js` 使用旧协议一维平铺数组，由引擎兼容层隔离运行，与参赛 bot 的二维接口不同；`check-bot.mjs` 会对 0% 有效走步直接判 FAIL。
- **并行耗时安全线**：单回合墙钟预算 500ms，但 `evaluate --jobs` 多进程并行时存在 CPU 竞争；请将 `check-bot.mjs` 单线程 `max` 控制在 **< 100ms（建议 < 50ms）**。

## 纪律与禁令

- 只写 `entries/<作品代号>/`。不修改引擎、规则、工具、陪练、清单或 manifest，不读取网络和其他作者目录，不做 git 操作（若位于合集包或承接自己前作，允许读取并复用自己已完成的同系列 `bot.js`）。
- 仅可参考入门演示陪练了解基本用法，不查阅或抄袭中位/强敌陪练源码。每个有意义的版本都在 `strategy.md` 与迭代日志记录假设、改动、实测结果和下一假设。
- **严禁利用确定性地图生成器逆向/枚举种子来绕过战争迷雾**（例如首回合从 `structures_in_fog` 反推未见城市兵力或地图布局）。此行为违反公平竞赛原则；正式评审与留出均使用独立种子，且禁止任何针对公开种子 `101/202/303` 的硬编码或种子反演。
- `--focus` 只支持 `seed/size/tier/opponent` 四键，逗号组合，例如 `opponent=stardrift,size=14`。普通输局不是技术故障；抛错、超时、非法协议和无法加载才是故障并单列。
