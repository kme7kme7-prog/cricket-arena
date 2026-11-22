# 前端重建素材包

日期：2026-11-23
目标：把 `web/` 下蛐蛐场前端恢复到 2026-11-21 删库前的样子。

---

## 一、已经原样找回的文件（无需重建）

`01_KNOWN_GOOD_RESTORED/` 里是**原始字节**，来自
`~/.codex/worktrees/generals-release/Show1/public/generals/web`，
已复制回 `web/classic/web/`，并逐字节校验一致。

| 文件 | 大小 | 说明 |
|---|---|---|
| `app.js` | 26,605 | 经典版主逻辑 |
| `style.css` | 20,893 | 全套视觉基调（纸张/墨绿/赭红） |
| `tutorial.js` | 13,534 | 教学流程 |
| `lessons.js` | 9,675 | 课程数据 |
| `render.js` | 8,065 | 棋盘绘制 |
| `tutorial.css` | 6,473 | 教学样式 |
| `lesson-motion.js` | 3,002 | 教学动画 |

`render.js` / `style.css` / `tutorial.css` 三个的 SHA-256 也与
`Generals-参赛工作区-v1.2.zip` 内的同文件完全一致，可交叉印证。

**注意**：这批是 10-16 的版本。cricket-arena 在 11-18 之后又改过，
所以它们是「高度接近的基底」，不是删库前最后一刻的字节。

---

## 二、对话记录里的证据（`02_CONVERSATION_EVIDENCE/`）

严格提取，只保留真正写 `web/` 文件的命令，共 7 条：

| 编号 | 时间 | 类型 | 内容 |
|---|---|---|---|
| 01–03 | 11-18 19:07–19:18 | PATCH | `app.js` 的字符串替换 |
| 04 | 11-19 23:32 | PATCH+正文 | `index.html` 上半部 **5,688 字符正文** |
| 05 | 11-19 23:33 | **FULL-BODY** | `style.css` 完整正文 5,494 字符 |
| 06 | 11-19 23:36 | PATCH | `classic/index.html`、`classic/web/app.js` |
| 07 | 11-20 14:51 | PATCH | `ladder/style.css` |

### 关键限制（必读）

1. **对话里没有一次从零开始的完整写入**。每个文件第一次出现都是 `Replace` 补丁，
   说明基底文件在对话开始前就已存在。
2. **工具读取结果被截断在 8,192 字符**（日志标记 `[tool result truncated: stored first 8KB]`）。
   超过 8KB 的文件不可能从对话里完整还原。
3. 所以正确做法是：**拿 `01_KNOWN_GOOD_RESTORED` 里的同名文件当基底，
   再按 01→07 顺序应用补丁**，不要凭空生成。

---

## 三、仍然缺失、只能重建的部分

这些在磁盘上找不到原件，对话里也没有完整正文：

- `web/index.html`（8,661）— 但 04 号素材有 5,688 字符的上半部正文，可用
- `web/app.js`（33,932）— cricket-arena 版比 26,605 的基底多约 7K
- `web/show1-board.js`（7,333）
- `web/watch-events.js`（2,131）
- `web/ladder/style.css`（28,794）、`web/ladder/ui.js`（10,778）、`web/ladder/index.html`（3,995）
- `web/ffa/index.html`（2,285）、`web/ffa/ui.js`（4,115）、`web/ffa/style.css`（1,737）
- `web/classic/index.html`（7,269）、`web/classic/web/app.js`（28,644）
- `web/classic/bots/*`（trial-astra-high、trial-luna6-max 等）

### 重建时的风格基准

直接读 `01_KNOWN_GOOD_RESTORED/style.css` 的变量体系，不要另立风格：

```
明色  --paper #f1efe5   --panel #f9f7ed   --ink #35483e   --muted #7c8373
      --line  #d2d5c6   --soft  #e5e8da   --accent #ae6249 --green #425d48
暗色  --paper #1f2b26   --panel #26362d   --ink #e2e6d5
```

- 米黄纸张 + 墨绿 + 赭红
- 衬线标题：Georgia / 'Songti SC' / SimSun
- 无圆角：`border-radius: 3px`
- 细线分隔 `1px solid var(--line)`
- 类名风格：`.desk` `.briefing` `.roster-side` `.entrant` `.arena` `.board-wrap`
  `.mode-tabs` `.section-head` `.field-row` `.map-list`

### 页面结构（从 04 号素材的 index.html 正文可见）

```
<header> brand / header-caption / header-actions
<main>   .briefing (左) + .arena (中) + .roster-side (右)
          中间含 canvas#board、.board-edges、.arena-bottom、.legend
<footer> 状态点 / footer-actions
```

脚本依赖顺序：`show1-board.js` → `watch-events.js` → `app.js`，
样式依赖：`/classic/web/style.css` → `/style.css`。

主题存在 `localStorage['aob-theme']`，值 `paper` / `ink` / `system`，
写到 `<html data-theme>`。
