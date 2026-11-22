# 四人标准 1.0.0 接口

bot.js 为 1–65,536 UTF-8 字节的 CommonJS，导出同步 module.exports={act,reset?}。每席独立 Worker，观察是普通二维数组。不能读取他席视野或完整裁判状态。

字段：armies, owned_cells, opponent_cells, neutral_cells, mountains, fog_cells, structures_in_fog, castles, generals, visible_cells, owners, player, players, owned_land_count, owned_army_count, opponent_land_count, opponent_army_count, timestep, rules_version。owners 中 -3 不可见，-2 山，-1 中立，0–3 为席位。

返回等待 [1,0,0,0,0] 或移动 [0,row,column,direction,split]。零基坐标，方向 0 上、1 下、2 左、3 右，split 1 半军、0 全兵。源坐标越界属于编码故障，目标越界按等待处理。旧 Show1 一维接口仅用于名单明确声明的旧稿，新作品使用现代接口。错误、异步与超时使该局无效。
