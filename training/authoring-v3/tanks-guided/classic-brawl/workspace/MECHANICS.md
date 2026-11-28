# 机制速查 — 经典四人坦克乱斗（Classic Brawl Tanks 2.6.0）

- **规则版本**：`cricket-arena/tank-brawl-2.6.0`（核心文件 `engine/tank/core/brawl.js`）
- **席位数**：`4`；地图/组别：`crossroads / islands / ruins`；回合上限：`600`
- **单步预算**：50ms wall-time；并行 `--jobs` 下建议控制在 **< 20ms**（理想 < 5ms）。
- **测量结构**：
  - `version`：16 局冒烟（seed 101 / islands × 4 档 × 4 席）
  - `iteration`：48 局拉丁方（4 档 × 3 地图-种子格 × 4 席）
  - `full`：144 局全量（4 档 × 3 种子 × 3 地图 × 4 席）
  - `holdout`：候选派生种子 48 局
- **回放与诊断**：
  - `node tools/inspect-replay.mjs --replay <path> --turn <N> --seat <S>`（ASCII 战局与朝向图例）
  - `node tools/inspect-replay.mjs --replay <path> --turn <N> --seat <S> --show-input`（打印该拍 bot 实收完整状态 JSON）
  - `node tools/inspect-replay.mjs --replay <path> --timeline --every 60`（关键节点时间线）
  - `node tools/feedback.mjs --entry <作品>`（行为指纹、结束原因分布与弱项归因）
  - `node tools/compare.mjs --entry <作品> --a best --b current`（同条件 paired 对比与 95% 显著性检验）
- **固定公开陪练（4 档平滑梯队）**：
  - 入门（`rookie`）：`rookie-01` / `rookie-02` / `rookie-03`
  - 进阶（`novice`）：`novice-vortex` / `novice-shrike` / `novice-viper`
  - 中位线（`midline`）：`mid-ocelot` / `mid-polaris` / `mid-kestrel`
  - 强敌（`strong`）：`strong-prism` / `strong-parallax` / `strong-beam`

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

### 3. 四人乱斗专属节奏与数值

- 数值：`lives=3`、`hp=2`、`fireCooldown=6`（速射 `rapidTicks=80` 内降为 `4`）、`maxBullets=2`、`respawnTicks=20`、`invincibleTicks=16`、`hurtTicks=4`（敌方 `hurtTicks > 0` 时炮弹会被吸收，勿浪费冷却）。
- 缩圈：`t=200` 跳至 `margin=2`（安全区 `[2..23]`），此后每 `50` 拍 `+1` 至 `maxMargin=9`（`[9..16]`）；圈外每 `10` 拍扣 1 点装甲。注意 2×2 坦克安全判定为 `x >= min && y >= min && x + 1 <= max && y + 1 <= max`。
- 雷达与补给：视野切比雪夫距 `<= 6`（草丛仅在距 `<= 2` 可见）；开火全局暴露 `8` 拍；`t=450` 起每 `50` 拍全图扫场 `20` 拍，`t >= 500` 常亮；补给 `t=30` 起每 `100` 拍预告（15 拍落地、80 拍过期）。
- 排名：`rankBrawl` 严格优先存活（`lives > 0`），再比 `points`（命中 +1、击毁 +2）、`kills`、`lives`、`hp`。

## 噪声提示

`--sweep version`（16 局）95% 噪声带约 **±25–29 分**，仅作快速冒烟；策略取舍请使用 `--sweep iteration` 或 `--sweep full` 配合 `compare.mjs`。
