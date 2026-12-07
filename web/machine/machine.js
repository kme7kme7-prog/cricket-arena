// 擂台机 · 首页第一屏。
//
// 一张卡片：左边是标题、将军棋 1v1 胜率前三和两个总数，右边的方框里自动播一场真实对局的回放。
// 卡片背后叠着三页纸，露出来的纸签是三个游戏，点哪个，右边就换成哪个游戏的回放。
//
// 数据全是真的：胜率和将军棋的对局来自 /api/state，总数来自 /api/games，坦克大战和迷宫坦克的
// 回放来自各自的回放端点（见 replays.js）。拿不到就显示「—」或如实说取不到，不编。

import {LOADERS, ReplayStage, rgba} from '/machine/replays.js';
import {QUOTES} from '/machine/typer.js';
import {consumeDossierTransit, leaveWithDossier} from '/transit.js';

window.ArenaEntry?.step('js');

const html = document.documentElement;
const params = new URLSearchParams(location.search);
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
const $ = (id) => document.getElementById(id);
const getJson = (url) => fetch(url, {headers: {accept: 'application/json'}}).then((r) => (r.ok ? r.json() : Promise.reject(new Error(`${url} → ${r.status}`))));
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));

// 换一局：一个极简的刷新图标
const AGAIN = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M13.4 8.6A5.5 5.5 0 1 1 11.7 3.9" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/><path d="M12.6 1.3v3.3H9.3" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const GAMES = [
  {
    id: 'generals', no: '01', name: '将军棋', mode: '1v1 原版', href: '/generals/',
    titleLines: ['谁更强，', '打一场<span>看。</span>'],
    subLines: ['<span>同一份规则，</span><span>不同模型各写一个 bot，</span><span>自动对局。</span>', '<span>不比跑分，</span><span>比打架。</span>'],
  },
  {
    id: 'tanks', no: '02', name: '坦克大战', mode: '四人乱斗', href: '/tanks/',
    titleLines: ['四人同场，', '缩圈见<span>真章。</span>'],
    subLines: ['<span>有限视野里算弹道、</span><span>抢补给、</span><span>躲毒圈。</span>', '<span>活到最后，</span><span>靠的不是运气。</span>'],
  },
  {
    id: 'maze', no: '03', name: '迷宫坦克', mode: '1v1 对决', href: '/maze/',
    titleLines: ['借墙反弹，', '一炮定<span>胜负。</span>'],
    subLines: ['<span>连续物理弹道，</span><span>没有血条、</span><span>没有容错。</span>', '<span>每一面墙，</span><span>都是算计好的陷阱。</span>'],
  },
];
const PAPER_BG = '#e8e4da', INK_BG = '#1a1917';

// ================================================================= DOM
const root = $('machine');
root.innerHTML = `
<div class="mx">
  <header class="mx-bar">
    <a class="mx-brand" href="/" aria-label="蛐蛐场首页"><b>蛐蛐场</b><span>ARENA OF BIAS</span></a>
    <button type="button" class="mx-theme" id="theme"><i aria-hidden="true"></i><span></span></button>
  </header>

  <main class="mx-stage">
    <div class="mx-slab">
      <i class="mx-sheet s2" aria-hidden="true"></i><i class="mx-sheet s1" aria-hidden="true"></i>
      <div class="mx-tabs" role="tablist" aria-label="右边回放哪个游戏">
        ${GAMES.map((g) => `<button type="button" role="tab" class="mx-tab" id="tab-${g.id}" data-game="${g.id}" aria-controls="screen" aria-selected="false" tabindex="-1"><i>${g.no}</i>${g.name}</button>`).join('')}
      </div>
      <article class="mx-card" aria-label="游戏档案与对局回放">
        <div class="mx-body">
          <section class="mx-left" id="left-stage"></section>

          <figure class="mx-screen" id="screen" role="tabpanel" aria-labelledby="tab-generals">
            <canvas id="rp" aria-hidden="true"></canvas>
            <figcaption class="mx-hud">
              <div class="top" id="rp-top">
                <p class="tl"><b id="rp-game" class="slot"><span class="cur"></span></b><span id="rp-mode" class="slot"><span class="cur"></span></span></p>
                <div class="ticker" id="rp-ticker" aria-live="polite"></div>
                <p class="tr"><span class="tag" id="rp-tag"></span><a class="id" id="rp-full" href="/" hidden></a><button type="button" class="again" id="rp-next" hidden aria-label="换一局">${AGAIN}</button></p>
              </div>
              <div class="bot" id="rp-bot">
                <div class="prog" aria-hidden="true"><i id="rp-prog"></i></div>
                <div class="row"><div class="bl" id="rp-legend"></div><div class="br" id="rp-clock"></div></div>
              </div>
              <ol class="kfeed" id="rp-kfeed" aria-live="polite"></ol>
              <div class="msg" id="rp-msg"></div>
            </figcaption>
          </figure>
        </div>
        <footer class="mx-foot"><p class="mx-quote" id="quote"></p></footer>
      </article>
    </div>
  </main>

  <footer class="mx-end"><a href="/portal.html">旧版首页</a></footer>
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
const slab = root.querySelector('.mx-slab');
const leftStage = $('left-stage');
const els = {
  top: $('rp-top'), bot: $('rp-bot'), game: $('rp-game'), mode: $('rp-mode'), tag: $('rp-tag'),
  ticker: $('rp-ticker'), kfeed: $('rp-kfeed'),
  next: $('rp-next'), full: $('rp-full'), legend: $('rp-legend'), clock: $('rp-clock'), msg: $('rp-msg'), prog: $('rp-prog'), screen: $('screen'),
};
const retrigger = (el, cls) => {
  if (!el || reduced) return;
  el.classList.remove(cls);
  void el.offsetWidth;
  el.classList.add(cls);
};
// 双层翻槽滚字：旧字顺切换方向平滑滚出的同时新字同步滚入；文案未变时不乱动
function rollText(el, nextText, {animate = true, delay = 0} = {}) {
  const next = String(nextText ?? '');
  const cur = el.querySelector('.cur');
  if (cur && cur.textContent === next) return;
  if (!animate || reduced || !cur) {
    el.innerHTML = `<span class="cur">${esc(next)}</span>`;
    return;
  }
  el.querySelectorAll('.out').forEach((n) => n.remove());
  cur.className = 'out';
  cur.style.setProperty('--d', `${delay}ms`);
  const fresh = document.createElement('span');
  fresh.className = 'cur in';
  fresh.style.setProperty('--d', `${delay}ms`);
  fresh.textContent = next;
  el.appendChild(fresh);
  const cleanup = () => { if (cur.parentNode === el) cur.remove(); };
  cur.addEventListener('animationend', cleanup, {once: true});
  setTimeout(cleanup, delay + 520);
}
let hudAt = 0, ended = false, lastT = -1, lastFeedId = '', kfeedIds = '';
const feedMode = params.get('feed') === 'float' ? 'float' : 'top';
let effFeed = 'top';

function applyFeedLayout() {
  const S = els.screen.getBoundingClientRect();
  const box = stage.boardRect();
  const rightMargin = box ? S.width - 14 - (box.x + box.S + 14) : 0;
  // 方案 B（右侧浮层，仅当 URL 显式传 ?feed=float 且右侧留白够宽时启用）
  const minMargin = effFeed === 'float' ? 84 : 98;
  effFeed = feedMode === 'float' && active !== 'maze' && rightMargin >= minMargin ? 'float' : 'top';
  if (els.screen.dataset.feed !== effFeed) els.screen.dataset.feed = effFeed;
  if (effFeed === 'float' && box) {
    els.kfeed.style.cssText = `left:${box.x + box.S + 14}px;top:${box.y}px;right:14px`;
  }
}

const mkBadge = (who, letter) => (who >= 0
  ? `<i class="mk s${who}${letter ? ' lt' : ''}" aria-hidden="true">${esc(letter || '')}</i>`
  : '<i class="mk sys" aria-hidden="true"></i>');

function renderEvent(e, seats, {fullNames = false} = {}) {
  const actor = (idx, letter) => {
    const badge = mkBadge(idx, letter);
    if (!fullNames || idx < 0) return badge;
    const name = seats?.[idx]?.name;
    return name ? `${badge}<span class="who">${esc(name)}</span>` : badge;
  };
  if (e.target != null && e.target >= 0) {
    return `${actor(e.who, e.letter)}<span class="act">${esc(e.text)}</span>${actor(e.target, e.targetLetter)}`;
  }
  if (e.who >= 0) return `${actor(e.who, e.letter)}<span class="act">${esc(e.text)}</span>`;
  return `<span class="act">${esc(e.text)}</span>`;
}

function pulseSeat(idx, cls) {
  const item = els.legend.children[idx];
  if (!item) return;
  item.classList.remove('bump', 'hurt');
  void item.offsetWidth;
  item.classList.add(cls);
  clearTimeout(item._pt);
  item._pt = setTimeout(() => item.classList.remove('bump', 'hurt'), 600);
}

function resetFeed() {
  lastT = -1; lastFeedId = ''; kfeedIds = '';
  els.ticker.textContent = '';
  els.ticker.className = 'ticker';
  els.kfeed.textContent = '';
}

function paintFeed(rp, t) {
  if (t < lastT) resetFeed();
  lastT = t;
  const list = rp.feed ? rp.feed(t) : [];
  const rate = rp.rate || 10;
  const last = list[list.length - 1] || null;
  if (!last) {
    if (lastFeedId) resetFeed();
    return;
  }
  const ageSec = (t - last.at) / rate;
  // 方案 A：顶栏正中单行最新战报（显示完整选手名，新事件弹入高亮，3 秒后淡化驻留）
  if (last.id !== lastFeedId) {
    lastFeedId = last.id;
    els.ticker.innerHTML = renderEvent(last, rp.seats, {fullNames: true});
    els.ticker.classList.toggle('hot', Boolean(last.important));
    els.ticker.classList.remove('pop');
    void els.ticker.offsetWidth;
    els.ticker.classList.add('on', 'pop');
    // 方案 C：底部图例随命中/击杀/出局轻轻反馈
    if ((last.kind === 'kill' || last.kind === 'hit') && last.target != null && last.target >= 0) {
      pulseSeat(last.who, 'bump');
      pulseSeat(last.target, 'hurt');
    } else if (last.kind === 'hit' && last.who >= 0) {
      pulseSeat(last.who, 'hurt');
    } else if (last.kind === 'buff' && last.who >= 0) {
      pulseSeat(last.who, 'bump');
    } else if (last.kind === 'kill' && last.who >= 0) {
      pulseSeat(last.who, last.text === '出局' || last.text === '被击毁' ? 'hurt' : 'bump');
    }
  }
  els.ticker.classList.toggle('aged', ageSec > 3.2);

  // 方案 B：地图右侧留白无框浮层（最多 3 条、6.5 秒后自动隐去，变暗时原地切类不重播入场动画）
  const recent = [];
  for (let i = list.length - 1; i >= 0 && recent.length < 3; i--) {
    const e = list[i], sec = (t - e.at) / rate;
    if (sec > 6.5) break;
    recent.push({e, aged: sec > 3.5});
  }
  const ids = recent.map((x) => x.e.id).join('|');
  if (ids !== kfeedIds) {
    const prevTop = kfeedIds.split('|')[0];
    kfeedIds = ids;
    const isNewTop = recent.length && recent[0].e.id !== prevTop;
    els.kfeed.innerHTML = recent.map(({e, aged}, idx) => {
      const cls = [e.important ? 'hot' : '', e.who < 0 ? 'sys' : '', aged ? 'aged' : '', idx === 0 && isNewTop ? 'enter' : ''].filter(Boolean).join(' ');
      return `<li${cls ? ` class="${cls}"` : ''}>${renderEvent(e, rp.seats)}</li>`;
    }).join('');
  } else {
    recent.forEach(({aged}, idx) => { els.kfeed.children[idx]?.classList.toggle('aged', aged); });
  }
}

const stage = new ReplayStage($('rp'), {reduced, onDone(rp) {
  // 封面将军棋：一场播完自动换下一场（两场封面放完就进示例对局）
  if (rp.game !== active) return;
  picks[active]++;
  stage.capture(1);
  play(active, {animate: true});
}, onFrame(t, rp) {
  const end = t >= rp.total;
  const now = performance.now();
  if (now - hudAt < 120 && end === ended) return;
  hudAt = now;
  els.clock.textContent = rp.clock(t);
  // 将军棋这条是对波条（双方的势力比），另外两个游戏是播放进度
  els.prog.style.transform = `scaleX(${rp.balance ? rp.balance(t) : rp.total ? t / rp.total : 0})`;
  const vals = rp.values(t);
  els.legend.querySelectorAll('em').forEach((em, i) => { em.textContent = vals[i] || ''; });
  if (rp.out) {
    const outs = rp.out(t);
    els.legend.querySelectorAll('.k').forEach((k, i) => k.classList.toggle('out', Boolean(outs[i])));
  }
  paintFeed(rp, t);
  if (end !== ended) {
    ended = end;
    els.legend.querySelectorAll('.k').forEach((k, i) => k.classList.toggle('win', end && i === rp.winner));
  }
}});

// 量一下 HUD 的字在方框上下占了多高，画面让开（四人场的图例会折成两行，手机上上沿会叠成几行）
function measure() {
  const S = els.screen.getBoundingClientRect();
  if (!S.height) return;
  const top = Math.max(48, Math.round(els.top.getBoundingClientRect().bottom - S.top + 14));
  const bottom = Math.max(46, Math.round(S.bottom - els.bot.getBoundingClientRect().top + 14));
  const changed = stage.reserve.top !== top || stage.reserve.bottom !== bottom;
  stage.reserve = {top, bottom};
  applyFeedLayout();
  if (changed) stage.paint();
}
// 图例里的实时数字是开播以后才填的，填完可能折行，所以上下两条也盯着
const ro = new ResizeObserver(measure);
for (const el of [els.screen, els.top, els.bot]) ro.observe(el);

function readColors() {
  const cs = getComputedStyle(html);
  const v = (k) => cs.getPropertyValue(k).trim();
  const ink = v('--ink'), accent = v('--accent'), dark = html.dataset.theme === 'ink';
  stage.setColors({
    ink, accent, dark, faint: v('--faint'), bg: v('--screen'), boardBg: v('--sheet'), rule: v('--rule'), accentText: v('--accent-text') || accent,
    font: 'MiSans, "HarmonyOS Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif',
    grid: rgba(ink, dark ? 0.11 : 0.1),
    hatch: rgba(ink, 0.3),
    // 将军棋四层：山是暖灰底 + 深色斜线，黑方是偏冷的墨灰实块，红方是淡朱实块
    mtn: rgba(ink, dark ? 0.07 : 0.06),
    mtnLine: rgba(ink, dark ? 0.42 : 0.46),
    fill0: dark ? 'rgba(196,208,216,0.2)' : 'rgba(46,56,64,0.2)',
    fill1: rgba(accent, dark ? 0.26 : 0.21),
    brick: rgba(ink, dark ? 0.3 : 0.24),
    // 墨色主题下「墨」是浅色，钢块照原样会变成一片亮块，压暗一些
    steel: rgba(ink, dark ? 0.4 : 0.8),
    wall: rgba(ink, 0.88),
    trail0: rgba(ink, dark ? 0.2 : 0.17), trail1: rgba(accent, dark ? 0.3 : 0.26),
    live0: rgba(ink, 0.6), live1: rgba(accent, 0.75),
  });
}
readColors();
// MiSans 到了以后重画一次数字
document.fonts?.ready?.then(() => stage.paint());

// 右边只播存好的对局，不读实时接口；先放封面专用的几场（/machine/featured/cover-*.json），
// 「换一局」再在这个游戏的示例对局（/showcase/）里轮着换模式；每场只取一次
const cache = new Map();
const load = (id, k = 0) => {
  const key = `${id}:${k}`;
  if (!cache.has(key)) {
    const p = LOADERS[id](getJson, {k, cover: true});
    p.catch(() => cache.delete(key));
    cache.set(key, p);
  }
  return cache.get(key);
};
const picks = {generals: 0, tanks: 0, maze: 0}; // 每个游戏现在放的是候选里的第几场

const tabs = [...document.querySelectorAll('.mx-tab')];
let active = null, prevIdx = -1, ticket = 0, loadMsgTimer = 0;

async function play(id, {animate = true, delay = 0} = {}) {
  const G = GAMES.find((g) => g.id === id);
  resetFeed();
  // 有抓拍底图时先保住旧图例/时钟直到新回放就绪，避免清空底栏导致高度瞬间塌缩再弹回
  if (!stage.pendingMorph) {
    els.tag.textContent = ''; els.legend.textContent = ''; els.clock.textContent = '';
    els.next.hidden = true; els.full.hidden = true;
    els.prog.style.transform = 'scaleX(0)';
    els.prog.parentElement.classList.remove('tug');
  }
  // 延迟 180ms 才显加载提示：已预载/缓存切换时零白字闪烁，丝滑直接进场
  clearTimeout(loadMsgTimer);
  els.msg.hidden = true;
  loadMsgTimer = setTimeout(() => { els.msg.textContent = '正在取回放…'; els.msg.hidden = false; }, 180);
  ended = false;
  stage.show(null);
  const mine = ++ticket;
  try {
    const rp = await load(id, picks[id]);
    if (mine !== ticket) return;
    clearTimeout(loadMsgTimer);
    els.msg.hidden = true;
    // 对阵：下方图例已展示双方/四方名字，这里只留 Replay 标识（若某局显式传 versus 则附带）
    const vs = rp.versus ? `<span class="vs">${rp.versus.split(' vs ').map(esc).join(' <em>vs</em> ')}</span>` : '';
    els.tag.innerHTML = `<i class="dot" aria-hidden="true"></i><span class="rp">Replay</span>${vs}`;
    // 对局号本身就是「完整复盘」的链接，指针移进方框时后面淡出一个 ↗
    els.full.textContent = `#${rp.tag}`;
    els.full.href = rp.href || G.href;
    els.full.title = `示例对局 ${rp.tag}${rp.result ? ` · ${rp.result}` : ''}`;
    els.full.hidden = false;
    // 四人场的图例带上和地图上一样的字母牌（实心席位实底反白、空心席位描边），名字太长就截断，悬停看全名
    els.legend.innerHTML = rp.seats.map((s) => `<span class="k s${s.style}${s.letter ? ' lt' : ''}" title="${esc(s.name)}"><i aria-hidden="true">${s.letter ? esc(s.letter) : ''}</i><b>${esc(s.name)}</b><em></em></span>`).join('');
    if (animate) retrigger(els.legend, 'swap');
    els.clock.textContent = rp.clock(0);
    els.prog.style.transform = 'scaleX(0)';
    els.prog.parentElement.classList.toggle('tug', Boolean(rp.balance));
    els.next.hidden = !(rp.count > 1);
    els.next.title = rp.count > 1 ? `换一局（${G.name}一共 ${rp.count} 场示例对局，这是第 ${(picks[id] % rp.count) + 1} 场）` : '';
    // 模式名跟着这一场走（1v1 原版 / 1v1 断粮 / 四人混战……）
    if (rp.mode) rollText(els.mode, rp.mode, {animate, delay: 30});
    measure();
    stage.show(rp, {delay});
  } catch (e) {
    if (mine !== ticket) return;
    clearTimeout(loadMsgTimer);
    stage.pendingMorph = null;
    stage.show(null);
    console.warn(`${G.name}回放取不到`, e);
    els.msg.textContent = `${G.name}的回放暂时取不到`;
    els.msg.hidden = false;
  }
}

function select(id, {focus = false} = {}) {
  if (id === active) return;
  const nextIdx = GAMES.findIndex((g) => g.id === id);
  const isSwitch = prevIdx >= 0;
  const dir = isSwitch ? (nextIdx >= prevIdx ? 1 : -1) : 1;
  slab.style.setProperty('--dir', String(dir));
  slab.dataset.dir = String(dir);
  prevIdx = nextIdx;
  active = id;
  const G = GAMES[nextIdx];
  for (const tab of tabs) {
    const on = tab.dataset.game === id;
    tab.setAttribute('aria-selected', String(on));
    tab.tabIndex = on ? 0 : -1;
    if (on && focus) tab.focus();
  }
  els.screen.setAttribute('aria-labelledby', `tab-${id}`);
  // 右侧 3D 翻格波浪立刻启动，左侧四段内容同步柔滑错拍落位（总节奏 ~560ms 同频收尾）
  rollText(els.game, G.name, {animate: isSwitch, delay: 0});
  rollText(els.mode, G.mode, {animate: isSwitch, delay: 30});
  if (isSwitch) stage.capture(dir);
  swapLeftPage(id, {animate: isSwitch});
  play(id, {animate: isSwitch, delay: 0});
}

els.next.addEventListener('click', () => {
  picks[active]++;
  stage.capture(1);
  play(active, {animate: true});
});
tabs.forEach((tab, i) => {
  tab.addEventListener('click', () => select(tab.dataset.game));
  // 指针停上去就先把回放和榜单取回来，点下去的时候整页满数据零等待
  tab.addEventListener('pointerenter', () => {
    const id = tab.dataset.game;
    load(id, picks[id]).catch(() => {});
    ensureBoard(id).catch(() => {});
  });
  tab.addEventListener('keydown', (e) => {
    const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!d) return;
    e.preventDefault();
    select(tabs[(i + d + tabs.length) % tabs.length].dataset.game, {focus: true});
  });
});
// 数字键 1 / 2 / 3 快捷抽换三页档案
window.addEventListener('keydown', (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.target && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
  const idx = Number(e.key) - 1;
  if (idx >= 0 && idx < GAMES.length) select(GAMES[idx].id);
});

// ================================================================= 榜单前三：跟着页签换游戏
// 将军棋按胜率（打满定级局的才上榜）；坦克大战和迷宫坦克场次还少，按积分排，
// 坦克大战都还在定级就照实写「定级中」。右侧和页签已写游戏名和赛制，这里只写补充条件，不重复
const boards = {
  generals: () => getJson('/api/generals/standard/state').then((st) => {
    const all = (st.standings || []).filter((r) => r.played > 0);
    const settled = all.filter((r) => !r.provisional);
    const pool = settled.length ? settled : all;
    const rows = pool.map((r) => ({...r, winRate: r.played ? r.wins / r.played : 0}))
      .sort((x, y) => y.winRate - x.winRate || y.played - x.played);
    const need = all.find((r) => r.placementGames)?.placementGames;
    return {
      head: '胜率前三', note: settled.length && need ? `满 ${need} 局才上榜` : '', empty: '还没有打满定级局的选手',
      rows: rows.slice(0, 3).map((r) => ({name: r.name, bar: r.winRate, value: `${Math.round(r.winRate * 100)}%`, games: r.played, tip: `${r.wins} 胜 ${r.draws || 0} 平 ${r.losses} 负`})),
    };
  }),
  tanks: () => getJson('/api/tanks/brawl/state').then((st) => {
    const roster = st.roster || [];
    const model = (r) => (roster.find((x) => x.id === r.id) || roster.find((x) => x.name === r.name) || {}).model || r.name;
    const all = (st.standings || []).filter((r) => r.played > 0);
    const settled = all.filter((r) => !r.provisional);
    return rated(settled.length ? settled : all, (r) => r.elo, model, {
      head: '积分前三', note: settled.length ? '' : '都还在定级',
    });
  }),
  maze: () => getJson('/api/maze/duel/state').then((st) => rated((st.standings || st.players || []).filter((r) => r.played > 0), (r) => r.rating, (r) => r.name, {
    head: '积分前三', note: '',
  })),
};
// 积分榜：条的长短按前三里的高低拉开（最低的也留三成），不然几个 2000 上下的分看不出差别
function rated(rows, score, name, meta) {
  const top = rows.slice().sort((x, y) => score(y) - score(x) || y.played - x.played).slice(0, 3);
  const hi = Math.max(...top.map(score)), lo = Math.min(...top.map(score));
  return {
    ...meta, empty: '还没有上榜的选手',
    rows: top.map((r) => ({
      name: name(r), bar: hi > lo ? 0.3 + 0.7 * (score(r) - lo) / (hi - lo) : 1, value: String(Math.round(score(r))), games: r.played,
      tip: `${r.wins} 胜 ${r.draws || 0} 平 ${r.losses} 负`,
    })),
  };
}
const boardCache = new Map();
const boardData = new Map();
const gamesMeta = new Map();

function ensureBoard(id) {
  if (!boardCache.has(id)) {
    const p = boards[id]().then((B) => { boardData.set(id, B); return B; });
    boardCache.set(id, p);
  }
  return boardCache.get(id);
}

function boardRowsHtml(B) {
  if (!B) return '<li class="empty">—</li>';
  if (!B.rows.length) return `<li class="empty">${esc(B.empty)}</li>`;
  return B.rows.map((r, i) => `<li title="${esc(r.tip)}"><span class="n">${String(i + 1).padStart(2, '0')}</span><span class="nm">${esc(r.name)}</span><span class="bar" aria-hidden="true"><i style="width:${Math.round(r.bar * 100)}%"></i></span><span class="pc">${esc(r.value)}</span><span class="gm">${r.games} 局</span></li>`).join('');
}

const wrapLine = (html) => `<span class="ln"><span class="ln-i">${html}</span></span>`;

function buildLeftPage(id) {
  const G = GAMES.find((g) => g.id === id);
  const B = boardData.get(id);
  const M = gamesMeta.get(id);
  const page = document.createElement('div');
  page.className = 'mx-page cur';
  page.dataset.game = id;
  page.innerHTML = `
    <div class="mx-intro">
      <h1 class="mx-title">${G.titleLines.map(wrapLine).join('')}</h1>
      <p class="mx-sub">${G.subLines.map(wrapLine).join('')}</p>
    </div>

    <section class="mx-board" aria-label="${esc(G.name)}榜单前三">
      <header class="mx-board-head"><b data-k="bh">${esc(B ? B.head : (id === 'generals' ? '胜率前三' : '积分前三'))}</b><span data-k="bn">${esc(B ? B.note : '')}</span></header>
      <ol class="mx-top" data-k="top3">${boardRowsHtml(B)}</ol>
    </section>

    <dl class="mx-stats">
      <div><dt>${wrapLine('场已记录对局')}</dt><dd><span class="ln"><span class="ln-i" data-k="m">${M ? M.matches.toLocaleString('zh-CN') : '—'}</span></span></dd></div>
      <div><dt>${wrapLine('份参赛 bot')}</dt><dd><span class="ln"><span class="ln-i" data-k="e">${M ? M.entrants.toLocaleString('zh-CN') : '—'}</span></span></dd></div>
      <div><dt>${wrapLine('种赛制')}</dt><dd><span class="ln"><span class="ln-i" data-k="modes">${M ? String(M.modes) : '—'}</span></span></dd></div>
    </dl>

    <div class="mx-actions-wrap"><div class="mx-actions">
      <a class="mx-start" href="${G.href}"><span>进入${esc(G.name)}</span><i aria-hidden="true">→</i></a>
      <a class="mx-more" href="${G.href}?go=rankings">完整榜单 →</a>
    </div></div>`;
  return page;
}

function patchPageStats(page, id) {
  const M = gamesMeta.get(id);
  if (!page || !M) return;
  const m = page.querySelector('[data-k="m"]');
  const e = page.querySelector('[data-k="e"]');
  const modes = page.querySelector('[data-k="modes"]');
  if (m) m.textContent = M.matches.toLocaleString('zh-CN');
  if (e) e.textContent = M.entrants.toLocaleString('zh-CN');
  if (modes) modes.textContent = String(M.modes);
}

// 机械计数器跳表：三个统计数字在从基线顶出的瞬间做 ~260ms 快速滚动定格
let tallyRaf = 0;
function tallyStats(page, id) {
  cancelAnimationFrame(tallyRaf);
  const M = gamesMeta.get(id);
  if (!M || reduced) return;
  const items = [
    {el: page.querySelector('[data-k="m"]'), target: M.matches, delay: 215, dur: 290, fmt: (v) => v.toLocaleString('zh-CN')},
    {el: page.querySelector('[data-k="e"]'), target: M.entrants, delay: 250, dur: 250, fmt: (v) => v.toLocaleString('zh-CN')},
    {el: page.querySelector('[data-k="modes"]'), target: M.modes, delay: 285, dur: 190, fmt: (v) => String(v)},
  ].filter((x) => x.el && x.target > 1);
  if (!items.length) return;
  for (const it of items) {
    // 大数从 ~58% 处快步滚到位，小数从 0 或 1 咔哒滚到位，既利落又不显得在“慢数数”
    it.from = it.target >= 100 ? Math.round(it.target * 0.58) : it.target >= 10 ? Math.max(1, Math.round(it.target * 0.4)) : 1;
    it.el.textContent = it.fmt(it.from);
  }
  const t0 = performance.now();
  const step = (now) => {
    let alive = false;
    for (const it of items) {
      const elapsed = now - t0 - it.delay;
      if (elapsed <= 0) { alive = true; continue; }
      const p = Math.min(1, elapsed / it.dur);
      const ease = 1 - Math.pow(1 - p, 3);
      const cur = p >= 1 ? it.target : Math.round(it.from + (it.target - it.from) * ease);
      it.el.textContent = it.fmt(cur);
      if (p < 1) alive = true;
    }
    if (alive && page.classList.contains('cur')) tallyRaf = requestAnimationFrame(step);
  };
  tallyRaf = requestAnimationFrame(step);
}

function patchPageBoard(page, B) {
  if (!page || !B) return;
  const bh = page.querySelector('[data-k="bh"]');
  const bn = page.querySelector('[data-k="bn"]');
  const ol = page.querySelector('[data-k="top3"]');
  if (bh) bh.textContent = B.head;
  if (bn) bn.textContent = B.note;
  if (ol) ol.innerHTML = boardRowsHtml(B);
}

function swapLeftPage(id, {animate = false} = {}) {
  cancelAnimationFrame(tallyRaf);
  const hadBoard = boardData.has(id);
  const next = buildLeftPage(id);
  const prev = leftStage.querySelector('.mx-page.cur');
  if (!animate || reduced || !prev) {
    leftStage.replaceChildren(next);
  } else {
    leftStage.querySelectorAll('.mx-page.out').forEach((n) => n.remove());
    prev.classList.remove('cur', 'in');
    prev.classList.add('out');
    next.classList.add('in');
    leftStage.appendChild(next);
    tallyStats(next, id);
    setTimeout(() => { if (prev.parentNode === leftStage) prev.remove(); }, 185);
    setTimeout(() => { if (next.classList.contains('cur')) next.classList.remove('in'); }, 740);
  }
  if (!hadBoard) {
    ensureBoard(id).then((B) => {
      if (active === id) patchPageBoard(next, B);
    }).catch(() => {
      const ol = next.querySelector('[data-k="top3"]');
      if (active === id && ol) ol.innerHTML = '<li class="empty">数据离线</li>';
    });
  }
}

// ================================================================= 各游戏真实统计（/api/games）
getJson('/api/games').then((data) => {
  for (const g of (data.games || [])) {
    if (!g.available) continue;
    gamesMeta.set(g.id, {
      matches: Number(g.matches) || 0,
      entrants: Number(g.entrants) || 0,
      modes: Array.isArray(g.modes) ? g.modes.length : 1,
    });
  }
  const cur = leftStage.querySelector('.mx-page.cur');
  if (cur && active) patchPageStats(cur, active);
}).catch(() => {});

// 榜单与整页渲染定义在上面，开场选页签放在这之后
select(GAMES.some((g) => g.id === params.get('game')) ? params.get('game') : 'generals');

// 首屏稳住后静默预热另外两个页签的回放与榜单，第一次点击就能整页满数据揭页零等待
setTimeout(() => {
  for (const g of GAMES) {
    if (g.id === active) continue;
    load(g.id, picks[g.id]).catch(() => {});
    ensureBoard(g.id).catch(() => {});
  }
}, 1000);

// ================================================================= 短句：退到卡片页脚，慢慢换
const quoteEl = $('quote');
let qi = Math.floor(Math.random() * QUOTES.length);
function nextQuote() {
  quoteEl.classList.remove('on');
  setTimeout(() => { quoteEl.textContent = QUOTES[qi++ % QUOTES.length].text; quoteEl.classList.add('on'); }, reduced ? 0 : 450);
}
nextQuote();
if (!reduced) setInterval(nextQuote, 9000);

// 点击进入将军棋 / 坦克大战 / 迷宫坦克（含完整榜单）时触发极速克制退场，把焦点留给目标页入场
const mxShell = root.querySelector('.mx');
leftStage.addEventListener('click', (e) => {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  const link = e.target.closest('a.mx-start, a.mx-more');
  if (!link) return;
  const href = link.getAttribute('href') || '';
  const path = href.split('?')[0].split('#')[0];
  if (path === '/generals/' || path === '/tanks/' || path === '/maze/') {
    e.preventDefault();
    const mode = path === '/generals/' ? 'deal' : path === '/tanks/' ? 'tanks-enter' : 'maze-enter';
    leaveWithDossier(href, {rootEl: mxShell, className: 'pulling-out', mode, duration: 165});
  }
});

// 左上角字标回 Hero 首页也走轻盈转场，不闪屏
const brandLink = root.querySelector('.mx-brand');
if (brandLink) {
  brandLink.addEventListener('click', (e) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    leaveWithDossier('/', {rootEl: mxShell, className: 'pulling-out', mode: 'hero-back', duration: 155});
  });
}

window.ArenaEntry?.ready(root);
if ((consumeDossierTransit('tuck') || consumeDossierTransit('hero-enter')) && mxShell) {
  mxShell.classList.add('tucking-in');
  setTimeout(() => mxShell.classList.remove('tucking-in'), 360);
}
