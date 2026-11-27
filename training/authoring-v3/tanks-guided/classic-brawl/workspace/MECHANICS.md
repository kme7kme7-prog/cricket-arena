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
  - `node tools/inspect-replay.mjs --replay <path> --turn <N> --seat <S>`（ASCII 战局）
  - `node tools/inspect-replay.mjs --replay <path> --timeline --every 60`（关键节点时间线）
  - `node tools/feedback.mjs --entry <作品>`（行为指纹与弱项归因）
  - `node tools/compare.mjs --entry <作品> --a best --b current`（同条件 paired 对比与 95% 显著性检验）
- **固定公开陪练**：
  - 入门：`rookie-01` / `rookie-02` / `rookie-03`
  - 中位线：`midline-01` / `midline-02` / `midline-03`
  - 强敌：`strong-01` / `strong-02` / `strong-03`
