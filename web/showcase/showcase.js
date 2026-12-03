// 示例对局：擂台机封面、各游戏大厅的预览卡和观战室都只播这一批（tools/build-showcase-web.mjs 从
// frontend-showcase 压出来的 14 场真实对局），不读实时接口，也不跟着实时比赛变。
//
//   listShowcase(game, modes?)  某个游戏的示例对局清单（index.json 里的条目），按「换一局」的轮换顺序排好
//   loadShowcase(entryOrId)     取一场的数据（同一个地址只取一次）
//   decodeGenerals(data)        将军棋：把「第 0 回合整盘 + 每回合变化」展开成定长数组

const cache = new Map();
function getJson(url) {
  if (!cache.has(url)) {
    const p = fetch(url, {headers: {accept: 'application/json'}})
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`${url} → ${r.status}`))));
    p.catch(() => cache.delete(url));
    cache.set(url, p);
  }
  return cache.get(url);
}

export const loadIndex = () => getJson('/showcase/index.json');

// 「换一局」轮着换模式：同一个游戏的不同模式交错排，第一场永远是这个游戏的招牌模式
const ORDER = {
  generals: ['duel-standard', 'duel-supply', 'ffa'],
  tanks: ['tank-brawl', 'tank-duel'],
  maze: ['maze-duel', 'maze-ffa'],
};

export async function listShowcase(game, modes = null) {
  const idx = await loadIndex();
  const all = (idx.games && idx.games[game]) || [];
  const order = (modes || ORDER[game] || []).filter((m) => all.some((x) => x.mode === m));
  const lanes = order.map((m) => all.filter((x) => x.mode === m));
  const out = [];
  for (let k = 0; lanes.some((l) => k < l.length); k++) for (const l of lanes) if (k < l.length) out.push(l[k]);
  return out;
}

export async function findShowcase(id) {
  const idx = await loadIndex();
  for (const list of Object.values(idx.games || {})) {
    const hit = list.find((x) => x.id === id);
    if (hit) return hit;
  }
  return null;
}

// 坦克回放只在地图变了的那一拍存地图；取回来以后把没存的那些拍指回上一张（同一个数组，不多占内存）
function fillTankMaps(d) {
  if (d && d.enc === 'showcase-tanks-1' && !d.filled) {
    let map = null;
    for (const f of d.frames || []) { if (f.map) map = f.map; else f.map = map; }
    d.filled = true;
  }
  return d;
}
export const loadShowcase = (entry) => getJson(typeof entry === 'string' ? `/showcase/${entry}.json` : entry.file).then(fillTankMaps);

// 对局号的短写法：DS-1 原版、SU-1 断粮、FFA-1 将军棋四人、TD-1 坦克拆家、TB-1 坦克乱斗、MD-1/MF-1 迷宫
const SHORT = {'duel-standard': 'DS', 'duel-supply': 'SU', ffa: 'FFA', 'tank-duel': 'TD', 'tank-brawl': 'TB', 'maze-duel': 'MD', 'maze-ffa': 'MF'};
export const shortTag = (entry) => {
  const n = String(entry.id).match(/-(\d+)$/);
  return `${SHORT[entry.mode] || entry.mode.toUpperCase()}-${n ? n[1] : ''}`;
};

// code = 地形×16 + (owner+1)×2 + supplied；地形 0 平地 1 山 2 城 3 主城
export function decodeGenerals(d) {
  const N = d.width * d.height, T = d.turns.length;
  const ter = new Uint8Array(T * N), own = new Int8Array(T * N), army = new Int32Array(T * N), sup = new Uint8Array(T * N);
  const put = (j, k, a) => { ter[j] = k >> 4; own[j] = ((k >> 1) & 7) - 1; sup[j] = k & 1; army[j] = a; };
  for (let i = 0; i < N; i++) put(i, d.c0[i], d.a0[i]);
  for (let f = 1; f < T; f++) {
    const b = f * N, p = b - N;
    ter.copyWithin(b, p, b); own.copyWithin(b, p, b); army.copyWithin(b, p, b); sup.copyWithin(b, p, b);
    const row = d.d[f - 1];
    for (let k = 0; k < row.length; k += 3) put(b + row[k], row[k + 1], row[k + 2]);
  }
  return {N, T, n: d.width, ter, own, army, sup, turns: Int32Array.from(d.turns)};
}
