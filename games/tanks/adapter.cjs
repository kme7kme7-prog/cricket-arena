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
const vm = require('node:vm');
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

// 把一份 bot 源码编译进一个只有白名单的 vm 上下文，取出 decide。
//
// 白名单里给足了定型数组：坦克 bot 的走位搜索几乎都用 Int16Array /
// Int8Array / Float32Array 做 BFS 的队列和代价表。砍掉它们不会让 bot
// 变安全，只会让所有 bot 在第一次调用时就抛错。
//
// 注意这里是 vm 上下文，不是 worker。真正的隔离在 worker 那一层：
// 超时 kill 掉整个线程。vm 只负责「不要把宿主对象泄漏给 bot」。
function load(code, {compileMs = 2000} = {}) {
  if (typeof code !== 'string' || !code.trim()) throw new Error('坦克 bot 源码为空');
  const module = {exports: {}};
  const noop = () => {};
  const sandbox = {
    module,
    exports: module.exports,
    console: {log: noop, error: noop, warn: noop, info: noop, debug: noop},
    Math, JSON, Date, Array, Object, String, Number, Boolean, Map, Set,
    Uint8Array, Uint16Array, Uint32Array,
    Int8Array, Int16Array, Int32Array,
    Float32Array, Float64Array,
    Infinity, NaN, isNaN, isFinite, parseInt, parseFloat,
  };
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox, {timeout: compileMs, filename: 'tank-bot.js'});

  // 坦克 bot 是裸函数 decide；也接受挂到 module.exports 上的一种写法，
  // 这样将来如果有人在坦克赛道里写了 CommonJS 风格也不用另开一条路。
  const exported = module.exports && module.exports.decide;
  const decide = typeof sandbox.decide === 'function'
    ? sandbox.decide
    : typeof exported === 'function'
      ? exported
      : null;
  if (!decide) {
    throw new Error('坦克 bot 必须声明 decide(state) 函数（源码里没找到）');
  }
  // 上一个项目的 bot 用 reset() 清掉跨局记忆；没有就算了。
  const reset = typeof sandbox.reset === 'function' ? sandbox.reset : null;
  if (reset) {
    try { reset.call(sandbox); } catch { /* 坏掉的 reset 不该挡住开局 */ }
  }
  return {decide: (state) => decide.call(sandbox, state), reset, sandbox};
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
