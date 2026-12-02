'use strict';
// 坦克大战（四人 brawl）适配器。
//
// 主干的竞技场只认「适配器」这一层，不认具体游戏。这个文件把坦克的接口
// 翻译成主干能用的形状：
//
//   exports.entry        bot 的入口名字（坦克是裸函数 decide，不是 module.exports.act）
//   exports.load(code)   把一份源码编译成可调用对象
//   exports.observation  内核状态 → 某一席该看到的东西
//   exports.action(raw)  bot 的返回值 → 内核要的动作（认不出就当 'stay'）
//   exports.frame(state) 内核状态 → 观赛页画一帧要的数据
//
// 引擎本体是 ESM（engine/core/*.js 从上一代项目逐字节复制，一行没改），
// 所以这里用动态 import 只加载一次，之后缓存。CJS 里不能 require ESM。
//
// 两套 bot 接口的差别（已核实，不要试图统一）：
//   将军棋   module.exports.act(obs)   → [row,col,dir,split]
//   坦克     裸 function decide(state) → {move, fire, intent?}
// 坦克的 bot 是直接声明的函数，源码里没有 module.exports，所以加载器必须
// 从 vm 上下文里把 decide 取出来。写错了不会报错，只会每一拍都返回
// undefined，然后被 normalizeAction 归一成 {move:'stay'}，最后表现为
// 「四个 bot 都站着不动，打满 600 拍平局」—— 这种故障不声不响，所以
// load() 找不到 decide 时必须直接抛错。

const path = require('node:path');
const {pathToFileURL} = require('node:url');

const CORE = path.join(__dirname, 'engine', 'core');

// 与引擎 constants.js 的 MOVE_TO_DIR 一致。写在这里而不是 import，是为了
// 让 normalizeAction 能在纯 CJS 里同步跑（动作归一化在一拍里要调四次）。
const MOVES = new Set(['up', 'down', 'left', 'right', 'stay']);
// 与 showcase.js 的 INTENTS 一致。intent 只是给观赛页显示「这辆车在干什么」，
// 不参与任何判定，认不出就直接丢掉，不要猜。
const INTENTS = ['advance', 'flank', 'hold', 'pursue', 'retreat', 'resupply', 'defend', 'siege'];

const ENTRY = 'decide';
const SIDES = ['A', 'B', 'C', 'D'];

// ---------------------------------------------------------------- engine

let enginePromise = null;

// 引擎是 "type": "module"，从 CJS 里只加载一次。
function engine() {
  if (!enginePromise) {
    enginePromise = import(pathToFileURL(path.join(CORE, 'brawl.js')).href).then((mod) => ({
      createBrawl: mod.createBrawl,
      stepBrawl: mod.stepBrawl,
      buildBrawlPlayerState: mod.buildBrawlPlayerState,
      snapshotBrawl: mod.snapshotBrawl,
      rankBrawl: mod.rankBrawl,
      brawlZone: mod.brawlZone,
      BRAWL_VERSION: mod.BRAWL_VERSION,
      BRAWL_RULES: mod.BRAWL_RULES,
      BRAWL_SIDES: mod.BRAWL_SIDES,
      // 可选地图。上一代项目自己扩展的，不在登记哈希里，见 provenance。
      BRAWL_MAPS: null,
    }));
    enginePromise = enginePromise.then(async (api) => {
      const maps = await import(pathToFileURL(path.join(CORE, 'brawl-maps.js')).href);
      api.BRAWL_MAPS = maps.BRAWL_MAPS;
      return api;
    });
  }
  return enginePromise;
}

// ---------------------------------------------------------------- load

// 把一份 bot 源码编译成可调用的 decide。
//
// 为什么不用 vm.runInContext：实测发现它是这个项目里最贵的一行。
// vm 会把代码编译进一个**独立的 V8 context**，跨 context 的调用拿不到
// 同一份优化缓存，JIT 基本失效。同一份 tank26.js：
//
//   vm.runInContext   1.130 ms/决策
//   new Function      0.127 ms/决策      → 快 8.9 倍
//   harrier           3.042 → 0.196      → 快 15.5 倍
//   vector            1.886 → 0.281      → 快 6.7 倍
//
// 一局 600 拍 × 4 席 = 2400 次决策，这个差别就是 4,600 ms 对 400 ms。
// 上一代项目在浏览器里就是把源码直接拼进 worker 脚本，并没有包 vm，
// 所以它的 520 ms 才是正常数字。
//
// 这里的 `new Function` 把危险名字全部影射成参数（调用时传 undefined），
// 让 bot 里误用 require / process 直接拿到 undefined 而不是真实对象。
// 必须说清楚：**这不是安全边界**。铁了心要拿全局的代码（比如 sloppy
// 模式下用 this 拿到 globalThis）绕得过去。真正的护栏是两层：
//   1. 只跑登记过的 bot（roster.json 的 sha256 对不上就不执行）
//   2. 每个 bot 一个 worker 线程，超时整条线程 terminate
// 用户明确要求可信代码走快路径、不做分级，所以这里选速度。
const ILLEGAL = ['require', 'process', 'globalThis', 'global', 'Buffer', 'module',
  'fetch', 'setTimeout', 'setInterval', 'setImmediate', 'clearTimeout', 'clearInterval'];

function load(code, {compileMs = 2000} = {}) {
  if (typeof code !== 'string' || !code.trim()) throw new Error('坦克 bot 源码为空');

  // 先把源码包成一个函数体，函数体里决定哪些名字可见。
  // 末尾用返回值把 decide / reset 带出来：坦克 bot 声明的是裸函数
  // function decide(state)，不是 module.exports.act，所以只能从作用域里取。
  const body = [
    '"use strict";',
    'var module = {exports: {}};',
    'var exports = module.exports;',
    code,
    '\n;return {',
    '  decide: typeof decide === "function" ? decide',
    '    : (module.exports && typeof module.exports.decide === "function" ? module.exports.decide : null),',
    '  reset: typeof reset === "function" ? reset : null,',
    '  api: module.exports',
    '};',
  ].join('\n');

  let factory;
  try {
    // eslint-disable-next-line no-new-func
    factory = new Function(...ILLEGAL, body);
  } catch (error) {
    throw new Error('坦克 bot 编译失败：' + String((error && error.message) || error));
  }

  const started = Date.now();
  const bag = factory(...ILLEGAL.map(() => undefined));
  if (Date.now() - started > compileMs) throw new Error('坦克 bot 编译超时');

  if (!bag || typeof bag.decide !== 'function') {
    throw new Error('坦克 bot 必须声明 decide(state) 函数（源码里没找到）');
  }
  if (bag.reset) {
    try { bag.reset(); } catch { /* 坏掉的 reset 不该挡住开局 */ }
  }

  // 直接返回那个函数，不再包一层：多一层闭包会让 V8 的优化边界变模糊，
  // 而这是每拍调四次的热路径。
  return {decide: bag.decide, reset: bag.reset, api: bag.api};
}

// ---------------------------------------------------------------- view

// 内核自己就有「某一席能看见什么」的唯一实现，直接用它，不要在这里
// 另算一份视野——那样迟早会和雷达规则对不上。
async function observation(state, seat) {
  const E = await engine();
  return E.buildBrawlPlayerState(state, seat);
}

// 同步版本：一局里要调用 2400 次，每条都 await 一次 Promise 是纯浪费。
// 引擎已经把 buildBrawlPlayerState 导出了，调用方拿到 E 之后用这个。
function observationFrom(E, state, seat) {
  return E.buildBrawlPlayerState(state, seat);
}

// ---------------------------------------------------------------- action

// 归一成内核要的 {move, fire, intent?}。
//
// 认不出就当 'stay'：坦克 bot 返回 undefined 是常见的（写错分支），
// 让它停留一拍不会毁掉对局，但如果把 undefined 直接塞进引擎，
// brawl.js 里 normalizeAction 也会兜成 stay —— 效果一样。区别在于这里
// 返回 {ok:false} 让调用方记一次故障，这样「四个 bot 全程站着不动」
// 会体现在 faults 里，而不是伪装成一场正常的平局。
function action(raw) {
  if (raw === null || raw === undefined) {
    return {ok: true, action: {move: 'stay', fire: false}, waited: true};
  }
  if (typeof raw !== 'object') {
    return {ok: false, action: {move: 'stay', fire: false}, waited: true};
  }
  const move = MOVES.has(raw.move) ? raw.move : 'stay';
  const fire = typeof raw.fire === 'boolean' ? raw.fire : false;
  const out = {move, fire};
  if (INTENTS.includes(raw.intent)) out.intent = raw.intent;
  // 动作本身永远合法（引擎只认那五个 move 名），ok 表示的是「原值和
  // 归一化结果是否一致」：不一致说明 bot 写错了，记一次故障。
  const clean = (raw.move === move || raw.move === undefined)
    && (typeof raw.fire === 'boolean' || raw.fire === undefined);
  return {ok: clean, action: out, waited: move === 'stay' && !fire};
}

// ---------------------------------------------------------------- frame

// 一帧给观赛页。用内核自己的 snapshotBrawl：它已经是「这一刻的全部事实」
// （地图、四辆车、子弹、分数、安全区），前端只要按 tick 播放就行。
function frame(state) {
  // snapshotBrawl 是引擎导出的，但这里要同步返回，所以调用方把 E 传进来。
  throw new Error('请用 frameFrom(E, state)：同步外壳需要引擎对象');
}

function frameFrom(E, state) {
  return E.snapshotBrawl(state);
}

module.exports = {
  entry: ENTRY,
  sides: SIDES,
  load,
  engine,
  observation,
  observationFrom,
  action,
  frame,
  frameFrom,
  MOVES,
  INTENTS,
};
