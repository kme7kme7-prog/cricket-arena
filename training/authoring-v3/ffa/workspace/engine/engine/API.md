# 四人标准 1.0.0 接口

提交 1–65,536 **UTF-8 字节**的单个 bot.js。导出同步 `module.exports = {act, reset}`，reset 可省略。每个新席位从新 Worker、VM 和稿件状态开始。act 收到独立的普通二维数组快照，每步可保留并自己更新记忆。返回 Promise 或无效编码为稿件故障。

## 现代二维观察

- 棋盘矩阵包括 `armies, owned_cells, opponent_cells, neutral_cells, mountains, fog_cells, structures_in_fog, castles, generals, visible_cells, owners`。
- 可见 owners 中 -2 山、-1 中立、0–3 为实际席位；不可见为 -3。迷雾兵力为 0。观察范围是任一己方格周围一圈。开局山／城的结构提示静态保留。不可见的夺将不会新增结构提示。可见时新的城市正常显示，回到雾中恢复开局提示。
- `player` 是当前 0–3 席，`players=4`。 `owned_land_count, owned_army_count` 为己方合计；`opponent_land_count, opponent_army_count` **只计当前可见的三方敌军**。 `timestep` 为回合前状态，`rules_version='cricket-arena/ffa-standard-1.0.0'`。
- 返回 `[pass,row,column,direction,split]`。零基坐标，方向 0 上、1 下、2 左、3 右，split=1 半兵、0 全兵。等待返回 `[1,0,0,0,0]`。所有字段须为范围内整数，包括等待。源坐标越界属于编码故障，目标越界作等待。

## Show1 一维旧接口

由主持名单显式指定 `api: "show1"`。文件定义同步 `function act(view)`，返回 `null` 或 `[行,列,方向,半军布尔]`。字段为同义的一维数组，`h,w,turn,land,army,enemy_land,enemy_army,player,players` 为标量。enemy 合计同样仅含当前可见部分。旧 `rulesVersion` 保持兼容，`variantVersion` 区分本次正式规则。该入口仅用于已登记可信旧稿，当前参赛模板使用现代接口。
