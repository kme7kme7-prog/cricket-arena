// 坦克大战页控制器。页面布局和观战逻辑沿用上一代项目的坦克页（show1 坦克包 app/tanks/app.mjs 的观战部分），
// 数据换成本仓库赛场的真实端点（没有一个数字是编的）：
//
//   GET  /api/tanks/brawl/state        坦克榜 + 选手库（模型、思考强度）
//   GET  /api/tanks/brawl/matches      对局记录
//   GET  /api/tanks/brawl/replay?id=   一局回放：frames[i] 是第 i 拍决策前的完整局面，带这一拍的弹道
//   POST /api/tanks/brawl/match        现场打一局（不计分）
//
// 上一代页面的布阵桌（画地图、挑坦克库、浏览器里算比赛）先不搬，以后单独做。
import {createRenderer, prepareEffects, recentEffects, COLORS} from './render.js';

const $ = (selector) => document.querySelector(selector);
const SIDES = ['A', 'B', 'C', 'D'];
// 地图名来自引擎 games/tanks/engine/core/brawl-maps.js
const MAPS = {crossroads: '十字猎场', islands: '四桥孤岛', ruins: '环形废墟'};
const INTENTS = {
  advance: '向前推进', flank: '侧翼转移', hold: '原地观察', pursue: '追击目标', retreat: '撤离交锋',
  resupply: '争抢补给', defend: '防守', siege: '进攻', unknown: '等待行动',
};
// 模型 logo：和上一代页面同一份映射（brands/SOURCES.md 记录了来源）
const LOGOS = [
  ['GLM', 'zai.svg'], ['GPT', 'openai.svg'], ['DeepSeek', 'deepseek.ico'], ['Kimi', 'kimi.ico'],
  ['Claude', 'claude.png'], ['Gemini', 'google.png'], ['LongCat', 'longcat.svg'], ['MiniMax', 'minimax.ico'], ['MiMo', 'mimo.png'],
];
const logoOf = (model) => { const hit = LOGOS.find(([p]) => String(model || '').startsWith(p)); return hit ? `/tanks/brands/${hit[1]}` : null; };
const motion = matchMedia('(prefers-reduced-motion: reduce)');

const renderer = createRenderer($('#board'));
let roster = [];           // /state 里的选手库
let replay = null;         // 当前回放
let effects = [];
let eventRows = [];
let frameIndex = 0, fraction = 0, playing = false, closedResult = false, lastHud = -1, lastTime = 0;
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
    name: seat.name || known?.name || `选手 ${side}`,
    model: known?.model || seat.name || `选手 ${side}`,
    effort: known?.effort,
    logo: known ? logoOf(known.model) : null,
  };
}
function workMeta(entry, showName = true) {
  const meta = document.createElement('span');
  meta.className = 'work-meta';
  if (showName) {
    const name = document.createElement('span');
    name.className = 'work-name';
    name.textContent = entry.name;
    meta.append(name);
  }
  if (['default', 'medium', 'high', 'max'].includes(entry.effort)) {
    const badge = document.createElement('span');
    badge.className = 'reasoning-badge';
    badge.textContent = entry.effort;
    badge.title = `生成此坦克时的思考强度：${entry.effort}`;
    meta.append(badge);
  }
  return meta;
}

// ---- 右栏：本场选手 -------------------------------------------------------
function renderRoster() {
  $('#roster').replaceChildren();
  for (const [i, id] of SIDES.entries()) {
    const r = identity(id), card = document.createElement('div');
    card.className = 'entrant';
    card.dataset.side = id;
    card.style.setProperty('--c', COLORS[i]);
    card.setAttribute('aria-pressed', 'false');
    const head = document.createElement('div');
    head.className = 'entrant-select';
    const img = document.createElement('img');
    img.className = 'entrant-logo';
    img.alt = '';
    if (r.logo) img.src = r.logo; else img.hidden = true;
    const text = document.createElement('span');
    text.className = 'entrant-copy';
    const model = document.createElement('strong');
    model.textContent = r.model;
    text.append(model, workMeta(r));
    const letter = document.createElement('span');
    letter.className = 'entrant-letter';
    letter.textContent = id;
    head.append(img, text, letter);
    const data = document.createElement('div');
    data.className = 'entrant-data';
    data.innerHTML = '<span class="life"></span><span class="armor"></span><span class="points"></span>';
    const intent = document.createElement('p');
    intent.className = 'intent';
    card.append(head, data, intent);
    $('#roster').append(card);
  }
}

// ---- 左栏：交锋记录 -------------------------------------------------------
function eventText(e) {
  return String(e.text || '').replace(/\b[A-D]\b/g, (id) => identity(id).name);
}
function buildEvents() {
  $('#events').replaceChildren();
  eventRows = [];
  for (const e of replay.events || []) {
    if (!['frag', 'eliminated', 'rapid', 'repair', 'zone', 'timeout', 'error'].includes(e.kind)) continue;
    const li = document.createElement('li'), button = document.createElement('button'),
      time = document.createElement('time'), text = document.createElement('span');
    button.type = 'button';
    time.textContent = `${(e.tick / 10).toFixed(1)}s`;
    text.textContent = eventText(e);
    button.append(time, text);
    button.addEventListener('click', () => seek(indexOfTick(e.tick)));
    li.append(button);
    li.hidden = true;
    $('#events').append(li);
    eventRows.push({li, e});
  }
}

// ---- 播放 ----------------------------------------------------------------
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
  $('#result-detail').textContent = `${(tickOf(lastIndex()) / 10).toFixed(1)} 秒 · ${alive <= 1 && tickOf(lastIndex()) < 599 ? '生存结算' : '到时结算'}`;
  $('#standings').replaceChildren();
  for (const row of [...seats].sort((a, b) => (a.rank || 9) - (b.rank || 9))) {
    const line = document.createElement('div');
    line.className = 'standing';
    const place = document.createElement('span'), name = document.createElement('span'), score = document.createElement('small');
    place.textContent = String(row.rank).padStart(2, '0');
    const entry = identity(row.side), model = document.createElement('span');
    model.className = 'standing-model';
    model.textContent = entry.model;
    const shared = seats.filter((o) => identity(o.side).model === entry.model).length > 1;
    name.append(model, workMeta(entry, shared));
    name.style.color = COLORS[SIDES.indexOf(row.side)];
    score.textContent = ['error', 'timeout'].includes(row.status)
      ? (row.status === 'timeout' ? '计算超时' : '运行异常')
      : `${row.points} 分 / ${row.kills} 击毁`;
    line.append(place, name, score);
    $('#standings').append(line);
  }
  $('#result').hidden = closedResult;
}
function hud() {
  const f = replay.frames[frameIndex], ended = frameIndex === lastIndex(), tick = f.tick;
  $('#phase').textContent = ended ? '本场结束'
    : ({skirmish: '四方争夺', collapse: '缩圈中', finale: '最后决胜'}[f.arena && f.arena.phase] || '交战中');
  const seconds = Math.max(0, 60 - tick / 10).toFixed(1).split('.');
  $('#clock').innerHTML = `${seconds[0]}<span>.${seconds[1]}</span>`;
  const format = (t) => `${String(Math.floor(t / 600)).padStart(2, '0')}:${String(Math.floor(t / 10) % 60).padStart(2, '0')}`;
  $('#time-read').textContent = `${format(tick)} / ${format(tickOf(lastIndex()))}`;
  $('#scrub').value = frameIndex;
  for (const id of SIDES) {
    const t = f.tanks[id], sc = f.scores[id] || {}, card = $(`.entrant[data-side="${id}"]`);
    if (!t || !card) continue;
    card.classList.toggle('out', !t.lives);
    card.querySelector('.life').textContent = '● '.repeat(Math.max(0, t.lives)) + '○ '.repeat(Math.max(0, 3 - t.lives));
    card.querySelector('.armor').textContent = `装甲 ${Math.max(0, t.hp)} / ${t.maxHp || 2}`;
    card.querySelector('.points').textContent = String(sc.points ?? 0).padStart(2, '0');
    card.querySelector('.intent').textContent = sc.status === 'timeout' ? '计算超时'
      : sc.status === 'error' ? '运行异常'
        : !t.lives ? '已出局'
          : !t.onField ? `${(t.respawnTicks / 10).toFixed(1)} 秒后复活`
            : `${INTENTS[t.intent] || '观察战场'} · ${sc.kills ?? 0} 击毁`;
  }
  for (const {li, e} of eventRows) li.hidden = e.tick > tick;
  if (ended && !playing) showResult();
  else $('#result').hidden = true;
}

function install(data, label) {
  replay = data;
  effects = prepareEffects({frames: data.frames, events: data.events || []});
  frameIndex = 0; fraction = 0; closedResult = false; lastHud = -1;
  playing = !motion.matches;
  syncPlay();
  $('#empty-arena').hidden = true;
  $('#mode-badge').textContent = label;
  $('#map-title').textContent = MAPS[data.mapId] || data.mapId || '坦克大战';
  $('#scrub').max = String(lastIndex());
  $('#raw-replay').href = '/api/tanks/brawl/replay?id=' + encodeURIComponent(data.id);
  renderRoster();
  buildEvents();
  for (const li of $('#match-list').querySelectorAll('button')) li.setAttribute('aria-pressed', String(li.dataset.id === data.id));
  status(data.sampled
    ? `${data.result || ''} · 这是早期按 ${data.stride} 拍抽样存的回放，画面会逐帧跳`
    : (data.result || '回放就绪'));
}

async function openReplay(id, label = '对局回放') {
  try {
    const data = await api('/api/tanks/brawl/replay' + (id ? '?id=' + encodeURIComponent(id) : ''));
    if (!data.ok || !Array.isArray(data.frames) || !data.frames.length) throw Error(data.error || '这一局的帧已被回收');
    install(data, label);
    return true;
  } catch (error) {
    status('打不开这局回放：' + error.message, true);
    return false;
  }
}

// ---- 左栏：最近对局 -------------------------------------------------------
async function loadMatches() {
  let list = [];
  try { list = (await api('/api/tanks/brawl/matches')).matches || []; } catch {}
  const box = $('#match-list');
  box.replaceChildren();
  const playable = list.filter((m) => m.playable);
  $('#archive-count').textContent = `${playable.length} / ${list.length}`;
  for (const m of list.slice(0, 24)) {
    const li = document.createElement('li'), b = document.createElement('button');
    b.type = 'button';
    b.dataset.id = m.id;
    b.disabled = !m.playable;
    const winner = (m.seats || []).find((s) => s.rank === 1);
    b.innerHTML = '<time></time><span><b></b><small></small></span>';
    b.querySelector('time').textContent = date(m.at).replace(' ', '\n');
    b.querySelector('b').textContent = winner ? `${winner.name} 胜出` : (m.result || '坦克对局');
    b.querySelector('small').textContent = [MAPS[m.mapId] || m.mapId, m.ticks ? `${m.ticks} 拍` : '', m.rated === false ? '不计分' : '', m.playable ? '' : '帧已回收'].filter(Boolean).join(' · ');
    if (m.playable) b.addEventListener('click', () => openReplay(m.id));
    if (replay) b.setAttribute('aria-pressed', String(m.id === replay.id));
    li.append(b);
    box.append(li);
  }
  return list;
}

// ---- 坦克榜 ---------------------------------------------------------------
function renderBoard(state) {
  const rows = state.standings || [];
  $('#board-note').textContent = rows.length ? (state.note || `${rows.length} 位选手`) : '还没有计分的对局。';
  $('#rankings').replaceChildren(...rows.map((r, i) => {
    const tr = document.createElement('tr');
    const known = roster.find((b) => b.id === r.id) || roster.find((b) => b.name === r.name);
    const wr = r.played ? Math.round((r.wins / r.played) * 100) + '%' : '—';
    tr.innerHTML = '<td class="rank"></td><td class="who"><b></b><small></small></td><td class="rating"></td><td></td><td></td><td></td>';
    const td = tr.children;
    td[0].textContent = String(r.rank ?? i + 1).padStart(2, '0');
    td[1].querySelector('b').textContent = r.name;
    td[1].querySelector('small').textContent = [known?.model, r.provisional ? `定级中 ${r.played}/${r.placementGames}` : `胜率 ${wr}`, r.faults ? `故障 ${r.faults}` : ''].filter(Boolean).join(' · ');
    td[2].textContent = r.elo;
    td[3].textContent = `${r.wins} · ${r.draws} · ${r.losses}`;
    td[4].textContent = `${r.kills ?? 0} / ${r.deaths ?? 0}`;
    td[5].textContent = r.played;
    return tr;
  }));
}

// ---- 现场打一局 -----------------------------------------------------------
async function liveMatch() {
  if (busy) return;
  busy = true;
  playing = false;
  syncPlay();
  $('#start').disabled = true;
  $('#empty-start').disabled = true;
  $('#result').hidden = true;
  $('#loading').hidden = false;
  document.body.dataset.state = 'computing';
  status('四位选手已入场，服务器正在跑这一局（一般十几秒）。');
  try {
    const data = await api('/api/tanks/brawl/match', {
      method: 'POST', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({rated: false, seed: crypto.getRandomValues(new Uint32Array(1))[0] >>> 1}),
    });
    if (!data.ok) throw Error(data.error || '这一局没跑成');
    await loadMatches();
    await openReplay(data.id, '现场对局');
  } catch (error) {
    status('现场对局没跑成：' + error.message, true);
  } finally {
    busy = false;
    $('#loading').hidden = true;
    $('#start').disabled = false;
    $('#empty-start').disabled = false;
    document.body.dataset.state = 'watch';
  }
}

// ---- 事件 ----------------------------------------------------------------
$('#play').addEventListener('click', toggle);
$('#scrub').addEventListener('input', (e) => seek(Number(e.target.value)));
$('#to-start').addEventListener('click', () => seek(0));
$('#replay').addEventListener('click', () => { seek(0); playing = true; syncPlay(); });
$('#close-result').addEventListener('click', () => { closedResult = true; $('#result').hidden = true; });
$('#start').addEventListener('click', liveMatch);
$('#empty-start').addEventListener('click', liveMatch);
const openDialog = (id) => $(id).showModal();
$('#open-board').addEventListener('click', () => openDialog('#board-dialog'));
$('#board-link').addEventListener('click', () => openDialog('#board-dialog'));
$('#open-guide').addEventListener('click', () => openDialog('#guide-dialog'));
$('#rules').addEventListener('click', () => openDialog('#help-dialog'));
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

// 每秒 10 拍（上一代页面 1× 的速度）；老的抽样回放一帧隔好几拍，按拍数折算
function loop(time) {
  const dt = Math.min((time - lastTime) / 1000 || 0, 0.15);
  lastTime = time;
  if (replay) {
    if (playing) {
      const span = Math.max(1, (replay.frames[frameIndex + 1] || replay.frames[frameIndex]).tick - replay.frames[frameIndex].tick);
      fraction += (dt * 10 * Number($('#speed').value)) / span;
      while (fraction >= 1) {
        fraction--;
        if (frameIndex < lastIndex()) frameIndex++;
        else { playing = false; fraction = 0; syncPlay(); lastHud = -1; break; }
      }
    }
    if (lastHud !== frameIndex) { hud(); lastHud = frameIndex; }
    const cur = replay.frames[frameIndex], next = replay.frames[frameIndex + 1];
    // 只有相邻两帧正好差一拍才插值；抽样回放到点就跳，不编中间的位置
    const smooth = next && next.tick - cur.tick === 1;
    const blend = smooth ? fraction : 0;
    renderer.draw(cur, {
      next: smooth ? next : null, blend,
      events: recentEffects(effects, cur.tick + blend),
      reduced: motion.matches,
      theme: document.documentElement.dataset.theme === 'ink' ? 'ink' : 'paper',
    });
  }
  requestAnimationFrame(loop);
}

// ---- 启动 ----------------------------------------------------------------
async function boot() {
  try {
    const state = await api('/api/tanks/brawl/state');
    roster = state.roster || [];
    renderBoard(state);
  } catch (error) {
    status('读不到 /api/tanks/brawl/state：先确认 node tools/arena.cjs 在跑。' + error.message, true);
  }
  const list = await loadMatches();
  const want = new URLSearchParams(location.search).get('replay');
  const ok = want ? await openReplay(want, '对局回放') : false;
  if (!ok) {
    const latest = list.find((m) => m.playable);
    if (!latest || !(await openReplay(latest.id, '最近一局'))) {
      $('#empty-arena').hidden = false;
      $('#mode-badge').textContent = '暂无回放';
      status(list.length ? '历史对局的帧已回收，现场打一局就有新回放。' : '还没有记录的对局。');
    }
  }
}
requestAnimationFrame(loop);
boot();
