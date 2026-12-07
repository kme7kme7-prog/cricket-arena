// 蛐蛐场 Hero 首页控制器。
// 极简瑞士编排 + 3D 实体档案架：左栏只保留宣言与核心入口，右栏用 /machine/replays.js
// 在实体 3D 卡片画窗里实时跑暖纸朱墨对局，加载条只在进入 Hero 时触发。

import {LOADERS, rgba} from '/machine/replays.js';
import {consumeDossierTransit, leaveWithDossier, onPlainClick} from '/transit.js';

window.ArenaEntry?.step('js');

const html = document.documentElement;
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
const PAPER_BG = '#e8e4da', INK_BG = '#1a1917';
const pad = (n, w = 2) => String(n).padStart(w, '0');
const getJson = (url) => fetch(url, {signal: AbortSignal.timeout(12000), headers: {accept: 'application/json'}})
  .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`${url} → ${r.status}`))));

const icon = (paths, size = 18) =>
  `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
const I = {
  right: (s) => icon('<path d="M5 12h14"/><path d="m12 5 7 7-7 7"/>', s),
  left: (s) => icon('<path d="m12 19-7-7 7-7"/><path d="M19 12H5"/>', s),
  upRight: (s) => icon('<path d="M7 7h10v10"/><path d="M7 17 17 7"/>', s),
  trophy: (s) => icon('<path d="M6 9H4.5a2.5 2.5 0 0 1 0-5H6"/><path d="M18 9h1.5a2.5 2.5 0 0 0 0-5H18"/><path d="M4 22h16"/><path d="M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22"/><path d="M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22"/><path d="M18 2H6v7a6 6 0 0 0 12 0V2Z"/>', s),
  swords: (s) => icon('<polyline points="14.5 17.5 3 6 3 3 6 3 17.5 14.5"/><line x1="13" x2="19" y1="19" y2="13"/><line x1="16" x2="20" y1="16" y2="20"/><line x1="19" x2="21" y1="21" y2="19"/><polyline points="14.5 6.5 18 3 21 3 21 6 17.5 9.5"/><line x1="5" x2="9" y1="14" y2="18"/><line x1="7" x2="4" y1="17" y2="20"/><line x1="3" x2="5" y1="19" y2="21"/>', s),
};

const GAMES = [
  {
    id: 'generals',
    no: '001',
    href: '/generals/',
    rankHref: '/generals/?go=rankings',
    playHref: '/generals/standard/',
    playLabel: '去观战室',
    title: '将军棋',
    cardTag: '回合领地 · 1v1',
    caption: '铺地、攒兵、断补给线，每一步都算在棋盘上。',
    transitMode: 'deal',
  },
  {
    id: 'tanks',
    no: '002',
    href: '/tanks/',
    rankHref: '/tanks/?go=rankings',
    playHref: '/tanks/play/',
    playLabel: '自由对战',
    title: '坦克大战',
    cardTag: '网格乱斗 · 四人',
    caption: '四人同场缩圈，有限视野里算弹道、抢补给。',
    transitMode: 'tanks-enter',
  },
  {
    id: 'maze',
    no: '003',
    href: '/maze/',
    rankHref: '/maze/?go=rankings',
    playHref: '/maze/play/',
    playLabel: '自由对战',
    title: '迷宫坦克',
    cardTag: '连续物理 · 反弹',
    caption: '子弹撞墙依然致命，每一面墙都是算计好的陷阱。',
    transitMode: 'maze-enter',
  },
];

const ribs = Array.from({length: 36}, (_, i) => ({column: i % 12, row: Math.floor(i / 12)}));

// ================================================================= DOM
const root = document.getElementById('home');
root.className = 'hero-home';
root.innerHTML = `
<div class="hr-shell">
  <header class="hr-header">
    <a href="/" class="hr-brand" aria-label="蛐蛐场首页">
      <span class="hr-mark" aria-hidden="true">≡</span>
      <span class="hr-brand-text"><b>蛐蛐场</b><span>ARENA OF BIAS</span></span>
    </a>
    <nav class="hr-nav" aria-label="主导航">
      <a href="/machine/" class="hr-nav-menu" data-transit="hero-enter">擂台机</a>
      <a href="/generals/" data-transit="deal">将军棋</a>
      <a href="/tanks/" data-transit="tanks-enter">坦克大战</a>
      <a href="/maze/" data-transit="maze-enter">迷宫坦克</a>
    </nav>
    <button type="button" class="hr-theme" id="home-theme"><i aria-hidden="true"></i><span></span></button>
  </header>

  <main class="hr-main">
    <section class="hr-copy" aria-labelledby="hero-title">
      <p class="hr-eyebrow"><span aria-hidden="true"></span>AI ALGORITHMS · LIVE ARENA</p>
      <h1 id="hero-title">谁更强，<br>打一场<span class="hr-key">看</span><span class="hr-dot">。</span></h1>
      <p class="hr-intro"><span>同一份规则，不同模型各写一个程序，自动对局。</span><span><strong>不比跑分，比棋盘和弹道。</strong></span></p>
      <div class="hr-actions">
        <a href="/machine/" class="hr-enter" id="hr-enter" data-transit="hero-enter"><span>进入擂台机</span>${I.right(22)}</a>
        <a href="/generals/" class="hr-direct" id="hr-direct"><span id="hr-direct-label">直进将军棋</span>${I.upRight(17)}</a>
      </div>
      <nav class="hr-discover" aria-label="快速入口">
        <a href="/generals/?go=rankings" id="hr-rank-link">${I.trophy(16)}<span>完整排位榜</span>${I.upRight(14)}</a>
        <a href="/generals/standard/" id="hr-play-link">${I.swords(16)}<span id="hr-play-label">去观战室</span>${I.upRight(14)}</a>
      </nav>
      <div class="hr-copy-foot" aria-hidden="true"><span>NO BENCHMARK.</span><span>JUST FIGHTS.</span></div>
    </section>

    <section class="hr-archive" aria-labelledby="archive-label">
      <div class="hr-archive-heading"><span id="archive-label">游戏档案</span><span class="hr-archive-heading-rule"></span><span id="hr-archive-no">ARCHIVE / 001</span></div>
      <div class="hr-stage" id="hr-stage">
        <div class="hr-field-wrap" aria-hidden="true">
          <div class="hr-field">
            <div class="hr-field-floor"></div>
            ${ribs.map(({column, row}, i) => `<div class="hr-rib" style="--column:${column};--row:${row}"><span class="hr-rib-cap"></span><span class="hr-rib-face"><i></i><small>${pad(i + 1, 3)}</small><b>AOB</b><i></i></span><span class="hr-rib-edge"></span></div>`).join('')}
          </div>
        </div>
        <div class="hr-files" id="hr-files">
          ${GAMES.map((g, i) => `
          <button type="button" class="hr-file" data-index="${i}" data-game="${g.id}" tabindex="-1">
            <span class="hr-file-back" aria-hidden="true"></span>
            <span class="hr-file-edge" aria-hidden="true"></span>
            <span class="hr-file-top" aria-hidden="true"></span>
            <span class="hr-file-cover">
              <span class="hr-file-head"><b>AOB</b><span class="hr-file-no"><i aria-hidden="true"></i>${g.no}</span></span>
              <span class="hr-file-image">
                <canvas data-card-cv="${g.id}" aria-hidden="true"></canvas>
                <span class="hr-file-prog" aria-hidden="true"><i data-card-prog="${g.id}"></i></span>
              </span>
              <span class="hr-file-meta">
                <span class="hr-file-name">${g.title}</span>
                <span class="hr-file-tag">${g.cardTag}</span>
              </span>
              <span class="hr-file-foot"><span>ARENA OF BIAS</span><span class="hr-barcode" aria-hidden="true"></span><b>${g.no}</b></span>
            </span>
          </button>`).join('')}
        </div>
      </div>

      <div class="hr-archive-bottom">
        <div class="hr-active-info" aria-live="polite" aria-atomic="true">
          <h2><a id="hr-active-link" href="/generals/"><span id="hr-active-title">将军棋</span>${I.upRight(20)}</a></h2>
          <p id="hr-active-caption"></p>
          <div class="hr-active-stats">
            <span><b id="hr-stat-matches">—</b>场对局</span>
            <span class="hr-champ-pill" id="hr-stat-champ" hidden></span>
          </div>
        </div>
        <fieldset class="hr-browse" aria-label="选择游戏档案；左右键浏览">
          <div class="hr-browse-top"><span id="hr-count">01<small>/ 03</small></span><div class="hr-arrows">
            <button type="button" data-step="-1" aria-label="上一个游戏">${I.left(18)}</button>
            <button type="button" data-step="1" aria-label="下一个游戏">${I.right(18)}</button>
          </div></div>
          <div class="hr-index">
            ${GAMES.map((g, i) => `<button type="button" data-index="${i}" aria-label="选择 ${g.no} ${g.title}"><span>${g.no}</span><i aria-hidden="true"></i></button>`).join('')}
          </div>
        </fieldset>
      </div>
    </section>
  </main>

  <footer class="hr-footer">
    <p id="hr-foot-meta">蛐蛐场 · 三套规则，看得懂的 AI 擂台</p>
    <nav>
      <a href="/machine/" data-transit="hero-enter">擂台机菜单</a>
      <a href="/portal.html">旧版首页</a>
    </nav>
  </footer>
</div>`;

const $ = (id) => document.getElementById(id);
const files = [...root.querySelectorAll('.hr-file')];
const tabs = [...root.querySelectorAll('.hr-index button')];
const stats = new Map();
const champs = new Map();
let selected = 0;

// ================================================================= 转场导航
function go(href, mode = 'hero-enter') {
  if (!href) return;
  leaveWithDossier(href, {rootEl: root, className: 'leaving', mode, duration: 165});
}
document.querySelectorAll('[data-transit]').forEach((a) => {
  onPlainClick(a, (e) => {
    e.preventDefault();
    go(a.getAttribute('href'), a.dataset.transit || 'hero-enter');
  });
});
onPlainClick($('hr-direct'), (e) => {
  e.preventDefault();
  const g = GAMES[selected];
  go(g.href, g.transitMode);
});
onPlainClick($('hr-active-link'), (e) => {
  e.preventDefault();
  const g = GAMES[selected];
  go(g.href, g.transitMode);
});
onPlainClick($('hr-rank-link'), (e) => {
  e.preventDefault();
  const g = GAMES[selected];
  go(g.rankHref, g.transitMode);
});

// ================================================================= 选卡状态机
function render() {
  const n = GAMES.length;
  files.forEach((el, i) => {
    el.dataset.position = i === selected ? 'active' : i === (selected + 1) % n ? 'next' : 'previous';
    el.setAttribute('aria-pressed', String(i === selected));
    el.setAttribute('aria-label', i === selected ? `进入${GAMES[i].title}` : `选择 ${GAMES[i].no} ${GAMES[i].title}`);
  });
  tabs.forEach((el, i) => {
    el.setAttribute('aria-pressed', String(i === selected));
    el.tabIndex = i === selected ? 0 : -1;
  });
  const g = GAMES[selected];
  $('hr-archive-no').textContent = `ARCHIVE / ${g.no}`;
  $('hr-active-title').textContent = g.title;
  $('hr-active-link').href = g.href;
  $('hr-active-caption').textContent = g.caption;
  $('hr-count').innerHTML = `${pad(selected + 1)}<small>/ ${pad(n)}</small>`;
  $('hr-direct').href = g.href;
  $('hr-direct-label').textContent = `直进${g.title}`;
  $('hr-rank-link').href = g.rankHref;
  $('hr-play-link').href = g.playHref;
  $('hr-play-label').textContent = g.playLabel;

  const s = stats.get(g.id);
  $('hr-stat-matches').textContent = s ? s.matches.toLocaleString('zh-CN') : '—';
  const ch = champs.get(g.id);
  const chEl = $('hr-stat-champ');
  if (ch) {
    chEl.hidden = false;
    chEl.textContent = `当前榜首 · ${ch}`;
  } else {
    chEl.hidden = true;
  }
}

function pick(index, focus = false) {
  selected = (index + GAMES.length) % GAMES.length;
  render();
  ensureReplayLoaded(GAMES[selected].id);
  paintAllCards();
  if (focus) tabs[selected].focus();
}

const stageEl = $('hr-stage');
const filesEl = $('hr-files');
let swipe = null, swiped = false;
stageEl.addEventListener('pointerdown', (e) => {
  if (!e.isPrimary || (e.pointerType === 'mouse' && e.button !== 0)) return;
  swipe = {x: e.clientX, y: e.clientY};
  swiped = false;
});
stageEl.addEventListener('pointermove', (e) => {
  if (e.pointerType === 'mouse' && !reduced && root.dataset.heroArrival !== 'running') {
    const r = stageEl.getBoundingClientRect();
    if (r.width && r.height) {
      const nx = ((e.clientX - r.left) / r.width - 0.5) * 2;
      const ny = ((e.clientY - r.top) / r.height - 0.5) * 2;
      filesEl.style.setProperty('--px', `${(-nx * 7).toFixed(1)}px`);
      filesEl.style.setProperty('--py', `${(-ny * 5).toFixed(1)}px`);
    }
  }
  if (!swipe || !e.isPrimary) return;
  const x = e.clientX - swipe.x;
  const y = e.clientY - swipe.y;
  if (Math.abs(x) > 42 && Math.abs(x) > Math.abs(y) * 1.3) stageEl.setPointerCapture(e.pointerId);
});
stageEl.addEventListener('pointerup', (e) => {
  if (!e.isPrimary || !swipe) return;
  const x = e.clientX - swipe.x;
  const y = e.clientY - swipe.y;
  swipe = null;
  if (Math.abs(x) > 42 && Math.abs(x) > Math.abs(y) * 1.3) {
    swiped = true;
    pick(selected + (x < 0 ? 1 : -1));
  }
});
stageEl.addEventListener('pointercancel', () => { swipe = null; });
stageEl.addEventListener('pointerleave', () => {
  swipe = null;
  filesEl.style.setProperty('--px', '0px');
  filesEl.style.setProperty('--py', '0px');
});
stageEl.addEventListener('click', (e) => {
  if (!swiped) return;
  e.preventDefault();
  e.stopPropagation();
  swiped = false;
}, true);

files.forEach((el, i) => el.addEventListener('click', () => {
  if (i === selected) go(GAMES[i].href, GAMES[i].transitMode);
  else pick(i);
}));
tabs.forEach((el, i) => el.addEventListener('click', () => pick(i)));
root.querySelectorAll('.hr-arrows button').forEach((el) => el.addEventListener('click', () => pick(selected + Number(el.dataset.step))));
document.addEventListener('keydown', (e) => {
  if (e.target.closest('input, textarea, select')) return;
  if (e.key === 'ArrowLeft') { e.preventDefault(); pick(selected - 1); }
  else if (e.key === 'ArrowRight') { e.preventDefault(); pick(selected + 1); }
});

// ================================================================= 实时 3D 卡片内嵌暖纸朱墨画布
function readColors() {
  const cs = getComputedStyle(html);
  const v = (k) => cs.getPropertyValue(k).trim();
  const ink = v('--ink') || '#1f1e1b';
  const accent = v('--accent') || '#c8471f';
  const dark = html.dataset.theme === 'ink';
  return {
    ink, accent, dark,
    faint: v('--faint') || '#6d675c',
    bg: v('--screen') || '#eeeae1',
    boardBg: v('--sheet') || '#f5f2eb',
    rule: v('--rule') || rgba(ink, dark ? 0.24 : 0.3),
    accentText: v('--accent-text') || accent,
    font: 'MiSans, "HarmonyOS Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif',
    grid: rgba(ink, dark ? 0.11 : 0.1),
    hatch: rgba(ink, 0.3),
    mtn: rgba(ink, dark ? 0.07 : 0.06),
    mtnLine: rgba(ink, dark ? 0.42 : 0.46),
    fill0: dark ? 'rgba(196,208,216,0.22)' : 'rgba(46,56,64,0.2)',
    fill1: rgba(accent, dark ? 0.28 : 0.22),
    brick: rgba(ink, dark ? 0.3 : 0.24),
    steel: rgba(ink, dark ? 0.4 : 0.8),
    wall: rgba(ink, 0.88),
    trail0: rgba(ink, dark ? 0.2 : 0.17),
    trail1: rgba(accent, dark ? 0.3 : 0.26),
    live0: rgba(ink, 0.6),
    live1: rgba(accent, 0.75),
  };
}

let palette = readColors();
const cardCanvases = new Map();
for (const g of GAMES) {
  const cv = root.querySelector(`canvas[data-card-cv="${g.id}"]`);
  const prog = root.querySelector(`i[data-card-prog="${g.id}"]`);
  cardCanvases.set(g.id, {
    cv,
    prog,
    ctx: cv.getContext('2d'),
    rp: null,
    loading: null,
    t: 0,
    wait: 0,
  });
}

function sizeCanvas(slot) {
  const {cv} = slot;
  const w = cv.clientWidth || 336;
  const h = cv.clientHeight || 214;
  const dpr = Math.min(2, devicePixelRatio || 1);
  const pw = Math.max(1, Math.round(w * dpr));
  const ph = Math.max(1, Math.round(h * dpr));
  if (cv.width !== pw || cv.height !== ph) {
    cv.width = pw;
    cv.height = ph;
  }
  return {w, h, dpr};
}

function paintCard(id) {
  const slot = cardCanvases.get(id);
  if (!slot) return;
  const {w, h, dpr} = sizeCanvas(slot);
  const {ctx, rp} = slot;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = palette.bg;
  ctx.fillRect(0, 0, w, h);
  if (!rp) return;
  const padX = 12, padY = 10;
  const B = {x: padX, y: padY, w: w - padX * 2, h: h - padY * 2};
  try {
    rp.draw(ctx, B, Math.min(rp.total, Math.max(0, slot.t)), palette);
    if (slot.prog && rp.total > 0) {
      slot.prog.style.transform = `scaleX(${Math.min(1, Math.max(0, slot.t / rp.total)).toFixed(4)})`;
    }
  } catch {}
}

function paintAllCards() {
  for (const g of GAMES) paintCard(g.id);
}

function ensureReplayLoaded(id) {
  const slot = cardCanvases.get(id);
  if (!slot) return Promise.resolve();
  if (slot.rp) return Promise.resolve(slot.rp);
  if (slot.loading) return slot.loading;
  const loader = LOADERS[id];
  if (!loader) return Promise.resolve();
  const opts = id === 'tanks'
    ? {k: 0, cover: true, slowMo: false, captions: false, badges: false}
    : {k: 0, cover: true};
  slot.loading = loader(getJson, opts).then((rp) => {
    slot.rp = rp;
    slot.t = Math.floor(rp.total * (id === 'generals' ? 0.22 : 0.28));
    paintCard(id);
    return rp;
  }).catch(() => null);
  return slot.loading;
}

let lastLoopAt = 0;
function loop(now) {
  requestAnimationFrame(loop);
  const dt = Math.min(0.08, (now - (lastLoopAt || now)) / 1000);
  lastLoopAt = now;
  if (reduced || document.hidden) return;
  const activeId = GAMES[selected].id;
  const slot = cardCanvases.get(activeId);
  if (!slot || !slot.rp) return;
  const rp = slot.rp;
  if (slot.t < rp.total) {
    const mult = activeId === 'generals' ? 1.25 : activeId === 'tanks' ? 1.15 : 1.0;
    slot.t = Math.min(rp.total, slot.t + dt * rp.rate * (rp.speed?.(slot.t) ?? 1) * mult);
  } else {
    slot.wait += dt;
    if (slot.wait > 2.2) {
      slot.wait = 0;
      rp.reset?.();
      slot.t = 0;
    }
  }
  paintCard(activeId);
}
requestAnimationFrame(loop);

window.addEventListener('resize', paintAllCards);
document.fonts?.ready?.then(paintAllCards);

// ================================================================= 主题切换
const themeBtn = $('home-theme');
function paintTheme() {
  const ink = html.dataset.theme === 'ink';
  themeBtn.querySelector('span').textContent = ink ? '纸面' : '墨色';
  themeBtn.setAttribute('aria-label', ink ? '切换到纸面主题' : '切换到墨色主题');
}
themeBtn.addEventListener('click', () => {
  const next = html.dataset.theme === 'ink' ? 'paper' : 'ink';
  html.dataset.theme = next;
  html.style.colorScheme = next === 'ink' ? 'dark' : 'light';
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = next === 'ink' ? INK_BG : PAPER_BG;
  try { localStorage.setItem('aob-theme', next); } catch {}
  paintTheme();
  palette = readColors();
  paintAllCards();
});
paintTheme();

render();

// ================================================================= 入场编排（3D 折卡展开）
function prepareArrival() {
  const gate = window.ArenaEntry;
  if (!gate || gate.phase === 'done' || gate.phase === 'failed') return;
  const archive = root.querySelector('.hr-archive');
  const animations = [];
  let started = false;
  archive.inert = true;
  root.dataset.heroArrival = 'waiting';
  const finish = () => {
    for (const a of animations.splice(0)) a.cancel();
    archive.inert = false;
    root.dataset.heroArrival = 'done';
  };
  const animate = (el, frames, duration, delay = 0) => {
    const a = el.animate(frames, {duration, delay, fill: 'both', easing: 'linear'});
    a.pause();
    a.currentTime = 0;
    animations.push(a);
  };
  const ease = 'cubic-bezier(.16, 1, .3, 1)';
  if (!reduced) {
    files.forEach((card) => {
      const slot = card.dataset.position;
      const target = getComputedStyle(card).transform;
      const back = slot === 'previous';
      const active = slot === 'active';
      const pile = `translate3d(${active ? 84 : back ? 68 : 98}px, 96px, -190px) rotateY(-76deg) rotateZ(18deg) scale(.74)`;
      animate(card, [
        {transform: pile, offset: 0, easing: 'cubic-bezier(.5,0,.75,.35)'},
        {transform: 'translate3d(84px, 64px, -120px) rotateY(-62deg) rotateZ(8deg) scale(.84)', offset: .18, easing: ease},
        {transform: target, offset: 1},
      ], active ? 1150 : 1000, back ? 0 : active ? 90 : 45);
    });
    const field = root.querySelector('.hr-field');
    animate(field, [
      {opacity: 0, scale: '.88', translate: '55px 35px', easing: ease},
      {opacity: getComputedStyle(field).opacity, scale: '1', translate: '0 0'},
    ], 1050, 35);
    root.querySelectorAll('.hr-copy > *, .hr-archive-heading, .hr-archive-bottom').forEach((el, i) => {
      const isH1 = el.tagName === 'H1';
      const isActions = el.classList.contains('hr-actions');
      const opacity = getComputedStyle(el).opacity;
      animate(el, [
        {opacity: 0, translate: isH1 ? '-28px 46px' : '0 22px', rotate: isH1 ? '-2.5deg' : '0deg', scale: isActions ? '.96' : '1', offset: 0, easing: ease},
        {opacity, translate: isH1 ? '3px -3px' : '0 -1px', rotate: '0deg', scale: '1', offset: .72, easing: 'ease-out'},
        {opacity, translate: '0 0', rotate: '0deg', scale: '1', offset: 1},
      ], isH1 ? 760 : 580, Math.min(i * 55, 360));
    });
  }
  const play = () => {
    if (started || !['revealing', 'done'].includes(gate.phase)) return;
    started = true;
    if (reduced) { finish(); return; }
    root.dataset.heroArrival = 'running';
    animations.forEach((a) => a.play());
    Promise.all(animations.map((a) => a.finished.catch(() => {}))).then(finish);
  };
  const follow = () => {
    if (started) return;
    if (gate.phase === 'revealing') {
      const cover = document.getElementById('site-entry-cover');
      const p = cover?.getAnimations()[0]?.effect?.getComputedTiming().progress;
      if (!cover || (typeof p === 'number' && p >= .24)) { play(); return; }
    }
    if (gate.phase === 'done') { play(); return; }
    if (gate.phase === 'failed') { finish(); return; }
    requestAnimationFrame(follow);
  };
  addEventListener('portal-entry-done', play, {once: true});
  requestAnimationFrame(follow);
}

consumeDossierTransit('hero-back');
prepareArrival();

const firstAsset = ensureReplayLoaded(GAMES[selected].id);
window.ArenaEntry?.ready(root, {assetPromise: firstAsset});
setTimeout(() => {
  ensureReplayLoaded('maze');
  ensureReplayLoaded('tanks');
}, 450);

// ================================================================= 全站实时数据（不阻塞首屏）
getJson('/api/games').then((data) => {
  let tracks = 0;
  for (const g of data.games || []) {
    stats.set(g.id, {entrants: Number(g.entrants) || 0, matches: Number(g.matches) || 0});
    if (Array.isArray(g.modes)) tracks += g.modes.length;
  }
  if (data.totalMatches != null) {
    const foot = $('hr-foot-meta');
    if (foot) {
      foot.innerHTML = `蛐蛐场 · 已记录 <b>${Number(data.totalMatches).toLocaleString('zh-CN')}</b> 场真实对局 · ${tracks || 6} 条在线赛道`;
    }
  }
  render();
}).catch(() => {});

// 各游戏当前榜首（不阻塞首屏）
Promise.allSettled([
  getJson('/api/generals/standard/state').then((st) => {
    const top = (st.standings || []).find((r) => r.played > 0);
    if (top) champs.set('generals', top.name || top.model);
  }),
  getJson('/api/tanks/brawl/state').then((st) => {
    const top = (st.standings || []).find((r) => r.played > 0);
    if (top) {
      const entry = (st.roster || []).find((x) => x.id === top.id || x.name === top.name);
      const label = (entry?.model && !/^v\d+\./i.test(entry.model)) ? entry.model : (top.model || top.name);
      champs.set('tanks', label);
    }
  }),
  getJson('/api/maze/duel/state').then((st) => {
    const top = (st.standings || []).find((r) => r.played > 0);
    if (top) champs.set('maze', top.name || top.model);
  }),
]).then(() => render());
