# 可选四人陪练

在工作区目录用 Node.js 24.22.1 运行。

```sh
node coaches.mjs list
node coaches.mjs play --size=18 --seed=11 --opponents=luna,terra,sol6 --out=coach-ffa
```

四位陪练暂按同档，分别是 Luna 前线扩张与主城留守，GPT-5.6 Sol 机动推进和后方补兵，Terra 地形记忆与威胁应对，GPT-6 Sol 前线推进与攻守转换。ID 分别为 `luna`、`sol`、`terra`、`sol6`。挑三个不同 ID，与当前稿同图打一轮四席轮转。省略 `--opponents` 仍用原 Luna / GPT-5.6 Sol / Terra 阵容。

沿用规则 1.0.0 的 1,800 回合、逐局隔离和故障分类，支持 14、18、22。计划和凭证记录实际所选的原始源码摘要。用原命令恢复同一批次。用 `node ffa.mjs verify-run --run=coach-ffa --plan-sha256=你的摘要` 逐帧验签，单局的 `replay.json` 可导入经典场。

原 `node ffa.mjs practice` 保留 Locust、Blitz、Fortress。
