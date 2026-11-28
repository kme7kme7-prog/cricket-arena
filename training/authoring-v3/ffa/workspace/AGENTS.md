# 工作区边界

先读客观机制速查 [MECHANICS.md](MECHANICS.md)：它集中记录 `cricket-arena/ffa-standard-2.0.0` 的地图、动作、结算、斩将继承、决战时刻与预算事实。

## 这是一场比赛，不是一次性任务

你的对手不是 starter，也不是陪练。正式比赛里，你的作品会和其他独立 AI 作者交付的作品同场排名；评审只看最终 bot 的实际强度。

这里没有预算压力，也没有人会因为快速完成而加分。迭代几十轮、跑几百局是正常的。第一版能跑只说明训练可以开始，不说明任务完成。

不要防御性缩小目标：为了避免出错而写一个保守、简单、只满足接口的能动能输的版本，然后把它包装成完成品。这不是交付，而是放弃竞争。快速交出“符合题目要求但不是你能写出的最强版本”是明确失败模式。

## 统一工作循环

```
改 bot.js
node tools/check-bot.mjs --entry <作品>                                      # 秒级协议/行为校验；默认 (101,14)+(202,18) 双配置
node tools/evaluate.mjs --entry <作品> --stage challenge --sweep version     # 12 局固定板冒烟/灾难探测，不作强度定论
node tools/evaluate.mjs --entry <作品> --stage challenge --sweep iteration   # 36 局 3×3 拉丁方，日常综合尺子
node tools/evaluate.mjs --entry <作品> --stage challenge --focus <spec>      # 定向假设检验，例如 size=14,tier=strong 或 opponent=warden
node tools/compare.mjs --entry <作品> --a best --b current                   # 同图同席位 paired A/B + 分桶 diff
node tools/feedback.mjs --entry <作品>                                       # 淘汰桶、客观败因、逐对手死因、行为指纹
node tools/status.mjs --entry <作品>                                         # 竞争力、scope 轨迹、交付准备、下一步
node tools/inspect-replay.mjs --replay <path> --turn <N> --seat <S>          # 官方回放查看与席位视角重建
node tools/inspect-replay.mjs --replay <path> --timeline --json --every 25   # 结构化资源时间线
```

确认提升或定稿升级：

```
node tools/evaluate.mjs --entry <作品> --stage challenge --sweep full        # 108 局全量
node tools/export.mjs --entry <作品>                                         # [1/6]~[6/6]；自动冻结并复用/补跑 36 局留出
node tools/verify-export.mjs --entry <作品>                                  # 校验最新导出；位置参数 <zipOrDir> 仍兼容
```

完整初始化主流程：

```
node tools/check-workspace.mjs
node tools/init.mjs my-bot
node tools/check-bot.mjs --entry my-bot
node tools/evaluate.mjs --entry my-bot --stage challenge --sweep version
node tools/evaluate.mjs --entry my-bot --stage challenge --sweep iteration
node tools/feedback.mjs --entry my-bot
node tools/status.mjs --entry my-bot
```

测量分三层：`version` 12 局固定板只作冒烟/灾难探测；`iteration` 36 局 **3×3 拉丁方**覆盖全部 9 个 `(seed,size)` 格子、每档覆盖全种子全尺寸，是日常迭代决策信号；`full` 108 局全量是交付测量。`--focus` 用于假设检验，不取代综合尺子。值得升级 full 的信号：iteration/focus 有稳定的噪声外 paired 提升、结构性版本准备定稿、固定板窄口径结果需要验证，或最终候选还差覆盖证据。

评测自动跨批次并行（`--jobs` 1–16），不要手写多进程。侧挂 harness 可探索但不计官方证据。

`practice` 仅作初次连通性热身：确认能加载、能返回动作、能跑完；它不是交付门槛。开始 challenge 后不必再跑。

导出期间不要并发修改 `entries/<作品代号>/`：`bot.js`、`strategy.md`、`iteration-log.jsonl` 与报告链会在打包前重新读取并核对，同时编辑可能破坏证据一致性。

## `--focus` 速查

支持且只支持 `seed`、`size`、`tier`、`opponent` 四个 key，写法是逗号分隔 `key=value`。不要再叠加 `--sweep/--tier/--opponents/--seed/--size`。

- 单条件 `seed=101`、`size=14`、`tier=strong`、`opponent=warden`：各 9 批 / 36 局。
- 双条件如 `size=14,tier=strong`、`seed=101,size=14`、`seed=101,opponent=warden`、`opponent=warden,size=14`：各 3 批 / 12 局。
- 三条件如 `seed=101,size=14,tier=strong` 或 `seed=101,size=14,opponent=warden`：1 批 / 4 局。

`opponent` 必须在固定陪练名单内，并使用它所在档的三人组；不会把另外两名陪练移出四人局。`focus` 的结果要和 `compare` 的同条件 paired diff、分桶 diff 一起读，不能替代 `iteration` 或 `full`。

## 时间预算与成本

没有强制硬时间截断。默认 4 小时软预算只用于防死循环：后半程、剩 30 分钟、剩 15 分钟和超时后，`evaluate`/`feedback`/`status` 会给收敛提醒，但不限制操作。

典型成本按局数估计：`check-bot` 秒级；`version` 12 局；`iteration` 36 局；`focus` 4–36 局；`full` 108 局；`export` 在证据齐全时主要冻结/整理/压缩，若补跑留出则额外 36 局。v1.4 留出是 **3 尺寸 × 3 档 × 4 席 rotate = 9 批 36 局**，9 批并行约 1 分钟，含分档/分尺寸/逐对手与 95% 噪声带。

## 评分口径、Scope 与 Plateau

- 官方三档等批量测量中，总体分等价于入门/中位线/强敌三档等权平均。入门档容易拉高总分；真实竞争力重点看中位线、强敌和 **实战均分（中位线+强敌）**。
- `status` 按 **全量 / 分层 / 窄板** 分组展示版本轨迹并维护独立最佳，每行标出 paired/unpaired。全量存在时它是主导 benchmark；窄板极值不作基准。
- paired 是同种子、同尺寸、同对手组、同席位逐局差值；unpaired 只说明重叠不足，结论弱。
- **证据平台期 ≠ 强度满意**。plateau 只是版本轨迹证据，不代表已经够强。微小调参若行为差异不足阈值会标为 `near-duplicate` 且不推进 plateau streak；动作流完全一致是 `duplicate`。真到平台期应换结构性假设，并用 `--focus` + `compare` 验证。

`status` 与导出包 `iteration-summary.md` 区分两个概念：

- **统计确认基准（noise-confirmed benchmark）**：只有超出 95% 噪声带的提升才推进，是 plateau streak 的基准。
- **最高实测名义分（nominal best）**：同 scope 名义得分最高的版本，不要求噪声确认。

新候选名义分更高但未超噪声带时，`nominalBest` 指向新候选而 `benchmark` 保持原确认基准；这不是互相矛盾。

## 陪练源码的可执行边界

允许吸收概念，禁止克隆结构。

**允许的例子**：读到“陪练会估计攻城回本周期”后，合上源码，用自己的二维网格缓存、自己的增量更新和自己的参数写一个完全不同的经济评估；或理解“主城被斩会滚雪球”后，自行设计防线风险指标。

**禁止的例子**：复制陪练的函数体后改变量名；保留其主循环/评分分支骨架只调几个常数；照搬同一段城市评分、扩张优先级或调参表再改注释和格式。判断标准：合上书能自己写出来的是理解，照着抄的是克隆。交付的是独立作品，克隆陪练按作弊处理。

## 证据，而不是形式主义圈数

- 最终候选 **108 局有效挑战**（9 陪练 × 3 种子 × 3 尺寸，四席轮换）让测量不被单图、单席位或单对手带偏。
- **5 个行为不同的实测版本**，每版至少 12 局挑战，是主持端判断你认真迭代过的证据下限。只改注释、空格或变量名而动作流相同，不算新版本。
- **36 局全口径并行留出**验证最终字节在未参与日常固定板调参的排列上仍稳定。
- 改进或 plateau 用噪声带统计并报告为 `improved` / `plateau` / `inconclusive`；这是证据，不是必须证明的交付条件。

每个有意义的版本都在 `strategy.md` 和/或 `iteration-log.jsonl` 记录：假设 → 改动 → 结果 → 下一个假设。主持端复核会读这些记录。

通常只要还有未试过的具体假设，或版本仍在噪声带之外改善，就继续。合理收手：强敌档表现稳定且有竞争力、完整 sweep 与留出干净；或至少 5 个行为不同的认真尝试均无噪声外改善且日志解释清楚。这是指导，不是仪式证明。

## 可以写的地方

- 只写 `entries/<作品代号>/`。固定引擎、规则、工具、公开陪练和清单只读。
- 不读取父目录、其他作者工作区、项目根或网络。命令只用相对路径和 Node.js。
- 工作区不绑定任何 AI 软件、账号、API key 或供应商额度。

## 边界与诚信

- `tools/check-workspace.mjs` 用来发现固定材料误改，不是恶意代码防护。
- 不修改陪练名单或固定哈希。正常输局不阻止交稿，技术故障必须单列。
- 不要为了通过检查而放宽 `authoring-policy.json`——那是作弊，主持端会用正式配置重跑。
- 交付由 `tools/export.mjs` 生成，主持端会独立重跑。`--force` 只用于主持复核实验，包会明确 `ready:false`、`forced:true`。
- 不修改引擎、规则、工具、`workspace-manifest.json`。不做 git 操作。不编造未运行战绩。

## 陪练分三档

- **入门**（蝗虫、闪电战、铁壁）：确认你会走棋、会扩张、会守将。打不过说明基础动作有错。
- **中位线**（月澄、岩脊、余烬）：真实竞争水平。稳定赢下这一档才算有竞争力。
- **强敌**（星渡、潮汐锋、巡衡）：能赢才算强。输给这一档正常，但要看清楚输在哪个环节。