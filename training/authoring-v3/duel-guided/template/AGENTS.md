# 工作区边界

这是一场持续迭代的 1v1 将军棋比赛，不是一次性接口题。第一版能跑只是训练开始。

统一循环：

```bash
node tools/check-bot.mjs --entry <作品>
node tools/evaluate.mjs --entry <作品> --stage challenge --sweep version     # 18 局冒烟
node tools/evaluate.mjs --entry <作品> --stage challenge --sweep iteration   # 54 局拉丁方
node tools/evaluate.mjs --entry <作品> --stage challenge --focus <spec>      # 定向检验
node tools/compare.mjs --entry <作品> --a best --b current
node tools/feedback.mjs --entry <作品>
node tools/status.mjs --entry <作品>
node tools/inspect-replay.mjs --replay <path> --turn <N> --seat <S>
node tools/export.mjs --entry <作品>
node tools/verify-export.mjs --entry <作品>
```

测量口径：每批同 `(seed,size,opponent)` 交换先手 2 局。`version` 为 seed101/size18×9 对手=18 局；`iteration` 为 3×3 拉丁方 54 局；`full` 为 9×3×3×2=162 局；导出留出为候选派生种子的 54 局。

只写 `entries/<作品代号>/`。不修改引擎、规则、工具、陪练、清单或 manifest，不读取网络和其他作者目录，不做 git 操作。允许理解陪练思路，禁止克隆结构。每个有意义的版本都在 `strategy.md` 与迭代日志记录假设、改动、实测结果和下一假设。

`--focus` 只支持 `seed/size/tier/opponent` 四键，逗号组合，例如 `opponent=astra,size=14`。普通输局不是技术故障；抛错、超时、非法协议和无法加载才是故障并单列。
