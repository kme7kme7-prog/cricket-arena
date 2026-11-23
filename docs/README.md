# 文档索引

> **重要**：`docs/` 下所有文件都在 2026-11-21 的目录清空中丢失过。
> 下面每一篇都是**按现存代码与实际行为重写**的，不是原件。
> 原文标题保留以便对照，但不要假设内容与删库前一致。

## 已重写

| 文件 | 内容 |
|---|---|
| `training-core.md` | 训练层：六局自检、挑战批、留出复核、冻结 |
| `supply-rule.md` | 《断粮》规则与实现 |
| `supply-qa.md` | 断粮规则的验收方法与实测证据 |
| `elo-ladder.md` | 天梯计分与匹配 |
| `elo-official-ab.md` | 固定对阵表 vs 持续 Elo 的取舍 |
| `local-arena.md` | 本地竞技场 `tools/arena.cjs` |
| `local-training.md` | 参赛者怎么自己跑练习 |
| `map-generation.md` | 地形分类、尺寸、平衡验证 |
| `auto-league.md` | 自动联赛的设计与现状 |
| `show1-reuse.md` | 从 Show1 搬了什么、改了什么 |
| `authoring-workspace-v3.md` | 作者工作区的边界 |
| `ffa-publication.md` | 四人混战发布包与三方哈希一致 |

## 原名存在但内容已不可恢复

这些标题出现在原 `docs/` 的清单里，但没有任何原文、也没有足够证据重写出
可信内容。**不编造，列在这里备查。**

```
handoff.md              47KB  项目交接（最重要的一份，全部丢失）
engine-survey.md        27KB  引擎调研
bulk-matches.md               批量对局
elo-topology.md               ELO 拓扑
ffa-candidate.md              四人候选
league.md                     联赛
local-match.md                本地对局
platform-performance.md       平台性能
rust-backend.md               Rust 后端
show1-arena.md                Show1 竞技场
strategy-compare.md           策略对比
training-perf.md              训练性能
```

## 其他必读

- `../README.md` —— 怎么跑起来
- `../AGENTS.md` —— 干活边界
- `../PROJECT_BRIEF.md` —— 为什么这么做
- `../HANDOFF.md` —— 恢复交接（含全部冻结哈希）
- `../_INCIDENT-20261121.md` —— 删库取证
- `../_verify/04-frontend-inventory.md` —— 每个前端文件的来源
