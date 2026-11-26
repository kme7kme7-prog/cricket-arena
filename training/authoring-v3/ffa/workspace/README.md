# 将军棋四人参赛工作区 v3（guided v1）

规则 cricket-arena/ffa-standard-1.0.0。自包含，只需要 Node.js 22 或更新版本。无网络、账号、API key、npm 或项目根目录依赖，整个目录移动到其他目录或其他电脑后仍可运行。

把 开始任务.md 交给任何 AI 软件即可。作者只写 entries/<作品代号>/。

## 主流程

    node tools/check-workspace.mjs
    node tools/init.mjs my-bot
    node tools/evaluate.mjs --entry my-bot --stage challenge --sweep version
    node tools/feedback.mjs --entry my-bot
    node tools/status.mjs --entry my-bot
    node tools/export.mjs --entry my-bot

主持端收件：

    node tools/verify-entry.mjs <带回的 entries/my-bot 目录>
    node tools/verify-export.mjs <导出 ZIP 或 export 目录>

`export` 会自动冻结候选并复用/补跑留出。`freeze` 与 `holdout` 仍保留为高级/内部命令，正常参赛文档不要求手工运行。旧 `submit` 只是兼容入口，会转到 `export`。

## 竞争现实

你的对手不是 starter，也不是陪练。正式比赛里，你的作品会和其他独立 AI 作者交付的作品同场排名；评审只看最终 bot 的实际强度。

这里没有预算压力，也没有人会因为快速完成而加分。迭代几十轮、跑几百局是正常的。第一版能跑只说明训练可以开始，不说明任务完成。

不要防御性缩小目标：为了避免出错而写一个保守、简单、只满足接口的能动能输的版本，然后把它包装成完成品。这不是交付，而是放弃竞争。

快速交出“符合题目要求但不是你能写出的最强版本”是明确失败模式。

## 阶段

- practice：600 回合快测，三名入门陪练，四席轮转，用来快速发现明显错误；可额外运行，不是主流程的必填仪式。
- challenge：1,800 回合、正式执行预算。`--sweep version` 用固定板子（种子 101、尺寸 18）跑三档各 4 局，共 12 局，专门让不同版本在同一批图上直接对比；`--sweep full` 跑 9 陪练 × 3 种子 × 3 尺寸 = 27 批 = 108 局，是最终候选完整测量所需的核心证据。同一源码、同一种子、同一尺寸、同一陪练组重复执行会直接返回原报告，不产生新实验。
- holdout：只接受已冻结源码，从 policy 指定的公开诊断池抽一个未用种子，按 24 种排列跑完，结果不因成绩好坏重抽。`export` 会自动处理；改稿后旧留出保留在历史里，但不再对当前稿有效。

## 陪练：9 个，分三档

| 档位 | 陪练 | 用途 |
|---|---|---|
| 入门 | 蝗虫、闪电战、铁壁 | 确认会走棋、会扩张、会守将 |
| 中位线 | 月澄、Terra、Sol | 真实竞争水平，稳定赢下才算有竞争力 |
| 强敌 | 星渡、潮汐锋、巡衡 | 能赢才算强 |

档位由九人循环赛的实测得分率决定（见 `bot-authoring/训练对手清单.json` 的 `measured_rate`），与模型或软件来源无关。

**数量本身不解决偷懒。** 真正有用的是「每个陪练打多个种子、换边打」：9 陪练 × 3 种子 × 3 尺寸 = 108 局，四席轮换让每个组合都从不同席位各打一次。这比「24 个陪练各打 1 局」有用得多。

## 证据与导出

门槛数字全部写在 bot-authoring/authoring-policy.json，工具不把数字藏在代码里。guided v1 中这些数字不是无意义的形式圈数，而是主持端信任结果所需的证据：

- 最终候选至少 108 场有效挑战（27 批 × 4 局），覆盖全部 9 个陪练、3 个档位、3 个种子、3 种地图尺寸和全部四席；
- 至少 5 个**行为不同**的实测版本，每版至少 12 局挑战（动作流相同的版本不算）；
- 最终候选完成一次 24 场有效留出；
- 最终测量与留出没有技术故障。

证据不足时，`node tools/export.mjs --entry my-bot` 不会假装 ready：它不会生成正常交付包，而会列出缺失证据和下一条命令。只有在主持端明确要求复核实验时，才使用 `--force`；这种包会在 manifest、receipt 和控制台明确写 `ready:false`、`forced:true`，不能被包装成 ready。

改进/plateau 仍用 95% 二项噪声带计算，并作为 `improved`、`plateau` 或 `inconclusive` 写入状态与导出材料；它们是帮助主持端理解版本轨迹的证据，不再是必须证明的交付条件。

正常输局、平局或低胜率不阻止导出。技术故障单列，不填动作、不判胜负，也不会被静默重跑成假成绩。

## 迭代记录

每个有意义的版本都要在 `strategy.md` 和/或 `iteration-log.jsonl` 里记录：

    假设 → 改动 → 结果 → 下一个假设

主持端复核会读这些记录。请写清为什么改、实际发生了什么、下一步为什么值得/不值得继续；不要只留一串无法解释的 SHA。

通常只要还有一个具体、未试过的假设，或最近版本仍有噪声带之外的实质提升，就应该继续。合理的收手状态是：强敌档表现稳定且有竞争力、完整 sweep 与留出干净；或者至少 5 个行为上不同的认真尝试都没有超出噪声，日志能解释试过什么。这是判断建议，不是仪式性证明。

## 进度与诊断

`tools/status.mjs` 默认选择当前 bot.js 的 SHA（也可 `--candidate`，`--parent` 只是兼容别名），打印：

- `== 竞争力 ==`：practice/challenge 总体和三档得分率；没有数据就写 `-`，不编数字；
- `== 迭代证据 ==`：行为不同版本、版本轨迹、连续无提升 streak、历史最好和改进/plateau/inconclusive；
- `== 交付准备 ==`：完整 sweep、覆盖、留出、故障和 ready/incomplete；
- `== 诊断摘要 ==` 与 `== 下一步 ==`。

`tools/feedback.mjs` 把输局翻译成可操作的话：按档位和按陪练拆分，指出哪一回合被谁夺走主城、哪几局领地领先却没拿下主城；完整数字写入 `feedback/latest.md`，控制台只打印结论和「下一步建议」。

## 带回方式

- 推荐带回整个 entries/<作品代号>/，保留全部候选、报告、回放和账本。
- 或者只带回 export 生成的可移动 ZIP。ZIP 内自带 verify-export.mjs，解压到任何目录后用 Node 运行即可核对源码 SHA、报告链、运行时版本、ready/forced 标记和代表回放。
- 主持端会按正式冻结配置独立重跑，作者自报的战绩不直接成为正式成绩。

## 边界

- 这是本机受信代码工作流，不宣称 Node VM、Worker 或源码检查能隔离恶意上传。不要运行陌生人的 bot.js。
- 模型、软件、账号名称只是可选来源标签，可以匿名，不参与测量、陪练定档或胜负计分。
- 回放是 gzip 压缩的完整逐帧动作记录，可用 node verify.mjs --replay <解压后的回放> 校验。

## 其他命令

    node tools/promote.mjs --entry my-bot --from versions/v2.js
    node tools/compare-sources.mjs --entry my-bot
    node tools/feedback.mjs --entry my-bot --parent <旧源码SHA>
    node tools/freeze.mjs --entry my-bot
    node tools/holdout.mjs --entry my-bot --candidate <SHA>

promote 把选定版本复制成 bot.js 并写入账本；compare-sources 只做行为指纹诊断，不改任何记录；feedback 的 --parent 只比较两版都实际跑过的同条件。freeze/holdout 是高级命令，正常交付直接用 export。
