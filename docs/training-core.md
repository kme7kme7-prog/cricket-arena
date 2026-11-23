# 训练核心

> 原文件已随 2026-11-21 的目录清空丢失。本文按现存代码与实际行为重写，
> 不是原件。

## 是什么

训练层让一个 AI 在**同一份工作区**里反复写、反复自测。它不评测模型本身，
评测的是「交出这份 `bot.js` 的过程」。

## 一条完整的路径

```
node train.js run       固定六局自检，出报告和回放
node train.js status    看练习次数与对手成绩
node train.js replay    复盘一局并导出 JSON
node train.js submit    导出已测稿件
```

`run` 默认跑**固定六局**：三个陪练，各执红蓝一次，每局最多 1,800 回合。
它的用途是**确认程序能跑、能守规则**，不是衡量强弱。

## 为什么六局不够

上一届的实测：一份断粮稿固定六局 5 胜 1 负，换新图对同一个对手变成 2 胜 2 平 20 负。

所以工作区分了三层：

| 层 | 用途 | 规模 |
|---|---|---|
| 固定六局 | 冒烟：程序会不会走棋 | 6 局 |
| 挑战批 | 真实强度：不同种子、尺寸、席位 | 24–48 局 |
| 留出复核 | 防过拟合：未参与调参的种子 | 定稿后跑一次 |

这三层写进 `bot-authoring/authoring-policy.json`：
`practice.cap 600`、`challenge.cap 1800`、`holdout.cap 1800`。

## 冻结

每个候选稿件算 SHA-256。冻结后不能再改，交稿时带着哈希走。
`tools/freeze.mjs` 写 `candidates/`，`tools/evaluate.mjs` 写 `evaluations/`。

这样「这份成绩属于哪份代码」永远可查。

## 自检

`tools/check-workspace.mjs` 遍历 `workspace-manifest.json` 的 51 个文件比对哈希，
再和 `训练对手清单.json` 交叉核对 6 个陪练。它不是恶意代码防护，是发现固定材料被误改。

```bash
node tools/check-workspace.mjs
# PASS workspace integrity
# rules cricket-arena/ffa-standard-1.0.0 · core 1b5d7deb…
# files 51 · opponents 6
```
