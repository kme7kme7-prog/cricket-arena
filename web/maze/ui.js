// 迷宫坦克二级大厅：三张玩法卡、总榜/双人/四人榜、右侧五维弹道档案抽屉。
// 旧版完整回放页保留在 /maze/watch/；/maze/?replay=… 会在进入大厅前转到那里。

import {loadMazeData, AXES, BOARD_SCORE, esc, markHtml, markInner} from './data.js';
import {consumeDossierTransit, leaveWithDossier, onPlainClick} from '/transit.js';

const html = document.documentElement;
const root = document.getElementById('th-root');
const $ = (s) => document.querySelector(s);
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
const PAPER_BG = '#e8e4da', INK_BG = '#1a1917';

// 旧链接：/maze/?replay=… 现在全部交给保留下来的完整观战室。
const initParams = new URLSearchParams(location.search);
const legacyReplay = initParams.get('replay');
if (legacyReplay) location.replace('/maze/watch/' + location.search);

// ================================================================= 主题
const themeBtn = $('#theme');
const themeListeners = [];
function paintTheme() {
  const ink = html.dataset.theme === 'ink';
  themeBtn.querySelector('span').textContent = ink ? '纸面' : '墨色';
  themeBtn.setAttribute('aria-label', ink ? '切换到纸面主题' : '切换到墨色主题');
}
themeBtn.addEventListener('click', () => {
  const t = html.dataset.theme === 'ink' ? 'paper' : 'ink';
  html.dataset.theme = t;
  html.style.colorScheme = t === 'ink' ? 'dark' : 'light';
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = t === 'ink' ? INK_BG : PAPER_BG;
  try { localStorage.setItem('aob-theme', t); } catch {}
  paintTheme();
  themeListeners.forEach((f) => f());
});
paintTheme();

document.querySelectorAll('[data-grid-back]').forEach((a) => {
  onPlainClick(a, (e) => {
    e.preventDefault();
    leaveWithDossier(a.getAttribute('href'), {rootEl: root, className: 'leaving', mode: 'tuck', duration: 170});
  });
});
consumeDossierTransit();
if (!reduced) { root.classList.add('enter'); setTimeout(() => root.classList.remove('enter'), 920); }

document.querySelectorAll('.mode-link').forEach((a) => {
  onPlainClick(a, (e) => {
    e.preventDefault();
    leaveWithDossier(a.getAttribute('href'), {rootEl: root, className: 'leaving', mode: 'maze-watch', duration: 150});
  });
});

// ================================================================= 状态
let D = null;
let board = 'total';
let sortCol = 0;
let query = '';
let expanded = false;
const SHOW = 10;

const int = (v) => (v == null ? '—' : String(Math.round(v)));
const pct = (v) => `${Math.round(v * 100)}%`;
const one = (v) => (v == null ? '—' : v.toFixed(1));
const two = (v) => (v == null ? '—' : v.toFixed(2));

const BOARDS = {
  total: {
    name: '总榜', score: '综合分', scoreFmt: int,
    note: () => '综合分把双人与四人的榜内名次分别归一到 0–100，再按两个模式的参赛场数加权。',
    cols: [
      {label: '综合分', get: (b) => b.total.score, fmt: int, title: '双人与四人归一名次按场数加权'},
      {label: '双人分', get: (b) => (b.duel.played ? b.duel.rating : null), fmt: int, cls: 'sub'},
      {label: '四人场均', get: (b) => (b.ffa.played ? b.ffa.avgPoints : null), fmt: two, cls: 'sub'},
      {label: '总击杀/局', get: (b) => (b.total.played ? b.total.killsPerMatch : null), fmt: one},
      {label: '总场数', get: (b) => b.total.played || null, fmt: int, cls: 'gp'},
    ],
    meta: (b) => `<span class="pod-meta-l"><span class="pm-item"><em>双人</em><b>${int(b.duel.rating)}</b></span><span class="pm-item"><em>四人</em><b>${two(b.ffa.avgPoints)}</b></span></span><span class="pod-meta-r"><span class="pm-item"><b>${one(b.total.killsPerMatch)}</b><em>杀/局</em></span><span class="pm-item"><b>${b.total.played}</b><em>场</em></span></span>`,
  },
  duel: {
    name: '双人', score: '排位分', scoreFmt: int,
    note: () => '一对一单挑的 Elo 排位分。反弹杀表示击杀里经墙面反弹命中的比例。',
    cols: [
      {label: '排位分', get: (b) => (b.duel.played ? b.duel.rating : null), fmt: int},
      {label: '胜率', get: (b) => (b.duel.played ? b.duel.winRate : null), fmt: pct, cls: 'rate'},
      {label: '场均击杀', get: (b) => (b.duel.played ? b.duel.killsPerMatch : null), fmt: one},
      {label: '反弹杀', get: (b) => (b.duel.played ? b.duel.bounceShare : null), fmt: pct, title: '击杀里靠撞墙反弹打中的比例'},
      {label: '场数', get: (b) => b.duel.played || null, fmt: int, cls: 'gp'},
    ],
    meta: (b) => `<span class="pod-meta-l"><span class="pm-item"><b>${pct(b.duel.winRate)}</b><em>胜率</em></span><span class="pm-item"><b>${one(b.duel.killsPerMatch)}</b><em>杀/局</em></span><span class="pm-item"><b>${pct(b.duel.bounceShare)}</b><em>反弹</em></span></span><span class="pod-meta-r"><span class="pm-item"><b>${b.duel.played}</b><em>场</em></span></span>`,
  },
  ffa: {
    name: '四人', score: '场均分', scoreFmt: two,
    note: () => '四人乱斗每局按名次记 3/2/1/0 分并取平均；夺冠率是拿第一的场次占比。',
    cols: [
      {label: '场均分', get: (b) => (b.ffa.played ? b.ffa.avgPoints : null), fmt: two},
      {label: '夺冠率', get: (b) => (b.ffa.played ? b.ffa.crownRate : null), fmt: pct, cls: 'rate'},
      {label: '场均击杀', get: (b) => (b.ffa.played ? b.ffa.killsPerMatch : null), fmt: one},
      {label: '反弹杀', get: (b) => (b.ffa.played ? b.ffa.bounceShare : null), fmt: pct, title: '击杀里靠撞墙反弹打中的比例'},
      {label: '场数', get: (b) => b.ffa.played || null, fmt: int, cls: 'gp'},
    ],
    meta: (b) => `<span class="pod-meta-l"><span class="pm-item"><b>${pct(b.ffa.crownRate)}</b><em>夺冠</em></span><span class="pm-item"><b>${one(b.ffa.killsPerMatch)}</b><em>杀/局</em></span><span class="pm-item"><b>${pct(b.ffa.bounceShare)}</b><em>反弹</em></span></span><span class="pod-meta-r"><span class="pm-item"><b>${b.ffa.firsts}/${b.ffa.played}</b><em>第一</em></span></span>`,
  },
};

// ================================================================= 排行榜
const nameHtml = (b, {callsign = false} = {}) => `<b class="nm">${esc(b.model)}</b>${callsign && b.title ? `<span class="cs">${esc(b.tier || b.title)}</span>` : ''}`;
const ranked = () => D.bots.filter((b) => b.rank[board] != null).sort((a, b) => a.rank[board] - b.rank[board]);

function moveBoardThumb({instant = false} = {}) {
  const thumb = $('#board-thumb');
  const active = $('#board-seg button[aria-selected="true"]');
  if (!thumb || !active) return;
  if (instant) thumb.style.transition = 'none';
  thumb.style.width = `${active.offsetWidth}px`;
  thumb.style.transform = `translateX(${active.offsetLeft}px)`;
  thumb.classList.add('on');
  if (instant) {
    void thumb.offsetWidth;
    thumb.style.transition = '';
  }
}
window.addEventListener('resize', () => moveBoardThumb({instant: true}));
document.fonts?.ready?.then(() => moveBoardThumb({instant: true}));

let swapTimer = 0;
function triggerBoardSwap() {
  if (reduced) return;
  const stage = $('#board-stage');
  if (!stage) return;
  clearTimeout(swapTimer);
  stage.classList.remove('swap');
  void stage.offsetWidth;
  stage.classList.add('swap');
  swapTimer = setTimeout(() => stage.classList.remove('swap'), 520);
}

function renderBoard({animate = false} = {}) {
  const B = BOARDS[board];
  document.querySelectorAll('#board-seg button').forEach((x) => x.setAttribute('aria-selected', String(x.dataset.board === board)));
  moveBoardThumb({instant: !animate});
  $('#board-note').textContent = B.note(D);

  const top = ranked().slice(0, 3);
  $('#podium').innerHTML = top.map((b) => {
    const r = b.rank[board];
    return `<li class="pod p${r}"><button type="button" data-id="${esc(b.id)}">
      <div class="pod-top"><span class="pod-rank">NO.${String(r).padStart(2, '0')}</span><span class="pod-hint">档案 →</span></div>
      <div class="pod-mid">
        ${markHtml(b)}
        <div class="pod-who"><span class="pod-name">${nameHtml(b)}</span></div>
        <span class="pod-score" title="${esc(B.score)}">${B.scoreFmt(BOARD_SCORE[board](b))}</span>
      </div>
      <div class="pod-meta">${B.meta(b, D)}</div>
    </button></li>`;
  }).join('');

  // colgroup 锁死名次、分数和数值列宽；切换三张榜时「模型」列左锚点不移动。
  $('#rank-cols').innerHTML = `<col class="c-rk"><col class="c-bot">${B.cols.map((c, i) => `<col class="${i === 0 ? 'c-score-h' : 'c-num'}">`).join('')}<col class="c-go">`;
  $('#rank-head').innerHTML = `<tr><th class="c-rk">名次</th><th class="c-bot">模型</th>${B.cols.map((c, i) => `<th class="c-num ${i === 0 ? 'c-score-h ' : ''}${c.cls || ''}"${i === sortCol ? ' aria-sort="descending"' : ''}${c.title ? ` title="${esc(c.title)}"` : ''}>${c.cls === 'gp' ? c.label : `<button type="button" data-col="${i}">${c.label}</button>`}</th>`).join('')}<th class="c-go" aria-hidden="true"></th></tr>`;
  renderRows();
  if (animate) triggerBoardSwap();
}

function renderRows() {
  const B = BOARDS[board], col = B.cols[sortCol];
  const q = query.trim().toLowerCase();
  let list = D.bots.filter((b) => !q || b.model.toLowerCase().includes(q) || b.name.toLowerCase().includes(q) || b.id.toLowerCase().includes(q));
  list.sort((a, b) => {
    const va = col.get(a), vb = col.get(b);
    if ((va == null) !== (vb == null)) return va == null ? 1 : -1;
    return (vb ?? 0) - (va ?? 0) || (a.rank[board] ?? 99) - (b.rank[board] ?? 99);
  });

  const scores = D.bots.map((b) => B.cols[0].get(b)).filter((v) => v != null);
  const hi = scores.length ? Math.max(...scores) : 1;
  const lo = scores.length ? Math.min(...scores) : 0;
  const floor = lo - Math.max(board === 'ffa' ? 0.12 : 8, (hi - lo) * 0.14);

  const plain = !q && sortCol === 0;
  $('#podium').hidden = !plain;
  if (plain) list = list.filter((b) => !(b.rank[board] <= 3));
  const all = list.length, cut = plain && !expanded ? Math.max(0, SHOW - 3) : all;
  const body = $('#rank-body');
  body.innerHTML = list.length ? list.slice(0, cut).map((b) => `<tr data-id="${esc(b.id)}" tabindex="0">
      <td class="c-rk">${b.rank[board] != null ? String(b.rank[board]).padStart(2, '0') : '—'}</td>
      <td class="c-bot"><div class="bot-cell">${markHtml(b)}<span class="bot-names">${nameHtml(b, {callsign: true})}</span></div></td>
      ${B.cols.map((c, i) => {
        const v = c.get(b);
        if (i === 0) {
          const pctW = v != null ? Math.max(8, Math.min(100, Math.round(((v - floor) / Math.max(1e-6, hi - floor)) * 100))) : 0;
          return `<td class="c-num c-score" data-label="${esc(c.label)}"><div class="score-wrap"><span class="score-bar" aria-hidden="true"><i style="width:${pctW}%"></i></span><span class="score-num">${v == null ? '—' : c.fmt(v)}</span></div></td>`;
        }
        return `<td class="c-num ${c.cls || ''}" data-label="${esc(c.label)}">${v == null ? '—' : c.fmt(v)}</td>`;
      }).join('')}
      <td class="c-go" aria-hidden="true"><span class="row-go">→</span></td>
    </tr>`).join('') : `<tr><td class="th-empty-row" colspan="${B.cols.length + 3}">没有匹配的模型</td></tr>`;
  const more = $('#board-more');
  more.hidden = !plain || all <= SHOW - 3;
  more.textContent = expanded ? '收起 ↑' : `展开全部 ${D.bots.length} 个模型 ↓`;
}

$('#board-seg').addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-board]');
  if (!btn || btn.dataset.board === board) return;
  board = btn.dataset.board; sortCol = 0;
  renderBoard({animate: true});
});
$('#rank-head').addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-col]');
  if (!btn) return;
  sortCol = Number(btn.dataset.col);
  renderBoard();
});
$('#rank-search').addEventListener('input', (e) => { query = e.target.value; renderRows(); });
$('#board-more').addEventListener('click', () => { expanded = !expanded; renderRows(); });
$('#podium').addEventListener('click', (e) => { const b = e.target.closest('[data-id]'); if (b) openDrawer(b.dataset.id); });
$('#rank-body').addEventListener('click', (e) => { const tr = e.target.closest('tr[data-id]'); if (tr) openDrawer(tr.dataset.id); });
$('#rank-body').addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' && e.key !== ' ') return;
  const tr = e.target.closest('tr[data-id]');
  if (tr) { e.preventDefault(); openDrawer(tr.dataset.id); }
});

// ================================================================= 抽屉：模型详情
const drawer = $('#drawer');
let cur = null, radarMode = 'ffa', lastFocus = null;

const CX = 170, CY = 130, R = 84;
const polar = (i, v) => { const a = -Math.PI / 2 + (i * Math.PI * 2) / 5; return [CX + Math.cos(a) * R * v, CY + Math.sin(a) * R * v]; };
const poly = (vals) => vals.map((v, i) => polar(i, v).map((n) => n.toFixed(1)).join(',')).join(' ');
let radarNow = [0, 0, 0, 0, 0], radarRaf = 0;

function initRadar() {
  const rings = [1, 0.75, 0.5, 0.25].map((lv, k) => `<polygon points="${poly([lv, lv, lv, lv, lv])}" fill="${k ? 'none' : 'var(--screen)'}" stroke="var(--rule)" stroke-opacity="${k ? 0.3 : 0.6}"/>`).join('');
  const spokes = AXES.map((_, i) => { const [x, y] = polar(i, 1); return `<line x1="${CX}" y1="${CY}" x2="${x.toFixed(1)}" y2="${y.toFixed(1)}" stroke="var(--rule)" stroke-opacity=".3"/>`; }).join('');
  const labels = AXES.map((ax, i) => {
    const [x, y] = polar(i, 1.25);
    const anchor = Math.abs(x - CX) < 8 ? 'middle' : x > CX ? 'start' : 'end';
    const yn = i === 0 ? y - 8 : (i === 2 || i === 3 ? y + 4 : y - 4);
    return `<g class="rd-ax" data-axis="${i}"><text class="rd-name" x="${x.toFixed(1)}" y="${yn.toFixed(1)}" text-anchor="${anchor}">${ax.name}</text>
      <text class="rd-val" data-v="${i}" x="${x.toFixed(1)}" y="${(yn + 15).toFixed(1)}" text-anchor="${anchor}">—</text>
      <rect x="${(anchor === 'middle' ? x - 34 : anchor === 'start' ? x - 4 : x - 64).toFixed(1)}" y="${(yn - 14).toFixed(1)}" width="68" height="34" fill="transparent"/></g>`;
  }).join('');
  $('#radar-svg').innerHTML = `${rings}${spokes}
    <polygon id="rd-avg" fill="var(--ink)" fill-opacity=".06" stroke="var(--ink)" stroke-opacity=".6" stroke-width="1.3" stroke-dasharray="4 3"/>
    <polygon id="rd-cur" fill="var(--accent)" fill-opacity=".2" stroke="var(--accent)" stroke-width="1.9" stroke-linejoin="round"/>
    ${AXES.map((_, i) => `<circle data-dot="${i}" r="3.3" fill="var(--accent)" stroke="var(--sheet)" stroke-width="1.5"/>`).join('')}${labels}`;
  const readout = $('#radar-readout'), legend = readout.innerHTML;
  $('#radar-svg').querySelectorAll('.rd-ax').forEach((g) => {
    const i = Number(g.dataset.axis);
    g.addEventListener('pointerenter', () => {
      const m = cur && cur[radarMode];
      if (!m || !m.played) return;
      const ax = AXES[i];
      readout.textContent = `${ax.name}：${ax.desc}。本车 ${ax.short(ax.get(m))}，全榜均 ${ax.short(D.league[radarMode].avgRaw[i])}，第 ${m.axisRank[i]} 名`;
    });
    g.addEventListener('pointerleave', () => { readout.innerHTML = legend; });
  });
}
function paintRadar(vals) {
  $('#rd-cur').setAttribute('points', poly(vals));
  vals.forEach((v, i) => { const [x, y] = polar(i, v); const d = document.querySelector(`[data-dot="${i}"]`); d.setAttribute('cx', x.toFixed(1)); d.setAttribute('cy', y.toFixed(1)); });
}
function showRadar() {
  const m = cur[radarMode];
  document.querySelectorAll('#dw-mode button').forEach((x) => x.setAttribute('aria-pressed', String(x.dataset.mode === radarMode)));
  $('#rd-avg').setAttribute('points', poly(D.league[radarMode].avg));
  $('#radar-empty').hidden = m.played > 0;
  AXES.forEach((ax, i) => { document.querySelector(`[data-v="${i}"]`).textContent = m.played ? `第 ${m.axisRank[i]} · ${ax.short(ax.get(m))}` : '—'; });
  const target = m.radar, from = radarNow.slice(), t0 = performance.now();
  cancelAnimationFrame(radarRaf);
  const step = (now) => {
    const p = reduced ? 1 : Math.min(1, (now - t0) / 320), k = 1 - (1 - p) ** 3;
    radarNow = from.map((v, i) => v + (target[i] - v) * k);
    paintRadar(radarNow);
    if (p < 1) radarRaf = requestAnimationFrame(step);
  };
  radarRaf = requestAnimationFrame(step);
  const recBox = $('#dw-stats');
  if (m.played) {
    recBox.hidden = false;
    recBox.innerHTML = `<span>平均决策<strong>${m.avgMs.toFixed(2)} ms</strong></span><span>误伤率<strong>${pct(m.selfShare)}</strong></span>`;
  } else {
    recBox.hidden = true;
    recBox.innerHTML = '';
  }
}

function rankText(r) { return r === 1 ? '第一' : r ? `第 ${r}` : '—'; }
function fillDrawer(b) {
  cur = b;
  $('#dw-mark').innerHTML = markInner(b);
  $('#dw-name').innerHTML = nameHtml(b);
  $('#dw-ranks').textContent = [`总榜${rankText(b.rank.total)}`, `双人${rankText(b.rank.duel)}`, `四人${rankText(b.rank.ffa)}`, b.tier || '迷宫坦克'].join(' · ');
  const tile = (k, v, sub, on) => `<div class="${on ? 'on' : ''}"><dt>${k}</dt><dd>${v}</dd><span>${sub}</span></div>`;
  $('#dw-scores').innerHTML = `<dl>${[
    tile('双人排位分', b.duel.played ? int(b.duel.rating) : '—', `${b.duel.played} 场`, board === 'duel'),
    tile('四人场均分', b.ffa.played ? two(b.ffa.avgPoints) : '—', `${b.ffa.firsts}/${b.ffa.played} 夺冠`, board === 'ffa'),
    tile('总对局', int(b.total.played), `${one(b.total.killsPerMatch)} 击杀/局`, board === 'total'),
  ].join('')}</dl>`;
  radarMode = board === 'duel' ? 'duel' : 'ffa';
  const playBtn = $('#dw-play');
  if (playBtn) playBtn.href = `/maze/play/?seat=${encodeURIComponent(b.id)}&mode=${board === 'ffa' ? 'ffa' : 'duel'}`;
  showRadar();
}

function openDrawer(id, {push = true} = {}) {
  const b = D.bots.find((x) => x.id === id);
  if (!b) return;
  fillDrawer(b);
  document.querySelectorAll('#rank-body tr, #podium [data-id]').forEach((x) => x.classList.toggle('selected', x.dataset.id === id));
  if (!drawer.open) {
    lastFocus = document.activeElement;
    drawer.showModal();
    drawer.classList.remove('closing');
    $('#dw-close').focus();
  }
  drawer.querySelector('.dw-in').scrollTop = 0;
  if (push) history.replaceState(null, '', `#model=${encodeURIComponent(id)}`);
}
function closeDrawer() {
  if (!drawer.open || drawer.classList.contains('closing')) return;
  const done = () => { drawer.close(); drawer.classList.remove('closing'); lastFocus?.focus?.(); };
  history.replaceState(null, '', location.pathname + location.search);
  document.querySelectorAll('.selected').forEach((x) => x.classList.remove('selected'));
  if (reduced) return done();
  drawer.classList.add('closing');
  setTimeout(done, 200);
}
$('#dw-close').addEventListener('click', closeDrawer);
drawer.addEventListener('cancel', (e) => { e.preventDefault(); closeDrawer(); });
drawer.addEventListener('click', (e) => { if (e.target === drawer) closeDrawer(); });
$('#dw-mode').addEventListener('click', (e) => { const x = e.target.closest('button'); if (x && cur) { radarMode = x.dataset.mode; showRadar(); } });
window.addEventListener('hashchange', () => {
  const m = /^#model=(.+)$/.exec(location.hash);
  if (m) openDrawer(decodeURIComponent(m[1]), {push: false}); else closeDrawer();
});

// ================================================================= 玩法卡
function readColors(rgba) {
  const cs = getComputedStyle(html), v = (k) => cs.getPropertyValue(k).trim();
  const ink = v('--ink'), accent = v('--accent'), dark = html.dataset.theme === 'ink';
  return {ink, accent, dark, faint: v('--faint'), bg: v('--screen'), accentText: v('--accent-text') || accent,
    font: 'MiSans, "Microsoft YaHei", sans-serif',
    grid: rgba(ink, dark ? 0.11 : 0.1), hatch: rgba(ink, 0.3),
    brick: rgba(ink, dark ? 0.3 : 0.24), steel: rgba(ink, dark ? 0.4 : 0.8), wall: rgba(ink, 0.88),
    trail0: rgba(ink, dark ? 0.2 : 0.17), trail1: rgba(accent, dark ? 0.3 : 0.26),
    live0: rgba(ink, 0.6), live1: rgba(accent, 0.75)};
}

// 双人卡、四人卡的预览：各播这个模式的第一场示例对局（/showcase/，浏览器里用同一份引擎重算），点卡进观战室看同一场
async function startPreview(kind) {
  const card = $(`#mode-${kind}`), link = card.querySelector('.mode-link');
  try {
    const {loadMaze, ReplayStage, rgba} = await import('/machine/replays.js');
    const rp = await loadMaze(null, {k: 0, modes: [kind === 'ffa' ? 'maze-ffa' : 'maze-duel']});
    const stage = new ReplayStage($(`#pv-${kind}`), {reduced});
    stage.reserve = {top: 8, bottom: 8};
    stage.setColors(readColors(rgba));
    themeListeners.push(() => stage.setColors(readColors(rgba)));
    document.fonts?.ready?.then(() => stage.paint());
    stage.show(rp);
    $(`#pv-${kind}`).classList.add('on');
    $(`#live-${kind}`).hidden = false;
    link.href = `/maze/watch/?mode=${kind}&replay=${encodeURIComponent(rp.id)}`;
  } catch (e) {
    console.warn(`${kind === 'ffa' ? '四人' : '双人'}卡的预览放不出来`, e);
    card.querySelector('.tk-board').classList.add('empty');
  }
}

function fillModeCards() {
  const top = (bd) => D.bots.find((b) => b.rank[bd] === 1);
  const setChamp = (m, nameHtml, val) => { const el = $(`#champ-${m}`); el.querySelector('.tk-champ-name').innerHTML = nameHtml; el.querySelector('.tk-champ-val').textContent = val; };
  const champBtn = (b, bd, tip) => `<button type="button" class="mode-champ" data-id="${esc(b.id)}" data-board="${bd}" title="${esc(tip)}">${esc(b.model)}</button>`;
  const nf = (n) => n.toLocaleString('zh-CN');

  const d = top('duel');
  if (d) setChamp('duel', champBtn(d, 'duel', `${d.duel.played} 场 · 胜率 ${pct(d.duel.winRate)}`), `${int(d.duel.rating)} 分`);
  const f = top('ffa');
  if (f) setChamp('ffa', champBtn(f, 'ffa', `${f.ffa.firsts}/${f.ffa.played} 次第一 · 夺冠率 ${pct(f.ffa.crownRate)}`), `${two(f.ffa.avgPoints)} 场均`);

  $('#fact-duel-a').textContent = String(D.active.duel || D.entrants);
  $('#fact-duel-b').textContent = nf(D.counts.duel);
  $('#fact-duel-c').textContent = d ? nf(d.duel.played) : '—';
  $('#fact-ffa-a').textContent = String(D.active.ffa || D.entrants);
  $('#fact-ffa-b').textContent = nf(D.counts.ffa);
  $('#fact-ffa-c').textContent = f ? `${f.ffa.firsts}/${f.ffa.played}` : '—';
}

document.querySelector('.th-modes').addEventListener('click', (e) => {
  const champ = e.target.closest('.mode-champ');
  if (!champ) return;
  e.preventDefault();
  e.stopPropagation();
  const changed = board !== champ.dataset.board;
  board = champ.dataset.board; sortCol = 0;
  renderBoard({animate: changed});
  openDrawer(champ.dataset.id);
});

function scrollToRankings({delay = 0} = {}) {
  const el = $('#rankings');
  if (!el) return;
  const run = () => {
    const top = Math.max(0, el.getBoundingClientRect().top + window.scrollY - 20);
    window.scrollTo({top, behavior: reduced ? 'auto' : 'smooth'});
  };
  if (delay > 0 && !reduced) setTimeout(run, delay); else run();
}
document.querySelectorAll('a[href="#rankings"]').forEach((a) => {
  a.addEventListener('click', (e) => {
    e.preventDefault();
    scrollToRankings();
  });
});

// ================================================================= 启动
async function boot() {
  initRadar();
  D = await loadMazeData();
  $('#stat-matches').textContent = D.counts.total.toLocaleString('zh-CN');
  $('#stat-bots').textContent = String(D.entrants);
  fillModeCards();
  renderBoard();
  const m = /^#model=(.+)$/.exec(location.hash);
  if (m) openDrawer(decodeURIComponent(m[1]), {push: false});
  const params = new URLSearchParams(location.search);
  if (params.get('go') === 'rankings' || location.hash === '#rankings') {
    if (params.get('go') === 'rankings') {
      params.delete('go');
      const qs = params.toString();
      history.replaceState(null, '', location.pathname + (qs ? `?${qs}` : '') + location.hash);
    }
    scrollToRankings({delay: 220});
  }
  startPreview('duel');
  startPreview('ffa');
}

if (!legacyReplay) {
  boot().catch((e) => {
    console.warn('迷宫坦克数据读不出来', e);
    $('#rank-body').innerHTML = '<tr><td class="th-empty-row">榜单数据暂时读不出来</td></tr>';
  });
}

window.__mazeLobby = {get data() { return D; }, renderBoard};
