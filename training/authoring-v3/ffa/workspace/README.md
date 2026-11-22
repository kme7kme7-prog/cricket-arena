# 将军棋四人参赛工作区 v3

规则 cricket-arena/ffa-standard-1.0.0。自包含，只需要 Node.js 22 或更新版本。无网络、账号、API key、npm 或项目根目录依赖，整个目录移动到其他目录或其他电脑后仍可运行。

把 开始任务.md 交给任何 AI 软件即可。作者只写 entries/<作品代号>/。

    node tools/check-workspace.mjs
    node tools/init.mjs my-bot
    node tools/evaluate.mjs --entry my-bot --stage practice
    node tools/evaluate.mjs --entry my-bot --stage challenge --seed 101 --size 14 --opponents luna6,terra56,sol6
    node tools/feedback.mjs --entry my-bot
    node tools/freeze.mjs --entry my-bot
    node tools/holdout.mjs --entry my-bot --candidate <SHA>
    node tools/status.mjs --entry my-bot --parent <SHA>
    node tools/submit.mjs --entry my-bot --candidate <SHA>

主持端收件：

    node tools/verify-entry.mjs <带回的 entries/my-bot 目录>
    node tools/verify-export.mjs <提交 ZIP 或 export 目录>

## 阶段

- practice：600 回合快测，三名基础陪练，四席轮转，用来快速发现明显错误。
- challenge：1,800 回合、正式执行预算、三名固定公开陪练。默认四席轮转；加 --mode all 做同一张图的 24 种排列。同一源码、同一种子、同一尺寸、同一陪练组重复执行会直接返回原报告，不产生新实验。
- holdout：只接受已冻结源码，从 policy 指定的公开诊断池抽一个未用种子，按 24 种排列跑完，结果不因成绩好坏重抽。改稿后旧留出保留在历史里，但不再对当前稿有效。

## 门槛与交稿

门槛全部写在 bot-authoring/authoring-policy.json，工具不把数字藏在代码里：

- 至少 4 个实际跑过挑战的不同源码 SHA；
- 最终候选至少 96 场本人无技术故障的有效挑战局，覆盖至少 2 个公开对手组、6 个种子和全部四席；
- 最终候选完成一次 24 场有效留出；
- 最多 32 个已冻结候选。

正常输局、平局或低胜率不阻止交稿。技术故障单列，不填动作、不判胜负，也不会被静默重跑成假成绩。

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
