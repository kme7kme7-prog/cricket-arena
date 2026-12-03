// 首页右侧的对局预览：三个游戏都只播存好的对局，用页面的纸面三色重画，不读实时接口，也不跟着实时比赛变。
// 擂台机封面（cover: true）先放封面专用的几场（/machine/featured/cover-*.json），「换一局」再轮到示例对局；
// 大厅预览卡不带 cover，只在示例对局（/showcase/，14 场真实对局压出来的）里轮着换模式。
//
//   将军棋    原版 / 断粮 / 四人混战，画领地、山、城和兵力；断粮局被切断的地压一层斜线
//   坦克大战  四人乱斗 / 1v1 拆家，用坦克大战页同一份画法换简笔皮肤（拆家局多画两座基地）
//   迷宫坦克  1v1 / 四人乱斗，回放只存动作，在浏览器里用服务器同一份引擎重算，哈希对不上就不播
//
// 拿不到回放就如实说拿不到，不拿假数据凑。
import {listShowcase, loadShowcase, decodeGenerals, shortTag} from '/showcase/showcase.js';

const TAU = Math.PI * 2;

// 封面专用的几场（tools/build-machine-cover.mjs 生成，格式和示例对局一样）：
// 将军棋两场 Astra 的 1v1 原版（左右镜像过，灰方左上、橙方右下），播完自动换下一场，两场放完进示例对局；
// 坦克大战是 Grok、DeepSeek、Gemini 同场的一局四人乱斗，迷宫坦克是上一版封面放的那场
const COVER = {
  generals: ['/machine/featured/cover-generals-1.json', '/machine/featured/cover-generals-2.json'],
  tanks: ['/machine/featured/cover-tanks.json'],
  maze: ['/machine/featured/cover-maze.json'],
};
// 第 k 场：封面模式下先轮封面那几场，后面接示例对局；返回 {pick, count, url}（url 有值就是封面场）
async function choose(game, k, modes, cover) {
  const list = await listShowcase(game, modes), head = cover ? COVER[game] : [];
  const count = list.length + head.length;
  if (!count) throw new Error('示例对局清单是空的');
  const i = k % count;
  if (i < head.length) return {pick: null, count, url: head[i]};
  return {pick: list[i - head.length], count, url: null};
}
const hexTag = (id) => String(id || '').replace(/[^0-9a-z]/gi, '').slice(0, 6).toUpperCase();

export function rgba(hex, a = 1) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex).trim());
  const n = m ? parseInt(m[1], 16) : 0x808080;
  return `rgba(${n >> 16 & 255},${n >> 8 & 255},${n & 255},${a})`;
}

// 席位画法：0 墨色实心、1 朱色实心、2 墨色空心、3 朱色空心。四人场靠实心/空心再分一次，
// 不另外造颜色。

function fitSquare(B) {
  const S = Math.floor(Math.min(B.w, B.h));
  return {S, x: Math.round(B.x + (B.w - S) / 2), y: Math.round(B.y + (B.h - S) / 2)};
}

function parseHex(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || '').trim());
  const n = m ? parseInt(m[1], 16) : 0x808080;
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

// 战场外框：微提亮的绘图底 + 1px 细实线框 + 四角图纸裁切刻度，支持任意宽高比矩形（含变形过渡）
function fillBoardBg(g, x, y, S, C) {
  if (!C.boardBg) return;
  g.fillStyle = C.boardBg;
  g.fillRect(x, y, S, S);
}
function strokeRectFrame(g, x, y, w, h, C) {
  g.save();
  g.strokeStyle = C.rule || rgba(C.ink, C.dark ? 0.24 : 0.28);
  g.lineWidth = 1;
  g.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
  // 四角外侧极细的图纸定位短线（不压地图、不抢焦点）
  const gap = 3, len = 5;
  g.strokeStyle = rgba(C.ink, 0.22);
  g.beginPath();
  // 左上
  g.moveTo(x - gap - len, y + 0.5); g.lineTo(x - gap, y + 0.5);
  g.moveTo(x + 0.5, y - gap - len); g.lineTo(x + 0.5, y - gap);
  // 右上
  g.moveTo(x + w + gap, y + 0.5); g.lineTo(x + w + gap + len, y + 0.5);
  g.moveTo(x + w - 0.5, y - gap - len); g.lineTo(x + w - 0.5, y - gap);
  // 左下
  g.moveTo(x - gap - len, y + h - 0.5); g.lineTo(x - gap, y + h - 0.5);
  g.moveTo(x + 0.5, y + h + gap); g.lineTo(x + 0.5, y + h + gap + len);
  // 右下
  g.moveTo(x + w + gap, y + h - 0.5); g.lineTo(x + w + gap + len, y + h - 0.5);
  g.moveTo(x + w - 0.5, y + h + gap); g.lineTo(x + w - 0.5, y + h + gap + len);
  g.stroke();
  g.restore();
}
function strokeBoardFrame(g, x, y, S, C) { strokeRectFrame(g, x, y, S, S, C); }

// 斜线排线：画山、画缩圈外的危险区。45° 的线在格子里自己截断，不用 clip。
function hatch(g, x, y, w, h, step) {
  for (let d = step; d < w + h; d += step) {
    const ax = x + Math.max(0, d - h), ay = y + Math.min(d, h);
    const bx = x + Math.min(d, w), by = y + Math.max(0, d - w);
    g.moveTo(ax, ay); g.lineTo(bx, by);
  }
}

const short = (id) => String(id || '').slice(0, 6).toUpperCase();

// 主城：三个尖的皇冠
function crown(g, cx, cy, w) {
  const h = w * 0.72, l = cx - w / 2, r = cx + w / 2, t = cy - h / 2, b = cy + h / 2;
  g.beginPath();
  g.moveTo(l, b); g.lineTo(l, t); g.lineTo(cx - w / 4, cy); g.lineTo(cx, t - h * 0.1);
  g.lineTo(cx + w / 4, cy); g.lineTo(r, t); g.lineTo(r, b); g.closePath();
  g.fill();
}
// 城：上沿带三个垛口的城墙剪影（只出路径，填色和描边由调用的地方定）
function castle(g, x, y, s) {
  const L = x + s * 0.12, R = x + s * 0.88, T = y + s * 0.32, B = y + s * 0.88, h = s * 0.13, w = (R - L) / 5;
  g.beginPath();
  g.moveTo(L, B); g.lineTo(L, T - h); g.lineTo(L + w, T - h); g.lineTo(L + w, T); g.lineTo(L + 2 * w, T);
  g.lineTo(L + 2 * w, T - h); g.lineTo(L + 3 * w, T - h); g.lineTo(L + 3 * w, T); g.lineTo(L + 4 * w, T);
  g.lineTo(L + 4 * w, T - h); g.lineTo(R, T - h); g.lineTo(R, B); g.closePath();
}

// ================================================================= 将军棋
// k：示例对局里的第几场（原版、断粮、四人混战交错排）；modes 只放某几个模式
export async function loadGenerals(getJson, {k = 0, modes = null, cover = false} = {}) {
  const ch = await choose('generals', k, modes, cover), count = ch.count;
  const data = await loadShowcase(ch.url ? {file: ch.url} : ch.pick);
  const pick = ch.pick || {id: data.id, modeLabel: '1v1 原版', result: data.result};
  const tag = ch.url ? String(data.seed) : shortTag(pick);
  const {N, T, n, ter, own, army, sup, turns} = decodeGenerals(data);
  if (!T || !n) throw new Error('回放帧的格式对不上');
  const names = (data.seats || []).map((s) => s.name), P = names.length, duel = P === 2;
  const supplyMode = data.mode === 'duel-supply';
  const turnsPerFrame = T > 1 ? Math.max(1, (turns[T - 1] - turns[0]) / (T - 1)) : 1;
  const events = findMoments({T, N, ter, own, army, P});
  const speed = reducedMotion() ? () => 1 : pacing(events, firstTouch({T, N, n, own}), T, turnsPerFrame);
  const frameAt = (t) => Math.min(T - 1, Math.max(0, Math.floor(t)));
  const tally = (t) => {
    const base = frameAt(t) * N, land = names.map(() => 0), troops = names.map(() => 0);
    for (let i = 0; i < N; i++) { const o = own[base + i]; if (o >= 0 && o < P) { land[o]++; troops[o] += army[base + i]; } }
    return {land, troops};
  };

  const fx = momentClock(events);

  return {
    game: 'generals', id: pick.id, tag, count, mode: pick.modeLabel,
    // 封面场播完不重播，交给页面换下一场
    autoNext: Boolean(ch.url),
    href: '/generals/',
    seats: names.map((name, i) => ({name, style: i})),
    versus: '',
    winner: Number.isInteger(data.winner) ? data.winner : -1,
    result: data.result || pick.result || '',
    total: T - 1, rate: 16 / turnsPerFrame, hold: 4,
    moments: events, reset() { fx.reset(); },
    speed,
    feed(t) {
      const out = [];
      for (let i = 0; i < events.length; i++) {
        const e = events[i];
        if (e.f > t) break;
        const text = e.kind === 'city' ? (e.steal ? '夺下敌城' : '占城')
          : e.kind === 'army' ? `主力 −${e.amount} 兵` : duel ? '夺将获胜' : '夺将';
        out.push({
          id: `g:${e.f}:${i}`, at: e.f,
          kind: e.kind === 'general' ? 'kill' : e.kind === 'army' ? 'hit' : 'buff',
          who: e.who, target: e.kind === 'general' && !duel ? e.target : undefined, text, important: e.kind !== 'city',
        });
      }
      return out;
    },
    clock: (t) => {
      const v = speed(t);
      return `第 ${turns[frameAt(t)]} / ${turns[T - 1]} 回合${v >= 1.5 ? ` · ×${Math.round(v)}` : ''}`;
    },
    // 图例里的实时数字：占了多少格、手上一共多少兵（占地多不一定赢，兵力突然掉下去才是看点）
    values(t) {
      const {land, troops} = tally(t);
      // 四人局图例挤，只写格数
      if (!duel) return land.map((v) => `${v} 格`);
      return land.map((v, i) => `${v} 格 · ${troops[i].toLocaleString('zh-CN')} 兵`);
    },
    // 对波条（只有双人局）：黑方占的比例，格数和兵力各算一半
    balance: duel ? (t) => {
      const {land, troops} = tally(t);
      const share = (a) => (a[0] + a[1] ? a[0] / (a[0] + a[1]) : 0.5);
      return 0.5 * share(land) + 0.5 * share(troops);
    } : null,
    // 四人局：地被吃光的席位在图例里淡掉
    out(t) {
      if (duel) return names.map(() => false);
      return tally(t).land.map((v) => v === 0);
    },
    // 先算这一刻在放的特效和震动，整张棋盘跟着抖，特效画在最上面
    draw(g, B, t, C) {
      const live = fx.live(t), now = performance.now();
      let shake = 0;
      for (const [e, age] of live) shake = Math.max(shake, MOMENT[e.kind].shake * Math.max(0, 1 - age / MOMENT[e.kind].shakeFor) ** 2);
      g.save();
      if (shake > 0.2 && !reducedMotion()) g.translate(shake * Math.sin(now * 0.09), shake * Math.cos(now * 0.113));
      this.paint(g, B, t, C);
      const {S, x, y} = fitSquare(B);
      strokeBoardFrame(g, x, y, S, C);
      for (const [e, age] of live) drawMoment(g, e, age, {S, x0: x, y0: y, n, C});
      g.restore();
    },
    paint(g, B, t, C) {
      const {S, x: x0, y: y0} = fitSquare(B), s = S / n, base = frameAt(t) * N;
      const at = (i) => [x0 + (i % n) * s, y0 + Math.floor(i / n) * s];
      // 席位：0 墨实、1 朱实、2 墨空心、3 朱空心（空心席位是更淡的色块 + 一圈本色细边）
      const seatCol = (o) => (o === 1 || o === 3 ? C.accent : C.ink);
      const fill = (o) => (o === 0 ? C.fill0 : o === 1 ? C.fill1 : o === 2 ? rgba(C.ink, C.dark ? 0.1 : 0.07) : rgba(C.accent, C.dark ? 0.13 : 0.1));
      fillBoardBg(g, x0, y0, S, C);
      // 底格
      g.strokeStyle = C.grid; g.lineWidth = 1; g.beginPath();
      for (let i = 0; i <= n; i++) {
        const p = Math.round(i * s) + 0.5;
        g.moveTo(x0 + p, y0 + 0.5); g.lineTo(x0 + p, y0 + S + 0.5);
        g.moveTo(x0 + 0.5, y0 + p); g.lineTo(x0 + S + 0.5, y0 + p);
      }
      g.stroke();
      // 四层要一眼分开：空地是纸色，山是暖灰底加深色斜线，黑方是偏冷的墨灰实块，红方是淡朱实块
      g.fillStyle = C.mtn;
      for (let i = 0; i < N; i++) if (ter[base + i] === 1) { const [x, y] = at(i); g.fillRect(x + 1, y + 1, s - 1, s - 1); }
      g.strokeStyle = C.mtnLine; g.lineWidth = 1; g.beginPath();
      for (let i = 0; i < N; i++) {
        if (ter[base + i] !== 1) continue;
        const [x, y] = at(i);
        hatch(g, x + 1, y + 1, s - 2, s - 2, Math.max(3, s / 5.5));
      }
      g.stroke();
      for (let i = 0; i < N; i++) {
        const o = own[base + i];
        if (o < 0) continue;
        const [x, y] = at(i);
        g.fillStyle = fill(o);
        g.globalAlpha = supplyMode && !sup[base + i] ? 0.5 : 1;
        g.fillRect(x + 1, y + 1, s - 1, s - 1);
      }
      g.globalAlpha = 1;
      if (P > 2) {
        g.lineWidth = 1;
        for (let i = 0; i < N; i++) {
          const o = own[base + i];
          if (o < 2 || ter[base + i] === 3) continue;
          const [x, y] = at(i);
          g.strokeStyle = rgba(seatCol(o), 0.5); g.strokeRect(x + 2.5, y + 2.5, s - 4, s - 4);
        }
      }
      // 断粮：和主将断开的地不产兵，色块淡一半再压一层本色斜线
      if (supplyMode) {
        for (const o of [0, 1]) {
          g.strokeStyle = rgba(seatCol(o), 0.55); g.lineWidth = 1; g.beginPath();
          for (let i = 0; i < N; i++) {
            if (own[base + i] !== o || sup[base + i]) continue;
            const [x, y] = at(i);
            hatch(g, x + 1, y + 1, s - 2, s - 2, Math.max(3, s / 4));
          }
          g.stroke();
        }
      }
      // 城：一块淡色的城墙剪影，兵力写在城墙正中；主城：实心块里一顶皇冠
      for (let i = 0; i < N; i++) {
        const tt = ter[base + i];
        if (tt < 2) continue;
        const [x, y] = at(i), o = own[base + i];
        const col = o >= 0 ? seatCol(o) : C.faint;
        if (tt === 3) {
          const hollow = o >= 2;
          g.fillStyle = hollow ? fill(o) : col; g.fillRect(x + s * 0.1, y + s * 0.1, s * 0.8, s * 0.8);
          if (hollow) { g.strokeStyle = col; g.lineWidth = 1.5; g.strokeRect(x + s * 0.1 + 0.75, y + s * 0.1 + 0.75, s * 0.8 - 1.5, s * 0.8 - 1.5); }
          g.fillStyle = hollow ? col : C.bg; crown(g, x + s / 2, y + s * 0.33, s * 0.34);
        } else {
          castle(g, x, y, s);
          g.fillStyle = o >= 0 ? rgba(col, o % 2 ? 0.28 : 0.2) : rgba(C.faint, 0.2); g.fill();
          g.strokeStyle = col; g.globalAlpha = o >= 0 ? 0.75 : 0.6; g.lineWidth = 1; g.lineJoin = 'miter'; g.stroke();
          g.globalAlpha = 1;
        }
      }
      // 兵力
      if (s < 15) return;
      g.textAlign = 'center'; g.textBaseline = 'middle';
      const fs = Math.min(15, s * 0.33), fsg = Math.min(13, s * 0.27);
      for (let i = 0; i < N; i++) {
        const a = army[base + i], tt = ter[base + i];
        if (a <= 0 || tt === 1) continue;
        const [x, y] = at(i), o = own[base + i];
        const txt = a >= 1000 ? `${(a / 1000).toFixed(a >= 10000 ? 0 : 1)}k` : String(a);
        if (tt === 3) { g.font = `700 ${fsg}px ${C.font}`; g.fillStyle = o >= 2 ? seatCol(o) : C.bg; g.fillText(txt, x + s / 2, y + s * 0.66); continue; }
        g.font = `600 ${fs}px ${C.font}`;
        g.fillStyle = o === 0 || o === 2 ? C.ink : o === 1 || o === 3 ? C.accentText : tt === 2 ? rgba(C.ink, 0.72) : C.faint;
        g.fillText(txt, x + s / 2, y + (tt === 2 ? s * 0.6 : s / 2 + 0.5));
      }
    },
  };
}

// ---------------------------------------------------------------- 将军棋的看点提示
// 外行看不懂兵力数字，就在三种时刻给个小特效和小震动：
//   占城/夺城  城换了主人：城格闪一下，一圈方框往外扩，飘一行「占城」
//   主力被吃   一方最大的兵堆被拿下，或两家对撞各掉一大截：在那一格炸一圈，飘「−N 兵」
//   夺将       主城被拿下，对局结束：整盘闪一下，三圈往外扩，盖一块「夺将」，震得最重
// 时刻在回放帧里比对出来，不另外造数据；夺将那一回合满地换色，不再报占城和掉兵。
const MOMENT = {
  city: {dur: 1.0, shake: 1.1, shakeFor: 0.2},
  army: {dur: 1.2, shake: 3, shakeFor: 0.35},
  general: {dur: 2.4, shake: 6, shakeFor: 0.7},
};
const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

function findMoments({T, N, ter, own, army, P = 2}) {
  const out = [], seats = [...Array(P).keys()];
  let quiet = -99;
  for (let f = 1; f < T; f++) {
    const a0 = (f - 1) * N, a1 = f * N, found = [], fallen = new Set();
    let ended = false;
    const troops0 = seats.map(() => 0), troops1 = seats.map(() => 0);
    const loss = seats.map(() => [0, -1]), top = seats.map(() => [0, -1]);
    for (let i = 0; i < N; i++) {
      const o0 = own[a0 + i], o1 = own[a1 + i];
      if (o0 >= 0) { troops0[o0] += army[a0 + i]; if (army[a0 + i] > top[o0][0]) top[o0] = [army[a0 + i], i]; }
      if (o1 >= 0) troops1[o1] += army[a1 + i];
      // 主城换了主人：双人局到此结束；四人局被斩的那家整片地换色
      if (ter[a0 + i] === 3 && o0 >= 0 && o1 >= 0 && o1 !== o0) {
        fallen.add(o0); out.push({f, i, kind: 'general', who: o1, target: o0});
        if (P === 2) ended = true;
      }
      if (ter[a1 + i] === 2 && o1 >= 0 && o0 !== o1) found.push({f, i, kind: 'city', who: o1, from: o0, steal: o0 >= 0});
      if (o0 >= 0) {
        const d = army[a0 + i] - (o1 === o0 ? army[a1 + i] : 0);
        if (d > loss[o0][0]) loss[o0] = [d, i];
      }
    }
    if (ended) continue;
    // 夺将那一回合满地换色，被斩那家的城不再一座座报
    out.push(...found.filter((e) => !fallen.has(e.from)));
    // 两种算「主力被吃」，隔 8 回合以上才再报一次：
    //   一家最大的那堆兵（至少 20）所在的格子被别家拿下
    //   双人局两家对撞，各掉 25 兵以上、且至少是兵少那家的 8%（打中立城时对面不掉兵，不算）
    // 报掉得更狠（占自己兵力比例更大）的那一家
    if (f - quiet <= 8 || fallen.size) continue;
    const drop = seats.map((p) => troops0[p] - troops1[p]);
    const eaten = seats.filter((p) => top[p][0] >= 20 && own[a1 + top[p][1]] >= 0 && own[a1 + top[p][1]] !== p);
    const clash = P === 2 && Math.min(drop[0], drop[1]) >= Math.max(25, Math.min(troops0[0], troops0[1]) * 0.08);
    if (eaten.length || clash) {
      const rel = (p) => drop[p] / Math.max(1, troops0[p]);
      const p = eaten.length ? eaten.sort((a, b) => top[b][0] - top[a][0])[0] : rel(0) >= rel(1) ? 0 : 1;
      const i = eaten.includes(p) ? top[p][1] : loss[p][1];
      if (i >= 0) { out.push({f, i, kind: 'army', who: p, amount: Math.max(drop[p], eaten.includes(p) ? top[p][0] : 0)}); quiet = f; }
    }
  }
  return out;
}

// ---------------------------------------------------------------- 将军棋的快进
// 首页要一眼看到激烈的部分：开局各自铺地那一段 3 倍速，到双方第一次接壤（或第一次占城）前
// 平滑降回原速；中盘连着很久没有占城和交锋的空档 2 倍速，离下一个看点一秒左右降回来。
// 快进的时段全由回放里比对出来的时刻决定。时钟后面标 ×3 / ×2，让人知道是快进。

// 两家地盘第一次挨上的那一帧，没挨上过就是 -1
function firstTouch({T, N, n, own}) {
  for (let f = 0; f < T; f++) {
    const b = f * N;
    for (let i = 0; i < N; i++) {
      const o = own[b + i];
      if (o < 0) continue;
      const other = (j) => own[b + j] >= 0 && own[b + j] !== o;
      if ((i % n && other(i - 1)) || ((i + 1) % n && other(i + 1)) || (i >= n && other(i - n)) || (i + n < N && other(i + n))) return f;
    }
  }
  return -1;
}

function pacing(events, touch, T, turnsPerFrame = 1) {
  const sc = (n) => Math.max(1, n / turnsPerFrame);
  const marks = [...new Set(events.map((e) => e.f))].sort((a, b) => a - b);
  const contact = Math.min(touch < 0 ? T - 1 : touch, marks.length ? marks[0] : T - 1);
  // [起点, 终点, 倍数, 起步要几帧加满, 提前几帧开始减速]（按 turnsPerFrame 归一，抽样回放也不飞）
  const spans = [[0, Math.max(0, contact - sc(4)), 3, 0, sc(20)]];
  // ↓ 中盘空档快进：不要了就删掉这一段
  const after = [contact, ...marks.filter((f) => f > contact), T - 1];
  for (let k = 0; k + 1 < after.length; k++) {
    const a = after[k] + sc(16), b = after[k + 1] - sc(4);
    if (b - a >= sc(60)) spans.push([a, b, 2, sc(8), k + 2 < after.length ? sc(16) : 0]);
  }
  // ↑ 中盘空档快进
  const smooth = (x) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));
  return (t) => {
    for (const [a, b, v, up, down] of spans) {
      if (t < a || t >= b) continue;
      const k = (up ? smooth((t - a) / up) : 1) * (down ? smooth((b - t) / down) : 1);
      return 1 + (v - 1) * k;
    }
    return 1;
  };
}

// 特效按真实时间放：回放停在最后一帧等下一局时，夺将的特效也得放完
function momentClock(events) {
  const start = new Map();
  let last = -1;
  return {
    reset() { start.clear(); last = -1; },
    live(t) {
      const now = performance.now(), out = [];
      if (t < last) start.clear();
      last = t;
      for (const e of events) {
        if (e.f > t) break;
        if (!start.has(e)) start.set(e, t - e.f > 2 ? -Infinity : now);
        const age = (now - start.get(e)) / 1000;
        if (age < MOMENT[e.kind].dur) out.push([e, age]);
      }
      return out;
    },
  };
}

function label(g, text, x, y, size, col, C, alpha) {
  g.globalAlpha = alpha;
  g.font = `700 ${size}px ${C.font}`; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.lineJoin = 'round'; g.lineWidth = 3; g.strokeStyle = C.bg; g.strokeText(text, x, y);
  g.fillStyle = col; g.fillText(text, x, y);
  g.globalAlpha = 1;
}

function drawMoment(g, e, age, {S, x0, y0, n, C}) {
  const s = S / n, p = Math.min(1, age / MOMENT[e.kind].dur), ease = 1 - (1 - p) ** 3;
  const cx = x0 + (e.i % n + 0.5) * s, cy = y0 + (Math.floor(e.i / n) + 0.5) * s;
  const col = e.who === 1 || e.who === 3 ? C.accent : C.ink;
  const fs = Math.max(12, Math.min(16, s * 0.42));
  g.save();
  g.beginPath(); g.rect(x0, y0, S, S); g.clip();
  if (e.kind === 'city') {
    g.fillStyle = rgba(col, 0.26 * (1 - p)); g.fillRect(cx - s / 2, cy - s / 2, s, s);
    const h = s * (0.5 + 0.6 * ease);
    g.strokeStyle = col; g.globalAlpha = 0.8 * (1 - p); g.lineWidth = 1.5; g.strokeRect(cx - h, cy - h, h * 2, h * 2);
    g.globalAlpha = 1;
    label(g, e.steal ? '夺城' : '占城', cx, cy - s * (0.75 + 0.35 * ease), fs, col, C, 1 - p * p);
  } else if (e.kind === 'army') {
    const r = s * (0.4 + 1.3 * ease);
    g.strokeStyle = col; g.lineCap = 'round';
    g.globalAlpha = 1 - p; g.lineWidth = 1.5; g.beginPath(); g.arc(cx, cy, r, 0, TAU); g.stroke();
    g.beginPath();
    for (let k = 0; k < 8; k++) {
      const a = k * TAU / 8 + 0.4, r1 = s * (0.3 + 0.8 * ease), r2 = r1 + s * 0.3 * (1 - p);
      g.moveTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1); g.lineTo(cx + Math.cos(a) * r2, cy + Math.sin(a) * r2);
    }
    g.lineWidth = 1.1; g.stroke();
    g.globalAlpha = 1;
    label(g, `−${e.amount.toLocaleString('zh-CN')} 兵`, cx, cy - s * (0.7 + 0.5 * ease), fs, col, C, 1 - p * p);
  } else {
    // 整盘闪一下，三圈错开往外扩
    const flash = Math.max(0, 1 - age / 0.5);
    if (flash > 0) { g.fillStyle = rgba(col, 0.14 * flash); g.fillRect(x0, y0, S, S); }
    g.strokeStyle = col; g.lineWidth = 1.9;
    for (let k = 0; k < 3; k++) {
      const q = Math.min(1, Math.max(0, (age - k * 0.18) / 1.2));
      if (q <= 0 || q >= 1) continue;
      g.globalAlpha = 1 - q; g.beginPath(); g.arc(cx, cy, s * 0.5 + S * 0.55 * (1 - (1 - q) ** 3), 0, TAU); g.stroke();
    }
    // 「夺将」牌子先弹出来再停住，最后半秒淡掉
    const pop = 1 + 0.35 * Math.max(0, 1 - age / 0.3) ** 2, fade = Math.min(1, (MOMENT.general.dur - age) / 0.5);
    const size = Math.max(16, Math.min(26, s * 0.75)) * pop;
    g.globalAlpha = Math.max(0, fade);
    g.font = `800 ${size}px ${C.font}`; g.textAlign = 'center'; g.textBaseline = 'middle';
    const w = g.measureText('夺将').width + size * 0.9, h = size * 1.5;
    const ly = Math.max(y0 + h / 2 + 4, cy - s * 0.6 - h / 2), lx = Math.min(x0 + S - w / 2 - 4, Math.max(x0 + w / 2 + 4, cx));
    g.fillStyle = col; g.fillRect(lx - w / 2, ly - h / 2, w, h);
    g.fillStyle = C.bg; g.fillText('夺将', lx, ly + size * 0.04);
  }
  g.restore();
}

// 击杀子弹时间慢动作：在每次击毁瞬间极速压低流速，让星芒爆破、冲击波与炮塔飞出看清每一个细节，随后平滑拉回原速
function killSlowMo(marks, {lead, hold, recover, minSpeed}) {
  if (!marks.length || reducedMotion()) return () => 1;
  const smooth = (x) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));
  return (t) => {
    let v = 1;
    for (const m of marks) {
      const tick = typeof m === 'number' ? m : m.tick;
      const floor = typeof m === 'number' ? minSpeed : (m.minSpeed ?? minSpeed);
      if (t < tick - lead || t > tick + hold + recover) continue;
      let cur = floor;
      if (t < tick) cur = 1 - (1 - floor) * smooth((t - (tick - lead)) / Math.max(0.001, lead));
      else if (t > tick + hold) cur = floor + (1 - floor) * smooth((t - (tick + hold)) / Math.max(0.001, recover));
      if (cur < v) v = cur;
    }
    return v;
  };
}

// ================================================================= 坦克大战
// 画面用坦克大战的原版渲染器（/tanks/render.js，从上一代项目搬来），换一套简笔皮肤：
// 形状、动画、特效都是原版的，配色换成纸面三色，不画投影、渐变和发光，爆炸和烟改成线条，震屏减弱。
// 回放每拍一帧时，坦克在两拍之间平滑走一格，子弹沿记录的弹道飞；老的抽样回放没有这些，就逐帧跳。
// k：示例对局里的第几场（四人乱斗、1v1 拆家交错排）；modes 只放某几个模式
export async function loadTanks(getJson, {k = 0, modes = null, cover = false, slowMo = true, captions = true, badges = true} = {}) {
  const ch = await choose('tanks', k, modes, cover), count = ch.count;
  const [R, data] = await Promise.all([import('/tanks/render.js'), loadShowcase(ch.url ? {file: ch.url} : ch.pick)]);
  const roster = [];
  const pick = ch.pick || {id: data.id, modeLabel: '四人乱斗', result: data.result};
  const tag = ch.url ? hexTag(pick.id) : shortTag(pick);
  // 图例写模型名（不写坦克名和思考强度）；对不上选手库的才退回坦克名
  // 选手库里有的 model 只是占位（如「v2.0 contestant」），那种就退回坦克名
  const modelOf = (s) => {
    const m = (roster.find((r) => r.id === s.id) || roster.find((r) => r.name === s.name) || {}).model || s.model;
    return m && !/contestant|^v?\d+(\.\d+)*$/i.test(m) ? m : s.name;
  };
  const frames = data.frames || [];
  if (!frames.length || !frames[0].map) throw new Error('这场坦克对局没有帧');
  const SIDES = ['A', 'B', 'C', 'D'];
  const seats = SIDES.map((side) => (data.seats || []).find((s) => s.side === side)).filter(Boolean);
  const total = frames[frames.length - 1].tick;
  const winner = seats.findIndex((s) => s.rank === 1);
  // 1v1 拆家：帧里带基地，没有积分；一击毁伤、5 条命、基地 5 格耐久
  const duel = Boolean(frames[0].bases);
  const foe = (side) => seats.find((s) => s.side !== side)?.side || '';
  const effects = R.prepareEffects({frames, events: data.events || []});
  const seatOf = (side) => seats.findIndex((s) => s.side === side);
  const fragAt = new Set((data.events || []).filter((e) => e.kind === 'frag' && e.target).map((e) => `${e.tick}:${e.target}`));
  // 顶栏战报只保留关键击毁/出局/获胜，不再刷命中提示
  const feedEvents = (data.events || []).flatMap((e, i) => {
    const id = `t:${e.tick}:${e.kind}:${i}`;
    if (duel && e.side && (e.kind === 'death' || e.kind === 'baseHit' || e.kind === 'base')) {
      const atk = foe(e.side);
      const text = e.kind === 'death' ? '击毁' : e.kind === 'base' ? '拆掉基地' : '轰基地 −1';
      return [{id, at: e.tick, kind: e.kind === 'baseHit' ? 'hit' : 'kill', who: seatOf(atk), letter: atk,
        target: e.kind === 'death' ? seatOf(e.side) : undefined, targetLetter: e.side, text, important: e.kind !== 'baseHit'}];
    }
    if (e.kind === 'frag' && e.side && e.target) {
      return [{id, at: e.tick, kind: 'kill', who: seatOf(e.side), letter: e.side, target: seatOf(e.target), targetLetter: e.target, text: '击毁', important: true}];
    }
    if (e.kind === 'eliminated' && e.side) {
      return [{id, at: e.tick, kind: 'kill', who: seatOf(e.side), letter: e.side, text: '出局', important: true}];
    }
    if (e.kind === 'death' && e.side && !fragAt.has(`${e.tick}:${e.side}`)) {
      return [{id, at: e.tick, kind: 'kill', who: seatOf(e.side), letter: e.side, text: '被击毁', important: true}];
    }
    if (e.kind === 'end') return [{id, at: e.tick, kind: 'kill', who: e.side ? seatOf(e.side) : -1, letter: e.side || '', text: e.side ? '获胜' : '结算', important: true}];
    return [];
  });
  // 坦克击毁慢动作：击毁瞬间压到 0.28×（出局压到 0.22×），约 0.5 秒后再平滑拉回 1×
  const elimTicks = new Set((data.events || []).filter((e) => e.kind === 'eliminated').map((e) => e.tick));
  const slowMarks = [];
  const seenSlow = new Set();
  for (const e of (data.events || [])) {
    if (e.kind !== 'death' && e.kind !== 'frag') continue;
    if (seenSlow.has(e.tick)) continue;
    seenSlow.add(e.tick);
    slowMarks.push({tick: e.tick, minSpeed: elimTicks.has(e.tick) ? 0.22 : 0.28});
  }
  const speed = slowMo ? killSlowMo(slowMarks, {lead: 0.25, hold: 1.0, recover: 1.1, minSpeed: 0.28}) : () => 1;
  const idx = (t) => {
    let lo = 0, hi = frames.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (frames[mid].tick <= t) lo = mid; else hi = mid - 1; }
    return lo;
  };
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let renderer = null, skin = null, skinOf = null;
  // 砖是两层叠出来的（灰缝打底、砖面盖上），半透明色会透出灰缝，所以算成实色
  const mix = (a, b, t) => {
    const p = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
    const x = p(a), y = p(b);
    return `rgb(${x.map((v, i) => Math.round(v + (y[i] - v) * t)).join(',')})`;
  };
  const makeSkin = (C) => {
    const ink = C.ink, dark = C.dark, bg = C.boardBg || C.bg;
    return {
      flat: true, shake: 0.4,
      colors: [ink, C.accent, ink, C.accent], hollow: [false, false, true, true],
      palette: {
        ground: bg, grid: rgba(ink, 0.07),
        brick: mix(bg, ink, dark ? 0.2 : 0.15), brickTop: rgba(ink, 0), mortar: mix(bg, ink, dark ? 0.55 : 0.5),
        // 钢墙压浅：浅灰底 + 中灰框 + 对角细线，让坦克成为画面里对比度最高的东西
        steel: mix(bg, ink, dark ? 0.3 : 0.36), steelTop: mix(bg, ink, dark ? 0.55 : 0.6),
        water: rgba(ink, 0.06), wave: rgba(ink, 0.4),
        grass: null, leaf: rgba(ink, dark ? 0.45 : 0.4), text: C.faint,
      },
      look: {
        steelLine: rgba(bg, dark ? 0.3 : 0.35), speck: rgba(ink, 0),
        // 空心席位的车身是本色的淡色块。履带：实心朱车配炭灰履带（朱色车身才是主角，不和深褐履带打架），
        // 空心朱车配本色履带（保住红方的身份），黑方都是本色履带
        tint: (c) => mix(bg, c, dark ? 0.26 : 0.2),
        trackOf: (c, empty) => (c === ink ? ink : empty ? C.accent : mix(ink, C.accent, dark ? 0.35 : 0.18)),
        // 实心车身上的格栅和炮塔内圈：同色系压深一档（墨色主题下黑方是浅色，就提亮一档），不再用纸色白线
        shade: (c) => (c === ink ? mix(ink, bg, 0.3) : mix(C.accent, dark ? bg : ink, 0.25)),
        track: rgba(ink, 0.85), tread: rgba(bg, 0.55), hollowFill: bg,
        barrel: ink, edge: (c) => (c === ink ? bg : ink),
        hitFlash: bg, hurtRing: C.accent, badge: bg, pipOff: rgba(ink, 0.18),
        // 地图内飘字改成纸底描边小标签，避免纯黑块压住坦克
        captionBg: rgba(bg, 0.94), captionBorder: rgba(ink, dark ? 0.34 : 0.24), captionText: ink,
        muzzle: C.accent, smoke: C.faint, spark1: C.accent, spark2: ink,
        ringDeath: ink, ringHit: C.faint,
        zoneFill: rgba(C.accent, 0.03), zoneHatch: rgba(C.accent, dark ? 0.16 : 0.13), zoneLine: rgba(C.accent, 0.75),
        crate: bg, repair: ink, rapid: C.accent, bulletCore: bg, ink, erase: bg,
      },
    };
  };

  return {
    game: 'tanks', id: pick.id, tag, count, mode: pick.modeLabel,
    href: ch.url ? '/tanks/watch/' : `/tanks/watch/?replay=${encodeURIComponent(pick.id)}`,
    seats: seats.map((s, i) => ({name: modelOf(s), style: i, letter: s.side})),
    versus: '',
    winner, result: data.result || pick.result || '',
    // 原版 1× 是每秒 10 拍，击毁瞬间进入短慢放
    total, rate: 10, hold: 4,
    speed,
    feed(t) {
      const out = [];
      for (const e of feedEvents) {
        if (e.at > t) break;
        out.push(e);
      }
      return out;
    },
    out(t) {
      const f = frames[idx(t)];
      if (duel) return seats.map((s) => (f.tanks?.[s.side]?.lives ?? 1) <= 0 || (f.bases?.[s.side]?.hp ?? 1) <= 0);
      return seats.map((s) => f.scores?.[s.side]?.status === 'eliminated');
    },
    clock: (t) => `第 ${Math.min(total, Math.floor(t))} / ${total} 拍`,
    values(t) {
      const f = frames[idx(t)];
      if (duel) {
        return seats.map((s) => {
          const tk = f.tanks?.[s.side], b = f.bases?.[s.side];
          return tk && b ? `${tk.lives} 命 · 基地 ${b.hp}/${b.maxHp || 5}` : '';
        });
      }
      return seats.map((s) => {
        const sc = f.scores && f.scores[s.side];
        if (!sc) return '';
        return sc.status === 'eliminated' ? `${sc.points} 分 · 出局` : `${sc.points} 分`;
      });
    },
    draw(g, B, t, C) {
      if (!renderer || renderer.cv !== g.canvas) { renderer = R.createRenderer(g.canvas); renderer.cv = g.canvas; }
      if (skinOf !== C) { skin = makeSkin(C); skinOf = C; }
      const {S, x, y} = fitSquare(B);
      const i = idx(t), A = frames[i], Z = frames[i + 1] || null;
      // 两帧之间的比例。每拍一帧时就是 t 的小数部分；老的抽样回放间隔几拍，不插值，到点就跳
      const blend = Z && Z.tick - A.tick === 1 ? Math.max(0, Math.min(1, t - A.tick)) : 0;
      const time = A.tick + blend;
      renderer.draw(A, {next: blend ? Z : null, blend, events: R.recentEffects(effects, time), box: {x, y, size: S}, skin, reduced, captions, badges});
      // 击毁慢放时叠一层极淡的棋盘边缘聚焦暗角，增强电影感
      const spd = speed(t);
      if (spd < 0.85) {
        const focus = (1 - spd) / 0.78;
        g.save();
        g.beginPath(); g.rect(x, y, S, S); g.clip();
        const rg = g.createRadialGradient(x + S / 2, y + S / 2, S * 0.22, x + S / 2, y + S / 2, S * 0.72);
        rg.addColorStop(0, 'rgba(0,0,0,0)');
        rg.addColorStop(1, rgba(C.ink, (C.dark ? 0.16 : 0.1) * focus));
        g.fillStyle = rg;
        g.fillRect(x, y, S, S);
        g.restore();
      }
      strokeBoardFrame(g, x, y, S, C);
    },
  };
}

// ================================================================= 迷宫坦克
// 画面直接用迷宫坦克页的原版渲染器（/maze/stage.js），只是换上简笔皮肤：
// 动画和特效跟原版一样，配色换成纸面三色，不发光，震屏轻一些。
// k：示例对局里的第几场（1v1、四人乱斗交错排）；modes 只放某几个模式
export async function loadMaze(getJson, {k = 0, modes = null, cover = false} = {}) {
  const ch = await choose('maze', k, modes, cover), count = ch.count;
  const [pl, en, sg, got] = await Promise.all([
    import('/maze/player.js'), import('/maze-engine/engine/engine.js'), import('/maze/stage.js'),
    loadShowcase(ch.url ? {file: ch.url} : ch.pick),
  ]);
  const data = got;
  const pick = ch.pick || {id: data.id, modeLabel: '1v1 对决', result: data.match && data.match.result};
  const tag = ch.url ? hexTag(pick.id) : shortTag(pick);
  const player = new pl.ReplayPlayer(data.replay);
  if (!player.timeline.verified) throw new Error(`回放校验没通过：${player.timeline.reason}`);
  const R = en.RULES, tl = player.timeline;
  const names = (data.match && data.match.seats || pick.seats).map((s) => s.name);
  const winner = data.match && Number.isInteger(data.match.winner) ? data.match.winner : (pick.winner ?? -1);

  // 渲染器第一次画的时候才建（要用首页那块 canvas）；换主题时换皮肤
  let stage = null, skinOf = null, last = 0;
  const skin = (C) => ({
    bg: C.boardBg || C.bg, ink: C.ink, accent: C.accent, faint: C.faint, grid: C.grid, wall: C.wall,
    seats: [C.ink, C.accent, C.ink, C.accent],
    // 黑方车身/炮塔用石墨灰钢甲配深炭黑履带与炮管，和橙车保持同样的双色明暗层次；
    // 四人局的第三、四席是同色的淡车身（对应图例里的空心席位），履带和炮管照样是深色
    armors: [C.dark ? '#a6aeb5' : '#52585c', C.accent, rgba(C.ink, C.dark ? 0.3 : 0.2), rgba(C.accent, C.dark ? 0.38 : 0.3)],
    hardware: C.dark ? '#141311' : C.ink,
    wreckFill: rgba(C.faint, 0.16), shake: 0.42,
  });
  // 迷宫坦克击杀子弹时间：命中击毁的瞬间降到 0.20× 慢放（连同爆炸粒子一起慢放），约 0.8 秒后平滑恢复原速
  const speed = killSlowMo(tl.kills.map((x) => x.tick), {
    lead: 0.03 * R.tps, hold: 0.11 * R.tps, recover: 0.14 * R.tps, minSpeed: 0.2,
  });
  const feedEvents = tl.kills.map((k, i) => {
    const self = k.killer === k.victim;
    const nb = (k.weapon === 'bullet' || k.weapon === 'laser') ? (k.bounces || 0) : 0;
    const text = self ? (nb > 0 ? `反弹 ×${nb} 自爆` : '自爆')
      : (nb > 0 ? `反弹 ×${nb} 击毁` : '击毁');
    return {
      id: `mk:${k.tick}:${i}`, at: k.tick, kind: 'kill',
      who: k.killer, target: self ? -1 : k.victim, text, important: true,
    };
  });
  const reset = () => { player.seek(0); if (stage) stage.reset(player.state); };
  // 按拍推进：每一拍先记下位置（给插值用），再算一拍，再按这一拍的事件放特效。
  // 一帧里要追很多拍时（刚切进来、减少动态效果）不放特效，免得一下子炸满屏。
  function stepTo(target) {
    target = Math.min(player.total, Math.floor(target));
    if (target < player.tick) reset();
    const fx = target - player.tick <= 6;
    let budget = 600;
    while (player.tick < target && budget-- > 0) {
      stage.snapshot(player.state);
      const evs = player.advance();
      stage.onTick(player.state, evs, {fx});
    }
  }
  const roundOf = (t) => tl.rounds.findIndex((r) => t >= r.start && t <= r.end) + 1 || tl.rounds.length;
  const fmt = (ticks) => { const s = Math.floor(ticks / R.tps); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

  return {
    game: 'maze', id: pick.id, tag, count, mode: pick.modeLabel,
    href: ch.url ? '/maze/watch/' : `/maze/watch/?${names.length > 2 ? 'mode=ffa&' : ''}replay=${encodeURIComponent(pick.id)}`,
    seats: names.map((name, i) => ({name, style: i})),
    versus: '',
    winner, result: (data.match && data.match.result) || pick.result || '',
    total: player.total, rate: R.tps, hold: 4,
    speed,
    reset,
    clock: (t) => `第 ${roundOf(t)} / ${tl.rounds.length} 回合 · ${fmt(t)}`,
    feed(t) {
      const out = [];
      for (const e of feedEvents) {
        if (e.at > t) break;
        out.push(e);
      }
      return out;
    },
    // 图例里的实时数字：已经赢下的回合
    values(t) {
      const won = names.map(() => 0);
      for (const r of tl.rounds) if (r.end <= t && Number.isInteger(r.winner) && r.winner >= 0) won[r.winner]++;
      return won.map((v) => `${v} 回合`);
    },
    frameRect(B) {
      const m = player.state.maze, W = m.cols * m.cell, H = m.rows * m.cell;
      const sc = Math.min(B.w / W, B.h / H), rw = W * sc, rh = H * sc;
      return {x: Math.round(B.x + (B.w - rw) / 2), y: Math.round(B.y + (B.h - rh) / 2), w: Math.round(rw), h: Math.round(rh)};
    },
    draw(g, B, t, C) {
      if (!stage || stage.cv !== g.canvas) {
        stage = new sg.Stage(g.canvas, {names, labels: false, skin: skin(C)});
        skinOf = C;
        stage.reset(player.state);
      }
      if (skinOf !== C) { stage.setSkin(skin(C)); skinOf = C; }
      stage.box = {x: B.x, y: B.y, w: B.w, h: B.h, dpr: g.getTransform().a || 1};
      stepTo(t);
      const now = performance.now(), dt = last ? Math.min(0.1, (now - last) / 1000) : 1 / 60;
      last = now;
      // 两拍之间的插值比例：t 的小数部分；击杀慢放时连同爆炸粒子一起按慢放流速推进
      const alpha = t >= player.total ? 1 : t - Math.floor(t);
      const fxDt = dt * Math.max(0.24, speed(t));
      g.save();
      stage.draw(player.state, alpha, fxDt);
      g.restore();
    },
  };
}

export const LOADERS = {generals: loadGenerals, tanks: loadTanks, maze: loadMaze};

// ================================================================= 播放台
// 一块 canvas，按时间推进当前这场回放；放完停几秒再从头。看不见（滚出视口、切走标签页）就不推进。
// 切换游戏 / 换一局时使用「3D 活字翻格波浪重组」：截取当前真实画面，斜向波浪扫过时逐格原地翻面拼成新游戏。
export class ReplayStage {
  constructor(canvas, {onFrame, onDone, reduced = false} = {}) {
    this.cv = canvas; this.g = canvas.getContext('2d');
    this.onFrame = onFrame; this.onDone = onDone; this.reduced = reduced;
    this.rp = null; this.t = 0; this.wait = 0; this.last = 0;
    this.morph = null; this.pendingMorph = null;
    this.fromBuf = document.createElement('canvas');
    this.toBuf = document.createElement('canvas');
    // reserve：HUD 的字在方框上下各占多高，由页面量好了告诉这里，画面避开它们
    this.visible = true; this.C = null; this.reserve = {top: 56, bottom: 54};
    this.resize = this.resize.bind(this);
    new ResizeObserver(this.resize).observe(canvas);
    new IntersectionObserver(([e]) => { this.visible = e.isIntersecting; }).observe(canvas);
    this.resize();
    this.loop = this.loop.bind(this);
    requestAnimationFrame(this.loop);
  }
  setColors(C) { this.C = C; this.morph = null; this.pendingMorph = null; this.paint(); }
  resize() {
    const dpr = Math.min(2, devicePixelRatio || 1), r = this.cv.getBoundingClientRect();
    const changed = this.w !== r.width || this.h !== r.height || this.dpr !== dpr;
    this.w = r.width; this.h = r.height;
    this.cv.width = Math.max(1, Math.round(r.width * dpr)); this.cv.height = Math.max(1, Math.round(r.height * dpr));
    this.dpr = dpr;
    if (changed) { this.morph = null; this.pendingMorph = null; }
    this.paint();
  }
  arenaBox() {
    const w = this.w || this.cv.clientWidth, h = this.h || this.cv.clientHeight;
    const side = w < 520 ? 12 : 22, {top, bottom} = this.reserve;
    const B = {x: side, y: top, w: w - side * 2, h: h - top - bottom};
    return (B.w < 40 || B.h < 40) ? null : B;
  }
  // 捕获当前画布像素作为重组起点，避免切游戏瞬间黑屏/空白
  capture(dir = 1) {
    if (this.reduced || !this.rp || !this.C || this.cv.width < 2 || this.cv.height < 2) {
      this.pendingMorph = null;
      return;
    }
    const fb = this.fromBuf;
    fb.width = this.cv.width; fb.height = this.cv.height;
    const fg = fb.getContext('2d');
    fg.setTransform(1, 0, 0, 1, 0, 0);
    fg.fillStyle = this.C.bg;
    fg.fillRect(0, 0, fb.width, fb.height);
    fg.drawImage(this.cv, 0, 0);
    this.morph = null;
    this.pendingMorph = {dir: dir >= 0 ? 1 : -1, w: fb.width, h: fb.height};
  }
  // 首屏进场和一局放完重播时的淡出淡入
  fade(on, {snap = false} = {}) {
    if (snap && !on) {
      this.cv.classList.add('snap');
      this.cv.classList.remove('on');
      void this.cv.offsetWidth;
      this.cv.classList.remove('snap');
      return;
    }
    this.cv.classList.toggle('on', on);
  }
  show(rp, {delay = 0} = {}) {
    this.rp = rp; this.wait = 0;
    if (!rp) {
      if (!this.pendingMorph) this.fade(false);
      this.paint();
      return;
    }
    rp.reset?.();
    this.t = this.reduced ? Math.floor(rp.total * 0.7) : 0;
    const pm = this.pendingMorph;
    this.pendingMorph = null;
    if (!this.reduced && pm && pm.w === this.cv.width && pm.h === this.cv.height) {
      this.morph = {dir: pm.dir, t: -Math.max(0, delay), dur: 0.58};
      this.cv.classList.add('on');
    } else {
      this.morph = null;
      this.fade(false, {snap: true});
      requestAnimationFrame(() => requestAnimationFrame(() => this.fade(true)));
    }
    this.paint();
  }
  loop(now) {
    requestAnimationFrame(this.loop);
    const dt = Math.min(0.1, (now - (this.last || now)) / 1000);
    this.last = now;
    if (!this.visible || document.hidden) return;
    if (!this.rp) {
      if (this.pendingMorph) this.paint();
      return;
    }
    if (this.morph) {
      this.morph.t += dt;
      if (this.morph.t >= this.morph.dur) this.morph = null;
    }
    if (!this.reduced) {
      const ramp = this.morph ? (this.morph.t <= 0 ? 0 : 0.35 + 0.65 * Math.min(1, this.morph.t / this.morph.dur)) : 1;
      if (this.t < this.rp.total) this.t = Math.min(this.rp.total, this.t + dt * this.rp.rate * (this.rp.speed?.(this.t) ?? 1) * ramp);
      else {
        this.wait += dt;
        // autoNext 的场（封面将军棋）播完停一会儿就交给页面换下一场，不淡出重播
        const handoff = this.rp.autoNext && this.onDone;
        if (!handoff && this.wait > this.rp.hold - 0.6) this.fade(false);
        if (this.wait > this.rp.hold) {
          if (handoff) { this.wait = -Infinity; this.onDone(this.rp); }
          else { this.wait = 0; this.rp.reset?.(); this.t = 0; this.fade(true); }
        }
      }
    }
    this.paint();
  }
  boardRect() {
    const B = this.arenaBox();
    return B ? fitSquare(B) : null;
  }
  // 3D 活字翻格波浪重组：把实时画出的新画面拷进 toBuf，按斜向波浪把每个方格从旧画面原地翻面成新画面
  compositeMorph(B) {
    const {g, C, morph, dpr, fromBuf, toBuf} = this;
    const cw = this.cv.width, ch = this.cv.height;
    // 接力等待期（左栏揭页正扫过来）：稳稳保持旧画布不动，波浪一到中缝立刻无缝接棒翻格
    if (morph.t <= 0) {
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.drawImage(fromBuf, 0, 0);
      return;
    }
    if (toBuf.width !== cw || toBuf.height !== ch) { toBuf.width = cw; toBuf.height = ch; }
    const tg = toBuf.getContext('2d');
    tg.setTransform(1, 0, 0, 1, 0, 0);
    tg.fillStyle = C.bg;
    tg.fillRect(0, 0, cw, ch);
    tg.drawImage(this.cv, 0, 0);

    const pad = 10;
    const rx = Math.max(0, Math.floor(B.x - pad));
    const ry = Math.max(0, Math.floor(B.y - pad));
    const rw = Math.min(this.w - rx, Math.ceil(B.w + pad * 2));
    const rh = Math.min(this.h - ry, Math.ceil(B.h + pad * 2));
    const cols = Math.max(7, Math.min(13, Math.round(rw / 46)));
    const rows = Math.max(7, Math.min(11, Math.round(rh / 46)));
    const tw = rw / cols, th = rh / rows;

    const p = Math.min(1, morph.t / morph.dur);
    const dir = morph.dir;
    const tileSpan = 0.44;
    const waveSpan = 1 - tileSpan;

    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, this.w, this.h);

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const cx = rx + c * tw, cy = ry + r * th;
        const sx = Math.min(cw - 1, Math.max(0, cx * dpr)), sy = Math.min(ch - 1, Math.max(0, cy * dpr));
        const sw = Math.max(1, Math.min(cw - sx, tw * dpr)), sh = Math.max(1, Math.min(ch - sy, th * dpr));
        const nx = cols > 1 ? (dir > 0 ? c / (cols - 1) : (cols - 1 - c) / (cols - 1)) : 0;
        const ny = rows > 1 ? r / (rows - 1) : 0;
        const jitter = (((c * 7 + r * 13) % 5) - 2) * 0.011;
        const delay = Math.max(0, Math.min(waveSpan, (nx * 0.72 + ny * 0.28 + jitter) * waveSpan));
        const tp = (p - delay) / tileSpan;

        if (tp <= 0) {
          g.drawImage(fromBuf, sx, sy, sw, sh, cx, cy, tw + 0.4, th + 0.4);
          continue;
        }
        if (tp >= 1) {
          g.drawImage(toBuf, sx, sy, sw, sh, cx, cy, tw + 0.4, th + 0.4);
          continue;
        }

        const e = tp < 0.5 ? 2 * tp * tp : 1 - ((-2 * tp + 2) ** 2) / 2;
        const theta = e * Math.PI;
        const sinT = Math.sin(theta);
        const scaleX = Math.max(0.02, Math.abs(Math.cos(theta)));
        const scaleY = 1 - sinT * 0.065;
        const src = tp < 0.5 ? fromBuf : toBuf;

        g.fillStyle = rgba(C.ink, (C.dark ? 0.16 : 0.055) * sinT);
        g.fillRect(cx + 0.5, cy + 0.5, tw - 1, th - 1);

        const dw = tw * scaleX, dh = th * scaleY;
        const dx = cx + (tw - dw) / 2, dy = cy + (th - dh) / 2;
        g.drawImage(src, sx, sy, sw, sh, dx, dy, dw, dh);

        g.fillStyle = rgba(C.ink, (C.dark ? 0.28 : 0.15) * sinT);
        g.fillRect(dx, dy, dw, dh);

        g.strokeStyle = rgba(C.ink, (C.dark ? 0.34 : 0.24) * sinT);
        g.lineWidth = 0.9;
        g.strokeRect(dx + 0.5, dy + 0.5, Math.max(0.5, dw - 1), Math.max(0.5, dh - 1));

        if (sinT > 0.86) {
          const glint = (sinT - 0.86) / 0.14;
          g.fillStyle = rgba(C.accent, 0.55 * glint);
          g.fillRect(cx + tw / 2 - 0.6, dy, 1.2, dh);
        }
      }
    }
  }
  paint() {
    const {g, C, rp} = this;
    if (!C) return;
    g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    g.clearRect(0, 0, this.w, this.h);
    if (!rp) {
      if (this.pendingMorph && this.fromBuf.width === this.cv.width && this.fromBuf.height === this.cv.height) {
        g.setTransform(1, 0, 0, 1, 0, 0);
        g.drawImage(this.fromBuf, 0, 0);
      }
      return;
    }
    const B = this.arenaBox();
    if (!B) return;
    g.globalAlpha = 1;
    try { rp.draw(g, B, this.t, C); } catch (e) { console.warn('回放画不出来', e); this.rp = null; return; }
    if (this.morph) this.compositeMorph(B);
    g.globalAlpha = 1;
    this.onFrame?.(this.t, rp);
  }
}
