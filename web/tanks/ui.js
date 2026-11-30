// 坦克大战页控制器。
//
// 数据来源（全部是真实端点，没有一个数字是编的）：
//   GET  /api/games                    两个游戏各自的参赛人数/局数
//   GET  /api/tanks/brawl/state        坦克榜 + 选手库 + 护栏数值
//   GET  /api/tanks/brawl/replay?id=   一局回放（完整快照帧）
//   GET  /api/tanks/brawl/manifest     引擎来源与哈希
//
// 帧的形状与将军棋不同：将军棋一帧是 324 个 cell，坦克一帧是整张战场的
// snapshot —— { tick, map[26][26], tanks{A..D}, scores, arena, bullets,
// brickBreaks, traces }。所以这里不需要 show1-board.js，自己画。
//
// 颜色一个都不新造：地形色取自已有的纸面/墨色体系，四席标识色沿用
// web/ffa/style.css 的 .seat 序列，两页对同一个席位是同一个颜色。
'use strict';

(function () {
  const $ = (id) => document.getElementById(id);
  const esc = (v) => String(v ?? '').replace(
    /[&<>"']/g,
    (c) => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]),
  );
  const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const date = (v) => {
    if (!v) return '—';
    const t = new Date(v);
    if (Number.isNaN(t.getTime())) return '—';
    return t.toLocaleString('zh-CN', {month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit'});
  };

  const SIDES = ['A', 'B', 'C', 'D'];
  const SIDE_CLASS = {A: 'a', B: 'b', C: 'c', D: 'd'};
  // 席位标识色。与 web/ffa/style.css 的 --seat 序列一致。
  const SIDE_COLOR = ['#b9674f', '#568999', '#b49a50', '#847b9d'];

  // 地形码来自引擎 constants.js：0 空 1 砖 2 钢 3 河 4 草（5 是基地，四人场没有）。
  const TERRAIN = {EMPTY: 0, BRICK: 1, STEEL: 2, RIVER: 3, GRASS: 4, BASE: 5};

  // 纸面 / 墨色两套战场色，全部落在既有变量的色域里（纸灰、墨绿、赭红、土黄）。
  // 不新增主题色：这些是「地形」的画法，不是界面配色。
  const PAINT = {
    paper: {
      ground: '#e4e1d3',
      alt: '#dedbcc',
      brick: '#b88666',
      brickEdge: '#795840',
      steel: '#8a958a',
      steelEdge: '#5d6a5e',
      river: '#a9c2c2',
      grass: '#93a37b',
      bullet: '#35483e',
      shade: 'rgba(53,72,62,0.10)',
    },
    ink: {
      ground: '#29372f',
      alt: '#2d3b32',
      brick: '#9b7358',
      brickEdge: '#574d39',
      steel: '#69766a',
      steelEdge: '#3b473d',
      river: '#3e646b',
      grass: '#536e4b',
      bullet: '#e2e6d5',
      shade: 'rgba(226,230,213,0.10)',
    },
  };

  const pages = {rank: 1};
  const PAGE_SIZE = 8;

  let state = null;
  let featured = null;
  let replay = null;
  let replayIndex = 0;
  let replayTimer = null;
  let toastTimer = null;
  let tab = 'hall';

  // ---- 基础 ---------------------------------------------------------------

  function paint() {
    return document.documentElement.dataset.theme === 'ink' ? PAINT.ink : PAINT.paper;
  }

  function toast(text) {
    const box = $('toast');
    if (!box) return;
    clearTimeout(toastTimer);
    box.textContent = text;
    box.classList.add('visible');
    toastTimer = setTimeout(() => box.classList.remove('visible'), 4200);
  }

  async function api(url) {
    const r = await fetch(url, {signal: AbortSignal.timeout(20000)});
    let data;
    try {
      data = await r.json();
    } catch {
      throw Error('赛场返回了无法解析的内容（' + r.status + '）');
    }
    if (!r.ok) throw Error(data.error || '请求失败（' + r.status + '）');
    return data;
  }

  function setStatus(kind, text) {
    const box = $('watch-status');
    if (!box) return;
    box.classList.remove('live', 'bad');
    if (kind) box.classList.add(kind);
    const label = box.querySelector('span');
    if (label) label.textContent = text;
  }

  // ---- 战场绘制 -----------------------------------------------------------

  // 画一张战场。cells 是 26×26 的地形，snapshot 是这一拍的完整状态。
  // scale 按画布尺寸算，所以同一份代码既能画 416px 的预览也能画 520px 的回放。
  function drawBattle(canvas, snapshot, opts) {
    if (!canvas || !snapshot) return;
    const size = 26;
    const dpr = window.devicePixelRatio || 1;
    const cssW = canvas.clientWidth || 416;
    const box = Math.max(1, Math.floor(cssW));
    canvas.width = Math.round(box * dpr);
    canvas.height = Math.round(box * dpr);
    canvas.style.height = box + 'px';

    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const c = PAINT.paper && paint();
    const u = box / size;

    // 地面：两色棋盘格，让格子边界可读但不抢眼。
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        ctx.fillStyle = (x + y) % 2 ? c.ground : c.alt;
        ctx.fillRect(x * u, y * u, u + 0.5, u + 0.5);
      }
    }

    // 地形。
    for (let y = 0; y < size; y++) {
      const row = snapshot.map[y] || [];
      for (let x = 0; x < size; x++) {
        const t = row[x];
        if (!t) continue;
        const px = x * u;
        const py = y * u;
        if (t === TERRAIN.BRICK) {
          ctx.fillStyle = c.brick;
          ctx.fillRect(px + 0.5, py + 0.5, u - 1, u - 1);
          ctx.fillStyle = c.brickEdge;
          ctx.fillRect(px + 0.5, py + u * 0.46, u - 1, Math.max(0.8, u * 0.1));
        } else if (t === TERRAIN.STEEL) {
          ctx.fillStyle = c.steel;
          ctx.fillRect(px + 0.4, py + 0.4, u - 0.8, u - 0.8);
          ctx.strokeStyle = c.steelEdge;
          ctx.lineWidth = Math.max(0.6, u * 0.08);
          ctx.strokeRect(px + 0.9, py + 0.9, u - 1.8, u - 1.8);
        } else if (t === TERRAIN.RIVER) {
          ctx.fillStyle = c.river;
          ctx.fillRect(px, py, u + 0.5, u + 0.5);
        } else if (t === TERRAIN.GRASS) {
          ctx.fillStyle = c.grass;
          ctx.globalAlpha = 0.82;
          ctx.fillRect(px, py, u + 0.5, u + 0.5);
          ctx.globalAlpha = 1;
        }
      }
    }

    // 安全区外压暗。四人场没有基地，危险区就是唯一的「地形伤害」。
    const zone = snapshot.arena && snapshot.arena.safeZone;
    if (zone && zone.min > 0) {
      ctx.fillStyle = c.shade;
      const lo = zone.min * u;
      const hi = (zone.max + 1) * u;
      ctx.fillRect(0, 0, box, lo);
      ctx.fillRect(0, hi, box, box - hi);
      ctx.fillRect(0, lo, lo, hi - lo);
      ctx.fillRect(hi, lo, box - hi, hi - lo);
      ctx.strokeStyle = 'rgba(174,98,73,0.55)';
      ctx.lineWidth = 1;
      ctx.strokeRect(lo + 0.5, lo + 0.5, hi - lo - 1, hi - lo - 1);
    }

    // 补给箱：落地前是空心，落地后是实心。这是能改变战局的物件，
    // 必须比地形显眼。
    const supply = snapshot.arena && snapshot.arena.supply;
    if (supply) {
      const sx = supply.x * u;
      const sy = supply.y * u;
      ctx.strokeStyle = supply.type === 'rapid' ? '#b49a50' : '#568999';
      ctx.fillStyle = supply.available
        ? (supply.type === 'rapid' ? '#b49a50' : '#568999')
        : 'transparent';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.rect(sx + 1.5, sy + 1.5, u * 2 - 3, u * 2 - 3);
      if (supply.available) ctx.fill();
      ctx.stroke();
    }

    // 子弹：一个小方块 + 一条尾迹，方向感来自尾迹。
    for (const b of snapshot.bullets || []) {
      ctx.fillStyle = c.bullet;
      const bx = b.x * u + u * 0.3;
      const by = b.y * u + u * 0.3;
      ctx.fillRect(bx, by, Math.max(1.6, u * 0.4), Math.max(1.6, u * 0.4));
    }

    // 坦克：2×2 车身 + 一根炮管。血量用炮塔的颜色深浅表示，
    // 不在车身上画数字（u 太小，字会糊）。
    for (const side of SIDES) {
      const t = snapshot.tanks && snapshot.tanks[side];
      if (!t || !t.onField) continue;
      const seat = SIDES.indexOf(side);
      const color = SIDE_COLOR[seat];
      const px = t.x * u;
      const py = t.y * u;
      const w = u * 2;
      const hpRatio = t.maxHp ? Math.max(0, t.hp) / t.maxHp : 1;

      ctx.save();
      // 复活保护：一圈虚线，和引擎的 invincibleTicks 对应。
      if (t.invincibleTicks > 0) {
        ctx.globalAlpha = 0.55;
        ctx.setLineDash([Math.max(2, u * 0.4), Math.max(2, u * 0.35)]);
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.5;
        ctx.strokeRect(px + 1, py + 1, w - 2, w - 2);
        ctx.setLineDash([]);
        ctx.globalAlpha = 1;
      }
      ctx.fillStyle = color;
      ctx.globalAlpha = 0.55 + 0.45 * hpRatio;
      ctx.fillRect(px + u * 0.1, py + u * 0.1, w - u * 0.2, w - u * 0.2);
      ctx.globalAlpha = 1;

      // 车体描边，让四辆车在草地上也不糊。
      ctx.strokeStyle = 'rgba(0,0,0,0.28)';
      ctx.lineWidth = 1;
      ctx.strokeRect(px + u * 0.1, py + u * 0.1, w - u * 0.2, w - u * 0.2);

      // 炮管：dir 0 上 1 右 2 下 3 左，与引擎 DIR_DELTA 一致。
      const cx = px + w / 2;
      const cy = py + w / 2;
      const len = u * 1.35;
      const dirs = [[0, -1], [1, 0], [0, 1], [-1, 0]];
      const d = dirs[t.dir] || dirs[0];
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(2, u * 0.42);
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(cx + d[0] * len, cy + d[1] * len);
      ctx.stroke();
      ctx.restore();
    }
  }

  // ---- 榜单 ---------------------------------------------------------------

  function seatColorOf(name) {
    if (!state || !Array.isArray(state.standings)) return 'a';
    const i = state.standings.findIndex((r) => r.name === name);
    return SIDE_CLASS[SIDES[i % 4]] || 'a';
  }

  function renderBoard() {
    const body = $('rankings');
    const empty = $('board-empty');
    const note = $('board-note');
    if (!body) return;
    const rows = (state && state.standings) || [];
    const total = rows.length;

    if (note) {
      // 端点的 note 自己就写了「13 位选手 · 5 场已记录」，不要在前面再拼一个人数。
      note.textContent = total
        ? (state.note || `${total} 位选手`)
        : '还没有计分的对局';
    }

    if (!total) {
      body.replaceChildren();
      if (empty) {
        empty.hidden = false;
        const n = $('board-empty-note');
        if (n) {
          n.textContent = (state && state.roster && state.roster.length)
            ? `选手库里有 ${state.roster.length} 份坦克稿（${state.roster.slice(0, 4).map((b) => b.name).join('、')} 等），`
              + '但还没有计分的对局。用 POST /api/tanks/brawl/match 现场打一局，成绩会立刻进榜。'
            : (state && state.note) || '坦克引擎已就绪，但选手库是空的。';
        }
      }
      if ($('rank-pages')) $('rank-pages').replaceChildren();
      return;
    }
    if (empty) empty.hidden = true;

    const maxPage = Math.max(1, Math.ceil(total / PAGE_SIZE));
    pages.rank = Math.min(Math.max(1, pages.rank), maxPage);
    const from = (pages.rank - 1) * PAGE_SIZE;
    const slice = rows.slice(from, from + PAGE_SIZE);

    body.replaceChildren(...slice.map((r) => {
      const tr = document.createElement('tr');
      if (r.rank === 1) tr.className = 'top';
      const wr = Number.isFinite(r.winRate) ? Math.round(r.winRate * 100) + '%' : '—';
      tr.innerHTML = `
        <td class="rank">${esc(r.rank)}</td>
        <td class="who">
          <b><i class="seat-dot ${seatColorOf(r.name)}"></i>${esc(r.name)}</b>
          <small>${r.provisional ? `定级中 ${esc(r.played)}/${esc(r.placementGames)}` : `胜率 ${esc(wr)}`}${
            r.faults ? ` · 故障 ${esc(r.faults)}` : ''
          }</small>
        </td>
        <td class="rating">${esc(r.elo)}<small>${num(r.peak) !== null ? '峰 ' + esc(r.peak) : ''}</small></td>
        <td><span class="record"><b>${esc(r.wins)}</b>胜 <b>${esc(r.draws)}</b>平 <b>${esc(r.losses)}</b>负</span></td>
        <td><span class="record"><b>${esc(r.kills ?? 0)}</b>/ ${esc(r.deaths ?? 0)}</span></td>
        <td>${esc(r.played)}</td>`;
      return tr;
    }));

    // 分页
    const bar = $('rank-pages');
    if (!bar) return;
    bar.replaceChildren();
    if (maxPage <= 1) return;
    const mk = (label, page, current) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = label;
      if (current) b.setAttribute('aria-current', 'page');
      b.onclick = () => {
        pages.rank = page;
        renderBoard();
      };
      return b;
    };
    if (pages.rank > 1) bar.append(mk('‹', pages.rank - 1));
    for (let p = 1; p <= maxPage; p++) bar.append(mk(String(p), p, p === pages.rank));
    if (pages.rank < maxPage) bar.append(mk('›', pages.rank + 1));
  }

  // 场边席的四席结算行。名次、分数、击杀、是否出局。
  function seatRows(seats) {
    const box = document.createElement('div');
    box.className = 'seat-rows';
    const sorted = [...(seats || [])].sort((a, b) => (a.rank || 9) - (b.rank || 9));
    for (const s of sorted) {
      const row = document.createElement('div');
      row.className = 'seat-row' + (s.rank === 1 ? ' first' : '')
        + (s.status && s.status !== 'active' ? ' dead' : '');
      const statusWord = s.status === 'active'
        ? (s.lives > 0 ? `${s.lives} 命` : '在场')
        : s.status === 'eliminated' ? '出局' : s.status === 'timeout' ? '超时' : '异常';
      row.innerHTML = `
        <span class="place">${esc(s.rank ?? '—')}</span>
        <span class="who"><i class="seat-dot ${SIDE_CLASS[s.side] || 'a'}"></i>${esc(s.name)}</span>
        <span class="figs"><b>${esc(s.points ?? 0)}</b> 分 · ${esc(s.kills ?? 0)} 杀 · ${esc(statusWord)}</span>`;
      box.append(row);
    }
    return box;
  }

  // ---- 最近一局 -----------------------------------------------------------

  async function loadFeatured() {
    try {
      const data = await api('/api/tanks/brawl/replay');
      if (!data || !data.ok || !Array.isArray(data.frames) || !data.frames.length) {
        featured = null;
        if ($('featured-result')) $('featured-result').textContent = '暂无可播回放';
        if ($('featured-meta')) $('featured-meta').textContent = '';
        if ($('featured-seats')) $('featured-seats').replaceChildren();
        if ($('watch-label')) $('watch-label').textContent = '暂无对局';
        const cv = $('featured-canvas');
        if (cv) {
          const ctx = cv.getContext('2d');
          ctx.setTransform(1, 0, 0, 1, 0, 0);
          ctx.clearRect(0, 0, cv.width, cv.height);
        }
        setStatus('', (data && data.error) || '还没有记录的对局。');
        return;
      }
      featured = data;
      if ($('watch-label')) $('watch-label').textContent = '最近一局';
      if ($('featured-result')) $('featured-result').textContent = data.result || '';
      if ($('featured-meta')) {
        const bits = [];
        if (data.mapId) bits.push('地图 ' + data.mapId);
        if (num(data.ticks) !== null) bits.push(data.ticks + ' 拍');
        if (num(data.elapsedMs) !== null) bits.push('耗时 ' + data.elapsedMs + ' ms');
        if (data.sampled) bits.push(`每 ${data.stride} 拍取一帧`);
        bits.push(date(data.at));
        $('featured-meta').textContent = bits.join(' · ');
      }
      if ($('featured-seats')) $('featured-seats').replaceChildren(seatRows(data.seats));
      // 预览画的是最后一帧：终局的位置比开局有信息量。
      drawBattle($('featured-canvas'), data.frames[data.frames.length - 1]);
      setStatus('live', `已记录 · ${data.frames.length} 帧可看`);
      const btn = $('featured-watch');
      if (btn) btn.disabled = false;
    } catch (error) {
      featured = null;
      setStatus('bad', '读取最近一局失败：' + error.message);
    }
  }

  // ---- 回放 ---------------------------------------------------------------

  function openReplay(payload) {
    const dialog = $('replay-dialog');
    if (!dialog) return;
    replay = payload;
    replayIndex = 0;
    if ($('replay-meta')) {
      $('replay-meta').textContent = [
        payload.rules || '',
        payload.mapId ? '地图 ' + payload.mapId : '',
        num(payload.ticks) !== null ? payload.ticks + ' 拍' : '',
        payload.sampled ? `每 ${payload.stride} 拍一帧` : '',
      ].filter(Boolean).join(' · ');
    }
    if ($('replay-title')) $('replay-title').textContent = payload.title || '坦克回放';
    if ($('replay-note')) $('replay-note').textContent = payload.result || '';
    if ($('replay-players')) $('replay-players').replaceChildren(seatRows(payload.seats));
    const seek = $('seek');
    if (seek) {
      seek.min = '0';
      seek.max = String(payload.frames.length - 1);
      seek.value = '0';
    }
    drawReplayFrame();
    dialog.showModal();
    // 打开就开始播：这是观赛页，不是播放器控制台。
    startPlayback();
  }

  function drawReplayFrame() {
    if (!replay) return;
    const frame = replay.frames[replayIndex];
    if (!frame) return;
    drawBattle($('replay-canvas'), frame);
    if ($('clock')) $('clock').textContent = '第 ' + frame.tick + ' 拍';
    if ($('seek')) $('seek').value = String(replayIndex);
  }

  function startPlayback() {
    stopPlayback();
    const speed = Number($('speed') && $('speed').value) || 2;
    if ($('play-toggle')) $('play-toggle').textContent = '❚❚';
    replayTimer = setInterval(() => {
      if (!replay) return;
      if (replayIndex >= replay.frames.length - 1) {
        stopPlayback();
        return;
      }
      replayIndex++;
      drawReplayFrame();
    }, Math.max(30, 240 / speed));
  }

  function stopPlayback() {
    clearInterval(replayTimer);
    replayTimer = null;
    if ($('play-toggle')) $('play-toggle').textContent = '▶';
  }

  // ---- 对局记录 -----------------------------------------------------------

  async function loadMatchList() {
    try {
      const data = await api('/api/tanks/brawl/matches');
      return Array.isArray(data.matches) ? data.matches : [];
    } catch {
      return [];
    }
  }

  function renderMatches(list) {
    const box = $('match-list');
    const empty = $('matches-empty');
    if (!box) return;
    box.replaceChildren();
    if (!list.length) {
      if (empty) empty.hidden = false;
      return;
    }
    if (empty) empty.hidden = true;
    for (const m of list) {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'match-card';
      // 帧被回收的对局仍然上列表，但标成不可回看 —— 比默默消失诚实。
      if (!m.playable) card.disabled = true;
      const bits = [];
      if (m.mapId) bits.push('地图 ' + m.mapId);
      if (num(m.ticks) !== null) bits.push(m.ticks + ' 拍');
      if (num(m.elapsedMs) !== null) bits.push(m.elapsedMs + ' ms');
      if (!m.rated) bits.push('不计分');
      if (!m.playable) bits.push('帧已回收');
      card.innerHTML = `
        <span class="stamp">${esc(date(m.at))}</span>
        <span class="line">${esc(m.title || m.result || '坦克对局')}
          <small>${esc(bits.join(' · '))}</small>
        </span>
        <span class="go">${m.playable ? '回看 ↗' : '仅摘要'}</span>`;
      if (m.playable) card.onclick = () => openReplayById(m.id);
      box.append(card);
    }
  }

  async function openReplayById(id) {
    try {
      const data = await api('/api/tanks/brawl/replay?id=' + encodeURIComponent(id));
      if (!data || !data.ok || !Array.isArray(data.frames) || !data.frames.length) {
        toast((data && data.error) || '这一局的帧已被回收。');
        return;
      }
      openReplay(data);
    } catch (error) {
      toast('打不开这局回放：' + error.message);
    }
  }

  // ---- 标签页 -------------------------------------------------------------

  function switchTab(next) {
    tab = next;
    for (const b of document.querySelectorAll('[data-tab]')) {
      const on = b.dataset.tab === tab;
      b.classList.toggle('selected', on);
      if (on) b.setAttribute('aria-current', 'page');
      else b.removeAttribute('aria-current');
    }
    for (const p of document.querySelectorAll('main > .panel, .shell > .panel')) {
      p.hidden = p.id !== tab;
    }
    location.hash = tab === 'hall' ? '' : tab;
  }

  // ---- 启动 ---------------------------------------------------------------

  async function load() {
    try {
      const [games, tanks] = await Promise.all([
        api('/api/games').catch(() => null),
        api('/api/tanks/brawl/state'),
      ]);
      state = tanks;

      const board = games && games.games ? games.games.find((g) => g.id === 'tanks') : null;
      if ($('stat-entrants')) $('stat-entrants').textContent = board ? String(board.entrants ?? '—') : '—';
      if ($('stat-matches')) $('stat-matches').textContent = board ? String(board.matches ?? '—') : '—';
      const faults = (tanks.standings || []).reduce((n, r) => n + (r.faults || 0), 0);
      if ($('stat-faults')) $('stat-faults').textContent = String(faults);

      renderBoard();
      await loadFeatured();
      renderMatches(await loadMatchList());

      if ($('foot-state')) {
        $('foot-state').textContent = tanks.limits
          ? `每拍超时 ${tanks.limits.actionMs} ms · 内存 ${tanks.limits.memoryMb} MB`
          : '本地观赛室';
      }

      // 引擎来源如实写在指南里：9 份逐字节一致，1 份被上一代项目改过。
      try {
        const man = await api('/api/tanks/brawl/manifest').catch(() => null);
        // 端点回的是 games/tanks/provenance.json 原文（平铺），不是包一层的
        // {provenance}。两种都认，免得以后改形状就静默不显示了。
        const prov = man && (man.provenance || man);
        const note = $('provenance-note');
        if (note && prov && prov.engine) {
          const files = Object.keys(prov.engine);
          const mismatched = files.filter((f) => prov.engine[f].registered === false);
          const summary = prov.summary || {};
          note.textContent =
            `引擎 ${files.length} 个文件逐字节复制自上一代项目 ${prov.origin || 'Tank'}，没有改过任何一行。`
            + `其中 ${files.length - mismatched.length} 份与上一代登记哈希一致；`
            + (mismatched.length
              ? `${mismatched.join('、')} 与登记不符：上一代项目在登记之后自己扩展了可选地图与出生点（需要 stage.js），`
                + '这是改过的版本，不是登记原件；stage.js 本身从未登记过。'
              : '没有发现不符。')
            + (summary.botsCopied
              ? ` 另外 ${summary.botsCopied} 份 bot 全部与登记一致。`
              : '');
        }
      } catch {
        /* manifest 没有就保留静态说明 */
      }
    } catch (error) {
      setStatus('bad', '坦克引擎未就绪：' + error.message);
      if ($('board-empty')) {
        $('board-empty').hidden = false;
        const n = $('board-empty-note');
        if (n) n.textContent = '读不到 /api/tanks/brawl/state。先确认 node tools/arena.cjs 在跑，'
          + '并且 games/tanks/engine/ 下的文件完整。';
      }
      if ($('featured-result')) $('featured-result').textContent = '坦克引擎未就绪';
    }
  }

  // ---- 事件绑定 -----------------------------------------------------------

  for (const b of document.querySelectorAll('[data-tab]')) {
    b.addEventListener('click', () => switchTab(b.dataset.tab));
  }

  // 主题：与全站同一个 localStorage 键，切换后重画两张画布。
  const themeBtn = $('theme');
  if (themeBtn) {
    themeBtn.addEventListener('click', () => {
      const ink = document.documentElement.dataset.theme === 'ink';
      document.documentElement.dataset.theme = ink ? 'paper' : 'ink';
      try { localStorage.setItem('aob-theme', ink ? 'paper' : 'ink'); } catch {}
      if (featured) drawBattle($('featured-canvas'), featured.frames[featured.frames.length - 1]);
      if (replay) drawReplayFrame();
    });
  }

  const watchBtn = $('featured-watch');
  if (watchBtn) {
    watchBtn.addEventListener('click', () => {
      if (!featured) {
        toast('还没有记录的对局可以回看。');
        return;
      }
      openReplay(featured);
    });
  }

  const playBtn = $('play-toggle');
  if (playBtn) {
    playBtn.addEventListener('click', () => {
      if (replayTimer) stopPlayback();
      else startPlayback();
    });
  }

  const seek = $('seek');
  if (seek) {
    seek.addEventListener('input', () => {
      stopPlayback();
      replayIndex = Number(seek.value) || 0;
      drawReplayFrame();
    });
  }

  const speed = $('speed');
  if (speed) {
    speed.addEventListener('change', () => {
      if (replayTimer) startPlayback();
    });
  }

  for (const btn of document.querySelectorAll('[data-close]')) {
    btn.addEventListener('click', () => {
      stopPlayback();
      const d = document.getElementById(btn.dataset.close);
      if (d && d.open) d.close();
    });
  }

  const dialog = $('replay-dialog');
  if (dialog) {
    dialog.addEventListener('close', stopPlayback);
    dialog.addEventListener('click', (e) => {
      // 点遮罩关闭，但不吃掉内部点击。
      if (e.target === dialog) {
        stopPlayback();
        dialog.close();
      }
    });
  }

  window.addEventListener('resize', () => {
    if (featured) drawBattle($('featured-canvas'), featured.frames[featured.frames.length - 1]);
    if (replay) drawReplayFrame();
  });

  // 先把 hash 存下来：switchTab() 会把 location.hash 改写成当前标签页
  // （hall 就是空字符串），所以之后再读 #replay 已经晚了——这个坑真的
  // 踩过：弹窗永远不打开。
  const initialHash = location.hash;
  switchTab(initialHash === '#matches' ? 'matches' : initialHash === '#guide' ? 'guide' : 'hall');
  load().then(() => {
    // 深链接：/tanks/#replay 直接打开最近一局回放。没有帧就什么也不做，
    // 不要弹一个空弹窗。
    // ?replay=<对局 id> 打开指定的那一局（首页回放方框的「完整复盘」走这里）
    const replayId = new URLSearchParams(location.search).get('replay');
    if (replayId) void openReplayById(replayId);
    else if (initialHash === '#replay' && featured) openReplay(featured);
  });
})();
