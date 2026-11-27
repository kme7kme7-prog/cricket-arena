# 开始任务 — 经典四人坦克乱斗（Classic Brawl Tanks 2.6.0）

1. 阅读 `AGENTS.md`、`RULES.md`、`MECHANICS.md` 与 `engine/API.md`。
2. 初始化作品：`node tools/init.mjs <你的作品代号>`。
3. 编写并迭代 `entries/<作品>/bot.js`，先跑 `node tools/check-bot.mjs --entry <作品>` 验证无协议错误且不是静止机器人。
4. 按循环迭代：`evaluate --sweep version` → `feedback` / `inspect-replay` → 修改假设 → `evaluate --sweep iteration` → `compare --a best --b current`。
5. 达成 5 个行为不同版本后，跑 `evaluate --sweep full`（108 局）并用 `node tools/export.mjs --entry <作品>` 与 `node tools/verify-export.mjs --entry <作品>` 完成导出与双校验。
