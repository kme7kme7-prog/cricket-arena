# 策略迭代记录

## 环境
- 固定六局：expansion/attack/defense 教练，seed 12010/12011/12012，蓝红各一，最长 1800 回合。
- 上一轮（旧套题指纹）中例程 baseline 是 3:3。
- 控制：armies/owned/opponent/mountains/castles/generals/fog/structures_in_fog；总量 land/army。

## 基线（本套题）
- v0（例程）0:6 已记录（d0e580 记录在旧指纹目录，不可复用）。

## v1 势函数版（hash 0d5e11ad）0/6 胜
- 全败。探索势函数导致主力离开主城，被各教练干净推平。
- 教训：不能让主力追远距离雾。

## v2 收缩版（hash aa5b7d49）1/6 胜（attack-blue 胜）
- 加强将军保留（兵总量比例版）后 attack-blue 才打赢（副产品：1800 平也出现）。
- expansion/attack-red/defense 还是全败，仍然在 400-1300 回合之间被破。

## v3 角色版（hash 4e05e7f1）0/6 胜
- 更激进的 wave/探索，尝试在接触前抢占城和领土。
- 实战更糟：attack 323/359 回合就被杀。教训：非将角色离开主城太远后，对手主力 prime 一波 ad hoc 推进就把我家端了。

## v4 深度限制版（hash bd00eec6）0/6 胜（有 1 平）
- 非将离家距离 ≤5 才允许出击，希望主力保持贴家防守。
- 结果 expansion 226 回合被杀（更早！），attack-blue 靠堆兵拖到 1800 平。
- 观察：贴家防守 ≠ 赢。defense 教练城内 income 转化率远高于我，1630/1800 回合时 land 0:319。资源和收入被打爆。
- 结论：将军棋经济循环 = 土地占领 + 控城产兵 + 主力纵深。低水平的"守"是被动损失土地。真正的问题是早期扩张效率太低（例程卡的正是前期扩张），对手每教练都比我先铺出 3-5 倍领地。

## 正在做
- v5 计划：放弃"主城为主"的定点思维。基础流程回到两轴：早期全力铺地（含左右大幅探索），中期主力贴住"己方最大资源带"内部待命 + 领地内短程巡防。各教练的具体反制再下一轮做。

## v5-v13 详记
- v5 (de98e189) 0:6 —— 蛇行扩张限制主力。expansion-blue 182 被杀。
- v6 (2439e621) 0:6 —— 加城猎但同 v5。
- v7 (14f4d618) 0:6 —— 发现 ownFront 判断 bug，扩张延到 387。
- v8 (76c205d4) 0:6 —— osc 折叠 per-edge unique，但扩张仍慢。attack 703/1023。
- v9 (4894e396) 0:6 —— wave 城猎但 pickD=-1 bug 被修后仍不涨。expansion-red 564。
- v10 (58140d52) 0:6 —— gen early reserve=1 全外送 → 裸奔 111 被杀。对外扩张变强（defense 459 仍未赢）。
- v11 (23016e48) **5:6** —— split 扩张 + wave 远征 + fog def=45 保护。expansion-red 857 唯一输。
- v12 (f4158776) 4:6 —— 12 源 wave 更强，但 defense-red 反而输（1800 land 137:276）。波动。
- v13 (84b00299) 4:6 —— 目标 lock，attack-red 反而 503 被杀。lock 有 bug 或不利于接触反打。
- 当前最佳：v11 5:6。

## v14-v30 详记

- v14 (a2e7e1db) 5:6 —— v11 基础上 osc -90/窗口20 + wave H+W+6。唯一输 expansion-red 857。
- v15 (02e43ed7) 3:6 —— 全局目标 lock 卡死多源。教训：lock 优先级不能压过接敌反击。
- v16 (460bf39a) 5:6 —— v14 + 大兵(f>=60)视 fog def=0。与 v14 数字相同，无增益。
- v17 (bad37cc8) 5:6 —— 重写：visitCount 访问惩罚 + 近距 wave(RAD 24) + ts/(1+dd*0.35) 归一。expansion-red 752。
- v18 (bda3d5df) 5:6 —— fog 分 70-52（plain 68）蛇不贴 fog 墙抖动。
- v19 (d649ff59/258f7243) 4:6 —— wave>=6 限制 + gen split>=18 + 邻步>=3：expansion-blue 变输。小兵限制扩张是死路。
- v20 (c1dae264) 5:6 —— RAD 15。与 v18 同胜负。
- v21 (d7b0f7f9) 5:6 —— visitCount 每 20 回合衰减 0.5。expansion-red 652。
- v22 (9711d9c2) 4:6 —— 城市 420-200：defense-blue 崩。城市分是 defense 局的命根。
- v23 (fc87f96a) 1:6 —— gen 远征目标强 dist>=7：开局被毁。
- v24 (921d8d24) 5:6 —— 源轮换惩罚 -14；与 v21 数字相同，源本来就轮换。
- v26 (8439c6b0) 5:6 —— 敌普通领土 ts 320-150。expansion-red 770，其余 land 明显上升。
- v27 (fbd0ca49) 5:6 —— 敌 ts 90。全场压制最强（defense-blue 306:97）。最终选稿。
- v28 (5695ef49) 4:6 —— 敌 ts 110：attack-red 261 崩。
- v29 (9695d0ef) 4:6 —— 城市 420-560：attack-red 369 崩。追城过度暴露主城。
- v30 (0ca96f72) 5:6 —— turn>400 后敌 ts-20。与 v27 相当。

## 最终状态

- 选稿：fbd0ca49963319eae754312f0a87b5476de69b28d7fc83d3773186c18b980e6e（v27）
- 固定六局 5 胜 1 负（83.3%）：expansion-blue 胜 / expansion-red 负 / attack 双胜 / defense 双胜
- 总迭代约 30 版，从 0:6 起步
- replay 验证通过：无外部随机，动作哈希稳定

### 有效改进（按贡献排序）
1. split 扩张（v11）：gen 军半数成蛇出征 + 雾 def=45 保守评估 —— 0:6 到 5:6 的关键一跃
2. 多源 wave 目标评估（v11/v17）：top 兵源各自 BFS 找最近高分目标
3. visitCount 访问惩罚（v17）：蛇不再围圈
4. fog 降分（v18）：fog 70-52，蛇咬住可见平原链
5. 敌普通领土低分（v26/v27）：320-150-90，小蛇不再送死进敌阵
6. 斩首/接敌短路 + 邻步/远征双层决策

### 无效尝试
- 全局目标 lock（v15 3:6）卡死多源
- 接敌后向 gen 大合拢（2:6）扩张全停
- gen 强制远征 dist>=7（v23 1:6）开局瘫痪
- 城市分 560（v29 attack-red 崩）/城市分 200（v22 defense-blue 崩）
- 小兵限制扩张 a<3、wave>=6（v19 expansion-blue 崩）—— 早期每兵必须蛇行
- osc 数值从 -60 到 -150 均无差（访问惩罚已足够）

### 残余弱点
- expansion-red（seed 12010 红方）：中期扩张 race 效率约为对手一半，t=690 被清完。结构性问题：单 move/回合下蛇的步利用率不及教练 8 源 BFS 接力。已试验蛇接力/目标带锁定/参数摆动，均导致其他场崩盘。
- 接敌前的兵力分散度仍然偏高。
