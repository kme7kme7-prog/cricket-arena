// 坦克大战三级观战室控制器：
// - 只播示例对局（/showcase/，四人乱斗 2 场 + 1v1 拆家 2 场），不读实时接口
// - 支持 URL ?replay=<示例 id>&focus=<botIdOrName>，或 ?mode=duel / ?mode=brawl 打开这个模式的第一场
// - 1v1 拆家：右栏显示五条命和基地耐久，交锋记录里有击毁、轰基地、拆家
// - 支持 URL ?local=1（播放浏览器 Web Worker 本地刚算完的 1v1 / 4 人演武局，并支持一键换随机种子重赛）
// - 观战中点击右侧任意选手卡片可实时切换或取消「主角焦点追踪」

import {createRenderer, prepareEffects, recentEffects, COLORS} from '../render.js';
import {loadLocalReplay, saveLocalReplay, runLocalTankMatch} from '../local/runner.js';
import {consumeDossierTransit, leaveWithDossier, onPlainClick} from '/transit.js';
import {listShowcase, loadShowcase} from '/showcase/showcase.js';

const html = document.documentElement;
const root = document.getElementById('tk-root');
const $ = (selector) => document.querySelector(selector);
const ALL_SIDES = ['A', 'B', 'C', 'D'];
const PAPER_BG = '#e8e4da', INK_BG = '#1a1917';
const SKIN_KEY = 'aob-tanks-skin';
const MAPS = {crossroads: '十字猎场', islands: '四桥孤岛', ruins: '环形废墟', m1: '拆家场 M1', m2: '拆家场 M2'};
// 1v1 拆家的帧带基地、没有积分
const isDuel = () => Boolean(replay && replay.frames[0] && replay.frames[0].bases);
const foeOf = (side) => activeSides.find((x) => x !== side) || '';
const INTENTS = {
  advance: '向前推进', flank: '侧翼转移', hold: '原地观察', pursue: '追击目标', retreat: '撤离交锋',
  resupply: '争抢补给', defend: '防守', siege: '进攻', unknown: '等待行动',
};
const LOGOS = [
  ['GLM', 'zai.svg'], ['GPT', 'openai.svg'], ['DeepSeek', 'deepseek.ico'], ['Kimi', 'kimi.ico'],
  ['Claude', 'claude.png'], ['Gemini', 'google.png'], ['LongCat', 'longcat.svg'], ['MiniMax', 'minimax.ico'], ['MiMo', 'mimo.png'],
];
const logoOf = (model) => { const hit = LOGOS.find(([p]) => String(model || '').startsWith(p)); return hit ? `/tanks/brands/${hit[1]}` : null; };
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const motion = matchMedia('(prefers-reduced-motion: reduce)');
const params = new URLSearchParams(location.search);

// ================================================================= 主题 + 画风
const themeBtn = $('#theme');
let skinMode = 'paper';
try { if (localStorage.getItem(SKIN_KEY) === 'color') skinMode = 'color'; } catch {}
let cachedSkin = null;

function rgba(hex, a = 1) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || '').trim());
  const n = m ? parseInt(m[1], 16) : 0x808080;
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}
function mixHex(a, b, t) {
  const p = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const x = p(a), y = p(b);
  return `rgb(${x.map((v, i) => Math.round(v + (y[i] - v) * t)).join(',')})`;
}
function buildPaperSkin() {
  const cs = getComputedStyle(html);
  const v = (k) => cs.getPropertyValue(k).trim();
  const dark = html.dataset.theme === 'ink';
  const ink = v('--ink') || (dark ? '#ebe6db' : '#1f1e1b');
  const accent = v('--accent') || (dark ? '#e86a40' : '#c8471f');
  const faint = v('--faint') || (dark ? '#a29b8e' : '#6d675c');
  const bg = v('--sheet') || (dark ? '#23221f' : '#f5f2eb');
  return {
    flat: true, shake: 0.4,
    colors: [ink, accent, ink, accent], hollow: [false, false, true, true],
    palette: {
      ground: bg, grid: rgba(ink, 0.07),
      brick: mixHex(bg, ink, dark ? 0.2 : 0.15), brickTop: rgba(ink, 0), mortar: mixHex(bg, ink, dark ? 0.55 : 0.5),
      steel: mixHex(bg, ink, dark ? 0.3 : 0.36), steelTop: mixHex(bg, ink, dark ? 0.55 : 0.6),
      water: rgba(ink, 0.06), wave: rgba(ink, 0.4),
      grass: null, leaf: rgba(ink, dark ? 0.45 : 0.4), text: faint,
    },
    look: {
      steelLine: rgba(bg, dark ? 0.3 : 0.35), speck: rgba(ink, 0),
      tint: (c) => mixHex(bg, c, dark ? 0.26 : 0.2),
      trackOf: (c, empty) => (c === ink ? ink : empty ? accent : mixHex(ink, accent, dark ? 0.35 : 0.18)),
      shade: (c) => (c === ink ? mixHex(ink, bg, 0.3) : mixHex(accent, dark ? bg : ink, 0.25)),
      track: rgba(ink, 0.85), tread: rgba(bg, 0.55), hollowFill: bg,
      barrel: ink, edge: (c) => (c === ink ? bg : ink),
      hitFlash: bg, hurtRing: accent, badge: bg, pipOff: rgba(ink, 0.18),
      captionBg: rgba(bg, 0.94), captionBorder: rgba(ink, dark ? 0.34 : 0.24), captionText: ink,
      muzzle: accent, smoke: faint, spark1: accent, spark2: ink,
      ringDeath: ink, ringHit: faint,
      zoneFill: rgba(accent, 0.03), zoneHatch: rgba(accent, dark ? 0.16 : 0.13), zoneLine: rgba(accent, 0.75),
      crate: bg, repair: ink, rapid: accent, bulletCore: bg, ink, erase: bg,
    },
  };
}

function paintTheme() {
  const ink = html.dataset.theme === 'ink';
  themeBtn.querySelector('span').textContent = ink ? '纸面' : '墨色';
  themeBtn.setAttribute('aria-label', ink ? '切换到纸面主题' : '切换到墨色主题');
  cachedSkin = buildPaperSkin();
}
themeBtn.addEventListener('click', () => {
  const t = html.dataset.theme === 'ink' ? 'paper' : 'ink';
  html.dataset.theme = t;
  html.style.colorScheme = t === 'ink' ? 'dark' : 'light';
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = t === 'ink' ? INK_BG : PAPER_BG;
  try { localStorage.setItem('aob-theme', t); } catch {}
  paintTheme();
});
paintTheme();

function applySkinMode(mode) {
  skinMode = mode === 'color' ? 'color' : 'paper';
  root.dataset.skin = skinMode;
  try { localStorage.setItem(SKIN_KEY, skinMode); } catch {}
  document.querySelectorAll('.tk-skin-seg button').forEach((b) => {
    b.setAttribute('aria-pressed', String(b.dataset.skin === skinMode));
  });
}
document.querySelectorAll('.tk-skin-seg button').forEach((b) => {
  b.addEventListener('click', () => applySkinMode(b.dataset.skin));
});
applySkinMode(skinMode);

document.querySelectorAll('[data-grid-home]').forEach((a) => {
  onPlainClick(a, (e) => {
    const href = a.getAttribute('href');
    if (!href) return;
    e.preventDefault();
    leaveWithDossier(href, {rootEl: root, className: 'leaving', mode: 'tuck', duration: 180});
  });
});
consumeDossierTransit('tanks-watch');
if (!motion.matches) {
  root.classList.add('enter');
  setTimeout(() => root.classList.remove('enter'), 620);
}

// ================================================================= 状态
const renderer = createRenderer($('#board'));
let roster = [];
let replay = null;
let activeSides = ALL_SIDES;
let focusSide = null;       // 'A' | 'B' | 'C' | 'D' | null
let wantFocusQuery = params.get('focus') || '';
let effects = [];
let eventRows = [];
let killTicks = [];
let killFeed = [];
let scrubMarkEls = [];
let prevScores = {};
let frameIndex = 0, fraction = 0, playing = false, closedResult = false, lastHud = -1, lastTime = 0;
let playSpeed = 1;
let lastTickerId = '';
let busy = false;

async function api(url, init) {
  const r = await fetch(url, {signal: AbortSignal.timeout(init ? 120000 : 20000), ...init});
  let data;
  try { data = await r.json(); } catch { throw Error('赛场返回了无法解析的内容（' + r.status + '）'); }
  if (!r.ok) throw Error(data.error || '请求失败（' + r.status + '）');
  return data;
}
function status(message, error = false) {
  $('#status').textContent = message;
  $('#status').classList.toggle('error', error);
}
const date = (v) => {
  const t = new Date(v);
  return Number.isNaN(t.getTime()) ? '—' : t.toLocaleString('zh-CN', {month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit'});
};

// ---- 选手身份 -------------------------------------------------------------
function identity(side) {
  const seat = (replay && replay.seats || []).find((s) => s.side === side) || {};
  const known = roster.find((r) => r.id === seat.id) || roster.find((r) => r.name === seat.name);
  return {
    id: seat.id || known?.id || side,
    name: seat.name || known?.name || `选手 ${side}`,
    model: seat.model || known?.model || seat.name || `选手 ${side}`,
    effort: seat.effort || known?.effort || known?.reasoningEffort || '',
    logo: logoOf(seat.model || known?.model || ''),
  };
}

function resolveFocusSide(query) {
  if (!query || !replay) return null;
  const q = String(query).trim().toLowerCase();
  for (const side of activeSides) {
    if (side.toLowerCase() === q) return side;
    const id = identity(side);
    if (String(id.id).toLowerCase() === q || String(id.name).toLowerCase() === q || String(id.model).toLowerCase() === q) {
      return side;
    }
  }
  return null;
}

function setFocusSide(side) {
  focusSide = side && activeSides.includes(side) ? side : null;
  const pill = $('#focus-pill');
  if (focusSide) {
    const who = identity(focusSide);
    $('#focus-label').textContent = `追踪 · ${who.name}`;
    pill.hidden = false;
  } else {
    pill.hidden = true;
  }
  // 同步右侧选手卡片状态
  for (const card of document.querySelectorAll('.entrant')) {
    const s = card.dataset.side;
    card.classList.toggle('focused', focusSide === s);
    card.classList.toggle('dimmed', Boolean(focusSide) && focusSide !== s);
    card.setAttribute('aria-pressed', String(focusSide === s));
  }
  // 同步左侧交锋记录高亮
  for (const {li, e} of eventRows) {
    const mine = Boolean(focusSide) && (e.side === focusSide || e.target === focusSide);
    li.classList.toggle('focus-ev', mine);
    li.classList.toggle('dim-ev', Boolean(focusSide) && !mine);
  }
  // 同步进度条高光刻度
  for (const {el, side: es, target: et} of scrubMarkEls) {
    const mine = Boolean(focusSide) && (es === focusSide || et === focusSide);
    el.classList.toggle('focus-mark', mine);
    el.classList.toggle('dim-mark', Boolean(focusSide) && !mine);
  }
}

$('#focus-pill').addEventListener('click', () => setFocusSide(null));

// ---- 右栏：本场选手（点击即切换焦点追踪） ----------------------------------
function renderRoster() {
  const box = $('#roster');
  box.replaceChildren();
  prevScores = {};
  $('#roster-title').textContent = activeSides.length === 2 ? '本场双方（1v1）' : '本场四席';

  for (const id of activeSides) {
    const i = ALL_SIDES.indexOf(id);
    const r = identity(id);
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'entrant';
    card.dataset.side = id;
    card.dataset.idx = String(i);
    card.style.setProperty('--seat-c', COLORS[i]);
    card.setAttribute('aria-pressed', 'false');
    card.title = `点击追踪 ${r.name}`;

    const head = document.createElement('div');
    head.className = 'entrant-head';
    const badge = document.createElement('span');
    badge.className = `seat-badge s${i}`;
    badge.textContent = id;

    const who = document.createElement('div');
    who.className = 'entrant-who';
    const modelRow = document.createElement('div');
    modelRow.className = 'entrant-model-row';
    if (r.logo) {
      const img = document.createElement('img');
      img.className = 'entrant-logo';
      img.alt = '';
      img.src = r.logo;
      modelRow.append(img);
    }
    const strong = document.createElement('strong');
    strong.textContent = r.model;
    modelRow.append(strong);

    const meta = document.createElement('span');
    meta.className = 'work-meta';
    const nm = document.createElement('span');
    nm.className = 'work-name';
    // 示例对局里坦克名就是模型名，第二行改写这辆车守哪边 / 从哪个角出生
    const CORNER = {A: '左下角', B: '左上角', C: '右上角', D: '右下角'};
    nm.textContent = r.name !== r.model ? r.name : isDuel() ? (id === 'A' ? '守下方基地' : '守上方基地') : `${CORNER[id] || id}出生`;
    const ftag = document.createElement('span');
    ftag.className = 'focus-tag';
    ftag.textContent = '追踪中';
    meta.append(nm, ftag);
    who.append(modelRow, meta);

    const score = document.createElement('span');
    score.className = 'entrant-score';
    score.textContent = '00';
    head.append(badge, who, score);

    const bars = document.createElement('div');
    bars.className = 'entrant-bars';
    bars.innerHTML = isDuel()
      ? '<span class="life-pips" aria-label="剩余生命"><i></i><i></i><i></i><i></i><i></i></span><span class="armor-bars" aria-label="基地耐久"><span>基地</span><i></i><i></i><i></i><i></i><i></i></span>'
      : '<span class="life-pips" aria-label="剩余生命"><i></i><i></i><i></i></span><span class="armor-bars" aria-label="装甲"><span>装甲</span><i></i><i></i></span>';

    const intent = document.createElement('p');
    intent.className = 'intent';
    card.append(head, bars, intent);
    card.addEventListener('click', () => setFocusSide(focusSide === id ? null : id));
    box.append(card);
  }
}

// ---- 左栏：交锋记录 + 顶部单行战报 + 进度条刻度 ----------------------------
function eventText(e) {
  return String(e.text || '').replace(/\b[A-D]\b/g, (id) => (activeSides.includes(id) ? identity(id).name : id));
}
function buildEvents() {
  const listEl = $('#events');
  listEl.replaceChildren();
  eventRows = [];
  killTicks = [];
  killFeed = [];
  scrubMarkEls = [];
  lastTickerId = '';
  const ticker = $('#tk-ticker');
  ticker.textContent = '';
  ticker.className = 'tk-ticker';

  const maxTick = Math.max(1, tickOf(lastIndex()));
  const marks = $('#scrub-marks');
  marks.replaceChildren();

  const duel = isDuel();
  for (const [idx, e] of (replay.events || []).entries()) {
    const kinds = duel ? ['death', 'baseHit', 'base', 'timeout', 'error'] : ['frag', 'eliminated', 'rapid', 'repair', 'zone', 'timeout', 'error'];
    if (!kinds.includes(e.kind)) continue;
    const isKill = duel ? e.kind === 'death' || e.kind === 'base' : e.kind === 'frag' || e.kind === 'eliminated';
    const li = document.createElement('li');
    if (isKill) li.className = 'hot';
    const button = document.createElement('button');
    button.type = 'button';
    const time = document.createElement('time');
    const text = document.createElement('span');
    time.textContent = `${(e.tick / 10).toFixed(1)}s`;
    text.textContent = eventText(e);
    button.append(time, text);
    button.addEventListener('click', () => seek(indexOfTick(e.tick)));
    li.append(button);
    li.hidden = true;
    listEl.append(li);
    eventRows.push({li, e});

    if (isKill) {
      killTicks.push({tick: e.tick, final: e.kind === 'eliminated'});
      const mk = document.createElement('i');
      mk.className = 'hot';
      mk.style.left = `${Math.min(100, Math.max(0, (e.tick / maxTick) * 100)).toFixed(2)}%`;
      marks.append(mk);
      // 拆家局的事件写的是挨打的一方，战报里换成「谁 击毁/拆掉 谁」
      const actor = duel ? foeOf(e.side) : e.side, target = duel ? e.side : (e.target || '');
      scrubMarkEls.push({el: mk, side: actor, target});
      killFeed.push({
        id: `k:${idx}:${e.tick}`,
        tick: e.tick,
        side: actor,
        targetSide: e.kind === 'base' ? '' : target,
        text: e.kind === 'base' ? '拆掉基地' : e.kind === 'eliminated' ? '出局' : '击毁',
      });
    }
  }
  if (!eventRows.length) {
    const li = document.createElement('li');
    li.className = 'empty-note';
    li.textContent = '本场暂无交锋记录';
    listEl.append(li);
  }
}

function paintTicker(tick) {
  const ticker = $('#tk-ticker');
  let latest = null;
  for (let i = killFeed.length - 1; i >= 0; i--) {
    const ev = killFeed[i];
    if (ev.tick > tick) continue;
    if (!latest) latest = ev;
    if (focusSide && (ev.side === focusSide || ev.targetSide === focusSide) && tick - ev.tick <= 26) {
      latest = ev;
      break;
    }
    if (!focusSide) break;
  }
  if (!latest) {
    if (lastTickerId) { lastTickerId = ''; ticker.className = 'tk-ticker'; ticker.textContent = ''; }
    return;
  }
  const ageSec = (tick - latest.tick) / 10;
  if (latest.id !== lastTickerId) {
    lastTickerId = latest.id;
    const wName = latest.side ? identity(latest.side).model : '';
    const tName = latest.targetSide ? identity(latest.targetSide).model : '';
    ticker.innerHTML = tName
      ? `<span class="who">${esc(wName)}</span><span class="act">${esc(latest.text)}</span><span class="who">${esc(tName)}</span>`
      : `<span class="who">${esc(wName)}</span><span class="act">${esc(latest.text)}</span>`;
    ticker.classList.remove('pop');
    void ticker.offsetWidth;
    ticker.classList.add('on', 'hot', 'pop');
  }
  ticker.classList.toggle('aged', ageSec > 3.2);
}

function playbackScale(tick) {
  if (motion.matches || playSpeed !== 1) return 1;
  let scale = 1;
  for (const k of killTicks) {
    const d = tick - k.tick;
    if (d >= -0.2 && d < 3.4) {
      const target = k.final ? 0.24 : 0.34;
      const ease = d < 0.8 ? target : target + ((d - 0.8) / 2.6) * (1 - target);
      scale = Math.min(scale, ease);
    }
  }
  return scale;
}

// ---- 播放控制 -------------------------------------------------------------
const lastIndex = () => replay.frames.length - 1;
const tickOf = (i) => replay.frames[Math.max(0, Math.min(lastIndex(), i))].tick;
function indexOfTick(t) {
  const f = replay.frames;
  let lo = 0, hi = f.length - 1;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (f[mid].tick <= t) lo = mid; else hi = mid - 1; }
  return lo;
}
function syncPlay() {
  $('#play').textContent = playing ? 'Ⅱ' : '▶';
  $('#play').setAttribute('aria-label', playing ? '暂停播放' : '继续播放');
}
function seek(i) {
  if (!replay) return;
  frameIndex = Math.max(0, Math.min(lastIndex(), i));
  fraction = 0;
  playing = false;
  closedResult = false;
  lastHud = -1;
  syncPlay();
}
function toggle() {
  if (!replay) return;
  if (frameIndex >= lastIndex()) { frameIndex = 0; fraction = 0; closedResult = false; }
  playing = !playing;
  lastHud = -1;
  syncPlay();
}

function showResult() {
  const seats = replay.seats || [];
  const winners = seats.filter((s) => s.rank === 1 && !['timeout', 'error'].includes(s.status));
  const models = [...new Set(winners.map((s) => identity(s.side).model))];
  $('#winner').textContent = winners.length ? models.join('、') + (winners.length > 1 ? ' 并列获胜' : ' 获胜') : '本场无有效胜者';
  const alive = seats.filter((s) => s.status === 'active').length;
  const how = isDuel()
    ? ({base: '基地被拆', lives: '命耗尽', ticks: '到时按剩余命数裁决'}[replay.reason] || '到时结算')
    : (alive <= 1 && tickOf(lastIndex()) < 599 ? '生存结算' : '到时结算');
  $('#result-detail').textContent = `${(tickOf(lastIndex()) / 10).toFixed(1)} 秒 · ${how}${replay.local ? ` · 本地算耗时 ${replay.elapsedMs || 0} ms` : ''}`;
  const box = $('#standings');
  box.replaceChildren();
  for (const row of [...seats].sort((a, b) => (a.rank || 9) - (b.rank || 9))) {
    const line = document.createElement('div');
    line.className = 'tk-standing-row';
    const idx = ALL_SIDES.indexOf(row.side);
    const entry = identity(row.side);
    const scoreText = ['error', 'timeout'].includes(row.status)
      ? (row.status === 'timeout' ? '计算超时' : '运行异常')
      : isDuel() ? `${row.lives ?? '—'} 命 · 基地 ${row.baseHp ?? '—'}/5` : `${row.points} 分 · ${row.kills} 击毁`;
    line.innerHTML = `<span class="rank">${String(row.rank).padStart(2, '0')}</span><span class="who"><span class="seat-badge s${idx}" style="--seat-c:${COLORS[idx]}">${esc(row.side)}</span><b>${esc(entry.model)}</b></span><small>${esc(scoreText)}</small>`;
    box.append(line);
  }
  $('#result').hidden = closedResult;
}

function hud() {
  const f = replay.frames[frameIndex], ended = frameIndex === lastIndex(), tick = f.tick;
  const phaseKey = f.arena && f.arena.phase;
  const phaseEl = $('#phase');
  const duel = isDuel();
  phaseEl.textContent = ended ? '本场结束' : duel ? '拆家对决' : ({skirmish: activeSides.length === 2 ? '双车交锋' : '四方争夺', collapse: '缩圈中', finale: '最后决胜'}[phaseKey] || '交战中');
  phaseEl.classList.toggle('hot', !ended && (phaseKey === 'collapse' || phaseKey === 'finale'));

  const seconds = Math.max(0, (duel ? 180 : 60) - tick / 10).toFixed(1).split('.');
  $('#clock').innerHTML = `${seconds[0]}<span>.${seconds[1]}</span>`;

  const format = (t) => `${String(Math.floor(t / 600)).padStart(2, '0')}:${String(Math.floor(t / 10) % 60).padStart(2, '0')}`;
  $('#time-read').textContent = `${format(tick)} / ${format(tickOf(lastIndex()))}`;
  const pct = lastIndex() > 0 ? frameIndex / lastIndex() : 0;
  $('#scrub').value = String(frameIndex);
  $('#scrub-fill').style.transform = `scaleX(${pct})`;

  for (const id of activeSides) {
    const t = f.tanks[id], card = $(`.entrant[data-side="${id}"]`);
    // 拆家局没有积分：大数字写这辆车的击毁数，装甲条换成自家基地耐久
    const sc = duel ? {kills: (replay.events || []).filter((e) => e.kind === 'death' && e.side === foeOf(id) && e.tick < tick).length} : (f.scores && f.scores[id]) || {};
    if (duel) sc.points = sc.kills;
    if (!t || !card) continue;
    card.classList.toggle('out', !t.lives || (duel && f.bases[id] && f.bases[id].hp <= 0));
    const pts = sc.points ?? 0;
    const scoreEl = card.querySelector('.entrant-score');
    scoreEl.textContent = String(pts).padStart(2, '0');
    if (prevScores[id] != null && pts > prevScores[id]) {
      card.classList.remove('bump');
      void card.offsetWidth;
      card.classList.add('bump');
    }
    prevScores[id] = pts;

    const lives = Math.max(0, t.lives);
    card.querySelectorAll('.life-pips i').forEach((pip, k) => pip.classList.toggle('on', k < lives));
    const hp = Math.max(0, duel ? (f.bases[id] ? f.bases[id].hp : 0) : t.hp);
    card.querySelectorAll('.armor-bars i').forEach((bar, k) => bar.classList.toggle('on', k < hp));

    card.querySelector('.intent').textContent = sc.status === 'timeout' ? '计算超时'
      : sc.status === 'error' ? '运行异常'
        : !t.lives ? '已出局'
          : duel && f.bases[id] && f.bases[id].hp <= 0 ? '基地被拆'
          : !t.onField ? `${(t.respawnTicks / 10).toFixed(1)} 秒后复活`
            : duel ? `${t.invincibleTicks ? '复活保护 · ' : ''}${sc.kills ?? 0} 击毁${f.bases[id] && f.bases[id].alert ? ' · 基地告警' : ''}` : `${INTENTS[t.intent] || '观察战场'} · ${sc.kills ?? 0} 击毁`;
  }

  let shownCount = 0;
  let latestShown = null;
  for (const {li, e} of eventRows) {
    const show = e.tick <= tick;
    li.hidden = !show;
    if (show) { shownCount++; latestShown = li; }
  }
  const evCnt = $('#event-count');
  if (evCnt) evCnt.textContent = shownCount ? String(shownCount) : '';
  if (latestShown && playing && !$('#match-story').hidden) {
    const box = $('#events');
    if (box.scrollHeight - box.scrollTop - box.clientHeight < 90) box.scrollTop = box.scrollHeight;
  }

  paintTicker(tick);
  if (ended && !playing) showResult();
  else $('#result').hidden = true;
}

function install(data, label) {
  replay = data;
  activeSides = (data.seats || []).map((s) => s.side).filter((s) => ALL_SIDES.includes(s));
  if (!activeSides.length) activeSides = ALL_SIDES;
  effects = prepareEffects({frames: data.frames, events: data.events || []});
  frameIndex = 0; fraction = 0; closedResult = false; lastHud = -1;
  playing = !motion.matches;
  syncPlay();
  $('#empty-arena').hidden = true;
  $('#mode-badge').textContent = label;
  $('#mode-code').textContent = data.local ? (data.mode === 'duel' ? 'LOCAL · 1V1' : 'LOCAL · 4P') : '02 / WATCH';
  $('#map-title').textContent = MAPS[data.mapId] || data.mapId || '坦克大战';
  $('#scrub').max = String(lastIndex());
  $('#round-note').textContent = isDuel() ? '五条命 · 一击毁伤 · 基地 5 格耐久 · 最多 180s' : '三条命 · 两格装甲 · 20s 缩圈 · 最多 60s';

  const rawBtn = $('#raw-replay');
  if (data.local) {
    rawBtn.hidden = true;
    $('#rematch-btn').hidden = false;
    $('#back-hub').href = '/tanks/#lab';
    $('#back-hub').innerHTML = '<span aria-hidden="true">←</span> 返回坦克库';
  } else {
    rawBtn.hidden = false;
    rawBtn.href = '/showcase/' + encodeURIComponent(data.id) + '.json';
    $('#rematch-btn').hidden = true;
    $('#back-hub').href = '/tanks/';
    $('#back-hub').innerHTML = '<span aria-hidden="true">←</span> 坦克大厅';
  }

  renderRoster();
  buildEvents();
  // 应用 URL 传入的主角焦点
  setFocusSide(resolveFocusSide(wantFocusQuery));
  for (const b of $('#match-list').querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.id === data.id));
  status(data.result || '回放就绪');
}

async function openReplay(id, label = '示例对局') {
  try {
    const data = await loadShowcase(id);
    if (!Array.isArray(data.frames) || !data.frames.length) throw Error('这一局没有帧');
    install(data, label);
    return true;
  } catch (error) {
    status('打不开这局回放：' + error.message, true);
    return false;
  }
}

// ---- 本地演武：同阵容换随机种子再来一局 -----------------------------------
async function localRematch() {
  if (busy || !replay || !replay.local) return;
  busy = true;
  playing = false;
  syncPlay();
  $('#rematch-btn').disabled = true;
  $('#result').hidden = true;
  $('#loading').hidden = false;
  $('#load-kicker').textContent = replay.mode === 'duel' ? 'LOCAL 1V1 · 本地运算' : 'LOCAL 4P · 本地运算';
  $('#load-title').textContent = '浏览器正在重新推演…';
  $('#compute-fill').style.transform = 'scaleX(0.08)';
  try {
    const seats = replay.seats.map((s) => ({id: s.id, name: s.name, model: s.model, effort: s.effort}));
    const nextReplay = await runLocalTankMatch({
      mode: replay.mode || 'brawl',
      mapId: replay.mapId || 'crossroads',
      seed: ((Math.random() * 0x7fffffff) >>> 0) || 13,
      seats,
      onProgress(tick, total) {
        const p = Math.max(0.08, Math.min(1, tick / total));
        $('#compute-fill').style.transform = `scaleX(${p})`;
        $('#compute-pct').textContent = `${Math.round(p * 100)}%`;
      },
    });
    await saveLocalReplay(nextReplay);
    wantFocusQuery = focusSide || '';
    install(nextReplay, nextReplay.mode === 'duel' ? '本地 1v1' : '本地混战');
  } catch (err) {
    status('本地重赛失败：' + err.message, true);
  } finally {
    busy = false;
    $('#loading').hidden = true;
    $('#rematch-btn').disabled = false;
  }
}

// ---- 左侧历史对局列表 -----------------------------------------------------
async function loadMatches() {
  let list = [];
  try { list = await listShowcase('tanks'); } catch {}
  const box = $('#match-list');
  box.replaceChildren();
  $('#archive-count').textContent = String(list.length);
  for (const m of list) {
    const li = document.createElement('li'), b = document.createElement('button');
    b.type = 'button';
    b.dataset.id = m.id;
    const winner = (m.seats || []).find((s) => s.rank === 1);
    b.innerHTML = '<time></time><span><b></b><small></small></span>';
    b.querySelector('time').textContent = m.modeLabel.replace(' ', '\n');
    b.querySelector('b').textContent = winner ? `${winner.name} 胜出` : (m.result || '坦克对局');
    b.querySelector('small').textContent = [MAPS[m.mapId] || m.mapId, m.length ? `${m.length} 拍` : '', (m.seats || []).map((s) => s.name).join(' · ')].filter(Boolean).join(' · ');
    b.addEventListener('click', () => {
      wantFocusQuery = '';
      openReplay(m.id);
    });
    if (replay) b.setAttribute('aria-pressed', String(m.id === replay.id));
    li.append(b);
    box.append(li);
  }
  return list;
}

// ---- 事件绑定 -------------------------------------------------------------
$('#play').addEventListener('click', toggle);
$('#scrub').addEventListener('input', (e) => seek(Number(e.target.value)));
$('#to-start').addEventListener('click', () => seek(0));
$('#replay').addEventListener('click', () => { seek(0); playing = true; syncPlay(); });
$('#close-result').addEventListener('click', () => { closedResult = true; $('#result').hidden = true; });
$('#rematch-btn').addEventListener('click', localRematch);

document.querySelectorAll('.tk-left-tabs button').forEach((btn) => {
  btn.addEventListener('click', () => {
    const target = btn.dataset.pane;
    document.querySelectorAll('.tk-left-tabs button').forEach((x) => x.setAttribute('aria-selected', String(x === btn)));
    document.querySelectorAll('.tk-pane').forEach((p) => { p.hidden = p.dataset.paneBody !== target; });
  });
});
document.querySelectorAll('#speed-seg button').forEach((b) => {
  b.addEventListener('click', () => {
    playSpeed = Number(b.dataset.speed) || 1;
    document.querySelectorAll('#speed-seg button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
  });
});
$('#rules').addEventListener('click', () => $('#help-dialog').showModal());
for (const d of document.querySelectorAll('dialog')) {
  d.querySelector('[data-close]').addEventListener('click', () => d.close());
  d.addEventListener('click', (e) => { if (e.target === d) d.close(); });
}
document.addEventListener('keydown', (e) => {
  if (!replay || document.querySelector('dialog[open]') || /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName)) return;
  if (e.code === 'Space') { e.preventDefault(); toggle(); }
  else if (e.code === 'ArrowLeft') { e.preventDefault(); seek(frameIndex - 1); }
  else if (e.code === 'ArrowRight') { e.preventDefault(); seek(frameIndex + 1); }
});
document.addEventListener('visibilitychange', () => { if (document.hidden && playing) { playing = false; syncPlay(); } });

// ---- 主渲染循环 -----------------------------------------------------------
function loop(time) {
  const dt = Math.min((time - lastTime) / 1000 || 0, 0.15);
  lastTime = time;
  if (replay) {
    const curTick = replay.frames[frameIndex].tick;
    if (playing) {
      const span = Math.max(1, (replay.frames[frameIndex + 1] || replay.frames[frameIndex]).tick - curTick);
      const slow = playbackScale(curTick + fraction);
      fraction += (dt * 10 * playSpeed * slow) / span;
      while (fraction >= 1) {
        fraction--;
        if (frameIndex < lastIndex()) frameIndex++;
        else { playing = false; fraction = 0; syncPlay(); lastHud = -1; break; }
      }
    }
    if (lastHud !== frameIndex) { hud(); lastHud = frameIndex; }
    const cur = replay.frames[frameIndex], next = replay.frames[frameIndex + 1];
    const smooth = next && next.tick - cur.tick === 1;
    const blend = smooth ? fraction : 0;
    renderer.draw(cur, {
      next: smooth ? next : null,
      blend,
      events: recentEffects(effects, cur.tick + blend),
      reduced: motion.matches,
      theme: html.dataset.theme === 'ink' ? 'ink' : 'paper',
      skin: skinMode === 'paper' ? cachedSkin : undefined,
      focusSide,
    });
  }
  requestAnimationFrame(loop);
}

// ---- 启动 ----------------------------------------------------------------
async function boot() {
  // 加载选手库（优先 API，离线兜底用本地镜像 roster.json）
  try {
    const state = await api('/api/tanks/brawl/state');
    roster = state.roster || [];
  } catch {
    try {
      const localRoster = await api('/tanks/local/roster.json');
      roster = (localRoster.entries || []).map((e) => ({...e, effort: e.reasoningEffort}));
    } catch {}
  }

  const listPromise = loadMatches();
  if (params.get('local') === '1') {
    const local = await loadLocalReplay();
    if (local && Array.isArray(local.frames) && local.frames.length) {
      install(local, local.mode === 'duel' ? '本地 1v1' : '本地混战');
      return;
    }
  }

  const list = await listPromise;
  const want = params.get('replay');
  const ok = want && list.some((m) => m.id === want) ? await openReplay(want) : false;
  if (!ok) {
    // ?mode=duel 打开第一场 1v1 拆家，否则第一场四人乱斗
    const mode = params.get('mode') === 'duel' ? 'tank-duel' : 'tank-brawl';
    const first = list.find((m) => m.mode === mode) || list[0];
    if (!first || !(await openReplay(first.id))) {
      $('#empty-arena').hidden = false;
      $('#mode-badge').textContent = '暂无回放';
    }
  }
}
requestAnimationFrame(loop);
boot();
