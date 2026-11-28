# 机制速查 — 经典双人坦克（Classic Duel Tanks 2.3.0）

- **规则版本**：`cricket-arena/tank-duel-2.3.0`（核心文件 `engine/tank/core/sim.js`）
- **席位数**：`2`；地图/组别：`m1 / m2 / m3`；回合上限：`1800`
- **单步预算**：50ms wall-time；并行 `--jobs` 下建议控制在 **< 20ms**（理想 < 5ms）。
- **测量结构**：
  - `version`：20 局冒烟（seed 101 / m2 × 10 对手 × 2 席）
  - `iteration`：60 局拉丁方（4 档 10 对手 × 3 地图-种子格 × 2 席）
  - `full`：180 局全量（10 对手 × 3 种子 × 3 地图 × 2 席）
  - `holdout`：候选派生种子 60 局
- **回放与诊断**：
  - `node tools/inspect-replay.mjs --replay <path> --turn <N> --seat <S>`（ASCII 战局与朝向图例）
  - `node tools/inspect-replay.mjs --replay <path> --turn <N> --seat <S> --show-input`（打印该拍 bot 实收完整状态 JSON）
  - `node tools/inspect-replay.mjs --replay <path> --timeline --every 60`（关键节点时间线）
  - `node tools/feedback.mjs --entry <作品>`（行为指纹、结束原因分布与弱项归因）
  - `node tools/compare.mjs --entry <作品> --a best --b current`（同条件 paired 对比与 95% 显著性检验）
- **固定公开陪练（4 档平滑梯队）**：
  - 入门（`rookie`）：`duel-rookie` / `duel-guard`
  - 进阶（`novice`）：`duel-raider` / `duel-flanker`
  - 中位线（`midline`）：`duel-tactician` / `duel-raptor` / `duel-polaris`
  - 强敌（`strong`）：`duel-parallax` / `duel-phantom` / `duel-sidecut`

## 核心战斗几何与结算顺序（读完少踩 80% 坑！）

### 1. 偏置炮口（Corner Muzzle）与 +1 单向射击位

坦克占 `2×2` 格 `[x..x+1] × [y..y+1]`，但 1×1 子弹**不是从中心发出**，而是永远从较小坐标一侧射出（见 `sim.js:muzzleCell`）：

| 朝向 `dir` | 弹道所在列/行 | 子弹出生格 |
| --- | --- | --- |
| `0 (up ↑)` | 列 `x` | `(x, y - 1)` |
| `1 (right →)` | 行 `y` | `(x + 2, y)` |
| `2 (down ↓)` | 列 `x` | `(x, y + 2)` |
| `3 (left ←)` | 行 `y` | `(x - 1, y)` |

**命中充要条件**：我方炮弹能命中目标 `tgt`（2×2 坦克或基地）当且仅当：
- 竖直射击：`me.x - tgt.x ∈ {0, 1}`（且之间无钢墙）
- 水平射击：`me.y - tgt.y ∈ {0, 1}`（且之间无钢墙）

**+1 单向无伤位推论**：若 `me.x === tgt.x + 1`（竖直对线）或 `me.y === tgt.y + 1`（水平对线），我方弹列/弹行命中对方，但对方在任何朝向下射出的弹列/弹行（`tgt.x` / `tgt.y`）都**打不到我方**！实战对枪与卡位应优先抢占 `+1` 偏移位并回避 `-1` 劣势位。

### 2. 三段式单拍结算管线（`1. applyFire → 2. applyMove → 3. runBulletPhase`）

引擎每拍**严格按以下三步顺序执行**，写闪避和预判前务必吃透：

1. **阶段 1 · `applyFire`（先开火，用本拍移动前的位置和朝向）**：
   - 若 `fire: true` 且冷却为 `0` 且在飞己弹未达上限，立即在**移动前的** `muzzleCell(tank)` 生成子弹；若此时有 `invincibleTicks > 0`，开火会立刻解除无敌保护。
   - **重要推论**：本拍即使同时输出 `{ move: 'right', fire: true }`，子弹仍按**原朝向、原位置**发射，然后本车才向右移动（即可以“边开火边撤出对手射界”！）。
2. **阶段 2 · `applyMove`（再移动，含原地免费转向）**：
   - 先把 `tank.dir` 更新为指令方向（即使前方是墙/水域/敌车无法前进，**转向依然免费生效**），若目标 `2×2` 可通行则移动 1 格。
   - 阶段 1 刚生成的子弹此时还停留在出生格等待推进，**本车在阶段 2 可以先侧移离开危险炮线**！
3. **阶段 3 · `runBulletPhase`（最后结算全部在飞子弹，每拍覆盖 4 格）**：
   - 对每颗子弹，先检查当前所在格（对新弹就是出生格）的碰撞，再连续推进 `BULLET_SPEED = 3` 步（每步 1 格，逐格判对撞/砖墙/钢墙/基地/坦克）。
   - **实例（为什么闪避前瞻至少要算 2 拍）**：
     - 敌车在 `(10, 10)` 朝右（`dir=1`），炮口出生格为 `(12, 10)`，本拍阶段 3 会依次扫过 `(12, 10) → (13, 10) → (14, 10) → (15, 10)` 共 **4 格**；
     - 若你在 `(14, 10)` 且本拍不做垂直侧移，哪怕你朝敌方前进或原地不动，阶段 3 必中；但若你本拍选择 `move: 'up'` 或 `'down'`，你在阶段 2 就已移出 `y=10` 行，安全躲开本拍新弹！
     - 而场上已存在的子弹在本拍阶段 3 再推进 3 格，下拍阶段 3 又推进 3 格；若只看 1 拍，常常走到“下拍两格内无路可退”的死角，因此建议至少做 **2–4 拍** 弹道前瞻（并自行剔除己方射出的子弹，因为 `radar.bullets` 不含 `owner`）。

### 3. 经典对决专属节奏与地图提示

- 数值：`lives=5`、`BASE_HP=5`、`BASE_SHIELD_TICKS=12`（基地受击后 12 拍护盾吸收伤害，攻城应卡护盾窗输出）、`FIRE_COOLDOWN=8`、`MAX_BULLETS=1`、`RESPAWN_TICKS=40`、`INVINCIBLE_TICKS=16`。
- 视野与回防：坦克雷达半径 `RADAR_RANGE=6`（踩草即隐身），基地雷达半径仅 `BASE_RADAR_RANGE=5`（能透草）。等 `baseRadar` 报警再从前线回防往往来不及，建议持续记忆敌方最后目击位置并在敌失踪于我方半场时提前回撤。
- 地图提示：`m2` 中线两侧存在仅单向可达的封闭口袋，选取防守锚点前应先做 BFS 可达性验证。

## 噪声提示

`--sweep version`（20 局）95% 噪声带约 **±25–29 分**，仅作快速冒烟；策略取舍请使用 `--sweep iteration` 或 `--sweep full` 配合 `compare.mjs`。
