# 给接手 Agent 的开工提示词

> 用法：把这份目录解压到新电脑的某个位置，在**那个文件夹**里开一个新任务，
> 把下面「提示词正文」整段粘贴进去发送。

---

## 提示词正文（从下一行开始，整段复制）

````
我要恢复一个被误删的项目。这个工作区里是我能抢救出来的全部东西，请先读完 HANDOFF.md 再动手。

## 一、这是什么

蛐蛐场（cricket-arena）是一个「让 AI 设计对战算法并自动评测」的平台：
Generals.io 风格的对战引擎 + 训练/评测流水线 + 观战前端。

三层结构：
- `training/` 训练层：「作者工作区」，AI 写 bot → 评测 → 提交
- `web/` 展示层：观战前端（主页 / 天梯 / 四人 / 经典版）
- 规则内核纯 Node，零外部依赖

## 二、发生了什么

2026-11-21 21:38，原工作区被一个本会话之外的进程整体递归清空。
现在这份是残存：**训练流水线和四人评测核心完好，前端和文档大面积丢失。**

后来还发生了一件事你要注意：当时有人尝试用磁盘恢复工具抢救，
产出的文件长度对得上但内容是随机噪声（不是真数据）。
所以任何"看起来像恢复结果"的文件都要先用 `node --check` 或内容抽查验证，不要盲目相信。

## 三、你的任务

把这个工作区恢复成当时能正常跑的样子。优先级：

1. **先验证基线**，确认核心没坏：
   ```
   cd training/authoring-v3/ffa/workspace && node tools/check-workspace.mjs
   ```
   必须输出 `PASS workspace integrity`，且核心是
   `core-runtime.js = 1b5d7debef3ce563430655a76bd62cad4211bf9b7d1d6cd7575e9a615d3a8e0f`

2. **补回参赛起始包**：把 `_kits/starter*.zip` 解到项目根。
   这三份是已发布产物，SHA 在 HANDOFF.md §3，解压后请核对。

3. **重建前端**：这是最大的工作量。
   - **先读 `_rebuild/frontend/README.md` 和 `STATUS.md`**
   - `web/classic/web/` 下已有 7 个文件是**真实原始字节**，不要重写它们
   - `_rebuild/frontend/02_CONVERSATION_EVIDENCE/04_.../BODY__index_html_upper.html`
     是一份 6,063 字节的主页上半部原文，直接拿来作基底
   - 风格锚点就是 `style.css` 里的 CSS 变量（米黄纸张 + 墨绿 + 赭红），
     衬线标题 Georgia/宋体，`border-radius: 3px`，`1px solid var(--line)` 细线
   - 缺的文件按职责重写：
     - `web/index.html`（8,661）：主页，用上面那份上半部素材补完 footer 和联赛区
     - `web/app.js`（33,932）：以 `classic/web/app.js`（26,605）为基底
     - `web/style.css`（5,496）：参考 `02_CONVERSATION_EVIDENCE/05/` 里的全文
     - `web/show1-board.js`（7,333）：canvas 棋盘绘制（地形、兵力、动画）
     - `web/watch-events.js`（2,131）：观战事件流
     - `web/ladder/*`、`web/ffa/*`：天梯和四人子站
     - `web/classic/index.html`、`web/classic/roster.json`、`web/classic/bots/*`、`web/classic/engine/*`

4. **补文档**：`README.md`、`AGENTS.md`、`PROJECT_BRIEF.md`、`docs/`。
   `docs/` 原有 24 个文件（标题清单在 HANDOFF.md §5 第 4 步），
   内容只能按项目实际重写，不要编造历史细节。

5. **补工具**：`tools/` 下大部分 Python 工具丢失，
   `_kits/recovered-sources/` 有 8 个残片可用。

## 四、硬性约束

1. **绝不要改定稿核心**。`core-runtime.js` 的 SHA 必须一直是 `1b5d7deb…`。
   如果你的改动会动到核心，停下来告诉我，不要自己决定。
2. **不要伪造历史数据**。丢失的赛季数据（10,080 局）、留出数据（6,144 局）、
   回放、战绩，一律标为不可恢复，不要编。
3. **不要用递归删除**。原项目就是被一次外部 `rmdir /s /q` 毁掉的。
   需要删东西时逐个删，或者先告诉我。
4. **不要凭想象设计前端**。风格必须和 `style.css` 的变量体系一致。
5. **每完成一个阶段就 git 提交一次**，方便我回退。
   现有 `.git` 里有一条 `recover: surviving tree after external wipe`，保留它的历史。

## 五、环境

Node 22+（我这边 v24.22.1 通过），Python 3.11。
前端是原生 HTML/CSS/JS，无构建步骤，无框架。

## 六、请这样开始

第一步只做三件事，然后停下来跟我汇报：
1. 读 `HANDOFF.md` 和 `_rebuild/frontend/README.md`
2. 跑 `check-workspace.mjs` 确认基线
3. 列出你打算按什么顺序推进，以及哪些地方你没把握

不要一上来就开始写大量文件。先让我确认你的判断是对的。
````

---

## 附：关于聊天记录

上面这段提示词已经自包含，新电脑上的 agent 不需要看聊天记录也能开工。

如果你还想让它看到当时的完整上下文，把清理后的 `.cshare` 一起导入：
`大学生无算法基础能做大模型算法评测吗-清理后.cshare`
（那份已截断到 2026-11-21 20:19，不含删库后的恢复过程）

但要提醒一句：**那份对话里前端素材很有限**。
当时前端是用 PowerShell 字符串替换一点点改的，工具回读被截断在 8KB，
所以对话记录里只有零散补丁和 2 份完整正文。真正有用的素材已经
提取到 `_rebuild/frontend/02_CONVERSATION_EVIDENCE/` 了，比翻聊天记录高效。
