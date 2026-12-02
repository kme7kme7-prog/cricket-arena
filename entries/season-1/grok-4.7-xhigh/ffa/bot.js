// 四人混战：先铺地，再拿 40–50 的中立城，看见弱主将再收割。守将优先。夺将继承半兵半地。
const DIRS = [[-1, 0], [1, 0], [0, -1], [0, 1]];
let M = null;

function reset() { M = null; }

function act(v) {
  const H = v.armies.length;
  const W = v.armies[0].length;
  const turn = v.timestep | 0;
  if (!M || turn < M.turn) M = {turn: -1, gens: {}, last: null};
  M.turn = turn;
  const me = v.player | 0;
  const N = (v.players && v.players.length) || 4;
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
  const owners = v.owners;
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
      if (opp[r][c]) enemies.push([r, c, a, owners[r][c] | 0]);
      if (vis[r][c] && gen[r][c] && !own[r][c]) {
        const seat = owners[r][c] | 0;
        if (seat >= 0) M.gens[seat] = {r, c, a, t: turn};
      }
      if (castle[r][c] && !own[r][c] && vis[r][c]) cities.push([r, c, a, neu[r][c] ? 1 : 0]);
    }
  }
  if (gr < 0) return [1, 0, 0, 0, 0];

  const seats = Object.keys(M.gens);
  for (let i = 0; i < seats.length; i++) {
    const seat = seats[i];
    const g = M.gens[seat];
    if (!g || g.r < 0 || g.r >= H || g.c < 0 || g.c >= W || own[g.r][g.c] || mtn[g.r][g.c]) {
      delete M.gens[seat];
      continue;
    }
    if (vis[g.r][g.c] && !gen[g.r][g.c]) delete M.gens[seat];
    else if (vis[g.r][g.c] && gen[g.r][g.c]) M.gens[seat] = {r: g.r, c: g.c, a: A[g.r][g.c] | 0, t: turn};
  }

  function inb(r, c) { return r >= 0 && c >= 0 && r < H && c < W; }
  function manh(r, c, rr, cc) { return Math.abs(r - rr) + Math.abs(c - cc); }
  function sendOf(a) { return a > 1 ? a - 1 : 0; }
  function moved(a, split) { return split ? (a / 2 | 0) : a - 1; }
  function isKing(r, c) {
    for (const seat in M.gens) {
      const g = M.gens[seat];
      if (g && g.r === r && g.c === c) return g;
    }
    return null;
  }
  function estOf(g) {
    if (!g) return 0;
    if (vis[g.r][g.c]) return A[g.r][g.c] | 0;
    return g.a + ((turn - g.t) >> 1);
  }
  function seatRank(seat) {
    const first = (turn / 2 | 0) % N;
    const forward = (seat - first + N) % N;
    return (turn & 1) ? N - 1 - forward : forward;
  }

  function reserve() {
    let g = 1;
    for (let i = 0; i < enemies.length; i++) {
      const d = manh(enemies[i][0], enemies[i][1], gr, gc);
      const ea = enemies[i][2];
      if (d <= 3) g = Math.max(g, ea);
      else if (d <= 6 && ea >= 12) g = Math.max(g, ea >> 1);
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
    if (m.kind === 'king' || m.kind === 'city' || m.kind === 'enemy') return m.leave >= threatNeed;
    let floor = turn < 36 ? 1 : 6;
    for (let i = 0; i < enemies.length; i++) {
      const d = manh(enemies[i][0], enemies[i][1], gr, gc);
      if (d <= 8 && enemies[i][2] >= 8) floor = Math.max(floor, Math.min(m.a - 1, enemies[i][2] - d + 2));
    }
    if (m.a >= 8 && !m.split) return false;
    return m.leave >= Math.max(threatNeed, floor);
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
          const remembered = isKing(nr, nc);
          let kind = '';
          let res = 0;
          let da = 0;
          if (own[nr][nc]) {
            kind = 'own';
            da = A[nr][nc] | 0;
            res = da + tm;
          } else if (remembered) {
            da = vis[nr][nc] ? (A[nr][nc] | 0) : estOf(remembered);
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
            if (turn >= 20) {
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
    let worstA = 0;
    let worstSeat = -1;
    for (let d = 0; d < 4; d++) {
      const nr = gr + DIRS[d][0];
      const nc = gc + DIRS[d][1];
      if (!inb(nr, nc) || !opp[nr][nc]) continue;
      const ea = A[nr][nc] | 0;
      if (ea > worstA) { worstA = ea; worstSeat = owners[nr][nc] | 0; }
    }
    if (sendOf(worstA) >= (A[gr][gc] | 0)) {
      const weFirst = m.a > worstA || (m.a === worstA && worstSeat >= 0 && seatRank(me) < seatRank(worstSeat));
      if (!weFirst) continue;
    }
    if (!genLeaveOk(m) && sendOf(worstA) < (A[gr][gc] | 0)) continue;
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
      const sc = (neu[m.nr][m.nc] ? 240 : 70) + m.res - m.da * 2 - (m.split ? 20 : 0);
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
        else if (fog[nr][nc] && !isKing(nr, nc)) cost = 4;
        else if (fight && (opp[nr][nc] || castle[nr][nc] || isKing(nr, nc))) cost = (vis[nr][nc] ? (A[nr][nc] | 0) : 8) + 2;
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
        if (!isGen && (!off || a > off.a || (a === off.a && d < off.d))) off = {r, c, a, d, isGen: false};
        const tile = {r, c, a, d, isGen};
        if (!hero || a > hero.a || (a === hero.a && isGen && !hero.isGen)) hero = tile;
      }
    }
    if (off && off.a >= 8 && (off.a * 2 >= (hero ? hero.a : 0) || reserve() > 1)) return off;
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
    if (hero.a < need && support > 4) {
      const fed = feed(hero);
      if (fed && (fed.on || hero.a + 20 < need)) return fed.m;
    }
    if (hero.r === tr && hero.c === tc) return null;
    return advance(hero, dist, tr, tc);
  }

  let inbound = null;
  const gA = A[gr][gc] | 0;
  for (let i = 0; i < enemies.length; i++) {
    const d = manh(enemies[i][0], enemies[i][1], gr, gc);
    const ea = enemies[i][2];
    if (d <= 10 && ea >= 8 && ea - d > gA + 2) {
      if (!inbound || ea > inbound.a) inbound = {r: enemies[i][0], c: enemies[i][1], a: ea, d};
    }
  }

  const endgame = turn >= 1200;
  const land = v.owned_land_count | 0;
  let killTarget = null;
  for (const seat in M.gens) {
    const g = M.gens[seat];
    const est = estOf(g);
    const d = Math.min(manh(g.r, g.c, gr, gc), maxR >= 0 ? manh(g.r, g.c, maxR, maxC) : 99);
    const ready = endgame ? maxA >= est + 6 : (turn >= 100 && d <= 10 && maxA >= est + 2);
    if (!ready) continue;
    const sc = -est * 4 - d * 6 + (d <= 5 ? 80 : 0);
    if (!killTarget || sc > killTarget.sc) killTarget = {r: g.r, c: g.c, est, d, sc};
  }

  let cityTarget = null;
  if (!endgame && turn >= 78) {
    for (let i = 0; i < cities.length; i++) {
      const r = cities[i][0];
      const c = cities[i][1];
      const a = cities[i][2];
      const isNeu = cities[i][3];
      const d = Math.min(manh(r, c, gr, gc), maxR >= 0 ? manh(r, c, maxR, maxC) : 99);
      if (maxA + 8 < a && d > (H >= 20 ? 14 : 9)) continue;
      if (turn < 110 && land < 24 && maxA < a) continue;
      const sc = (isNeu ? 180 : 40) - a * 2 - d * 5;
      if (!cityTarget || sc > cityTarget.sc) cityTarget = {r, c, a, isNeu, d, sc};
    }
    if (cityTarget) {
      const reach = H >= 20 ? 12 : 8;
      if (!(maxA + 2 >= cityTarget.a || (turn >= 110 && cityTarget.d <= reach && land >= 28 && maxA >= 28))) cityTarget = null;
    }
  }

  let mode = 'expand';
  let target = null;
  let need = 1;
  let fight = false;
  if (inbound && maxA > inbound.a + 4) {
    mode = 'attack';
    target = [inbound.r, inbound.c];
    need = inbound.a + 2;
    fight = true;
  } else if (inbound) {
    mode = 'recall';
    target = [gr, gc];
    need = inbound.a + 4;
    fight = false;
  } else if (killTarget) {
    mode = 'attack';
    target = [killTarget.r, killTarget.c];
    need = killTarget.est + 2;
    fight = true;
  } else if (cityTarget && (turn % 3 !== 1 || maxA >= cityTarget.a)) {
    mode = 'city';
    target = [cityTarget.r, cityTarget.c];
    need = cityTarget.a + 2;
    fight = !cityTarget.isNeu;
  }

  let border = null;
  for (let i = 0; i < enemies.length; i++) {
    const er = enemies[i][0];
    const ec = enemies[i][1];
    const ea = enemies[i][2];
    if (manh(er, ec, gr, gc) > 8 || ea < 6) continue;
    let touch = 0;
    let hit = false;
    for (let d = 0; d < 4; d++) {
      const nr = er + DIRS[d][0];
      const nc = ec + DIRS[d][1];
      if (!inb(nr, nc) || !own[nr][nc]) continue;
      hit = true;
      touch = Math.max(touch, A[nr][nc] | 0);
    }
    if (hit && ea > touch + 1 && ea <= maxA + 1 && (!border || ea > border.a)) border = {r: er, c: ec, a: ea};
  }
  if (!inbound && border) {
    mode = 'attack';
    target = [border.r, border.c];
    need = border.a + 2;
    fight = true;
  }

  let chosen = null;
  if (mode !== 'expand' && target) chosen = gather(target[0], target[1], need, fight);

  if (!chosen) {
    let nearCity = null;
    for (let i = 0; i < cities.length; i++) {
      const d = manh(cities[i][0], cities[i][1], gr, gc);
      if (!nearCity || d < nearCity.d) nearCity = {r: cities[i][0], c: cities[i][1], d};
    }
    let best = null;
    let bestLoose = null;
    for (let i = 0; i < moves.length; i++) {
      const m = moves[i];
      if (m.kind !== 'empty' && m.kind !== 'fog' && m.kind !== 'enemy') continue;
      if (m.kind === 'enemy' && (m.da > 3 || m.res < 2)) continue;
      if (!genLeaveOk(m)) continue;
      let sc = m.kind === 'empty' ? 150 : m.kind === 'fog' ? (turn < 90 ? 130 : 60) : 80;
      let ownN = 0;
      for (let dr = -1; dr <= 1; dr++) {
        for (let dc = -1; dc <= 1; dc++) {
          if (!dr && !dc) continue;
          const rr = m.nr + dr;
          const cc = m.nc + dc;
          if (!inb(rr, cc)) continue;
          if (sfog[rr][cc]) sc += 22;
          else if (fog[rr][cc]) sc += 5;
          if ((dr === 0 || dc === 0) && own[rr][cc]) ownN++;
        }
      }
      sc += (4 - ownN) * 8;
      sc += manh(m.nr, m.nc, gr, gc);
      if (nearCity && manh(m.nr, m.nc, nearCity.r, nearCity.c) < manh(m.r, m.c, nearCity.r, nearCity.c)) sc += 20;
      if (turn < 140) {
        const cr = (H - 1) / 2;
        const cc = (W - 1) / 2;
        if (Math.abs(m.nr - cr) + Math.abs(m.nc - cc) < Math.abs(m.r - cr) + Math.abs(m.c - cc)) sc += 14;
      }
      sc += Math.max(0, 28 - m.a);
      if (m.r === gr && m.c === gc) {
        if (turn >= 24 && reserve() <= 1 && gA >= 10 && m.split && (turn % 5) === 0) sc += 70;
        else sc -= turn >= 30 ? 80 : 10;
      }
      if (!m.split && !(m.r === gr && m.c === gc)) sc += 8;
      const undone = M.last && M.last[0] === m.nr && M.last[1] === m.nc && M.last[2] === m.r && M.last[3] === m.c;
      if (!undone && (!best || sc > best.sc)) best = {m, sc};
      if (!bestLoose || sc > bestLoose.sc) bestLoose = {m, sc};
    }
    chosen = best ? best.m : bestLoose ? bestLoose.m : null;
  }

  if (!chosen && endgame) {
    let pile = null;
    for (const seat in M.gens) {
      const g = M.gens[seat];
      const est = estOf(g);
      if (!pile || est < pile.est) pile = {r: g.r, c: g.c, est};
    }
    if (pile && maxA >= pile.est + 2) chosen = gather(pile.r, pile.c, pile.est + 2, true);
    if (!chosen) chosen = gather(gr, gc, 1, false);
  }
  if (!chosen) {
    const tr = gr < H >> 1 ? H - 1 : 0;
    const tc = gc < W >> 1 ? W - 1 : 0;
    chosen = gather(tr, tc, 1, false);
  }
  if (!chosen) return [1, 0, 0, 0, 0];
  return pack(chosen);
}

module.exports = {act, reset};
