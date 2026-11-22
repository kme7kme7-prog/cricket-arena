// Elo ladder controller.
//
// Authored: no recorded body survived. Written against the endpoints the
// session log shows the ladder actually called:
//   GET /api/elo?rules=&season=      standings
//   GET /api/elo/replay?id=          one match, viewer frame format
//   GET /api/elo/topology            (separate page, /ladder/topology/)
//
// Depends on /show1-board.js (window.CricketBoard) and /watch-events.js
// (window.CricketReport), loaded before this file.
(function () {
  'use strict';

  const Board = window.CricketBoard;
  const el = (id) => document.getElementById(id);

  let rules = 'standard';
  let rows = [];
  let openId = null;
  let match = null;
  let frameIndex = 0;
  let timer = null;
  let request = 0;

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

  // ---- standings ---------------------------------------------------------

  function renderBoard() {
    const host = el('board');
    host.replaceChildren();

    if (!rows.length) {
      const p = document.createElement('p');
      p.className = 'empty';
      const b = document.createElement('b');
      b.textContent = '这个榜单还没有对局';
      p.append(b, document.createTextNode('新选手第一次上场后，这里会出现排名与每场涨跌。'));
      host.append(p);
      return;
    }

    const head = document.createElement('div');
    head.className = 'row head';
    for (const t of ['名次', '选手', 'Elo', '场次', '胜/平/负', '平均耗时']) {
      const s = document.createElement('span');
      s.textContent = t;
      if (['Elo', '场次', '胜/平/负', '平均耗时'].includes(t)) s.className = 'num';
      head.append(s);
    }
    host.append(head);

    rows.forEach((r, i) => {
      const row = document.createElement('div');
      row.className = 'row';

      const rank = document.createElement('span');
      rank.className = 'rank';
      rank.textContent = String(r.rank ?? i + 1).padStart(2, '0');

      const who = document.createElement('span');
      who.className = 'who';
      const b = document.createElement('b');
      b.textContent = r.name;
      if (r.provisional) {
        const tag = document.createElement('span');
        tag.className = 'provisional';
        tag.textContent = '定位中';
        b.append(tag);
      }
      who.append(b);
      if (r.model) {
        const small = document.createElement('small');
        small.textContent = r.model;
        who.append(small);
      }

      const elo = document.createElement('span');
      elo.className = 'elo';
      elo.textContent = Math.round(r.elo);

      const played = document.createElement('span');
      played.className = 'num';
      played.textContent = String(r.played ?? 0);

      const wdl = document.createElement('span');
      wdl.className = 'num';
      wdl.textContent = (r.wins ?? 0) + ' / ' + (r.draws ?? 0) + ' / ' + (r.losses ?? 0);

      const ms = document.createElement('span');
      ms.className = 'num';
      ms.textContent = r.ms_per_turn != null ? r.ms_per_turn + ' ms' : '—';

      row.append(rank, who, elo, played, wdl, ms);

      // click to expand the per-opponent breakdown and replay links
      row.style.cursor = 'pointer';
      row.onclick = () => {
        openId = openId === r.id ? null : r.id;
        renderBoard();
      };

      if (openId === r.id) row.append(detailFor(r));
      host.append(row);
    });
  }

  function detailFor(r) {
    const box = document.createElement('div');
    box.className = 'detail';

    const line = document.createElement('span');
    const bits = [];
    if (r.lastDelta != null) bits.push('最近一场 ' + (r.lastDelta > 0 ? '+' : '') + r.lastDelta);
    if (r.bestWin) bits.push('最大冷门：胜 ' + r.bestWin);
    if (r.worstLoss) bits.push('最大失手：负 ' + r.worstLoss);
    line.textContent = bits.join(' · ') || '还没有足够的对局来估计强弱。';
    box.append(line);

    const pairs = (r.opponents || []).slice(0, 8);
    if (pairs.length) {
      const list = document.createElement('div');
      list.className = 'pair-list';
      for (const p of pairs) {
        const row = document.createElement('div');
        row.className = 'pair';
        const label = document.createElement('span');
        label.textContent = '对 ' + p.name + '　' + p.wins + ' 胜 ' + p.draws + ' 平 ' + p.losses + ' 负';
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.textContent = '看最近一局';
        btn.onclick = (e) => {
          e.stopPropagation();
          if (p.lastReplay) openReplay(p.lastReplay);
        };
        btn.disabled = !p.lastReplay;
        row.append(label, btn);
        list.append(row);
      }
      box.append(list);
    }

    const stats = document.createElement('div');
    stats.className = 'pair';
    const seeds = document.createElement('span');
    seeds.textContent = '已交手地图：' + (r.seeds ?? 0) + ' 张不同种子';
    stats.append(seeds);
    box.append(stats);

    return box;
  }

  // ---- replay ------------------------------------------------------------

  async function openReplay(id) {
    const token = ++request;
    try {
      const data = await get('/api/elo/replay?id=' + encodeURIComponent(id));
      if (token !== request) return;
      showReplay(data);
    } catch (e) {
      setStatus(e.message);
    }
  }

  function showReplay(data) {
    match = data;
    frameIndex = 0;
    if (el('replay-title')) el('replay-title').textContent = data.title || '对局回放';
    if (el('replay-meta')) el('replay-meta').textContent = data.result || data.note || '';
    if (el('seek')) el('seek').max = data.frames.length - 1;
    const dlg = el('replay-dialog');
    if (dlg && !dlg.open) dlg.showModal();
    renderFrame();
  }

  function renderFrame() {
    if (!match) return;
    const canvas = el('replay-board');
    const frame = match.frames[frameIndex];

    const availW = Math.min(720, window.innerWidth - 80);
    const cellPx = Math.max(8, Math.min(44, availW / match.width));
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
      view: -1,
      selected: -1,
    });

    if (el('counter')) el('counter').textContent = '回合 ' + frame.turn + ' / ' + match.frames.at(-1).turn;
    if (el('seek')) el('seek').value = frameIndex;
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
    renderFrame();
  }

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
  if (el('speed')) el('speed').onchange = () => { if (timer) { stop(); el('play').click(); } };

  for (const b of document.querySelectorAll('[data-close]')) {
    b.onclick = () => {
      const d = b.closest('dialog');
      if (d) d.close();
      stop();
    };
  }

  // ---- loading -----------------------------------------------------------

  async function load() {
    setStatus('正在读取天梯…');
    try {
      const data = await get('/api/elo?rules=' + encodeURIComponent(rules));
      rows = data.standings || [];
      setStatus('共 ' + rows.length + ' 位选手 · 规则 ' + rules);
      renderBoard();
    } catch (e) {
      rows = [];
      renderBoard();
      setStatus(e.message);
    }
  }

  for (const b of document.querySelectorAll('.tabs button')) {
    b.onclick = () => {
      rules = b.dataset.rules;
      for (const o of document.querySelectorAll('.tabs button')) {
        o.setAttribute('aria-pressed', String(o === b));
      }
      openId = null;
      load();
    };
  }

  if (el('refresh')) el('refresh').onclick = load;

  if (el('export')) {
    el('export').onclick = () => {
      const header = ['rank', 'name', 'model', 'elo', 'played', 'wins', 'draws', 'losses'];
      const lines = [header.join(',')];
      for (const r of rows) {
        lines.push(
          [r.rank ?? '', r.name, r.model ?? '', Math.round(r.elo), r.played ?? 0, r.wins ?? 0, r.draws ?? 0, r.losses ?? 0]
            .map((v) => '"' + String(v).replace(/"/g, '""') + '"')
            .join(',')
        );
      }
      const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'elo-' + rules + '.csv';
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    };
  }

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
    };
  }

  try {
    const stored = localStorage.getItem('aob-theme');
    if (stored && el('theme')) el('theme').textContent = stored === 'ink' ? '◑ 墨色' : '◐ 纸面';
  } catch {}

  let resize;
  window.addEventListener('resize', () => {
    clearTimeout(resize);
    resize = setTimeout(renderFrame, 120);
  });

  load();
})();
