# 机制速查 — 经典双人坦克（Classic Duel Tanks 2.3.0）

- **规则版本**：`cricket-arena/tank-duel-2.3.0`（核心文件 `engine/tank/core/sim.js`）
- **席位数**：`2`；地图/组别：`m1 / m2 / m3`；回合上限：`1800`
- **单步预算**：50ms wall-time；并行 `--jobs` 下建议控制在 **< 20ms**（理想 < 5ms）。
- **测量结构**：
  - `version`：18 局冒烟（seed 101 / m2 × 9 对手 × 2 席）
  - `iteration`：54 局拉丁方（3 档 × 3 对手 × 3 地图-种子格 × 2 席）
  - `full`：162 局全量（9 对手 × 3 种子 × 3 地图 × 2 席）
  - `holdout`：候选派生种子 54 局
- **回放与诊断**：
  - `node tools/inspect-replay.mjs --replay <path> --turn <N> --seat <S>`（ASCII 战局）
  - `node tools/inspect-replay.mjs --replay <path> --timeline --every 60`（关键节点时间线）
  - `node tools/feedback.mjs --entry <作品>`（行为指纹与弱项归因）
  - `node tools/compare.mjs --entry <作品> --a best --b current`（同条件 paired 对比与 95% 显著性检验）
- **固定公开陪练**：
  - 入门：`duel-rookie` / `duel-patrol` / `duel-guard`
  - 中位线：`duel-raider` / `duel-defender` / `duel-flanker`
  - 强敌：`duel-hunter` / `duel-sieger` / `duel-tactician`
