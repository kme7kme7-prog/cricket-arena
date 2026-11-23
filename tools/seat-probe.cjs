// 稿件适配性探测：这些稿件到底能不能打这种对局？
//
// 为什么需要这一层：这个仓库里有三种稿件血统，而且它们在同一个目录里混着放。
// web/classic/bots 下 12 个文件里，只有 4 个是真正的双人展示稿，另外 8 个是
// 早期四人稿（trial-* 与 luna-sentinel / sol-vanguard / terra-bastion）。
// 把四人稿塞进双人局不会报错中断，只会让每一回合都失败，于是整局跑满 600
// 回合、结果是"判平"，看起来像一场正常的比赛。这正是这个项目在文档里警告过
// 的"零故障假平局"，绝不能让它进天梯。
//
// 判据只用两条事实，不猜来源、不看文件名：
//   1. faults —— 稿件抛错或动作超时的次数。整局每回合都失败 → 不适配。
//   2. acted  —— 稿件给出非等待动作的次数。整局从没动过 → 不适配
//                （terra-bastion 这类读四人视野的稿子在双人局里静默不动，
//                 一次错都不报）。
//
// 探测本身是真实跑一局短局（默认 120 回合，约 0.1–0.3 秒），结果只用来
// 做"能不能上"的判断，不落库、不计分、不进天梯 —— 它不伪造任何比赛。
//
// 探测结果按 (赛道, 稿件摘要) 缓存到 artifacts/arena/nodes/probes.json。
// 稿子内容一改摘要就变，缓存自然失效，不会把旧结论套到新代码上。

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const CACHE_DIR = process.env.NODE_STATE_DIR
  ? path.resolve(process.env.NODE_STATE_DIR)
  : path.join(ROOT, 'artifacts', 'arena', 'nodes');
const CACHE_FILE = path.join(CACHE_DIR, 'probes.json');

const PROBE_TURNS = 120; // 短局就够判定"动不动、报不报错"
const CACHE_VERSION = 2; // 判据变了就把版本提上去，旧结论作废

function loadCache() {
  if (!fs.existsSync(CACHE_FILE)) return {version: CACHE_VERSION, entries: {}};
  try {
    const raw = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8'));
    if (!raw || raw.version !== CACHE_VERSION || typeof raw.entries !== 'object') {
      return {version: CACHE_VERSION, entries: {}};
    }
    return raw;
  } catch {
    return {version: CACHE_VERSION, entries: {}};
  }
}

function saveCache(cache) {
  try {
    fs.mkdirSync(CACHE_DIR, {recursive: true});
    const tmp = CACHE_FILE + '.next';
    fs.writeFileSync(tmp, JSON.stringify(cache, null, 2) + '\n', 'utf8');
    fs.renameSync(tmp, CACHE_FILE);
  } catch (error) {
    console.error('[probe] 探测缓存写入失败：' + String((error && error.message) || error));
  }
}

// 判定一条记录算不算"能打"。
//
// 缺失的字段不能当成"没有发生"：拿到 undefined 说明探测本身没拿到这一项
// 数据（接口不一致），不是稿件不落子。这种情况宁可判可用，也不要错杀 ——
// 一次错杀的代价是整个选手库被掏空，而一次漏放的代价只是多跑一局。
function verdict({mode, faults, acted, turns}) {
  if (!Array.isArray(faults) || !Array.isArray(acted)) {
    return {ok: true, reason: '探测结果缺少 faults/acted 字段，不据此判不适配'};
  }
  if (!faults.length || !acted.length) {
    return {ok: true, reason: '探测结果没有席位数据，不据此判不适配'};
  }
  const totalFaults = faults.reduce((a, b) => a + b, 0);
  const totalActed = acted.reduce((a, b) => a + b, 0);
  // 整局几乎每回合都失败：血统不对（典型是四人稿塞进双人局）。
  const fullFault = faults.some((f) => f >= Math.max(4, Math.floor(turns * 0.9)));
  if (fullFault) return {ok: false, reason: '整局每回合都出错（' + totalFaults + ' 次失败），不是这种对局的稿件'};
  // 某个席位整局一次都没落子：读错了观察形状，静默不动。
  const silent = acted.some((a) => a === 0);
  if (silent) return {ok: false, reason: '整局一次都没有落子，不是这种对局的稿件'};
  if (totalActed === 0) return {ok: false, reason: '双方都没动过'};
  return {ok: true, reason: ''};
}

// 对一批候选稿件做探测。返回 Map<id, {ok, reason}>。
//
// 每条 probe 只有一个变量：把一个候选塞进一场由已确认可用的陪练撑起来的短局，
// 看它的 faults / acted。这样一次探测只回答"这个稿子本身行不行"。
async function probeSources({
  mode,
  candidates,
  anchors,
  srcOf,
  run,
  log = () => {},
}) {
  const cache = loadCache();
  const out = new Map();

  for (const cand of candidates) {
    const key = mode + ':' + cand.id + ':' + cand.sha256;
    const hit = cache.entries[key];
    if (hit && typeof hit.ok === 'boolean') {
      out.set(cand.id, {ok: hit.ok, reason: hit.reason || '', cached: true});
      continue;
    }

    // 陪练池里去掉候选自己，保证探测局里"其它席位"都是已知能打的。
    const others = anchors.filter((a) => a.id !== cand.id);
    const needed = (mode === 'ffa' ? 4 : 2) - 1;
    if (others.length < needed) {
      out.set(cand.id, {ok: true, reason: '陪练不足，无法探测，先按可用处理（对局里仍会记录 faults）'});
      continue;
    }
    const seats = [cand, ...others.slice(0, needed)];
    let result;
    try {
      result = await run({
        mode,
        seed: mode === 'ffa' ? 11 : 12010,
        maxTurns: PROBE_TURNS,
        seats: seats.map(srcOf),
      });
    } catch (error) {
      const reason = '探测局跑不起来：' + String((error && error.message) || error);
      out.set(cand.id, {ok: false, reason});
      cache.entries[key] = {ok: false, reason, at: Date.now()};
      continue;
    }

    // 只关心候选自己那个席位（它总是第 0 席）。
    // 字段缺失时保持 undefined，交给 verdict 判"不作结论"而不是判不适配。
    const faults = Array.isArray(result.faults) && result.faults.length ? [result.faults[0] || 0] : undefined;
    const acted = Array.isArray(result.acted) && result.acted.length ? [result.acted[0] || 0] : undefined;
    const turns = Number.isInteger(result.turns) ? result.turns : PROBE_TURNS;
    const v = verdict({mode, faults, acted, turns});
    out.set(cand.id, {...v, cached: false});
    cache.entries[key] = {ok: v.ok, reason: v.reason, at: Date.now()};
    log('探测 ' + cand.id + '（' + mode + '）：' + (v.ok ? '可用' : '不适配 —— ' + v.reason));
  }

  // 顺手清掉已经不在选手库里的旧条目，缓存不会无限长。
  const live = new Set(candidates.map((c) => mode + ':' + c.id + ':' + c.sha256));
  for (const key of Object.keys(cache.entries)) {
    if (key.startsWith(mode + ':') && !live.has(key)) delete cache.entries[key];
  }
  saveCache(cache);
  return out;
}

module.exports = {probeSources, verdict, PROBE_TURNS, loadCache};
