# 机制速查 — 经典四人坦克乱斗（Classic Brawl Tanks 2.6.0）

- **规则版本**：`cricket-arena/tank-brawl-2.6.0`（核心文件 `engine/tank/core/brawl.js`）
- **席位数**：`4`；地图/组别：`crossroads / islands / ruins`；回合上限：`600`
- **单步预算**：50ms wall-time；并行 `--jobs` 下建议控制在 **< 20ms**（理想 < 5ms）。
- **测量结构**：
  - `version`：12 局冒烟（seed 101 / islands × 3 档 × 4 席）
  - `iteration`：36 局拉丁方（3 档 × 3 地图-种子格 × 4 席）
  - `full`：108 局全量（3 档 × 3 种子 × 3 地图 × 4 席）
  - `holdout`：候选派生种子 36 局
- **回放与诊断**：
  - `node tools/inspect-replay.mjs --replay <path> --turn <N> --seat <S>`（ASCII 战局与朝向图例）
  - `node tools/inspect-replay.mjs --replay <path> --turn <N> --seat <S> --show-input`（打印该拍 bot 实收完整状态 JSON）
  - `node tools/inspect-replay.mjs --replay <path> --timeline --every 60`（关键节点时间线）
  - `node tools/feedback.mjs --entry <作品>`（行为指纹、结束原因分布与弱项归因）
  - `node tools/compare.mjs --entry <作品> --a best --b current`（同条件 paired 对比与 95% 显著性检验）
- **固定公开陪练**：
  - 入门：`rookie-01` / `rookie-02` / `rookie-03`
  - 中位线：`midline-01` / `midline-02` / `midline-03`
  - 强敌：`strong-01` / `strong-02` / `strong-03`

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

### 2. 单拍结算顺序、免费转向与 4 格有效弹程

1. **先开火后移动**：引擎每拍先执行 `applyFire`（按本拍前的 `dir` 和位置发射；若此时有 `invincibleTicks > 0` 会立刻解除无敌），再执行 `applyMove`。
2. **原地免费转向**：即使前方被墙/水域/敌车挡住无法移动，`applyMove` 仍会把 `tank.dir` 更新为指令方向。
3. **单拍 4 格覆盖**：`runBulletPhase` 先判定子弹当前出生格，再连走 `BULLET_SPEED = 3` 步——开火当拍覆盖炮口起共 **4 格**；贴脸紧邻开火无法靠移动闪避。

### 3. 四人乱斗专属节奏与数值

- 数值：`lives=3`、`hp=2`、`fireCooldown=6`（速射 `rapidTicks=80` 内降为 `4`）、`maxBullets=2`、`respawnTicks=20`、`invincibleTicks=16`、`hurtTicks=4`（敌方 `hurtTicks > 0` 时炮弹会被吸收，勿浪费冷却）。
- 缩圈：`t=200` 跳至 `margin=2`（安全区 `[2..23]`），此后每 `50` 拍 `+1` 至 `maxMargin=9`（`[9..16]`）；圈外每 `10` 拍扣 1 点装甲。注意 2×2 坦克安全判定为 `x >= min && y >= min && x + 1 <= max && y + 1 <= max`。
- 雷达与补给：视野切比雪夫距 `<= 6`（草丛仅在距 `<= 2` 可见）；开火全局暴露 `8` 拍；`t=450` 起每 `50` 拍全图扫场 `20` 拍，`t >= 500` 常亮；补给 `t=30` 起每 `100` 拍预告（15 拍落地、80 拍过期）。
- 排名：`rankBrawl` 严格优先存活（`lives > 0`），再比 `points`（命中 +1、击毁 +2）、`kills`、`lives`、`hp`。

## 噪声提示

`--sweep version`（12 局）95% 噪声带约 **±25–29 分**，仅作快速冒烟；策略取舍请使用 `--sweep iteration` 或 `--sweep full` 配合 `compare.mjs`。
