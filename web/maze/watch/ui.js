// 迷宫坦克页面控制器：榜单、示例对局、剧场回放、选手库。
// 剧场只播示例对局（/showcase/，1v1、四人乱斗各 2 场），不读实时对局；榜单和选手库仍来自 /api/maze/*。
// 回放在浏览器里用同一份引擎重算（见 player.js），每个检查点和终局哈希都要对上。「现场开打」先藏起来。

import { ReplayPlayer } from '../player.js';
import { Stage, SEAT_COLORS, WEAPON_INFO } from '../stage.js';
import { RULES } from '/maze-engine/engine/engine.js';
import { listShowcase, loadShowcase } from '/showcase/showcase.js';
import { loadLocalMazeReplay } from '../play/runner.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const pct = (x) => `${(x * 100).toFixed(1)}%`;
const TPS = RULES.tps;
const WEAPON_NAME = { bullet: '炮弹', gatling: '加特林', laser: '激光', frag: '破片', piece: '破片', missile: '导弹', mine: '地雷' };

async function api(url, opts) {
  const r = await fetch(url, opts);
  const data = await r.json().catch(() => ({}));
  if (!r.ok && !data.replay) throw new Error(data.error || `${url} → ${r.status}`);
  return data;
}

// ------------------------------------------------------------------ state

const app = {
  mode: new URLSearchParams(location.search).get('mode') === 'ffa' ? 'ffa' : 'duel',
  state: null,
  matches: [],
  roster: [],
  current: null,     // match summary being played
  player: null,
  stage: new Stage($('stage')),
  playing: true,
  speed: 1,
  acc: 0,
  last: 0,
  endHold: 0,        // ms remaining before auto-advance after a match ends
  holdBanner: 0,
};

// ------------------------------------------------------------------ data

// ?replay=<示例 id>（首页回放方框、大厅预览卡点进来）：第一次进页面时先放那一场，用过就清掉
// ?local=1（/maze/play/ 自由对战跑完跳进来）：从 IndexedDB 读最新一场本地回放直接开播
let wantReplay = new URLSearchParams(location.search).get('replay');
let wantLocal = new URLSearchParams(location.search).get('local') === '1';

async function refresh({ keepPlaying = true } = {}) {
  // 若带 ?local=1 进来，先从 IndexedDB 取本地回放并同步模式
  if (wantLocal) {
    const local = await loadLocalMazeReplay().catch(() => null);
    if (local && local.replay && local.match) {
      app.localData = { match: { ...local.match, isLocal: true, playable: true, modeLabel: '本地演武' }, replay: local.replay };
      if (local.match.mode === 'duel' || local.match.mode === 'ffa') {
        app.mode = local.match.mode;
        for (const x of document.querySelectorAll('.mode-seg button')) x.setAttribute('aria-pressed', String(x.dataset.mode === app.mode));
      }
    }
  }
  // 榜单读实时接口；对局列表只放这个模式的示例对局（文件都很小，一次取齐拿到比分和每回合结果）
  const mode = app.mode === 'ffa' ? 'maze-ffa' : 'maze-duel';
  const [st, list] = await Promise.all([api(`/api/maze/${app.mode}/state`), listShowcase('maze', [mode])]);
  app.state = st;
  const showcaseMatches = await Promise.all(list.map((e) => loadShowcase(e).then((d) => ({ ...d.match, modeLabel: e.modeLabel, playable: true }))));
  app.matches = (app.localData && app.localData.match.mode === app.mode)
    ? [app.localData.match, ...showcaseMatches]
    : showcaseMatches;
  app.roster = st.roster || [];
  renderTiles();
  renderRanking();
  renderMatches();
  renderRoster();
  renderSeatPick();
  if (!keepPlaying || !app.current || app.current.mode !== app.mode) {
    if (wantLocal && app.localData && app.localData.match.mode === app.mode) {
      wantLocal = false;
      wantReplay = null;
      startPlayback(app.localData);
    } else {
      wantLocal = false;
      const want = wantReplay && app.matches.find((m) => m.id === wantReplay && m.playable);
      wantReplay = null;
      const first = want || playlist()[0]; // 没指定就先放最好看的一局
      if (first) playMatch(first.id); else showEmpty(true);
    }
  }
  // seeding still running on a fresh server: poll until it settles
  if (st.queue && st.queue.pending > 0) setTimeout(() => refresh({ keepPlaying: true }), 8000);
}

function renderTiles() {
  const t = app.state.totals;
  $('t-matches').textContent = t.matches;
  $('t-rounds').textContent = t.rounds;
  $('t-kills').textContent = t.kills;
  $('t-bots').textContent = app.state.standings.length;
  $('rules-version').textContent = app.state.rulesVersion;
}

function sparkline(hist) {
  if (!hist || hist.length < 2) return '';
  const lo = Math.min(...hist), hi = Math.max(...hist), span = Math.max(8, hi - lo);
  const pts = hist.map((v, i) => `${(i / (hist.length - 1)) * 96},${24 - ((v - lo) / span) * 20}`).join(' ');
  const up = hist[hist.length - 1] >= hist[0];
  return `<svg class="spark" viewBox="0 -1 96 27" aria-hidden="true"><polyline points="${pts}" fill="none" stroke="${up ? 'var(--green)' : 'var(--accent)'}" stroke-width="1.6" stroke-linejoin="round"/></svg>`;
}

/**
 * 一局好不好看：互相击杀多、靠反弹打中的多、比分咬得紧就好看；
 * 一方一直自爆（弱 bot 送分）就难看。只用来排播放顺序，不影响榜单。
 */
export function excitement(m) {
  const f = m.seats.map((s) => s.fight || { kills: 0, bounceKills: 0, selfKills: 0 });
  const kills = f.reduce((a, x) => a + x.kills, 0);
  const bounce = f.reduce((a, x) => a + x.bounceKills, 0);
  const self = f.reduce((a, x) => a + x.selfKills, 0);
  const sorted = [...m.scores].sort((a, b) => b - a);
  const close = 1 - (sorted[0] - (sorted[1] || 0)) / Math.max(1, m.roundResults.length);
  const names = new Set(m.seats.map((s) => s.bot));
  return kills + 2 * bounce - 0.8 * self + 5 * close + (names.size > 1 ? 1 : -3);
}
// 示例对局按清单顺序轮播
function playlist() {
  return app.matches.filter((m) => m.playable);
}

function botMeta(id) { return app.roster.find((b) => b.id === id) || { name: id, title: '', tier: '' }; }

function renderRanking() {
  const duel = app.mode === 'duel';
  $('rank-title').textContent = duel ? '1v1 榜单' : '四人乱斗榜单';
  $('rank-aside').textContent = duel
    ? 'Elo（K=24，起始 1500，按时间顺序结算）· 胜率按整场，回合胜率按回合'
    : '每局按比分排名次，第 1–4 名记 3/2/1/0 分，取平均 · 同一 bot 可同时坐多席';
  const styleHead = '<th title="击杀里靠撞墙反弹打中的比例 · 阵亡里被自己子弹打死的比例 · 平均每局击杀">打法</th>';
  $('rank-head').innerHTML = duel
    ? `<tr><th>#</th><th>选手</th><th>Elo</th><th>走势</th><th>胜 / 平 / 负</th><th>胜率</th>${styleHead}<th>平均耗时</th></tr>`
    : `<tr><th>#</th><th>选手</th><th>平均积分</th><th>头名</th><th>席次</th><th>积分率</th>${styleHead}<th>平均耗时</th></tr>`;
  const rows = app.state.standings;
  if (!rows.length) {
    $('rank-body').innerHTML = `<tr><td class="empty-cell" colspan="8">${app.state.queue.pending ? '种子对局正在后台计算…' : '还没有对局，去「现场开打」打一局。'}</td></tr>`;
    return;
  }
  $('rank-body').innerHTML = rows.map((r, i) => {
    const m = botMeta(r.id);
    const who = `<td class="who"><b>${esc(r.name)}<span class="tier">${esc(m.tier || '')}</span></b><small>${esc(m.title || '')}</small></td>`;
    const style = styleCell(r);
    if (duel) {
      return `<tr><td class="pos">${i + 1}</td>${who}<td class="big num">${r.rating}</td><td>${sparkline(r.history)}</td>
        <td class="wdl num"><b>${r.wins}</b> / ${r.draws} / ${r.losses}</td>
        <td><div class="bar"><span><i style="width:${r.winRate * 100}%"></i></span><em>${pct(r.winRate)}</em></div><small class="sub">回合 ${pct(r.roundRate)}</small></td>
        ${style}<td class="num">${r.avgMs.toFixed(3)} ms</td></tr>`;
    }
    return `<tr><td class="pos">${i + 1}</td>${who}<td class="big num">${r.avgPoints.toFixed(2)}</td><td class="num">${r.firsts}</td><td class="num">${r.played}</td>
      <td><div class="bar"><span><i style="width:${(r.avgPoints / 3) * 100}%"></i></span><em>${pct(r.avgPoints / 3)}</em></div><small class="sub">回合 ${pct(r.roundRate)}</small></td>
      ${style}<td class="num">${r.avgMs.toFixed(3)} ms</td></tr>`;
  }).join('');
}

/** 打法指纹：赢法比胜率更能看出算法差别（算反弹的、冲脸的、乱打自爆的）。 */
function styleCell(r) {
  if (r.bounceShare === undefined) return '<td class="style-cell">—</td>';
  const p0 = (x) => `${Math.round(x * 100)}%`;
  const few = r.killsPerMatch * r.played < 5; // 击杀太少，比例没有意义
  return `<td class="style-cell"><div class="style">
    <span class="st-bounce" title="击杀里靠撞墙反弹打中的比例"><i style="width:${few ? 0 : r.bounceShare * 100}%"></i><em>反弹击杀 <b>${few ? '—' : p0(r.bounceShare)}</b></em></span>
    <span class="st-self${r.selfShare > 0.4 ? ' warn' : ''}" title="阵亡里被自己子弹打死的比例"><i style="width:${r.selfShare * 100}%"></i><em>自爆 <b>${p0(r.selfShare)}</b></em></span>
  </div><small class="sub">每局击杀 ${r.killsPerMatch.toFixed(1)}</small></td>`;
}

function renderMatches() {
  const grid = $('match-grid');
  if (!app.matches.length) { grid.innerHTML = '<div class="empty">示例对局暂时读不出来。</div>'; return; }
  grid.innerHTML = app.matches.slice(0, 24).map((m) => {
    const rows = (m.seats || []).map((s, i) => `<div class="mc-row${m.winner === i ? ' win' : ''}"><i style="background:${SEAT_COLORS[i]}"></i><span>${esc(s.name)}</span><b>${m.scores[i]}</b></div>`).join('');
    const rr = Array.isArray(m.roundResults) ? m.roundResults : [];
    const timeouts = rr.filter((r) => r.reason === 'timeout').length;
    const roundCount = rr.length || (m.scores ? m.scores.reduce((a, b) => a + b, 0) : 0);
    return `<button type="button" class="mcard${app.current && app.current.id === m.id ? ' playing' : ''}" data-id="${m.id}" ${m.playable ? '' : 'disabled title="回放已回收"'}>
      <div class="mc-top"><span>${m.isLocal ? '本地演武' : `示例 · ${esc(m.modeLabel || '')}`}</span><span class="num">#${esc(String(m.seed))}</span></div>
      ${rows}
      <div class="mc-foot"><span>${roundCount} 回合</span>${cardKills(m)}<span>${(m.ticks / TPS).toFixed(0)} 秒</span>${timeouts ? `<span>${timeouts} 超时</span>` : ''}</div>
    </button>`;
  }).join('');
  for (const b of grid.querySelectorAll('.mcard')) b.addEventListener('click', () => { playMatch(b.dataset.id); $('stage-wrap').scrollIntoView({ behavior: 'smooth', block: 'center' }); });
}

function cardKills(m) {
  if (!m.seats.every((s) => s.fight)) return `<span>${m.kills} 击杀</span>`;
  const k = m.seats.reduce((a, s) => a + s.fight.kills, 0), b = m.seats.reduce((a, s) => a + s.fight.bounceKills, 0), sk = m.seats.reduce((a, s) => a + s.fight.selfKills, 0);
  return `<span>${k} 击杀${b ? ` · <b class="gold">⟲${b}</b>` : ''}</span>${sk ? `<span>${sk} 自爆</span>` : ''}`;
}

function renderRoster() {
  $('roster-list').innerHTML = app.roster.map((b) => `<div class="rcard">
      <div class="rcard-top"><b>${esc(b.name)} <small>${esc(b.title)}</small></b><span class="tier">${esc(b.tier)}</span></div>
      <p>${esc(b.style)}</p>
      <div class="rcard-foot"><span>sha ${esc(b.sha256)}</span><button type="button" class="btn ghost sm" data-src="${b.id}">看源码</button></div>
    </div>`).join('');
  for (const btn of document.querySelectorAll('[data-src]')) btn.addEventListener('click', () => showSource(btn.dataset.src));
}

function renderSeatPick() {
  const n = app.mode === 'duel' ? 2 : 4;
  const prev = [...document.querySelectorAll('#seat-pick select')].map((s) => s.value);
  const defaults = ['ricochet', 'hunter', 'random', 'ricochet'];
  $('seat-pick').innerHTML = Array.from({ length: n }, (_, i) => `<label style="--seat:${SEAT_COLORS[i]}">席位 ${i + 1}
      <select>${app.roster.map((b) => `<option value="${b.id}"${(prev[i] || defaults[i]) === b.id ? ' selected' : ''}>${esc(b.name)} · ${esc(b.title)}</option>`).join('')}</select></label>`).join('');
}

async function showSource(id) {
  const d = await api(`/api/maze/bot-source?id=${encodeURIComponent(id)}`);
  $('sd-title').textContent = `${d.name}.mjs`;
  $('sd-kicker').textContent = `SHA-256 ${d.sha256.slice(0, 24)}…`;
  $('sd-code').textContent = d.source;
  $('source-dialog').showModal();
}
$('sd-close').addEventListener('click', () => $('source-dialog').close());

// ------------------------------------------------------------------ theater

function showEmpty(on) { $('stage-empty').hidden = !on; }

function startPlayback(data) {
  if (!data || !data.replay) { flashStatus('回放不可用'); return; }
  showEmpty(false);
  const player = new ReplayPlayer(data.replay);
  app.player = player;
  app.current = data.match;
  app.stage.setNames(data.match.seats.map((s) => s.name));
  app.stage.reset(player.state);
  app.acc = 0; app.endHold = 0; app.playing = true;
  $('feed').innerHTML = '';
  setPlayButton();
  renderMatchPanel();
  renderScrubber();
  renderHud(true);
  banner(data.match.isLocal ? 'LOCAL · ROUND 1' : 'ROUND 1', `${data.match.seats.map((s) => s.name).join('  vs  ')}`, 1600);
  for (const c of document.querySelectorAll('.mcard')) c.classList.toggle('playing', c.dataset.id === data.match.id);
}

async function playMatch(id) {
  if (app.localData && app.localData.match.id === id) {
    startPlayback(app.localData);
    return;
  }
  let data;
  try { data = await loadShowcase(id); } catch (e) { flashStatus(e.message); return; }
  if (!data.replay) { flashStatus(data.error || '回放不可用'); return; }
  startPlayback(data);
}

function renderMatchPanel() {
  const m = app.current, p = app.player;
  $('mp-title').textContent = m.seats.map((s) => s.name).join(' vs ');
  const res = m.winner === null ? '平局' : `${m.seats[m.winner].name} 胜`;
  $('mp-meta').textContent = `${m.isLocal ? '本地演武 · ' : ''}${m.scores.join(' : ')} · ${res} · 种子 ${m.seed} · ${(m.ticks / TPS).toFixed(0)} 秒`;
  const v = $('verify');
  v.hidden = false;
  v.classList.toggle('bad', !p.timeline.verified);
  v.textContent = p.timeline.verified ? '✓ 哈希校验通过' : `✗ ${p.timeline.reason}`;
  v.title = p.timeline.verified ? '浏览器重算的每个检查点和终局哈希都与服务器一致' : '';
  // 本局打法：谁靠反弹、谁在自爆，一眼看出来
  const f = m.seats.map(() => ({ k: 0, b: 0, s: 0 }));
  for (const k of p.timeline.kills) {
    if (k.killer === k.victim) f[k.victim].s++;
    else { f[k.killer].k++; if (k.weapon === 'bullet' && k.bounces > 0) f[k.killer].b++; }
  }
  $('mp-fight').innerHTML = m.seats.map((s, i) => `<li style="--seat:${SEAT_COLORS[i]}"><i></i><b>${esc(s.name)}</b>
    <span>击杀 <em>${f[i].k}</em></span><span>反弹 <em>${f[i].b}</em></span><span${f[i].s ? ' class="warn"' : ''}>自爆 <em>${f[i].s}</em></span></li>`).join('');
  $('mp-rounds').innerHTML = p.timeline.rounds.map((r, i) => {
    const col = r.winner === null ? 'var(--line-strong)' : SEAT_COLORS[r.winner];
    const tip = r.winner === null ? (r.reason === 'timeout' ? '超时平局' : '同归于尽') : `${m.seats[r.winner].name} 胜`;
    return `<li data-i="${i}"><button type="button" title="第 ${r.round} 回合 · ${tip}"><i style="background:${col}"></i>R${r.round}</button></li>`;
  }).join('');
  for (const li of $('mp-rounds').querySelectorAll('li')) li.querySelector('button').addEventListener('click', () => jump(p.timeline.rounds[+li.dataset.i].start));
}

function renderScrubber() {
  const p = app.player, total = p.total;
  $('seek').max = total;
  $('scrub-rounds').innerHTML = p.timeline.rounds.map((r) => `<span class="${r.winner === null ? '' : 'w' + r.winner}" style="flex:${Math.max(1, r.end - r.start)}"></span>`).join('');
  $('scrub-kills').innerHTML = p.timeline.kills.map((k) => `<i style="left:${(k.tick / total) * 100}%;background:${SEAT_COLORS[k.killer]}" title="${esc(app.current.seats[k.killer].name)} → ${esc(app.current.seats[k.victim].name)}"></i>`).join('');
}

function renderHud(force = false) {
  const st = app.player.state, m = app.current;
  const html = st.tanks.map((t, i) => {
    const w = t.weapon || (t.burst > 0 ? 'gatling' : t.shellId ? 'frag' : null);
    const pips = Array.from({ length: Math.min(st.config.rounds, 9) }, (_, k) => `<i class="${k < st.scores[i] ? 'on' : ''}"></i>`).join('');
    return `<div class="hud-seat${t.alive ? '' : ' dead'}" style="--seat:${SEAT_COLORS[i]}"><span class="sw"></span>
      <div><b>${esc(m.seats[i].name)}</b><small>${pips}</small></div>
      <span class="wp" style="color:${w ? WEAPON_INFO[w].color : 'transparent'}">${w ? WEAPON_INFO[w].glyph : '·'}</span>
      <span class="score">${st.scores[i]}</span></div>`;
  }).join('');
  if (force || html !== app.hudCache) { $('hud-top').innerHTML = html; app.hudCache = html; }
}

let bannerTimer = 0;
function banner(kicker, text, ms) {
  $('banner-kicker').textContent = kicker;
  $('banner-text').textContent = text;
  const b = $('banner');
  b.hidden = true; void b.offsetWidth; b.hidden = false;
  clearTimeout(bannerTimer);
  bannerTimer = setTimeout(() => { b.hidden = true; }, ms);
}

function feed(e, tick) {
  const m = app.current;
  const li = document.createElement('li');
  const k = m.seats[e.killer].name, v = m.seats[e.victim].name;
  const nb = (e.weapon === 'bullet' || e.weapon === 'laser') ? e.bounces || 0 : 0;
  const badge = nb ? `<span class="bn" title="撞墙反弹 ${nb} 次后命中">⟲${nb}</span>` : '';
  li.innerHTML = e.killer === e.victim
    ? `<b style="color:${SEAT_COLORS[e.victim]}">${esc(v)}</b><span class="w">被自己的${WEAPON_NAME[e.weapon] || e.weapon}击中</span>${badge}`
    : `<b style="color:${SEAT_COLORS[e.killer]}">${esc(k)}</b><span class="w">${WEAPON_NAME[e.weapon] || e.weapon}${badge} ▸</span><b style="color:${SEAT_COLORS[e.victim]}">${esc(v)}</b>`;
  if (nb >= 2 && e.killer !== e.victim) li.classList.add('hot');
  li.addEventListener('click', () => jump(Math.max(0, tick - TPS * 2)));
  const list = $('feed');
  list.prepend(li);
  [...list.children].forEach((c, i) => { c.classList.toggle('old', i > 0); if (i > 4) c.remove(); });
}

function onEvents(evs) {
  const m = app.current, st = app.player.state;
  for (const e of evs) {
    if (e.type === 'kill') feed(e, st.tick);
    else if (e.type === 'roundEnd') {
      const txt = e.winner === null ? (e.reason === 'timeout' ? '超时 · 平局' : '同归于尽') : `${m.seats[e.winner].name} 拿下`;
      banner(`ROUND ${e.round} · ${e.scores.join(' : ')}`, txt, 1500);
      app.holdBanner = 650; // brief slow-mo pause between rounds
    } else if (e.type === 'roundStart') {
      $('feed').innerHTML = '';
      setTimeout(() => banner(`ROUND ${e.round}`, '开始', 900), 700);
    } else if (e.type === 'matchEnd') {
      const txt = e.winner === null ? '比赛平局' : `${m.seats[e.winner].name} 获胜`;
      setTimeout(() => banner(`FINAL · ${e.scores.join(' : ')}`, txt, 4200), 900);
      app.endHold = 6500;
    }
  }
  if (evs.length) renderHud();
}

function jump(tick) {
  const p = app.player;
  if (!p) return;
  p.seek(tick);
  app.stage.reset(p.state);
  app.acc = 0; app.endHold = 0;
  $('feed').innerHTML = '';
  renderHud(true);
}

function updateClock() {
  const p = app.player, st = p.state;
  $('clock').textContent = `R${st.round} · ${(st.roundTick / TPS).toFixed(1)}s`;
  $('seek').value = p.tick;
  $('scrub-fill').style.width = `${(p.tick / p.total) * 100}%`;
  const cur = p.roundAt(p.tick);
  for (const li of $('mp-rounds').children) li.classList.toggle('current', +li.dataset.i === cur.round - 1);
}

function frame(t) {
  const dt = Math.min(0.1, (t - (app.last || t)) / 1000);
  app.last = t;
  const p = app.player;
  if (p) {
    if (app.playing && !p.done) {
      if (app.holdBanner > 0) app.holdBanner -= dt * 1000;
      else app.acc += dt * TPS * app.speed;
      let n = 0;
      while (app.acc >= 1 && !p.done && n < 40) {
        app.stage.snapshot(p.state);
        const evs = p.advance();
        app.stage.onTick(p.state, evs, { fx: app.speed <= 4 });
        onEvents(evs);
        app.acc -= 1; n++;
        if (app.holdBanner > 0) { app.acc = 0; break; }
      }
      updateClock();
    } else if (p.done && app.endHold > 0 && app.playing) {
      app.endHold -= dt * 1000;
      if (app.endHold <= 0) nextMatch();
    }
    // effects run at playback speed (slow-mo looks like bullet time) and freeze when paused
    const fxDt = app.playing ? dt * Math.min(2, Math.max(0.25, app.speed)) : 0;
    app.stage.draw(p.state, p.done ? 1 : Math.min(1, app.acc), fxDt);
  }
  requestAnimationFrame(frame);
}

function nextMatch() {
  const list = playlist();
  if (!list.length) return;
  const i = list.findIndex((m) => app.current && m.id === app.current.id);
  playMatch(list[(i + 1) % list.length].id);
}

function setPlayButton() {
  const b = $('play');
  b.textContent = app.playing ? '❚❚' : '▶';
  b.setAttribute('aria-label', app.playing ? '暂停' : '播放');
}

// ------------------------------------------------------------------ controls

$('play').addEventListener('click', () => {
  if (app.player && app.player.done) { jump(0); app.playing = true; } else app.playing = !app.playing;
  setPlayButton();
});
$('next').addEventListener('click', nextMatch);
$('full').addEventListener('click', () => {
  const w = $('stage-wrap');
  if (document.fullscreenElement) document.exitFullscreen(); else w.requestFullscreen?.();
});
$('seek').addEventListener('input', (e) => jump(Number(e.target.value)));
for (const b of document.querySelectorAll('.speed-seg button')) {
  b.addEventListener('click', () => setSpeed(Number(b.dataset.speed)));
}
function setSpeed(s) {
  app.speed = s;
  for (const b of document.querySelectorAll('.speed-seg button')) b.setAttribute('aria-pressed', String(Number(b.dataset.speed) === s));
}
addEventListener('keydown', (e) => {
  if (e.target.closest('input, select, textarea, dialog')) return;
  if (e.code === 'Space') { e.preventDefault(); $('play').click(); }
  else if (e.code === 'ArrowRight') jump((app.player?.tick || 0) + TPS * 3);
  else if (e.code === 'ArrowLeft') jump((app.player?.tick || 0) - TPS * 3);
  else if (e.key === ']') setSpeed(Math.min(4, app.speed * 2));
  else if (e.key === '[') setSpeed(Math.max(0.5, app.speed / 2));
  else if (e.key === 'n' || e.key === 'N') nextMatch();
});

for (const b of document.querySelectorAll('.mode-seg button')) {
  b.addEventListener('click', () => {
    if (app.mode === b.dataset.mode) return;
    app.mode = b.dataset.mode;
    for (const x of document.querySelectorAll('.mode-seg button')) x.setAttribute('aria-pressed', String(x === b));
    history.replaceState(null, '', app.mode === 'ffa' ? '?mode=ffa' : '?mode=duel');
    app.current = null;
    refresh({ keepPlaying: false });
  });
}

function flashStatus(msg) {
  if ($('run').hidden) { $('mp-meta').textContent = msg; return; }
  const s = $('run-status');
  s.classList.remove('busy');
  s.textContent = msg;
}

$('run-go').addEventListener('click', async () => {
  const bots = [...document.querySelectorAll('#seat-pick select')].map((s) => s.value);
  const seed = $('run-seed').value.trim();
  const count = Number($('run-count').value);
  const btn = $('run-go'), s = $('run-status');
  btn.disabled = true;
  s.classList.add('busy');
  s.textContent = `正在计算 ${count} 场…`;
  const t0 = performance.now();
  try {
    const body = { bots, count };
    if (seed && count === 1) body.seed = /^-?\d+$/.test(seed) ? Number(seed) : seed;
    const r = await api(`/api/maze/${app.mode}/match`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const secs = ((performance.now() - t0) / 1000).toFixed(1);
    const m = r.matches[0];
    flashStatus(`完成 ${r.matches.length} 场（${secs} 秒）。${count === 1 ? `比分 ${m.scores.join(' : ')}，正在播放。` : '已计入榜单，正在播放第一场。'}`);
    await refresh({ keepPlaying: true });
    playMatch(m.id);
    $('stage-wrap').scrollIntoView({ behavior: 'smooth', block: 'center' });
  } catch (e) {
    flashStatus(`失败：${e.message}`);
  } finally {
    btn.disabled = false;
  }
});

// ------------------------------------------------------------------ boot

/** Debug: advance n ticks exactly like the frame loop (works while paused). */
function stepTicks(n) {
  const p = app.player;
  for (let i = 0; i < n && !p.done; i++) {
    app.stage.snapshot(p.state);
    const evs = p.advance();
    app.stage.onTick(p.state, evs);
    onEvents(evs);
  }
  updateClock();
}
/** Debug: run the effect clock for ms while paused. */
function fx(ms) { for (let t = 0; t < ms; t += 16) app.stage.draw(app.player.state, 1, 0.016); }
window.__maze = { app, jump, playMatch, stepTicks, fx }; // 调试 / 自动化用

for (const x of document.querySelectorAll('.mode-seg button')) x.setAttribute('aria-pressed', String(x.dataset.mode === app.mode));
refresh({ keepPlaying: false }).catch((e) => {
  showEmpty(true);
  $('rank-body').innerHTML = `<tr><td class="empty-cell" colspan="8">读取失败：${esc(e.message)}</td></tr>`;
});
requestAnimationFrame(frame);
