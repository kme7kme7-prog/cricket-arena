// 坦克大战大厅：
//   上面三张玩法卡（双人、四人卡里循环播最新一局，点进观战室；自由对战去 /tanks/play/）
//   中间排行榜：总榜 / 双人 / 四人，前三名领奖台 + 第 4–10 名的表，可展开全部
//   点任意模型从右侧滑出抽屉：三个分数、能力雷达（双人 / 四人）、具体数据、历史对局
// 数据都从 ./data.js 来（双人榜暂为占位数据，见那个文件的说明）。

import {loadTankData, hydrateTankMatches, AXES, BOARD_SCORE, MAPS, esc, markHtml, markInner, dateShort} from './data.js';
import {consumeDossierTransit, leaveWithDossier, onPlainClick} from '/transit.js';
import {listShowcase} from '/showcase/showcase.js';

const html = document.documentElement;
const root = document.getElementById('th-root');
const $ = (s) => document.querySelector(s);
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
const PAPER_BG = '#e8e4da', INK_BG = '#1a1917';

// 旧链接：/tanks/?replay=… 转去观战室，/tanks/#lab 转去自由对战
const initParams = new URLSearchParams(location.search);
if (initParams.get('replay') || initParams.get('local') === '1') location.replace('/tanks/watch/' + location.search);
if (location.hash === '#lab') location.replace('/tanks/play/');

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
consumeDossierTransit('tanks-enter');
if (!reduced) { root.classList.add('enter'); setTimeout(() => root.classList.remove('enter'), 920); }

$('#open-guide').addEventListener('click', () => $('#guide-dialog').showModal());
$('#open-rules').addEventListener('click', () => $('#help-dialog').showModal());
for (const d of document.querySelectorAll('.th-dialog')) {
  d.querySelector('[data-close]').addEventListener('click', () => d.close());
  d.addEventListener('click', (e) => { if (e.target === d) d.close(); });
}

const watchUrl = (id, focus) => `/tanks/watch/?replay=${encodeURIComponent(id)}${focus ? `&focus=${encodeURIComponent(focus)}` : ''}`;
function goWatch(id, focus) {
  leaveWithDossier(watchUrl(id, focus), {rootEl: root, className: 'leaving', mode: 'tanks-watch', duration: 150});
}

// ================================================================= 状态
let D = null;              // loadTankData() 的结果
let board = 'total';       // 当前榜
let sortCol = 0;           // 当前榜按第几列排（0 = 榜单分数）
let query = '';
let expanded = false;      // 表格是否展开到全部
const SHOW = 10;           // 默认列到第几名

const int = (v) => (v == null ? '—' : String(Math.round(v)));
const pct = (v) => `${Math.round(v * 100)}%`;
const one = (v) => v.toFixed(1);
// 每个榜的列：第一列是榜单分数；get 返回 null 表示没成绩
const BOARDS = {
  total: {
    name: '总榜', score: '总分',
    note: (d) => `总分 = 双人分和四人分按场数加权平均。${d.duelIsPlaceholder ? '双人部分目前是占位数据。' : ''}`,
    cols: [
      {label: '总分', get: (b) => b.total.score, fmt: int, title: '双人分 × 双人场数 + 四人分 × 四人场数，再除以总场数'},
      {label: '双人', get: (b) => (b.duel.played ? b.duel.elo : null), fmt: int, cls: 'sub'},
      {label: '四人', get: (b) => (b.brawl.played ? b.brawl.elo : null), fmt: int, cls: 'sub'},
      {label: '胜率', get: (b) => (b.total.played ? b.total.winRate : null), fmt: pct, cls: 'rate'},
      {label: '场数', get: (b) => b.total.played || null, fmt: int, cls: 'gp'},
    ],
    meta: (b, d) => `<span class="pod-meta-l"><span class="pm-item${d.duelIsPlaceholder ? ' dim' : ''}"${d.duelIsPlaceholder ? ' title="双人部分为占位数据"' : ''}><em>双人</em><b>${int(b.duel.elo)}</b></span><span class="pm-item"><em>四人</em><b>${int(b.brawl.elo)}</b></span></span><span class="pod-meta-r"><span class="pm-item"><b>${pct(b.total.winRate)}</b><em>胜率</em></span><span class="pm-item"><b>${b.total.played}</b><em>场</em></span></span>`,
  },
  duel: {
    name: '双人', score: '排位分',
    note: (d) => (d.duelIsPlaceholder ? '双人榜目前是占位数据，接上后端后替换成真实成绩。' : '一对一单挑的排位分。'),
    cols: [
      {label: '排位分', get: (b) => (b.duel.played ? b.duel.elo : null), fmt: int},
      {label: '胜率', get: (b) => (b.duel.played ? b.duel.winRate : null), fmt: pct, cls: 'rate'},
      {label: '场均击杀', get: (b) => (b.duel.played ? b.duel.kpm : null), fmt: one},
      {label: '场数', get: (b) => b.duel.played || null, fmt: int, cls: 'gp'},
    ],
    meta: (b) => `<span class="pod-meta-l"><span class="pm-item"><b>${pct(b.duel.winRate)}</b><em>胜率</em></span><span class="pm-item"><b>${one(b.duel.kpm)}</b><em>杀/局</em></span></span><span class="pod-meta-r"><span class="pm-item"><b>${b.duel.played}</b><em>场</em></span></span>`,
  },
  brawl: {
    name: '四人', score: '排位分',
    note: () => '四人混战的真实排位分，满 12 场正式定级。夺冠率是拿第一的场次占比。',
    cols: [
      {label: '排位分', get: (b) => (b.brawl.played ? b.brawl.elo : null), fmt: int},
      {label: '夺冠率', get: (b) => (b.brawl.played ? b.brawl.winRate : null), fmt: pct, cls: 'rate'},
      {label: '场均击杀', get: (b) => (b.brawl.played ? b.brawl.kpm : null), fmt: one},
      {label: '存活率', get: (b) => (b.brawl.played ? b.brawl.surv : null), fmt: pct},
      {label: '场数', get: (b) => b.brawl.played || null, fmt: int, cls: 'gp'},
    ],
    meta: (b) => `<span class="pod-meta-l"><span class="pm-item"><b>${pct(b.brawl.winRate)}</b><em>夺冠</em></span><span class="pm-item"><b>${one(b.brawl.kpm)}</b><em>杀/局</em></span><span class="pm-item"><b>${pct(b.brawl.surv)}</b><em>存活</em></span></span><span class="pod-meta-r"><span class="pm-item"><b>${b.brawl.played}</b><em>场</em></span></span>`,
  },
};

// ================================================================= 排行榜
const nameHtml = (b, {callsign = false} = {}) => `<b class="nm">${esc(b.model)}</b>${b.effort && b.effort !== 'high' ? `<span class="eff">${esc(b.effort)}</span>` : ''}${callsign && b.name && b.name !== b.model ? `<span class="cs">${esc(b.name)}</span>` : ''}`;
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

  // 前三名：紧凑横向档案卡（01 → 02 → 03，左身份右分数底摘要）
  const top = ranked().slice(0, 3);
  $('#podium').innerHTML = top.map((b) => {
    const r = b.rank[board];
    const cs = b.name && b.name !== b.model ? `<span class="pod-callsign">${esc(b.name)}</span>` : '';
    return `<li class="pod p${r}"><button type="button" data-id="${esc(b.id)}">
      <div class="pod-top"><span class="pod-rank">NO.${String(r).padStart(2, '0')}</span><span class="pod-hint">档案 →</span></div>
      <div class="pod-mid">
        ${markHtml(b)}
        <div class="pod-who"><span class="pod-name">${nameHtml(b)}</span>${cs}</div>
        <span class="pod-score" title="${esc(B.score)}">${int(BOARD_SCORE[board](b))}</span>
      </div>
      <div class="pod-meta">${B.meta(b, D)}</div>
    </button></li>`;
  }).join('');

  // 用 colgroup 锁死名次和数值列宽，切总榜 / 双人 / 四人时「模型」列左锚点纹丝不动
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
  // 计算当前榜分数极值，用来画内嵌 Elo 视觉条
  const scores = D.bots.map((b) => B.cols[0].get(b)).filter((v) => v != null);
  const hi = scores.length ? Math.max(...scores) : 2500;
  const lo = scores.length ? Math.min(...scores) : 1500;
  const floor = lo - Math.max(40, (hi - lo) * 0.14);

  // 默认排序、没在搜索时：前三名已经在领奖台上，表从第 4 名开始，先列到第 10 名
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
        const isPh = board === 'total' && c.label === '双人' && D.duelIsPlaceholder;
        if (i === 0) {
          const pctW = v != null ? Math.max(8, Math.min(100, Math.round(((v - floor) / Math.max(1, hi - floor)) * 100))) : 0;
          return `<td class="c-num c-score" data-label="${esc(c.label)}"><div class="score-wrap"><span class="score-bar" aria-hidden="true"><i style="width:${pctW}%"></i></span><span class="score-num">${v == null ? '—' : c.fmt(v)}</span></div></td>`;
        }
        return `<td class="c-num ${c.cls || ''}${isPh ? ' ph-col' : ''}" data-label="${esc(c.label)}"${isPh ? ' title="双人部分目前为占位数据"' : ''}>${v == null ? '—' : c.fmt(v)}</td>`;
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
let cur = null, radarMode = 'brawl', histMode = 'total', histShow = 5, lastFocus = null;

// 雷达：五边形，轴名下面写「第 n · 原始值」，悬停轴名在下方读数里解释含义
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
  // 五维数值已在雷达顶点展示，下方只留一条紧凑战绩摘要，腾出空间给历史对局
  const recBox = $('#dw-stats');
  if (m.played) {
    recBox.hidden = false;
    recBox.innerHTML = `<span>战绩<strong>${m.wins} 胜 ${m.draws ? `${m.draws} 平 ` : ''}${m.losses} 负</strong></span><span>出错率<strong>${pct(m.faultRate)}</strong></span>`;
  } else {
    recBox.hidden = true;
    recBox.innerHTML = '';
  }
}

function rankText(r) { return r === 1 ? '第一' : r ? `第 ${r}` : '—'; }
function showHistory() {
  document.querySelectorAll('#dw-hist-mode button').forEach((x) => x.setAttribute('aria-pressed', String(x.dataset.mode === histMode)));
  const list = cur[histMode].matches || [];
  const box = $('#dw-matches'), more = $('#dw-more');
  if (!list.length) {
    const emptyMsg = !D.matchesLoaded && histMode !== 'duel'
      ? '正在读取对局记录…'
      : (histMode === 'duel' ? '双人对局记录还没有接入。' : '还没有对局记录。');
    box.innerHTML = `<li class="dw-empty">${emptyMsg}</li>`;
    more.hidden = true;
    return;
  }
  box.innerHTML = list.slice(0, histShow).map(({match: m, seat: s, mode}) => {
    const others = (m.seats || []).filter((o) => o.side !== s.side).map((o) => o.name).join(' · ');
    const tag = `<span class="dm-mode">${mode === 'duel' ? '双人' : '四人'}</span>`;
    const inner = `<span class="dm-rank${s.rank === 1 ? ' win' : ''}">${rankText(s.rank)}</span>
      <span class="dm-main"><span class="dm-line">${tag}${esc(MAPS[m.mapId] || m.mapId || '坦克场')}<span class="dm-score">${s.kills ?? 0} 击毁 · ${s.points ?? 0} 分</span></span>
      <span class="dm-opps">对手 ${esc(others || '—')}</span></span>
      <span class="dm-time">${dateShort(m.at)}</span>`;
    return `<li><div class="dm">${inner}</div></li>`;
  }).join('');
  more.hidden = list.length <= 5;
  more.textContent = histShow >= list.length ? '收起 ↑' : `再看 ${Math.min(10, list.length - histShow)} 场 ↓（共 ${list.length} 场）`;
}

function fillDrawer(b) {
  cur = b;
  $('#dw-mark').innerHTML = markInner(b);
  $('#dw-name').innerHTML = nameHtml(b);
  $('#dw-ranks').textContent = [`总榜${rankText(b.rank.total)}`, `双人${rankText(b.rank.duel)}`, `四人${rankText(b.rank.brawl)}`, `坦克 ${b.name}`].join(' · ');
  const tile = (k, v, sub, on) => `<div class="${on ? 'on' : ''}"><dt>${k}</dt><dd>${v}</dd><span>${sub}</span></div>`;
  $('#dw-scores').innerHTML = `<dl>${[
    tile('总分', int(b.total.score), `${b.total.played} 场`, board === 'total'),
    tile('双人', b.duel.played ? int(b.duel.elo) : '—', b.duel.placeholder ? '占位数据' : `${b.duel.played} 场`, board === 'duel'),
    tile('四人', b.brawl.played ? int(b.brawl.elo) : '—', b.brawl.provisional ? `定级中 ${b.brawl.played}/${b.brawl.placementGames}` : `${b.brawl.played} 场`, board === 'brawl'),
  ].join('')}</dl>`;
  radarMode = board === 'duel' ? 'duel' : 'brawl';
  histMode = 'total'; histShow = 5;
  showRadar(); showHistory();
  $('#dw-play').href = `/tanks/play/?seat=${encodeURIComponent(b.id)}`;
  linkShowcase(b);
}
// 观战室只放示例对局：这个模型上过场的示例就给一个入口，没上过就不显示
let showcaseIndex = null;
async function linkShowcase(b) {
  const btn = $('#dw-watch');
  btn.hidden = true;
  const list = await (showcaseIndex || (showcaseIndex = listShowcase('tanks').catch(() => [])));
  if (cur !== b) return;
  const hit = list.find((m) => m.seats.some((s) => s.name === b.model));
  btn.hidden = !hit;
  if (hit) { btn.href = watchUrl(hit.id, b.model); btn.dataset.mid = hit.id; btn.dataset.focus = b.model; }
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
$('#dw-hist-mode').addEventListener('click', (e) => { const x = e.target.closest('button'); if (x && cur) { histMode = x.dataset.mode; histShow = 5; showHistory(); } });
$('#dw-more').addEventListener('click', () => {
  const n = (cur[histMode].matches || []).length;
  histShow = histShow >= n ? 5 : histShow + 10;
  showHistory();
});
// 抽屉里点回放：带过场去观战室
drawer.addEventListener('click', (e) => {
  const a = e.target.closest('a[data-mid]');
  if (!a || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  e.preventDefault();
  goWatch(a.dataset.mid, a.dataset.focus);
});
window.addEventListener('hashchange', () => {
  const m = /^#model=(.+)$/.exec(location.hash);
  if (m) openDrawer(decodeURIComponent(m[1]), {push: false}); else closeDrawer();
});

// ================================================================= 玩法卡
// 四人卡：用首页那套简笔皮肤循环播最新一局（滚出屏幕自动暂停），点卡片去观战室看这一局
// 和首页回放方框用同一套颜色键（坦克皮肤要 grid / wall / brick / steel / trail / live）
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
// 双人卡、四人卡的预览：各播这个模式的第一场示例对局（/showcase/），点卡进观战室看同一场
async function startPreview(kind) {
  const card = $(`#mode-${kind}`), link = card.querySelector('.mode-link');
  try {
    const {loadTanks, ReplayStage, rgba} = await import('/machine/replays.js');
    // 缩略图去掉击杀减速、护甲-1 等小飘字弹窗和 A/B/C/D 字母牌，保持小画框干净流畅
    const rp = await loadTanks(null, {k: 0, modes: [kind === 'duel' ? 'tank-duel' : 'tank-brawl'], slowMo: false, captions: false, badges: false});
    const stage = new ReplayStage($(`#pv-${kind}`), {reduced});
    stage.reserve = {top: 8, bottom: 8};
    stage.setColors(readColors(rgba));
    themeListeners.push(() => stage.setColors(readColors(rgba)));
    document.fonts?.ready?.then(() => stage.paint());
    stage.show(rp);
    link.href = watchUrl(rp.id);
    link.dataset.mid = rp.id;
    $(`#live-${kind}`).hidden = false;
  } catch (e) {
    console.warn(`${kind === 'duel' ? '双人' : '四人'}卡的预览放不出来`, e);
    card.querySelector('.tk-board').classList.add('empty');
  }
}
function fillModeCards() {
  const top = (bd) => D.bots.find((b) => b.rank[bd] === 1);
  const setChamp = (m, nameHtml, val) => { const el = $(`#champ-${m}`); el.querySelector('.tk-champ-name').innerHTML = nameHtml; el.querySelector('.tk-champ-val').textContent = val; };
  const champBtn = (b, bd) => `<button type="button" class="mode-champ" data-id="${esc(b.id)}" data-board="${bd}">${esc(b.model)}</button>`;
  const nf = (n) => n.toLocaleString('zh-CN');
  for (const bd of ['duel', 'brawl']) {
    if (bd === 'duel' && D.duelIsPlaceholder) {
      setChamp('duel', '<span style="color:var(--faint);font-weight:500">待首局开启</span>', '—');
      continue;
    }
    const b = top(bd);
    if (b) setChamp(bd, champBtn(b, bd), `${int(b[bd].elo)} 分`);
  }
  const refBoard = D.duelIsPlaceholder ? 'brawl' : 'total';
  const [p1, p2] = [...D.bots].filter((b) => b.rank[refBoard] != null).sort((a, b) => a.rank[refBoard] - b.rank[refBoard]);
  if (p1 && p2) setChamp('free', `${esc(p1.model)} <i class="tk-vs">vs</i> ${esc(p2.model)}`, D.duelIsPlaceholder ? '四人前二' : '总榜前二');
  $('#fact-duel-a').textContent = String(D.bots.length);
  $('#fact-duel-b').textContent = D.duelIsPlaceholder ? '—' : nf(D.counts.duel);
  $('#fact-brawl-a').textContent = String(D.bots.filter((b) => b.brawl.played).length);
  $('#fact-brawl-b').textContent = nf(D.counts.brawl);
  $('#fact-free-a').textContent = String(D.bots.length);
  $('#fact-free-b').textContent = String(Object.keys(MAPS).length);
  if (D.duelIsPlaceholder) {
    const duelTab = $('#board-seg button[data-board="duel"]');
    if (duelTab) duelTab.innerHTML = '双人<span class="seg-tag">占位</span>';
  }
  // 自由对战卡：四个席位，三个放上模型图标、一个留空等你挑
  const pick = [...D.bots].sort((a, b) => (a.logo ? 0 : 1) - (b.logo ? 0 : 1) || (a.rank[refBoard] ?? 99) - (b.rank[refBoard] ?? 99))
    .filter((b, i, arr) => arr.findIndex((x) => x.logo === b.logo) === i).slice(0, 3);
  $('#free-seats').innerHTML = ['A', 'B', 'C', 'D'].map((x, i) => `<span class="fs s${i}">${pick[i] ? markInner(pick[i]) : '+'}<i>${x}</i></span>`).join('');
}document.querySelector('.th-modes').addEventListener('click', (e) => {
  const champ = e.target.closest('.mode-champ');
  if (champ) {
    e.preventDefault();
    const changed = board !== champ.dataset.board;
    board = champ.dataset.board; sortCol = 0; renderBoard({animate: changed});
    openDrawer(champ.dataset.id);
    return;
  }
  const a = e.target.closest('a[data-mid]');
  if (a && e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) { e.preventDefault(); goWatch(a.dataset.mid); }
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
  // 第一阶段：只等轻量 state + roster（~40ms），立刻把三卡 + 排行榜画出来
  D = await loadTankData();
  if (D.duelIsPlaceholder) board = 'brawl';
  $('#stat-matches').textContent = (D.counts.brawl + D.counts.duel).toLocaleString('zh-CN');
  $('#stat-bots').textContent = String(D.bots.length);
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

  // 第二阶段：后台共享拉取一次 matches，同时喂给四人卡预览和抽屉历史对局
  startPreview('duel');
  startPreview('brawl');
  showcaseIndex = listShowcase('tanks').catch(() => []);
  hydrateTankMatches(D).then(() => {
    const nf = (n) => n.toLocaleString('zh-CN');
    $('#stat-matches').textContent = nf(D.counts.brawl + D.counts.duel);
    $('#fact-brawl-b').textContent = nf(D.counts.brawl);
    if (cur && drawer.open) {
      showRadar();
      showHistory();
    }
  }).catch((e) => console.warn('后台补齐对局失败', e));
}
boot().catch((e) => {
  console.warn('坦克大战数据读不出来', e);
  $('#rank-body').innerHTML = '<tr><td class="th-empty-row">榜单数据暂时读不出来</td></tr>';
});
