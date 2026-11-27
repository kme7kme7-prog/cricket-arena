# 机制速查 — 四人迷宫坦克动荡（Maze Tanks 4P FFA 1.1.0）

- **规则版本**：`cricket-arena/maze-tanks-1.1.0/ffa`（核心文件 `engine/maze/engine/engine.js`）
- **席位数**：`4`；地图/组别：`set-a / set-b / set-c`；回合上限：`7`
- **单步预算**：50ms wall-time；并行 `--jobs` 下建议控制在 **< 20ms**（理想 < 5ms）。
- **测量结构**：
  - `version`：12 局冒烟（seed 101 / set-b × 3 档 × 4 席）
  - `iteration`：36 局拉丁方（3 档 × 3 种子组 × 4 席）
  - `full`：108 局全量（3 档 × 3 种子 × 3 组别 × 4 席）
  - `holdout`：候选派生种子 36 局
- **回放与诊断**：
  - `node tools/inspect-replay.mjs --replay <path> --turn <N> --seat <S>`（ASCII 战局与朝向图例）
  - `node tools/inspect-replay.mjs --replay <path> --turn <N> --seat <S> --show-input`（打印该拍 bot 实收完整状态 JSON）
  - `node tools/inspect-replay.mjs --replay <path> --timeline --every 60`（关键节点时间线）
  - `node tools/feedback.mjs --entry <作品>`（行为指纹、结束原因分布与弱项归因）
  - `node tools/compare.mjs --entry <作品> --a best --b current`（同条件 paired 对比与 95% 显著性检验）
- **固定公开陪练**：
  - 入门：`random` / `crawler` / `camper-bait`
  - 中位线：`hunter` / `crate-runner` / `flanker`
  - 强敌：`ricochet` / `apex-striker` / `vortex-sniper`

## 推荐 5 步迭代主线（迷宫坦克）

1. **导航与脱困**：用 `view.maze.distance` / `open` 寻路，避免贴墙卡角或原地打转。
2. **安全射击与防自爆**：发射前沿 `heading` 做射线/多跳反弹预演，避免近墙自弹回杀；优先压低 `feedback` 中的「每局(7回合)均自爆」（含 `bullet/gatling/laser/missile/mine/frag` 武器细分）。
3. **弹道躲避**：预测场上 `shots`（含反弹）与 `mines` 未来轨迹，横移/后撤避险。
4. **道具策略**：区分 5 种武器价值（`laser` 瞬发斩杀、`gatling` 走廊封锁、`missile` 绕墙追踪、`frag` 手动二次引爆、`mine` 路口封锁），避免无收益硬冲道具。
5. **残局收割与压制**：记住整局决胜顺序为 `[回合胜场, 击杀, -阵亡, 存活回合]`，面对蹲角目标敢于用反弹角或导弹破防，避免无谓超时平局。

## 噪声提示

`--sweep version`（12 局）95% 噪声带约 **±25–29 分**，仅作快速冒烟检查；任何策略取舍请用 `--sweep iteration`（36 局）或 `--sweep full`（108 局）配合 `compare.mjs` 判断。
