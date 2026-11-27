# 双人 Guided 工作区

这是可独立解压运行的双人将军棋训练工作区，规则版本见 `RULES.md`。先读 `开始任务.md`，再运行：

```bash
node tools/check-workspace.mjs
node tools/init.mjs my-bot
node tools/check-bot.mjs --entry my-bot
node tools/evaluate.mjs --entry my-bot --stage challenge --sweep version
```

固定材料（引擎、工具、陪练、清单、manifest）只读；只在 `entries/<作品>/` 中创作。正式成绩由主持端在冻结环境独立重跑，本地所有测量都是证据与诊断。
