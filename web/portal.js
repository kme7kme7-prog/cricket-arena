/* 平台入口：三个游戏，各自的真实数字，外加一块实时回放的迷宫坦克舞台。
 *
 * 数字全部来自 /api/games，拿不到就显示「—」，不编造。
 * 舞台播放的是 /api/maze/replay 的真实回放，用同一份引擎在浏览器里重算。
 */

const el = (id) => document.getElementById(id);
const text = (id, v) => { const n = el(id); if (n) n.textContent = v; };

async function getJson(url) {
  const r = await fetch(url, { headers: { accept: 'application/json' } });
  if (!r.ok) throw new Error(`${url} → ${r.status}`);
  return r.json();
}

// ------------------------------------------------------------- card art

function paintGrid(node, rows) {
  if (!node) return;
  const g = document.createElement('div');
  g.className = 'grid';
  g.innerHTML = rows.join('').split('').map((ch) => `<i class="${ch === '.' ? '' : ch}"></i>`).join('');
  node.appendChild(g);
}

// 将军棋：两块领地、山（w）、城（c）、主城（A/B）
const GENERALS_ART = [
  'AAaaaa.....',
  'aaaaa..w...',
  '.aaaa.w..c.',
  '..aa...w...',
  '.w..c....w.',
  '..w...c....',
  '....c..bb..',
  '.c...w.bbb.',
  '...w..bbbbb',
  '.....bbbbBB',
];
// 坦克大战：四辆车、砖墙、补给、收缩的安全区边缘
const TANKS_ART = [
  'zzzzzzzzzzz',
  'zt1..w..t2z',
  'z.ww...ww.z',
  'z.w..s..w.z',
  'z...www...z',
  'z.s.w.w.s.z',
  'z...www...z',
  'z.w..s..w.z',
  'z.ww...ww.z',
  'zt3..w..t4z',
];
function expand(rows) {
  // 't1' style two-char tokens → single class tokens; keep simple by mapping
  return rows.map((r) => r.replace(/t([1-4])/g, (_, n) => '\u0000' + n));
}
function paintTanks(node) {
  if (!node) return;
  const g = document.createElement('div');
  g.className = 'grid';
  const cells = [];
  for (const row of expand(TANKS_ART)) {
    for (let i = 0; i < row.length; i++) {
      const ch = row[i];
      if (ch === '\u0000') { cells.push(`<i class="t${row[++i]}"></i>`); continue; }
      cells.push(`<i class="${ch === '.' ? '' : ch}"></i>`);
    }
  }
  g.innerHTML = cells.join('');
  node.appendChild(g);
}

// ------------------------------------------------------------- numbers

async function loadNumbers() {
  try {
    const data = await getJson('/api/games');
    const games = Array.isArray(data.games) ? data.games : [];
    for (const g of games) {
      text(`${g.id}-entrants`, String(g.entrants ?? '—'));
      text(`${g.id}-matches`, String(g.matches ?? '—'));
      if (g.available === false) {
        const card = el(`card-${g.id}`);
        if (card) { card.classList.add('pending'); const e = card.querySelector('.gc-enter'); if (e) e.textContent = '尚未接入'; }
      }
    }
    text('s-games', String(games.length));
    text('s-matches', String(data.totalMatches ?? 0));
    text('s-entrants', String(data.totalEntrants ?? 0));
    text('status', `已记录 ${data.totalMatches ?? 0} 场对局 · ${data.totalEntrants ?? 0} 份作品`);
    // 种子对局可能还在后台算，过一会儿再刷新一次数字
    if (!data.totalMatches) setTimeout(loadNumbers, 4000);
  } catch (error) {
    text('status', `本地服务没有响应（${error.message}）。先运行 node tools/arena.cjs。`);
  }
}

// ------------------------------------------------------------- hero stage

async function heroStage() {
  let Stage, ReplayPlayer, RULES;
  try {
    ({ Stage } = await import('/maze/stage.js'));
    ({ ReplayPlayer } = await import('/maze/player.js'));
    ({ RULES } = await import('/maze-engine/engine/engine.js'));
  } catch { return; }

  const stage = new Stage(el('hero-canvas'), { labels: true, top: 44, pad: 14 });
  let player = null, match = null, acc = 0, last = 0, hold = 0;
  let list = [];

  async function next() {
    try {
      if (!list.length) list = ((await getJson('/api/maze/duel/matches?limit=12')).matches || []).filter((m) => m.playable);
      if (!list.length) { setTimeout(next, 3000); return; }
      // 首页要好看：互相击杀、反弹击杀、比分接近的排前面，一方一直自爆的排后面
      const fun = (m) => {
        const f = m.seats.map((s) => s.fight || { kills: 0, bounceKills: 0, selfKills: 0 });
        const sum = (k) => f.reduce((a, x) => a + x[k], 0);
        const sc = [...m.scores].sort((a, b) => b - a);
        return sum('kills') + 2 * sum('bounceKills') - 0.8 * sum('selfKills') + 5 * (1 - (sc[0] - sc[1]) / Math.max(1, m.roundResults.length));
      };
      list.sort((a, b) => fun(b) - fun(a));
      const pick = list.shift();
      const data = await getJson(`/api/maze/replay?id=${encodeURIComponent(pick.id)}`);
      player = new ReplayPlayer(data.replay);
      match = data.match;
      stage.setNames(match.seats.map((s) => s.name));
      stage.reset(player.state);
      acc = 0; hold = 0;
      text('hero-title', match.seats.map((s) => s.name).join(' vs '));
    } catch { setTimeout(next, 4000); }
  }

  function frame(t) {
    const dt = Math.min(0.1, (t - (last || t)) / 1000);
    last = t;
    if (player) {
      if (!player.done) {
        acc += dt * RULES.tps * 1.25;
        while (acc >= 1 && !player.done) {
          stage.snapshot(player.state);
          stage.onTick(player.state, player.advance());
          acc -= 1;
        }
        const st = player.state;
        text('hero-score', `第 ${st.round} 回合 · ${st.scores.join(' : ')}`);
      } else if ((hold += dt) > 2.5) { player = null; next(); }
      if (player) stage.draw(player.state, Math.min(1, acc), dt);
    }
    requestAnimationFrame(frame);
  }
  await next();
  requestAnimationFrame(frame);

  // 迷宫卡片的缩略图：同一局的地图，静态画一帧
  const thumb = el('art-maze');
  if (thumb && player) {
    const s2 = new Stage(thumb, { labels: false, top: 10, pad: 10 });
    const st0 = JSON.parse(JSON.stringify(player.state)); // frozen copy: the hero keeps playing
    s2.reset(st0);
    s2.draw(st0, 1, 0);
    new ResizeObserver(() => s2.draw(st0, 1, 0)).observe(thumb);
  }
}

paintGrid(el('art-generals'), GENERALS_ART);
paintTanks(el('art-tanks'));
loadNumbers();
heroStage();
