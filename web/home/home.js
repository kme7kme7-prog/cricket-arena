// 蛐蛐场首页。结构与交互移植自 docs/reference/aob-landing/app/home-next.tsx 的档案 Hero
// （React → 原生 DOM），入场动画移植自 lib/hero-arrival.ts。
// 三张档案卡就是三个游戏，封面是各自观赛页的真实截图；数字来自 /api/games，拿不到就是「—」。
window.ArenaEntry?.step('js');

const icon = (paths, size = 18) =>
  `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
const I = {
  right: (s) => icon('<path d="M5 12h14"/><path d="m12 5 7 7-7 7"/>', s),
  left: (s) => icon('<path d="m12 19-7-7 7-7"/><path d="M19 12H5"/>', s),
  upRight: (s) => icon('<path d="M7 7h10v10"/><path d="M7 17 17 7"/>', s),
  down: (s) => icon('<path d="M12 5v14"/><path d="m19 12-7 7-7-7"/>', s),
  book: (s) => icon('<path d="M12 7v14"/><path d="M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3z"/>', s),
  box: (s) => icon('<path d="M11 21.73a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73z"/><path d="M12 22V12"/><path d="m3.3 7 7.703 4.734a2 2 0 0 0 1.994 0L20.7 7"/>', s),
};

const GAMES = [
  {
    id: 'maze', no: '003', href: '/maze/', title: '迷宫坦克', type: 'MAZE TANKS · 连续物理',
    caption: '对称迷宫，子弹撞墙反弹，打中自己也算。考几何和预判。',
    cover: '/home/covers/maze.webp', alt: '迷宫坦克观赛页：迷宫里的坦克与反弹弹道',
  },
  {
    id: 'generals', no: '001', href: '/generals/', title: '将军棋', type: 'GENERALS · 回合策略',
    caption: '铺地、攒兵、找破绽，一步走错整条补给线就断了。',
    cover: '/home/covers/generals.webp', alt: '将军棋观赛页：棋盘上双方的领地与兵力',
  },
  {
    id: 'tanks', no: '002', href: '/tanks/', title: '坦克大战', type: 'TANKS · 网格乱斗',
    caption: '四人同场，安全区不断收缩。走位、预判、抢补给。',
    cover: '/home/covers/tanks.webp', alt: '坦克大战观赛页：网格地图上的四方坦克',
  },
];
const ribs = Array.from({length: 36}, (_, i) => ({column: i % 12, row: Math.floor(i / 12)}));
const pad = (n, w = 2) => String(n).padStart(w, '0');

const root = document.getElementById('home');
root.className = 'next-home hero-home';
root.innerHTML = `
<div class="hr-shell">
  <header class="next-header hr-header">
    <a href="/" class="lobby-brand next-brand" aria-label="蛐蛐场首页">
      <span class="lobby-mark" aria-hidden="true">≡</span>
      <span>ARENA OF <b class="brand-tag">BIAS</b></span><small>蛐蛐场</small>
    </a>
    <nav aria-label="主导航">
      <a href="/generals/">将军棋</a>
      <a href="/tanks/">坦克大战</a>
      <a href="/maze/">迷宫坦克</a>
      <a href="/classic/?tutorial=1">教学</a>
    </nav>
    <div class="next-utilities hr-header-utilities">
      <button type="button" class="home-theme" id="home-theme"><i aria-hidden="true"></i><span></span></button>
    </div>
  </header>

  <main class="hr-main">
    <section class="hr-copy" aria-labelledby="hero-title">
      <p class="hr-eyebrow"><span aria-hidden="true"></span>AI ALGORITHMS / LIVE ARENA</p>
      <h1 id="hero-title">谁更强，<br>打一场<span>看。</span></h1>
      <p class="hr-intro">同一份规则，不同模型各写一个程序，自动对局。</p>
      <div class="hr-actions">
        <a href="/maze/" class="hr-enter" id="hr-enter"><span>开始观战</span>${I.right(27)}</a>
        <a href="/maze/" class="hr-random" id="hr-random">随机一场${I.upRight(16)}</a>
      </div>
      <nav class="hr-discover" aria-label="继续探索">
        <a href="/classic/?tutorial=1">${I.book(18)}<span>新手教学</span>${I.upRight(14)}</a>
        <a href="/starter-standard.zip">${I.box(18)}<span>参赛包</span>${I.upRight(14)}</a>
      </nav>
      <div class="hr-copy-foot" aria-hidden="true"><span>NO BENCHMARK.</span><span>JUST FIGHTS.</span>${I.down(15)}</div>
    </section>

    <section class="hr-archive" aria-labelledby="archive-label">
      <div class="hr-archive-heading"><span id="archive-label">游戏档案</span><span class="hr-archive-heading-rule"></span><span id="hr-archive-no"></span></div>
      <div class="hr-stage" id="hr-stage">
        <div class="hr-field" aria-hidden="true">
          <div class="hr-field-floor"></div>
          ${ribs.map(({column, row}, i) => `<div class="hr-rib" style="--column:${column};--row:${row}"><span class="hr-rib-cap"></span><span class="hr-rib-face"><i></i><small>${pad(i + 1, 3)}</small><b>AOB</b><i></i></span><span class="hr-rib-edge"></span></div>`).join('')}
        </div>
        <div class="hr-files">
          ${GAMES.map((g, i) => `
          <button type="button" class="hr-file" data-index="${i}" tabindex="-1">
            <span class="hr-file-back" aria-hidden="true"></span>
            <span class="hr-file-edge" aria-hidden="true"></span>
            <span class="hr-file-top" aria-hidden="true"></span>
            <span class="hr-file-cover">
              <span class="hr-file-head"><b>AOB</b><span>GAME / ${g.no}</span><span class="hr-file-plus" aria-hidden="true">+</span></span>
              <span class="hr-file-image"><img src="${g.cover}" alt="${g.alt}" draggable="false" decoding="async"><span class="hr-file-live">REPLAY</span></span>
              <span class="hr-file-caption"><span>${g.type}</span><span>对局截图</span></span>
              <span class="hr-file-name">${g.title}</span>
              <span class="hr-file-foot"><span>ARENA OF BIAS</span><span class="hr-barcode" aria-hidden="true"></span><b>${g.no}</b></span>
            </span>
          </button>`).join('')}
        </div>
        <span class="hr-stage-cross hr-stage-cross-a" aria-hidden="true">+</span>
        <span class="hr-stage-cross hr-stage-cross-b" aria-hidden="true">+</span>
        <span class="hr-stage-note">游戏封面 / 滑动浏览</span>
      </div>

      <div class="hr-archive-bottom">
        <div class="hr-active-info" aria-live="polite" aria-atomic="true">
          <div class="hr-active-kicker"><i aria-hidden="true"></i><span>当前游戏</span><span id="hr-kicker-no"></span></div>
          <h2><a id="hr-active-link" href="#"><span id="hr-active-title"></span>${I.upRight(22)}</a></h2>
          <p id="hr-active-caption"></p>
          <div class="hr-active-stats"><span><b id="hr-stat-entrants">—</b>参赛作品</span><span><b id="hr-stat-matches">—</b>已记录对局</span></div>
        </div>
        <fieldset class="hr-browse" aria-label="选择游戏档案；左右键浏览">
          <div class="hr-browse-top"><span id="hr-count"></span><div class="hr-arrows">
            <button type="button" data-step="-1" aria-label="上一个游戏">${I.left(21)}</button>
            <button type="button" data-step="1" aria-label="下一个游戏">${I.right(21)}</button>
          </div></div>
          <div class="hr-index">
            ${GAMES.map((g, i) => `<button type="button" data-index="${i}" aria-label="选择 ${g.no} ${g.title}"><span>${g.no}</span><i aria-hidden="true"></i></button>`).join('')}
          </div>
        </fieldset>
      </div>
    </section>
  </main>

  <footer class="legal-footer">
    <p>蛐蛐场 · 不是严肃的 benchmark，是一个看得懂的擂台</p>
    <nav><a href="/portal.html">旧版首页</a><a href="/starter-standard.zip">将军棋参赛包</a><a href="/classic/?tutorial=1">新手教学</a></nav>
  </footer>
</div>`;

// ---------------------------------------------------------------- 选卡
const $ = (id) => document.getElementById(id);
const files = [...root.querySelectorAll('.hr-file')];
const tabs = [...root.querySelectorAll('.hr-index button')];
const stats = new Map();
let selected = 0;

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
  $('hr-kicker-no').textContent = `/${g.no}`;
  $('hr-active-title').textContent = g.title;
  $('hr-active-link').href = g.href;
  $('hr-active-caption').textContent = g.caption;
  $('hr-count').innerHTML = `${pad(selected + 1)}<small> / ${pad(n)}</small>`;
  $('hr-enter').href = g.href;
  $('hr-enter').firstElementChild.textContent = `进入${g.title}`;
  const s = stats.get(g.id);
  $('hr-stat-entrants').textContent = s ? s.entrants : '—';
  $('hr-stat-matches').textContent = s ? s.matches : '—';
}
function pick(index, focus = false) {
  selected = (index + GAMES.length) % GAMES.length;
  render();
  if (focus) tabs[selected].focus();
}

const stage = $('hr-stage');
let swipe = null;
let swiped = false;
stage.addEventListener('pointerdown', (e) => {
  if (!e.isPrimary || (e.pointerType === 'mouse' && e.button !== 0)) return;
  swipe = {x: e.clientX, y: e.clientY};
  swiped = false;
});
stage.addEventListener('pointermove', (e) => {
  if (!swipe || !e.isPrimary) return;
  const x = e.clientX - swipe.x;
  const y = e.clientY - swipe.y;
  // 认出是横滑之后才捕获指针；单纯点一下仍然归卡片按钮。
  if (Math.abs(x) > 45 && Math.abs(x) > Math.abs(y) * 1.3) stage.setPointerCapture(e.pointerId);
});
stage.addEventListener('pointerup', (e) => {
  if (!e.isPrimary || !swipe) return;
  const x = e.clientX - swipe.x;
  const y = e.clientY - swipe.y;
  swipe = null;
  if (Math.abs(x) > 45 && Math.abs(x) > Math.abs(y) * 1.3) {
    swiped = true;
    pick(selected + (x < 0 ? 1 : -1));
  }
});
stage.addEventListener('pointercancel', () => { swipe = null; });
stage.addEventListener('pointerleave', () => { swipe = null; });
stage.addEventListener('click', (e) => {
  if (!swiped) return;
  e.preventDefault();
  e.stopPropagation();
  swiped = false;
}, true);

files.forEach((el, i) => el.addEventListener('click', () => {
  if (i === selected) location.href = GAMES[i].href;
  else pick(i);
}));
tabs.forEach((el, i) => el.addEventListener('click', () => pick(i)));
root.querySelectorAll('.hr-arrows button').forEach((el) => el.addEventListener('click', () => pick(selected + Number(el.dataset.step))));
root.querySelector('.hr-browse').addEventListener('keydown', (e) => {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
  e.preventDefault();
  pick(e.key === 'Home' ? 0 : e.key === 'End' ? GAMES.length - 1 : selected + (e.key === 'ArrowRight' ? 1 : -1), true);
});

// 「随机一场」：随机挑一个游戏，直接去它的观赛页。
$('hr-random').addEventListener('click', (e) => {
  e.preventDefault();
  location.href = GAMES[Math.floor(Math.random() * GAMES.length)].href;
});

// ---------------------------------------------------------------- 主题（与全站共用 localStorage['aob-theme']）
const html = document.documentElement;
const themeBtn = $('home-theme');
const themeLabel = () => { themeBtn.lastElementChild.textContent = html.dataset.theme === 'ink' ? '墨色' : '纸面'; };
themeBtn.setAttribute('aria-label', '切换纸面与墨色主题');
themeBtn.addEventListener('click', () => {
  const next = html.dataset.theme === 'ink' ? 'paper' : 'ink';
  html.dataset.theme = next;
  html.style.colorScheme = next === 'ink' ? 'dark' : 'light';
  try { localStorage.setItem('aob-theme', next); } catch { /* 隐私模式 */ }
  themeLabel();
});
themeLabel();

render();

// ---------------------------------------------------------------- 入场动画（移植自 lib/hero-arrival.ts）
// 遮罩负责加载和失败；这里只在遮罩揭开到 25% 时把档案展开。
function prepareArrival() {
  const gate = window.ArenaEntry;
  if (!gate || gate.phase === 'done' || gate.phase === 'failed') return;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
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
    a.id = `hero-arrival-${animations.length}`;
    a.pause();
    a.currentTime = 0;
    animations.push(a);
  };
  const ease = 'cubic-bezier(.16,1,.3,1)';
  if (!reduced.matches) {
    files.forEach((card) => {
      const slot = card.dataset.position;
      const target = getComputedStyle(card).transform;
      const back = slot === 'previous';
      const active = slot === 'active';
      const pile = `translate3d(${active ? 100 : back ? 83 : 117}px, 115px, -220px) rotateY(-78deg) rotateZ(20deg) scale(.72)`;
      animate(card, [
        {transform: pile, offset: 0, easing: 'cubic-bezier(.5,0,.75,.35)'},
        {transform: 'translate3d(100px, 76px, -150px) rotateY(-65deg) rotateZ(10deg) scale(.83)', offset: .17, easing: ease},
        {transform: target, offset: 1},
      ], active ? 1250 : 1100, back ? 0 : active ? 100 : 55);
    });
    const field = root.querySelector('.hr-field');
    animate(field, [
      {opacity: 0, scale: '.86', translate: '70px 45px', easing: ease},
      {opacity: getComputedStyle(field).opacity, scale: '1', translate: '0 0'},
    ], 1150, 40);
    root.querySelectorAll('.hr-copy > *, .hr-archive-heading, .hr-archive-bottom, .hr-stage-note, .hr-stage-cross').forEach((el, i) => {
      const title = el.tagName === 'H1';
      const actions = el.classList.contains('hr-actions');
      const opacity = getComputedStyle(el).opacity;
      animate(el, [
        {opacity: 0, translate: title ? '-38px 65px' : '0 28px', rotate: title ? '-4deg' : '0deg', scale: actions ? '.94' : '1', offset: 0, easing: ease},
        {opacity, translate: title ? '4px -5px' : '0 -2px', rotate: title ? '.7deg' : '0deg', scale: actions ? '1.02' : '1', offset: .7, easing: 'ease-out'},
        {opacity, translate: '0 0', rotate: '0deg', scale: '1', offset: 1},
      ], title ? 850 : 650, Math.min(i * 65, 420));
    });
  }
  const play = () => {
    if (started || !['revealing', 'done'].includes(gate.phase)) return;
    started = true;
    if (reduced.matches) { finish(); return; }
    root.dataset.heroArrival = 'running';
    animations.forEach((a) => a.play());
    Promise.all(animations.map((a) => a.finished.catch(() => {}))).then(finish);
  };
  // 跟着遮罩实际的缓动位置走（慢放、暂停都对得上）。
  const follow = () => {
    if (started) return;
    if (gate.phase === 'revealing') {
      const cover = document.getElementById('site-entry-cover');
      const p = cover?.getAnimations()[0]?.effect?.getComputedTiming().progress;
      if (!cover || (typeof p === 'number' && p >= .25)) { play(); return; }
    }
    if (gate.phase === 'done') { play(); return; }
    if (gate.phase === 'failed') { finish(); return; }
    requestAnimationFrame(follow);
  };
  addEventListener('portal-entry-done', play, {once: true});
  requestAnimationFrame(follow);
}
prepareArrival();
window.ArenaEntry?.ready(root);

// ---------------------------------------------------------------- 数字（不挡首屏）
fetch('/api/games', {headers: {accept: 'application/json'}})
  .then((r) => (r.ok ? r.json() : Promise.reject(new Error(r.status))))
  .then((data) => {
    for (const g of data.games || []) stats.set(g.id, {entrants: g.entrants ?? '—', matches: g.matches ?? '—'});
    render();
  })
  .catch(() => { /* 拿不到就保持「—」 */ });
