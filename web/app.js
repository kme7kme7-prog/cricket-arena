'use strict';
// cricket-arena viewer controller.
//
// Provenance: the top half of this file (constants, show(), buildMoments(),
// the frame player, file import, the duel submit path and loadLeague()) is the
// recovered 11-18 body — real recorded bytes from a whole-file echo in the
// session log, unchanged except where noted. Everything below the `BUILD:`
// marker is authored to wire up the DOM that web/index.html actually defines:
// the gallery/compare modes, roster readouts, the finish banner, the event log
// and the league/rotation panels.
//
// Contract with the other two scripts (load order is
// show1-board.js -> watch-events.js -> app.js):
//
//   window.CricketBoard = {drawFrame, describeCell, isVisible, isCut, palette,
//                          TEAM_NAMES, TERRAIN_NAMES, GLYPHS}
//   window.CricketReport = {eventsFor(match), recent(events, frame, view, n)}
//
// Frame shape: { width, height, frames: [{turn, cells: [{terrain, owner,
// army, supplied, visible}], note}], title, result }
const el = (id) => document.getElementById(id);
const board = el('board');
const ctx = board.getContext('2d');

const Board = window.CricketBoard;
const Report = window.CricketReport;
const terrainNames = Board.TERRAIN_NAMES;
const glyphs = Board.GLYPHS;
const teamNames = Board.TEAM_NAMES;

// --- state ----------------------------------------------------------------
let match;
let frameIndex = 0;
let prevFrame = null;
let frameChangedAt = 0;
let selected = -1;
let playing = false;
let playAccumulator = 0;
let lastRafAt = 0;
let mode = 'demo';
let request = 0;
let events = [];
let compare = null; // {label, match, index} for the second replay
let galleryScenes = [];
let leagueRule = 'standard';

// --- small helpers --------------------------------------------------------
function status(message) {
  const box = el('status');
  if (!box) return;
  box.textContent = message;
  box.hidden = !message;
}

function stop() {
  playing = false;
  playAccumulator = 0;
  if (el('play')) el('play').textContent = '播放';
}

function setPressed(active) {
  for (const id of ['gallery', 'duel', 'demo']) {
    const b = el(id);
    if (b) b.setAttribute('aria-pressed', String(id === active));
  }
}

function currentView() {
  const v = el('view');
  return v ? Number(v.value) : -1;
}

// --- match loading --------------------------------------------------------
function show(data) {
  if (
    !Number.isInteger(data.width) ||
    !Number.isInteger(data.height) ||
    !data.frames?.length ||
    data.frames.some((f) => f.cells?.length !== data.width * data.height)
  ) {
    throw Error('对局记录的棋盘尺寸有误');
  }
  match = data;
  frameIndex = 0;
  prevFrame = null;
  frameChangedAt = 0;
  selected = -1;
  compare = null;
  stop();

  el('seek').max = data.frames.length - 1;
  el('title').textContent = data.title || '对局棋盘';
  el('view').value = '-1';
  if (el('compare-control')) el('compare-control').hidden = true;
  if (el('compare-record')) el('compare-record').replaceChildren();

  events = Report ? Report.eventsFor(data) : [];
  buildMoments();
  buildRoster(data);
  buildFinish(data);

  // Open on the deciding frame, not turn 0. A finished match is far more
  // legible if the viewer lands where the generalship actually ended; the
  // transport is right there to rewind. This only applies when the match is
  // over and the result is a real outcome rather than a mid-game note.
  const last = data.frames[data.frames.length - 1];
  const outcome = typeof data.result === 'string' ? data.result : last?.note || '';
  if (/胜|负|平|夺/.test(outcome)) {
    // Start right before the decisive clash so viewers immediately see both armies in motion.
    frameIndex = Math.max(0, data.frames.length - Math.min(24, Math.max(10, Math.floor(data.frames.length * 0.12))));
  }

  render();
}

// The demo mode's "look at the cut / look at the recovery" shortcuts.
function buildMoments() {
  const row = el('moments');
  if (!row) return;
  row.replaceChildren();
  if (mode !== 'demo' || !match) return;

  let cut = -1;
  for (let i = 1; i < match.frames.length; i++) {
    const cells = match.frames[i].cells;
    const prev = match.frames[i - 1].cells;
    const city =
      cut >= 0
        ? cut
        : cells.findIndex(
            (c, j) =>
              c.terrain === 'city' && c.owner === 0 && prev[j].owner === 0 && prev[j].supplied && !c.supplied
          );
    if (city < 0) continue;
    if (Boolean(prev[city].supplied) === Boolean(cells[city].supplied)) continue;

    const connected = Boolean(cells[city].supplied);
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = (connected ? '看恢复' : '看断供') + ' · ' + match.frames[i].turn;
    b.onclick = () => {
      stop();
      selected = city;
      advance(i);
    };
    row.append(b);
    cut = city;
    if (connected) break;
  }
  row.hidden = !row.childElementCount;
}

function buildRoster(data) {
  const names = data.seats || data.players || [];
  const blue = names[0]?.name || names[0] || data.blue || '蓝方';
  const red = names[1]?.name || names[1] || data.red || '红方';
  if (el('blueName')) el('blueName').textContent = blue;
  if (el('redName')) el('redName').textContent = red;
  if (el('board-mode')) {
    el('board-mode').textContent =
      mode === 'demo' ? '断粮战例' : mode === 'gallery' ? '正式对局' : mode === 'file' ? '回放' : '自由约战';
  }
  if (el('board-size')) el('board-size').textContent = data.width + ' × ' + data.height;
  if (el('board-scale')) el('board-scale').textContent = data.width + ' × ' + data.height;
  if (el('supply-key')) el('supply-key').hidden = !(data.rules && data.rules !== 'standard');
}

function buildFinish(data) {
  const box = el('finish');
  if (!box) return;
  const last = data.frames[data.frames.length - 1];
  const text = typeof data.result === 'string' ? data.result : last?.note || '';
  const over = /胜|负|平|结束|夺/.test(text);
  box.hidden = !over;
  if (!over) return;
  if (el('finish-result')) el('finish-result').textContent = text;
  const watch = el('watch-ending');
  if (watch) {
    watch.onclick = () => {
      stop();
      advance(Math.max(0, data.frames.length - 11));
    };
  }
}

// --- rendering ------------------------------------------------------------
function render() {
  const view = currentView();

  if (el('moments')) {
    el('moments').hidden = !match || mode !== 'demo' || view !== -1 || !el('moments').childElementCount;
  }
  for (const id of ['view', 'play', 'speed', 'seek', 'prev', 'next']) {
    if (el(id)) el(id).disabled = !match;
  }
  if (el('save-file')) el('save-file').disabled = !match;

  if (!match) {
    ctx.clearRect(0, 0, board.width, board.height);
    if (el('counter')) el('counter').textContent = '等待对局';
    if (el('event')) el('event').textContent = '选择两名选手后开始对局。';
    if (el('tile')) el('tile').textContent = '选择地块查看详情。';
    for (const id of ['blueLand', 'blueArmy', 'redLand', 'redArmy']) if (el(id)) el(id).textContent = '—';
    if (el('seek')) el('seek').value = 0;
    if (el('event-log')) el('event-log').replaceChildren();
    if (el('board-empty')) el('board-empty').hidden = false;
    return;
  }
  if (el('board-empty')) el('board-empty').hidden = true;

  const frame = match.frames[frameIndex];

  // Size the canvas to the available box, keeping square tiles.
  const wrap = el('board-wrap');
  const availW = (wrap && wrap.clientWidth ? wrap.clientWidth : 640) - 30;
  const availH = window.innerHeight - 300;
  const cellPx = Math.max(8, Math.min(availW / match.width, Math.max(160, availH) / match.height, 62));
  const w = Math.max(1, Math.floor(cellPx * match.width));
  const h = Math.max(1, Math.floor(cellPx * match.height));
  const dpr = window.devicePixelRatio || 1;

  const pw = Math.round(w * dpr);
  const ph = Math.round(h * dpr);
  if (board.width !== pw || board.height !== ph) {
    board.style.width = w + 'px';
    board.style.height = h + 'px';
    board.width = pw;
    board.height = ph;
  }

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  const cellW = w / match.width;
  const cellH = h / match.height;
  const flash = matchMedia('(prefers-reduced-motion: reduce)').matches
    ? 0
    : Math.max(0, 1 - (performance.now() - frameChangedAt) / 340);
  const drawn = Board.drawFrame(ctx, frame, {
    cols: match.width,
    rows: match.height,
    cellW,
    cellH,
    width: w,
    height: h,
    view,
    selected,
    previous: prevFrame,
    flash,
  });

  if (el('tile')) el('tile').textContent = drawn.detail || '选择棋盘上的格子查看兵力与补给。';
  if (el('blueLand')) el('blueLand').textContent = drawn.land[0];
  if (el('redLand')) el('redLand').textContent = drawn.land[1];
  const blueA = armyTotal(frame, 0);
  const redA = armyTotal(frame, 1);
  if (el('blueArmy')) el('blueArmy').textContent = blueA;
  if (el('redArmy')) el('redArmy').textContent = redA;
  const totalLand = Math.max(1, drawn.land[0] + drawn.land[1]);
  if (el('blueBar')) el('blueBar').style.width = ((drawn.land[0] / totalLand) * 100).toFixed(1) + '%';
  if (el('redBar')) el('redBar').style.width = ((drawn.land[1] / totalLand) * 100).toFixed(1) + '%';

  const last = frameIndex === match.frames.length - 1;
  if (el('event')) {
    el('event').textContent =
      view !== -1
        ? '当前显示' + teamNames[view] + '在这一回合可见的格子。'
        : (last && typeof match.result === 'string' ? match.result : null) ||
          frame.note ||
          (last ? '对局结束' : '对局进行中');
  }
  if (el('seek')) el('seek').value = frameIndex;
  if (el('counter')) {
    el('counter').textContent = '回合 ' + frame.turn + ' / ' + match.frames.at(-1).turn;
  }
  if (el('prev')) el('prev').disabled = frameIndex === 0;
  if (el('next')) el('next').disabled = last;

  renderEvents(view);
}

function armyTotal(frame, owner) {
  let total = 0;
  for (const cell of frame.cells) {
    if (cell.owner === owner && cell.terrain !== 'mountain') total += cell.army;
  }
  return total;
}

// --- event log ------------------------------------------------------------
function renderEvents(view) {
  const box = el('event-log');
  if (!box || !Report) return;
  const list = Report.recent(events, match.frames[frameIndex].turn, view, 8);
  box.replaceChildren();
  for (const ev of list) {
    const b = document.createElement('button');
    b.type = 'button';
    const when = document.createElement('span');
    when.textContent = '第 ' + ev.frame + ' 回合';
    b.append(when, document.createTextNode(ev.text));
    b.onclick = () => {
      stop();
      selected = ev.cell;
      advance(match.frames.findIndex((f) => f.turn === ev.frame));
      render();
    };
    box.append(b);
  }
  if (el('event-empty')) el('event-empty').hidden = Boolean(list.length);
}

// --- transport (Show1 cadence: 1x = 2 turns/sec, 4x = 8 turns/sec) --------
function advance(index) {
  const clamped = Math.max(0, Math.min(index, match.frames.length - 1));
  if (clamped === frameIndex) return;
  prevFrame = match.frames[frameIndex];
  frameIndex = clamped;
  frameChangedAt = performance.now();
  render();
}

function play() {
  if (!match) return;
  if (playing) {
    stop();
    return;
  }
  if (frameIndex === match.frames.length - 1) {
    prevFrame = null;
    frameIndex = 0;
    frameChangedAt = 0;
    render();
  }
  playing = true;
  playAccumulator = 0;
  lastRafAt = performance.now();
  el('play').textContent = '暂停';
}

function animate(now) {
  const elapsed = Math.min(200, Math.max(0, now - (lastRafAt || now)));
  lastRafAt = now;
  if (match && playing) {
    const speed = Math.max(0.25, Number(el('speed')?.value) || 4);
    playAccumulator += (elapsed * speed) / 500;
    const step = Math.floor(playAccumulator);
    if (step > 0) {
      playAccumulator -= step;
      advance(frameIndex + step);
      if (frameIndex === match.frames.length - 1) stop();
    } else if (now - frameChangedAt < 360) {
      render();
    }
  } else if (match && frameChangedAt && now - frameChangedAt < 360) {
    render();
  }
  requestAnimationFrame(animate);
}
requestAnimationFrame(animate);

el('play').onclick = play;
el('prev').onclick = () => {
  stop();
  advance(frameIndex - 1);
};
el('next').onclick = () => {
  stop();
  advance(frameIndex + 1);
};
el('seek').oninput = () => {
  stop();
  advance(Number(el('seek').value));
};
el('speed').onchange = () => {
  playAccumulator = 0;
};
el('view').onchange = render;
document.addEventListener('keydown', (e) => {
  if (!match || /INPUT|SELECT|TEXTAREA/.test(e.target?.tagName || '')) return;
  if (e.key === ' ') {
    e.preventDefault();
    play();
  }
});

board.onclick = (e) => {
  if (!match) return;
  const r = board.getBoundingClientRect();
  const col = Math.floor(((e.clientX - r.left) * match.width) / r.width);
  const row = Math.floor(((e.clientY - r.top) * match.height) / r.height);
  if (col < 0 || row < 0 || col >= match.width || row >= match.height) return;
  selected = row * match.width + col;
  render();
};

board.onkeydown = (e) => {
  if (!match) return;
  const delta = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -match.width, ArrowDown: match.width }[e.key];
  if (!delta) return;
  e.preventDefault();
  const start = selected < 0 ? 0 : selected;
  selected = Math.max(0, Math.min(match.width * match.height - 1, start + delta));
  render();
};

let resize;
window.addEventListener('resize', () => {
  clearTimeout(resize);
  resize = setTimeout(render, 100);
});

// --- http -----------------------------------------------------------------
async function get(url, options) {
  const r = await fetch(url, options);
  if (!r.ok) {
    let msg = '请求失败（' + r.status + '）';
    try {
      const body = await r.json();
      msg = body.error || msg;
    } catch {}
    throw Error(msg);
  }
  return r.json();
}

// --- modes ----------------------------------------------------------------
async function switchMode(next) {
  const token = ++request;
  mode = next;
  stop();
  match = null;
  events = [];
  setPressed(next);
  render();

  el('title').textContent = next === 'gallery' ? '正式对局' : next === 'demo' ? '断粮战例' : '自由约战';
  if (el('setup')) el('setup').hidden = next !== 'duel';
  if (el('gallery-setup')) el('gallery-setup').hidden = next !== 'gallery';
  if (el('compare-control')) el('compare-control').hidden = next !== 'gallery';
  if (el('start')) el('start').disabled = true;
  status('');

  try {
    if (next === 'demo') {
      const d = await get('/api/demo');
      if (token === request) show(d);
    } else if (next === 'gallery') {
      const data = await get('/api/gallery');
      if (token !== request) return;
      galleryScenes = data.scenes || [];
      const scene = el('gallery-scene');
      scene.replaceChildren(
        ...galleryScenes.map((s, i) => new Option(s.label || s.id || '对局 ' + (i + 1), String(i)))
      );
      scene.onchange = () => loadGallery(token, Number(scene.value));
      if (galleryScenes.length) await loadGallery(token, 0);
      else status('还没有正式对局记录。');
    } else {
      const data = await get('/api/bots');
      if (token !== request) return;
      const bots = data.bots || [];
      for (const id of ['blue', 'red']) el(id).replaceChildren(...bots.map((b) => new Option(b.name, b.id)));
      el('red').selectedIndex = Math.min(1, bots.length - 1);
      if (el('start')) el('start').disabled = !bots.length;
      if (!bots.length) status('还没有可用的选手脚本。');
    }
  } catch (e) {
    if (token === request) status(e.message);
  }
}

async function loadGallery(token, index) {
  const scene = galleryScenes[index];
  if (!scene) return;
  const sel = el('gallery-game');
  const games = scene.games || [];
  sel.replaceChildren(...games.map((g, i) => new Option(g.label || '第 ' + (i + 1) + ' 局', String(i))));
  if (el('gallery-distance')) {
    el('gallery-distance').textContent = scene.note || scene.distance || '';
  }
  const load = async () => {
    const g = games[Number(sel.value)];
    if (!g) return;
    try {
      const d = await get('/api/gallery/replay?id=' + encodeURIComponent(g.id || scene.id));
      if (token !== request) return;
      show(d);
    } catch (e) {
      if (token === request) status(e.message);
    }
  };
  sel.onchange = load;
  if (games.length) await load();
}

for (const id of ['gallery', 'duel', 'demo']) {
  const b = el(id);
  if (b) b.onclick = () => switchMode(id);
}

// --- local replay files ---------------------------------------------------
if (el('open-file')) el('open-file').onclick = () => el('record-file').click();

if (el('record-file')) {
  el('record-file').onchange = async (e) => {
    const files = [...e.target.files];
    if (!files.length) return;
    const token = ++request;
    try {
      const parsed = [];
      for (const file of files.slice(0, 2)) {
        if (file.size > 64 * 1024 * 1024) throw Error('文件超过 64 MB');
        const data = JSON.parse(await file.text());
        validateReplay(data);
        parsed.push({ name: file.name, data });
      }
      if (token !== request) return;
      mode = 'file';
      setPressed(null);
      el('setup').hidden = true;
      if (el('gallery-setup')) el('gallery-setup').hidden = true;

      show({ ...parsed[0].data, title: parsed[0].data.title || parsed[0].name });

      // Two files means "compare": offer the second one in the selector.
      if (parsed.length === 2) {
        compare = { label: parsed[1].name, data: parsed[1].data, index: 0 };
        const sel = el('compare-record');
        sel.replaceChildren(new Option('不显示对照', ''), new Option(parsed[1].name, '0'));
        sel.onchange = () => {
          compare = sel.value === '' ? null : { label: parsed[1].name, data: parsed[1].data, index: 0 };
          render();
        };
        el('compare-control').hidden = false;
      }
      status('');
    } catch (error) {
      if (token === request) status(error.message);
    } finally {
      e.target.value = '';
    }
  };
}

function validateReplay(data) {
  if (
    !Array.isArray(data.frames) ||
    !data.frames.length ||
    data.frames.length > 5000 ||
    !Number.isInteger(data.width) ||
    data.width < 1 ||
    data.width > 128 ||
    !Number.isInteger(data.height) ||
    data.height < 1 ||
    data.height > 128 ||
    data.frames.some(
      (f) =>
        !Number.isInteger(f?.turn) ||
        !Array.isArray(f.cells) ||
        f.cells.length !== data.width * data.height ||
        f.cells.some(
          (c) =>
            !c ||
            !Object.hasOwn(terrainNames, c.terrain) ||
            ![-1, 0, 1].includes(c.owner) ||
            !Number.isInteger(c.army) ||
            typeof c.supplied !== 'boolean' ||
            !Array.isArray(c.visible) ||
            c.visible.length !== 2 ||
            c.visible.some((v) => typeof v !== 'boolean')
        )
    )
  ) {
    throw Error('请选择含逐回合棋盘的将军棋回放 JSON');
  }
}

if (el('save-file')) {
  el('save-file').onclick = () => {
    if (!match) return;
    const blob = new Blob([JSON.stringify(match)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = (match.title || 'replay').replace(/[\\/:*?"<>|]/g, '_') + '.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
}

// --- duel -----------------------------------------------------------------
if (el('shuffle')) {
  el('shuffle').onclick = () => {
    el('seed').value = String(Math.floor(Math.random() * 4294967295));
  };
}

if (el('setup')) {
  el('setup').onsubmit = async (e) => {
    e.preventDefault();
    const token = ++request;
    el('start').disabled = true;
    stop();
    status('正在本机演算对局…');
    try {
      const data = await get('/api/match', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          blue: el('blue').value,
          red: el('red').value,
          seed: Number(el('seed').value),
          rules: el('rules') ? el('rules').value : undefined,
        }),
      });
      if (token === request) {
        show(data);
        status('');
      }
    } catch (error) {
      if (token === request) status(error.message);
    } finally {
      if (token === request) el('start').disabled = false;
    }
  };
}

// --- theme ----------------------------------------------------------------
function applyTheme(next) {
  document.documentElement.dataset.theme = next === 'ink' ? 'ink' : 'paper';
  try {
    localStorage.setItem('aob-theme', next);
  } catch {}
  for (const id of ['theme', 'theme-footer']) {
    const b = el(id);
    if (b) b.textContent = next === 'ink' ? '◑ 墨色' : '◐ 纸面';
  }
  if (match) render();
}

function toggleTheme() {
  const current = document.documentElement.dataset.theme === 'ink' ? 'ink' : 'paper';
  applyTheme(current === 'ink' ? 'paper' : 'ink');
}

for (const id of ['theme', 'theme-footer']) {
  const b = el(id);
  if (b) b.onclick = toggleTheme;
}

try {
  const stored = localStorage.getItem('aob-theme');
  if (stored) applyTheme(stored);
} catch {}

// --- league ---------------------------------------------------------------
async function loadLeague() {
  const rank = el('rank');
  if (!rank) return;
  try {
    const { entries } = await get('/api/league');
    rank.replaceChildren();
    if (!entries || !entries.length) {
      rank.textContent = '本赛季尚无选手提交。';
      return;
    }
    for (const entry of entries) {
      const detail = document.createElement('details');
      const summary = document.createElement('summary');
      const games = document.createElement('div');
      games.className = 'games';
      summary.textContent =
        entry.name + '　' + entry.wins + ' 胜 ' + entry.draws + ' 平 ' + entry.losses + ' 负　·　'
        + entry.played + '/' + entry.total + ' 场';
      for (const m of entry.matches || []) {
        if (!m.replay) continue;
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = '对 ' + m.opponent + ' · 看回放';
        b.onclick = async () => {
          const token = ++request;
          b.disabled = true;
          try {
            const data = await get('/api/league/replay?file=' + encodeURIComponent(m.replay));
            if (token !== request) return;
            mode = 'league';
            setPressed(null);
            el('setup').hidden = true;
            show(data);
            status('');
            board.scrollIntoView({ block: 'center' });
          } catch (error) {
            if (token === request) status(error.message);
          } finally {
            b.disabled = false;
          }
        };
        games.append(b);
      }
      detail.append(summary, games);
      rank.append(detail);
    }
  } catch {
    rank.textContent = '当前无法读取赛季记录。';
  }
}

// The trial table: two rule tabs, one small standings table, replay links.
async function loadTrial() {
  const note = el('trial-note');
  const table = el('trial-table');
  const rows = el('trial-rows');
  const replays = el('trial-replays');
  if (!note || !table || !rows) return;

  note.textContent = '正在读取联赛记录…';
  try {
    const data = await get('/api/trial?rules=' + encodeURIComponent(leagueRule));
    const standings = data.standings || [];
    rows.replaceChildren();
    if (!standings.length) {
      note.textContent = '这个榜单还没有对局。';
      table.hidden = true;
      if (replays) replays.replaceChildren();
      return;
    }
    for (const s of standings) {
      const tr = document.createElement('tr');
      const name = document.createElement('th');
      name.scope = 'row';
      name.textContent = s.name;
      const pts = document.createElement('td');
      pts.textContent = s.elo ?? s.points ?? '—';
      const ms = document.createElement('td');
      ms.textContent = s.played != null
        ? s.wins + '胜 ' + s.draws + '平 ' + s.losses + '负（' + s.played + '场）'
        : (s.ms_per_turn ?? '—');
      tr.append(name, pts, ms);
      rows.append(tr);
    }
    table.hidden = false;
    note.textContent = data.note || '共 ' + standings.length + ' 位选手。';

    if (replays) {
      replays.replaceChildren();
      for (const g of data.replays || []) {
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = g.label || '看回放';
        b.onclick = async () => {
          try {
            const d = await get('/api/trial/replay?id=' + encodeURIComponent(g.id));
            mode = 'trial';
            setPressed(null);
            show(d);
          } catch (e) {
            status(e.message);
          }
        };
        replays.append(b);
      }
    }
  } catch {
    note.textContent = '当前无法读取联赛记录。';
    table.hidden = true;
  }
}

for (const b of document.querySelectorAll('#trial-rules button')) {
  b.onclick = () => {
    leagueRule = b.dataset.rule;
    for (const other of document.querySelectorAll('#trial-rules button')) {
      other.setAttribute('aria-pressed', String(other === b));
    }
    loadTrial();
  };
}
if (el('trial-refresh')) el('trial-refresh').onclick = loadTrial;

// Auto-rotation panel: the live ladder scheduler's current state.
async function loadRotation() {
  const box = el('rotation-list');
  const state = el('rotation-state');
  if (!box || !state) return;
  state.textContent = '正在读取赛程…';
  try {
    const data = await get('/api/rotation');
    box.replaceChildren();
    if (data.message) {
      state.textContent = data.message;
    } else {
      state.textContent = data.state || '赛程已就绪。';
    }
    for (const item of data.queue || []) {
      const row = document.createElement('div');
      row.className = 'field-row';
      const label = document.createElement('label');
      label.textContent = item.label || item.id;
      const value = document.createElement('span');
      value.className = 'quiet';
      value.textContent = item.status || '';
      row.append(label, value);
      box.append(row);
    }
  } catch {
    state.textContent = '当前无法读取赛程。';
  }
}
if (el('rotation-refresh')) el('rotation-refresh').onclick = loadRotation;

// Invitation panel: shown only when the URL hash carries ?invite=…
function openInvitation() {
  const params = new URLSearchParams(location.hash.slice(1));
  const panel = el('invite-panel');
  if (!panel) return;
  const invite = params.get('invite');
  panel.hidden = !invite;
  if (!invite) return;

  document.body.classList.add('invitation');
  const rules = params.get('rules');
  if (el('invited-kit')) {
    el('invited-kit').href = rules === 'supply' ? '/starter.zip' : '/starter-standard.zip';
  }
  const form = el('invite-form');
  if (form) {
    form.onsubmit = async (e) => {
      e.preventDefault();
      const fileInput = form.querySelector('input[name=script]');
      const nameInput = form.querySelector('input[name=name]');
      const file = fileInput?.files?.[0];
      if (!file) return;
      const out = el('invite-status');
      out.hidden = false;
      out.textContent = '正在提交…';
      try {
        const body = new FormData();
        body.append('script', file, file.name);
        body.append('name', nameInput?.value || file.name);
        body.append('invite', invite);
        const r = await fetch('/api/invite', { method: 'POST', body });
        const data = await r.json().catch(() => ({}));
        if (!r.ok) throw Error(data.error || '提交失败（' + r.status + '）');
        out.textContent = '已收到 ' + (data.name || file.name) + '，主办方复核后安排比赛。';
        form.reset();
      } catch (error) {
        out.textContent = error.message;
      }
    };
  }
}

// --- boot -----------------------------------------------------------------
if (el('status-line')) el('status-line').textContent = '本地观赛室 · 断粮';
if (el('open-replay')) el('open-replay').onclick = () => el('record-file').click();

// The demo-season details block carries its own refresh button; it reuses the
// same standings loader as the main season panel.
if (el('refresh')) el('refresh').onclick = loadLeague;

// "选手简介" in the duel panel: show the selected bot's own note when the
// server advertises one, otherwise hide the paragraph again.
async function loadWorkNotes() {
  const box = el('work-notes');
  if (!box) return;
  const id = el('blue')?.value;
  if (!id) {
    box.hidden = true;
    return;
  }
  try {
    const data = await get('/api/bots');
    const bot = (data.bots || []).find((b) => b.id === id);
    const note = bot && (bot.note || bot.summary || bot.work);
    box.textContent = note || '';
    box.hidden = !note;
  } catch {
    box.hidden = true;
  }
}
if (el('blue')) el('blue').onchange = loadWorkNotes;

switchMode(mode);
loadLeague();
loadTrial();
loadRotation();
openInvitation();
loadWorkNotes();
