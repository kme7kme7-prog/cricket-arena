// 将军棋统一三级观战室控制器（同时驱动 /generals/standard/、/generals/supply/、/generals/ffa/）。
// - 首屏直读 /showcase/ 精选对局（秒开、逐回合无损解码），同时在「对局列表」提供最新在线实时对局与本地 JSON 导入
// - 暖纸 / 墨色建筑制图棋盘：支持山地斜线、城池垛口、主城皇冠、断粮截断标记、逐席位战争迷雾视角、点击地块详查
// - 自动提取夺城 / 断粮 / 淘汰 / 终局等关键战报节点，点选即跳转对应回合

import {listShowcase, loadShowcase, decodeGenerals, shortTag} from '/showcase/showcase.js';
import {consumeDossierTransit, leaveWithDossier, onPlainClick} from '/transit.js';

const html = document.documentElement;
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const PAPER_BG = '#e8e4da', INK_BG = '#1a1917';
const SEAT_LETTERS = ['A', 'B', 'C', 'D'];
const TERRAIN_CN = ['平地', '山地', '城池', '主城'];

const MODE_META = {
  standard: {
    code: '01 / DUEL STANDARD',
    title: '1v1 原版',
    showcaseMode: 'duel-standard',
    players: 2,
    supply: false,
    apiMatches: '/api/state?rules=standard',
    apiReplay: (id) => `/api/elo/replay?id=${encodeURIComponent(id)}`,
    rulesDesc: '两人全图正面博弈。每回合推进兵力、占领城池与领地，率先攻陷对方主城即锁定胜局。',
  },
  ffa: {
    code: '02 / FREE-FOR-ALL',
    title: '四人混战',
    showcaseMode: 'ffa',
    players: 4,
    supply: false,
    apiMatches: '/api/ffa',
    apiReplay: (id) => `/api/ffa/replay?id=${encodeURIComponent(id)}`,
    rulesDesc: '四席独立战争迷雾，仅见己方领地周边一圈。夺下他方主城后继承其全部领土与兵力；点击右侧席位卡可切换该席真实视野。',
  },
  supply: {
    code: '03 / SUPPLY LINE',
    title: '断粮',
    showcaseMode: 'duel-supply',
    players: 2,
    supply: true,
    apiMatches: '/api/state?rules=supply',
    apiReplay: (id) => `/api/elo/replay?id=${encodeURIComponent(id)}`,
    rulesDesc: '在原版规则上增加补给线铁律：领土与城池必须与己方主城保持连通才产兵，被切断的孤地（虚线 × 标记）将停止增兵。',
  },
};

function detectMode() {
  const p = location.pathname;
  const q = new URLSearchParams(location.search).get('mode');
  if (p.includes('/ffa') || q === 'ffa') return 'ffa';
  if (p.includes('/supply') || q === 'supply') return 'supply';
  return 'standard';
}

const MODE_KEY = detectMode();
const M = MODE_META[MODE_KEY];

// ================================================================= DOM 骨架
const root = document.getElementById('gw-root');
root.innerHTML = `
<div class="gw">
  <header class="gw-bar">
    <a class="gw-brand" href="/machine/" data-go="/machine/" aria-label="返回蛐蛐场擂台机"><b>蛐蛐场</b><span>ARENA OF BIAS</span></a>
    <nav class="gw-nav" aria-label="游戏导航">
      <a href="/generals/" aria-current="page"><i>01</i>将军棋</a>
      <a href="/tanks/"><i>02</i>坦克大战</a>
      <a href="/maze/"><i>03</i>迷宫坦克</a>
      <a class="gw-nav-sep" href="/generals/?go=rankings">完整榜单</a>
    </nav>
    <div class="gw-mode-seg" role="navigation" aria-label="将军棋变体">
      <a href="/generals/standard/"${MODE_KEY === 'standard' ? ' aria-current="page"' : ''}>1v1 原版</a>
      <a href="/generals/ffa/"${MODE_KEY === 'ffa' ? ' aria-current="page"' : ''}>四人混战</a>
      <a href="/generals/supply/"${MODE_KEY === 'supply' ? ' aria-current="page"' : ''}>断粮</a>
    </div>
    <div class="gw-tools">
      <button type="button" class="gw-tool" id="gw-open-file">导入回放</button>
      <input type="file" id="gw-file-input" accept=".json,application/json" hidden>
      <button type="button" class="gw-tool" id="gw-rules-btn">规则</button>
      <button type="button" class="gw-theme" id="gw-theme"><i aria-hidden="true"></i><span></span></button>
    </div>
  </header>

  <main class="gw-main">
    <aside class="gw-side" aria-label="战报与对局列表">
      <div class="gw-left-top">
        <a class="gw-back" href="/generals/" id="gw-back"><span aria-hidden="true">←</span> 将军大厅</a>
        <span class="gw-code">${M.code}</span>
      </div>
      <div class="gw-tabs" role="tablist" aria-label="左侧面板">
        <button type="button" role="tab" data-pane="events" aria-selected="true">交锋纪事<em id="gw-ev-cnt"></em></button>
        <button type="button" role="tab" data-pane="matches" aria-selected="false">对局列表<em id="gw-mc-cnt"></em></button>
      </div>
      <div class="gw-pane" id="pane-events">
        <div class="gw-events" id="gw-events"></div>
      </div>
      <div class="gw-pane" id="pane-matches" hidden>
        <div class="gw-match-group-lbl">精选示例对局</div>
        <div class="gw-match-list" id="gw-showcase-list"></div>
        <div class="gw-match-group-lbl" id="gw-live-lbl" hidden>最新实时排位（可回放）</div>
        <div class="gw-match-list" id="gw-live-list"></div>
      </div>
    </aside>

    <section class="gw-stage" id="gw-stage" aria-label="将军棋回放棋盘">
      <header class="gw-stage-head">
        <div class="gw-stage-id">
          <span class="gw-badge" id="gw-badge">${M.title}</span>
          <h1 class="gw-stage-title" id="gw-title">正在读取对局…</h1>
        </div>
        <div class="gw-turn-box"><span id="gw-turn">回合 0 / 0</span><small id="gw-size"></small></div>
      </header>
      <div class="gw-balance" id="gw-balance" aria-hidden="true"></div>
      <div class="gw-board-wrap" id="gw-board-wrap">
        <canvas id="gw-board" tabindex="0" aria-label="将军棋棋盘，点击格子查看详情"></canvas>
        <div class="gw-board-empty" id="gw-empty" hidden>正在读取对局…</div>
      </div>
      <div class="gw-transport">
        <button type="button" class="gw-ctl play" id="gw-play" aria-label="暂停">❚❚</button>
        <button type="button" class="gw-ctl" id="gw-prev" aria-label="上一回合">‹</button>
        <button type="button" class="gw-ctl" id="gw-next" aria-label="下一回合">›</button>
        <div class="gw-scrub">
          <div class="gw-scrub-track"><div class="gw-scrub-fill" id="gw-scrub-fill"></div></div>
          <div class="gw-scrub-marks" id="gw-scrub-marks"></div>
          <input type="range" id="gw-seek" min="0" max="0" value="0" aria-label="回合进度">
        </div>
        <div class="gw-speed-seg" role="group" aria-label="播放速度">
          <button type="button" data-speed="1" aria-pressed="false">1×</button>
          <button type="button" data-speed="2" aria-pressed="false">2×</button>
          <button type="button" data-speed="4" aria-pressed="true">4×</button>
          <button type="button" data-speed="8" aria-pressed="false">8×</button>
          <button type="button" data-speed="16" aria-pressed="false">16×</button>
        </div>
        <button type="button" class="gw-ctl" id="gw-full" title="全屏">⛶</button>
      </div>
      <div class="gw-stage-foot">
        <div class="gw-legend">
          <span>♛ 主城</span>
          <span>♜ 城池</span>
          <span><i class="mtn" aria-hidden="true"></i>山地</span>
          ${M.supply ? '<span><i class="cut" aria-hidden="true"></i>断粮</span>' : ''}
          ${MODE_KEY === 'ffa' ? '<span>◆ 雾中障碍</span>' : ''}
        </div>
        <select class="gw-view-sel" id="gw-view" aria-label="视野切换">
          <option value="-1">观众全图</option>
        </select>
      </div>
    </section>

    <aside class="gw-side" aria-label="本场选手与地块详情">
      <div class="gw-sec-head"><h2>本场选手</h2><span>点击席位切视野</span></div>
      <div class="gw-seats" id="gw-seats"></div>
      <div class="gw-outcome" id="gw-outcome" hidden>
        <strong id="gw-outcome-text"></strong>
        <div class="gw-outcome-actions">
          <button type="button" id="gw-watch-end">回看最后 20 回合</button>
          <button type="button" id="gw-replay-start">从头重播</button>
        </div>
      </div>
      <div class="gw-inspector">
        <div class="gw-sec-head"><h2>地块详情</h2><span id="gw-tile-coord">—</span></div>
        <p class="gw-tile-detail" id="gw-tile-detail">点击棋盘任意格子查看兵力、归属与补给状态；空格键播放/暂停，← / → 单步回放。</p>
      </div>
    </aside>
  </main>
</div>

<dialog class="gw-dialog" id="gw-rules-dlg" aria-labelledby="gw-dlg-title">
  <div class="gw-dlg-in">
    <div class="gw-dlg-head">
      <h3 id="gw-dlg-title">将军棋 · ${M.title}规则</h3>
      <button type="button" class="gw-dlg-close" id="gw-dlg-close" aria-label="关闭">×</button>
    </div>
    <div class="gw-dlg-body">
      <p>${M.rulesDesc}</p>
      <p><strong>操作快捷键：</strong>空格键播放/暂停；<code>←</code> / <code>→</code> 逐回合步进；<code>[</code> / <code>]</code> 调整倍速；点击右侧任意席位卡可一键切换该选手的战争迷雾视角。</p>
      <p><strong>本地回放：</strong>点击顶栏「导入回放」可加载任意标准 <code>.json</code> 将军棋回放文件。</p>
    </div>
  </div>
</dialog>
`;

document.title = `${M.title} · 将军棋观战室 · 蛐蛐场`;
consumeDossierTransit();

// ================================================================= 主题
const themeBtn = $('gw-theme');
function readPalette() {
  const cs = getComputedStyle(html);
  const v = (k) => cs.getPropertyValue(k).trim();
  const dark = html.dataset.theme === 'ink';
  return {
    dark,
    paper: v('--paper'),
    sheet: v('--sheet'),
    screen: v('--screen'),
    ink: v('--ink'),
    faint: v('--faint'),
    line: v('--line'),
    rule: v('--rule'),
    accent: v('--accent'),
    seats: [v('--s0'), v('--s1'), v('--s2'), v('--s3')],
  };
}
let pal = readPalette();
function paintTheme() {
  const ink = html.dataset.theme === 'ink';
  themeBtn.querySelector('span').textContent = ink ? '纸面' : '墨色';
  themeBtn.setAttribute('aria-label', ink ? '切换到纸面主题' : '切换到墨色主题');
}
themeBtn.addEventListener('click', () => {
  const next = html.dataset.theme === 'ink' ? 'paper' : 'ink';
  html.dataset.theme = next;
  html.style.colorScheme = next === 'ink' ? 'dark' : 'light';
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = next === 'ink' ? INK_BG : PAPER_BG;
  try { localStorage.setItem('aob-theme', next); } catch {}
  paintTheme();
  pal = readPalette();
  renderFrame();
});
paintTheme();

onPlainClick($('gw-back'), (e) => {
  e.preventDefault();
  leaveWithDossier('/generals/', {rootEl: root, className: 'leaving', mode: 'generals-back', duration: 140});
});

// ================================================================= 状态与数据结构归一化
const state = {
  match: null,      // { id, title, result, seed, w, h, N, T, ter, own, army, sup, turns, seats, winner, supply }
  events: [],       // [{ frame, turn, seat, kind, text, detail }]
  frame: 0,
  playing: true,
  speed: 4,         // turns per second
  acc: 0,
  lastAt: 0,
  view: -1,         // -1 = full board, 0..3 = fog-of-war for seat
  selectedCell: -1,
  activeId: '',
  showcaseEntries: [],
  liveMatches: [],
};

function rgbaHex(hex, a) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || '').trim());
  if (!m) return hex;
  const n = parseInt(m[1], 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

// 兼容两种格式：1) /showcase/ 压缩格式（decodeGenerals）  2) 实时接口/本地导出的 frames 数组
function normalizeMatch(raw, meta = {}) {
  const seatsRaw = raw.seats || raw.players || [];
  const seatCount = Math.max(M.players, seatsRaw.length || 2);
  const seats = Array.from({length: seatCount}, (_, i) => {
    const s = seatsRaw[i];
    if (typeof s === 'string') return {seat: i, name: s, id: s};
    return {seat: i, name: s?.name || s?.model || s?.id || `席位 ${SEAT_LETTERS[i]}`, id: s?.id || `seat-${i}`};
  });

  let w, h, N, T, ter, own, army, sup, turns;
  if (raw.enc && raw.c0 && raw.a0) {
    const dec = decodeGenerals(raw);
    w = raw.width; h = raw.height; N = dec.N; T = dec.T;
    ter = dec.ter; own = dec.own; army = dec.army; sup = dec.sup; turns = dec.turns;
  } else if (Array.isArray(raw.frames) && raw.frames.length) {
    w = raw.width; h = raw.height; N = w * h; T = raw.frames.length;
    ter = new Uint8Array(T * N);
    own = new Int8Array(T * N);
    army = new Int32Array(T * N);
    sup = new Uint8Array(T * N);
    turns = new Int32Array(T);
    const terCode = {plain: 0, land: 0, empty: 0, mountain: 1, city: 2, castle: 2, general: 3, command: 3};
    for (let f = 0; f < T; f++) {
      const fr = raw.frames[f];
      turns[f] = fr.turn ?? f;
      const cells = fr.cells || [];
      const base = f * N;
      for (let i = 0; i < N; i++) {
        const c = cells[i] || {};
        ter[base + i] = typeof c.terrain === 'number' ? c.terrain : (terCode[c.terrain] ?? 0);
        own[base + i] = c.owner == null ? -1 : c.owner;
        army[base + i] = c.army || 0;
        sup[base + i] = c.supplied === false ? 0 : 1;
      }
    }
  } else {
    throw new Error('回放格式不支持或帧数据为空');
  }

  const title = raw.title || meta.title || seats.map((s) => s.name).join(' vs ');
  const isSupply = M.supply || /supply/i.test(String(raw.mode || raw.rules || ''));
  const result = typeof raw.result === 'string' && raw.result
    ? raw.result
    : (raw.winner != null && seats[raw.winner] ? `${seats[raw.winner].name} 获胜` : `打满 ${turns[T - 1]} 回合`);

  return {
    id: meta.id || raw.id || `match-${Date.now()}`,
    title,
    result,
    seed: raw.seed ?? meta.seed ?? '—',
    w, h, N, T, ter, own, army, sup, turns,
    seats,
    winner: raw.winner ?? null,
    supply: isSupply,
    isShowcase: Boolean(meta.isShowcase),
  };
}

// 从整场帧数据自动抽取关键战报（夺城、主城失守、断粮截断、终局）
function extractEvents(m) {
  const out = [];
  const {N, T, ter, own, sup, turns, seats, supply} = m;
  let lastCutFrame = -999;

  for (let f = 1; f < T; f++) {
    const b = f * N, p = b - N;
    let newlyCut = 0;
    let cutVictim = -1;
    for (let i = 0; i < N; i++) {
      const o0 = own[p + i], o1 = own[b + i];
      const t0 = ter[p + i], t1 = ter[b + i];
      if (o1 >= 0 && o1 !== o0) {
        if (t0 === 3) {
          out.push({
            frame: f, turn: turns[f], seat: o1, kind: 'general',
            text: `${seats[o1]?.name || '某方'} 攻陷 ${o0 >= 0 ? seats[o0]?.name : ''} 主城`,
            detail: o0 >= 0 ? `${seats[o0]?.name} 出局` : '',
          });
        } else if (t1 === 2 || t0 === 2) {
          out.push({
            frame: f, turn: turns[f], seat: o1, kind: 'city',
            text: `${seats[o1]?.name || '某方'} ${o0 >= 0 ? `夺取 ${seats[o0]?.name} 城池` : '占领中立城池'}`,
            detail: `坐标 (${Math.floor(i / m.w) + 1}, ${(i % m.w) + 1})`,
          });
        }
      }
      if (supply && o1 >= 0 && o1 === o0 && sup[p + i] === 1 && sup[b + i] === 0) {
        newlyCut++;
        cutVictim = o1;
      }
    }
    if (newlyCut >= 3 && f - lastCutFrame >= 18) {
      lastCutFrame = f;
      out.push({
        frame: f, turn: turns[f], seat: cutVictim, kind: 'cut',
        text: `${seats[cutVictim]?.name || '某方'} 补给线被切断`,
        detail: `新增 ${newlyCut} 格孤地停止产兵`,
      });
    }
  }
  out.push({
    frame: T - 1, turn: turns[T - 1], seat: m.winner ?? -1, kind: 'end',
    text: m.result,
    detail: `终局 · 共 ${turns[T - 1]} 回合`,
  });
  return out;
}

// 计算某席位的真实视野掩码（己方领地 + 周围 8 邻格）
function computeVisibility(m, frameIdx, viewSeat) {
  const {w, h, N, own} = m;
  const vis = new Uint8Array(N);
  if (viewSeat < 0) { vis.fill(1); return vis; }
  const b = frameIdx * N;
  for (let r = 0; r < h; r++) {
    for (let c = 0; c < w; c++) {
      if (own[b + r * w + c] !== viewSeat) continue;
      for (let dr = -1; dr <= 1; dr++) {
        const nr = r + dr;
        if (nr < 0 || nr >= h) continue;
        for (let dc = -1; dc <= 1; dc++) {
          const nc = c + dc;
          if (nc >= 0 && nc < w) vis[nr * w + nc] = 1;
        }
      }
    }
  }
  return vis;
}

// ================================================================= 棋盘绘制（暖纸朱墨建筑制图风）
const boardCv = $('gw-board');
const boardCtx = boardCv.getContext('2d');

function drawCastle(g, x, y, s, color) {
  g.save();
  g.strokeStyle = color;
  g.lineWidth = Math.max(1, s * 0.065);
  const w = s * 0.54, h = s * 0.44;
  const lx = x + (s - w) / 2, ty = y + (s - h) / 2 + s * 0.05;
  g.beginPath();
  g.moveTo(lx, ty + h);
  g.lineTo(lx, ty + h * 0.25);
  g.lineTo(lx + w * 0.22, ty + h * 0.25);
  g.lineTo(lx + w * 0.22, ty);
  g.lineTo(lx + w * 0.4, ty);
  g.lineTo(lx + w * 0.4, ty + h * 0.25);
  g.lineTo(lx + w * 0.6, ty + h * 0.25);
  g.lineTo(lx + w * 0.6, ty);
  g.lineTo(lx + w * 0.78, ty);
  g.lineTo(lx + w * 0.78, ty + h * 0.25);
  g.lineTo(lx + w, ty + h * 0.25);
  g.lineTo(lx + w, ty + h);
  g.closePath();
  g.stroke();
  g.restore();
}

function drawCrown(g, x, y, s, color) {
  g.save();
  g.fillStyle = color;
  const w = s * 0.48, h = s * 0.28;
  const lx = x + (s - w) / 2, ty = y + s * 0.1;
  g.beginPath();
  g.moveTo(lx, ty + h);
  g.lineTo(lx, ty + h * 0.15);
  g.lineTo(lx + w * 0.28, ty + h * 0.58);
  g.lineTo(lx + w * 0.5, ty);
  g.lineTo(lx + w * 0.72, ty + h * 0.58);
  g.lineTo(lx + w, ty + h * 0.15);
  g.lineTo(lx + w, ty + h);
  g.closePath();
  g.fill();
  g.restore();
}

let boardMetrics = {cell: 24, ox: 0, oy: 0, w: 0, h: 0};

function renderFrame() {
  const m = state.match;
  if (!m) return;
  const wrap = $('gw-board-wrap');
  const maxW = Math.max(220, wrap.clientWidth - 20);
  const maxH = Math.max(220, wrap.clientHeight - 20);
  const cell = Math.max(12, Math.floor(Math.min(maxW / m.w, maxH / m.h)));
  const bw = cell * m.w, bh = cell * m.h;
  const dpr = Math.min(2, devicePixelRatio || 1);

  if (boardCv.width !== Math.round(bw * dpr) || boardCv.height !== Math.round(bh * dpr)) {
    boardCv.width = Math.round(bw * dpr);
    boardCv.height = Math.round(bh * dpr);
    boardCv.style.width = `${bw}px`;
    boardCv.style.height = `${bh}px`;
  }
  boardMetrics = {cell, ox: 0, oy: 0, w: bw, h: bh};

  const g = boardCtx;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.fillStyle = pal.sheet;
  g.fillRect(0, 0, bw, bh);

  const b = state.frame * m.N;
  const prevB = state.frame > 0 ? (state.frame - 1) * m.N : b;
  const vis = computeVisibility(m, state.frame, state.view);

  const seatCounts = Array.from({length: m.seats.length}, () => ({land: 0, army: 0, cut: 0, alive: false}));
  const dark = pal.dark;

  for (let r = 0; r < m.h; r++) {
    for (let c = 0; c < m.w; c++) {
      const idx = r * m.w + c;
      const x = c * cell, y = r * cell;
      const t = m.ter[b + idx];
      const o = m.own[b + idx];
      const a = m.army[b + idx];
      const s = m.sup[b + idx];

      if (o >= 0 && t !== 1 && seatCounts[o]) {
        seatCounts[o].land++;
        seatCounts[o].army += a;
        if (t === 3) seatCounts[o].alive = true;
        if (m.supply && !s) seatCounts[o].cut++;
      }

      if (!vis[idx]) {
        // 战争迷雾
        g.fillStyle = dark ? 'rgba(10,10,9,0.58)' : 'rgba(31,30,27,0.12)';
        g.fillRect(x, y, cell, cell);
        if (t === 1 || t === 2) {
          g.fillStyle = rgbaHex(pal.faint, 0.55);
          g.font = `600 ${Math.max(9, Math.round(cell * 0.34))}px MiSans, sans-serif`;
          g.textAlign = 'center';
          g.textBaseline = 'middle';
          g.fillText('◆', x + cell / 2, y + cell / 2);
        }
        continue;
      }

      // 山地斜线
      if (t === 1) {
        g.fillStyle = dark ? 'rgba(235,230,219,0.06)' : 'rgba(31,30,27,0.055)';
        g.fillRect(x, y, cell, cell);
        g.save();
        g.beginPath();
        g.rect(x, y, cell, cell);
        g.clip();
        g.strokeStyle = dark ? 'rgba(235,230,219,0.22)' : 'rgba(31,30,27,0.24)';
        g.lineWidth = 1;
        const step = Math.max(4, Math.round(cell * 0.22));
        for (let d = -cell; d < cell * 2; d += step) {
          g.beginPath();
          g.moveTo(x + d, y + cell);
          g.lineTo(x + d + cell, y);
          g.stroke();
        }
        g.restore();
      } else if (o >= 0) {
        const col = pal.seats[o % pal.seats.length];
        const isGen = t === 3;
        g.fillStyle = isGen ? col : rgbaHex(col, t === 2 ? (dark ? 0.42 : 0.34) : (dark ? 0.25 : 0.2));
        g.fillRect(x, y, cell, cell);

        // 本回合刚占领的格子轻高亮边
        if (state.frame > 0 && m.own[prevB + idx] !== o) {
          g.strokeStyle = rgbaHex(col, 0.85);
          g.lineWidth = 1.5;
          g.strokeRect(x + 1, y + 1, cell - 2, cell - 2);
        }

        // 断粮孤地标记
        if (m.supply && !s && !isGen) {
          g.save();
          g.setLineDash([2.5, 2.5]);
          g.strokeStyle = rgbaHex(pal.accent, 0.72);
          g.lineWidth = 1.2;
          g.strokeRect(x + 2, y + 2, cell - 4, cell - 4);
          g.restore();
        }

        if (isGen) drawCrown(g, x, y, cell, dark ? '#1a1917' : '#f5f2eb');
        else if (t === 2) drawCastle(g, x, y, cell, rgbaHex(col, 0.55));
      } else if (t === 2) {
        // 中立城池
        g.fillStyle = dark ? 'rgba(235,230,219,0.08)' : 'rgba(31,30,27,0.08)';
        g.fillRect(x, y, cell, cell);
        drawCastle(g, x, y, cell, rgbaHex(pal.faint, 0.6));
      }

      // 兵力数字
      if (t !== 1 && (a > 0 || t === 2 || t === 3)) {
        const isGen = t === 3 && o >= 0;
        g.fillStyle = isGen ? (dark ? '#1a1917' : '#f5f2eb') : (o >= 0 ? pal.ink : pal.faint);
        const fs = Math.max(9, Math.min(14, Math.round(cell * (a >= 1000 ? 0.29 : a >= 100 ? 0.34 : 0.39))));
        g.font = `${isGen || t === 2 ? 700 : 500} ${fs}px MiSans, ui-monospace, sans-serif`;
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.fillText(String(a), x + cell / 2, isGen ? y + cell * 0.64 : y + cell * 0.53);
      }
    }
  }

  // 精细建筑网格线
  g.strokeStyle = dark ? 'rgba(235,230,219,0.1)' : 'rgba(31,30,27,0.1)';
  g.lineWidth = 1;
  g.beginPath();
  for (let c = 0; c <= m.w; c++) { const px = c * cell + 0.5; g.moveTo(px, 0); g.lineTo(px, bh); }
  for (let r = 0; r <= m.h; r++) { const py = r * cell + 0.5; g.moveTo(0, py); g.lineTo(bw, py); }
  g.stroke();

  // 选中地块准星
  if (state.selectedCell >= 0 && state.selectedCell < m.N) {
    const sr = Math.floor(state.selectedCell / m.w), sc = state.selectedCell % m.w;
    g.strokeStyle = pal.accent;
    g.lineWidth = 2;
    g.strokeRect(sc * cell + 1, sr * cell + 1, cell - 2, cell - 2);
  }

  updateHud(seatCounts, vis);
}

function updateHud(seatCounts, vis) {
  const m = state.match;
  const curTurn = m.turns[state.frame];
  const maxTurn = m.turns[m.T - 1];
  $('gw-turn').textContent = `回合 ${curTurn} / ${maxTurn}`;
  $('gw-size').textContent = `${m.w}×${m.h} · 种子 #${m.seed}`;
  $('gw-seek').value = String(state.frame);
  $('gw-scrub-fill').style.width = `${m.T > 1 ? (state.frame / (m.T - 1)) * 100 : 100}%`;

  // 领地力量对波条
  const totalLand = seatCounts.reduce((a, s) => a + s.land, 0) || 1;
  $('gw-balance').innerHTML = seatCounts.map((s, i) => `<i style="width:${(s.land / totalLand) * 100}%;background:${pal.seats[i % pal.seats.length]}"></i>`).join('');

  // 右侧席位实时数
  const seatCards = $('gw-seats').children;
  for (let i = 0; i < seatCounts.length && i < seatCards.length; i++) {
    const sc = seatCounts[i];
    const card = seatCards[i];
    const isDead = sc.land === 0 && state.frame > 0;
    card.classList.toggle('dead', isDead);
    card.classList.toggle('viewing', state.view === i);
    const landEl = card.querySelector('[data-k="land"]');
    const armyEl = card.querySelector('[data-k="army"]');
    const cutEl = card.querySelector('[data-k="cut"]');
    const barEl = card.querySelector('[data-k="bar"]');
    const tagEl = card.querySelector('[data-k="tag"]');
    if (landEl) landEl.textContent = String(sc.land);
    if (armyEl) armyEl.textContent = String(sc.army);
    if (cutEl) {
      cutEl.hidden = !(m.supply && sc.cut > 0);
      cutEl.textContent = `${sc.cut} 断粮`;
    }
    if (barEl) barEl.style.width = `${Math.round((sc.land / totalLand) * 100)}%`;
    if (tagEl) {
      if (state.frame === m.T - 1 && m.winner === i) { tagEl.textContent = '胜'; tagEl.className = 'gw-seat-tag win'; }
      else if (isDead) { tagEl.textContent = '出局'; tagEl.className = 'gw-seat-tag'; }
      else if (state.view === i) { tagEl.textContent = '视野中'; tagEl.className = 'gw-seat-tag win'; }
      else { tagEl.textContent = `${Math.round((sc.land / totalLand) * 100)}%`; tagEl.className = 'gw-seat-tag'; }
    }
  }

  // 高亮当前最近一条战报
  let activeEv = -1;
  for (let i = 0; i < state.events.length; i++) {
    if (state.events[i].frame <= state.frame) activeEv = i;
  }
  const evNodes = $('gw-events').children;
  for (let i = 0; i < evNodes.length; i++) evNodes[i].classList.toggle('now', i === activeEv);

  updateTileInspector(vis);
}

function updateTileInspector(vis) {
  const m = state.match;
  const idx = state.selectedCell;
  if (!m || idx < 0 || idx >= m.N) {
    $('gw-tile-coord').textContent = '—';
    return;
  }
  const r = Math.floor(idx / m.w), c = idx % m.w;
  $('gw-tile-coord').textContent = `(${r + 1}, ${c + 1})`;
  if (vis && !vis[idx]) {
    $('gw-tile-detail').innerHTML = '<strong>战争迷雾覆盖</strong> · 当前席位视野不可见此格。';
    return;
  }
  const b = state.frame * m.N;
  const t = m.ter[b + idx], o = m.own[b + idx], a = m.army[b + idx], s = m.sup[b + idx];
  const ownerTxt = o >= 0 ? `<strong>${esc(m.seats[o]?.name || `席位 ${SEAT_LETTERS[o]}`)}</strong>` : '中立';
  const supTxt = m.supply && o >= 0 ? (s ? ' · 补给连通' : ' · <strong style="color:var(--accent-text)">断粮（停止产兵）</strong>') : '';
  $('gw-tile-detail').innerHTML = `<strong>${TERRAIN_CN[t] || '平地'}</strong> · 归属 ${ownerTxt} · 兵力 <strong>${a}</strong>${supTxt}`;
}

// ================================================================= 载入一场对局
function loadIntoTheater(raw, meta = {}) {
  const m = normalizeMatch(raw, meta);
  state.match = m;
  state.events = extractEvents(m);
  state.frame = 0;
  state.playing = true;
  state.acc = 0;
  state.view = -1;
  state.selectedCell = -1;
  state.activeId = m.id;

  $('gw-empty').hidden = true;
  $('gw-title').textContent = m.title;
  $('gw-seek').max = String(Math.max(0, m.T - 1));
  setPlayButton();

  // 视野下拉框
  const viewSel = $('gw-view');
  viewSel.innerHTML = `<option value="-1">观众全图</option>` + m.seats.map((s, i) => `<option value="${i}">席位 ${SEAT_LETTERS[i]} · ${esc(s.name)}</option>`).join('');
  viewSel.value = '-1';

  // 右侧席位卡
  $('gw-seats').innerHTML = m.seats.map((s, i) => `
    <button type="button" class="gw-seat" data-seat="${i}" style="--seat-c:${pal.seats[i % pal.seats.length]}">
      <div class="gw-seat-top">
        <span class="gw-seat-who"><span class="gw-seat-badge">${SEAT_LETTERS[i]}</span><span class="gw-seat-name">${esc(s.name)}</span></span>
        <span class="gw-seat-tag" data-k="tag">—</span>
      </div>
      <div class="gw-seat-stats">
        <span><b data-k="land">0</b>格</span>
        <span><b data-k="army">0</b>兵</span>
        <span class="cut-warn" data-k="cut" hidden></span>
      </div>
      <div class="gw-seat-bar"><i data-k="bar" style="width:0%"></i></div>
    </button>
  `).join('');

  // 终局摘要
  $('gw-outcome').hidden = false;
  $('gw-outcome-text').textContent = m.result;

  // 左侧交锋纪事 + 进度条刻度
  $('gw-ev-cnt').textContent = String(state.events.length);
  $('gw-events').innerHTML = state.events.map((ev, i) => {
    const c = ev.seat >= 0 ? pal.seats[ev.seat % pal.seats.length] : pal.accent;
    return `<button type="button" class="gw-ev" data-ev="${i}" style="--ev-c:${c}">
      <span class="t">R${ev.turn}</span>
      <span class="d">${esc(ev.text)}${ev.detail ? `<small>${esc(ev.detail)}</small>` : ''}</span>
    </button>`;
  }).join('');

  $('gw-scrub-marks').innerHTML = state.events.map((ev) => {
    const pct = m.T > 1 ? (ev.frame / (m.T - 1)) * 100 : 100;
    const c = ev.seat >= 0 ? pal.seats[ev.seat % pal.seats.length] : pal.accent;
    return `<i style="left:${pct.toFixed(2)}%;background:${c}"></i>`;
  }).join('');

  // 同步左侧对局卡高亮
  document.querySelectorAll('.gw-mcard').forEach((el) => el.classList.toggle('active', el.dataset.id === m.id));
  renderFrame();
}

function setPlayButton() {
  const b = $('gw-play');
  b.textContent = state.playing ? '❚❚' : '▶';
  b.setAttribute('aria-label', state.playing ? '暂停' : '播放');
}

function jumpFrame(idx) {
  if (!state.match) return;
  state.frame = Math.max(0, Math.min(state.match.T - 1, idx));
  state.acc = 0;
  renderFrame();
}

// ================================================================= 播放循环
function loop(now) {
  requestAnimationFrame(loop);
  const dt = Math.min(0.1, (now - (state.lastAt || now)) / 1000);
  state.lastAt = now;
  const m = state.match;
  if (!m || !state.playing || document.hidden) return;
  if (state.frame >= m.T - 1) {
    state.playing = false;
    setPlayButton();
    return;
  }
  state.acc += dt * state.speed;
  if (state.acc >= 1) {
    const step = Math.min(6, Math.floor(state.acc));
    state.acc -= step;
    state.frame = Math.min(m.T - 1, state.frame + step);
    renderFrame();
  }
}
requestAnimationFrame(loop);

// ================================================================= 交互绑定
$('gw-play').addEventListener('click', () => {
  if (!state.match) return;
  if (state.frame >= state.match.T - 1) { state.frame = 0; state.playing = true; }
  else state.playing = !state.playing;
  setPlayButton();
  renderFrame();
});
$('gw-prev').addEventListener('click', () => { state.playing = false; setPlayButton(); jumpFrame(state.frame - 1); });
$('gw-next').addEventListener('click', () => { state.playing = false; setPlayButton(); jumpFrame(state.frame + 1); });
$('gw-seek').addEventListener('input', (e) => { state.playing = false; setPlayButton(); jumpFrame(Number(e.target.value)); });
$('gw-watch-end').addEventListener('click', () => {
  if (!state.match) return;
  jumpFrame(Math.max(0, state.match.T - 21));
  state.playing = true;
  setPlayButton();
});
$('gw-replay-start').addEventListener('click', () => {
  jumpFrame(0);
  state.playing = true;
  setPlayButton();
});
$('gw-view').addEventListener('change', (e) => { state.view = Number(e.target.value); renderFrame(); });
$('gw-full').addEventListener('click', () => {
  const st = $('gw-stage');
  if (document.fullscreenElement) document.exitFullscreen(); else st.requestFullscreen?.();
});

document.querySelectorAll('.gw-speed-seg button').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.speed = Number(btn.dataset.speed);
    document.querySelectorAll('.gw-speed-seg button').forEach((x) => x.setAttribute('aria-pressed', String(x === btn)));
  });
});

document.querySelectorAll('.gw-tabs button').forEach((btn) => {
  btn.addEventListener('click', () => {
    const pane = btn.dataset.pane;
    document.querySelectorAll('.gw-tabs button').forEach((x) => x.setAttribute('aria-selected', String(x === btn)));
    $('pane-events').hidden = pane !== 'events';
    $('pane-matches').hidden = pane !== 'matches';
  });
});

$('gw-events').addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-ev]');
  if (!btn) return;
  const ev = state.events[Number(btn.dataset.ev)];
  if (!ev) return;
  state.playing = false;
  setPlayButton();
  jumpFrame(ev.frame);
});

$('gw-seats').addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-seat]');
  if (!btn) return;
  const seat = Number(btn.dataset.seat);
  state.view = state.view === seat ? -1 : seat;
  $('gw-view').value = String(state.view);
  renderFrame();
});

boardCv.addEventListener('click', (e) => {
  const m = state.match;
  if (!m || !boardMetrics.cell) return;
  const r = boardCv.getBoundingClientRect();
  const c = Math.floor((e.clientX - r.left) / boardMetrics.cell);
  const row = Math.floor((e.clientY - r.top) / boardMetrics.cell);
  if (c >= 0 && c < m.w && row >= 0 && row < m.h) {
    state.selectedCell = row * m.w + c;
    renderFrame();
  }
});

addEventListener('keydown', (e) => {
  if (e.target.closest('input, select, textarea, dialog')) return;
  if (e.code === 'Space') { e.preventDefault(); $('gw-play').click(); }
  else if (e.code === 'ArrowRight') { e.preventDefault(); $('gw-next').click(); }
  else if (e.code === 'ArrowLeft') { e.preventDefault(); $('gw-prev').click(); }
  else if (e.key === ']') {
    const speeds = [1, 2, 4, 8, 16];
    const next = speeds[Math.min(speeds.length - 1, speeds.indexOf(state.speed) + 1)] || 16;
    state.speed = next;
    document.querySelectorAll('.gw-speed-seg button').forEach((x) => x.setAttribute('aria-pressed', String(Number(x.dataset.speed) === next)));
  } else if (e.key === '[') {
    const speeds = [1, 2, 4, 8, 16];
    const prev = speeds[Math.max(0, speeds.indexOf(state.speed) - 1)] || 1;
    state.speed = prev;
    document.querySelectorAll('.gw-speed-seg button').forEach((x) => x.setAttribute('aria-pressed', String(Number(x.dataset.speed) === prev)));
  }
});

// 规则弹窗
const dlg = $('gw-rules-dlg');
$('gw-rules-btn').addEventListener('click', () => dlg.showModal());
$('gw-dlg-close').addEventListener('click', () => dlg.close());
dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });

// 导入本地 JSON 回放
$('gw-open-file').addEventListener('click', () => $('gw-file-input').click());
$('gw-file-input').addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  try {
    const raw = JSON.parse(await file.text());
    loadIntoTheater(raw, {id: `file-${Date.now()}`, title: raw.title || file.name});
  } catch (err) {
    alert(`回放文件读取失败：${err.message}`);
  } finally {
    e.target.value = '';
  }
});

new ResizeObserver(() => renderFrame()).observe($('gw-board-wrap'));

// ================================================================= 数据拉取：精选示例对局 + 最新实时对局
async function playShowcaseEntry(entry) {
  $('gw-empty').hidden = false;
  $('gw-empty').textContent = '正在载入示例对局…';
  try {
    const data = await loadShowcase(entry);
    loadIntoTheater(data, {id: entry.id, title: entry.title, isShowcase: true});
  } catch (e) {
    $('gw-empty').hidden = false;
    $('gw-empty').textContent = `示例对局读取失败：${e.message}`;
  }
}

async function playLiveMatch(id, title) {
  $('gw-empty').hidden = false;
  $('gw-empty').textContent = '正在从中心服载入实时回放…';
  try {
    const r = await fetch(M.apiReplay(id), {signal: AbortSignal.timeout(15000)});
    const data = await r.json();
    if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`);
    loadIntoTheater(data.replay || data, {id, title});
  } catch (e) {
    $('gw-empty').hidden = false;
    $('gw-empty').textContent = `该场实时回放不可用：${e.message}`;
  }
}

function renderMatchList() {
  const scEl = $('gw-showcase-list');
  scEl.innerHTML = state.showcaseEntries.map((e) => `
    <button type="button" class="gw-mcard${state.activeId === e.id ? ' active' : ''}" data-kind="showcase" data-id="${esc(e.id)}">
      <div class="gw-mcard-top"><span class="tag">示例 · ${esc(shortTag(e))}</span><span>#${esc(String(e.seed ?? '—'))}</span></div>
      <div class="gw-mcard-vs">${esc((e.seats || []).map((s) => s.name || s).join(' vs ') || e.title || e.id)}</div>
      <div class="gw-mcard-res">${esc(e.result || `${e.turns || '—'} 回合`)}</div>
    </button>
  `).join('');

  const liveEl = $('gw-live-list');
  const live = state.liveMatches.slice(0, 12);
  $('gw-live-lbl').hidden = !live.length;
  liveEl.innerHTML = live.map((m) => {
    const vs = (m.seats || m.players || [m.blue, m.red].filter(Boolean)).map((s) => (typeof s === 'string' ? s : s.name || s.model || s.id)).join(' vs ');
    return `<button type="button" class="gw-mcard${state.activeId === m.id ? ' active' : ''}" data-kind="live" data-id="${esc(m.id)}" data-title="${esc(vs)}">
      <div class="gw-mcard-top"><span>实时排位</span><span>${esc(String(m.turns || '—'))} 回合</span></div>
      <div class="gw-mcard-vs">${esc(vs || m.id)}</div>
      <div class="gw-mcard-res">${esc(m.result || m.outcome || '点击载入回放')}</div>
    </button>`;
  }).join('');

  $('gw-mc-cnt').textContent = String(state.showcaseEntries.length + live.length);
}

$('pane-matches').addEventListener('click', (e) => {
  const card = e.target.closest('button.gw-mcard');
  if (!card) return;
  if (card.dataset.kind === 'showcase') {
    const entry = state.showcaseEntries.find((x) => x.id === card.dataset.id);
    if (entry) playShowcaseEntry(entry);
  } else {
    playLiveMatch(card.dataset.id, card.dataset.title);
  }
});

async function boot() {
  const wantReplay = new URLSearchParams(location.search).get('replay');
  const entries = await listShowcase('generals', [M.showcaseMode]);
  state.showcaseEntries = entries;
  renderMatchList();

  const pick = (wantReplay && entries.find((e) => e.id === wantReplay)) || entries[0];
  if (pick) await playShowcaseEntry(pick);
  else if (wantReplay) await playLiveMatch(wantReplay, wantReplay);
  else {
    $('gw-empty').hidden = false;
    $('gw-empty').textContent = '暂无可用示例对局，可点击「导入回放」加载本地文件。';
  }
}

boot().catch((e) => {
  $('gw-empty').hidden = false;
  $('gw-empty').textContent = `观战室初始化失败：${e.message}`;
});
