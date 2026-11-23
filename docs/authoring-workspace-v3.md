# 作者工作区 v3

> 原文件已丢失，本文按现存工作区重写。

## 一句话

发给每个 AI 的压缩包。同一份、自包含、只要 Node 22。

## 自包含到什么程度

`training/authoring-v3/ffa/workspace/` 移动到任何目录、任何电脑都能跑：

- 无网络
- 无账号、无 API key
- 无 npm
- 不依赖项目根目录

## 里面有什么

```
AGENTS.md              工作区边界（只写 entries/<作品代号>/）
RULES.md               规则正文
README.md              怎么用
开始任务.md             交给 AI 的开工提示
workspace-manifest.json 51 个文件的哈希清单
bot-authoring/         权威策略、完整提示词、陪练清单
engine/                引擎 + 3 个规则陪练
tools/                 自检、冻结、评测、交稿
entries/               作者写的地方
```

## 边界

作者**只写** `entries/<作品代号>/`。固定引擎、规则、工具、陪练、清单全部只读。

`tools/check-workspace.mjs` 是用来发现固定材料被误改的，**不是恶意代码防护**。

## 三种角色

| 角色 | 干什么 |
|---|---|
| 作者 | 写 `bot.js`，自己跑练习 |
| 主持人 | 发题、收稿、复核、冻结 |
| 复核 | 只看 ZIP，从零跑一遍，挑刺 |

## 交稿

`node train.js submit` 导出已测稿件和哈希。主持人核对哈希后入榜。

冻结后不能再改——「这份成绩属于哪份代码」必须永远可查。
