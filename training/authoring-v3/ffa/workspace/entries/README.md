# 作品目录

先读工作区根部的客观机制速查 [../MECHANICS.md](../MECHANICS.md)。每个作者一个目录，例如 `entries/my-bot/`。只写自己的目录；固定引擎、规则、工具、公开陪练和清单只读。

    bot.js                当前稿
    strategy.md           策略、取舍、弱点、假设 → 改动 → 结果 → 下一个假设
    iteration-log.jsonl   工具与作者共同维护的迭代账本
    candidates/           冻结的候选（export 自动写入；freeze 是高级命令）
    evaluations/          每批报告、回放、反馈
    feedback/             中文汇总；latest.md 严格只诊断当前目标候选
    submissions/          export 生成的交付目录与可移动 ZIP

统一迭代顺序：改 `bot.js` 后先 `node tools/check-bot.mjs --entry <作品>`（默认 `(seed 101, size 14)` + `(seed 202, size 18)` 双配置），再用 `--sweep version` 冒烟、`--sweep iteration` 做 36 局 3×3 拉丁方日常测量，按假设用 `--focus` 定向验证，用 `compare` 看同图同席位 paired diff，用 `feedback`/`inspect-replay` 复盘；确认提升或定稿后升级 `--sweep full` 并运行 `export`。

`practice` 只作初次连通性热身，不是交付门槛；开始 challenge 后不必再跑。

`export` 会复用或补跑 v1.4 的 **36 局全口径并行留出**（3 尺寸 × 3 档 × 4 席 rotate，9 批并行约 1 分钟，含分档/分尺寸/逐对手与 95% 噪声带）。导出后推荐运行：

    node tools/verify-export.mjs --entry <作品>

`--entry` 读取 `submissions/latest.json` 指向的最新导出；旧位置参数 `<zipOrDir>` 仍兼容。导出期间不要并发修改本目录。