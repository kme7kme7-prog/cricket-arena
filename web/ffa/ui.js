// 四人混战 controller.
//
// Authored: no recorded body survived. Written against the endpoints the
// session log shows the FFA page called:
//   GET /api/ffa?               four-seat standings
//   GET /api/ffa/replay?id=     one match in viewer frame format
//   GET /api/ffa/manifest       rules/pack manifest
//
// The four-seat frame uses the same per-cell shape as the duel viewer, with
// owner in 0..3 rather than 0..1. show1-board.js already draws owner >= 2
// correctly because it only compares owner against the viewed seat, so no
// special-casing is needed here beyond the seat labels.
//
// Depends on /show1-board.js (window.CricketBoard), loaded before this file.
(function () {
  'use strict';

  const Board = window.CricketBoard;
  const el = (id) => document.getElementById(id);
  const SEATS = 4;

  let match = null;
  let frameIndex = 0;
  let timer = null;
  let standings = [];

  function setStatus(text) {
    const box = el('foot-state');
    if (box) box.textContent = text;
  }

  async function get(url) {
    const r = await fetch(url);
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

  // ---- render ------------------------------------------------------------

  function seatNames(data) {
    const seats = data.seats || data.players || [];
    const out = [];
    for (let i = 0; i < SEATS; i++) {
      const s = seats[i];
      out.push((s && (s.name || s)) || '第 ' + (i + 1) + ' 席');
    }
    return out;
  }

  function render() {
    if (!match) return;
    const frame = match.frames[frameIndex];
    const view = Number(el('view').value);
    const canvas = el('board');

    const availW = Math.min(540, window.innerWidth - 60, Math.max(320, window.innerHeight - 330));
    const cellPx = Math.max(8, Math.min(34, availW / match.width));
    const w = Math.floor(cellPx * match.width);
    const h = Math.floor(cellPx * match.height);
    const dpr = window.devicePixelRatio || 1;

    canvas.style.width = w + 'px';
    canvas.style.height = h + 'px';
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);

    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    Board.drawFrame(ctx, frame, {
      cols: match.width,
      rows: match.height,
      cellW: w / match.width,
      cellH: h / match.height,
      width: w,
      height: h,
      view,
      selected: -1,
    });

    // per-seat counters, from what this view is allowed to know
    const names = seatNames(match);
    for (let seat = 0; seat < SEATS; seat++) {
      let land = 0;
      let army = 0;
      for (const cell of frame.cells) {
        const visible = view === -1 || (cell.visible && cell.visible[seat]);
        if (!visible) continue;
        if (cell.owner === seat && cell.terrain !== 'mountain') {
          land++;
          army += cell.army;
        }
      }
      if (el('seat' + seat)) el('seat' + seat).textContent = names[seat];
      if (el('land' + seat)) el('land' + seat).textContent = land;
      if (el('army' + seat)) el('army' + seat).textContent = army;
    }

    if (el('seek')) el('seek').value = frameIndex;
    if (el('counter')) el('counter').textContent = '回合 ' + frame.turn + ' / ' + match.frames.at(-1).turn;
    if (el('prev')) el('prev').disabled = frameIndex === 0;
    if (el('next')) el('next').disabled = frameIndex === match.frames.length - 1;
  }

  function stop() {
    clearInterval(timer);
    timer = null;
    if (el('play')) el('play').textContent = '播放';
  }

  function advance(i) {
    frameIndex = Math.max(0, Math.min(i, match.frames.length - 1));
    render();
  }

  function load(data) {
    match = data;
    frameIndex = Math.min(data.frames.length - 1, Math.floor(data.frames.length * 0.35));
    stop();
    if (el('seek')) el('seek').max = data.frames.length - 1;
    if (el('board-size')) el('board-size').textContent = data.width + ' × ' + data.height;
    if (el('rules-badge') && data.rules) el('rules-badge').textContent = data.rules;
    render();
  }

  // ---- transport ---------------------------------------------------------

  if (el('play')) {
    el('play').onclick = () => {
      if (!match) return;
      if (timer) return stop();
      if (frameIndex === match.frames.length - 1) advance(0);
      el('play').textContent = '暂停';
      timer = setInterval(() => {
        advance(frameIndex + 1);
        if (frameIndex === match.frames.length - 1) stop();
      }, Number(el('speed').value));
    };
  }
  if (el('prev')) el('prev').onclick = () => { stop(); advance(frameIndex - 1); };
  if (el('next')) el('next').onclick = () => { stop(); advance(frameIndex + 1); };
  if (el('seek')) el('seek').oninput = () => { stop(); advance(Number(el('seek').value)); };
  if (el('view')) el('view').onchange = render;
  if (el('speed')) el('speed').onchange = () => { if (timer) { stop(); el('play').click(); } };

  // ---- standings ---------------------------------------------------------

  function renderStandings() {
    const host = el('standings');
    if (!host) return;
    host.replaceChildren();

    if (!standings.length) {
      const p = document.createElement('p');
      p.className = 'empty';
      const b = document.createElement('b');
      b.textContent = '四人榜还没有对局';
      p.append(b, document.createTextNode('四席同场后，这里会出现名次与人数比。四人局按 24 种席位轮换统计。'));
      host.append(p);
      return;
    }

    const table = document.createElement('table');
    const thead = document.createElement('thead');
    const hr = document.createElement('tr');
    for (const t of ['名次', '选手', '均名次', '场次', '胜/平/负', '平均耗时']) {
      const th = document.createElement('th');
      th.scope = 'col';
      th.textContent = t;
      hr.append(th);
    }
    thead.append(hr);

    const tbody = document.createElement('tbody');
    standings.forEach((r, i) => {
      const tr = document.createElement('tr');
      const cells = [
        String(r.rank ?? i + 1).padStart(2, '0'),
        r.name + (r.model ? '' : ''),
        r.avg_rank != null ? r.avg_rank.toFixed(2) : '—',
        String(r.played ?? 0),
        (r.wins ?? 0) + ' / ' + (r.draws ?? 0) + ' / ' + (r.losses ?? 0),
        r.ms_per_turn != null ? r.ms_per_turn + ' ms' : '—',
      ];
      cells.forEach((v, k) => {
        const cell = document.createElement(k === 0 ? 'th' : 'td');
        if (k === 0) cell.scope = 'row';
        cell.textContent = v;
        if (k === 1 && r.model) {
          const small = document.createElement('small');
          small.textContent = r.model;
          cell.append(small);
        }
        tr.append(cell);
      });
      tbody.append(tr);
    });

    table.append(thead, tbody);
    host.append(table);
  }

  // ---- loading -----------------------------------------------------------

  async function loadStandings() {
    setStatus('正在读取四人榜…');
    try {
      const data = await get('/api/ffa');
      standings = data.standings || [];
      renderStandings();
      setStatus('共 ' + standings.length + ' 位选手 · 四人混战');
    } catch (e) {
      standings = [];
      renderStandings();
      setStatus(e.message);
    }
  }

  async function loadLatest() {
    try {
      const data = await get('/api/ffa/replay?latest=1');
      if (data && data.frames && data.frames.length) load(data);
    } catch {
      // No matches yet is not an error worth surfacing; the board stays blank.
    }
  }

  if (el('refresh')) el('refresh').onclick = loadStandings;

  for (const id of ['theme']) {
    const b = el(id);
    if (!b) continue;
    b.onclick = () => {
      const next = document.documentElement.dataset.theme === 'ink' ? 'paper' : 'ink';
      document.documentElement.dataset.theme = next;
      b.textContent = next === 'ink' ? '◑ 墨色' : '◐ 纸面';
      try {
        localStorage.setItem('aob-theme', next);
      } catch {}
      if (match) render();
    };
  }

  try {
    const stored = localStorage.getItem('aob-theme');
    if (stored && el('theme')) el('theme').textContent = stored === 'ink' ? '◑ 墨色' : '◐ 纸面';
  } catch {}

  let resize;
  window.addEventListener('resize', () => {
    clearTimeout(resize);
    resize = setTimeout(render, 120);
  });

  loadStandings();
  loadLatest();
})();
