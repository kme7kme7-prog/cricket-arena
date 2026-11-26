# 四人乱斗：规则与 Bot 合同 · 2.6

本文件自包含四人场规则。入口为 `brawl.html`，引擎 `src/core/brawl.js`。它使用独立的 `runBrawl`，没有基地。双人 `enemy/base/enemyBase/baseRadar` 在这里不存在；双人 bot 需要改写目标选择与输入处理后才能参赛。

## 交付与执行

提交 UTF-8 单文件 JavaScript，最多 65536 字节，顶层声明普通同步函数 `decide(state)`。不使用模块、依赖或网络。顶层变量在本场自己的 Worker 中保留；新局重新初始化。引擎仅在坦克在场时调用它，复活期间 `tick` 会跳跃，不能用调用次数代替比赛时间。

```js
function decide(state) {
  return {move:'stay', fire:false, intent:'hold'};
}
```

`move` 为 `up/right/down/left/stay`；非法值按 `stay`。`fire` 必须是布尔值，否则按 `false`。返回 null、数字或缺字段会规范化为合法保底动作。不要用 async/Promise。可选 `intent` 为 `advance/flank/hold/pursue/retreat/resupply/defend/siege`；它只是观众看见的自报意图，不影响能力，也不给其他 bot。应如实报告当前动作目的。

每次决策及动作规范化预算 50ms；异常或超时即让该选手出局，剩余选手继续。浏览器启动预算 3 秒，无回应看门狗 1 秒，死循环 Worker 被终止。正常执行在 Worker 内计时，不把消息往返算进 50ms。墙钟预算受设备负载影响，不是指令级确定性。取消则销毁全部 Worker，不生成判负比赛。

防呆扫描会拒绝这些源码词，包括注释中的匹配：`import`、`importScripts`、`fetch`、`XMLHttpRequest`、`WebSocket`、`localStorage`、`indexedDB`、`eval`、`Date.now`、`performance`、`Math.random`、`setTimeout`、`setInterval`、`new Date`、`async`、`await`、`Promise`、`queueMicrotask`。同步决策不能排入调用结束后继续运行的任务，Node 评测不允许动态生成代码。不要访问 Worker 通信、改处理器或尝试沙箱逃逸。本地运行可信代码；源码扫描、Worker 和 Node VM 不构成公开投稿的恶意代码安全边界。

## 地形与物理

- 地图 26×26，`map[y][x]`，原点左上，右为 +x、下为 +y。`0` 空地，`1` 可破坏砖，`2` 钢，`3` 河，`4` 草。四人场没有地形 5。地图及拆砖变化公开。
- 坦克占 2×2，坐标为左上角，范围 0..24。每拍最多走一格；四格全为空地或草且不与其他在场车重叠才可移动。不能按单格角色寻路。撞墙、撞车仍转向。`stay` 不转向。
- 朝向 `0` 上、`1` 右、`2` 下、`3` 左。先开火后移动，炮口采用行动前朝向；要朝新方向开火，应先转向、下一拍再发射。
- 逻辑炮口：上 `(x,y-1)`，右 `(x+2,y)`，下 `(x,y+2)`，左 `(x-1,y)`。画面炮塔居中，碰撞仍按上述整数格。垂直炮线沿坦克左列，水平炮线沿上排。
- 炮弹先结算当前格，再逐格最多飞三格。钢吸收；砖吸收并消失；河、草不挡弹。炮弹在同一微步落同格或交换格会相撞消失，自己的炮弹也可能相撞。贴脸拆砖发生在移动之后，不能同拍打掉墙并走进它。
- 自己的弹仅有发射初期三拍自伤豁免（包含发射拍），不能永久当作安全；雷达不提供弹主。复活保护让子弹穿过；受击缓冲吸收后续炮弹。

## 生命、装甲与胜负

正常速度每秒 10 拍，最多 600 拍（tick 0..599），即 60 秒；播放倍速不改变模拟结果。

| 规则 | 数值 |
|---|---|
| 每人生命 | 3，装甲归零扣一条 |
| 每次出生装甲 | 2，普通有效命中减 1 |
| 受击缓冲 | 4 拍，不会因再次受击续期 |
| 复活等待 | 20 拍，之后满装甲 |
| 复活保护 | 最多 16 拍，实际开火立即解除，同拍能受伤 |
| 普通射击 | 间隔 6 拍，每人最多两枚在场弹 |
| 速射 | 间隔 4 拍，持续 80 拍，弹数上限仍为两枚 |
| 计分 | 对其他坦克造成 1 点有效装甲伤害得 1 分；击毁额外 2 分 |

最后只剩一名有生命的选手，立即结束。等待复活也算仍有生命。到时依次比较：非异常/超时者优先 → 仍有生命者优先 → 分数 → 击毁数 → 剩余生命 → 当前装甲。全部相同共享名次，第一名可以并列，不用字母或槽位强行破平。正常同时全灭时仍按此排序；若全部因异常/超时出局，则无有效胜者。

伤害分只奖励真正扣甲，保护或缓冲吸收不算。自伤、危险区伤害不给任何人分数。高分出局者不能赢过存活者；不会给落后方暗中加成。普通阵亡后，已经发出的弹仍继续飞；异常出局会清除其弹。

## 阶段、缩圈与补给

`skirmish` 为 0..199，`collapse` 为 200..449，`finale` 为 450..599。20 秒开始缩圈；45 秒的全场雷达脉冲持续 20 拍（450..469）；50 秒起全场坦克持续公开（500..599）。`arena.radarPulse` 在这两个区间为 `true`。炮弹视野始终只有六格。

安全区用闭区间 `min..max` 表示，x/y 共用。**整个 2×2 车身必须在内**：`x>=min && y>=min && x+1<=max && y+1<=max`。

| tick | 安全区 min / max |
|---|---|
| 0..199 | 0 / 25 |
| 200..249 | 2 / 23 |
| 250..299 | 3 / 22 |
| 300..349 | 4 / 21 |
| 350..399 | 5 / 20 |
| 400..449 | 6 / 19 |
| 450..499 | 7 / 18 |
| 500..549 | 8 / 17 |
| 550..599 | 9 / 16 |

从 tick 200 起，每十拍对危险区内的车扣一格装甲，不受复活保护和受击缓冲豁免。判定在本拍移动和子弹之后；提前规划撤离路线，不能依赖无敌穿圈。复活选当前安全区里距原始出生点曼哈顿距离最近的合法空位；同距先 y 后 x。有车占据时避开它们，没有位置则等待一拍重试。复活朝向使用原出生朝向。

第一轮补给 tick 30 预告、45 落地，以后每 100 拍一轮。落地保留 80 拍，拾取或被圈挤出则消失。类型依次速射、维修；位置围绕中场五处候选，按 `(seed+cycle)%5` 选取，再找当前安全区的最近合法落点。位置与时间公开，不依据落后者安排。

车身与 2×2 补给重叠才拾取。维修加一格装甲，满甲不会消耗；速射剩余设为 80，不累加。拾取在伤害、阵亡和复活之后，不能用同拍维修救回致命伤。输入中的预告/落地状态是上拍留下的；边界请依据 appearTick/expireTick 预测。

## 输入对象

```js
{
  mode:'brawl', tick:123, mapId:'crossroads',
  map:[], // 26行、每行26个整数；当前地形的独立拷贝
  random:123456789, // 本拍确定性无符号32位输入，不是0..1小数
  self:{id:'A',x:2,y:22,dir:0,lives:3,hp:2,maxHp:2,onField:1,
    respawnTicks:0,invincibleTicks:0,fireCooldown:0,hurtTicks:0,rapidTicks:0},
  opponents:[ // 三名；公开状态，没有隐藏位置、装甲或冷却
    {id:'B',points:0,damage:0,kills:0,deaths:0,status:'active',lives:3,respawnTicks:0}
  ],
  scoreboard:[], // 同样的公开字段，含自己共四名
  radar:{
    tanks:[{id:'B',x:4,y:20,dir:2,hp:1,maxHp:2,
      invincibleTicks:0,hurtTicks:0,rapidTicks:0}],
    bullets:[{x:3,y:19,dir:2}] // 没有owner
  },
  arena:{mode:'brawl',totalTicks:600,phase:'skirmish',radarPulse:false,
    safeZone:{min:0,max:25,nextShrinkTick:200,nextMin:2},
    nextDropTick:130, // 下一次预告，不是落地
    supply:null // 或下面的对象
  }
}
// supply 示例：
// {id:0,x:12,y:8,type:'rapid',appearTick:45,expireTick:125,available:true}
```

对手 `status` 为 `active/eliminated/error/timeout`。active 可能正在等复活；用 lives/respawnTicks 分辨。不在雷达中不能当作已经阵亡。id 稳定用于历史记忆；别把列表位置当目标身份。

普通雷达以自己左上角为中心，切比雪夫距离 `max(abs(dx),abs(dy))<=6`。敌车四格中任意一格是草时，在距离 3..6 格会隐藏；距离不超过 2 格则可见。**实际发射**后，开火者从下一拍起向所有对手暴露 8 拍（包括同拍开火后移入草丛的情形）；冷却未好或已有两枚在场弹时，请求开火不会触发暴露。45 秒雷达脉冲和 50 秒后的持续公开均可穿透草丛，且不受六格范围限制。子弹无草丛隐藏，仍只在六格内可见。敌车冷却、意图、隐藏实时坐标/装甲不公开。观众视角的全场信息和回放不得作为决策输入。最后目击是历史，必须保留时间并降低置信度。

`hurtTicks/rapidTicks` 在动作实际结算前减一：输入 hurtTicks=1 本拍将失效；命中帧为 4，最早四拍后能再受普通伤害。开火冷却在拍末减一，发射后的帧为 5（速射为 3）；场上已两发或冷却未好时，开火无效且不重置冷却。生命数包括当前这一条命。

## 席位与结算顺序

地图 ID：`crossroads` 十字猎场、`islands` 四桥孤岛、`ruins` 环形废墟。均为 90 度对称，测试覆盖全部缩圈边界的 2×2 通行性。

原始席位：A `(2,22)` 朝上；B `(2,2)` 朝右；C `(22,2)` 朝下；D `(22,22)` 朝左。种子打乱四份源文件与席位的对应，回放 `meta.seatSlots` 是 `{A:源文件索引,...}`，索引 0..3；排行要先还原参赛者。

每拍决策使用同一份行动前战场。之后更新计时/阶段/补给，按 tick%4 轮换顺序执行开火，再按同顺序移动，随后炮弹、危险区、冷却、阵亡/复活、拾取、终局判断。轮换顺序为 ABCD、BCDA、CDAB、DABC。它降低固定先手影响，但不是严格同时移动；逻辑炮口也有格点方向差异。严谨比较应轮换源文件槽位和种子，不应宣称地图对称就绝对无偏。

## 本地评测入口

在项目根目录建自己的 `entries/<名字>/evaluate.mjs`。以下仅演示一次完整对局，不是验证胜率的充分样本：

```js
import {readFileSync,writeFileSync} from 'node:fs';
import {runBrawl} from '../../engine/src/core/brawl.js';
import {createLocalAdapter} from '../../engine/src/runner/match-runner.js';
import {validateBrawlReplay} from '../../engine/src/runner/brawl-replay.js';
const sources=['./entries/my-bot/bot.js',
  './engine/src/bots/brawl-practice-rookie.js','./engine/src/bots/brawl-practice-patrol.js',
  './engine/src/bots/brawl-practice-guard.js'].map(p=>readFileSync(p,'utf8'));
const replay=await runBrawl({mapId:'crossroads',seed:7,
  botSources:sources,adapterFactory:createLocalAdapter});
validateBrawlReplay(replay);
writeFileSync('./entries/my-bot/example.json',JSON.stringify(replay));
console.log(replay.ranking.map(r=>({...r,sourceIndex:replay.meta.seatSlots[r.id]})));
```

`node entries/my-bot/evaluate.mjs`；路径按实际目录调整。回放在四人页「打开回放」读取。旧 `evaluate-bot.mjs` 是经典双人评测，不能测四人。`npm run brawl:benchmark` 现在测试基础陪练；旧强 bot 已封存，不是交付门槛。比赛数据含完整裁判帧，用于赛后评估；bot 只能收到上文过滤后的 state。

三个基础陪练是新兵、巡逻兵、守卫，源码路径见上例。它们有正常移动、直线瞄准和基本进圈；没有原版的多目标风险计算、残甲收割、弹主记忆和对手学习。守卫仅有简单单步躲弹与近处维修。所有玩家仍用同一套游戏规则。

陪练使用公开的较慢反应节奏：新兵每 3 拍行动、每 15 拍射击机会；巡逻兵每 2 拍行动、每 12 拍射击机会；守卫每 2 拍行动、每 10 拍射击机会。未到行动拍会停留，射击还需满足瞄准和冷却条件。这是 bot 自身决策限制，比赛规则没有修改，也不会对不同参赛者临时调整。

也可直接在项目根目录执行统一评测器（输出只放你自己的目录）：

```text
node engine/scripts/practice-benchmark.mjs --bot entries/my-bot/bot.js --slots 0,1 --seeds 2,7 --out entries/my-bot/practice
node engine/scripts/practice-benchmark.mjs --bot entries/my-bot/bot.js --slots 2,3 --seeds 101,207 --out entries/my-bot/holdout
```

每条命令三图 × 两种子 × 两槽位，共 12 场；默认不指定 slots 则四槽位共 24 场。报告含源码哈希、参赛者归属、正常胜/并列/负、运行失败和完整回放。不要将旧强对手的战绩与基础陪练战绩混在一起。旧强源码及旧路径保留供历史复跑，不能替代这里指定的默认对手。

上面两组命令是测试起点，不是固定流程或场数要求。鼓励自主迭代，建议覆盖三图、多个种子和四种槽位，并用留出对局复核；测试规模和修正轮数由作者判断。按阶段保存源码与真实回放，不设置最低胜率，不要求击败封存 bot。愿意检验更强对手时可自选封存 bot 或其他作品，挑战成绩与陪练成绩分别记录。规则可以创造交锋机会，但不能保证每场都精彩，基础陪练也不代表所有独立策略。
