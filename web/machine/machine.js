// 擂台机 · 首页第一屏。
//
// 一张卡片：左边是标题、将军棋 1v1 胜率前三和两个总数，右边的方框里自动播一场真实对局的回放。
// 卡片背后叠着三页纸，露出来的纸签是三个游戏，点哪个，右边就换成哪个游戏的回放。
//
// 数据全是真的：胜率和将军棋的对局来自 /api/state，总数来自 /api/games，坦克大战和迷宫坦克的
// 回放来自各自的回放端点（见 replays.js）。拿不到就显示「—」或如实说取不到，不编。

import {LOADERS, ReplayStage, rgba} from '/machine/replays.js';
import {QUOTES} from '/machine/typer.js';

window.ArenaEntry?.step('js');

const html = document.documentElement;
const params = new URLSearchParams(location.search);
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
const $ = (id) => document.getElementById(id);
const getJson = (url) => fetch(url, {headers: {accept: 'application/json'}}).then((r) => (r.ok ? r.json() : Promise.reject(new Error(`${url} → ${r.status}`))));
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));

// 读图提示里的小记号，和画布上画的是同一个形状
const ICON = {
  crown: '<svg viewBox="0 0 12 9" aria-hidden="true"><path d="M0 9V1.2l3 3.3L6 0l3 4.5 3-3.3V9z" fill="currentColor"/></svg>',
  castle: '<svg viewBox="0 0 12 11" aria-hidden="true"><path d="M1 10.4V1.6h2v2h2v-2h2v2h2v-2h2v8.8z" fill="none" stroke="currentColor" stroke-width="1.2"/></svg>',
  mtn: '<svg viewBox="0 0 11 11" aria-hidden="true"><rect width="11" height="11" fill="currentColor" opacity=".1"/><path d="M0 3.5L3.5 0M0 7.5L7.5 0M0 11.5L11.5 0M3.5 11L11 3.5M7.5 11L11 7.5" stroke="currentColor" stroke-width="1" opacity=".6"/></svg>',
};
const GAMES = [
  {id: 'generals', no: '01', name: '将军棋', mode: '1v1 原版', href: '/generals/',
    key: `<span>${ICON.crown}主城</span><span>${ICON.castle}城</span><span>${ICON.mtn}山</span><span>吃掉对方主城就赢</span>`},
  {id: 'tanks', no: '02', name: '坦克大战', mode: '四人同场', href: '/tanks/',
    key: '<span>砖墙打得碎，钢墙打不穿</span><span>圈越缩越小，活到最后的赢</span>'},
  {id: 'maze', no: '03', name: '迷宫坦克', mode: '1v1 对决', href: '/maze/',
    key: '<span>细线是每颗子弹走过的路</span><span>子弹会在墙上反弹</span>'},
];
const PAPER_BG = '#e8e4da', INK_BG = '#1a1917';

// ================================================================= DOM
const root = $('machine');
root.innerHTML = `
<div class="mx">
  <header class="mx-bar">
    <a class="mx-brand" href="/" aria-label="蛐蛐场首页"><b>蛐蛐场</b><span>ARENA OF BIAS</span></a>
    <nav aria-label="游戏">${GAMES.map((g) => `<a href="${g.href}">${g.name}</a>`).join('')}</nav>
    <button type="button" class="mx-theme" id="theme"><i aria-hidden="true"></i><span></span></button>
  </header>

  <main class="mx-stage">
    <div class="mx-slab">
      <i class="mx-sheet s2" aria-hidden="true"></i><i class="mx-sheet s1" aria-hidden="true"></i>
      <div class="mx-tabs" role="tablist" aria-label="右边回放哪个游戏">
        ${GAMES.map((g) => `<button type="button" role="tab" class="mx-tab" id="tab-${g.id}" data-game="${g.id}" aria-controls="screen" aria-selected="false" tabindex="-1"><i>${g.no}</i>${g.name}</button>`).join('')}
      </div>
      <article class="mx-card" aria-labelledby="mx-title">
        <div class="mx-body">
          <section class="mx-left">
            <div class="mx-intro">
              <h1 class="mx-title" id="mx-title">谁更强，<br>打一场<span>看。</span></h1>
              <p class="mx-sub"><span>同一份规则，</span><span>不同模型各写一个 bot，</span><span>自动对局。</span><br class="br-l"><span>不比跑分，</span><span>比打架。</span></p>
            </div>

            <div class="mx-console">
              <section class="mx-board" aria-labelledby="board-h">
                <header class="mx-board-head"><b id="board-h">胜率前三</b><span id="board-note">将军棋 1v1</span></header>
                <ol class="mx-top" id="top3"><li class="empty">—</li></ol>
              </section>

              <div class="mx-row">
                <dl class="mx-stats">
                  <div><dt>场已记录对局</dt><dd id="st-m">—</dd></div>
                  <div><dt>份参赛 bot</dt><dd id="st-e">—</dd></div>
                </dl>
                <a class="mx-start" id="start" href="/generals/"><span id="start-to">进入将军棋</span><i aria-hidden="true">→</i></a>
              </div>
            </div>
          </section>

          <figure class="mx-screen" id="screen" role="tabpanel" aria-labelledby="tab-generals">
            <canvas id="rp" aria-hidden="true"></canvas>
            <figcaption class="mx-hud">
              <div class="top" id="rp-top">
                <div class="tl"><p class="t1"><b id="rp-game"></b><span id="rp-mode"></span></p><p class="key" id="rp-key"></p></div>
                <div class="tr"><p class="t1" id="rp-tag"></p><p class="acts"><button type="button" id="rp-next" hidden>换一局</button><a id="rp-full" href="/" hidden>完整复盘 ↗</a></p></div>
              </div>
              <div class="bot" id="rp-bot"><div class="bl" id="rp-legend"></div><div class="br" id="rp-clock"></div></div>
              <div class="msg" id="rp-msg"></div>
              <div class="prog" aria-hidden="true"><i id="rp-prog"></i></div>
            </figcaption>
          </figure>
        </div>
        <footer class="mx-foot"><p class="mx-quote" id="quote"></p></footer>
      </article>
    </div>
  </main>

  <footer class="mx-end"><span>蛐蛐场 · ARENA OF BIAS</span><a href="/portal.html">旧版首页</a></footer>
</div>`;

// ================================================================= 主题
const themeBtn = $('theme');
function paintTheme() {
  const ink = html.dataset.theme === 'ink';
  themeBtn.querySelector('span').textContent = ink ? '纸面' : '墨色';
  themeBtn.setAttribute('aria-label', ink ? '切换到纸面主题' : '切换到墨色主题');
}
themeBtn.addEventListener('click', () => {
  const t = html.dataset.theme === 'ink' ? 'paper' : 'ink';
  html.dataset.theme = t;
  html.style.colorScheme = t === 'ink' ? 'dark' : 'light';
  document.querySelector('meta[name="theme-color"]').content = t === 'ink' ? INK_BG : PAPER_BG;
  try { localStorage.setItem('aob-theme', t); } catch {}
  paintTheme();
  readColors();
});
paintTheme();

// ================================================================= 回放方框
const els = {
  top: $('rp-top'), bot: $('rp-bot'), game: $('rp-game'), mode: $('rp-mode'), key: $('rp-key'), tag: $('rp-tag'),
  next: $('rp-next'), full: $('rp-full'), legend: $('rp-legend'), clock: $('rp-clock'), msg: $('rp-msg'), prog: $('rp-prog'), screen: $('screen'),
};
let hudAt = 0, ended = false;
const stage = new ReplayStage($('rp'), {reduced, onFrame(t, rp) {
  const end = t >= rp.total;
  const now = performance.now();
  if (now - hudAt < 120 && end === ended) return;
  hudAt = now;
  els.clock.textContent = rp.clock(t);
  els.prog.style.transform = `scaleX(${rp.total ? t / rp.total : 0})`;
  const vals = rp.values(t);
  els.legend.querySelectorAll('em').forEach((em, i) => { em.textContent = vals[i] || ''; });
  if (end !== ended) {
    ended = end;
    els.legend.querySelectorAll('.k').forEach((k, i) => k.classList.toggle('win', end && i === rp.winner));
  }
}});

// 量一下 HUD 的字在方框上下占了多高，画面让开（四人场的图例会折成两行，手机上上沿会叠成几行）
function measure() {
  const S = els.screen.getBoundingClientRect();
  if (!S.height) return;
  stage.reserve = {
    top: Math.max(48, els.top.getBoundingClientRect().bottom - S.top + 14),
    bottom: Math.max(46, S.bottom - els.bot.getBoundingClientRect().top + 14),
  };
  stage.paint();
}
// 图例里的实时数字是开播以后才填的，填完可能折行，所以上下两条也盯着
const ro = new ResizeObserver(measure);
for (const el of [els.screen, els.top, els.bot]) ro.observe(el);

function readColors() {
  const cs = getComputedStyle(html);
  const v = (k) => cs.getPropertyValue(k).trim();
  const ink = v('--ink'), accent = v('--accent'), dark = html.dataset.theme === 'ink';
  stage.setColors({
    ink, accent, faint: v('--faint'), bg: v('--screen'), accentText: v('--accent-text') || accent,
    font: 'MiSans, "HarmonyOS Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif',
    grid: rgba(ink, dark ? 0.11 : 0.1),
    hatch: rgba(ink, 0.3),
    // 将军棋四层：山是暖灰底 + 深色斜线，黑方是偏冷的墨灰实块，红方是淡朱实块
    mtn: rgba(ink, dark ? 0.07 : 0.06),
    mtnLine: rgba(ink, dark ? 0.42 : 0.46),
    fill0: dark ? 'rgba(196,208,216,0.2)' : 'rgba(46,56,64,0.2)',
    fill1: rgba(accent, dark ? 0.26 : 0.21),
    brick: rgba(ink, dark ? 0.3 : 0.24),
    steel: rgba(ink, dark ? 0.72 : 0.8),
    wall: rgba(ink, 0.88),
    trail0: rgba(ink, dark ? 0.2 : 0.17), trail1: rgba(accent, dark ? 0.3 : 0.26),
    live0: rgba(ink, 0.6), live1: rgba(accent, 0.75),
  });
}
readColors();
// MiSans 到了以后重画一次数字
document.fonts?.ready?.then(() => stage.paint());

// 每场回放只取一次；将军棋和胜率榜共用一份 /api/state
const statePromise = getJson('/api/state');
const cache = new Map();
const load = (id, k = 0) => {
  const key = `${id}:${k}`;
  if (!cache.has(key)) cache.set(key, LOADERS[id](getJson, {k, state: id === 'generals' ? statePromise : undefined}));
  return cache.get(key);
};
const picks = {generals: 0, tanks: 0, maze: 0}; // 每个游戏现在放的是候选里的第几场

const tabs = [...document.querySelectorAll('.mx-tab')];
const startBtn = $('start'), startTo = $('start-to');
let active = null, ticket = 0;

async function play(id) {
  const G = GAMES.find((g) => g.id === id);
  els.tag.textContent = ''; els.legend.textContent = ''; els.clock.textContent = '';
  els.next.hidden = true; els.full.hidden = true;
  els.prog.style.transform = 'scaleX(0)';
  els.msg.textContent = '正在取回放…'; els.msg.hidden = false;
  ended = false;
  stage.show(null);
  const mine = ++ticket;
  try {
    const rp = await load(id, picks[id]);
    if (mine !== ticket) return;
    els.msg.hidden = true;
    els.tag.innerHTML = `<i class="dot" aria-hidden="true"></i><span class="rp">Replay</span><span class="vs">${rp.versus.split(' vs ').map(esc).join(' <em>vs</em> ')}</span><span class="id">#${esc(rp.tag)}</span>`;
    els.tag.title = `对局 ${rp.id}${rp.result ? ` · ${rp.result}` : ''}`;
    els.legend.innerHTML = rp.seats.map((s) => `<span class="k s${s.style}"><i aria-hidden="true"></i><b>${esc(s.name)}</b><em></em></span>`).join('');
    els.clock.textContent = rp.clock(0);
    els.next.hidden = !(rp.count > 1);
    els.next.title = rp.count > 1 ? `${G.name}现在有 ${rp.count} 场能回放，这是第 ${(picks[id] % rp.count) + 1} 场` : '';
    if (rp.href) { els.full.href = rp.href; els.full.hidden = false; }
    measure();
    stage.show(rp);
  } catch (e) {
    if (mine !== ticket) return;
    console.warn(`${G.name}回放取不到`, e);
    els.msg.textContent = `${G.name}的回放暂时取不到`;
  }
}

function select(id, {focus = false} = {}) {
  if (id === active) return;
  active = id;
  const G = GAMES.find((g) => g.id === id);
  for (const tab of tabs) {
    const on = tab.dataset.game === id;
    tab.setAttribute('aria-selected', String(on));
    tab.tabIndex = on ? 0 : -1;
    if (on && focus) tab.focus();
  }
  els.screen.setAttribute('aria-labelledby', `tab-${id}`);
  startBtn.href = G.href; startTo.textContent = `进入${G.name}`;
  els.game.textContent = G.name; els.mode.textContent = G.mode; els.key.innerHTML = G.key;
  play(id);
}

els.next.addEventListener('click', () => { picks[active]++; play(active); });
tabs.forEach((tab, i) => {
  tab.addEventListener('click', () => select(tab.dataset.game));
  // 指针停上去就先把回放取回来，点下去的时候多半已经好了
  tab.addEventListener('pointerenter', () => { load(tab.dataset.game, picks[tab.dataset.game]).catch(() => {}); });
  tab.addEventListener('keydown', (e) => {
    const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!d) return;
    e.preventDefault();
    select(tabs[(i + d + tabs.length) % tabs.length].dataset.game, {focus: true});
  });
});
select(GAMES.some((g) => g.id === params.get('game')) ? params.get('game') : 'generals');

// ================================================================= 胜率前三（将军棋 1v1，打满定级局的才上榜）
statePromise.then((st) => {
  const rows = (st.rankings || []).filter((r) => !r.provisional && r.games > 0 && Number.isFinite(r.winRate));
  rows.sort((a, b) => b.winRate - a.winRate || b.games - a.games);
  const top = rows.slice(0, 3);
  const need = (st.rankings || []).find((r) => r.placementGames)?.placementGames;
  if (need) $('board-note').textContent = `将军棋 1v1 · 满 ${need} 局才上榜`;
  $('top3').innerHTML = top.length ? top.map((r, i) => {
    const pct = Math.round(r.winRate * 100);
    return `<li title="${esc(`${r.wins} 胜 ${r.draws} 平 ${r.losses} 负`)}"><span class="n">${String(i + 1).padStart(2, '0')}</span><span class="nm">${esc(r.name)}</span><span class="bar" aria-hidden="true"><i style="width:${pct}%"></i></span><span class="pc">${pct}%</span><span class="gm">${r.games} 局</span></li>`;
  }).join('') : '<li class="empty">还没有打满定级局的选手</li>';
}).catch(() => { $('top3').innerHTML = '<li class="empty">数据离线</li>'; });

// ================================================================= 总数
getJson('/api/games').then((data) => {
  const games = (data.games || []).filter((g) => g.available);
  const sum = (k) => games.reduce((a, g) => a + (Number(g[k]) || 0), 0);
  $('st-m').textContent = games.length ? sum('matches').toLocaleString('zh-CN') : '—';
  $('st-e').textContent = games.length ? sum('entrants').toLocaleString('zh-CN') : '—';
}).catch(() => {});

// ================================================================= 短句：退到卡片页脚，慢慢换
const quoteEl = $('quote');
let qi = Math.floor(Math.random() * QUOTES.length);
function nextQuote() {
  quoteEl.classList.remove('on');
  setTimeout(() => { quoteEl.textContent = QUOTES[qi++ % QUOTES.length].text; quoteEl.classList.add('on'); }, reduced ? 0 : 450);
}
nextQuote();
if (!reduced) setInterval(nextQuote, 9000);

window.ArenaEntry?.ready(root);
