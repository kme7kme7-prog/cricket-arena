// 坦克大战 · 自由对战：从坦克库里自选 2 辆或 4 辆坦克，选地图，在浏览器 Web Worker 里本地算完，直接进观战室。
// 不计入排位。坦克库和成绩来自 ../data.js（和大厅同一份）。

import {runLocalTankMatch, saveLocalReplay} from '../local/runner.js';
import {loadTankData, esc, markHtml} from '../data.js';
import {consumeDossierTransit, leaveWithDossier, onPlainClick} from '/transit.js';

const html = document.documentElement;
const root = document.getElementById('th-root');
const $ = (s) => document.querySelector(s);
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
const PAPER_BG = '#e8e4da', INK_BG = '#1a1917';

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
  onPlainClick(a, (e) => { e.preventDefault(); leaveWithDossier(a.getAttribute('href'), {rootEl: root, className: 'leaving', mode: 'tuck', duration: 170}); });
});
consumeDossierTransit('tanks-enter');
if (!reduced) { root.classList.add('enter'); setTimeout(() => root.classList.remove('enter'), 680); }
$('#open-guide').addEventListener('click', () => $('#guide-dialog').showModal());
$('#open-rules').addEventListener('click', () => $('#help-dialog').showModal());
for (const d of document.querySelectorAll('.th-dialog')) {
  d.querySelector('[data-close]').addEventListener('click', () => d.close());
  d.addEventListener('click', (e) => { if (e.target === d) d.close(); });
}

let bots = [];
let labMode = 'duel';
let labMap = 'crossroads';
let labSeats = [null, null];
let labTargetSlot = 0;
let labQuery = '';
let labBusy = false;

const SIDE_LABELS = ['A', 'B', 'C', 'D'];

function setLabMode(mode) {
  labMode = mode === 'brawl' ? 'brawl' : 'duel';
  const need = labMode === 'duel' ? 2 : 4;
  const next = Array.from({length: need}, (_, i) => labSeats[i] || null);
  labSeats = next;
  labTargetSlot = Math.max(0, labSeats.findIndex((x) => !x));
  document.querySelectorAll('#lab-mode-seg button').forEach((b) => {
    b.setAttribute('aria-pressed', String(b.dataset.mode === labMode));
  });
  $('#lab-mode-note').textContent = labMode === 'duel'
    ? '在你的浏览器里算，不占服务器、不计入排位。库里所有坦克都能上场单挑。'
    : '在你的浏览器里算，不占服务器、不计入排位。和正式赛同一套四人混战规则。';
  renderLabSeats();
  renderLabGallery();
}

function setLabMap(mapId) {
  labMap = mapId;
  document.querySelectorAll('#lab-map-seg button').forEach((b) => {
    b.setAttribute('aria-pressed', String(b.dataset.map === labMap));
  });
}

function renderLabSeats() {
  const box = $('#lab-seats');
  box.className = `lab-seats${labMode === 'duel' ? ' duel' : ''}`;
  box.replaceChildren(...labSeats.map((botId, idx) => {
    const b = bots.find((x) => x.id === botId) || null;
    const slot = document.createElement('div');
    slot.className = `lab-slot${b ? ' filled' : ''}${labTargetSlot === idx ? ' targeting' : ''}`;
    slot.innerHTML = `
      <span class="lab-slot-badge s${idx}">${SIDE_LABELS[idx]}</span>
      <div class="lab-slot-info">
        <b>${b ? esc(b.model) : `待选 ${SIDE_LABELS[idx]} 席`}</b>
        <small>${b ? esc(b.name) : '点击下方任意坦克入席'}</small>
      </div>
      ${b ? '<button type="button" class="lab-slot-clear" aria-label="移出该席">×</button>' : ''}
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
    return slot;
  }));

  const filled = labSeats.filter(Boolean).length;
  const need = labSeats.length;
  const runBtn = $('#lab-run');
  runBtn.disabled = labBusy || filled < need;
  $('#lab-run-label').textContent = filled < need
    ? `还差 ${need - filled} 辆坦克（已选 ${filled}/${need}）`
    : (labMode === 'duel' ? '本地开始 1v1 对决' : '本地开始 4 人混战');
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

function renderLabGallery() {
  const q = labQuery.trim().toLowerCase();
  const list = q
    ? bots.filter((b) => b.name.toLowerCase().includes(q) || b.model.toLowerCase().includes(q) || b.id.toLowerCase().includes(q))
    : bots;
  $('#lab-count').textContent = `共 ${list.length} 辆`;
  const grid = $('#lab-grid');
  grid.replaceChildren(...list.map((b) => {
    const seatIdx = labSeats.indexOf(b.id);
    const card = document.createElement('div');
    card.className = `tank-card${seatIdx >= 0 ? ' picked' : ''}`;
    card.innerHTML = `
      <div class="tank-card-top">
        ${markHtml(b)}
        <div class="tank-card-who">
          <b>${esc(b.model)}</b>
          <small>${esc(b.name)}${b.effort && b.effort !== 'high' ? ` · ${esc(b.effort)}` : ''}</small>
        </div>
        ${seatIdx >= 0 ? `<span class="tank-card-seat">${SIDE_LABELS[seatIdx]} 席</span>` : ''}
      </div>
      <div class="tank-card-foot">
        <span>${b.rank.total ? `总榜第 ${b.rank.total} · ${b.total.score}` : '还没有成绩'}</span>
        <div class="tank-card-acts">
          <a class="th-quiet-btn" data-act="profile" href="/tanks/#model=${encodeURIComponent(b.id)}">档案</a>
          <button type="button" class="tank-card-pick" data-act="pick">${seatIdx >= 0 ? '移出' : '上场'}</button>
        </div>
      </div>
    `;
    card.querySelector('[data-act="pick"]').addEventListener('click', () => toggleBotInLab(b.id));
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

document.querySelectorAll('#lab-mode-seg button').forEach((b) => b.addEventListener('click', () => setLabMode(b.dataset.mode)));
document.querySelectorAll('#lab-map-seg button').forEach((b) => b.addEventListener('click', () => setLabMap(b.dataset.map)));
$('#lab-fill').addEventListener('click', () => fillRandomSeats(false));
$('#lab-shuffle').addEventListener('click', () => fillRandomSeats(true));
$('#lab-clear').addEventListener('click', () => { labSeats = labSeats.map(() => null); labTargetSlot = 0; renderLabSeats(); renderLabGallery(); });
$('#lab-search').addEventListener('input', (e) => { labQuery = e.target.value; renderLabGallery(); });

// 浏览器本地 Web Worker 开打 → 存入 IndexedDB → 直达三级观战室
$('#lab-run').addEventListener('click', async () => {
  if (labBusy || labSeats.some((x) => !x)) return;
  labBusy = true;
  $('#lab-err').hidden = true;
  $('#lab-progress').hidden = false;
  $('#lab-prog-fill').style.transform = 'scaleX(0.06)';
  $('#lab-prog-text').textContent = '正在加载 bot 并启动本地推演…';
  renderLabSeats();
  try {
    const picked = labSeats.map((id) => {
      const b = bots.find((x) => x.id === id);
      return {id: b.id, name: b.name, model: b.model, effort: b.effort};
    });
    const replay = await runLocalTankMatch({
      mode: labMode,
      mapId: labMap,
      seed: ((Math.random() * 0x7fffffff) >>> 0) || 19,
      seats: picked,
      onProgress(tick, total) {
        const p = Math.max(0.08, Math.min(1, tick / total));
        $('#lab-prog-fill').style.transform = `scaleX(${p})`;
        $('#lab-prog-text').textContent = `浏览器本地运算中… ${Math.round(p * 100)}%（第 ${tick} / ${total} 拍）`;
      },
    });
    $('#lab-prog-fill').style.transform = 'scaleX(1)';
    $('#lab-prog-text').textContent = `推演完成（${replay.elapsedMs} ms），正在进入观战室…`;
    await saveLocalReplay(replay);
    leaveWithDossier('/tanks/watch/?local=1', {rootEl: root, className: 'leaving', mode: 'tanks-watch', duration: 140});
  } catch (err) {
    $('#lab-err').textContent = `本地推演失败：${err.message}`;
    $('#lab-err').hidden = false;
    $('#lab-progress').hidden = true;
    labBusy = false;
    renderLabSeats();
  }
});


// ================================================================= 启动
async function boot() {
  const D = await loadTankData();
  bots = D.bots.filter((b) => b.localPlayable !== false);
  // 从大厅抽屉「带它去自由对战」过来时，那辆车先坐进 A 席；否则预填总榜前两名，进来就能开一局
  const want = new URLSearchParams(location.search).get('seat');
  const first = bots.find((b) => b.id === want);
  const byTotal = [...bots].sort((a, b) => (a.rank.total ?? 99) - (b.rank.total ?? 99)).map((b) => b.id);
  const second = byTotal.find((id) => id !== (first ? first.id : byTotal[0]));
  labSeats = [first ? first.id : byTotal[0] || null, second || null];
  setLabMode('duel');
}
boot().catch((e) => { $('#lab-err').textContent = `坦克库读不出来：${e.message}`; $('#lab-err').hidden = false; });
