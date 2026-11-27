// Browser client: live matches (keyboard and/or bots) and replay viewer.
// Uses exactly the same engine + runner modules as the Node tools.

import { MatchRunner, replayMatch, decodeAction } from '../runner/runner.js';
import { createMatch, step } from '../engine/engine.js';
import { RULES, ACT } from '../engine/rules.js';
import { Renderer, SEAT_COLORS } from './render.js';

const $ = (id) => document.getElementById(id);
const renderer = new Renderer($('cv'));
const TICK_MS = 1000 / RULES.tps;

const KEYSETS = {
  keys1: { fwd: 'KeyW', back: 'KeyS', left: 'KeyA', right: 'KeyD', fire: 'KeyQ', label: '键盘 1 (WASD+Q)' },
  keys2: { fwd: 'ArrowUp', back: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight', fire: 'KeyM', label: '键盘 2 (方向键+M)' },
  keys3: { fwd: 'KeyI', back: 'KeyK', left: 'KeyJ', right: 'KeyL', fire: 'KeyU', label: '键盘 3 (IJKL+U)' },
};

let botFiles = [];               // names in /bots/
const localBots = new Map();     // label -> blob url
let instance = 0;

// ------------------------------------------------------------------ setup --

async function fetchBotList() {
  try { botFiles = await (await fetch('/bots-list.json')).json(); } catch { botFiles = ['hunter.mjs', 'ricochet.mjs', 'random.mjs']; }
}

function seatOptions(def) {
  const opts = [];
  for (const k of Object.keys(KEYSETS)) opts.push(`<option value="human:${k}"${def === 'human:' + k ? ' selected' : ''}>${KEYSETS[k].label}</option>`);
  for (const f of botFiles) opts.push(`<option value="bot:/bots/${f}"${def === 'bot:/bots/' + f ? ' selected' : ''}>bot: ${f}</option>`);
  for (const [label, url] of localBots) opts.push(`<option value="bot:${url}"${def === 'bot:' + url ? ' selected' : ''}>本地: ${label}</option>`);
  return opts.join('');
}

function renderSeats() {
  const n = Number($('players').value);
  const prev = [...document.querySelectorAll('.seat select')].map((s) => s.value);
  const defaults = ['human:keys1', 'bot:/bots/ricochet.mjs', 'bot:/bots/hunter.mjs', 'bot:/bots/random.mjs'];
  $('seats').innerHTML = '';
  for (let i = 0; i < n; i++) {
    const div = document.createElement('div');
    div.className = 'seat';
    div.innerHTML = `<span class="chip" style="background:${SEAT_COLORS[i]}"></span>席位 ${i}<select>${seatOptions(prev[i] || defaults[i])}</select>`;
    $('seats').appendChild(div);
  }
}

$('players').onchange = renderSeats;
$('botfile').onchange = async (e) => {
  const f = e.target.files[0];
  if (!f) return;
  const url = URL.createObjectURL(new Blob([await f.text()], { type: 'text/javascript' }));
  localBots.set(f.name, url);
  renderSeats();
};

async function importBot(url) {
  // fresh module instance per seat & match: append a unique query (blob: URLs can't take one)
  const u = url.startsWith('blob:') ? url : `${url}?i=${++instance}`;
  if (url.startsWith('blob:')) {
    const text = await (await fetch(url)).text();
    const fresh = URL.createObjectURL(new Blob([text], { type: 'text/javascript' }));
    return import(fresh);
  }
  return import(u);
}

// ------------------------------------------------------------------- play --

let mode = 'idle';     // 'live' | 'replay'
let runner = null;     // live
let seatsCfg = [];
let paused = false;
let acc = 0, lastT = 0;
let holdUntil = 0;     // short freeze after a round ends
const keys = new Set();
// fire is edge-triggered (one press = one shot). A press while the gun is not
// ready yet (cooldown, unarmed frag shell) stays buffered for a few ticks
// instead of being silently lost.
const FIRE_BUFFER_TICKS = 8;
const fireEdge = [0, 0, 0, 0];   // remaining buffer ticks per seat
let rp = null;         // replay player {rep, state, tick}

addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
  if (e.code === 'KeyP') { togglePause(); return; }
  if (mode === 'live') {
    seatsCfg.forEach((s, i) => { if (s.keys && e.code === s.keys.fire && !e.repeat) fireEdge[i] = FIRE_BUFFER_TICKS; });
    if (seatsCfg.some((s) => s.keys && Object.values(s.keys).includes(e.code))) e.preventDefault();
  }
  keys.add(e.code);
});
addEventListener('keyup', (e) => keys.delete(e.code));
addEventListener('blur', () => keys.clear());

function humanActions() {
  const out = [];
  seatsCfg.forEach((s, i) => {
    if (!s.keys) { out[i] = 0; return; }
    let a = 0;
    if (keys.has(s.keys.fwd)) a |= ACT.FWD; else if (keys.has(s.keys.back)) a |= ACT.BACK;
    if (keys.has(s.keys.left)) a |= ACT.LEFT; else if (keys.has(s.keys.right)) a |= ACT.RIGHT;
    if (fireEdge[i] > 0) {
      a |= ACT.FIRE;
      fireEdge[i] = gunReady(i) ? 0 : fireEdge[i] - 1;
    }
    out[i] = a;
  });
  return out;
}

/** Will a FIRE press by this seat do something on the coming tick? */
function gunReady(seat) {
  const st = runner && runner.state;
  if (!st) return true;
  const t = st.tanks[seat];
  if (!t.alive || t.cooldown > 0 || t.burst > 0) return false;
  if (t.shellId) {
    const shell = st.shots.find((s) => s.id === t.shellId);
    return !shell || shell.age >= RULES.fragArmTicks;
  }
  if (t.weapon === null) {
    let live = 0;
    for (const s of st.shots) if (s.owner === seat && s.kind === 'bullet') live++;
    return live < RULES.maxBullets;
  }
  return true;
}

$('start').onclick = async () => {
  const n = Number($('players').value);
  const seedText = $('seed').value.trim();
  const seed = seedText === '' ? Math.floor(Math.random() * 1e9) : (/^-?\d+$/.test(seedText) ? Number(seedText) : seedText);
  const rounds = Math.max(1, Number($('rounds').value) || RULES.defaultRounds);
  const sel = [...document.querySelectorAll('.seat select')].map((s) => s.value);
  seatsCfg = [];
  const seats = [];
  try {
    for (let i = 0; i < n; i++) {
      const v = sel[i];
      if (v.startsWith('human:')) {
        const k = KEYSETS[v.slice(6)];
        seatsCfg.push({ keys: k });
        seats.push({ kind: 'external', name: k.label });
      } else {
        const url = v.slice(4);
        const mod = await importBot(url);
        if (typeof mod.act !== 'function') throw new Error(`${url} does not export act()`);
        const name = typeof mod.name === 'string' ? mod.name : url.split('/').pop().replace(/\?.*$/, '').replace(/\.m?js$/, '');
        seatsCfg.push({ keys: null });
        seats.push({ kind: 'bot', name, bot: { act: mod.act, reset: mod.reset } });
      }
    }
  } catch (err) { alert('加载 bot 失败：' + err.message); return; }
  runner = new MatchRunner({ config: { seed, players: n, rounds }, seats, checkpointEvery: 500 });
  mode = 'live';
  paused = false; acc = 0; holdUntil = 0;
  fireEdge.fill(0);
  $('feed').innerHTML = '';
  $('seed').placeholder = `上一局种子：${seed}`;
  $('download').disabled = false;
  $('seek').disabled = true;
  feed(`对局开始：种子 ${seed}`);
  showBanner(`第 1 回合`, 900);
};

$('download').onclick = () => {
  if (!runner) return;
  const rep = runner.replay();
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(rep)], { type: 'application/json' }));
  a.download = `replay-${rep.seed}.json`;
  a.click();
};

$('replayfile').onchange = async (e) => {
  const f = e.target.files[0];
  if (!f) return;
  let rep;
  try { rep = JSON.parse(await f.text()); } catch { alert('不是有效的 JSON'); return; }
  const check = replayMatch(rep);
  if (!check.ok) { alert('回放校验失败：' + check.reason); return; }
  rp = { rep, state: createMatch(rep.config), tick: 0 };
  mode = 'replay'; paused = false; acc = 0;
  seatsCfg = rep.bots.map(() => ({ keys: null }));
  $('seek').max = rep.ticks; $('seek').value = 0; $('seek').disabled = false;
  $('feed').innerHTML = '';
  feed(`回放：${rep.bots.join(' vs ')}，种子 ${rep.seed}，校验通过 ✓`);
};

$('seek').oninput = () => { if (mode === 'replay') seekReplay(Number($('seek').value)); };
$('pause').onclick = togglePause;

function togglePause() { paused = !paused; $('pause').textContent = paused ? '继续' : '暂停'; }

function seekReplay(target) {
  if (target < rp.tick) { rp.state = createMatch(rp.rep.config); rp.tick = 0; }
  while (rp.tick < target) replayStep(false);
}

function replayStep(withFx = true) {
  const n = rp.rep.config.players;
  const acts = [];
  for (let i = 0; i < n; i++) acts.push(decodeAction(rp.rep.actions[i][rp.tick]));
  const evs = step(rp.state, acts);
  rp.tick++;
  if (withFx) onEvents(evs, rp.rep.bots);
}

function onEvents(evs, names) {
  renderer.addEvents(evs);
  for (const e of evs) {
    if (e.type === 'kill') feed(`<span style="color:${SEAT_COLORS[e.killer]}">${names[e.killer]}</span> ${e.killer === e.victim ? '自杀' : '击毁 <span style="color:' + SEAT_COLORS[e.victim] + '">' + names[e.victim] + '</span>'}（${e.weapon}）`);
    else if (e.type === 'pickup') feed(`${names[e.seat]} 拾取 ${e.weapon}`);
    else if (e.type === 'roundEnd') {
      const txt = e.winner === null ? (e.reason === 'timeout' ? '超时平局' : '同归于尽') : `${names[e.winner]} 赢下本回合`;
      feed(`<b>第 ${e.round} 回合：${txt}</b>　比分 ${e.scores.join(' : ')}`);
      showBanner(txt, 1100);
      holdUntil = performance.now() + 1100;
    } else if (e.type === 'matchEnd') {
      const txt = e.winner === null ? '比赛平局' : `${names[e.winner]} 获胜！`;
      feed(`<b>比赛结束：${txt}</b>`);
      setTimeout(() => showBanner(txt, 4000), 1150);
    } else if (e.type === 'botTimeout') feed(`⚠ ${names[e.seat]} 超时 ${e.ms} ms（本 tick 动作作废）`);
    else if (e.type === 'botError') feed(`⚠ ${names[e.seat]} 出错：${e.error}`);
    else if (e.type === 'botDisabled') feed(`⛔ ${names[e.seat]} 被禁用：${e.reason}`);
  }
}

function feed(html) {
  const d = document.createElement('div');
  d.innerHTML = html;
  $('feed').prepend(d);
  while ($('feed').childNodes.length > 80) $('feed').lastChild.remove();
}

let bannerTimer = 0;
function showBanner(text, ms) {
  $('banner').textContent = text;
  $('banner').style.display = 'block';
  clearTimeout(bannerTimer);
  bannerTimer = setTimeout(() => { $('banner').style.display = 'none'; }, ms);
}

function updateHud(state, names, stats) {
  const cards = state.tanks.map((t, i) => {
    const st = stats && stats[i];
    const extra = st && st.calls ? `${(st.totalMs / st.calls).toFixed(3)} ms/步${st.timeouts ? `，超时 ${st.timeouts}` : ''}${st.disabled ? '，已禁用' : ''}` : (seatsCfg[i] && seatsCfg[i].keys ? '人类' : '');
    const w = t.weapon ? `${t.weapon}${t.weapon === 'mine' ? '×' + t.charges : ''}` : t.burst > 0 ? 'gatling…' : t.shellId ? 'frag（再按引爆）' : '普通弹';
    return `<div class="pcard"><span class="chip" style="background:${SEAT_COLORS[i]}"></span>${escapeHtml(names[i])}<b>${state.scores[i]}</b><small>${t.alive ? w : '已阵亡'} · ${extra}</small></div>`;
  });
  const secs = (state.roundTick / RULES.tps).toFixed(1);
  $('hud').innerHTML = cards.join('') + `<span id="status">第 ${state.round}/${state.config.rounds} 回合 · ${secs}s${state.over ? ' · 结束' : ''}${paused ? ' · 暂停' : ''}</span>`;
}

function escapeHtml(s) { return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

function frame(t) {
  const dt = Math.min(100, t - (lastT || t));
  lastT = t;
  const speed = Number($('speed').value);
  const hasHuman = seatsCfg.some((s) => s.keys);
  if (!paused && t >= holdUntil && mode !== 'idle') acc += dt * (mode === 'live' && hasHuman ? 1 : speed);
  let steps = 0;
  if (mode === 'live' && runner) {
    while (acc >= TICK_MS && !runner.over && steps < 400 && performance.now() >= holdUntil) {
      const evs = runner.stepOnce(humanActions());
      onEvents(evs, runner.seats.map((s) => s.name));
      acc -= TICK_MS; steps++;
    }
    if (runner.over) acc = 0;
    renderer.draw(runner.state);
    updateHud(runner.state, runner.seats.map((s) => s.name), runner.stats);
    $('tick').textContent = `tick ${runner.state.tick}`;
  } else if (mode === 'replay' && rp) {
    while (acc >= TICK_MS && rp.tick < rp.rep.ticks && steps < 400 && performance.now() >= holdUntil) { replayStep(true); acc -= TICK_MS; steps++; }
    if (rp.tick >= rp.rep.ticks) acc = 0;
    renderer.draw(rp.state);
    updateHud(rp.state, rp.rep.bots, null);
    $('seek').value = rp.tick;
    $('tick').textContent = `tick ${rp.tick} / ${rp.rep.ticks}`;
  } else {
    acc = 0;
  }
  requestAnimationFrame(frame);
}

// debugging / automation handle (read-only use recommended)
window.__mazeTanks = { get runner() { return runner; }, get replay() { return rp; }, humanActions };

await fetchBotList();
renderSeats();
// idle preview: an empty maze so the page isn't blank
{
  const st = createMatch({ seed: 'preview', players: 2, rounds: 1 });
  renderer.draw(st);
}
requestAnimationFrame(frame);
