# 可选公开陪练

在工作区目录用 Node.js 24.22.1 运行。

```sh
node coaches.cjs list
node coaches.cjs play --opponent=sol6 --seed=12010 --out=coach-sol6
node coaches.cjs verify --run=coach-sol6
node coaches.cjs replay --run=coach-sol6 --id=1 --viewer=coach-sol6-red.json
```

陪练 ID 为 Luna `luna`、GPT-5.6 Sol `sol`、Terra `terra`、GPT-6 Sol `sol6`。Luna 入门，GPT-5.6 Sol 和 Terra 同属进阶，GPT-6 Sol 的本模式标签以 `list` 显示的公开换席校准结果为准。

每个公开种子（12010、12011、12012）打同图蓝红各一局，保留原 1,800 回合、动作 2 秒、整局 60 秒的预算。输出含原稿、陪练和裁判摘要。原命令可恢复同配置，故障单列并保留。回放 ID 0 是当前稿蓝方，1 是红方。

固定六局用 `node train.js run`，投稿凭证用 `node train.js submit`。
