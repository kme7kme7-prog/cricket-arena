# 四人标准 1.0.0 接口

bot.js 为 1–65,536 UTF-8 字节的 CommonJS，导出同步 module.exports={act,reset?}。每席独立 Worker，观察是普通二维数组。不能读取他席视野或完整裁判状态。

字段：armies, owned_cells, opponent_cells, neutral_cells, mountains, fog_cells, structures_in_fog, castles, generals, visible_cells, owners, player, players, owned_land_count, owned_army_count, opponent_land_count, opponent_army_count, timestep, rules_version。owners 中 -3 不可见，-2 山，-1 中立，0–3 为席位。

返回等待 [1,0,0,0,0] 或移动 [0,row,column,direction,split]。零基坐标，方向 0 上、1 下、2 左、3 右，split 1 半军、0 全兵。源坐标越界属于编码故障，目标越界按等待处理。旧 Show1 一维接口仅用于名单明确声明的旧稿，新作品使用现代接口。错误、异步与超时使该局无效。

注意 engine/engine/core-runtime.js 内部的 viewFor() 是裁判用的一维数组形状（owned、opponent、turn、land、army 等字段），它不是 bot 收到的观察。bot 收到的本文档二维形状由 engine/shared.mjs 的 modernSource() 适配层转换生成（timestep、owned_cells、opponent_cells 等）。读核心源码理解规则时不要把一维字段名当成 bot 接口。split 的语义：0 表示除留 1 兵外全部出动，1 表示只派一半（向下取整）；不用 split 就无法实现任何“分批推进”或“留守”设计。
