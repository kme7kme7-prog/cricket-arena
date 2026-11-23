# Show1 复用

> 原文件已丢失，本文记录实际复用了什么、改了什么。

## 来源

`web/classic/web/` 下的 7 个文件是**真实原始字节**，来自
`~/.codex/worktrees/generals-release/Show1/public/generals/web`：

| 文件 | 大小 | SHA-256 前 16 位 |
|---|---:|---|
| `app.js` | 26,605 | `2a1bc2902c65b9d7` |
| `style.css` | 20,893 | `d7fb30b678d05bfb` |
| `tutorial.js` | 13,534 | `174051b3d991deff` |
| `lessons.js` | 9,675 | `3efbb820f2c52697` |
| `render.js` | 8,065 | `48052e1c0c8c2b81` |
| `tutorial.css` | 6,473 | `d17032bc57fe570c` |
| `lesson-motion.js` | 3,002 | `5c90a73b616e6f51` |

这是 2026-10-14 / 10-16 的版本，不是删库前最后一刻的字节，但逐字节一致于原始文件。

## 直接搬过来的

| Show1 有什么 | 蛐蛐场怎么用 |
|---|---|
| 13 章棋盘动画教学 | 完整接回，`/classic/?tutorial=1` |
| 棋盘绘制语汇 | `render.js` 的 `drawBoard` / `terrainKind` / `fieldVisibility` / `armyBadge` |
| 纸张/墨绿/赭红变量体系 | `web/classic/web/style.css` 的 `:root` 是整个站的颜色来源 |
| 选手库交互 | 选择席位 → 挑作品 → 开局 |
| 战报跳转 | 点「红方切断补给」直接跳到那一回合并选中格子 |

## 需要改的

| 项 | 改动 |
|---|---|
| 接口 | 旧稿是 Show1 一维接口，新稿用二维。竞技场同时提供两种，旧稿不用改 |
| 席位 | 旧版四人轮换 → 双人换边 |
| 计分 | 坦克的 OpenSkill → 双人 Elo |
| 地图 | 固定 15×15 → 14/18/22 三档 + 六类地形 |

## 没有搬的

- 坦克的具体规则和物理
- OpenSkill 多人评分（改为双人 Elo）
- 旧版节点指纹与凭据

## 一条教训

旧会话全程用 PowerShell here-string 写文件，留下了引号伪影。
例如 `web/style.css` 原件第 3 行是 `[hidden]{display:none"'!important}`，
那个 `"'` 是提取时泄漏的引号，正确值应为 `[hidden]{display:none!important}`。

**写文件优先用代码直接写，不要经过 shell 字符串拼接。**
