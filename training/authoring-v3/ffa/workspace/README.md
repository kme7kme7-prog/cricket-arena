# 将军棋四人参赛工作区 v3

规则 cricket-arena/ffa-standard-1.0.0。自包含，只需要 Node.js 22 或更新版本。无网络、账号、API key、npm 或项目根目录依赖，整个目录移动到其他目录或其他电脑后仍可运行。

把 开始任务.md 交给任何 AI 软件即可。作者只写 entries/<作品代号>/。

    node tools/check-workspace.mjs
    node tools/init.mjs my-bot
    node tools/evaluate.mjs --entry my-bot --stage practice
    node tools/evaluate.mjs --entry my-bot --stage challenge --sweep version
    node tools/evaluate.mjs --entry my-bot --stage challenge --sweep full
    node tools/feedback.mjs --entry my-bot
    node tools/status.mjs --entry my-bot --parent <SHA>
    node tools/freeze.mjs --entry my-bot
    node tools/holdout.mjs --entry my-bot --candidate <SHA>
    node tools/submit.mjs --entry my-bot --candidate <SHA> [--claim-exhausted]

主持端收件：

    node tools/verify-entry.mjs <带回的 entries/my-bot 目录>
    node tools/verify-export.mjs <提交 ZIP 或 export 目录>

## 阶段

- practice：600 回合快测，三名入门陪练，四席轮转，用来快速发现明显错误。
- challenge：1,800 回合、正式执行预算。`--sweep version` 用固定板子（种子 101、尺寸 18）跑三档各 4 局，共 12 局，专门让不同版本在同一批图上直接对比；`--sweep full` 跑 9 陪练 × 3 种子 × 3 尺寸 = 27 批 = 108 局，打完覆盖门槛。同一源码、同一种子、同一尺寸、同一陪练组重复执行会直接返回原报告，不产生新实验。
- holdout：只接受已冻结源码，从 policy 指定的公开诊断池抽一个未用种子，按 24 种排列跑完，结果不因成绩好坏重抽。改稿后旧留出保留在历史里，但不再对当前稿有效。

## 陪练：9 个，分三档

| 档位 | 陪练 | 用途 |
|---|---|---|
| 入门 | 蝗虫、闪电战、铁壁 | 确认会走棋、会扩张、会守将 |
| 中位线 | 月澄、Terra、Sol | 真实竞争水平，稳定赢下才算有竞争力 |
| 强敌 | 星渡、潮汐锋、巡衡 | 能赢才算强 |

档位由九人循环赛的实测得分率决定（见 `bot-authoring/训练对手清单.json` 的 `measured_rate`），与模型或软件来源无关。

**数量本身不解决偷懒。** 真正让人忙起来的是「每个陪练打多个种子、换边打」：9 陪练 × 3 种子 × 3 尺寸 = 108 局，四席轮换让每个组合都从不同席位各打一次。这比「24 个陪练各打 1 局」有用得多。

## 门槛与交稿

门槛全部写在 bot-authoring/authoring-policy.json，工具不把数字藏在代码里。`tools/submit.mjs` 硬性检查，不达标就拒绝打包并逐条给出还差什么、该跑哪条命令：

- 最终候选至少 108 场有效挑战（27 批 × 4 局），覆盖全部 9 个陪练、3 个档位、3 个种子、3 种地图尺寸和全部四席；
- 至少 8 个**行为不同**的实测版本，每版至少 12 局挑战（动作流相同的版本不算）；
- 最终候选完成一次 24 场有效留出；
- 满足两种放行条件之一：
  - **有提升**：最终候选比首个实测版本高出 95% 二项噪声带（108 局约 ±8 分，181 局约 ±6 分）；
  - **已无法提升**：连续 9 个行为不同的版本都没有超出噪声带，交卷时显式声明 `--claim-exhausted`。

正常输局、平局或低胜率不阻止交稿。技术故障单列，不填动作、不判胜负，也不会被静默重跑成假成绩。

## 进度与诊断

`tools/status.mjs` 用进度条打印每道门槛、连续多少次没有实质提升、每个版本的历史得分率，以及下一步该跑什么。它是只读的，不改任何记录。

`tools/feedback.mjs` 把输局翻译成可操作的话：按档位和按陪练拆分，指出哪一回合被谁夺走主城、哪几局领地领先却没拿下主城；完整数字写入 `feedback/latest.md`，控制台只打印结论和「下一步建议」。

## 带回方式

- 推荐带回整个 entries/<作品代号>/，保留全部候选、报告、回放和账本。
- 或者只带回 submit 生成的可移动 ZIP。ZIP 内自带 verify-export.mjs，解压到任何目录后用 Node 运行即可核对源码 SHA、报告链、运行时版本和代表回放。
- 主持端会按正式冻结配置独立重跑，作者自报的战绩不直接成为正式成绩。

## 边界

- 这是本机受信代码工作流，不宣称 Node VM、Worker 或源码检查能隔离恶意上传。不要运行陌生人的 bot.js。
- 模型、软件、账号名称只是可选来源标签，可以匿名，不参与门槛、陪练定档或胜负计分。
- 回放是 gzip 压缩的完整逐帧动作记录，可用 node verify.mjs --replay <解压后的回放> 校验。

## 其他命令

    node tools/promote.mjs --entry my-bot --from versions/v2.js
    node tools/compare-sources.mjs --entry my-bot
    node tools/feedback.mjs --entry my-bot --parent <旧源码SHA>

promote 把选定版本复制成 bot.js 并写入账本；compare-sources 只做行为指纹诊断，不改任何记录；feedback 的 --parent 只比较两版都实际跑过的同条件。
