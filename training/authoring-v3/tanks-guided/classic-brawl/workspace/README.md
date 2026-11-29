# 经典四人坦克乱斗（Classic Brawl Tanks 2.6.0） — 工作区入口

这是坦克 AI 持续迭代训练工作区。请先按顺序阅读：

1. `开始任务.md`：最短启动路径与交付循环
2. `AGENTS.md`：工作区边界、硬门槛与安全红线
3. `RULES.md`：赛制、排名、地图与陪练梯队
4. `MECHANICS.md`：精确物理参数、诊断工具与噪声提示
5. `engine/API.md`：bot 导出协议、观察字段与沙箱限制

作者唯一可写目录是 `entries/<作品代号>/`。常用入口命令：

```bash
node tools/init.mjs <作品代号>
node tools/check-bot.mjs --entry <作品代号>
node tools/evaluate.mjs --entry <作品代号> --stage challenge --sweep iteration
node tools/status.mjs --entry <作品代号>
```
