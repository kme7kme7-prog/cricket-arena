# 机制速查

- 动作：现代协议 `act(observation)` 返回五个整数 `[pass,row,col,direction,split]`；`pass=1` 等待，否则 `direction` 为 `0/1/2/3` 对应上/下/左/右。
- 同步回合：双方动作按核心排序规则解析；非法动作等价于等待。
- 迷雾：常规期看见己方格周围 3×3；1200 后存活席位看见全图。
- 产兵：结构每 2 回合、普通地每 50 回合；1200 起全部停止。
- 断粮版：`supplied_own_cells[y][x] === true` 才表示该己方格与主城连通并可产兵。
- 终局：斩将立即结束；1800 若双方均存活按总兵力→领地→城市字典序裁决。
- 每批官方测量固定交换先手 2 局；缓存目录含 `seed-size-opponent`，不会跨对手误复用。

固定公开对手：`random/fortress/locust` 入门，`vanguard/terra56/sol61` 中位线，`sol56/bastion/astra` 强敌。它们使用旧协议但由工作区兼容层隔离执行。
