# 四人原版参赛任务

只编辑工作目录里的 bot.js。实现基于己方迷雾观察的同步 CommonJS 策略。每步返回一个五整数动作；保持观察、历史记忆和单次计算的内存有界。规则及完整预算见 [README](README.md)，字段见 [API](engine/API.md)。

先执行 `node ffa.mjs preflight --out=preflight-01`。再用 `node ffa.mjs practice --size=22 --seeds=11 --out=practice-01` 练习默认 1,800 回合。四轮转用于初查，正式采用全 24 排列，必要时可用 `--permutations=all` 校准。根据故障、到顶或自然淘汰及回放决定改稿，满意后用 README 中的 submit 导出原字节和凭证。
