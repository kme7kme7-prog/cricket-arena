# 本地训练

> 原文件已丢失，本文按现行工作区重写。

## 跑一次自检

```bash
cd starter-standard          # 或 starter（断粮）
node train.js run
```

输出六行成绩，一行一局：

```
expansion-blue｜图 12010｜蓝方 胜｜170 回合｜领地 58:0｜兵力 96:0｜137 ms
expansion-red ｜图 12010｜红方 胜｜271 回合｜领地 138:0｜兵力 311:0｜124 ms
attack-blue   ｜图 12011｜蓝方 胜｜323 回合｜领地 184:0｜兵力 525:0｜159 ms
attack-red    ｜图 12011｜红方 负｜276 回合｜领地 0:177｜兵力 0:599｜136 ms
defense-blue  ｜图 12012｜蓝方 负｜710 回合｜领地 0:401｜兵力 0:3511｜368 ms
defense-red   ｜图 12012｜红方 负｜804 回合｜领地 0:426｜兵力 0:4596｜379 ms
```

三个陪练（扩张 / 进攻 / 守城），各执红蓝一次。

## 六个子命令

```
node train.js run [哈希]        跑固定六局
node train.js status [哈希]     看练习次数与对手成绩
node train.js replay 哈希 对局ID 复盘一局并导出 JSON
node train.js submit [哈希]     导出已测稿件
node train.js legacy-list       列出 Show1 公开对手及 ID
node train.js legacy --group hard --out 新目录
```

## 关键限制

- **每局最多 1,800 回合**（`candidate-profile.json` 的 `competitive_max_turns`）
- 单局 60 秒，每次动作 2 秒
- 每阶段最多 32 份不同稿件

## 六局不够判定强弱

实测例子：一份断粮稿固定六局 5 胜 1 负，换新图后对同一个对手变成 2 胜 2 平 20 负。

**六局是冒烟测试，不是强度测量。** 想真判断强弱要跑挑战批（24–48 局）
和留出复核（未参与调参的种子）。

## 产物

练习结果写在包内 `.practice/<套题哈希>/<稿件哈希>.json`，不进版本库。

## 三个模式的工作区

| 包 | 规则 | 正式练习上限 |
|---|---|---:|
| `starter-standard.zip` | 双人原版 2.0.1 | 1,800 |
| `starter.zip` | 双人断粮 2.0.1 | 1,800 |
| `starter-ffa.zip` | 四人混战 1.0.0 | 1,800（600 为快测） |
