# 前端恢复情况总表

生成时间：2026-11-23
项目：`D:\Workspace\cricket-arena`

---

## 一、已原样恢复（真实原始字节）

这 7 个文件从
`~/.codex/worktrees/generals-release/Show1/public/generals/web` 复制而来，
已放入 `web/classic/web/`，逐字节校验通过。

| 文件 | 大小 | 状态 |
|---|---:|---|
| `app.js` | 26,605 | ✅ 语法检查通过 |
| `style.css` | 20,893 | ✅ 与 v1.2 ZIP 中同文件 SHA 一致 |
| `tutorial.js` | 13,534 | ✅ 语法检查通过 |
| `lessons.js` | 9,675 | ✅ 语法检查通过 |
| `render.js` | 8,065 | ✅ 与 v1.2 ZIP 中同文件 SHA 一致 |
| `tutorial.css` | 6,473 | ✅ 与 v1.2 ZIP 中同文件 SHA 一致 |
| `lesson-motion.js` | 3,002 | ✅ |

> 这批是 2026-10-14 / 10-16 的版本。cricket-arena 在 11-18 之后还有增量修改，
> 所以它们高度接近删库前状态，但不是最后一刻的字节。

---

## 二、可用素材（对话记录里的真实内容）

路径：`_rebuild/frontend/02_CONVERSATION_EVIDENCE/`

| 编号 | 时间 | 内容 | 价值 |
|---|---|---|---|
| 04 | 11-19 23:32 | `BODY__index_html_upper.html` | **6,063 字节完整 HTML 上半部**（header + 左中右三栏全部结构） |
| 05 | 11-19 23:33 | `BODY__style.css` | style.css 全文 5,494 字符 |
| 01–03 | 11-18 | `COMMAND.txt` | app.js 的 8 组 Replace 补丁 |
| 06 | 11-19 23:36 | `COMMAND.txt` | classic-web app.js 的 3 组补丁 |
| 07 | 11-20 14:51 | `COMMAND.txt` | ladder/style.css 的 2 组补丁 |

**04 号那份 HTML 是最有价值的素材**：它包含完整的 `<head>`、`<header>`、
左侧 `.briefing`、中间 `.arena`、右侧 `.roster-side` 和 `.tile-readout` 的结构，
只有底部 footer 和部分联赛区段缺失。

---

## 三、仍然缺失，需要重建

| 文件 | 原大小 | 可用素材 |
|---|---:|---|
| `web/index.html` | 8,661 | 04 号素材有上半部约 6K，补 footer + 联赛区即可 |
| `web/app.js` | 33,932 | 以 26,605 的 `classic/web/app.js` 为基底 + 01–03 补丁 |
| `web/style.css` | 5,496 | 05 号素材有全文（但可能是当时的旧版） |
| `web/show1-board.js` | 7,333 | 无，需按 canvas 棋盘职责重写 |
| `web/watch-events.js` | 2,131 | 无 |
| `web/ladder/style.css` | 28,794 | 07 号补丁 |
| `web/ladder/ui.js` | 10,778 | 无 |
| `web/ladder/index.html` | 3,995 | 无 |
| `web/ffa/index.html` | 2,285 | 无 |
| `web/ffa/ui.js` | 4,115 | 无 |
| `web/ffa/style.css` | 1,737 | 无 |
| `web/classic/index.html` | 7,269 | 06 号补丁 + 04 号结构参考 |
| `web/classic/bots/*` | 各 3–12K | 无 |

---

## 四、重建规则（给 deepseek）

1. **先复制，后补**。能拷贝的 7 个文件已经就位，不要重写它们。
2. **风格只看 `style.css`**。变量体系：
   ```
   --paper #f1efe5  --panel #f9f7ed  --ink #35483e  --muted #7c8373
   --line #d2d5c6   --soft #e5e8da   --accent #ae6249  --green #425d48
   暗色 --paper #1f2b26  --panel #26362d  --ink #e2e6d5
   ```
   米黄纸张 + 墨绿 + 赭红，衬线标题（Georgia / Songti SC / SimSun），
   `border-radius: 3px`，`1px solid var(--line)` 细线分隔。
3. **index.html 直接以 04 号素材为基础扩展**，不要重新设计结构。
   脚本加载顺序固定：`show1-board.js` → `watch-events.js` → `app.js`。
   样式顺序：`/classic/web/style.css` → `/style.css`。
   主题存 `localStorage['aob-theme']`（`paper` / `ink` / `system`）。
4. **类名保持**：`.desk` `.briefing` `.roster-side` `.entrant` `.arena`
   `.board-wrap` `.board-edges` `.mode-tabs` `.section-head` `.field-row`
   `.map-list` `.text-button` `.primary` `.brand-mark`。
5. **不要伪造历史数据**。找不到的（联赛战绩、回放）宁可用空态提示。

---

## 五、为什么不能 100% 还原

- 对话里 **没有一次从零完整写入** web 文件，全部是增量 `Replace`。
- 工具读取结果 **硬截断在 8,192 字符**（`[tool result truncated: stored first 8KB]`）。
- `C:\Recovered_D\` 里那批 web 文件是**高熵坏块**（256/256 字节值分布，
  gzip/zlib/raw-deflate 全部解压失败），只是长度恰好对上，不是有效数据。

能到 80% 以上的部分：`classic/` 目录（7 个文件原样 + HTML 上半部结构）。
`ladder/` 和 `ffa/` 两个子站缺得最多，重建比例会低一些。
