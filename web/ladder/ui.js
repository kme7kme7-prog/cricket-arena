// 蛐蛐场 · 排位赛（本地观赛室）前端控制器
//
// 移植自 tank-ladder 的 ui.js：分区编号（01 / RANKING、02 / LIVE ARENA）、
// 分页、排序、可展开档案、场边席循环预览与回放弹窗的结构都沿用那边。
//
// 换掉的两件事：
//   createRenderer / prepareEffects（坦克专用）→ /show1-board.js 的 CricketBoard，
//   用同一块棋盘画蛐蛐场。
//
// 砍掉的两件事：登录身份（本地没有账号）与远程计算队列（没有投稿、排队、暂停）。
// 对应的 tab 和按钮都不渲染，而不是留着点了没反应。
//
// 依赖：show1-board.js 必须在本文件之前加载。
(function () {
  'use strict';

  const Board = window.CricketBoard;

  const $ = (id) => document.getElementById(id);
  const esc = (value) =>
    String(value ?? '').replace(
      /[&<>"']/g,
      (c) => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c])
    );
  const signed = (value) => (value > 0 ? '+' : '') + value;
  const fmt = (value) => new Intl.NumberFormat('zh-CN').format(value);
  const num = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : null);
  const date = (value) => {
    if (!value) return '—';
    const t = new Date(value);
    if (Number.isNaN(t.getTime())) return '—';
    return t.toLocaleString('zh-CN', {month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit'});
  };

  const pages = {rank: 1, matches: 1};
  const pageSizes = {rank: 8, matches: 6};
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');

  let state = null;
  let sort = 'rating';
  let tab = 'hall';
  let pollTimer = null;
  let toastTimer = null;
  let previousSignature = '';

  // 场边席：循环播放最近一场对局
  let featureId = '';
  let featureReplay = null;
  let featureTime = 0;
  let featureLoading = false;

  // 回放弹窗
  let replay = null;
  let replayTime = 0;
  let playing = false;
  let replayRequest = 0;

  const featureCtx = $('featured-canvas')?.getContext('2d') || null;
  const replayCtx = $('replay-canvas')?.getContext('2d') || null;

  // ---- 主题 -------------------------------------------------------------

  const themeKey = 'aob-theme';
  let theme = 'paper';
  try {
    theme = localStorage.getItem(themeKey) === 'ink' ? 'ink' : 'paper';
  } catch {}
  document.documentElement.dataset.theme = theme;
  if ($('theme')) {
    $('theme').onclick = () => {
      theme = theme === 'paper' ? 'ink' : 'paper';
      document.documentElement.dataset.theme = theme;
      try {
        localStorage.setItem(themeKey, theme);
      } catch {}
    };
  }

  // ---- 基础工具 ---------------------------------------------------------

  function toast(text) {
    const box = $('toast');
    if (!box) return;
    clearTimeout(toastTimer);
    box.textContent = text;
    box.classList.add('visible');
    toastTimer = setTimeout(() => box.classList.remove('visible'), 5000);
  }

  async function api(url, input) {
    const response = await fetch(url, {
      method: input === undefined ? 'GET' : 'POST',
      ...(input === undefined
        ? {}
        : {headers: {'Content-Type': 'application/json'}, body: JSON.stringify(input)}),
      signal: AbortSignal.timeout(12000),
    });
    let result;
    try {
      result = await response.json();
    } catch {
      throw Error('赛场返回了无法解析的内容（' + response.status + '）');
    }
    if (!response.ok) throw Error(result.error || '请求失败（' + response.status + '）');
    // 适配层用 {ok:false, error} 明确表达“本地没有这个能力”，不是网络错误。
    if (result && result.ok === false) throw Error(result.error || '本地观赛室不支持这个操作。');
    return result;
  }

  function switchTab(next) {
    tab = next;
    for (const el of document.querySelectorAll('[data-tab]')) {
      const on = el.dataset.tab === tab;
      el.classList.toggle('selected', on);
      if (on) el.setAttribute('aria-current', 'page');
      else el.removeAttribute('aria-current');
    }
    for (const el of document.querySelectorAll('main > .panel')) el.hidden = el.id !== tab;
  }

  for (const button of document.querySelectorAll('[data-tab]')) {
    button.onclick = () => switchTab(button.dataset.tab);
  }
  for (const button of document.querySelectorAll('[data-close]')) {
    button.onclick = () => {
      const dialog = $(button.dataset.close);
      if (dialog) dialog.close();
    };
  }
  for (const dialog of document.querySelectorAll('dialog')) {
    let backdropPress = false;
    dialog.addEventListener('pointerdown', (event) => {
      backdropPress = event.target === dialog;
    });
    dialog.addEventListener('click', (event) => {
      if (backdropPress && event.target === dialog) dialog.close();
    });
  }

  function mapName(id) {
    return state?.maps?.find((m) => String(m.id) === String(id))?.name || '种子 ' + id;
  }

  // 来源标签：本地只有教练、旧例赛、参赛稿三类，没有模型与思考强度。
  function sourceText(r) {
    return [r.source, r.tier].filter(Boolean).join(' · ') || '未知来源';
  }

  // ---- 分页 -------------------------------------------------------------

  function pageOf(items, key) {
    const total = Math.max(1, Math.ceil(items.length / pageSizes[key]));
    pages[key] = Math.min(Math.max(1, pages[key]), total);
    const offset = (pages[key] - 1) * pageSizes[key];
    const unit = {rank: '位选手', matches: '场比赛'}[key];
    const control = (value, label, aria, disabled = false) =>
      `<button data-pager="${key}" data-page="${value}" aria-label="${aria}" ${
        disabled ? 'disabled' : ''
      }>${label}</button>`;
    const visible = Array.from({length: total}, (_, i) => i + 1).filter(
      (n) => total <= 5 || n === 1 || n === total || Math.abs(n - pages[key]) <= 1
    );
    const numbered = visible
      .map(
        (n, i) =>
          (i && n - visible[i - 1] > 1 ? '<span class="page-count" aria-hidden="true">…</span>' : '') +
          control(n, String(n), `第 ${n} 页`)
      )
      .join('');
    const host = $(`${key}-pages`);
    if (!host) return items.slice(offset, offset + pageSizes[key]);
    host.innerHTML = items.length
      ? `<span class="page-count">${offset + 1}–${Math.min(offset + pageSizes[key], items.length)} / ${
          items.length
        } ${unit}</span>${
          total > 1
            ? `<div class="page-buttons">${control(
                pages[key] - 1,
                '←',
                '上一页',
                pages[key] === 1
              )}${numbered}${control(pages[key] + 1, '→', '下一页', pages[key] === total)}</div>`
            : ''
        }`
      : '';
    return items.slice(offset, offset + pageSizes[key]);
  }

  // ---- 实力榜 -----------------------------------------------------------

  function rankings() {
    if (!state) return;
    const query = ($('search')?.value || '').trim().toLowerCase();
    const entries = [...state.rankings].filter((r) =>
      `${r.name} ${r.source || ''} ${r.tier || ''}`.toLowerCase().includes(query)
    );
    if (sort !== 'rating') entries.sort((a, b) => (b[sort] || 0) - (a[sort] || 0) || b.games - a.games);

    // 名次按当前排序算，但要在「全部选手」上算，不是搜索过滤后的子集。
    //
    // 两个坑：
    //   1. 名次和正文用两套顺序 → 会出现「第一名 2024、第二名 2142」。
    //   2. 名次在过滤后的列表上算 → 搜一个人出来，他永远显示第 1 名。
    // 所以：先把完整榜按当前排序排好，再拿它查名次。
    // 定级与否是信息，放在「定级 n/12」标签里说，不改变名次。
    const placed = [...state.rankings];
    if (sort !== 'rating') {
      placed.sort((a, b) => (b[sort] || 0) - (a[sort] || 0) || b.games - a.games);
    }
    const slice = pageOf(entries, 'rank');
    const tbody = $('rankings');
    if (!tbody) return;

    tbody.innerHTML = entries.length
      ? slice
          .map((r) => {
            const place = placed.findIndex((p) => p.id === r.id) + 1;
            const rating = num(r.rating);
            const winRate = num(r.winRate);
            return `<tr>
  <td class="${place && place < 4 ? 'rank-top' : ''}">${place || '—'}</td>
  <td>
    <button class="entry-button" data-detail="${esc(r.id)}">
      <span class="player-name">
        <span class="player-icon" aria-hidden="true">${esc(String(r.name).slice(0, 1).toUpperCase())}</span>
        <span class="player-info">
          <strong>${esc(r.name)}</strong>
          <small>${esc(sourceText(r))}${r.sha ? ' · ' + esc(r.sha.slice(0, 8)) : ''}</small>
        </span>
      </span>
    </button>
  </td>
  <td>
    <span class="score">${r.games && rating !== null ? fmt(rating) : '—'}</span>
    ${r.provisional ? `<span class="provisional">${r.games ? `定级 ${r.games}/12` : '等待出战'}</span>` : ''}
  </td>
  <td class="number" data-label="胜率">${r.games && winRate !== null ? (winRate * 100).toFixed(1) + '%' : '—'}</td>
  <td class="number" data-label="战绩">${r.games ? `${r.wins} / ${r.draws} / ${r.losses}` : '—'}</td>
  <td class="number" data-label="场数">${r.games}</td>
</tr>`;
          })
          .join('')
      : '<tr><td class="empty-row" colspan="6">没有找到对应选手，试试其他名字。</td></tr>';
  }

  if ($('search')) {
    $('search').addEventListener('input', () => {
      pages.rank = 1;
      rankings();
    });
  }

  for (const button of document.querySelectorAll('[data-sort]')) {
    button.onclick = () => {
      sort = button.dataset.sort;
      pages.rank = 1;
      for (const el of document.querySelectorAll('[data-sort]')) {
        const on = el === button;
        el.classList.toggle('chosen', on);
        el.textContent = {rating: '排位分', winRate: '胜率'}[el.dataset.sort] + (on ? ' ↓' : '');
        const th = el.closest('th');
        if (!th) continue;
        if (on) th.setAttribute('aria-sort', 'descending');
        else th.removeAttribute('aria-sort');
      }
      rankings();
    };
  }

  // ---- 对战记录 ---------------------------------------------------------

  function matches() {
    if (!state) return;
    const visible = pageOf(state.matches, 'matches');
    const host = $('match-list');
    if (!host) return;
    host.innerHTML = state.matches.length
      ? visible
          .map((m) => {
            const rows = [...m.rows].sort((a, b) => a.rank - b.rank);
            const playable = m.playable !== false;
            return `<button class="match-card" data-watch="${esc(m.id)}" ${
              playable ? '' : 'aria-disabled="true"'
            }>
  <div class="match-map">${esc(m.rules || '对局')} · ${esc(mapName(m.mapId))}<time>${date(m.created)}</time></div>
  <div class="match-contenders">${rows
    .map(
      (r) => `<div class="contender"><strong>${r.rank} · ${esc(r.name)}</strong><small>${
        r.result || ''
      } <span class="delta ${r.delta < 0 ? 'negative' : ''}">${m.rated ? signed(r.delta) : '不计分'}</span></small></div>`
    )
    .join('')}</div>
  <span class="match-link">${playable ? '回放 ↗' : '帧已回收'}</span>
</button>`;
          })
          .join('')
      : '<div class="empty"><h3>棋盘还在等第一声落子。</h3><p>到观赛室约一场，打完自动进榜。</p><a class="secondary" href="/">去观赛室 ↗</a></div>';
  }

  // ---- 场边席 -----------------------------------------------------------

  function drawFeature(frame) {
    if (!featureCtx || !frame) return;
    const canvas = $('featured-canvas');
    const dpr = window.devicePixelRatio || 1;
    const size = Math.max(160, Math.min(canvas.clientWidth || 320, 480));
    canvas.width = Math.round(size * dpr);
    canvas.height = Math.round(size * dpr);
    featureCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    Board.drawFrame(featureCtx, frame, {
      cols: featureReplay.width,
      rows: featureReplay.height,
      cellW: size / featureReplay.width,
      cellH: size / featureReplay.height,
      width: size,
      height: size,
      view: -1,
      selected: -1,
    });
  }

  async function feature() {
    if (!state) return;
    const latest = state.matches.find((m) => m.playable !== false);
    if (!latest) {
      $('featured-info').innerHTML = '<p class="feature-caption"><strong>还没有可回放的对局</strong>约一场之后，这里会循环播放最近一次交锋。</p>';
      $('watch-overlay').textContent = '战场预览';
      $('watch-label').textContent = '战场预览';
      return;
    }
    if (featureId === latest.id) return;
    featureId = latest.id;
    $('watch-overlay').textContent = '▶ 观看最近交锋';
    $('watch-label').textContent = '最近交锋';

    const winners = latest.rows.filter((r) => r.rank === 1).map((r) => r.name).join(' / ');
    $('featured-info').innerHTML = `<p class="feature-caption"><strong>${esc(winners)} · 胜出</strong>${esc(
      latest.rules || ''
    )} · ${esc(mapName(latest.mapId))} · ${date(latest.created)}</p>`;

    if (featureLoading) return;
    featureLoading = true;
    try {
      const loaded = await api(`/api/matches/${encodeURIComponent(latest.id)}/replay`);
      if (featureId !== latest.id) return;
      featureReplay = loaded;
      featureTime = Math.min(180, Math.max(0, loaded.frames.length - 1));
    } catch {
      // 帧被回收或后端拒绝时保持空白预览，不弹错误打扰。
      featureReplay = null;
    } finally {
      featureLoading = false;
    }
  }

  // ---- 状态渲染 ---------------------------------------------------------

  function renderState(next) {
    state = next;
    $('entry-count').textContent = fmt(state.rankings.length);
    $('match-count').textContent = fmt(state.counts.matches);
    $('seed-count').textContent = fmt(state.counts.maps);
    const extra = state.counts.total - state.counts.matches;
    $('queue-label').textContent = state.counts.rated
      ? `本地观赛室待命 · ${state.counts.rated} 场计入天梯` +
        (extra > 0 ? ` · 另有 ${extra} 场四人混战在 /ffa/` : '')
      : '本地观赛室待命 · 还没有计分对局';

    const signature = JSON.stringify([state.rankings, state.matches, state.counts]);
    if (signature !== previousSignature) {
      previousSignature = signature;
      rankings();
      matches();
      void feature().catch(() => {});
    }
  }

  // 将军棋有两个双人变体，共用一个天梯页。
  // ?mode=supply 看断粮，其余（含无参数）看原版。
  // 四人混战是独立页面，这里不处理。
  function currentMode() {
    const mode = new URLSearchParams(location.search).get('mode');
    return mode === 'supply' ? 'supply' : 'standard';
  }

  function syncVariantLinks() {
    const mode = currentMode();
    for (const link of document.querySelectorAll('.variant[data-variant]')) {
      const v = link.dataset.variant;
      if (v === 'ffa') continue; // 独立页面，不参与页内选中
      link.classList.toggle('selected', v === mode);
      if (v === mode) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }
  }

  async function refresh() {
    try {
      const mode = currentMode();
      syncVariantLinks();
      renderState(await api('/api/state?mode=' + encodeURIComponent(mode)));
    } catch {
      $('queue-label').textContent = '暂时无法连接赛场，正在重试';
    } finally {
      clearTimeout(pollTimer);
      pollTimer = setTimeout(refresh, document.hidden ? 30000 : 5000);
    }
  }

  // ---- 档案 -------------------------------------------------------------

  function detail(id) {
    if (!state) return;
    const r = state.rankings.find((v) => v.id === id);
    if (!r) return;
    $('detail-title').textContent = r.name;
    const rating = num(r.rating);
    const winRate = num(r.winRate);
    $('detail-body').innerHTML = `<dl>
  <dt>来源</dt><dd>${esc(sourceText(r))}${r.official ? '' : '（未在选手库里）'}</dd>
  <dt>版本</dt><dd>v${r.number} · ${r.provisional ? '定级中' : '已定级'}</dd>
  <dt>排位分</dt><dd>${r.games && rating !== null ? fmt(rating) : '等待出战'} · 最高 ${
      num(r.peak) !== null ? fmt(r.peak) : '—'
    }</dd>
  <dt>战绩</dt><dd>${r.games} 场 · ${r.wins} 胜 / ${r.draws} 平 / ${r.losses} 负${
      r.games && winRate !== null ? ` · 胜率 ${(winRate * 100).toFixed(1)}%` : ''
    }</dd>
  <dt>代码指纹</dt><dd>${esc(r.sha || '—')}</dd>
  <dt>执行规则</dt><dd>${esc(state.profile)}</dd>
</dl><p class="quiet">参赛源代码不向访客公开。排位属于这份代码版本，不直接代表生成模型的总体能力。</p>`;
    $('detail-dialog').showModal();
  }

  // ---- 回放 -------------------------------------------------------------

  function sizeReplayCanvas() {
    const canvas = $('replay-canvas');
    if (!canvas || !replay) return null;
    const availW = Math.min(720, window.innerWidth - 80);
    const cellPx = Math.max(8, Math.min(44, availW / replay.width));
    const w = Math.floor(cellPx * replay.width);
    const h = Math.floor(cellPx * replay.height);
    const dpr = window.devicePixelRatio || 1;
    canvas.style.width = w + 'px';
    canvas.style.height = h + 'px';
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    replayCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return {w, h};
  }

  function renderReplayFrame() {
    if (!replay || !replayCtx || !$('replay-dialog').open) return;
    const box = sizeReplayCanvas();
    if (!box) return;
    const index = Math.max(0, Math.min(Math.floor(replayTime), replay.frames.length - 1));
    const frame = replay.frames[index];
    Board.drawFrame(replayCtx, frame, {
      cols: replay.width,
      rows: replay.height,
      cellW: box.w / replay.width,
      cellH: box.h / replay.height,
      width: box.w,
      height: box.h,
      view: -1,
      selected: -1,
    });
    if ($('seek')) $('seek').value = replayTime;
    const lastTurn = replay.frames[replay.frames.length - 1]?.turn ?? 0;
    if ($('clock')) $('clock').textContent = `回合 ${frame.turn} / ${lastTurn}`;
  }

  async function watch(id) {
    const ticket = ++replayRequest;
    toast('正在载入回放…');
    try {
      const loaded = await api(`/api/matches/${encodeURIComponent(id)}/replay`);
      if (ticket !== replayRequest) return;
      if (!loaded.frames || !loaded.frames.length) throw Error('这场对局的回放不可用。');
      if ($('toast').textContent === '正在载入回放…') {
        clearTimeout(toastTimer);
        $('toast').classList.remove('visible');
      }
      replay = loaded;
      replayTime = 0;
      playing = !reduced.matches;

      $('replay-title').textContent = `${loaded.seats.map((s) => s.name).join(' 对 ')}`;
      $('replay-meta').textContent = `MATCH / SEED ${loaded.seed ?? '—'} · ${loaded.result || ''}`;
      $('seek').max = loaded.frames.length - 1;
      $('seek').value = 0;
      $('play-toggle').textContent = playing ? 'Ⅱ' : '▶';

      // 本场结算：分数变化由 /api/state 的 rows 给出，与天梯排名同源。
      const entry = state?.matches.find((m) => m.id === id);
      const rows = entry ? [...entry.rows].sort((a, b) => a.rank - b.rank) : [];
      $('replay-players').innerHTML = rows
        .map(
          (r) => `<div class="replay-player"><strong>${r.rank} · ${esc(r.name)}</strong><small>${
            r.result || ''
          }<br>${esc(entry.rules || '')}${entry.rated ? '' : ' · 不计分'}</small><span class="delta ${
            r.delta < 0 ? 'negative' : ''
          }">${entry.rated ? signed(r.delta) : '—'} <small>排位分</small></span></div>`
        )
        .join('');

      const download = $('replay-download');
      download.href = `/api/matches/${encodeURIComponent(id)}/replay`;
      download.download = `cricket-match-${id}.json`;

      $('replay-dialog').showModal();
      renderReplayFrame();
    } catch (error) {
      if (ticket !== replayRequest) return;
      toast(error.message);
    }
  }

  if ($('replay-dialog')) {
    $('replay-dialog').addEventListener('close', () => {
      playing = false;
      replayRequest++;
      replay = null;
    });
  }
  if ($('play-toggle')) {
    $('play-toggle').onclick = () => {
      if (!replay) return;
      if (replayTime >= replay.frames.length - 1) replayTime = 0;
      playing = !playing;
      $('play-toggle').textContent = playing ? 'Ⅱ' : '▶';
    };
  }
  if ($('seek')) {
    $('seek').oninput = () => {
      replayTime = Number($('seek').value);
      playing = false;
      if ($('play-toggle')) $('play-toggle').textContent = '▶';
      renderReplayFrame();
    };
  }
  if ($('speed')) {
    $('speed').onchange = () => {
      if (playing && $('play-toggle')) $('play-toggle').textContent = 'Ⅱ';
    };
  }

  // ---- 点击委托 ---------------------------------------------------------

  document.addEventListener('click', (event) => {
    const button = event.target.closest('button');
    if (!button) return;

    if (button.dataset.pager) {
      const key = button.dataset.pager;
      const render = {rank: rankings, matches}[key];
      if (!render) return;
      pages[key] = Number(button.dataset.page);
      render();
      const pager = $(`${key}-pages`);
      pager?.querySelector('[aria-current=page]')?.focus({preventScroll: true});
      const start = {rank: document.querySelector('.ranking-panel'), matches: $('match-list')}[key];
      if (start && start.getBoundingClientRect().top < 0) {
        start.scrollIntoView({block: 'start', behavior: reduced.matches ? 'instant' : 'smooth'});
      }
      return;
    }

    if (button.dataset.detail) {
      detail(button.dataset.detail);
      return;
    }

    if (button.dataset.watch) {
      const id = button.dataset.watch;
      const entry = state?.matches.find((m) => m.id === id);
      if (entry && entry.playable === false) {
        toast('这场对局的帧已被回收（只保留最近 40 场），比分仍在天梯里。');
        return;
      }
      void watch(id);
    }
  });

  if ($('featured-watch')) {
    $('featured-watch').onclick = () => {
      if (!featureId) {
        toast('真实对局完成后，这里会出现回放。');
        return;
      }
      const entry = state?.matches.find((m) => m.id === featureId);
      if (entry && entry.playable === false) {
        toast('这场对局的帧已被回收，比分仍在天梯里。');
        return;
      }
      void watch(featureId);
    };
  }

  // ---- 动画循环 ---------------------------------------------------------

  let last = performance.now();
  function frame(now) {
    const delta = Math.min((now - last) / 1000, 0.15);
    last = now;
    if (featureReplay && tab === 'hall' && !document.hidden && featureCtx && $('featured-canvas')) {
      if (!reduced.matches) featureTime = (featureTime + delta * 10) % featureReplay.frames.length;
      const i = Math.floor(featureTime);
      const f = featureReplay.frames[i];
      if (f) drawFeature(f);
    }
    if (replay && $('replay-dialog').open) {
      if (playing && !document.hidden) {
        replayTime = Math.min(replay.frames.length - 1, replayTime + delta * 10 * Number($('speed').value));
      }
      if (replayTime >= replay.frames.length - 1) {
        playing = false;
        $('play-toggle').textContent = '▶';
      }
      renderReplayFrame();
    }
    requestAnimationFrame(frame);
  }

  let resizeTimer = null;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      renderReplayFrame();
      if (featureReplay && featureCtx && $('featured-canvas')) {
        const i = Math.floor(featureTime);
        const f = featureReplay.frames[i];
        if (f) drawFeature(f);
      }
    }, 130);
  });

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) void refresh();
  });

  // ---- 启动 -------------------------------------------------------------

  async function init() {
    try {
      const session = await api('/api/session').catch(() => null);
      if ($('identity') && session?.name) $('identity').textContent = `${session.name} · 本地身份`;
      await refresh();
      requestAnimationFrame(frame);
      // 深链接：?watch=<对局 id> 打开页面就直接放这一场（首页回放方框的「完整复盘」走这里）
      const watchId = new URLSearchParams(location.search).get('watch');
      if (watchId) void watch(watchId);
    } catch (error) {
      $('queue-label').textContent = '连接失败，请刷新重试';
      toast(error.message);
    }
  }

  void init();
})();
