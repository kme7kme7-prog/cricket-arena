# 机制速查 — 四人迷宫坦克动荡（Maze Tanks 4P FFA 1.3.0）

- **规则版本**：`cricket-arena/maze-tanks-1.3.0/ffa`（核心文件 `engine/maze/engine/engine.js`）
- **席位数**：`4`；地图/组别：`set-a / set-b / set-c`；回合上限：`7`
- **单步预算**：50ms wall-time；并行 `--jobs` 下建议控制在 **< 20ms**（理想 < 5ms）。
- **测量结构**：
  - `version`：16 局快速冒烟（seed 101 / set-b × 4 档 × 4 席；严禁用于版本取舍）
  - `iteration`：56 局强档加权分层（入门 8 局 + 进阶 8 局 + 中位线 16 局 + 强敌 24 局，覆盖全 3 种子 × 3 地图组 × 4 席）
  - `full`：144 局全量（4 档 × 3 种子 × 3 组别 × 4 席）
  - `holdout`：候选派生种子 48 局
- **回放与诊断**：
  - `node tools/inspect-replay.mjs --replay <path> --turn <N> --seat <S>`（ASCII 战局与朝向图例）
  - `node tools/inspect-replay.mjs --replay <path> --turn <N> --seat <S> --show-input`（打印该拍 bot 实收完整状态 JSON）
  - `node tools/inspect-replay.mjs --replay <path> --timeline --every 60`（关键节点时间线）
  - `node tools/feedback.mjs --entry <作品>`（行为指纹、结束原因分布与弱项归因）
  - `node tools/compare.mjs --entry <作品> --a best --b current`（同条件 paired 对比与 95% 显著性检验）
- **固定公开陪练（4 档平滑梯队）**：
  - 入门（`rookie`）：`random` / `crawler` / `camper-bait`
  - 进阶（`novice`）：`scout-aim` / `crate-chaser` / `corridor-guard`
  - 中位线（`midline`）：`iron-guard` / `prism-arc` / `vanguard-arc`
  - 强敌（`strong`）：`phantom-step` / `slab-wraith` / `apex-drift`

## 精确物理与工程规格速查

### 1. 每 Tick 精确结算管线（`engine.js:step`）

1. **坦克转向 + 移动**（`laserCharge > 0` 时锁死不能转也不能动）：先按 `turn` 更新 `heading = (heading ± 64) & 4095` 并解墙碰；再按 `move` 分 2 个半步前进（`2.7`）或倒车（`-2.2`）并解墙碰；最后解车-车 OBB 碰撞。
2. **已有弹药移动与拦截**：`age++`；导弹若 `age >= 12` 先按迷宫 BFS 转向（`±56`）；连续碰撞 `moveShot`（同时刻 `t` 相等时**先判坦克命中，再判墙反弹**）；若 `bounces === 0` 碰墙即吸收触发 `fizzle`（导弹零反弹撞墙直接销毁）；所有在飞弹药移动后执行**相对连续弹-弹拦截检测**，任何非导弹弹丸命中飞行中导弹即双毁（发射后 15 tick 内炮主自身弹药不误炸己方导弹）；随后检查 `ownerSafe` 解除条件与 `ttl--`（破片母弹到期自动炸裂）。
3. **开火结算（转向与开火可同拍合并！）**：由于第 1 步先更新了 `heading`，`|hdiff| <= 64` 时可在本拍同时输出转向 + `fire:true`，子弹按转向后的新朝向发射。激光按下 `fire` 后进入 `laserCharge = 18` 倒计时，归零当拍激发。开火冷却 `cooldown` 在本步末尾递减（`act` 看到 `cooldown === 0` 即可本拍开火）。
4. **地雷**：`ttl--`、`armIn--`、离开后解除 `safe`，激活雷判定触发。
5. **道具箱**：拾取判定（`weapon === null && burst === 0 && !shellId`）→ 周期对称刷新（`150, 450, 750...`）。
6. **同时死亡结算** → **7. 生成 `chargeBeams` 预警线与更新 `beams`** → **8. 回合流转**（存活 ≤ 1 进入 150 ticks 收尾；达到 `2250` ticks 按存活者 `roundKills` 唯一最高者胜）。

### 2. 朝向量化与 OBB 精确碰撞公式

- **朝向量化**：`heading ∈ [0..4095]`，`tankTurn = 64` 整除 `4096`。原地转向可达角度集合严格为 `(heading + k * 64) & 4095`（共 64 档，每档 `5.625°`），瞄准扫描直接按 `64` 步进即可零抖动对齐。
- **OBB 碰撞体积**：车体为 `26 × 20`（半长 `HL = 13`，半宽 `HW = 10`），炮口距车心 `barrelLength = 17`。引擎 `sweepObb` 将旋转矩形在局部坐标系下外扩为 `(HL + r) × (HW + r)` 做射线盒交：

```js
// 与 engine/maze/engine/physics.js 完全一致的局部坐标 OBB 命中检测
function pointHitsTankOBB(px, py, r, tank) {
  const rx = px - tank.x, ry = py - tank.y;
  const lx = rx * tank.dirX + ry * tank.dirY;
  const ly = -rx * tank.dirY + ry * tank.dirX;
  return Math.abs(lx) <= 13 + r && Math.abs(ly) <= 10 + r;
}
```

### 3. 完整弹种与武器参数总表（`maze-tanks-1.3.0`）

| 弹种 `kind` | 速度 | 半径 `r` | 寿命 `ttl` | 最大反弹 `bouncesLeft` | `ownerSafe` / 特殊机制 |
|---|---:|---:|---:|---:|---|
| `bullet` | `4.6` | `3.2` | `240` | `5`（第 6 撞吸收） | 离开 `OBB + r + 3.2` 后解除；每车最多 5 发；可直接击落拦截导弹 |
| `gatling` | `5.8` | `2.0` | `90` | `2`（第 3 撞吸收） | 20 发每 3 tick 一发；确定性扇形 `±12` 摆动 |
| `laser` | 瞬发 | `1.5` | 蓄力 `18` | `4`（长 `480`） | 蓄力期间锁身并在 `view.chargeBeams` 公开预警红线；前 `21` 单位免疫发射者 |
| `frag` | `4.0` | `5.0` | `200` | `3` | 飞行 `>=10` tick 后二次按 `fire` 引爆（期间不可射普通弹） |
| `piece` | `4.0–7.0` | `1.6` | `40` | `1`（第 2 撞吸收） | 破片母弹炸出 `16` 片，`ownerSafe: false` |
| `missile` | `3.4` | `4.0` | `200` | `0`（撞墙即毁） | 直飞 `12` tick 后按 BFS 锁最近**敌方**（转向 `56`，永不主动锁主人）；可绕急弯甩撞墙或用炮弹拦截 |
| `mine` | `0` | `12.0` | `1500` | — | 3 颗；`75` tick 激活；离开后可伤己 |

### 4. 四个尖锐武器/物理边界 case

- **激光自伤边界**：光束只在离开车体的前 `21` 单位（`barrelLength + 4`）免疫发射者；**超过 21 单位后不再免疫，包括经墙面反射回到发射者身上的段，激光会击杀发射者！**
- **加特林不可取消**：一旦扣下加特林，`20` 发连射会按既定间隔全部持续射完，**即使目标提前死亡也不能取消**（发射者自己死亡才会清空剩余连发）。
- **破片母弹到期自爆**：`frag` 母弹 `ttl=200` 耗尽时，无论飞到哪里都会自动原地炸裂成 `16` 片破片，且破片 `ownerSafe: false`；请务必保持安全距离！
- **出膛扫掠**：所有投射物都从**坦克中心**生成，并连续扫掠到炮口尖端（`barrelLength = 17`）；这段扫掠决定贴身命中、出生即撞墙/吸收等 point-blank 结果，不是瞬移到炮口外才开始碰撞。

## 推荐 5 步迭代主线（迷宫坦克）

1. **导航与内环站位**：用 `view.maze.distance` / `open` 寻路，开局避免滞留外环死胡同，优先抢占多出口交叉路口。
2. **精确 OBB 闪避与激光/导弹反制**：预测场上 `shots`（尊重 `bouncesLeft` 与 `ttl`）、`view.chargeBeams`（看到激光红线 18 tick 内横移撤出射线！）与 `mines`；被导弹追击时优先拉急弯甩撞墙或回头开火将其直接打爆拦截。
3. **安全射击与多跳反弹瞄准**：按 `64` 整数步进扫描可达朝向 + 提前量修正；发射前验证自弹折返可逃生（参考 `feedback` 的自爆与死因归因）。
4. **道具策略**：区分 5 种武器节奏，激光蓄力前确保自身处于安全掩体/预判封死对手走位，破片母弹远离自己再引爆。
5. **残局主动压制**：回合 `2250` ticks 超时按存活者 `roundKills` 决胜，整局按 `[胜场, 击杀, -阵亡, 存活回合]` 排名，领先或相持时果断压上拿击杀。

## 诊断工具与噪声提示

- **快速定位死因**：`node tools/feedback.mjs --entry <作品>` 已内置**敌杀死因归因（按武器 + 直射/1跳/2+跳）与每存活千拍开火率**；单局逐杀复盘直接跑 `node tools/inspect-replay.mjs --replay <path> --kills --seat <S>`。
- **噪声提示**：`--sweep version`（16 局，强档仅 4 局）95% 噪声带约 **±25–29 分**，**严禁用于版本优劣取舍**；迭代决策请跑 `--sweep iteration`（56 局，强档已加倍至 24 局）配合 `compare.mjs`，最终以 `--sweep full`（144 局）与 `holdout`（48 局）为准。
