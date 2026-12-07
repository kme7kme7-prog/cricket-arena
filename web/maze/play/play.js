// 迷宫坦克 · 自由对战控制器
// 支持 1v1 / 4 人模式、自由选坦克、拖拽调整席位（库→槽位 / 槽位↔槽位互换）、自定义种子，
// 在浏览器 Web Worker 里本地算完并存入 IndexedDB，直达 /maze/watch/?local=1 播放。

import { runLocalMazeMatch, saveLocalMazeReplay } from './runner.js';
import { loadMazeData, esc, markHtml } from '../data.js';
import { consumeDossierTransit, leaveWithDossier, onPlainClick } from '/transit.js';

const html = document.documentElement;
const root = document.getElementById('th-root');
const $ = (s) => document.querySelector(s);
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
const PAPER_BG = '#e8e4da', INK_BG = '#1a1917';
const SIDE_LABELS = ['A', 'B', 'C', 'D'];

// ================================================================= 主题与过场
const themeBtn = $('#theme');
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
});
paintTheme();

document.querySelectorAll('[data-grid-back]').forEach((a) => {
  onPlainClick(a, (e) => {
    e.preventDefault();
    leaveWithDossier(a.getAttribute('href'), { rootEl: root, className: 'leaving', mode: 'tuck', duration: 170 });
  });
});
consumeDossierTransit('maze-enter');
if (!reduced) { root.classList.add('enter'); setTimeout(() => root.classList.remove('enter'), 680); }

$('#open-rules').addEventListener('click', () => $('#help-dialog').showModal());
for (const d of document.querySelectorAll('.th-dialog')) {
  d.querySelector('[data-close]').addEventListener('click', () => d.close());
  d.addEventListener('click', (e) => { if (e.target === d) d.close(); });
}

// ================================================================= 状态
let bots = [];
let labMode = 'duel';          // 'duel' | 'ffa'
let labSeats = [null, null];   // 2 席或 4 席
let labTargetSlot = 0;
let labQuery = '';
let labBusy = false;
let dragSource = null;         // { from: 'slot', idx } | { from: 'gallery', botId }

function setLabMode(mode) {
  labMode = mode === 'ffa' ? 'ffa' : 'duel';
  const need = labMode === 'ffa' ? 4 : 2;
  labSeats = Array.from({ length: need }, (_, i) => labSeats[i] || null);
  const firstEmpty = labSeats.findIndex((x) => !x);
  labTargetSlot = firstEmpty >= 0 ? firstEmpty : 0;
  document.querySelectorAll('#lab-mode-seg button').forEach((b) => {
    b.setAttribute('aria-pressed', String(b.dataset.mode === labMode));
  });
  $('#lab-mode-note').textContent = labMode === 'ffa'
    ? '纯浏览器本地运算，不占用服务器、不计入排位。四人乱斗 5 回合积分制，算完直达观战室。'
    : '纯浏览器本地运算，不占用服务器、不计入排位。双人对决 5 回合制，同一套反弹物理引擎。';
  renderLabSeats();
  renderLabGallery();
}

function assignBotToSlot(botId, toIdx) {
  if (!botId || toIdx < 0 || toIdx >= labSeats.length) return;
  const prevIdx = labSeats.indexOf(botId);
  if (prevIdx === toIdx) return;
  if (prevIdx >= 0) {
    // 已在其它席位：直接互换位置
    const displaced = labSeats[toIdx];
    labSeats[toIdx] = botId;
    labSeats[prevIdx] = displaced;
  } else {
    labSeats[toIdx] = botId;
  }
  const nextEmpty = labSeats.findIndex((x) => !x);
  labTargetSlot = nextEmpty >= 0 ? nextEmpty : (toIdx + 1) % labSeats.length;
  renderLabSeats();
  renderLabGallery();
}

function swapSlots(fromIdx, toIdx) {
  if (fromIdx === toIdx || fromIdx < 0 || toIdx < 0 || fromIdx >= labSeats.length || toIdx >= labSeats.length) return;
  [labSeats[fromIdx], labSeats[toIdx]] = [labSeats[toIdx], labSeats[fromIdx]];
  labTargetSlot = toIdx;
  renderLabSeats();
  renderLabGallery();
}

function toggleBotInLab(botId) {
  const existing = labSeats.indexOf(botId);
  if (existing >= 0) {
    labSeats[existing] = null;
    labTargetSlot = existing;
  } else {
    const emptyIdx = labSeats[labTargetSlot] ? labSeats.findIndex((x) => !x) : labTargetSlot;
    const put = emptyIdx >= 0 ? emptyIdx : labTargetSlot;
    labSeats[put] = botId;
    const nextEmpty = labSeats.findIndex((x) => !x);
    labTargetSlot = nextEmpty >= 0 ? nextEmpty : (put + 1) % labSeats.length;
  }
  renderLabSeats();
  renderLabGallery();
}

// ================================================================= 渲染席位（支持拖拽互换 + 拖入分配）
function renderLabSeats() {
  const box = $('#lab-seats');
  box.className = `lab-seats${labMode === 'duel' ? ' duel' : ''}`;
  box.replaceChildren(...labSeats.map((botId, idx) => {
    const b = bots.find((x) => x.id === botId) || null;
    const slot = document.createElement('div');
    slot.className = `lab-slot${b ? ' filled' : ''}${labTargetSlot === idx ? ' targeting' : ''}`;
    slot.dataset.slot = String(idx);
    slot.draggable = Boolean(b) && !labBusy;
    slot.innerHTML = `
      <span class="lab-slot-badge s${idx}">${SIDE_LABELS[idx]}</span>
      <div class="lab-slot-info">
        <b>${b ? esc(b.model) : `待选 ${SIDE_LABELS[idx]} 席`}</b>
        <small>${b ? '拖动可互换席位' : '点下方坦克入席，或直接拖到这里'}</small>
      </div>
      ${b ? '<span class="lab-slot-grip" aria-hidden="true">⋮⋮</span><button type="button" class="lab-slot-clear" aria-label="移出该席">×</button>' : ''}
    `;

    slot.addEventListener('click', (e) => {
      if (e.target.closest('.lab-slot-clear')) {
        labSeats[idx] = null;
        labTargetSlot = idx;
        renderLabSeats();
        renderLabGallery();
        return;
      }
      labTargetSlot = idx;
      renderLabSeats();
    });

    // 席位自身拖出（互换位置）
    slot.addEventListener('dragstart', (e) => {
      if (!b || labBusy) { e.preventDefault(); return; }
      dragSource = { from: 'slot', idx };
      slot.classList.add('dragging');
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('application/x-maze-slot', String(idx));
      e.dataTransfer.setData('text/plain', b.id);
    });
    slot.addEventListener('dragend', () => {
      slot.classList.remove('dragging');
      dragSource = null;
      document.querySelectorAll('.lab-slot.drag-over').forEach((el) => el.classList.remove('drag-over'));
    });

    // 席位接收拖入（来自坦克库或其它席位）
    slot.addEventListener('dragover', (e) => {
      if (labBusy) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = dragSource?.from === 'slot' ? 'move' : 'copy';
      slot.classList.add('drag-over');
    });
    slot.addEventListener('dragleave', (e) => {
      if (!slot.contains(e.relatedTarget)) slot.classList.remove('drag-over');
    });
    slot.addEventListener('drop', (e) => {
      e.preventDefault();
      slot.classList.remove('drag-over');
      if (labBusy) return;
      const fromSlotRaw = e.dataTransfer.getData('application/x-maze-slot');
      if (fromSlotRaw !== '' && !Number.isNaN(Number(fromSlotRaw))) {
        swapSlots(Number(fromSlotRaw), idx);
        return;
      }
      if (dragSource?.from === 'slot') {
        swapSlots(dragSource.idx, idx);
        return;
      }
      const botIdDragged = e.dataTransfer.getData('application/x-maze-bot') || dragSource?.botId || e.dataTransfer.getData('text/plain');
      if (botIdDragged && bots.some((x) => x.id === botIdDragged)) {
        assignBotToSlot(botIdDragged, idx);
      }
    });

    return slot;
  }));

  const filled = labSeats.filter(Boolean).length;
  const need = labSeats.length;
  const runBtn = $('#lab-run');
  runBtn.disabled = labBusy || filled < need;
  $('#lab-run-label').textContent = filled < need
    ? `还差 ${need - filled} 辆坦克（已选 ${filled}/${need}）`
    : (labMode === 'ffa' ? '本地开始 4 人乱斗' : '本地开始 1v1 对决');
}

// ================================================================= 渲染坦克库（支持点击 & 直接拖进席位）
function renderLabGallery() {
  const q = labQuery.trim().toLowerCase();
  const list = q
    ? bots.filter((b) => b.model.toLowerCase().includes(q) || b.id.toLowerCase().includes(q))
    : bots;
  $('#lab-count').textContent = `共 ${list.length} 辆`;
  const grid = $('#lab-grid');
  grid.replaceChildren(...list.map((b) => {
    const seatIdx = labSeats.indexOf(b.id);
    const card = document.createElement('div');
    card.className = `tank-card${seatIdx >= 0 ? ' picked' : ''}`;
    card.draggable = !labBusy;
    const sub = b.duel.played
      ? `双人 ${Math.round(b.duel.rating)} · 反弹 ${Math.round(b.duel.bounceShare * 100)}%`
      : '迷宫坦克 AI';
    const rankStr = b.rank.total ? `总榜第 ${b.rank.total}` : '未定级';
    card.innerHTML = `
      <div class="tank-card-top">
        ${markHtml(b)}
        <div class="tank-card-who">
          <b>${esc(b.model)}</b>
          <small>${esc(sub)}</small>
        </div>
        ${seatIdx >= 0 ? `<span class="tank-card-seat">${SIDE_LABELS[seatIdx]} 席</span>` : ''}
      </div>
      <div class="tank-card-foot">
        <span>${rankStr}${b.ffa.played ? ` · 四人均 ${b.ffa.avgPoints.toFixed(2)}` : ''}</span>
        <div class="tank-card-acts">
          <a class="th-quiet-btn" data-act="profile" href="/maze/#model=${encodeURIComponent(b.id)}">档案</a>
          <button type="button" class="tank-card-pick" data-act="pick">${seatIdx >= 0 ? '移出' : '上场'}</button>
        </div>
      </div>
    `;
    card.querySelector('[data-act="pick"]').addEventListener('click', () => toggleBotInLab(b.id));

    card.addEventListener('dragstart', (e) => {
      if (labBusy) { e.preventDefault(); return; }
      dragSource = { from: 'gallery', botId: b.id };
      card.classList.add('dragging');
      e.dataTransfer.effectAllowed = 'copyMove';
      e.dataTransfer.setData('application/x-maze-bot', b.id);
      e.dataTransfer.setData('text/plain', b.id);
    });
    card.addEventListener('dragend', () => {
      card.classList.remove('dragging');
      dragSource = null;
      document.querySelectorAll('.lab-slot.drag-over').forEach((el) => el.classList.remove('drag-over'));
    });

    return card;
  }));
}

function fillRandomSeats(replaceAll = false) {
  if (replaceAll) labSeats = labSeats.map(() => null);
  const used = new Set(labSeats.filter(Boolean));
  const pool = bots.map((b) => b.id).filter((id) => !used.has(id));
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  for (let i = 0; i < labSeats.length; i++) {
    if (!labSeats[i] && pool.length) labSeats[i] = pool.pop();
  }
  renderLabSeats();
  renderLabGallery();
}

function rollSeed() {
  return String(((Math.random() * 999999) | 0) + 1);
}

function parseSeedInput() {
  const raw = $('#lab-seed').value.trim();
  if (!raw) return ((Math.random() * 0x7fffffff) >>> 0) || 19;
  return /^-?\d+$/.test(raw) ? Number(raw) : raw;
}

document.querySelectorAll('#lab-mode-seg button').forEach((b) => b.addEventListener('click', () => setLabMode(b.dataset.mode)));
$('#lab-seed-roll').addEventListener('click', () => { $('#lab-seed').value = rollSeed(); });
$('#lab-fill').addEventListener('click', () => fillRandomSeats(false));
$('#lab-shuffle').addEventListener('click', () => fillRandomSeats(true));
$('#lab-clear').addEventListener('click', () => { labSeats = labSeats.map(() => null); labTargetSlot = 0; renderLabSeats(); renderLabGallery(); });
$('#lab-search').addEventListener('input', (e) => { labQuery = e.target.value; renderLabGallery(); });

// ================================================================= 本地开打 → 存入 IndexedDB → 直达观战室
$('#lab-run').addEventListener('click', async () => {
  if (labBusy || labSeats.some((x) => !x)) return;
  labBusy = true;
  $('#lab-err').hidden = true;
  $('#lab-progress').hidden = false;
  $('#lab-prog-fill').style.transform = 'scaleX(0.06)';
  $('#lab-prog-text').textContent = '正在加载 bot 源码并初始化迷宫引擎…';
  renderLabSeats();
  renderLabGallery();

  try {
    const picked = labSeats.map((id) => {
      const b = bots.find((x) => x.id === id);
      return { id: b.id, name: b.model, model: b.model };
    });
    const seed = parseSeedInput();
    const rounds = 5;
    const payload = await runLocalMazeMatch({
      mode: labMode,
      seed,
      rounds,
      seats: picked,
      onProgress(msg) {
        if (msg.phase === 'loading') {
          $('#lab-prog-fill').style.transform = 'scaleX(0.1)';
          $('#lab-prog-text').textContent = '正在读取参赛 bot 源码…';
          return;
        }
        const p = Math.max(0.12, Math.min(0.95, (msg.round - 0.5) / Math.max(1, msg.rounds)));
        $('#lab-prog-fill').style.transform = `scaleX(${p})`;
        $('#lab-prog-text').textContent = `本地推演中 · 第 ${msg.round}/${msg.rounds} 回合（${msg.tick} 拍）`;
      },
    });
    $('#lab-prog-fill').style.transform = 'scaleX(1)';
    $('#lab-prog-text').textContent = `推演完成（${payload.elapsedMs} ms），正在进入观战室…`;
    await saveLocalMazeReplay(payload);
    leaveWithDossier(`/maze/watch/?local=1&mode=${labMode}`, { rootEl: root, className: 'leaving', mode: 'maze-watch', duration: 140 });
  } catch (err) {
    $('#lab-err').textContent = `本地推演失败：${err.message}`;
    $('#lab-err').hidden = false;
    $('#lab-progress').hidden = true;
    labBusy = false;
    renderLabSeats();
    renderLabGallery();
  }
});

// ================================================================= 启动
async function boot() {
  const D = await loadMazeData();
  bots = D.bots;
  const params = new URLSearchParams(location.search);
  const wantSeat = params.get('seat');
  const wantMode = params.get('mode') === 'ffa' ? 'ffa' : 'duel';
  const first = bots.find((b) => b.id === wantSeat);
  const byRank = [...bots].sort((a, b) => (a.rank.total ?? 99) - (b.rank.total ?? 99)).map((b) => b.id);
  const pool = first ? [first.id, ...byRank.filter((id) => id !== first.id)] : byRank;
  const need = wantMode === 'ffa' ? 4 : 2;
  labSeats = Array.from({ length: need }, (_, i) => pool[i] || null);
  setLabMode(wantMode);
}
boot().catch((e) => {
  $('#lab-err').textContent = `迷宫坦克库读不出来：${e.message}`;
  $('#lab-err').hidden = false;
});
