# 工作边界

写给在这个仓库里干活的 AI。

## 可以写的地方

```
web/                      前端
games/                    独立游戏（坦克大战、迷宫坦克）
tools/                    工具与本地竞技场
training/                 训练层代码
docs/                     文档
starter*/                 起始包（改了就重新打 ZIP 并更新哈希）
artifacts/                运行产物，不进版本库
```

## 不可以动的地方

| 文件 | 为什么 |
|---|---|
| `training/authoring-v3/ffa/workspace/engine/engine/core-runtime.js` | 冻结核心（`ffa-standard-2.0.0`），SHA `f3006fa7…`（自 1.0.0 `1b5d7deb…` 经拍板升级） |
| `**/training/core/internal.js` 及 `node-kit/engines/duel/internal.js` | 冻结核心，SHA `0378eca6…` （全仓 15 份实测一致） |
| `_kits/starter*.zip` | 已发布产物，哈希是对外承诺 |
| `_rebuild/` | 恢复素材，是证据链 |

**动核心之前先停下报告。** 核心一变，所有历史对局和所有已交的稿都作废。

## 开工前先跑

```bash
cd training/authoring-v3/ffa/workspace && node tools/check-workspace.mjs
```

必须输出 `PASS workspace integrity`，`rules cricket-arena/ffa-standard-2.0.0 · core f3006fa7…`，`files 66 · opponents 9`。
不 PASS 就先排查，不要在坏基线上继续。

## 改完自己要验

```bash
# 编码守卫（2026-11-24 起）：全库 UTF-8 + 替换符残留
node tools/check-encoding.cjs

# JS 语法
for f in web/*.js web/*/*.js; do node --check "$f"; done

# 起服务看页面
node tools/arena.cjs        # http://127.0.0.1:8100/
```

前端改动要在浏览器里实际看过，不要只靠读代码判断。

## 风格

- 颜色只用 `web/classic/web/style.css` 与 `web/site.css` 里的 CSS 变量，不要新增色值
- 衬线标题 `Georgia, 'Songti SC', SimSun, serif`（`var(--serif)`）
- 圆角用 `var(--radius)` / `var(--radius-lg)`，分隔线 `1px solid var(--line)`
- 新页面：顶部放 `<div id="site-bar" data-game="…">`，引入 `site.css` 与 `site.js`，
  组件用 `.btn` `.seg` `.chip` `.card` `.section-title`
- 类名词汇沿用现有：`.desk` `.briefing` `.arena` `.board-wrap` `.roster-side`
  `.entrant` `.mode-tabs` `.section-head` `.field-row` `.map-list` `.text-button`
  `.primary` `.brand-mark`

## 不要做的事

1. **不要递归删除。** 这个项目的前身被一次外部递归清空毁过。要删就逐个删，或者先问。
2. **不要伪造数据。** 找不到的历史赛季、回放、战绩，标注为不可恢复，不要编。
3. **不要把核心逻辑复制一份再改。** 需要不同规则就加一层包装，别动内核。
4. **不要在前端另立一套样式。** 所有页面共用同一个变量体系。

## 环境

- Node 22+
- 默认终端 **Git Bash**，PowerShell 只用于 Windows 系统操作
- 长命令带超时，不要留可能卡住的操作
- **全链路 UTF-8**（2026-11-24 起，用户级变量已写入注册表）：Python 读
  `PYTHONUTF8=1/PYTHONIOENCODING=utf-8`，git 读 `core.quotepath=false` +
  `i18n.logOutputEncoding=utf-8`，cmd 靠 HKCU Autorun 自动 65001，Git Bash
  由 `~/.bashrc` 继承。本 harness 宿主重启前，工具会话里 Bash 用
  `bash -lc` 过渡；**长中文不写内联命令**——写进 UTF-8 文件再执行，
  每次给出收工前跑 `node tools/check-encoding.cjs`。

## 提交

每个阶段一次提交，提交信息说清楚改了什么、验了什么。
`git log` 里的 `recover: surviving tree after external wipe` 是恢复起点，保留它。
