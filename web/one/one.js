// 一镜到底（原型）。
//
// 整页是一个连续的三维空间，滚动只推动一台镜头：
//   加载线 → 地平线 → 三张档案卡 → 推进迷宫坦克那张卡，卡里一直在放的真实对局铺满屏幕
//   → 拉起，档案合上，书脊升成榜单 → 落回地平线。
//
// 渲染分三层，共用同一套镜头数学：
//   floor  <canvas>：地面网格、地平线、接触阴影（自己做投影，近平面裁剪无忧）
//   world  CSS 3D：书脊、档案卡（文字是真 DOM，近看也清楚）
//   hud    平面层：标题、解说、对局 HUD、章节轨
// 镜头是环绕相机（目标点 T、距离 D、偏航 yaw、俯仰 pitch、画面偏移 sx/sy），
// 关键帧之间用单调三次插值，不会过冲；滚动位置到镜头之间再加一层阻尼。
//
// 数据全是真的：卡片数字来自 /api/games，对局是 /api/maze/replay 的回放并在浏览器里逐拍重算、
// 核对哈希，榜单来自 /api/maze/duel/state。拿不到就显示「—」或不显示，不编。
//
// 调试：?p=0.52 把镜头钉在某个进度（跳过开场），用来逐帧检查构图。

window.ArenaEntry?.step('js');

const html = document.documentElement;
const params = new URLSearchParams(location.search);
const FIXED_I = params.has('i') ? Math.max(0, Math.min(1, Number(params.get('i')) || 0)) : null; // ?i= 钉住开场进度
const FIXED = params.has('p') ? Math.max(0, Math.min(1, Number(params.get('p')) || 0)) : FIXED_I !== null ? 0 : null;
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
// 没有 GPU（软件渲染）时降画质：画布一律按 1 倍像素画。合成和画布全靠 CPU，满分辨率会掉到个位数帧。
const LITE = (() => {
  try {
    const gl = document.createElement('canvas').getContext('webgl');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const name = String(ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));
    return /SwiftShader|Basic Render|llvmpipe|Software|softpipe/i.test(name);
  } catch { return false; }
})() || params.has('lite');
const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));
const lerp = (a, b, t) => a + (b - a) * t;
const smooth = (t) => { t = clamp(t); return t * t * (3 - 2 * t); };
const easeOut = (t) => 1 - Math.pow(1 - clamp(t), 3);
const DEG = Math.PI / 180;
const pad = (n, w = 2) => String(n).padStart(w, '0');
const getJson = (url) => fetch(url, {headers: {accept: 'application/json'}}).then((r) => (r.ok ? r.json() : Promise.reject(new Error(r.status))));
// 0..1 的窗口：a→b 淡入，c→d 淡出
const win = (p, a, b, c, d) => (p <= a || p >= d ? 0 : p < b ? smooth((p - a) / (b - a)) : p <= c ? 1 : 1 - smooth((p - c) / (d - c)));

const GAMES = [
  {id: 'generals', no: '001', href: '/generals/', title: '将军棋', en: 'GENERALS', type: '回合策略',
    caption: '铺地、攒兵、找破绽。一步走错，整条补给线就断了。考全局规划。', cover: '/home/covers/generals.webp'},
  {id: 'tanks', no: '002', href: '/tanks/', title: '坦克大战', en: 'TANKS', type: '网格乱斗',
    caption: '四人同场，安全区不断收缩。走位、预判、抢补给，考临场判断。', cover: '/home/covers/tanks.webp'},
  {id: 'maze', no: '003', href: '/maze/', title: '迷宫坦克', en: 'MAZE TANKS', type: '连续物理',
    caption: '子弹撞墙反弹，打中自己也算。每秒 50 次决策，考几何与预判。', cover: '/home/covers/maze.webp', live: true},
];
const MAZE = 2;
const ROWS = 3, COLS = 14;
const hash = (i) => { const s = Math.sin(i * 127.1 + 311.7) * 43758.5453; return s - Math.floor(s); };

// ================================================================= DOM
const root = document.getElementById('one');
root.innerHTML = `
<div class="one-track" id="track">
  <div class="one-view" id="view">
    <canvas class="one-floor" id="floor" aria-hidden="true"></canvas>
    <div class="one-lens" id="lens" aria-hidden="true"><div class="one-world" id="world"></div></div>
    <div class="one-hud">
      <header class="one-nav">
        <a class="brand" href="/" aria-label="蛐蛐场首页"><span class="mark" aria-hidden="true">≡</span><span>ARENA OF <b>BIAS</b></span><small>蛐蛐场 · 一镜到底</small></a>
        <nav aria-label="游戏"><a href="/generals/">将军棋</a><a href="/tanks/">坦克大战</a><a href="/maze/">迷宫坦克</a><a href="/">首页</a></nav>
        <button type="button" class="theme-btn" id="theme"><i aria-hidden="true"></i><span></span></button>
      </header>

      <section class="layer l-hero" id="l-hero" aria-labelledby="t-hero">
        <p class="eyebrow"><span aria-hidden="true"></span>AI ALGORITHMS / LIVE ARENA</p>
        <h1 id="t-hero">谁更强，<br>打一场<span>看。</span></h1>
        <p>同一份规则，不同模型各写一个程序，自动对局。不比跑分，比打架。</p>
        <div class="scroll-hint"><i aria-hidden="true"></i>向下滚动 · 一镜到底</div>
      </section>

      ${GAMES.map((g, i) => `
      <section class="layer l-card" id="l-card-${i}" aria-label="${g.title}">
        <div class="no"><i aria-hidden="true"></i>GAME / ${g.no} · ${g.en}</div>
        <h2>${g.title}</h2>
        <p>${g.caption}</p>
        <div class="stats"><span><b id="st-${g.id}-e">—</b>参赛作品</span><span><b id="st-${g.id}-m">—</b>已记录对局</span></div>
        ${i === MAZE ? '<div class="stats"><span>继续滚动，推进这张卡 ↓</span></div>' : `<a class="go" href="${g.href}">进入${g.title} →</a>`}
      </section>`).join('')}

      <div class="layer l-dive" id="l-dive">镜头推进 · 卡里放的是一场真实对局</div>

      <section class="layer l-match" id="l-match" aria-label="正在播放的对局">
        <div class="m-top" id="m-top"><span class="rd" id="m-rd">载入对局…</span></div>
        <ul class="m-feed" id="m-feed" aria-live="polite"></ul>
        <div class="m-side">
          <h3 id="m-title">迷宫坦克 · 1v1</h3>
          <div>浏览器用服务器同一份引擎逐拍重算这场回放，镜头里看到的每一颗子弹都是算出来的。</div>
          <div class="ok" id="m-ok">校验中…</div>
        </div>
        <a class="m-cta" href="/maze/">去迷宫坦克看完整回放 →</a>
      </section>

      <section class="layer l-board" id="l-board" aria-labelledby="t-board">
        <div class="eyebrow"><span aria-hidden="true"></span>LEADERBOARD / MAZE TANKS 1V1</div>
        <h2 id="t-board">书脊升起来，<br>就是榜单。</h2>
        <p id="b-sub">每一根书脊是一份 bot，高度是它的 Elo。</p>
        <div class="legend"><span><i aria-hidden="true"></i>黄条 = 反弹击杀占比</span><span>底部数字 = Elo</span></div>
      </section>

      <section class="layer l-end" id="l-end" aria-labelledby="t-end">
        <div class="above"><h2 id="t-end">选一个，开始看。</h2><p>三个游戏，每一场都能回放。</p></div>
        <div class="line" aria-hidden="true"></div>
        <div class="below">
          <div class="games">${GAMES.map((g) => `<a href="${g.href}"><small>${g.no} · ${g.en}</small><b>${g.title}</b></a>`).join('')}</div>
          <div class="foot"><a href="/">回首页</a><a href="/portal.html">旧版首页</a><a href="/classic/?tutorial=1">新手教学</a><span>蛐蛐场 · 一个看得懂的擂台</span></div>
        </div>
      </section>

      <ol class="rail" id="rail" aria-label="章节"></ol>
      <div class="progress-line" id="progress" aria-hidden="true"></div>
    </div>
  </div>
</div>`;

const $ = (id) => document.getElementById(id);
const track = $('track'), view = $('view'), floor = $('floor'), lens = $('lens'), world = $('world');
const fctx = floor.getContext('2d');

// 书脊
const ribs = [];
for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) {
  const i = r * COLS + c;
  const el = document.createElement('div');
  el.className = 'rib';
  el.innerHTML = `<i class="rib-front"><span class="rib-plain"><i></i><small>${pad(i + 1, 3)}</small><b>AOB</b><i></i></span><span class="rib-rank"></span></i><i class="rib-side"></i><i class="rib-top"></i>`;
  world.append(el);
  const [front, side, top] = el.children;
  ribs.push({el, front, side, top, rank: front.lastElementChild, r, c, i, base: 0, h: -1, x: 0, z: 0, bot: null, rankShown: -1});
}
// 档案卡
const cards = GAMES.map((g, i) => {
  const el = document.createElement('div');
  el.className = 'card';
  el.innerHTML = `
    <div class="card-edge"></div><div class="card-top"></div>
    <div class="card-face">
      <div class="card-head"><b>AOB</b><span>GAME / ${g.no}</span><span class="plus">+</span></div>
      <div class="card-img"><img src="${g.cover}" alt="" draggable="false" decoding="async">${g.live ? '<canvas></canvas>' : ''}<span class="live-tag${g.live ? '' : ''}">${g.live ? 'LIVE · 回放' : '对局截图'}</span></div>
      <div class="card-cap"><span>${g.en} · ${g.type}</span><span>${g.live ? '实时重算' : '真实截图'}</span></div>
      <div class="card-name">${g.title}</div>
      <div class="card-foot"><span>ARENA OF BIAS</span><span class="barcode"></span><b>${g.no}</b></div>
    </div>`;
  world.append(el);
  return {el, edge: el.children[0], top: el.children[1], face: el.children[2], x: 0, z: 0, a: 20 * DEG, hinge: -1};
});
const liveCanvas = cards[MAZE].el.querySelector('canvas');
const liveTag = cards[MAZE].el.querySelector('.live-tag');

// 章节轨
const CHAPTERS = [
  {p: 0, label: '01 开场'},
  {p: 0.16, label: '02 三个游戏'},
  {p: 0.555, label: '03 进入对局'},
  {p: 0.84, label: '04 榜单'},
  {p: 1, label: '05 出发'},
];
const rail = $('rail');
rail.innerHTML = CHAPTERS.map((c, i) => `<li><button type="button" data-i="${i}"><span>${c.label}</span><i aria-hidden="true"></i></button></li>`).join('');
const railBtns = [...rail.querySelectorAll('button')];
railBtns.forEach((b) => b.addEventListener('click', () => scrollToP(CHAPTERS[+b.dataset.i].p)));

// ================================================================= 布局
let W = 0, H = 0, u = 1, P = 1000;
const G = {}; // 几何：卡片、书脊的尺寸
function layout() {
  W = view.clientWidth; H = view.clientHeight;
  u = Math.min(H / 900, W / 900);
  P = 1.15 * Math.max(H, W * 0.62);
  const dpr = LITE ? 1 : Math.min(2, window.devicePixelRatio || 1);
  floor.width = Math.round(W * dpr); floor.height = Math.round(H * dpr);
  fctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  G.cm = 52 * u; G.chead = 110 * u; G.tail = 290 * u; G.ct = 26 * u;
  G.cw = W + 2 * G.cm; G.ch = H + G.chead + G.tail + 4 * u;
  G.S = G.cw * 1.32;
  G.rw = 130 * u; G.rd = 150 * u; G.pitch = 360 * u;
  G.frontZ = -2300 * u; G.rowGap = 760 * u;
  const s = html.style;
  s.setProperty('--u', u);
  s.setProperty('--W', `${W}px`); s.setProperty('--H', `${H}px`);
  s.setProperty('--cw', `${G.cw}px`); s.setProperty('--ch', `${G.ch}px`);
  s.setProperty('--ct', `${G.ct}px`); s.setProperty('--cm', `${G.cm}px`); s.setProperty('--chead', `${G.chead}px`);
  s.setProperty('--rw', `${G.rw}px`); s.setProperty('--rd', `${G.rd}px`);
  s.setProperty('--P', `${P}px`);

  for (const rb of ribs) {
    rb.x = (rb.c - (COLS - 1) / 2) * G.pitch + (rb.r % 2) * G.pitch * 0.5;
    rb.z = G.frontZ - rb.r * G.rowGap;
    rb.base = (1180 + 620 * hash(rb.i) + rb.r * 160) * u;
    rb.el.style.transform = `translate3d(${rb.x}px, 0px, ${rb.z}px)`;
    rb.h = -1;
  }
  cards.forEach((cd, i) => { cd.x = (i - 1) * G.S; cd.z = 0; cd.hinge = -1; });
  for (const cd of cards) {
    cd.face.style.transform = `translate3d(${-G.cw / 2}px, ${-G.ch}px, ${G.ct / 2}px)`;
    cd.edge.style.transform = `translate3d(${G.cw / 2}px, ${-G.ch}px, ${G.ct / 2}px) rotateY(90deg)`;
    cd.top.style.transform = `translate3d(${-G.cw / 2}px, ${-G.ch - G.ct}px, ${G.ct / 2}px) rotateX(90deg)`;
  }
  buildKeys();
  dirty = true;
}

// 卡片画面框中心的世界坐标（卡片立着时）
function imgCenter(i) {
  const cd = cards[i];
  const ly = -G.ch + 2 * u + G.chead + H / 2, lz = G.ct / 2;
  return {x: cd.x + lz * Math.sin(cd.a), y: ly, z: cd.z + lz * Math.cos(cd.a)};
}

// ================================================================= 镜头关键帧
// 每帧：t（滚动进度）、T（看向的点）、D（距离）、yaw/pitch（度）、sx/sy（画面偏移，占屏幕宽/高的比例）
let KEYS = [], INTRO = null, board = {cx: 0, maxH: 1800, n: 0};
function buildKeys() {
  const portrait = W < H * 0.8;
  const A = cards[0].a / DEG;
  const c = [0, 1, 2].map(imgCenter);
  const near = (i, D, extraYaw, pitch, sx, sy) => ({T: c[i], D, yaw: -A + extraYaw, pitch, sx, sy});
  const bx = board.cx, bh = board.maxH * u;
  const bw = Math.max(4, board.n || 9) * G.pitch;
  const bD = Math.max(P * bw * 1.18 / W, P * bh * 1.5 / H, 1800 * u);
  KEYS = [
    {t: 0.00, T: {x: G.S * 0.2, y: -G.ch * 0.55, z: -700 * u}, D: 7300 * u, yaw: -30, pitch: -9, sx: portrait ? 0 : 0.27, sy: portrait ? 0.2 : 0.02},
    {t: 0.16, ...near(0, P * 2.25, -16, -4, portrait ? 0 : 0.17, portrait ? -0.12 : -0.04)},
    {t: 0.28, ...near(1, P * 2.25, -16, -4, portrait ? 0 : 0.17, portrait ? -0.12 : -0.04)},
    {t: 0.40, ...near(2, P * 1.95, -14, -3, portrait ? 0 : 0.15, portrait ? -0.12 : -0.04)},
    {t: 0.53, T: c[2], D: P, yaw: -A, pitch: 0, sx: 0, sy: 0},
    {t: 0.62, T: c[2], D: P, yaw: -A, pitch: 0, sx: 0, sy: 0},
    {t: 0.73, T: {x: G.S * 0.35, y: -500 * u, z: -1100 * u}, D: 6400 * u, yaw: -22, pitch: -40, sx: 0, sy: 0.06},
    {t: 0.84, T: {x: bx, y: -bh * 0.5, z: G.frontZ}, D: bD * 1.22, yaw: -7, pitch: -5, sx: portrait ? 0 : 0.17, sy: portrait ? 0.16 : 0.08},
    {t: 1.00, T: {x: 0, y: -10 * u, z: G.frontZ - 600 * u}, D: 17000 * u, yaw: 0, pitch: 0, sx: 0, sy: 0},
  ];
  INTRO = {T: {x: 0, y: -14 * u, z: G.frontZ}, D: 11000 * u, yaw: 0, pitch: 0, sx: 0, sy: 0};
  splines = CHANNELS.map((get) => monotone(KEYS.map((k) => k.t), KEYS.map(get)));
}
const CHANNELS = [(k) => k.T.x, (k) => k.T.y, (k) => k.T.z, (k) => Math.log(k.D), (k) => k.yaw, (k) => k.pitch, (k) => k.sx, (k) => k.sy];
let splines = [];

// Fritsch–Carlson 单调三次插值：经过每个关键帧、两帧之间不过冲（停留段保持平直）
function monotone(xs, ys) {
  const n = xs.length, d = [], m = new Array(n).fill(0);
  for (let i = 0; i < n - 1; i++) d.push((ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i]));
  m[0] = d[0]; m[n - 1] = d[n - 2];
  for (let i = 1; i < n - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2;
  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) { m[i] = m[i + 1] = 0; continue; }
    const a = m[i] / d[i], b = m[i + 1] / d[i], s = a * a + b * b;
    if (s > 9) { const t = 3 / Math.sqrt(s); m[i] = t * a * d[i]; m[i + 1] = t * b * d[i]; }
  }
  return (x) => {
    if (x <= xs[0]) return ys[0];
    if (x >= xs[n - 1]) return ys[n - 1];
    let i = 0; while (x > xs[i + 1]) i++;
    const h = xs[i + 1] - xs[i], t = (x - xs[i]) / h, t2 = t * t, t3 = t2 * t;
    return (2 * t3 - 3 * t2 + 1) * ys[i] + (t3 - 2 * t2 + t) * h * m[i] + (-2 * t3 + 3 * t2) * ys[i + 1] + (t3 - t2) * h * m[i + 1];
  };
}
function sample(p) {
  const v = splines.map((f) => f(p));
  return {T: {x: v[0], y: v[1], z: v[2]}, D: Math.exp(v[3]), yaw: v[4], pitch: v[5], sx: v[6], sy: v[7]};
}
function mixCam(a, b, t) {
  return {T: {x: lerp(a.T.x, b.T.x, t), y: lerp(a.T.y, b.T.y, t), z: lerp(a.T.z, b.T.z, t)},
    D: Math.exp(lerp(Math.log(a.D), Math.log(b.D), t)), yaw: lerp(a.yaw, b.yaw, t), pitch: lerp(a.pitch, b.pitch, t), sx: lerp(a.sx, b.sx, t), sy: lerp(a.sy, b.sy, t)};
}

// 当前镜头（解算后的位置与旋转），floor 投影要用
const cam = {x: 0, y: 0, z: 0, yaw: 0, pitch: 0, cy: 1, sy: 0, cp: 1, sp: 0, ox: 0, oy: 0};
function solve(c) {
  const yaw = c.yaw * DEG, pitch = c.pitch * DEG;
  const dx = Math.sin(yaw) * Math.cos(pitch), dy = -Math.sin(pitch), dz = -Math.cos(yaw) * Math.cos(pitch);
  cam.x = c.T.x - c.D * dx; cam.y = c.T.y - c.D * dy; cam.z = c.T.z - c.D * dz;
  cam.yaw = yaw; cam.pitch = pitch;
  cam.cy = Math.cos(yaw); cam.sy = Math.sin(yaw); cam.cp = Math.cos(pitch); cam.sp = Math.sin(pitch);
  cam.ox = W / 2 + c.sx * W; cam.oy = H / 2 + c.sy * H;
}
// 世界 → 相机空间（与 CSS 的 rotateX(pitch) rotateY(yaw) translate(-cam) 完全一致）
function toCam(x, y, z) {
  const dx = x - cam.x, dy = y - cam.y, dz = z - cam.z;
  const x1 = dx * cam.cy + dz * cam.sy, z1 = -dx * cam.sy + dz * cam.cy;
  return [x1, dy * cam.cp - z1 * cam.sp, dy * cam.sp + z1 * cam.cp];
}
const NEAR = 20;
const toScreen = (q) => { const s = P / -q[2]; return [cam.ox + q[0] * s, cam.oy + q[1] * s]; };
function seg(a, b, NEAR_ = NEAR, FAR = 1e9) { // 相机空间线段，裁到 [近, 远] 之间
  const clip = (a, b, z) => { const t = (z - a[2]) / (b[2] - a[2]); return [lerp(a[0], b[0], t), lerp(a[1], b[1], t), z]; };
  if (a[2] > -NEAR_ && b[2] > -NEAR_) return null;
  if (a[2] < -FAR && b[2] < -FAR) return null;
  if (a[2] > -NEAR_) a = clip(a, b, -NEAR_); else if (b[2] > -NEAR_) b = clip(a, b, -NEAR_);
  if (a[2] < -FAR) a = clip(a, b, -FAR); else if (b[2] < -FAR) b = clip(a, b, -FAR);
  return [toScreen(a), toScreen(b)];
}
function poly(pts) { // 相机空间多边形 → 屏幕（Sutherland–Hodgman 近平面裁剪）
  const out = [];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    const ain = a[2] <= -NEAR, bin = b[2] <= -NEAR;
    if (ain) out.push(a);
    if (ain !== bin) { const t = (-NEAR - a[2]) / (b[2] - a[2]); out.push([lerp(a[0], b[0], t), lerp(a[1], b[1], t), -NEAR]); }
  }
  return out.map(toScreen);
}

// ================================================================= 地面
let colors = {};
function readColors() {
  const cs = getComputedStyle(html);
  const v = (n) => cs.getPropertyValue(n).trim();
  const hex = v('--paper');
  colors = {paper0: /^#[0-9a-f]{6}$/i.test(hex) ? hex + '00' : 'rgba(0,0,0,0)', paper: hex, deep: v('--paper-deep'), ink: v('--text-main'), rule: v('--rule'), shadow: v('--shadow'), accent: v('--accent')};
  dirty = true;
}
function drawFloor(ribH, hinge) {
  const g = fctx;
  g.clearRect(0, 0, W, H);
  // 地平线：无限远处的水平方向投影到 oy + P·tan(pitch)
  const hy = cam.oy + P * Math.tan(cam.pitch);
  g.fillStyle = colors.paper; g.fillRect(0, 0, W, H);
  if (hy < H) {
    const gr = g.createLinearGradient(0, Math.max(0, hy), 0, H);
    gr.addColorStop(0, colors.paper); gr.addColorStop(1, colors.deep);
    g.fillStyle = gr; g.fillRect(0, Math.max(0, hy), W, H - Math.max(0, hy));
  }
  // 网格
  const step = 300 * u, X = 9600 * u, Z0 = 5200 * u, Z1 = -11000 * u;
  g.lineWidth = 1;
  g.strokeStyle = colors.rule;
  // 按深度分三段，越远越淡，免得线在地平线附近挤成一片灰
  const xs = [], zs = [];
  for (let x = -X; x <= X; x += step) xs.push([toCam(x, 0, Z0), toCam(x, 0, Z1)]);
  for (let z = Z1; z <= Z0; z += step) zs.push([toCam(-X, 0, z), toCam(X, 0, z)]);
  for (const [n, f, a] of [[NEAR, 3200 * u, 0.6], [3200 * u, 6400 * u, 0.32], [6400 * u, 11000 * u, 0.13]]) {
    g.globalAlpha = a;
    g.beginPath();
    for (const [p0, p1] of xs.concat(zs)) {
      const s = seg(p0, p1, n, f);
      if (s) { g.moveTo(s[0][0], s[0][1]); g.lineTo(s[1][0], s[1][1]); }
    }
    g.stroke();
  }
  g.globalAlpha = 1;
  // 远处雾：贴着地平线往下渐隐
  if (hy > -40 && hy < H + 40) {
    const fog = g.createLinearGradient(0, hy, 0, hy + H * 0.22);
    // 渐变终点要用同色透明，不能用 transparent（那是透明黑，中段会发灰）
    fog.addColorStop(0, colors.paper); fog.addColorStop(1, colors.paper0);
    g.fillStyle = fog; g.fillRect(0, hy, W, H * 0.22);
  }
  // 接触阴影：光从左上方来，影子往右后方拖
  g.fillStyle = colors.shadow;
  g.globalAlpha = 0.13;
  g.beginPath();
  const LX = 0.26, LZ = -0.08;
  for (let k = 0; k < ribs.length; k++) {
    const rb = ribs[k], h = ribH[k];
    if (h < 2) continue;
    const x0 = rb.x - G.rw / 2, x1 = rb.x + G.rw / 2, z0 = rb.z - G.rd / 2, z1 = rb.z + G.rd / 2;
    const ox = h * LX, oz = h * LZ;
    const pts = poly([[x0, z1], [x1, z1], [x1 + ox, z1 + oz], [x1 + ox, z0 + oz], [x0 + ox, z0 + oz], [x0, z0]].map(([x, z]) => toCam(x, 0, z)));
    if (pts.length > 2) { g.moveTo(pts[0][0], pts[0][1]); for (let i = 1; i < pts.length; i++) g.lineTo(pts[i][0], pts[i][1]); g.closePath(); }
  }
  for (let i = 0; i < cards.length; i++) {
    const cd = cards[i], k = hinge[i];
    const h = G.ch * Math.cos(k), back = G.ch * Math.sin(k);
    if (h < 4) continue;
    const ca = Math.cos(cd.a), sa = Math.sin(cd.a);
    const L = (lx, lz) => [cd.x + lx * ca + lz * sa, cd.z - lx * sa + lz * ca];
    const ox = h * LX, oz = h * LZ - back;
    const q = [L(-G.cw / 2, G.ct / 2), L(G.cw / 2, G.ct / 2), L(G.cw / 2, -G.ct / 2)];
    const pts = poly([q[0], q[1], [q[1][0] + ox, q[1][1] + oz], [q[2][0] + ox, q[2][1] + oz], [q[0][0] + ox, q[0][1] + oz]].map(([x, z]) => toCam(x, 0, z)));
    if (pts.length > 2) { g.moveTo(pts[0][0], pts[0][1]); for (let j = 1; j < pts.length; j++) g.lineTo(pts[j][0], pts[j][1]); g.closePath(); }
  }
  g.fill();
  g.globalAlpha = 1;
  // 地平线本身：和加载条是同一根线
  if (hy > -4 && hy < H + 4) {
    g.fillStyle = colors.ink;
    g.globalAlpha = 0.85;
    g.fillRect(0, Math.round(hy) - 1, W, 2);
    g.globalAlpha = 1;
  }
}

// ================================================================= 书脊高度与榜单
let standings = [];
function assignBoard() {
  const n = Math.min(COLS, standings.length);
  board.n = n;
  const start = Math.floor((COLS - n) / 2);
  const rs = standings.slice(0, n).map((s) => s.rating);
  const lo = Math.min(...rs), hi = Math.max(...rs);
  for (const rb of ribs) rb.bot = null;
  for (let k = 0; k < n; k++) {
    const rb = ribs[start + k]; // 第一排
    const s = standings[k];
    const t = hi > lo ? (s.rating - lo) / (hi - lo) : 0.5;
    rb.bot = {rank: k + 1, s, H: (980 + 1000 * t) * u};
    rb.rank.innerHTML = `<b>${pad(k + 1)}</b><span class="tag">ELO</span><em>${escapeHtml(s.name)}</em><u style="--bs:${clamp(s.bounceShare || 0)}"></u><small>${s.rating}</small>`;
  }
  board.cx = n ? (ribs[start].x + ribs[start + n - 1].x) / 2 : 0;
  board.maxH = n ? 1980 : 1800;
  $('b-sub').textContent = `每一根书脊是一份 bot，高度是它的 Elo。共 ${standings.length} 份作品${standings.length > n ? `，这里是前 ${n} 名` : ''}，按名次从左到右。`;
  buildKeys();
  dirty = true;
}
const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (ch) => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[ch]));

const ribH = new Float32Array(ROWS * COLS);
function ribHeights(intro, morph) {
  for (let k = 0; k < ribs.length; k++) {
    const rb = ribs[k];
    // 开场：从地平线中间往两边、由前往后依次升起
    const delay = Math.abs(rb.c - (COLS - 1) / 2) / COLS * 0.55 + rb.r * 0.12;
    const rise = easeOut((intro - delay) / 0.45);
    // 榜单：上榜的升到 Elo 高度，其余退成矮桩
    const md = smooth((morph - Math.abs(rb.c - (COLS - 1) / 2) / COLS * 0.35) / 0.65);
    const target = rb.bot ? rb.bot.H : rb.base * 0.2;
    ribH[k] = lerp(rb.base, target, md) * rise;
    if (rb.bot) {
      const show = Math.round(md * 100) / 100;
      if (show !== rb.rankShown) { rb.rank.style.opacity = show; rb.rankShown = show; }
    }
  }
}
function applyRibs() {
  for (let k = 0; k < ribs.length; k++) {
    const rb = ribs[k], h = ribH[k];
    if (Math.abs(h - rb.h) < 0.4) continue;
    rb.h = h;
    const vis = h > 1 ? '' : 'hidden';
    rb.el.style.visibility = vis;
    rb.front.style.height = `${h}px`;
    rb.front.style.transform = `translate3d(${-G.rw / 2}px, ${-h}px, ${G.rd / 2}px)`;
    rb.side.style.height = `${h}px`;
    rb.side.style.transform = `translate3d(${G.rw / 2}px, ${-h}px, ${G.rd / 2}px) rotateY(90deg)`;
    rb.top.style.transform = `translate3d(${-G.rw / 2}px, ${-h - G.rd}px, ${G.rd / 2}px) rotateX(90deg)`;
  }
}
// 卡片的合页角：0 = 立着，π/2 = 朝后平躺在地上（封面朝上）
const hinge = new Float32Array(3);
function applyCards(intro, fold) {
  cards.forEach((cd, i) => {
    const up = easeOut((intro - 0.35 - i * 0.08) / 0.5);
    const down = smooth((fold - i * 0.1) / 0.8);
    const k = (1 - up * (1 - down)) * Math.PI / 2;
    hinge[i] = k;
    if (Math.abs(k - cd.hinge) < 0.0005) return;
    cd.hinge = k;
    // 开场时平躺的卡几乎是侧对镜头，会掠出一道杂色细线，干脆先藏起来
    cd.el.style.visibility = k > 1.55 && intro < 1 ? 'hidden' : '';
    cd.el.style.transform = `translate3d(${cd.x}px, 0px, ${cd.z}px) rotateY(${cd.a}rad) rotateX(${k}rad)`;
  });
}

// ================================================================= 平面层
const layers = {
  hero: $('l-hero'), dive: $('l-dive'), match: $('l-match'), board: $('l-board'), end: $('l-end'),
  card: GAMES.map((_, i) => $(`l-card-${i}`)),
};
const layerState = new Map();
function setLayer(el, o, dx = 0, dy = 0) {
  const key = `${o.toFixed(3)}|${dx.toFixed(1)}|${dy.toFixed(1)}`;
  if (layerState.get(el) === key) return;
  layerState.set(el, key);
  el.style.opacity = o;
  el.style.transform = dx || dy ? `translate(${dx}px, ${dy}px)` : '';
  if (o < 0.01) el.setAttribute('data-off', ''); else el.removeAttribute('data-off');
}
function applyLayers(p, intro) {
  const ii = smooth((intro - 0.55) / 0.45);
  const hero = win(p, -1, -1, 0.035, 0.1) * ii;
  setLayer(layers.hero, hero, -(1 - hero) * 60 * (p > 0.02 ? 1 : 0), (1 - ii) * 30);
  const cw = [[0.10, 0.145, 0.19, 0.225], [0.225, 0.265, 0.31, 0.345], [0.345, 0.385, 0.43, 0.46]];
  cw.forEach((w, i) => { const o = win(p, ...w); setLayer(layers.card[i], o, 0, (1 - o) * 24); });
  setLayer(layers.dive, win(p, 0.44, 0.47, 0.5, 0.525));
  const m = win(p, 0.515, 0.545, 0.625, 0.655);
  setLayer(layers.match, m);
  // 推到底时卡片上的小标签会被放大，提前收掉
  const tagO = (1 - win(p, 0.45, 0.5, 0.64, 0.69)).toFixed(3);
  if (liveTag.style.opacity !== tagO) liveTag.style.opacity = tagO;
  view.toggleAttribute('data-dark', m > 0.5);
  const b = win(p, 0.775, 0.81, 0.895, 0.925);
  setLayer(layers.board, b, 0, (1 - b) * 24);
  setLayer(layers.end, win(p, 0.95, 0.985, 2, 3));
  const prog = $('progress');
  prog.style.transform = `scaleX(${p})`;
  let cur = 0;
  CHAPTERS.forEach((c, i) => { if (p >= c.p - 0.04) cur = i; });
  railBtns.forEach((bt, i) => (i === cur ? bt.setAttribute('aria-current', 'step') : bt.removeAttribute('aria-current')));
}

// ================================================================= 滚动与主循环
const SCROLL_VH = 11;
track.style.height = `${SCROLL_VH * 100}vh`;
function scrollP() {
  const max = track.offsetHeight - H;
  return max > 0 ? clamp(window.scrollY / max) : 0;
}
function scrollToP(p) {
  const max = track.offsetHeight - H;
  window.scrollTo({top: p * max, behavior: reduced ? 'auto' : 'smooth'});
}

let dirty = true, camP = FIXED ?? 0, last = 0;
let introStart = FIXED !== null || reduced ? -1e9 : null; // null = 等遮罩揭开
function frame(now) {
  const dt = Math.min(0.1, (now - (last || now)) / 1000);
  last = now;
  const target = FIXED ?? scrollP();
  const k = reduced ? 1 : 1 - Math.exp(-dt * 5.5);
  if (Math.abs(target - camP) > 1e-5) { camP += (target - camP) * k; dirty = true; }
  const intro = FIXED_I ?? (introStart === null ? 0 : clamp((now - introStart) / 2600));
  if (intro < 1) dirty = true;

  tickReplay(dt);

  if (dirty) {
    dirty = false;
    const p = camP;
    let c = sample(p);
    if (intro < 1) c = mixCam(INTRO, c, easeInOut(clamp((intro - 0.05) / 0.95)));
    solve(c);
    lens.style.setProperty('--ox', `${cam.ox}px`);
    lens.style.setProperty('--oy', `${cam.oy}px`);
    world.style.transform = `translateZ(${P}px) rotateX(${cam.pitch}rad) rotateY(${cam.yaw}rad) translate3d(${-cam.x}px, ${-cam.y}px, ${-cam.z}px)`;
    const morph = smooth((p - 0.70) / 0.13);
    ribHeights(intro, morph);
    applyRibs();
    applyCards(intro, smooth((p - 0.625) / 0.09));
    drawFloor(ribH, hinge);
    applyLayers(p, intro);
  }
  drawLive(dt);
  requestAnimationFrame(frame);
}
const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
addEventListener('scroll', () => { dirty = true; }, {passive: true});
addEventListener('resize', () => { layout(); if (stage && player) stage.reset(player.state); });

// ================================================================= 卡里的真实对局
let stage = null, player = null, match = null, RULES = null, SEAT_COLORS = [], acc = 0, hold = 0, queue = [], liveOn = false;
async function startLive() {
  try {
    const [st, pl, en] = await Promise.all([import('/maze/stage.js'), import('/maze/player.js'), import('/maze-engine/engine/engine.js')]);
    RULES = en.RULES; SEAT_COLORS = st.SEAT_COLORS;
    // Stage 用 getBoundingClientRect 定尺寸；画布在 3D 变换里，量出来的是投影框。
    // 这里给它固定的逻辑尺寸：正好是屏幕大小，镜头推到底时一比一。
    // 再按它在屏幕上实际有多大来定分辨率（liveRes），远处的小卡不必画满屏的像素。
    liveCanvas.getBoundingClientRect = () => { const w = W * liveRes, h = H * liveRes; return {width: w, height: h, left: 0, top: 0, right: w, bottom: h}; };
    stage = new st.Stage(liveCanvas, {labels: true, top: W < 520 ? 120 : 84, pad: 30});
    window.__oneReplay = pl.ReplayPlayer;
    await nextMatch();
  } catch { /* 没有对局数据时卡片保持截图 */ }
}
async function nextMatch() {
  try {
    if (!queue.length) {
      const list = ((await getJson('/api/maze/duel/matches?limit=16')).matches || []).filter((m) => m.playable);
      const fun = (m) => {
        const f = m.seats.map((s) => s.fight || {kills: 0, bounceKills: 0, selfKills: 0});
        const sum = (key) => f.reduce((a, x) => a + (x[key] || 0), 0);
        const sc = [...m.scores].sort((a, b) => b - a);
        return sum('kills') + 2 * sum('bounceKills') - 0.8 * sum('selfKills') + 5 * (1 - (sc[0] - sc[1]) / Math.max(1, m.roundResults.length));
      };
      queue = list.sort((a, b) => fun(b) - fun(a)).slice(0, 6);
    }
    if (!queue.length) return;
    const pick = queue.shift();
    const data = await getJson(`/api/maze/replay?id=${encodeURIComponent(pick.id)}`);
    player = new window.__oneReplay(data.replay);
    match = data.match;
    stage.setNames(match.seats.map((s) => s.name));
    stage.reset(player.state);
    acc = 0; hold = 0;
    // 钉住进度检查构图时，直接跳到这一局最激烈的地方（第一次击杀前一点）
    if (FIXED !== null && player.timeline.kills.length) { player.seek(Math.max(0, player.timeline.kills[0].tick - 40)); stage.reset(player.state); }
    renderMatchHud();
    const ok = $('m-ok');
    ok.textContent = player.timeline.verified ? '✓ 哈希校验通过' : `✗ ${player.timeline.reason}`;
    ok.classList.toggle('bad', !player.timeline.verified);
    liveCanvas.style.opacity = 1;
    liveTag.classList.add('on');
    liveOn = true;
  } catch { setTimeout(nextMatch, 4000); }
}
function tickReplay(dt) {
  if (!player) return;
  if (!player.done) {
    acc += dt * RULES.tps;
    let steps = 0;
    while (acc >= 1 && !player.done && steps++ < 8) {
      stage.snapshot(player.state);
      const evs = player.advance();
      stage.onTick(player.state, evs);
      for (const e of evs) if (e.type === 'kill') pushFeed(e);
      acc -= 1;
    }
    if (steps) renderMatchScore();
  } else if ((hold += dt) > 2.5) { player = null; nextMatch(); }
}
let liveRes = 1, liveSkip = 0, liveDt = 0;
const RES_STEPS = [0.25, 0.35, 0.5, 0.7, 1];
function drawLive(dt) {
  if (!liveOn || !player) return;
  liveDt += dt;
  // 卡片平躺或者在画面外时不画（只推进时间）
  if (hinge[MAZE] > 1.4) return;
  const c = imgCenter(MAZE), q = toCam(c.x, c.y, c.z);
  if (q[2] > -NEAR) return;
  const s = P / -q[2]; // 画面框在屏幕上的缩放（推到底时 = 1）
  const [sx, sy] = toScreen(q);
  if (sx < -W * s * 0.6 || sx > W + W * s * 0.6 || sy < -H * s * 0.8 || sy > H + H * s * 0.8) return;
  // 分辨率跟着屏幕上的大小走；软件渲染再除以设备像素比（等于按 1 倍像素画）
  const want = Math.min(1, s * 1.1) / (LITE ? (window.devicePixelRatio || 1) : 1);
  const res = RES_STEPS.find((r) => r >= want) || 1;
  if (res !== liveRes) {
    liveRes = res;
    stage.padPx = 30 * res; stage.topPx = (W < 520 ? 120 : 84) * res;
  }
  // 离得远的时候 30 帧就够
  if (s < 0.6 && (liveSkip ^= 1)) return;
  stage.draw(player.state, Math.min(1, acc), liveDt);
  liveDt = 0;
}
function renderMatchHud() {
  const names = match.seats.map((s) => s.name);
  $('m-title').textContent = `${names.join(' vs ')}`;
  $('m-top').innerHTML = `<span class="seat"><i style="background:${SEAT_COLORS[0]}"></i>${escapeHtml(names[0])}</span><span class="score" id="m-score">0 : 0</span><span class="seat">${escapeHtml(names[1])}<i style="background:${SEAT_COLORS[1]}"></i></span><span class="rd" id="m-rd"></span>`;
  $('m-feed').innerHTML = '';
  renderMatchScore();
}
function renderMatchScore() {
  const st = player.state;
  const sc = $('m-score'), rd = $('m-rd');
  if (sc) sc.textContent = st.scores.join(' : ');
  if (rd) rd.textContent = `ROUND ${st.round} / ${match.roundResults ? match.roundResults.length : '—'}`;
}
function pushFeed(e) {
  const names = match.seats.map((s) => s.name);
  const li = document.createElement('li');
  li.style.setProperty('--c', SEAT_COLORS[e.killer] || '#fff');
  const self = e.killer === e.victim;
  li.innerHTML = self
    ? `${escapeHtml(names[e.victim])} 被自己的子弹击中${e.bounces ? ` <span class="bn">⟲${e.bounces}</span>` : ''}`
    : `${escapeHtml(names[e.killer])} 击毁 ${escapeHtml(names[e.victim])}${e.bounces ? ` <span class="bn">反弹 ×${e.bounces}</span>` : ''}`;
  const feed = $('m-feed');
  feed.prepend(li);
  while (feed.children.length > 4) feed.lastElementChild.remove();
  setTimeout(() => li.remove(), 7000);
}

// ================================================================= 主题
const themeBtn = $('theme');
const themeLabel = () => { themeBtn.lastElementChild.textContent = html.dataset.theme === 'ink' ? '墨色' : '纸面'; };
themeBtn.setAttribute('aria-label', '切换纸面与墨色主题');
themeBtn.addEventListener('click', () => {
  const next = html.dataset.theme === 'ink' ? 'paper' : 'ink';
  html.dataset.theme = next;
  html.style.colorScheme = next === 'ink' ? 'dark' : 'light';
  try { localStorage.setItem('aob-theme', next); } catch { /* 隐私模式 */ }
  themeLabel(); readColors();
});
themeLabel();

// ================================================================= 加载线 → 地平线
// 遮罩里的进度条走满后不是滑开，而是拉成横贯屏幕的一根线，落在屏幕正中——
// 开场镜头的地平线就在那里。遮罩底色淡掉，线留下，镜头从线上升起。
if (window.ArenaEntry) {
  window.ArenaEntry.reveal = async (cover, {reduced: rm}) => {
    if (FIXED !== null || rm) { introStart = -1e9; return; }
    const trackEl = cover.querySelector('.entry-track');
    const rest = [...cover.querySelectorAll('.entry-brand, .entry-meta, .entry-steps')];
    const wait = (a, ms) => Promise.race([a.finished, new Promise((r) => setTimeout(r, ms + 150))]);
    const fades = rest.map((el) => el.animate([{opacity: 1}, {opacity: 0}], {duration: 260, fill: 'forwards', easing: 'ease-out'}));
    if (trackEl) {
      const r = trackEl.getBoundingClientRect();
      trackEl.style.background = 'transparent';
      const ink = getComputedStyle(cover).color;
      const fill = trackEl.firstElementChild;
      if (fill) { fill.style.background = ink; fill.style.transform = 'scaleX(1)'; }
      const dx = -r.left + (W - r.width) / 2 * 0, dy = H / 2 - (r.top + r.height / 2);
      const sx = W / r.width, sy = 2 / r.height;
      trackEl.style.transformOrigin = '0 50%';
      const move = trackEl.animate([
        {transform: 'none'},
        {transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})`},
      ], {duration: 720, delay: 120, fill: 'forwards', easing: 'cubic-bezier(.7,0,.2,1)'});
      await wait(move, 840);
    }
    await Promise.all(fades.map((a) => wait(a, 260)));
    introStart = performance.now();
    dirty = true;
    const bg = cover.animate([{backgroundColor: getComputedStyle(cover).backgroundColor}, {backgroundColor: 'transparent'}], {duration: 380, fill: 'forwards', easing: 'ease-out'});
    await wait(bg, 380);
    if (trackEl) await wait(trackEl.animate([{opacity: 1}, {opacity: 0}], {duration: 240, fill: 'forwards'}), 240);
  };
}

// ================================================================= 启动
readColors();
layout();
if (!window.ArenaEntry && introStart === null) introStart = performance.now();
// ?p= 钉住进度时不动滚动条（无头截图总是从文档顶部截）；加 &scroll=1 则同时滚到对应位置。
if (FIXED !== null && params.has('scroll')) {
  requestAnimationFrame(() => { const max = track.offsetHeight - H; window.scrollTo(0, FIXED * max); });
}
requestAnimationFrame(frame);

getJson('/api/games').then((data) => {
  for (const g of data.games || []) {
    const e = $(`st-${g.id}-e`), m = $(`st-${g.id}-m`);
    if (e) e.textContent = g.entrants ?? '—';
    if (m) m.textContent = g.matches ?? '—';
  }
}).catch(() => {});
getJson('/api/maze/duel/state').then((d) => { standings = (d.standings || []).filter((s) => s.played > 0); assignBoard(); }).catch(() => {});
startLive();

window.ArenaEntry?.ready(root);
