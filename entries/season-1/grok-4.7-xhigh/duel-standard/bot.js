// 双人将军棋：开局铺地，50 回合后把最大堆集结去拿城，看见主将再沿低耗路径收割。守将优先于一切进攻。
const DIRS = [[-1, 0], [1, 0], [0, -1], [0, 1]];
let M = null;

function reset() { M = null; }

function act(v) {
  const H = v.armies.length;
  const W = v.armies[0].length;
  const turn = v.timestep | 0;
  if (!M || turn < M.turn) M = {turn: -1, eg: null, last: null};
  M.turn = turn;
  const me = v.player | 0;
  const A = v.armies;
  const own = v.owned_cells;
  const opp = v.opponent_cells;
  const neu = v.neutral_cells;
  const mtn = v.mountains;
  const fog = v.fog_cells;
  const sfog = v.structures_in_fog;
  const castle = v.castles;
  const gen = v.generals;
  const vis = v.visible_cells;
  const INF = 1000000000;

  let gr = -1;
  let gc = -1;
  let maxA = 1;
  let maxR = -1;
  let maxC = -1;
  let ownCities = 0;
  const enemies = [];
  const cities = [];
  for (let r = 0; r < H; r++) {
    for (let c = 0; c < W; c++) {
      if (own[r][c] && gen[r][c]) { gr = r; gc = c; }
      if (own[r][c] && castle[r][c]) ownCities++;
      const a = A[r][c] | 0;
      if (own[r][c] && a > maxA) { maxA = a; maxR = r; maxC = c; }
      if (opp[r][c]) {
        enemies.push([r, c, a]);
        if (gen[r][c]) M.eg = {r, c, a, t: turn};
      }
      if (castle[r][c] && !own[r][c] && (vis[r][c] || neu[r][c] || opp[r][c])) cities.push([r, c, a, neu[r][c] ? 1 : 0]);
    }
  }
  if (gr < 0) return [1, 0, 0, 0, 0];
  if (M.eg) {
    const er = M.eg.r;
    const ec = M.eg.c;
    if (er < 0 || er >= H || ec < 0 || ec >= W || own[er][ec] || mtn[er][ec] || (vis[er][ec] && !gen[er][ec])) M.eg = null;
    else if (vis[er][ec] && gen[er][ec]) M.eg = {r: er, c: ec, a: A[er][ec] | 0, t: turn};
  }

  function inb(r, c) { return r >= 0 && c >= 0 && r < H && c < W; }
  function manh(r, c, rr, cc) { return Math.abs(r - rr) + Math.abs(c - cc); }
  function sendOf(a) { return a > 1 ? a - 1 : 0; }
  function moved(a, split) { return split ? (a / 2 | 0) : a - 1; }

  function egEst() {
    if (!M.eg) return 0;
    if (vis[M.eg.r][M.eg.c]) return A[M.eg.r][M.eg.c] | 0;
    return M.eg.a + ((turn - M.eg.t) >> 1);
  }

  function reserve() {
    let g = 1;
    for (let i = 0; i < enemies.length; i++) {
      const d = manh(enemies[i][0], enemies[i][1], gr, gc);
      const ea = enemies[i][2];
      if (d <= 3) g = Math.max(g, ea);
      else if (d <= 6 && ea >= 10) g = Math.max(g, ea >> 1);
    }
    return g;
  }
  function genLeaveOk(m) {
    if (m.r !== gr || m.c !== gc) return true;
    let threatNeed = 1;
    for (let d = 0; d < 4; d++) {
      const nr = gr + DIRS[d][0];
      const nc = gc + DIRS[d][1];
      if (!inb(nr, nc) || !opp[nr][nc]) continue;
      if (nr === m.nr && nc === m.nc && m.tm > (A[nr][nc] | 0)) continue;
      threatNeed = Math.max(threatNeed, A[nr][nc] | 0);
    }
    if (m.kind === 'king' || m.kind === 'city') return m.leave >= threatNeed;
    let need = Math.max(reserve(), threatNeed);
    for (let i = 0; i < enemies.length; i++) {
      const d = manh(enemies[i][0], enemies[i][1], gr, gc);
      if (d > 1 && d <= 6 && enemies[i][2] >= 8) need = Math.max(need, enemies[i][2] - d);
    }
    return m.leave >= need;
  }

  const moves = [];
  for (let r = 0; r < H; r++) {
    for (let c = 0; c < W; c++) {
      if (!own[r][c]) continue;
      const a = A[r][c] | 0;
      if (a <= 1) continue;
      for (let dir = 0; dir < 4; dir++) {
        const nr = r + DIRS[dir][0];
        const nc = c + DIRS[dir][1];
        if (!inb(nr, nc) || mtn[nr][nc] || sfog[nr][nc]) continue;
        for (let split = 0; split < 2; split++) {
          const tm = moved(a, split);
          if (tm <= 0) continue;
          const leave = a - tm;
          let kind = '';
          let res = 0;
          let da = 0;
          if (own[nr][nc]) {
            kind = 'own';
            da = A[nr][nc] | 0;
            res = da + tm;
          } else if (M.eg && nr === M.eg.r && nc === M.eg.c) {
            da = vis[nr][nc] ? (A[nr][nc] | 0) : egEst();
            if (tm <= da) continue;
            kind = 'king';
            res = tm - da;
          } else if (fog[nr][nc]) {
            kind = 'fog';
            res = tm;
            let threat = 0;
            for (let k = 0; k < 4; k++) {
              const rr = nr + DIRS[k][0];
              const cc = nc + DIRS[k][1];
              if (!inb(rr, cc) || (rr === r && cc === c) || !opp[rr][cc]) continue;
              threat = Math.max(threat, A[rr][cc] | 0);
            }
            if (threat && res < threat) continue;
            if (turn >= 24) {
              let close = false;
              for (let i = 0; i < enemies.length; i++) {
                if (Math.max(Math.abs(enemies[i][0] - nr), Math.abs(enemies[i][1] - nc)) <= 1) { close = true; break; }
              }
              if (close) continue;
            }
          } else if (neu[nr][nc] || opp[nr][nc]) {
            da = A[nr][nc] | 0;
            if (tm <= da) continue;
            res = tm - da;
            if (gen[nr][nc]) kind = 'king';
            else if (castle[nr][nc]) kind = 'city';
            else if (opp[nr][nc]) kind = 'enemy';
            else kind = 'empty';
            if (kind !== 'king') {
              let threat = 0;
              for (let k = 0; k < 4; k++) {
                const rr = nr + DIRS[k][0];
                const cc = nc + DIRS[k][1];
                if (!inb(rr, cc) || (rr === r && cc === c) || !opp[rr][cc]) continue;
                threat = Math.max(threat, A[rr][cc] | 0);
              }
              if (threat && res < threat) continue;
            }
          } else continue;
          moves.push({r, c, nr, nc, dir, split, tm, res, kind, leave, a, da});
        }
      }
    }
  }

  function pack(m) {
    M.last = [m.r, m.c, m.nr, m.nc];
    return [0, m.r, m.c, m.dir, m.split];
  }

  let kill = null;
  for (let i = 0; i < moves.length; i++) {
    const m = moves[i];
    if (m.kind !== 'king' || m.split) continue;
    let worst = 0;
    let worstA = 0;
    for (let d = 0; d < 4; d++) {
      const nr = gr + DIRS[d][0];
      const nc = gc + DIRS[d][1];
      if (!inb(nr, nc) || !opp[nr][nc]) continue;
      const ea = A[nr][nc] | 0;
      if (ea > worstA) { worstA = ea; worst = sendOf(ea); }
    }
    if (worst >= (A[gr][gc] | 0)) {
      let weFirst = m.a > worstA || (m.a === worstA && ((turn & 1) === 0 ? me === 0 : me === 1));
      if (!weFirst) continue;
    }
    if (!genLeaveOk(m) && worst < (A[gr][gc] | 0)) continue;
    if (!kill || m.tm > kill.tm) kill = m;
  }
  if (kill) return pack(kill);

  const threats = [];
  for (let d = 0; d < 4; d++) {
    const nr = gr + DIRS[d][0];
    const nc = gc + DIRS[d][1];
    if (inb(nr, nc) && opp[nr][nc]) threats.push({r: nr, c: nc, a: A[nr][nc] | 0});
  }
  if (threats.length) {
    threats.sort((x, y) => y.a - x.a);
    const worst = threats[0];
    const gA = A[gr][gc] | 0;
    const send = sendOf(worst.a);
    if (gA <= send) {
      let cap = null;
      for (let i = 0; i < moves.length; i++) {
        const m = moves[i];
        if (m.nr !== worst.r || m.nc !== worst.c) continue;
        if (m.kind !== 'enemy' && m.kind !== 'king') continue;
        if (m.r === gr && m.c === gc) {
          let other = 0;
          for (let t = 1; t < threats.length; t++) other = Math.max(other, sendOf(threats[t].a));
          if (m.leave < other) continue;
        }
        if (!cap || m.a < cap.a) cap = m;
      }
      if (cap) return pack(cap);
      let bestR = null;
      for (let d = 0; d < 4; d++) {
        const nr = gr + DIRS[d][0];
        const nc = gc + DIRS[d][1];
        if (!inb(nr, nc) || !own[nr][nc]) continue;
        const a = A[nr][nc] | 0;
        if (a <= 1) continue;
        const ng = gA + a - 1;
        if (!bestR || ng > bestR.ng) bestR = {r: nr, c: nc, dir: d ^ 1, ng};
      }
      if (bestR && bestR.ng >= worst.a) return pack({r: bestR.r, c: bestR.c, nr: gr, nc: gc, dir: bestR.dir, split: 0});
      let chip = null;
      for (let d = 0; d < 4; d++) {
        const r = worst.r - DIRS[d][0];
        const c = worst.c - DIRS[d][1];
        if (!inb(r, c) || !own[r][c]) continue;
        const a = A[r][c] | 0;
        if (a <= 1) continue;
        for (let split = 0; split < 2; split++) {
          const tm = moved(a, split);
          if (tm <= 0) continue;
          const left = worst.a - tm;
          const ns = left > 1 ? left - 1 : 0;
          const leave = a - tm;
          const hold = (r === gr && c === gc) ? leave : gA;
          if (hold < ns && tm <= worst.a) continue;
          if (r === gr && c === gc) {
            let other = 0;
            for (let t = 1; t < threats.length; t++) other = Math.max(other, sendOf(threats[t].a));
            if (leave < other) continue;
          }
          if (!chip || tm > chip.tm) chip = {r, c, nr: worst.r, nc: worst.c, dir: d, split, tm};
        }
      }
      if (chip) return pack(chip);
      if (bestR) return pack({r: bestR.r, c: bestR.c, nr: gr, nc: gc, dir: bestR.dir, split: 0});
    }
  }

  if (threats.length && turn < 1200) {
    let purge = null;
    for (let i = 0; i < moves.length; i++) {
      const m = moves[i];
      if (m.kind !== 'enemy' && m.kind !== 'king') continue;
      let adj = false;
      for (let t = 0; t < threats.length; t++) if (threats[t].r === m.nr && threats[t].c === m.nc) adj = true;
      if (!adj || !genLeaveOk(m)) continue;
      if (!purge || m.da > purge.da || (m.da === purge.da && m.a < purge.a)) purge = m;
    }
    if (purge) return pack(purge);
  }

  if (turn < 1180) {
    let best = null;
    for (let i = 0; i < moves.length; i++) {
      const m = moves[i];
      if (m.kind !== 'city' || !genLeaveOk(m)) continue;
      const sc = (neu[m.nr][m.nc] ? 200 : 80) + m.res - m.da * 2 - (m.split ? 15 : 0) - (m.r === gr && m.c === gc ? 5 : 0);
      if (!best || sc > best.sc) best = {m, sc};
    }
    if (best) return pack(best.m);
  }

  function dijkstra(tr, tc, fight) {
    const dist = Array.from({length: H}, () => new Int32Array(W).fill(INF));
    dist[tr][tc] = 0;
    const heap = [{d: 0, r: tr, c: tc}];
    const up = i => {
      while (i) {
        const p = (i - 1) >> 1;
        if (heap[p].d <= heap[i].d) break;
        const t = heap[p]; heap[p] = heap[i]; heap[i] = t; i = p;
      }
    };
    const down = i => {
      for (;;) {
        let m = i;
        const l = i * 2 + 1;
        const rt = l + 1;
        if (l < heap.length && heap[l].d < heap[m].d) m = l;
        if (rt < heap.length && heap[rt].d < heap[m].d) m = rt;
        if (m === i) break;
        const t = heap[m]; heap[m] = heap[i]; heap[i] = t; i = m;
      }
    };
    while (heap.length) {
      const cur = heap[0];
      const last = heap.pop();
      if (heap.length) { heap[0] = last; down(0); }
      if (cur.d !== dist[cur.r][cur.c]) continue;
      for (let k = 0; k < 4; k++) {
        const nr = cur.r + DIRS[k][0];
        const nc = cur.c + DIRS[k][1];
        if (!inb(nr, nc) || mtn[nr][nc] || sfog[nr][nc]) continue;
        let cost = 0;
        if (own[nr][nc] || (neu[nr][nc] && !castle[nr][nc])) cost = 1;
        else if (fog[nr][nc]) cost = 5;
        else if (fight && (opp[nr][nc] || castle[nr][nc])) cost = (A[nr][nc] | 0) + 2;
        else continue;
        const nd = cur.d + cost;
        if (nd < dist[nr][nc]) {
          dist[nr][nc] = nd;
          heap.push({d: nd, r: nr, c: nc});
          up(heap.length - 1);
        }
      }
    }
    return dist;
  }

  function bfsOwn(tr, tc) {
    const dist = Array.from({length: H}, () => new Int16Array(W).fill(-1));
    const q = [[tr, tc]];
    dist[tr][tc] = 0;
    for (let qi = 0; qi < q.length; qi++) {
      const r = q[qi][0];
      const c = q[qi][1];
      for (let d = 0; d < 4; d++) {
        const nr = r + DIRS[d][0];
        const nc = c + DIRS[d][1];
        if (!inb(nr, nc) || dist[nr][nc] >= 0 || !own[nr][nc]) continue;
        dist[nr][nc] = dist[r][c] + 1;
        q.push([nr, nc]);
      }
    }
    return dist;
  }

  function heroAt(dist) {
    let hero = null;
    let off = null;
    for (let r = 0; r < H; r++) {
      for (let c = 0; c < W; c++) {
        if (!own[r][c] || (A[r][c] | 0) <= 1) continue;
        const d = dist[r][c];
        if (d >= INF) continue;
        const a = A[r][c] | 0;
        const isGen = r === gr && c === gc;
        const tile = {r, c, a, d, isGen};
        if (!hero || a > hero.a || (a === hero.a && isGen && !hero.isGen) || (a === hero.a && isGen === hero.isGen && d < hero.d)) hero = tile;
        if (!isGen && (!off || a > off.a || (a === off.a && d < off.d))) off = tile;
      }
    }
    return hero;
  }

  function feed(hero) {
    const hop = bfsOwn(hero.r, hero.c);
    let best = null;
    for (let i = 0; i < moves.length; i++) {
      const m = moves[i];
      if (m.kind !== 'own' || (m.r === hero.r && m.c === hero.c) || !genLeaveOk(m)) continue;
      const sd = hop[m.r][m.c];
      const dd = hop[m.nr][m.nc];
      if (sd < 0 || dd < 0 || dd >= sd) continue;
      const sc = (dd === 0 ? 10000 : 0) + m.tm * 20 - sd * 6 - m.split * 30;
      if (!best || sc > best.sc) best = {m, sc, on: dd === 0};
    }
    return best;
  }

  function advance(hero, dist, tr, tc) {
    let best = null;
    for (let i = 0; i < moves.length; i++) {
      const m = moves[i];
      if (m.r !== hero.r || m.c !== hero.c || !genLeaveOk(m)) continue;
      const dd = dist[m.nr][m.nc];
      if (dd >= hero.d) continue;
      const onto = m.nr === tr && m.nc === tc;
      const absorb = own[m.nr][m.nc] ? (A[m.nr][m.nc] | 0) : 0;
      const sc = 100000 - dd * 10 + absorb * 4 + (m.split ? 0 : 40) + (onto ? 8000 : 0) + (m.kind === 'king' ? 20000 : 0);
      if (!best || sc > best.sc) best = {m, sc};
    }
    return best ? best.m : null;
  }

  function gather(tr, tc, need, fight) {
    const dist = dijkstra(tr, tc, fight);
    const hero = heroAt(dist);
    if (!hero) return null;
    const support = (v.owned_army_count | 0) - hero.a;
    if (hero.a < need && support > 2) {
      const fed = feed(hero);
      if (fed && (fed.on || hero.a + 14 < need)) return fed.m;
    }
    if (hero.r === tr && hero.c === tc) return null;
    return advance(hero, dist, tr, tc);
  }

  let inbound = null;
  const gA = A[gr][gc] | 0;
  for (let i = 0; i < enemies.length; i++) {
    const er = enemies[i][0];
    const ec = enemies[i][1];
    const ea = enemies[i][2];
    const d = manh(er, ec, gr, gc);
    if (d <= 8 && ea >= 8 && ea - d > gA + 1) {
      if (!inbound || ea > inbound.a) inbound = {r: er, c: ec, a: ea, d};
    }
  }

  const early = turn < 50;
  const landRush = turn >= 46 && turn <= 49;
  const endgame = turn >= 1200;
  const est = egEst();
  let mode = 'expand';
  let target = null;
  let need = 1;
  let fight = false;

  if (inbound && maxA > inbound.a + 3) {
    mode = 'attack';
    target = [inbound.r, inbound.c];
    need = inbound.a + 2;
    fight = true;
  } else if (inbound) {
    mode = 'recall';
    target = [gr, gc];
    need = inbound.a + 4;
    fight = false;
  } else if (!landRush && M.eg && (endgame || turn >= 1000 || (ownCities >= 3 && maxA >= est + 4) || (turn >= 450 && ownCities >= 2 && maxA >= est + 8))) {
    mode = 'attack';
    target = [M.eg.r, M.eg.c];
    need = est + 2;
    fight = true;
  } else if (!early && !landRush && turn < 1180 && cities.length) {
    let pick = null;
    for (let i = 0; i < cities.length; i++) {
      const r = cities[i][0];
      const c = cities[i][1];
      const a = cities[i][2];
      const isNeu = cities[i][3];
      const d = Math.min(manh(r, c, gr, gc), maxR >= 0 ? manh(r, c, maxR, maxC) : 99);
      const sc = (isNeu ? 140 : 30) - a * 2 - d * 7;
      if (!pick || sc > pick.sc) pick = {r, c, a, isNeu, sc, d};
    }
    const reach = H >= 20 ? 14 : 10;
    if (pick && turn >= 45 && (maxA + 6 >= pick.a || pick.d <= reach)) {
      mode = 'city';
      target = [pick.r, pick.c];
      need = pick.a + 2;
      fight = !pick.isNeu;
    }
  }

  let border = null;
  for (let i = 0; i < enemies.length; i++) {
    const er = enemies[i][0];
    const ec = enemies[i][1];
    const ea = enemies[i][2];
    if (manh(er, ec, gr, gc) > 10 || ea < 8) continue;
    let touch = 0;
    let hit = false;
    for (let d = 0; d < 4; d++) {
      const nr = er + DIRS[d][0];
      const nc = ec + DIRS[d][1];
      if (!inb(nr, nc) || !own[nr][nc]) continue;
      hit = true;
      touch = Math.max(touch, A[nr][nc] | 0);
    }
    if (hit && ea > touch + 1 && (!border || ea > border.a)) border = {r: er, c: ec, a: ea};
  }
  if (!inbound && border && border.a <= maxA + 2) {
    mode = 'attack';
    target = [border.r, border.c];
    need = border.a + 2;
    fight = true;
  }

  let offA = 1;
  for (let r = 0; r < H; r++) {
    for (let c = 0; c < W; c++) {
      if (own[r][c] && !(r === gr && c === gc)) offA = Math.max(offA, A[r][c] | 0);
    }
  }
  if (!inbound && !border && mode === 'city' && turn < 80 && offA < 4 && (turn % 4) === 0) mode = 'expand';

  let chosen = null;
  if (mode !== 'expand' && target) chosen = gather(target[0], target[1], need, fight);

  if (!chosen) {
    let best = null;
    let bestLoose = null;
    for (let i = 0; i < moves.length; i++) {
      const m = moves[i];
      if (m.kind !== 'empty' && m.kind !== 'fog' && m.kind !== 'enemy') continue;
      if (m.kind === 'enemy' && (m.da > 4 || m.res < 2)) continue;
      if (!genLeaveOk(m)) continue;
      let sc = m.kind === 'empty' ? 140 : m.kind === 'fog' ? (turn < 80 ? 120 : 70) : 90;
      let ownN = 0;
      for (let dr = -1; dr <= 1; dr++) {
        for (let dc = -1; dc <= 1; dc++) {
          if (!dr && !dc) continue;
          const rr = m.nr + dr;
          const cc = m.nc + dc;
          if (!inb(rr, cc)) continue;
          if (sfog[rr][cc]) sc += H >= 20 ? 48 : 28;
          else if (fog[rr][cc]) sc += 4;
          if (dr === 0 || dc === 0) {
            if (own[rr][cc]) ownN++;
          }
        }
      }
      sc += (4 - ownN) * 7;
      sc += manh(m.nr, m.nc, gr, gc);
      if (turn < 120) {
        const cr = (H - 1) / 2;
        const cc = (W - 1) / 2;
        if (Math.abs(m.nr - cr) + Math.abs(m.nc - cc) < Math.abs(m.r - cr) + Math.abs(m.c - cc)) sc += 16;
      }
      sc += Math.max(0, 36 - m.a);
      if (turn >= 40 && m.r === gr && m.c === gc) sc += m.split ? -20 : -90;
      if (!m.split) sc += 6;
      const undone = M.last && M.last[0] === m.nr && M.last[1] === m.nc && M.last[2] === m.r && M.last[3] === m.c;
      if (!undone && (!best || sc > best.sc)) best = {m, sc};
      if (!bestLoose || sc > bestLoose.sc) bestLoose = {m, sc};
    }
    chosen = best ? best.m : bestLoose ? bestLoose.m : null;
  }

  if (!chosen && M.eg && (endgame || turn >= 280)) chosen = gather(M.eg.r, M.eg.c, est + 2, true);
  if (!chosen) {
    const tr = gr < H >> 1 ? H - 1 : 0;
    const tc = gc < W >> 1 ? W - 1 : 0;
    chosen = gather(tr, tc, 1, false);
  }
  if (!chosen) return [1, 0, 0, 0, 0];
  return pack(chosen);
}

module.exports = {act, reset};
