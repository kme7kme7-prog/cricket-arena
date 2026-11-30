// 擂台机 · 第一屏。
//
// 一张厚卡片：左边是标题、乱码打字机和真实统计，右边嵌着一块粒子屏。
// 粒子平时是纯装饰形态，跟着语录换；说到子弹、回放的那几句，聚成一回合真实对局的
// 时空弹道图（水平面是场地，纵轴是时间），角落标明取自哪一局。指针停在「开始」上时聚成站名。
//
// 数据全是真的：统计来自 /api/games，弹道来自 /api/maze/replay，在浏览器里用服务器同一份引擎重算。
// 拿不到就显示「—」或者不出弹道图，不编。

import {Particles, detectTier} from '/machine/particles.js';
import {DECOR, spacetime, text as textShape} from '/machine/shapes.js';
import {Typer, QUOTES} from '/machine/typer.js';

window.ArenaEntry?.step('js');

const html = document.documentElement;
const params = new URLSearchParams(location.search);
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
const tier = params.get('tier') || detectTier();
const $ = (id) => document.getElementById(id);
const pad = (n, w = 2) => String(n).padStart(w, '0');
const getJson = (url) => fetch(url, {headers: {accept: 'application/json'}}).then((r) => (r.ok ? r.json() : Promise.reject(new Error(r.status))));
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));

// ================================================================= DOM
const root = $('machine');
root.innerHTML = `
<div class="mx">
  <header class="mx-bar">
    <a class="mx-brand" href="/" aria-label="蛐蛐场首页"><span class="mx-mark" aria-hidden="true">≡</span><span>ARENA OF <b>BIAS</b></span><small>蛐蛐场</small></a>
    <nav aria-label="游戏"><a href="/generals/">将军棋</a><a href="/tanks/">坦克大战</a><a href="/maze/">迷宫坦克</a><a href="/portal.html">旧版首页</a></nav>
    <button type="button" class="mx-theme" id="theme"><i aria-hidden="true"></i><span></span></button>
  </header>

  <main class="mx-stage">
    <div class="mx-slab" id="slab">
      <div class="mx-stack" aria-hidden="true"></div>
      <article class="mx-card" aria-labelledby="mx-title">
        <div class="mx-head">
          <span>FILE / 000</span><b>蛐蛐场</b><span class="hide-s">ARENA OF BIAS · AI 擂台</span>
          <span class="sp on" id="sys">系统在线</span><span class="hide-s" id="clock">--:--:--</span>
        </div>
        <div class="mx-body">
          <section class="mx-left">
            <p class="mx-kicker"><i aria-hidden="true"></i>AI ALGORITHMS / LIVE ARENA</p>
            <h1 class="mx-title" id="mx-title">谁更强，<br>打一场<span>看。</span></h1>
            <p class="mx-sub">同一份规则，不同模型各写一个 bot，自动对局。不比跑分，比打架。</p>

            <div class="mx-log">
              <div class="mx-log-head"><span>SYS.LOG</span><b id="log-no">#00</b><span class="sp" id="log-t">--:--:--</span></div>
              <div class="mx-typer" id="typer"></div>
            </div>

            <dl class="mx-stats">
              <div><dt>个游戏</dt><dd id="st-g">—</dd></div>
              <div><dt>份参赛 bot</dt><dd id="st-e">—</dd></div>
              <div><dt>场已记录对局</dt><dd id="st-m">—</dd></div>
            </dl>

            <div class="mx-actions">
              <button type="button" class="mx-start" id="start"><b>开始</b><small>按 <kbd>ENTER</kbd></small></button>
              <a class="mx-alt" href="/maze/">直接看迷宫坦克 →</a>
            </div>
          </section>

          <figure class="mx-screen" aria-label="粒子屏">
            <div class="mx-glass" id="glass"><canvas id="cloud" aria-hidden="true"></canvas></div>
            <div class="mx-hud" aria-hidden="true">
              <i class="cn a"></i><i class="cn b"></i><i class="cn c"></i><i class="cn d"></i>
              <div class="tl"><span id="fig-no">FIG.01</span> · <span id="fig-en">TORUS KNOT</span><b id="fig-name">环面结</b></div>
              <div class="tr" id="perf">—</div>
              <div class="bl" id="cap"></div>
              <div class="br">指针划过，推开粒子</div>
            </div>
          </figure>
        </div>
        <div class="mx-foot"><span>SERIAL AOB-2026</span><span class="rule" aria-hidden="true"></span><span id="foot-r">三个游戏 · 每一场都能回放</span></div>
      </article>
    </div>
  </main>
</div>`;

// ================================================================= 主题
const themeBtn = $('theme');
function paintTheme() {
  const ink = html.dataset.theme === 'ink';
  themeBtn.querySelector('span').textContent = ink ? '墨色' : '纸面';
  themeBtn.setAttribute('aria-label', ink ? '切换到纸面主题' : '切换到墨色主题');
}
themeBtn.addEventListener('click', () => {
  const t = html.dataset.theme === 'ink' ? 'paper' : 'ink';
  html.dataset.theme = t;
  html.style.colorScheme = t === 'ink' ? 'dark' : 'light';
  document.querySelector('meta[name="theme-color"]').content = t === 'ink' ? '#191918' : '#dfe3dd';
  try { localStorage.setItem('aob-theme', t); } catch {}
  paintTheme();
  readColors();
});
paintTheme();

// ================================================================= 时钟（真实本地时间）
const clockEl = $('clock'), logT = $('log-t');
const now = () => { const d = new Date(); return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`; };
setInterval(() => { clockEl.textContent = now(); }, 1000);
clockEl.textContent = now();

// ================================================================= 粒子屏
let cloud = null;
const hex = (v) => {
  const m = /^#?([0-9a-f]{6})$/i.exec(v.trim());
  if (!m) return [0.5, 0.5, 0.5];
  const n = parseInt(m[1], 16);
  return [(n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255];
};
function readColors() {
  if (!cloud) return;
  const cs = getComputedStyle(html);
  cloud.setColors({bg: hex(cs.getPropertyValue('--inset')), base: hex(cs.getPropertyValue('--on-inset-muted')), accent: hex(cs.getPropertyValue('--acid'))});
}
const perfEl = $('perf');
const tierName = {full: 'WEBGL', lite: 'WEBGL · LITE'};
try {
  if (tier === 'none') throw new Error('no webgl');
  cloud = new Particles($('cloud'), {tier, onStats: ({fps, count}) => {
    perfEl.innerHTML = `${count.toLocaleString('en-US')} PTS · <em>${fps}</em> FPS<br>${tierName[tier] || tier}`;
  }});
  readColors();
} catch {
  cloud = null;
  $('glass').insertAdjacentHTML('beforeend', '<div class="mx-nogl">此设备不支持 WEBGL · 粒子屏关闭</div>');
}

const shapes = new Map();
const shapeOf = (d) => { if (!shapes.has(d.id)) shapes.set(d.id, d.make(cloud.N)); return shapes.get(d.id); };
let decor = 0, current = null, hovering = false, replay = null, beforeName = 'decor';
const figNo = $('fig-no'), figEn = $('fig-en'), figName = $('fig-name'), cap = $('cap');
function label(no, en, name) { figNo.textContent = `FIG.${no}`; figEn.textContent = en; figName.textContent = name; }
function show(kind, {instant = false} = {}) {
  if (!cloud) return;
  current = kind;
  let target, cam, spin = 0.09;
  if (kind === 'replay' && replay) {
    target = replay.shape; cam = {dist: 5.4, pitch: 0.36}; spin = 0.06;
    label('RX', 'SPACETIME', '时空弹道图');
    cap.innerHTML = `<small>实录 · 迷宫坦克</small>${esc(replay.caption)}`;
    cap.classList.add('on');
  } else if (kind === 'name') {
    target = nameShape; cam = {dist: 4.2, pitch: 0.06}; spin = 0;
    label('00', 'ARENA OF BIAS', '蛐蛐场');
    cap.classList.remove('on');
  } else {
    const d = DECOR[decor];
    target = shapeOf(d); cam = {dist: d.dist, pitch: d.pitch};
    label(d.no, d.en, d.name);
    cap.classList.remove('on');
  }
  cloud.spin = reduced ? 0 : spin;
  cloud.noiseTo = kind === 'name' ? 0.006 : kind === 'replay' ? 0.014 : 0.035;
  // 站名朝正面摆：把当前转角收回到最近的整圈
  if (kind === 'name') cloud.cam.yaw = Math.round(cloud.cam.yaw / (Math.PI * 2)) * Math.PI * 2;
  if (instant) cloud.place(target, cam); else cloud.morph(target, {cam, dur: kind === 'name' ? 1.6 : 2.8});
}

let nameShape = null;
if (cloud) {
  show('decor', {instant: true});
  if (!reduced) cloud.start();
  // 站名形态要等 MiSans 的那几个字加载好再画
  const fontReady = document.fonts?.load ? document.fonts.load("400 230px MiSans", '蛐蛐场').catch(() => {}) : Promise.resolve();
  fontReady.then(() => { nameShape = textShape(cloud.N, '蛐蛐场'); });
}

// ================================================================= 打字机 ↔ 粒子
let quoteCount = 0;
const typer = new Typer($('typer'), QUOTES, {reduced, onQuote: (q, i) => {
  $('log-no').textContent = `#${pad(i + 1)}`;
  logT.textContent = now();
  if (quoteCount++ === 0 || !cloud || hovering) return;
  if (q.shape === 'replay' && replay) { show('replay'); return; }
  decor = (decor + 1) % DECOR.length;
  show('decor');
}});
typer.start();

// ================================================================= 开始键
const startBtn = $('start');
startBtn.addEventListener('pointerenter', () => { if (!nameShape || reduced) return; hovering = true; if (current !== 'name') beforeName = current; show('name'); });
startBtn.addEventListener('pointerleave', () => { if (!hovering) return; hovering = false; show(beforeName); });
startBtn.addEventListener('click', () => enter());
addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' || e.target.closest?.('a, button, input, textarea')) return;
  startBtn.classList.add('is-down');
  setTimeout(() => startBtn.classList.remove('is-down'), 140);
  enter();
});
function enter() {
  // 第二阶段：卡片展开成擂台机。这里先让粒子散开示意。
  if (cloud) cloud.morph(cloud.to, {dur: 1.4, scatter: 1.2});
}

// ================================================================= 真实统计
getJson('/api/games').then((data) => {
  const games = data.games || [];
  const sum = (k) => games.reduce((a, g) => a + (Number(g[k]) || 0), 0);
  $('st-g').textContent = games.length || '—';
  $('st-e').textContent = games.length ? sum('entrants') : '—';
  $('st-m').textContent = games.length ? sum('matches').toLocaleString('zh-CN') : '—';
}).catch(() => { $('sys').textContent = '数据离线'; });

// ================================================================= 时空弹道图（真实回放）
async function loadReplay() {
  const list = ((await getJson('/api/maze/duel/matches?limit=24')).matches || []).filter((m) => m.playable);
  if (!list.length) return;
  const fun = (m) => {
    const f = m.seats.map((s) => s.fight || {});
    const sum = (k) => f.reduce((a, x) => a + (x[k] || 0), 0);
    return sum('kills') + 3 * sum('bounceKills') - sum('selfKills');
  };
  const pick = list.sort((a, b) => fun(b) - fun(a))[0];
  const [pl, en, data] = await Promise.all([import('/maze/player.js'), import('/maze-engine/engine/engine.js'), getJson(`/api/maze/replay?id=${encodeURIComponent(pick.id)}`)]);
  await idle();
  const player = new pl.ReplayPlayer(data.replay);
  if (!player.timeline.verified) return; // 校验不过的回放不拿来画
  // 挑一回合：击杀多、反弹击杀加倍，长度适中
  const tl = player.timeline;
  let best = null, bestScore = -1;
  for (const r of tl.rounds) {
    const len = r.end - r.start;
    if (len < 200) continue;
    const ks = tl.kills.filter((k) => k.tick > r.start && k.tick <= r.end);
    const sc = ks.reduce((a, k) => a + 1 + 2 * Math.min(3, k.bounces), 0) + Math.min(len, 3000) / 1500;
    if (sc > bestScore) { bestScore = sc; best = r; }
  }
  if (!best) return;
  await idle();
  player.seek(best.start);
  const st0 = player.state, m = st0.maze;
  const s = {walls: m.walls.map((w) => [w[0], w[1], w[2], w[3]]), tanks: [], shots: [], bounce: [], kills: [], W: m.cols * m.cell, H: m.rows * m.cell, T: best.end - best.start};
  const wb = new Map();
  const end = Math.min(best.end, best.start + 4000);
  for (let t = best.start; t < end && !player.done; t++) {
    const st = player.state, rt = t - best.start;
    for (const sh of st.shots) {
      s.shots.push(sh.x, sh.y, rt);
      const prev = wb.get(sh.id) ?? 0;
      if (sh.wb > prev) s.bounce.push(sh.x, sh.y, rt);
      wb.set(sh.id, sh.wb);
    }
    if (rt % 2 === 0) for (const tk of st.tanks) if (tk.alive) s.tanks.push(tk.x, tk.y, rt);
    for (const e of player.advance()) if (e.type === 'kill') { const v = player.state.tanks[e.victim]; if (v) s.kills.push(v.x, v.y, rt); }
  }
  s.T = end - best.start;
  if (!s.shots.length) return;
  const names = data.match.seats.map((x) => x.name);
  const secs = Math.round(s.T / en.RULES.tps);
  const roundIdx = tl.rounds.indexOf(best) + 1;
  replay = {
    shape: spacetime(cloud.N, s),
    caption: `${names.join(' vs ')} · 第 ${roundIdx} 回合 · ${secs} 秒。水平面是场地，向上是时间；亮点是反弹和击杀。`,
  };
}
const idle = () => new Promise((r) => (window.requestIdleCallback ? requestIdleCallback(() => r(), {timeout: 800}) : setTimeout(r, 30)));
if (cloud) setTimeout(() => loadReplay().catch(() => {}), 1200);

// 调试：?shape=replay|name|knot|orb|wave|galaxy 钉住某个形态
if (cloud && params.has('shape')) {
  const want = params.get('shape');
  const idx = DECOR.findIndex((d) => d.id === want);
  if (idx >= 0) { decor = idx; show('decor', {instant: true}); }
  const wait = setInterval(() => {
    if (want === 'replay' && replay) { clearInterval(wait); show('replay', {instant: true}); hovering = true; }
    if (want === 'name' && nameShape) { clearInterval(wait); show('name', {instant: true}); hovering = true; }
  }, 200);
  if (idx >= 0) hovering = true;
}

window.ArenaEntry?.ready(root);
