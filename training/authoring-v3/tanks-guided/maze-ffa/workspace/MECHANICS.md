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
  - `node tools/inspect-replay.mjs --replay <path> --turn <N> --seat <S>`（ASCII 战局）
  - `node tools/inspect-replay.mjs --replay <path> --timeline --every 60`（关键节点时间线）
  - `node tools/feedback.mjs --entry <作品>`（行为指纹与弱项归因）
  - `node tools/compare.mjs --entry <作品> --a best --b current`（同条件 paired 对比与 95% 显著性检验）
- **固定公开陪练**：
  - 入门：`random` / `crawler` / `camper-bait`
  - 中位线：`hunter` / `crate-runner` / `flanker`
  - 强敌：`ricochet` / `apex-striker` / `vortex-sniper`
