// 将军棋二级入口页：
// - 与 /machine/ 共享「桌上摊牌 / 收牌归卷」跨页过渡（/transit.js）与纸墨主题
// - 拉取 /api/games 真实总数与各变体实时榜首（/api/elo, /api/ffa）
// - 三张变体卡内置轻量级真实 14×9 将军棋微型对局引擎，严格复刻 /machine/replays.js 的
//   纸墨画法（皇冠主城、三垛口城墙、45° 山体排线、兵力数字、外侧定位刻度与夺城涟漪）

import {consumeDossierTransit, leaveWithDossier, onPlainClick} from '/transit.js';
import {MODE_ORDER, MODE_LABEL, loadGeneralsData, esc, markHtml, markInner, getJson} from './data.js';

const html = document.documentElement;
const root = document.getElementById('gn-root');
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
const $ = (id) => document.getElementById(id);
const qs = (sel) => document.querySelector(sel);
const PAPER_BG = '#e8e4da', INK_BG = '#1a1917';

// ================================================================= 主题切换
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
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = t === 'ink' ? INK_BG : PAPER_BG;
  try { localStorage.setItem('aob-theme', t); } catch {}
  paintTheme();
  readBoardColors();
  renderAllMiniBoards(performance.now(), 0);
});
paintTheme();

// ================================================================= 跨页「收牌归卷」返回绑定
document.querySelectorAll('[data-grid-back]').forEach((a) => {
  onPlainClick(a, (e) => {
    const href = a.getAttribute('href');
    if (!href) return;
    e.preventDefault();
    leaveWithDossier(href, {rootEl: root, className: 'collecting', mode: 'tuck', duration: 250});
  });
});

// 抵达揭幕：纸页从正中向左右摊开三张变体档案卡
consumeDossierTransit('deal');
if (!reduced) {
  root.classList.add('enter', 'deal');
  setTimeout(() => root.classList.remove('enter', 'deal'), 920);
}

// ================================================================= 机械跳表数字
function tallyNumber(el, target, {delay = 160, dur = 300} = {}) {
  if (!el || !Number.isFinite(target)) return;
  const fmt = (v) => v.toLocaleString('zh-CN');
  if (reduced || target <= 1) {
    el.textContent = fmt(target);
    return;
  }
  const from = target >= 100 ? Math.round(target * 0.55) : target >= 10 ? Math.max(1, Math.round(target * 0.35)) : 1;
  el.textContent = fmt(from);
  const t0 = performance.now();
  const tick = (now) => {
    const elapsed = now - t0 - delay;
    if (elapsed <= 0) { requestAnimationFrame(tick); return; }
    const p = Math.min(1, elapsed / dur);
    const cur = p >= 1 ? target : Math.round(from + (target - from) * (1 - Math.pow(1 - p, 3)));
    el.textContent = fmt(cur);
    if (p < 1) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

// ================================================================= 实时数据（/api/games + 四榜排位）
function paintChamp(mode, bot) {
  const box = document.querySelector(`[data-champ="${mode}"]`);
  if (!box) return;
  const nm = box.querySelector('.gn-champ-name');
  const val = box.querySelector('.gn-champ-val');
  const row = bot?.modes?.[mode];
  if (!bot || !row || !row.played) {
    nm.textContent = '暂无定级榜首';
    nm.removeAttribute('data-model-key');
    nm.removeAttribute('data-board');
    nm.removeAttribute('tabindex');
    nm.removeAttribute('role');
    nm.title = '';
    val.textContent = '';
    return;
  }
  nm.textContent = bot.name || bot.id || '—';
  nm.title = bot.name || bot.id || '';
  nm.dataset.modelKey = bot.key;
  nm.dataset.board = mode;
  nm.setAttribute('role', 'button');
  nm.setAttribute('tabindex', '0');
  val.textContent = row.elo == null || !Number.isFinite(Number(row.elo)) ? '—' : `${Math.round(Number(row.elo))} Elo`;
}

async function loadData() {
  try {
    const data = await getJson('/api/games');
    const generals = (data.games || []).find((g) => g.id === 'generals');
    if (!generals) throw new Error('注册表里没有将军棋');

    const modes = Array.isArray(generals.modes) ? generals.modes : [];
    const byId = new Map(modes.map((m) => [m.id, m]));

    for (const id of ['standard', 'ffa', 'supply']) {
      const mode = byId.get(id);
      const entrants = document.querySelector(`[data-stat="${id}-entrants"]`);
      const matches = document.querySelector(`[data-stat="${id}-matches"]`);
      if (entrants) entrants.textContent = mode && Number.isFinite(mode.entrants) ? mode.entrants.toLocaleString('zh-CN') : '—';
      if (matches) matches.textContent = mode && Number.isFinite(mode.played) ? mode.played.toLocaleString('zh-CN') : '—';
    }

    if (Number.isFinite(generals.matches)) tallyNumber($('stat-matches'), generals.matches, {delay: 140, dur: 320});
    if (Number.isFinite(generals.entrants)) tallyNumber($('stat-entrants'), generals.entrants, {delay: 185, dur: 260});
    if ($('stat-modes')) $('stat-modes').textContent = String(modes.length || 3);

    const chips = $('rule-chips');
    if (chips && modes.length) {
      chips.innerHTML = modes
        .map((m) => `<li>${String(m.rules || '').replace(/^cricket-arena\//, '')}</li>`)
        .join('');
    }
    if ($('foot-state')) {
      $('foot-state').textContent = `本地观赛室 · 全站已记录 ${(data.totalMatches ?? 0).toLocaleString('zh-CN')} 场对局`;
    }
  } catch {
    if ($('foot-state')) $('foot-state').textContent = '本地服务未响应';
  }
}
loadData();

// ================================================================= 四榜排行榜与模型档案抽屉
let D = null;
let board = 'total';
let sortCol = 0;
let query = '';
let expanded = false;
const SHOW = 10;

const int = (v) => (v == null || !Number.isFinite(Number(v)) ? '—' : String(Math.round(Number(v))));
const pct = (v) => (v == null || !Number.isFinite(Number(v)) ? '—' : `${Math.round(v * 100)}%`);
const two = (v) => (v == null || !Number.isFinite(Number(v)) ? '—' : Number(v).toFixed(2));
const modeScore = (b, mode) => {
  const m = b.modes[mode];
  return m?.played > 0 && m.elo != null ? m.elo : null;
};
const modeItem = (b, mode) => {
  const m = b.modes[mode];
  return `<span class="pm-item${m.played ? '' : ' dim'}"><em>${MODE_LABEL[mode]}</em><b>${m.played ? int(m.elo) : '—'}</b></span>`;
};
const duelCols = (mode) => [
  {label: '排位分', get: (b) => modeScore(b, mode), fmt: int, title: `${MODE_LABEL[mode]}模式的实时 Elo`},
  {label: '胜率', get: (b) => (b.modes[mode].played ? b.modes[mode].winRate : null), fmt: pct, cls: 'rate'},
  {label: '胜场', get: (b) => (b.modes[mode].played ? b.modes[mode].wins : null), fmt: int},
  {label: '平局', get: (b) => (b.modes[mode].played ? b.modes[mode].draws : null), fmt: int},
  {label: '负场', get: (b) => (b.modes[mode].played ? b.modes[mode].losses : null), fmt: int},
  {label: '场数', get: (b) => b.modes[mode].played || null, fmt: int, cls: 'gp'},
];
const duelMeta = (mode) => (b) => {
  const m = b.modes[mode];
  return `<span class="pod-meta-l"><span class="pm-item"><b>${pct(m.winRate)}</b><em>胜率</em></span><span class="pm-item"><b>${m.wins}/${m.draws}/${m.losses}</b><em>战绩</em></span></span><span class="pod-meta-r"><span class="pm-item"><b>${m.played}</b><em>场</em></span></span>`;
};
const failedNote = (d) => (d.errors?.length ? ` ${d.errors.map((x) => MODE_LABEL[x.mode]).join('、')}榜暂时读不到。` : '');
const modeNote = (mode, note) => (d) => `${note}${d.errors?.some((x) => x.mode === mode) ? ` ${MODE_LABEL[mode]}榜暂时读不到。` : ''}`;
const duelBoard = (mode, name, note) => ({
  name,
  score: '排位分',
  note: modeNote(mode, note),
  cols: duelCols(mode),
  meta: duelMeta(mode),
});

const BOARDS = {
  total: {
    name: '总榜',
    score: '总分',
    note: (d) => `总分 = 原版、四人混战、断粮的 Elo 按各模式已赛场数加权平均；没有成绩的模式不计入。${failedNote(d)}`,
    cols: [
      {label: '总分', get: (b) => (b.total.played ? b.total.score : null), fmt: int, title: '各模式 Elo 按已赛场数加权平均'},
      {label: '原版', get: (b) => modeScore(b, 'standard'), fmt: int, cls: 'sub'},
      {label: '四人', get: (b) => modeScore(b, 'ffa'), fmt: int, cls: 'sub'},
      {label: '断粮', get: (b) => modeScore(b, 'supply'), fmt: int, cls: 'sub'},
      {label: '胜率', get: (b) => (b.total.played ? b.total.winRate : null), fmt: pct, cls: 'rate'},
      {label: '场数', get: (b) => b.total.played || null, fmt: int, cls: 'gp'},
    ],
    meta: (b) => `<span class="pod-meta-l">${modeItem(b, 'standard')}${modeItem(b, 'ffa')}${modeItem(b, 'supply')}</span><span class="pod-meta-r"><span class="pm-item"><b>${pct(b.total.winRate)}</b><em>胜率</em></span><span class="pm-item"><b>${b.total.played}</b><em>场</em></span></span>`,
  },
  standard: duelBoard('standard', '1v1 原版', '1v1 原版的真实排位分。两人正面对推，夺取主城即胜；满 12 场完成定级。'),
  ffa: {
    name: '四人混战',
    score: '排位分',
    note: modeNote('ffa', '四人混战的真实排位分。夺冠率是拿到第一名的场次占比，平均名次越小越强。'),
    cols: [
      {label: '排位分', get: (b) => modeScore(b, 'ffa'), fmt: int, title: '四人混战模式的实时 Elo'},
      {label: '夺冠率', get: (b) => (b.modes.ffa.played ? b.modes.ffa.winRate : null), fmt: pct, cls: 'rate'},
      {label: '平均名次', get: (b) => (b.modes.ffa.played ? b.modes.ffa.avgRank : null), fmt: two},
      {label: 'ms/回合', get: (b) => (b.modes.ffa.played ? b.modes.ffa.msPerTurn : null), fmt: int},
      {label: '场数', get: (b) => b.modes.ffa.played || null, fmt: int, cls: 'gp'},
    ],
    meta: (b) => {
      const m = b.modes.ffa;
      return `<span class="pod-meta-l"><span class="pm-item"><b>${pct(m.winRate)}</b><em>夺冠</em></span><span class="pm-item"><b>${two(m.avgRank)}</b><em>均名</em></span></span><span class="pod-meta-r"><span class="pm-item"><b>${m.played}</b><em>场</em></span></span>`;
    },
  },
  supply: duelBoard('supply', '断粮', '断粮模式的真实排位分。领土必须与主城连通才产兵，切断补给线常常比正面硬拼更致命。'),
};

const aliasOf = (b) => [...(b.names || [])].find((x) => x && x !== b.name) || '';
const nameHtml = (b, {callsign = false} = {}) => {
  const alias = callsign ? aliasOf(b) : '';
  return `<b class="nm">${esc(b.model)}</b>${alias ? `<span class="cs">${esc(alias)}</span>` : ''}`;
};
const ranked = () => D.bots.filter((b) => b.rank[board] != null).sort((a, b) => a.rank[board] - b.rank[board]);

function moveBoardThumb({instant = false} = {}) {
  const thumb = $('board-thumb');
  const active = qs('#board-seg button[aria-selected="true"]');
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
  const stage = $('board-stage');
  if (!stage) return;
  clearTimeout(swapTimer);
  stage.classList.remove('swap');
  void stage.offsetWidth;
  stage.classList.add('swap');
  swapTimer = setTimeout(() => stage.classList.remove('swap'), 520);
}

function renderBoard({animate = false} = {}) {
  if (!D) return;
  const B = BOARDS[board];
  if (sortCol >= B.cols.length) sortCol = 0;
  document.querySelectorAll('#board-seg button').forEach((x) => x.setAttribute('aria-selected', String(x.dataset.board === board)));
  moveBoardThumb({instant: !animate});
  $('board-note').textContent = B.note(D);

  const top = ranked().slice(0, 3);
  $('podium').innerHTML = top.map((b) => {
    const r = b.rank[board];
    const alias = aliasOf(b);
    return `<li class="pod p${r}"><button type="button" data-id="${esc(b.key)}">
      <div class="pod-top"><span class="pod-rank">NO.${String(r).padStart(2, '0')}</span><span class="pod-hint">档案 →</span></div>
      <div class="pod-mid">
        ${markHtml(b)}
        <div class="pod-who"><span class="pod-name">${nameHtml(b)}</span>${alias ? `<span class="pod-callsign">${esc(alias)}</span>` : ''}</div>
        <span class="pod-score" title="${esc(B.score)}">${int(B.cols[0].get(b))}</span>
      </div>
      <div class="pod-meta">${B.meta(b, D)}</div>
    </button></li>`;
  }).join('');

  $('rank-cols').innerHTML = `<col class="c-rk"><col class="c-bot">${B.cols.map((c, i) => `<col class="${i === 0 ? 'c-score-h' : 'c-num'}">`).join('')}<col class="c-go">`;
  $('rank-head').innerHTML = `<tr><th class="c-rk">名次</th><th class="c-bot">模型</th>${B.cols.map((c, i) => `<th class="c-num ${i === 0 ? 'c-score-h ' : ''}${c.cls || ''}"${i === sortCol ? ' aria-sort="descending"' : ''}${c.title ? ` title="${esc(c.title)}"` : ''}><button type="button" data-col="${i}">${c.label}</button></th>`).join('')}<th class="c-go" aria-hidden="true"></th></tr>`;
  renderRows();
  if (animate) triggerBoardSwap();
}

function renderRows() {
  if (!D) return;
  const B = BOARDS[board], col = B.cols[sortCol];
  const q = query.trim().toLowerCase();
  let list = D.bots.filter((b) => {
    if (!q) return true;
    const hay = [b.name, b.id, ...(b.names || []), ...(b.ids || [])].join(' ').toLowerCase();
    return hay.includes(q);
  });
  list.sort((a, b) => {
    const va = col.get(a), vb = col.get(b);
    if ((va == null) !== (vb == null)) return va == null ? 1 : -1;
    return (vb ?? 0) - (va ?? 0) || (a.rank[board] ?? 999) - (b.rank[board] ?? 999) || a.name.localeCompare(b.name, 'zh-CN');
  });

  const scores = D.bots.map((b) => B.cols[0].get(b)).filter((v) => v != null);
  const hi = scores.length ? Math.max(...scores) : 2500;
  const lo = scores.length ? Math.min(...scores) : 1500;
  const floor = lo - Math.max(40, (hi - lo) * 0.14);

  const plain = !q && sortCol === 0;
  $('podium').hidden = !plain;
  if (plain) {
    list = list.filter((b) => {
      const r = b.rank[board];
      return !(r != null && r <= 3);
    });
  }
  const all = list.length;
  const cut = plain && !expanded ? Math.max(0, SHOW - 3) : all;
  $('rank-body').innerHTML = list.length ? list.slice(0, cut).map((b) => {
    const primary = B.cols[0].get(b);
    return `<tr data-id="${esc(b.key)}" tabindex="0"${primary == null ? ' class="unplayed"' : ''}>
      <td class="c-rk">${b.rank[board] != null ? String(b.rank[board]).padStart(2, '0') : '—'}</td>
      <td class="c-bot"><div class="bot-cell">${markHtml(b)}<span class="bot-names">${nameHtml(b, {callsign: true})}</span></div></td>
      ${B.cols.map((c, i) => {
        const v = c.get(b);
        if (i === 0) {
          const pctW = v != null ? Math.max(8, Math.min(100, Math.round(((v - floor) / Math.max(1, hi - floor)) * 100))) : 0;
          return `<td class="c-num c-score" data-label="${esc(c.label)}"><div class="score-wrap"><span class="score-bar" aria-hidden="true"><i style="width:${pctW}%"></i></span><span class="score-num">${v == null ? '—' : c.fmt(v)}</span></div></td>`;
        }
        return `<td class="c-num ${c.cls || ''}" data-label="${esc(c.label)}">${v == null ? '—' : c.fmt(v)}</td>`;
      }).join('')}
      <td class="c-go" aria-hidden="true"><span class="row-go">→</span></td>
    </tr>`;
  }).join('') : `<tr><td class="gn-empty-row" colspan="${B.cols.length + 3}">没有匹配的模型</td></tr>`;

  const more = $('board-more');
  more.hidden = !plain || all <= SHOW - 3;
  more.textContent = expanded ? '收起 ↑' : `展开全部 ${D.bots.length} 个模型 ↓`;
}

$('board-seg').addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-board]');
  if (!btn || btn.dataset.board === board) return;
  board = btn.dataset.board;
  sortCol = 0;
  renderBoard({animate: true});
});
$('rank-head').addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-col]');
  if (!btn) return;
  sortCol = Number(btn.dataset.col);
  renderBoard();
});
$('rank-search').addEventListener('input', (e) => {
  query = e.target.value;
  renderRows();
});
$('board-more').addEventListener('click', () => {
  expanded = !expanded;
  renderRows();
});
$('podium').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-id]');
  if (btn) openDrawer(btn.dataset.id);
});
$('rank-body').addEventListener('click', (e) => {
  const tr = e.target.closest('tr[data-id]');
  if (tr) openDrawer(tr.dataset.id);
});
$('rank-body').addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' && e.key !== ' ') return;
  const tr = e.target.closest('tr[data-id]');
  if (tr) {
    e.preventDefault();
    openDrawer(tr.dataset.id);
  }
});

// ================================================================= 抽屉：品牌、四模式分数与 Elo 走势
const drawer = $('drawer');
let cur = null;
let trendMode = 'standard';
let lastFocus = null;

const rankText = (r) => (r ? `第${r}` : '—');
const trendDate = (v) => {
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('zh-CN', {month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit'});
};

function renderRecBar(m) {
  const box = $('dw-stats');
  if (!m?.played) {
    box.innerHTML = '<span>战绩<strong>这个模式还没有成绩</strong></span>';
    return;
  }
  const parts = [
    `<span>战绩<strong>${m.wins} 胜 ${m.draws} 平 ${m.losses} 负</strong></span>`,
    `<span>峰值<strong>${int(m.peak ?? m.elo)}</strong></span>`,
  ];
  if (trendMode === 'ffa' && m.avgRank != null) parts.push(`<span>平均名次<strong>${two(m.avgRank)}</strong></span>`);
  box.innerHTML = parts.join('');
}

function renderTrend() {
  if (!cur) return;
  document.querySelectorAll('#dw-mode button').forEach((x) => x.setAttribute('aria-pressed', String(x.dataset.mode === trendMode)));
  const m = cur.modes[trendMode];
  const svg = $('trend-svg');
  const empty = $('trend-empty');
  const rows = (m?.history || []).filter((x) => x.elo != null);

  if (!m?.played || !rows.length) {
    svg.innerHTML = '';
    empty.textContent = !m?.played ? '这个模式还没有成绩' : '这个模式还没有 Elo 历史';
    empty.hidden = false;
    renderRecBar(m);
    return;
  }
  empty.hidden = true;

  const W = 380, H = 150, L = 38, R = 14, T = 14, B = 25;
  const vals = rows.map((x) => x.elo);
  const vMin = Math.min(...vals), vMax = Math.max(...vals);
  const pad = vMin === vMax ? 8 : Math.max(4, (vMax - vMin) * 0.1);
  const lo = vMin - pad, hi = vMax + pad;
  const xAt = (i) => (rows.length === 1 ? L + (W - L - R) / 2 : L + (i * (W - L - R)) / (rows.length - 1));
  const yAt = (v) => T + ((hi - v) * (H - T - B)) / (hi - lo);
  const pts = rows.map((x, i) => [xAt(i), yAt(x.elo)]);
  const linePath = pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join(' ');
  const areaPath = pts.length > 1
    ? `${linePath} L${pts[pts.length - 1][0].toFixed(1)} ${H - B} L${pts[0][0].toFixed(1)} ${H - B} Z`
    : '';
  const mid = (vMin + vMax) / 2;
  const gridVals = vMin === vMax ? [vMin] : [vMax, mid, vMin];
  const grid = gridVals.map((v) => {
    const y = yAt(v);
    return `<line class="tr-grid" x1="${L}" x2="${W - R}" y1="${y.toFixed(1)}" y2="${y.toFixed(1)}"/><text class="tr-lbl" x="4" y="${(y + 3).toFixed(1)}">${Math.round(v)}</text>`;
  }).join('');
  const first = rows[0], last = rows[rows.length - 1];
  const delta = last.elo - first.elo;
  const end = pts[pts.length - 1], start = pts[0];
  svg.innerHTML = `<title>${esc(cur.model)} · ${MODE_LABEL[trendMode]} Elo 走势</title>
    ${grid}
    <line class="tr-axis" x1="${L}" x2="${W - R}" y1="${H - B}" y2="${H - B}"/>
    ${areaPath ? `<path class="tr-area" d="${areaPath}"/>` : ''}
    <path class="tr-line" d="${linePath}"/>
    <circle class="tr-start" cx="${start[0].toFixed(1)}" cy="${start[1].toFixed(1)}" r="2.2"/>
    <circle class="tr-dot" cx="${end[0].toFixed(1)}" cy="${end[1].toFixed(1)}" r="4"/>
    <text class="tr-delta" x="${W - R}" y="${T + 2}" text-anchor="end">${delta >= 0 ? '+' : ''}${Math.round(delta)} · ${Math.round(last.elo)}</text>
    <text class="tr-date" x="${L}" y="${H - 6}" text-anchor="start">${trendDate(first.at)}</text>
    <text class="tr-date" x="${W - R}" y="${H - 6}" text-anchor="end">${trendDate(last.at)}</text>`;
  renderRecBar(m);
}

function fillDrawer(b, {preferredMode = null} = {}) {
  cur = b;
  $('dw-mark').innerHTML = markInner(b);
  $('dw-name').textContent = b.model;
  $('dw-ranks').textContent = `总榜${rankText(b.rank.total)} · 原版${rankText(b.rank.standard)} · 四人${rankText(b.rank.ffa)} · 断粮${rankText(b.rank.supply)}`;

  const tile = (label, value, sub, on) => `<div class="${on ? 'on' : ''}"><dt>${label}</dt><dd>${value}</dd><span>${sub}</span></div>`;
  const modeTileHtml = (mode) => {
    const m = b.modes[mode];
    const sub = m.played
      ? `${m.played} 场${m.provisional ? ` <em class="prov-badge">定级 ${m.played}/${m.placementGames}</em>` : ''}`
      : '未参赛';
    return tile(MODE_LABEL[mode], m.played ? int(m.elo) : '—', sub, board === mode);
  };
  $('dw-scores').innerHTML = `<dl>${[
    tile('总分', b.total.played ? int(b.total.score) : '—', `${b.total.played} 场`, board === 'total'),
    modeTileHtml('standard'),
    modeTileHtml('ffa'),
    modeTileHtml('supply'),
  ].join('')}</dl>`;

  trendMode = preferredMode && b.modes[preferredMode]?.played
    ? preferredMode
    : (board !== 'total' && b.modes[board]?.played ? board : MODE_ORDER.find((mode) => b.modes[mode].played > 0) || 'standard');
  renderTrend();
}

function openDrawer(id, {push = true, preferredMode = null} = {}) {
  const b = D?.bots.find((x) => x.key === id || x.id === id);
  if (!b) return;
  fillDrawer(b, {preferredMode});
  document.querySelectorAll('#rank-body tr, #podium [data-id]').forEach((x) => x.classList.toggle('selected', x.dataset.id === id));
  if (!drawer.open) {
    lastFocus = document.activeElement;
    drawer.showModal();
    drawer.classList.remove('closing');
    $('dw-close').focus();
  }
  drawer.querySelector('.dw-in').scrollTop = 0;
  if (push) history.replaceState(null, '', `#model=${encodeURIComponent(id)}`);
}

function closeDrawer() {
  if (!drawer.open || drawer.classList.contains('closing')) return;
  const done = () => {
    drawer.close();
    drawer.classList.remove('closing');
    lastFocus?.focus?.();
  };
  history.replaceState(null, '', location.pathname + location.search);
  document.querySelectorAll('.selected').forEach((x) => x.classList.remove('selected'));
  if (reduced) return done();
  drawer.classList.add('closing');
  setTimeout(done, 200);
}
$('dw-close').addEventListener('click', closeDrawer);
drawer.addEventListener('cancel', (e) => {
  e.preventDefault();
  closeDrawer();
});
drawer.addEventListener('click', (e) => {
  if (e.target === drawer) closeDrawer();
});
$('dw-mode').addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-mode]');
  if (!btn || !cur) return;
  trendMode = btn.dataset.mode;
  renderTrend();
});
window.addEventListener('hashchange', () => {
  const m = /^#model=(.+)$/.exec(location.hash);
  if (m) openDrawer(decodeURIComponent(m[1]), {push: false});
  else closeDrawer();
});

// 三张变体卡里的当前榜首：点名字切到对应榜并打开档案，不进入卡片链接。
qs('.gn-grid').addEventListener('click', (e) => {
  const hit = e.target.closest('.gn-champ-name[data-model-key]');
  if (!hit) return;
  e.preventDefault();
  e.stopPropagation();
  const target = hit.dataset.board || 'total';
  const changed = board !== target;
  board = target;
  sortCol = 0;
  renderBoard({animate: changed});
  openDrawer(hit.dataset.modelKey, {preferredMode: target});
});
qs('.gn-grid').addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' && e.key !== ' ') return;
  const hit = e.target.closest('.gn-champ-name[data-model-key]');
  if (!hit) return;
  e.preventDefault();
  hit.click();
});

function paintChampions(data) {
  for (const mode of MODE_ORDER) {
    const rows = data.bots
      .filter((b) => b.modes[mode].played > 0)
      .sort((a, b) => (a.modes[mode].rank ?? 999) - (b.modes[mode].rank ?? 999));
    paintChamp(mode, rows[0] || null);
  }
}

function scrollToRankings({delay = 0} = {}) {
  const el = $('rankings');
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

async function bootRankings() {
  try {
    D = await loadGeneralsData();
    paintChampions(D);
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
  } catch (e) {
    console.warn('将军棋排位数据读不出来', e);
    $('board-note').textContent = '排位接口暂时没有响应。';
    $('rank-body').innerHTML = '<tr><td class="gn-empty-row" colspan="9">榜单数据暂时读不出来</td></tr>';
  }
}
bootRankings();

// ================================================================= 与 /machine/replays.js 同源配色与绘制原语
let C = {};
function rgba(hex, a = 1) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || '').trim());
  const n = m ? parseInt(m[1], 16) : 0x808080;
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const smoothstep = (e0, e1, x) => {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
};
function readBoardColors() {
  const cs = getComputedStyle(html);
  const v = (k) => cs.getPropertyValue(k).trim();
  const ink = v('--ink') || '#1f1e1b';
  const accent = v('--accent') || '#c8471f';
  const accentText = v('--accent-text') || accent;
  const dark = html.dataset.theme === 'ink';
  C = {
    dark,
    ink,
    accent,
    accentText,
    bg: v('--screen') || '#eeeae1',
    boardBg: v('--sheet') || '#f5f2eb',
    faint: v('--faint') || '#6d675c',
    rule: v('--rule') || rgba(ink, dark ? 0.24 : 0.3),
    grid: rgba(ink, dark ? 0.11 : 0.1),
    mtn: rgba(ink, dark ? 0.07 : 0.06),
    mtnLine: rgba(ink, dark ? 0.42 : 0.46),
    fill0: dark ? 'rgba(196,208,216,0.2)' : 'rgba(46,56,64,0.2)',
    fill1: rgba(accent, dark ? 0.26 : 0.21),
    fill2: dark ? 'rgba(196,208,216,0.11)' : 'rgba(46,56,64,0.11)',
    fill3: rgba(accent, dark ? 0.14 : 0.12),
    fogRgb: dark ? [29, 28, 26] : [232, 228, 218],
    starvedFill: rgba(ink, dark ? 0.06 : 0.055),
    starvedX: rgba(accent, dark ? 0.72 : 0.65),
    font: 'MiSans, "HarmonyOS Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif',
  };
}
readBoardColors();

function hatch(g, x, y, w, h, step) {
  for (let d = step; d < w + h; d += step) {
    const ax = x + Math.max(0, d - h), ay = y + Math.min(d, h);
    const bx = x + Math.min(d, w), by = y + Math.max(0, d - w);
    g.moveTo(ax, ay); g.lineTo(bx, by);
  }
}

function crown(g, cx, cy, w) {
  const h = w * 0.72, l = cx - w / 2, r = cx + w / 2, t = cy - h / 2, b = cy + h / 2;
  g.beginPath();
  g.moveTo(l, b); g.lineTo(l, t); g.lineTo(cx - w / 4, cy); g.lineTo(cx, t - h * 0.1);
  g.lineTo(cx + w / 4, cy); g.lineTo(r, t); g.lineTo(r, b); g.closePath();
  g.fill();
}

function castle(g, x, y, s) {
  const L = x + s * 0.12, R = x + s * 0.88, T = y + s * 0.32, B = y + s * 0.88, h = s * 0.13, w = (R - L) / 5;
  g.beginPath();
  g.moveTo(L, B); g.lineTo(L, T - h); g.lineTo(L + w, T - h); g.lineTo(L + w, T); g.lineTo(L + 2 * w, T);
  g.lineTo(L + 2 * w, T - h); g.lineTo(L + 3 * w, T - h); g.lineTo(L + 3 * w, T); g.lineTo(L + 4 * w, T);
  g.lineTo(L + 4 * w, T - h); g.lineTo(R, T - h); g.lineTo(R, B); g.closePath();
}

function strokeRectFrame(g, x, y, w, h, hot) {
  g.save();
  g.strokeStyle = C.rule;
  g.lineWidth = 1;
  g.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
  const gap = 3, len = 5;
  g.strokeStyle = hot ? rgba(C.accent, 0.55) : rgba(C.ink, 0.22);
  g.beginPath();
  g.moveTo(x - gap - len, y + 0.5); g.lineTo(x - gap, y + 0.5);
  g.moveTo(x + 0.5, y - gap - len); g.lineTo(x + 0.5, y - gap);
  g.moveTo(x + w + gap, y + 0.5); g.lineTo(x + w + gap + len, y + 0.5);
  g.moveTo(x + w - 0.5, y - gap - len); g.lineTo(x + w - 0.5, y - gap);
  g.moveTo(x - gap - len, y + h - 0.5); g.lineTo(x - gap, y + h - 0.5);
  g.moveTo(x + 0.5, y + h + gap); g.lineTo(x + 0.5, y + h + gap + len);
  g.moveTo(x + w + gap, y + h - 0.5); g.lineTo(x + w + gap + len, y + h - 0.5);
  g.moveTo(x + w - 0.5, y + h + gap); g.lineTo(x + w - 0.5, y + h + gap + len);
  g.stroke();
  g.restore();
}

function drawRipple(g, x, y, s, color, age) {
  if (age < 0 || age > 1) return;
  const e = 1 - Math.pow(1 - age, 3);
  const pad = s * 0.75 * e;
  g.save();
  g.strokeStyle = color;
  g.globalAlpha = (1 - age) * 0.72;
  g.lineWidth = 1.3;
  g.strokeRect(x - pad, y - pad, s + pad * 2, s + pad * 2);
  g.restore();
}

// ================================================================= 轻量真实 14×9 将军棋微型对局引擎
const COLS = 14, ROWS = 9, N = COLS * ROWS;
const PLAIN = 0, MTN = 1, CITY = 2, GEN = 3;
const DIRS = [[1,0],[-1,0],[0,1],[0,-1]];

function makeRng(seed) {
  let s = (seed >>> 0) || 1;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

class MiniGeneralsSim {
  constructor(mode, seed = 1) {
    this.mode = mode;
    this.seed = seed;
    this.reset(seed);
  }

  reset(seed) {
    this.seed = seed;
    this.rng = makeRng(seed * 2654435761 + (this.mode === 'ffa' ? 97 : this.mode === 'supply' ? 313 : 17));
    this.ter = new Uint8Array(N);
    this.own = new Int8Array(N).fill(-1);
    this.army = new Int16Array(N);
    this.starved = new Uint8Array(N);
    this.vis = new Uint8Array(N);
    this.ripples = [];
    this.turn = 0;
    this.hold = 0;
    this.seats = this.mode === 'ffa' ? 4 : 2;
    this.gens = [];
    this.heads = new Int16Array(this.seats).fill(-1);
    this.targets = new Int16Array(this.seats).fill(-1);
    this.buildMap();
    this.updateSupplyAndVision();
    // 预演一段开局回合，让首帧一上来就是生机勃勃的中盘对局
    const warmup = this.mode === 'supply' ? 38 : this.mode === 'ffa' ? 34 : 36;
    for (let i = 0; i < warmup; i++) this.stepTurn(false);
    this.ripples.length = 0;
  }

  idx(c, r) { return r * COLS + c; }

  buildMap() {
    const placeGen = (c, r, seat) => {
      const i = this.idx(c, r);
      this.ter[i] = GEN;
      this.own[i] = seat;
      this.army[i] = 16;
      this.gens.push({i, c, r, seat, alive: true});
      this.heads[seat] = i;
    };

    if (this.mode === 'ffa') {
      placeGen(1, 1, 0);
      placeGen(COLS - 2, 1, 1);
      placeGen(1, ROWS - 2, 2);
      placeGen(COLS - 2, ROWS - 2, 3);
      // 中心对称山脉与中立城
      const mtns = [[6,1],[7,1],[6,7],[7,7],[4,4],[9,4],[6,4],[7,4],[2,4],[11,4]];
      for (const [c, r] of mtns) this.ter[this.idx(c, r)] = MTN;
      const cities = [[4,2],[9,2],[4,6],[9,6],[6,3],[7,5]];
      for (const [c, r] of cities) {
        const i = this.idx(c, r);
        this.ter[i] = CITY;
        this.army[i] = 18 + Math.floor(this.rng() * 10);
      }
    } else if (this.mode === 'supply') {
      placeGen(1, 4, 0);
      placeGen(COLS - 2, 4, 1);
      // 中央山脊留两处咽喉 (6,4) 与 (7,2)/(6,6) 制造天然断粮博弈
      const mtns = [[6,0],[6,1],[6,2],[6,3],[6,5],[6,7],[6,8],[3,2],[10,6],[3,6],[10,2]];
      for (const [c, r] of mtns) this.ter[this.idx(c, r)] = MTN;
      const cities = [[3,4],[9,4],[8,2],[5,6],[10,4]];
      for (const [c, r] of cities) {
        const i = this.idx(c, r);
        this.ter[i] = CITY;
        this.army[i] = 16 + Math.floor(this.rng() * 10);
      }
      // 稍微给 0 号一条已越过咽喉 (6,4) 的先手桥头堡，确保断粮切线高频率发生
      const seed0 = [[2,4,9],[3,4,14],[4,4,8],[5,4,12],[6,4,10],[7,4,14],[8,4,16],[8,3,11],[7,3,7]];
      for (const [c, r, a] of seed0) {
        const i = this.idx(c, r);
        this.own[i] = 0;
        this.army[i] = a;
      }
      const seed1 = [[11,4,12],[10,4,18],[11,5,9],[10,5,11],[9,5,14],[8,5,15],[7,5,16],[7,6,12]];
      for (const [c, r, a] of seed1) {
        const i = this.idx(c, r);
        this.own[i] = 1;
        this.army[i] = a;
      }
      this.heads[0] = this.idx(8, 4);
      this.heads[1] = this.idx(7, 5);
    } else {
      placeGen(1, 1, 0);
      placeGen(COLS - 2, ROWS - 2, 1);
      // 1v1 对称山脉与 6 座中立城
      const mtns = [[4,1],[5,2],[3,5],[5,5],[8,3],[10,3],[8,6],[9,7],[6,1],[7,7],[2,6],[11,2]];
      for (const [c, r] of mtns) this.ter[this.idx(c, r)] = MTN;
      const cities = [[4,3],[6,4],[7,4],[9,5],[5,6],[8,2]];
      for (const [c, r] of cities) {
        const i = this.idx(c, r);
        this.ter[i] = CITY;
        this.army[i] = 18 + Math.floor(this.rng() * 12);
      }
    }
  }

  updateSupplyAndVision() {
    this.starved.fill(0);
    if (this.mode === 'supply') {
      // 真实 BFS：从每方主城出发连通己方领土，不连通的全部标为断粮
      const connected = new Uint8Array(N);
      const q = [];
      for (const gen of this.gens) {
        if (!gen.alive || this.own[gen.i] !== gen.seat) continue;
        connected[gen.i] = 1;
        q.push(gen.i);
        let head = 0;
        while (head < q.length) {
          const cur = q[head++];
          const cc = cur % COLS, cr = Math.floor(cur / COLS);
          for (const [dc, dr] of DIRS) {
            const nc = cc + dc, nr = cr + dr;
            if (nc < 0 || nc >= COLS || nr < 0 || nr >= ROWS) continue;
            const ni = nr * COLS + nc;
            if (!connected[ni] && this.own[ni] === gen.seat) {
              connected[ni] = 1;
              q.push(ni);
            }
          }
        }
        q.length = 0;
      }
      for (let i = 0; i < N; i++) {
        if (this.own[i] >= 0 && !connected[i]) this.starved[i] = 1;
      }
    }

    if (this.mode === 'ffa') {
      this.vis.fill(0);
      for (let i = 0; i < N; i++) {
        if (this.own[i] !== 0) continue;
        const c = i % COLS, r = Math.floor(i / COLS);
        for (let dr = -1; dr <= 1; dr++) {
          for (let dc = -1; dc <= 1; dc++) {
            const nc = c + dc, nr = r + dr;
            if (nc >= 0 && nc < COLS && nr >= 0 && nr < ROWS) this.vis[nr * COLS + nc] = 1;
          }
        }
      }
    }
  }

  moveSeat(seat, emitFx) {
    // 优先沿当前主力箭头继续推进；主力耗尽或卡住时另寻全图最大可动兵堆
    let src = this.heads[seat];
    if (src < 0 || this.own[src] !== seat || this.army[src] < 2 || this.rng() < 0.14) {
      let best = -1, bestScore = -1;
      for (let i = 0; i < N; i++) {
        if (this.own[i] !== seat || this.army[i] < 2) continue;
        // 断粮模式的孤立部队偶尔动一下，优先还是从主力发兵
        const c = i % COLS, r = Math.floor(i / COLS);
        let hasTarget = false;
        for (const [dc, dr] of DIRS) {
          const nc = c + dc, nr = r + dr;
          if (nc < 0 || nc >= COLS || nr < 0 || nr >= ROWS) continue;
          const ni = nr * COLS + nc;
          if (this.ter[ni] !== MTN && this.own[ni] !== seat) { hasTarget = true; break; }
        }
        const score = this.army[i] * (hasTarget ? 1.55 : 0.9) * (0.82 + this.rng() * 0.36);
        if (score > bestScore) { bestScore = score; best = i; }
      }
      src = best;
    }
    if (src < 0 || this.army[src] < 2) return;

    const c = src % COLS, r = Math.floor(src / COLS);
    const avail = this.army[src] - 1;
    // 目标引导：断粮模式下 1 号偏爱去切 (6,4) 咽喉，0 号偏爱保/夺咽喉并压向对方主城
    let goalC = COLS - 1 - (this.gens[seat]?.c ?? 1);
    let goalR = ROWS - 1 - (this.gens[seat]?.r ?? 1);
    if (this.mode === 'supply' && this.own[this.idx(6, 4)] !== seat && this.rng() < 0.72) {
      goalC = 6; goalR = 4;
    } else if (this.mode === 'ffa') {
      goalC = 6 + (this.rng() < 0.5 ? 0 : 1);
      goalR = 4;
    }

    let bestDst = -1, bestVal = -1e9;
    for (const [dc, dr] of DIRS) {
      const nc = c + dc, nr = r + dr;
      if (nc < 0 || nc >= COLS || nr < 0 || nr >= ROWS) continue;
      const ni = nr * COLS + nc;
      if (this.ter[ni] === MTN) continue;
      const o = this.own[ni], tt = this.ter[ni], a = this.army[ni];
      let val = -Math.hypot(nc - goalC, nr - goalR) * 2.2 + this.rng() * 3.2;
      if (o === -1) {
        if (tt === CITY) val += avail > a + 2 ? 16 : -24;
        else val += 8.5;
      } else if (o !== seat) {
        if (tt === GEN) val += avail > a ? 40 : -18;
        else if (tt === CITY) val += avail > a ? 18 : -16;
        else val += avail > a ? 12 : -8;
      } else {
        // 合并到更靠前或兵多的友军格
        val += 1.5;
      }
      if (val > bestVal) { bestVal = val; bestDst = ni; }
    }
    if (bestDst < 0) return;

    this.army[src] = 1;
    const prevOwn = this.own[bestDst];
    if (prevOwn === seat) {
      this.army[bestDst] = Math.min(999, this.army[bestDst] + avail);
      this.heads[seat] = bestDst;
    } else {
      if (avail > this.army[bestDst]) {
        const wasGen = this.ter[bestDst] === GEN;
        const wasCity = this.ter[bestDst] === CITY;
        this.army[bestDst] = avail - this.army[bestDst];
        this.own[bestDst] = seat;
        this.heads[seat] = bestDst;
        const dc = bestDst % COLS, dr = Math.floor(bestDst / COLS);
        const col = (seat === 0 || seat === 2) ? C.ink : C.accent;
        if (wasGen) {
          this.ter[bestDst] = CITY;
          for (const g of this.gens) if (g.i === bestDst) g.alive = false;
          // 继承败者领地
          for (let i = 0; i < N; i++) {
            if (this.own[i] === prevOwn) {
              this.own[i] = seat;
              this.army[i] = Math.max(1, Math.ceil(this.army[i] * 0.5));
            }
          }
          if (emitFx) this.ripples.push({c: dc, r: dr, color: col, age: 0});
          const aliveCount = this.gens.filter((g) => g.alive).length;
          if (aliveCount <= 1) this.hold = 10;
        } else if (wasCity || (this.mode === 'supply' && bestDst === this.idx(6, 4))) {
          if (emitFx) this.ripples.push({c: dc, r: dr, color: col, age: 0});
        }
      } else {
        this.army[bestDst] -= avail;
        this.heads[seat] = -1;
      }
    }
  }

  stepTurn(emitFx = true) {
    if (this.hold > 0) {
      this.hold--;
      if (this.hold === 0) this.reset(this.seed + 1);
      return;
    }
    this.turn++;
    if (this.turn > 190) {
      this.reset(this.seed + 1);
      return;
    }
    // 主城与城池每 2 回合 +1，全图连通领地每 10 回合 +1（断粮格不产兵！）
    if (this.turn % 2 === 0) {
      for (let i = 0; i < N; i++) {
        if (this.own[i] >= 0 && !this.starved[i] && (this.ter[i] === GEN || this.ter[i] === CITY)) {
          this.army[i] = Math.min(999, this.army[i] + 1);
        }
      }
    }
    if (this.turn % 10 === 0) {
      for (let i = 0; i < N; i++) {
        if (this.own[i] >= 0 && !this.starved[i] && this.ter[i] === PLAIN) {
          this.army[i] = Math.min(999, this.army[i] + 1);
        }
      }
    }
    for (let s = 0; s < this.seats; s++) {
      if (this.gens[s]?.alive) this.moveSeat(s, emitFx);
    }
    this.updateSupplyAndVision();
  }

  advanceRipples(dt) {
    for (let i = this.ripples.length - 1; i >= 0; i--) {
      this.ripples[i].age += dt * 1.35;
      if (this.ripples[i].age >= 1) this.ripples.splice(i, 1);
    }
  }
}

// ================================================================= 与 /machine/replays.js 同款渲染
function fitGrid(W, H) {
  const padX = 14, padY = 12;
  const s = Math.floor(Math.min((W - padX * 2) / COLS, (H - padY * 2) / ROWS));
  const bw = s * COLS, bh = s * ROWS;
  return {s, bw, bh, x0: Math.round((W - bw) / 2), y0: Math.round((H - bh) / 2)};
}

function drawSimBoard(g, W, H, sim, hot, scanPhase) {
  const {s, bw, bh, x0, y0} = fitGrid(W, H);
  if (s < 8) return;
  const isFfa = sim.mode === 'ffa';
  const at = (i) => [x0 + (i % COLS) * s, y0 + Math.floor(i / COLS) * s];

  // 1. 底纸与细网格
  g.fillStyle = C.boardBg;
  g.fillRect(x0, y0, bw, bh);
  g.strokeStyle = C.grid;
  g.lineWidth = 1;
  g.beginPath();
  for (let c = 0; c <= COLS; c++) {
    const x = x0 + c * s + 0.5;
    g.moveTo(x, y0 + 0.5); g.lineTo(x, y0 + bh + 0.5);
  }
  for (let r = 0; r <= ROWS; r++) {
    const y = y0 + r * s + 0.5;
    g.moveTo(x0 + 0.5, y); g.lineTo(x0 + bw + 0.5, y);
  }
  g.stroke();

  // 2. 山脉（暖灰底 + 45° 斜线排线）
  g.fillStyle = C.mtn;
  for (let i = 0; i < N; i++) {
    if (sim.ter[i] !== MTN) continue;
    const [x, y] = at(i);
    g.fillRect(x + 1, y + 1, s - 1, s - 1);
  }
  g.strokeStyle = C.mtnLine;
  g.lineWidth = 1;
  g.beginPath();
  for (let i = 0; i < N; i++) {
    if (sim.ter[i] !== MTN) continue;
    const [x, y] = at(i);
    hatch(g, x + 1, y + 1, s - 2, s - 2, Math.max(3, s / 5.4));
  }
  g.stroke();

  // 3. 领地均匀实块（与 /machine/replays.js 完全一致的纯色平涂，不搞马赛克深浅）
  const fills = [C.fill0, C.fill1, C.fill2, C.fill3];
  for (let i = 0; i < N; i++) {
    const o = sim.own[i];
    if (o < 0) continue;
    const [x, y] = at(i);
    if (sim.starved[i]) {
      g.fillStyle = C.starvedFill;
      g.fillRect(x + 1, y + 1, s - 1, s - 1);
      continue;
    }
    g.fillStyle = fills[o] || C.fill0;
    g.fillRect(x + 1, y + 1, s - 1, s - 1);
    if (o === 2 || o === 3) {
      g.strokeStyle = o === 2 ? rgba(C.ink, 0.34) : rgba(C.accent, 0.44);
      g.lineWidth = 1;
      g.strokeRect(x + 2, y + 2, s - 4, s - 4);
    }
  }

  // 4. 城池与主城（与 replays.js 逐像素比例一致）
  for (let i = 0; i < N; i++) {
    const tt = sim.ter[i];
    if (tt < CITY) continue;
    const [x, y] = at(i), o = sim.own[i];
    const isStarved = Boolean(sim.starved[i]);
    const col = isStarved ? C.faint : (o === 0 || o === 2) ? C.ink : (o === 1 || o === 3) ? C.accent : C.faint;
    if (tt === GEN) {
      if (o >= 2) {
        g.fillStyle = C.boardBg;
        g.fillRect(x + s * 0.1, y + s * 0.1, s * 0.8, s * 0.8);
        g.strokeStyle = col;
        g.lineWidth = 1.4;
        g.strokeRect(x + s * 0.1, y + s * 0.1, s * 0.8, s * 0.8);
        g.fillStyle = col;
        crown(g, x + s / 2, y + s * 0.33, s * 0.34);
      } else {
        g.fillStyle = col;
        g.fillRect(x + s * 0.1, y + s * 0.1, s * 0.8, s * 0.8);
        g.fillStyle = C.bg;
        crown(g, x + s / 2, y + s * 0.33, s * 0.34);
      }
    } else {
      castle(g, x, y, s);
      g.fillStyle = isStarved ? rgba(C.faint, 0.14)
        : (o === 0 || o === 2) ? rgba(C.ink, 0.2)
        : (o === 1 || o === 3) ? rgba(C.accent, 0.28)
        : rgba(C.faint, 0.2);
      g.fill();
      g.strokeStyle = col;
      g.globalAlpha = o >= 0 ? 0.75 : 0.6;
      g.lineWidth = 1;
      g.lineJoin = 'miter';
      g.stroke();
      g.globalAlpha = 1;
    }
  }

  // 5. 兵力小数字（与 replays.js 一致）
  if (s >= 14) {
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    const fs = Math.max(8, Math.min(12, s * 0.35));
    const fsg = Math.max(7.5, Math.min(10.5, s * 0.3));
    for (let i = 0; i < N; i++) {
      const a = sim.army[i], tt = sim.ter[i];
      if (a <= 0 || tt === MTN) continue;
      const [x, y] = at(i), o = sim.own[i];
      const txt = a >= 1000 ? `${(a / 1000).toFixed(0)}k` : String(a);
      if (tt === GEN) {
        g.font = `700 ${fsg}px ${C.font}`;
        g.fillStyle = o >= 2 ? (o === 2 ? C.ink : C.accentText) : C.bg;
        g.fillText(txt, x + s / 2, y + s * 0.67);
        continue;
      }
      g.font = `600 ${fs}px ${C.font}`;
      g.fillStyle = sim.starved[i] ? C.faint
        : (o === 0 || o === 2) ? C.ink
        : (o === 1 || o === 3) ? C.accentText
        : tt === CITY ? rgba(C.ink, 0.72) : C.faint;
      g.fillText(txt, x + s / 2, y + (tt === CITY ? s * 0.61 : s / 2 + 0.5));

      if (sim.starved[i]) {
        const cx = x + s - 4.2, cy = y + 4.2, d = 2.1;
        g.strokeStyle = C.starvedX;
        g.lineWidth = 1;
        g.beginPath();
        g.moveTo(cx - d, cy - d); g.lineTo(cx + d, cy + d);
        g.moveTo(cx + d, cy - d); g.lineTo(cx - d, cy + d);
        g.stroke();
      }
    }
  }

  // 6. 夺城 / 切口涟漪（画在迷雾图层之下，雾中看不见的夺城不会穿雾漏光）
  if (sim.ripples.length) {
    g.save();
    g.beginPath();
    g.rect(x0, y0, bw, bh);
    g.clip();
    for (const rp of sim.ripples) {
      const x = x0 + rp.c * s, y = y0 + rp.r * s;
      drawRipple(g, x, y, s, rp.color, rp.age);
    }
    g.restore();
  }

  // 7. 战争迷雾（四人混战：一个顺滑游走的圆形视野圈，圈内清透、圈外柔雾，压在夺城涟漪之上）
  if (isFfa) {
    const ang = scanPhase * Math.PI * 2;
    const vx = (COLS - 1) * 0.5 + Math.cos(ang) * 3.7;
    const vy = (ROWS - 1) * 0.5 + Math.sin(ang * 2) * 1.8;
    const vr = 3.1;
    const [fr, fg, fb] = C.fogRgb;
    for (let r = 0; r < ROWS; r++) {
      for (let c = 0; c < COLS; c++) {
        const d = Math.hypot(c - vx, r - vy);
        const vis = 1 - smoothstep(vr - 0.85, vr + 0.75, d);
        const fogA = (1 - vis) * (C.dark ? 0.82 : 0.84);
        if (fogA <= 0.02) continue;
        const x = x0 + c * s, y = y0 + r * s;
        g.fillStyle = `rgba(${fr},${fg},${fb},${fogA.toFixed(3)})`;
        g.fillRect(x + 0.5, y + 0.5, s - 0.5, s - 0.5);
        if (sim.ter[r * COLS + c] === MTN && fogA > 0.35) {
          g.strokeStyle = rgba(C.ink, (C.dark ? 0.16 : 0.15) * fogA);
          g.lineWidth = 1;
          g.beginPath();
          hatch(g, x + 2, y + 2, s - 4, s - 4, Math.max(3.5, s / 4.2));
          g.stroke();
        }
      }
    }
    // 圆形虚线视野圈 + 中心极细十字准星
    const scx = x0 + (vx + 0.5) * s, scy = y0 + (vy + 0.5) * s;
    g.save();
    g.strokeStyle = rgba(C.accent, hot ? 0.72 : 0.52);
    g.lineWidth = 1.2;
    g.setLineDash([4, 3]);
    g.beginPath();
    g.arc(scx, scy, vr * s, 0, Math.PI * 2);
    g.stroke();
    g.setLineDash([]);
    g.strokeStyle = rgba(C.accent, hot ? 0.65 : 0.4);
    g.lineWidth = 1;
    g.beginPath();
    g.moveTo(scx - 4, scy); g.lineTo(scx + 4, scy);
    g.moveTo(scx, scy - 4); g.lineTo(scx, scy + 4);
    g.stroke();
    g.restore();
  }

  // 8. 绘图外框 + 外侧四角定位短线
  strokeRectFrame(g, x0, y0, bw, bh, hot);
}

// ================================================================= 启动三场微型实时对局（恒定 3 倍速，不做动态变速）
const FIXED_TPS = 9.0;
const sims = [...document.querySelectorAll('canvas.gn-mini')].map((cv, idx) => {
  const card = cv.closest('.gn-card');
  const kind = cv.dataset.sim;
  const item = {
    cv,
    g: cv.getContext('2d'),
    sim: new MiniGeneralsSim(kind, idx * 7 + 3),
    acc: idx * 0.12,
    scanPhase: 0.12,
    hot: false,
    w: 0,
    h: 0,
  };
  if (card) {
    card.addEventListener('pointerenter', () => { item.hot = true; });
    card.addEventListener('pointerleave', () => { item.hot = false; });
    card.addEventListener('focusin', () => { item.hot = true; });
    card.addEventListener('focusout', () => { item.hot = false; });
  }
  return item;
});

function resizeMini(item) {
  const r = item.cv.getBoundingClientRect();
  if (!r.width || !r.height) return;
  const dpr = Math.min(devicePixelRatio || 1, 2);
  item.w = r.width;
  item.h = r.height;
  item.cv.width = Math.round(r.width * dpr);
  item.cv.height = Math.round(r.height * dpr);
  item.g.setTransform(dpr, 0, 0, dpr, 0, 0);
}

const ro = new ResizeObserver(() => {
  for (const item of sims) resizeMini(item);
  renderAllMiniBoards(performance.now(), 0);
});
for (const item of sims) ro.observe(item.cv);
document.fonts?.ready?.then(() => renderAllMiniBoards(performance.now(), 0));

let lastSimAt = performance.now();
function renderAllMiniBoards(now, forcedDt = null) {
  const dt = forcedDt != null ? forcedDt : Math.min(0.05, Math.max(0, (now - lastSimAt) / 1000));
  lastSimAt = now;
  for (const item of sims) {
    if (!item.w || !item.h) continue;
    if (!reduced && dt > 0) {
      item.acc += dt * FIXED_TPS;
      let steps = 0;
      while (item.acc >= 1 && steps < 3) {
        item.acc -= 1;
        item.sim.stepTurn(true);
        steps++;
      }
      item.scanPhase = (item.scanPhase + dt * 0.085) % 1;
      item.sim.advanceRipples(dt);
    }
    const g = item.g;
    g.clearRect(0, 0, item.w, item.h);
    drawSimBoard(g, item.w, item.h, item.sim, item.hot, item.scanPhase);
  }
}

function loop(now) {
  if (!document.hidden) renderAllMiniBoards(now);
  requestAnimationFrame(loop);
}
for (const item of sims) resizeMini(item);
renderAllMiniBoards(performance.now(), 0);
if (!reduced) requestAnimationFrame(loop);
