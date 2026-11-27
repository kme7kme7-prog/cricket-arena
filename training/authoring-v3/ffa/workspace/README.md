# 将军棋四人参赛工作区 v3（guided v1.3）

规则 `cricket-arena/ffa-standard-1.0.0`。自包含，只需要 Node.js 22 或更新版本。无网络、账号、API key、npm 或项目根目录依赖，整个目录移动到其他目录或其他电脑后仍可运行。

把 `开始任务.md` 交给任何 AI 软件即可。作者只写 `entries/<作品代号>/`。

## 统一主流程

```
node tools/check-workspace.mjs
node tools/init.mjs my-bot
node tools/check-bot.mjs --entry my-bot
node tools/evaluate.mjs --entry my-bot --stage challenge --sweep version
node tools/evaluate.mjs --entry my-bot --stage challenge --sweep iteration
node tools/evaluate.mjs --entry my-bot --stage challenge --focus size=14,tier=strong
node tools/compare.mjs --entry my-bot --a best --b current
node tools/feedback.mjs --entry my-bot
node tools/status.mjs --entry my-bot
node tools/inspect-replay.mjs --replay <回放.json.gz> --turn <N> --seat <S>
node tools/evaluate.mjs --entry my-bot --stage challenge --sweep full
node tools/export.mjs --entry my-bot
```

统一语义：

- `check-bot`：秒级结构化协议校验，抓越界、非法方向、非 canonical wait、空走/无效移动与单步耗时。改完代码先跑。
- `--sweep version`：固定板 12 局，只作冒烟/灾难探测，不作强度定论。
- `--sweep iteration`：36 局 **3×3 拉丁方**，三档的 seed-size 配对错开，整体覆盖全部 9 个 `(seed,size)` 格子；这是日常综合尺子。
- `--focus <spec>`：定向假设检验，例如 `size=14`、`tier=strong`、`size=14,tier=strong`、`opponent=sol61`。
- `compare`：同种子、同尺寸、同对手组、同席位逐局 paired A/B，并输出分桶 diff；`--a/--b` 可写 sha 前缀、`best`、`prev`、`current`。
- `feedback`：淘汰回合桶、客观败因分类、逐对手死因、行为指纹与下一步建议；`latest.md` 严格只诊断当前目标候选。
- `inspect-replay`：官方回放查看与席位视角重建；也可 `--entry <name> --batch <batchIdOrDir> --game <gameId>` 定位。
- `--sweep full`：108 局全量，确认提升或定稿升级时运行。
- `export`：分阶段 `[1/6]`~`[6/6]` 打印进度；自动冻结候选并复用/补跑 24 局留出，留出每 15 秒输出心跳。

`export` 生成的 ready 包才是正常交付路径。证据不足时它会列出缺什么；`--force` 只用于主持复核实验，包会明确 `ready:false`、`forced:true`。`freeze` 与 `holdout` 是高级/内部命令，旧 `submit` 只是兼容入口。

主持端收件：

    node tools/verify-entry.mjs <带回的 entries/my-bot 目录>
    node tools/verify-export.mjs <导出 ZIP 或 export 目录>

## 竞争现实

你的对手不是 starter，也不是陪练。正式比赛里，你的作品会和其他独立 AI 作者交付的作品同场排名；评审只看最终 bot 的实际强度。

这里没有预算压力，也没有人会因为快速完成而加分。迭代几十轮、跑几百局是正常的。第一版能跑只说明训练可以开始，不说明任务完成。

不要防御性缩小目标：为了避免出错而写一个保守、简单、只满足接口的能动能输的版本，然后把它包装成完成品。这不是交付，而是放弃竞争。快速交出“符合题目要求但不是你能写出的最强版本”是明确失败模式。

## 阶段与测量

- practice：600 回合快测，三名入门陪练，四席轮转，用来快速发现明显错误；可额外运行，不是主流程的必填仪式。
- challenge：1,800 回合正式执行预算。`version` 12 局固定板只作冒烟；`iteration` 36 局拉丁方是日常迭代信号；`full` 108 局（9 陪练 × 3 种子 × 3 尺寸）是最终候选完整测量所需的核心证据。同一源码、同一种子、同一尺寸、同一陪练组重复执行会命中缓存。
- holdout：只接受已冻结源码，从 policy 指定的公开诊断池抽一个未用种子，按 24 种排列跑完，结果不因成绩好坏重抽。`export` 会自动处理；改稿后旧留出保留在历史里，但不再对当前稿有效。

评测跨批次自动并行，`--jobs N` 可指定 1–16。不要手写多进程拆批跑。

## 陪练：9 个，分三档

| 档位 | 陪练 | 用途 |
|---|---|---|
| 入门 | 蝗虫、闪电战、铁壁 | 确认会走棋、会扩张、会守将 |
| 中位线 | 月澄、Terra、Sol | 真实竞争水平，稳定赢下才算有竞争力 |
| 强敌 | 星渡、潮汐锋、巡衡 | 能赢才算强 |

档位由九人循环赛的实测得分率决定（见 `bot-authoring/训练对手清单.json` 的 `measured_rate`），与模型或软件来源无关。三名基础陪练使用旧 Show1 一维接口；其余六名使用现代五整数接口，清单里的 `api` 字段是真实接口。

## 评分口径、Scope 与 Plateau

在官方三档等批量测量中，总体分等价于三档等权平均。入门档容易拉高总分；真实竞争力请重点看中位线、强敌和 **实战均分（中位线+强敌）**。若混入 focus 或自定义对手批次，总体行只是已记录局的汇总，不要跨口径比较。

`status` 按 **全量 / 分层 / 窄板** 分组展示版本轨迹并维护独立最佳，每行标出 `paired(n局)` 或 `unpaired`、噪声带、`duplicate` / `near-duplicate`。全量存在时它是主导 benchmark；窄板极值不作基准。paired 用同条件逐局差值，unpaired 说明重叠不足。

**证据平台期 ≠ 强度满意**。微小调参若行为差异不足阈值会标为 `near-duplicate`，不推进 plateau streak；动作流完全一致是 `duplicate`。真到平台期应换结构性假设，并用 `--focus` 加 `compare` 验证。

## 时间预算与成本

没有强制硬时间截断。默认 4 小时软预算只是防死循环提醒：后半程、剩 30 分钟、剩 15 分钟和超时后，`evaluate`/`feedback`/`status` 会给收敛提示，但不限制操作。

典型成本按局数估计，墙钟时间取决于 CPU、`act` 单步耗时与并行度：`check-bot` 秒级；`version` 12 局；`iteration` 36 局；`focus` 4–36 局；`full` 108 局；`export` 在证据齐全时主要做冻结、整理和压缩，若补跑留出则额外 24 局，通常数分钟到十几分钟。

## 证据与导出

门槛数字全部写在 `bot-authoring/authoring-policy.json`。guided v1.3 中这些数字不是形式圈数，而是主持端信任结果所需的证据：

- 最终候选至少 108 场有效挑战（27 批 × 4 局），覆盖全部 9 个陪练、3 个档位、3 个种子、3 种地图尺寸和全部四席；
- 至少 5 个**行为不同**的实测版本，每版至少 12 局挑战；
- 最终候选完成一次 24 场有效留出；
- 最终测量与留出没有技术故障。

改进/plateau 仍用噪声带统计，并作为 `improved`、`plateau` 或 `inconclusive` 写入状态与导出材料；它们是帮助主持端理解版本轨迹的证据，不是必须证明的交付条件。正常输局、平局或低胜率不阻止导出。技术故障单列，不填动作、不判胜负，也不会被静默重跑成假成绩。

## 进度与诊断

`node tools/status.mjs --entry my-bot` 默认选择当前 `bot.js` 的 SHA（也可 `--candidate`，`--parent` 只是兼容别名），打印竞争力、迭代证据、交付准备、诊断摘要和下一步。

`node tools/feedback.mjs --entry my-bot` 把输局翻译成可操作的话：按档位和按陪练拆分，淘汰回合分布，突发斩将/经济滚雪球/中后期缠斗/上限未收割等客观败因，行为指纹，以及可直接复制的 `inspect-replay` 复盘命令。完整数字写入 `feedback/latest.md`，且严格只诊断当前目标候选（默认当前 `bot.js`，可用 `--source` 改选）。

## 迭代记录

每个有意义的版本都要在 `strategy.md` 和/或 `iteration-log.jsonl` 里记录：

    假设 → 改动 → 结果 → 下一个假设

主持端复核会读这些记录。通常只要还有一个具体、未试过的假设，或最近版本仍有噪声带之外的实质提升，就应该继续。合理收手状态是：强敌档表现稳定且有竞争力、完整 sweep 与留出干净；或者至少 5 个行为上不同的认真尝试都没有超出噪声，日志能解释试过什么。

## 带回方式

- 推荐带回整个 `entries/<作品代号>/`，保留全部候选、报告、回放和账本。
- 或者只带回 export 生成的可移动 ZIP。ZIP 内自带 `verify-export.mjs`，解压到任何目录后用 Node 运行即可核对源码 SHA、报告链、运行时版本、ready/forced 标记和代表回放。
- 主持端会按正式冻结配置独立重跑，作者自报的战绩不直接成为正式成绩。

## 边界

- 这是本机受信代码工作流，不宣称 Node VM、Worker 或源码检查能隔离恶意上传。不要运行陌生人的 `bot.js`。
- 模型、软件、账号名称只是可选来源标签，可以匿名，不参与测量、陪练定档或胜负计分。
- 回放是 gzip 压缩的完整逐帧动作记录，可用 `node verify.mjs --replay <回放.json.gz>` 校验。
- 不要修改引擎、陪练、规则、工具、`authoring-policy.json` 或 `workspace-manifest.json`。

## 其他命令

    node tools/promote.mjs --entry my-bot --from versions/v2.js
    node tools/compare-sources.mjs --entry my-bot
    node tools/feedback.mjs --entry my-bot --parent <旧源码SHA前缀>
    node tools/freeze.mjs --entry my-bot
    node tools/holdout.mjs --entry my-bot --candidate <SHA>

`promote` 把选定版本复制成 `bot.js` 并写入账本；`compare-sources` 只做行为指纹诊断；`feedback --parent` 只比较两版都实际跑过的同条件。`freeze`/`holdout` 是高级命令，正常交付直接用 `export`。
