// 首页右侧的对局预览：三个游戏各挑一场能回放的真实对局，用页面的纸面三色重画。
//
//   将军棋    /api/state 里挑一场留着回放帧的 1v1，画领地、山、城和兵力
//   坦克大战  /api/tanks/brawl/matches 里挑一场能回放的，用坦克大战页同一份画法换简笔皮肤
//   迷宫坦克  /api/maze/duel/matches 里挑一场，回放只存动作，在浏览器里用服务器同一份
//             引擎重算，哈希对不上就不播；用迷宫坦克页同一个渲染器换简笔皮肤
//
// 拿不到回放就如实说拿不到，不拿假数据凑。

const TAU = Math.PI * 2;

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
// k：第几场。候选按「分出胜负、长度适中、越长越靠前」排好，换一局就往后挪一个。
export async function loadGenerals(getJson, {state, k = 0} = {}) {
  const st = await (state || getJson('/api/state'));
  const list = (st.matches || []).filter((m) => m.playable && (m.rows || []).length === 2);
  if (!list.length) throw new Error('现在没有留着回放帧的将军棋对局');
  const decisive = list.filter((m) => m.rows.some((r) => r.result === '胜'));
  const fit = (m) => (m.turns >= 300 && m.turns <= 1100 ? 1 : 0);
  const order = (decisive.length ? decisive : list).slice().sort((a, b) => fit(b) - fit(a) || b.turns - a.turns);
  const pick = order[k % order.length];

  const data = await getJson(`/api/matches/${encodeURIComponent(pick.id)}/replay`);
  const frames = data.frames || [];
  const n = data.width, N = n * (data.height || n), T = frames.length;
  if (!T || !n || frames[0].cells.length !== N) throw new Error('回放帧的格式对不上');
  // 压成定长数组再丢掉原始帧：原始 JSON 是二十万个小对象
  const TER = {plain: 0, mountain: 1, city: 2, general: 3};
  const ter = new Uint8Array(T * N), own = new Int8Array(T * N), army = new Int32Array(T * N);
  const turns = new Int32Array(T);
  for (let f = 0; f < T; f++) {
    const cells = frames[f].cells;
    turns[f] = frames[f].turn ?? f;
    for (let i = 0; i < N; i++) {
      const c = cells[i], j = f * N + i;
      ter[j] = TER[c.terrain] ?? 0; own[j] = c.owner; army[j] = c.army || 0;
    }
  }
  const names = (data.seats || []).map((s) => s.name);
  const win = pick.rows.find((r) => r.result === '胜');
  const frameAt = (t) => Math.min(T - 1, Math.max(0, Math.floor(t)));
  const tally = (t) => {
    const base = frameAt(t) * N, land = [0, 0], troops = [0, 0];
    for (let i = 0; i < N; i++) { const o = own[base + i]; if (o === 0 || o === 1) { land[o]++; troops[o] += army[base + i]; } }
    return {land, troops};
  };

  return {
    game: 'generals', id: pick.id, tag: short(pick.id), count: order.length,
    href: `/ladder/?watch=${encodeURIComponent(pick.id)}`,
    seats: names.map((name, i) => ({name, style: i})),
    versus: names.join(' vs '),
    winner: win ? win.seat : -1,
    result: data.result || pick.result || '',
    total: T - 1, rate: 16, hold: 4,
    clock: (t) => `第 ${turns[frameAt(t)]} / ${turns[T - 1]} 回合`,
    // 图例里的实时数字：占了多少格、手上一共多少兵（占地多不一定赢，兵力突然掉下去才是看点）
    values(t) {
      const {land, troops} = tally(t);
      return land.map((v, i) => `${v} 格 · ${troops[i].toLocaleString('zh-CN')} 兵`);
    },
    // 对波条：黑方占的比例，格数和兵力各算一半
    balance(t) {
      const {land, troops} = tally(t);
      const share = (a) => (a[0] + a[1] ? a[0] / (a[0] + a[1]) : 0.5);
      return 0.5 * share(land) + 0.5 * share(troops);
    },
    draw(g, B, t, C) {
      const {S, x: x0, y: y0} = fitSquare(B), s = S / n, base = frameAt(t) * N;
      const at = (i) => [x0 + (i % n) * s, y0 + Math.floor(i / n) * s];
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
        if (o !== 0 && o !== 1) continue;
        const [x, y] = at(i);
        g.fillStyle = o ? C.fill1 : C.fill0;
        g.fillRect(x + 1, y + 1, s - 1, s - 1);
      }
      // 城：一块淡色的城墙剪影，兵力写在城墙正中；主城：实心块里一顶皇冠
      for (let i = 0; i < N; i++) {
        const tt = ter[base + i];
        if (tt < 2) continue;
        const [x, y] = at(i), o = own[base + i];
        const col = o === 0 ? C.ink : o === 1 ? C.accent : C.faint;
        if (tt === 3) {
          g.fillStyle = col; g.fillRect(x + s * 0.1, y + s * 0.1, s * 0.8, s * 0.8);
          g.fillStyle = C.bg; crown(g, x + s / 2, y + s * 0.33, s * 0.34);
        } else {
          castle(g, x, y, s);
          g.fillStyle = o === 0 ? rgba(C.ink, 0.2) : o === 1 ? rgba(C.accent, 0.28) : rgba(C.faint, 0.2); g.fill();
          g.strokeStyle = col; g.globalAlpha = o === 0 || o === 1 ? 0.75 : 0.6; g.lineWidth = 1; g.lineJoin = 'miter'; g.stroke();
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
        if (tt === 3) { g.font = `700 ${fsg}px ${C.font}`; g.fillStyle = C.bg; g.fillText(txt, x + s / 2, y + s * 0.66); continue; }
        g.font = `600 ${fs}px ${C.font}`;
        g.fillStyle = o === 0 ? C.ink : o === 1 ? C.accentText : tt === 2 ? rgba(C.ink, 0.72) : C.faint;
        g.fillText(txt, x + s / 2, y + (tt === 2 ? s * 0.6 : s / 2 + 0.5));
      }
    },
  };
}

// ================================================================= 坦克大战
// 画面用坦克大战的原版渲染器（/tanks/render.js，从上一代项目搬来），换一套简笔皮肤：
// 形状、动画、特效都是原版的，配色换成纸面三色，不画投影、渐变和发光，爆炸和烟改成线条，震屏减弱。
// 回放每拍一帧时，坦克在两拍之间平滑走一格，子弹沿记录的弹道飞；老的抽样回放没有这些，就逐帧跳。
export async function loadTanks(getJson, {k = 0} = {}) {
  const list = ((await getJson('/api/tanks/brawl/matches?limit=60')).matches || []).filter((m) => m.playable);
  if (!list.length) throw new Error('现在没有能回放的坦克对局');
  const order = list.slice().sort((a, b) => String(b.at).localeCompare(String(a.at)));
  const pick = order[k % order.length];
  const [R, data] = await Promise.all([import('/tanks/render.js'), getJson(`/api/tanks/brawl/replay?id=${encodeURIComponent(pick.id)}`)]);
  const frames = data.frames || [];
  if (!frames.length || !frames[0].map) throw new Error('这场坦克对局没有帧');
  const SIDES = ['A', 'B', 'C', 'D'];
  const seats = SIDES.map((side) => (data.seats || []).find((s) => s.side === side)).filter(Boolean);
  const total = frames[frames.length - 1].tick;
  const winner = seats.findIndex((s) => s.rank === 1);
  const effects = R.prepareEffects({frames, events: data.events || []});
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
    const ink = C.ink, dark = C.dark;
    return {
      flat: true, shake: 0.4,
      colors: [ink, C.accent, ink, C.accent], hollow: [false, false, true, true],
      palette: {
        ground: null, grid: rgba(ink, 0.07),
        brick: mix(C.bg, ink, dark ? 0.2 : 0.15), brickTop: rgba(ink, 0), mortar: mix(C.bg, ink, dark ? 0.55 : 0.5),
        steel: rgba(ink, dark ? 0.42 : 0.62), steelTop: rgba(ink, dark ? 0.6 : 0.82),
        water: rgba(ink, 0.06), wave: rgba(ink, 0.4),
        grass: rgba(ink, 0.07), leaf: rgba(ink, 0.5), text: C.faint,
      },
      look: {
        steelCore: rgba(C.bg, 0.3), speck: rgba(ink, 0),
        track: rgba(ink, 0.85), tread: rgba(C.bg, 0.55), hollowFill: C.bg,
        barrel: ink, edge: (c) => (c === ink ? C.bg : ink),
        hitFlash: C.bg, hurtRing: C.accent, badge: C.bg, pipOff: rgba(ink, 0.18),
        captionBg: ink, captionText: C.bg,
        muzzle: C.accent, smoke: C.faint, spark1: C.accent, spark2: ink,
        ringDeath: ink, ringHit: C.faint,
        zoneFill: rgba(C.accent, 0.07), zoneLine: rgba(C.accent, 0.75),
        crate: C.bg, repair: ink, rapid: C.accent, bulletCore: C.bg, ink, erase: C.bg,
      },
    };
  };

  return {
    game: 'tanks', id: pick.id, tag: short(pick.id), count: order.length,
    href: `/tanks/?replay=${encodeURIComponent(pick.id)}`,
    seats: seats.map((s, i) => ({name: s.name, style: i})),
    versus: `${seats.length} 人混战`,
    winner, result: data.result || pick.result || '',
    // 原版 1× 是每秒 10 拍
    total, rate: 10, hold: 4,
    clock: (t) => `第 ${Math.min(total, Math.floor(t))} / ${total} 拍`,
    values(t) {
      const f = frames[idx(t)];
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
      renderer.draw(A, {next: blend ? Z : null, blend, events: R.recentEffects(effects, time), box: {x, y, size: S}, skin, reduced});
    },
  };
}

// ================================================================= 迷宫坦克
// 画面直接用迷宫坦克页的原版渲染器（/maze/stage.js），只是换上简笔皮肤：
// 动画和特效跟原版一样，配色换成纸面三色，不发光，震屏轻一些。
export async function loadMaze(getJson, {k = 0} = {}) {
  const list = ((await getJson('/api/maze/duel/matches?limit=24')).matches || []).filter((m) => m.playable);
  if (!list.length) throw new Error('现在没有能回放的迷宫坦克对局');
  // 挑打得最热闹的排前面：击杀多，反弹击杀加倍
  const fun = (m) => {
    const f = m.seats.map((s) => s.fight || {});
    const sum = (key) => f.reduce((a, x) => a + (x[key] || 0), 0);
    return sum('kills') + 3 * sum('bounceKills') - sum('selfKills');
  };
  const order = list.slice().sort((a, b) => fun(b) - fun(a));
  const pick = order[k % order.length];
  const [pl, en, sg, data] = await Promise.all([
    import('/maze/player.js'), import('/maze-engine/engine/engine.js'), import('/maze/stage.js'),
    getJson(`/api/maze/replay?id=${encodeURIComponent(pick.id)}`),
  ]);
  const player = new pl.ReplayPlayer(data.replay);
  if (!player.timeline.verified) throw new Error(`回放校验没通过：${player.timeline.reason}`);
  const R = en.RULES, tl = player.timeline;
  const names = (data.match && data.match.seats || pick.seats).map((s) => s.name);
  const winner = data.match && Number.isInteger(data.match.winner) ? data.match.winner : (pick.winner ?? -1);

  // 渲染器第一次画的时候才建（要用首页那块 canvas）；换主题时换皮肤
  let stage = null, skinOf = null, last = 0;
  const skin = (C) => ({
    bg: C.bg, ink: C.ink, accent: C.accent, faint: C.faint, grid: C.grid, wall: C.wall,
    seats: [C.ink, C.accent], wreckFill: rgba(C.faint, 0.18), shake: 0.35,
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
    game: 'maze', id: pick.id, tag: short(pick.id), count: order.length,
    href: `/maze/?replay=${encodeURIComponent(pick.id)}`,
    seats: names.map((name, i) => ({name, style: i})),
    versus: names.join(' vs '),
    winner, result: (data.match && data.match.scores) ? `${names[0]} ${data.match.scores[0]} : ${data.match.scores[1]} ${names[1]}` : '',
    total: player.total, rate: R.tps, hold: 4,
    reset,
    clock: (t) => `第 ${roundOf(t)} / ${tl.rounds.length} 回合 · ${fmt(t)}`,
    // 图例里的实时数字：已经赢下的回合
    values(t) {
      const won = names.map(() => 0);
      for (const r of tl.rounds) if (r.end <= t && Number.isInteger(r.winner) && r.winner >= 0) won[r.winner]++;
      return won.map((v) => `${v} 回合`);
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
      // 两拍之间的插值比例：t 的小数部分
      const alpha = t >= player.total ? 1 : t - Math.floor(t);
      g.save();
      stage.draw(player.state, alpha, dt);
      g.restore();
    },
  };
}

export const LOADERS = {generals: loadGenerals, tanks: loadTanks, maze: loadMaze};

// ================================================================= 播放台
// 一块 canvas，按时间推进当前这场回放；放完停几秒再从头。看不见（滚出视口、切走标签页）就不推进。
export class ReplayStage {
  constructor(canvas, {onFrame, reduced = false} = {}) {
    this.cv = canvas; this.g = canvas.getContext('2d');
    this.onFrame = onFrame; this.reduced = reduced;
    this.rp = null; this.t = 0; this.wait = 0; this.last = 0;
    // reserve：HUD 的字在方框上下各占多高，由页面量好了告诉这里，画面避开它们
    this.visible = true; this.C = null; this.reserve = {top: 56, bottom: 54};
    this.resize = this.resize.bind(this);
    new ResizeObserver(this.resize).observe(canvas);
    new IntersectionObserver(([e]) => { this.visible = e.isIntersecting; }).observe(canvas);
    this.resize();
    this.loop = this.loop.bind(this);
    requestAnimationFrame(this.loop);
  }
  setColors(C) { this.C = C; this.paint(); }
  resize() {
    const dpr = Math.min(2, devicePixelRatio || 1), r = this.cv.getBoundingClientRect();
    this.w = r.width; this.h = r.height;
    this.cv.width = Math.max(1, Math.round(r.width * dpr)); this.cv.height = Math.max(1, Math.round(r.height * dpr));
    this.dpr = dpr; this.paint();
  }
  // 换场和从头再放时整块淡出淡入（canvas 的 CSS opacity，不和画面里各自的透明度打架）
  fade(on) { this.cv.style.opacity = on ? '1' : '0'; }
  show(rp) {
    this.rp = rp; this.wait = 0;
    this.fade(false);
    if (rp) requestAnimationFrame(() => requestAnimationFrame(() => this.fade(true)));
    if (rp) {
      rp.reset?.();
      // 减少动态效果：不自动播，停在终盘前一点，画面上有足够的内容
      this.t = this.reduced ? Math.floor(rp.total * 0.7) : 0;
    }
    this.paint();
  }
  loop(now) {
    requestAnimationFrame(this.loop);
    const dt = Math.min(0.1, (now - (this.last || now)) / 1000);
    this.last = now;
    if (!this.rp || !this.visible || document.hidden) return;
    if (!this.reduced) {
      if (this.t < this.rp.total) this.t = Math.min(this.rp.total, this.t + dt * this.rp.rate);
      else {
        this.wait += dt;
        if (this.wait > this.rp.hold - 0.6) this.fade(false);
        if (this.wait > this.rp.hold) { this.wait = 0; this.rp.reset?.(); this.t = 0; this.fade(true); }
      }
    }
    this.paint();
  }
  paint() {
    const {g, C, rp} = this;
    if (!C) return;
    g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    g.clearRect(0, 0, this.w, this.h);
    if (!rp) return;
    const side = this.w < 520 ? 12 : 22, {top, bottom} = this.reserve;
    const B = {x: side, y: top, w: this.w - side * 2, h: this.h - top - bottom};
    if (B.w < 40 || B.h < 40) return;
    g.globalAlpha = 1;
    try { rp.draw(g, B, this.t, C); } catch (e) { console.warn('回放画不出来', e); this.rp = null; return; }
    g.globalAlpha = 1;
    this.onFrame?.(this.t, rp);
  }
}
