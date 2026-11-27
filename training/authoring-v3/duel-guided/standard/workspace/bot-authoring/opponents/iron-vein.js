// artery — duel-supply-3.0.0 参赛 bot
// v4 矛头制：最大栈=矛头负责扩张/攻城/拦截/斩首；内陆与次栈沿己地向矛头收拢；
// 主城保留随敌力缩放的后备；终局摊兵抗 1400 损兵。
// 观察适配层不转发 supplied_own_cells，断粮连通在己格上自行 BFS。
'use strict';
let mem = null;

function reset() { mem = null; }

function setup(v) {
  const h = v.armies.length, w = v.armies[0].length;
  mem = {
    h, w, n: h * w, player: v.player, turn: -1,
    terrain: new Int8Array(h * w),              // -1 山 0 未知 1 平地 2 城
    lastOwner: new Int8Array(h * w).fill(-3),
    lastArmy: new Int32Array(h * w),
    seenAt: new Int32Array(h * w).fill(-1),
    enemyGen: -1, myGen: -1,
  };
}

function nb(i, out) {
  out.length = 0;
  const w = mem.w, h = mem.h, r = (i / w) | 0, c = i % w;
  if (r > 0) out.push(i - w);
  if (r + 1 < h) out.push(i + w);
  if (c > 0) out.push(i - 1);
  if (c + 1 < w) out.push(i + 1);
  return out;
}
const PASS = [1, 0, 0, 0, 0];
function move(s, t) {
  const w = mem.w;
  const d = t === s - w ? 0 : t === s + w ? 1 : t === s - 1 ? 2 : t === s + 1 ? 3 : -1;
  if (d < 0) return PASS;
  return [0, (s / w) | 0, s % w, d, 0];
}
function moveSplit(s, t) {
  const w = mem.w;
  const d = t === s - w ? 0 : t === s + w ? 1 : t === s - 1 ? 2 : t === s + 1 ? 3 : -1;
  if (d < 0) return PASS;
  return [0, (s / w) | 0, s % w, d, 1];
}

function update(v) {
  const h = v.armies.length, w = v.armies[0].length;
  if (!mem || mem.h !== h || mem.w !== w || mem.player !== v.player || v.timestep <= mem.turn) setup(v);
  mem.turn = v.timestep;
  for (let i = 0; i < mem.n; i++) {
    const r = (i / w) | 0, c = i % w;
    if (v.visible_cells[r][c]) {
      mem.seenAt[i] = v.timestep;
      mem.lastOwner[i] = v.owners[r][c];
      mem.lastArmy[i] = v.armies[r][c];
      mem.terrain[i] = v.mountains[r][c] ? -1 : (v.castles[r][c] ? 2 : 1);
      if (v.generals[r][c] && v.opponent_cells[r][c]) mem.enemyGen = i;
    }
  }
  for (let i = 0; i < mem.n; i++) {
    const r = (i / w) | 0, c = i % w;
    if (v.generals[r][c] && v.owned_cells[r][c]) { mem.myGen = i; break; }
  }
  if (mem.myGen >= 0 && mem.enemyGen < 0) {
    const r = (mem.myGen / w) | 0, c = mem.myGen % w;
    mem.enemyGen = (h - 1 - r) * w + (w - 1 - c); // 180° 对称，城格固定不动
  }
}

function bfs(seeds, pass, limit) {
  const n = mem.n, dist = new Int16Array(n).fill(-1), q = new Int32Array(n);
  let head = 0, tail = 0;
  for (const s of seeds) if (s >= 0 && pass(s) && dist[s] < 0) { dist[s] = 0; q[tail++] = s; }
  const cap = limit || n, ns = [];
  while (head < tail) {
    const x = q[head++], d = dist[x];
    if (d >= cap) continue;
    nb(x, ns);
    for (const y of ns) {
      if (dist[y] >= 0 || !pass(y)) continue;
      dist[y] = d + 1; q[tail++] = y;
    }
  }
  return dist;
}

function act(v) {
  update(v);
  const h = mem.h, w = mem.w, n = mem.n, t = v.timestep;
  const A = (i) => v.armies[(i / w) | 0][i % w];
  const own = (i) => v.owned_cells[(i / w) | 0][i % w];
  const opp = (i) => v.opponent_cells[(i / w) | 0][i % w];
  const vis = (i) => v.visible_cells[(i / w) | 0][i % w];
  const mnt = (i) => v.mountains[(i / w) | 0][i % w] || mem.terrain[i] === -1;
  const castle = (i) => v.castles[(i / w) | 0][i % w] || mem.terrain[i] === 2;
  const isGen = (i) => v.generals[(i / w) | 0][i % w];
  const fog = (i) => v.fog_cells[(i / w) | 0][i % w];
  const sFog = (i) => v.structures_in_fog[(i / w) | 0][i % w];
  const passable = (i) => !mnt(i) && !(sFog(i) && mem.terrain[i] === 0);

  const mine = [], sources = [], enemy = [], ns = [];
  for (let i = 0; i < n; i++) {
    if (own(i)) { mine.push(i); if (A(i) > 1) sources.push(i); }
    if (opp(i)) enemy.push(i);
  }
  if (!mine.length || !sources.length) return PASS;
  let myGen = mem.myGen;
  if (myGen < 0 || !own(myGen)) myGen = -1;
  const enemyGen = mem.enemyGen;
  const remaining = Math.max(0, (v.maxTurns || 1800) - t);
  const sudd = t >= 1200;
  const homeDist = myGen >= 0 ? bfs([myGen], (i) => passable(i), 16) : null;

  // ---------- 1. 相邻斩首 ----------
  for (const s of sources) {
    nb(s, ns);
    for (const y of ns) if (opp(y) && isGen(y) && A(s) - 1 > A(y)) return move(s, y);
  }

  // ---------- 2. 守将 ----------
  let threatPower = 0;
  if (myGen >= 0) {
    nb(myGen, ns);
    let worstAdj = -1, worstAdjA = 0;
    for (const x of ns) if (opp(x) && A(x) > worstAdjA) { worstAdj = x; worstAdjA = A(x); }
    if (worstAdj >= 0) {
      let killer = -1, killerA = 0;
      for (const s of sources) {
        nb(s, ns);
        for (const y of ns) if (y === worstAdj && A(s) - 1 > A(y) && A(s) > killerA) { killer = s; killerA = A(s); }
      }
      if (killer >= 0) return move(killer, worstAdj);
      nb(myGen, ns);
      let rein = -1, reinA = 0;
      for (const x of ns) if (own(x) && A(x) > reinA + 1) { rein = x; reinA = A(x); }
      if (rein >= 0) return move(rein, myGen);
      if (A(myGen) - 1 > worstAdjA) return move(myGen, worstAdj);
      if (A(myGen) > 2) return move(myGen, worstAdj);
    } else {
      let threat = -1, threatD = 99;
      for (const e of enemy) {
        const d = homeDist[e];
        if (d < 2 || d > 8) continue;
        const pow = A(e) - d;
        const guard = A(myGen) * 0.8 + d;
        if (pow > guard && (d < threatD || (d === threatD && pow > threatPower))) { threat = e; threatD = d; threatPower = pow; }
      }
      if (threat >= 0) {
        let hit = null;
        for (const s of sources) {
          nb(s, ns);
          for (const y of ns) {
            if (opp(y) && homeDist[y] <= threatD && A(s) - 1 > A(y)) {
              const sc = A(y) * 2 - homeDist[y] * 10;
              if (!hit || sc > hit.sc) hit = { s, y, sc };
            }
          }
        }
        if (hit) return move(hit.s, hit.y);
        const def = bfs([myGen], (i) => own(i), 14);
        let donor = -1, donorVal = 0;
        for (const s of sources) {
          if (s === myGen || def[s] < 1 || def[s] > threatD + 1) continue;
          const val = (A(s) - def[s]) / (def[s] + 0.5);
          if (val > donorVal) { donorVal = val; donor = s; }
        }
        if (donor >= 0) {
          nb(donor, ns);
          for (const y of ns) if (own(y) && def[y] === def[donor] - 1) return move(donor, y);
        }
      }
    }
  }

  // ---------- 3. 目标价值 ----------
  const cityVal = sudd ? 70 : Math.max(100, Math.min(700, (1180 - t) * 0.6));
  const reveal = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    if (!passable(i)) continue;
    const r = (i / w) | 0, c = i % w;
    for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) {
      const rr = r + dr, cc = c + dc;
      if (rr >= 0 && rr < h && cc >= 0 && cc < w && mem.seenAt[rr * w + cc] < 0) reveal[i]++;
    }
  }
  const enemyAdj = new Uint8Array(n), ownAdjE = new Uint8Array(n);
  for (const e of enemy) {
    nb(e, ns);
    for (const y of ns) { if (opp(y)) enemyAdj[e]++; if (own(y)) ownAdjE[e]++; }
  }
  function estGenArmy(atT) {
    if (enemyGen < 0) return Infinity;
    if (vis(enemyGen) && opp(enemyGen)) return A(enemyGen) + 12;
    return Math.ceil((atT || t) * 0.55) + 30 + 18; // 余量防增援
  }
  function garrison(y) {
    if (vis(y)) return A(y);
    if (sFog(y) && mem.terrain[y] === 0) return 50;
    if (mem.terrain[y] === 2) return 45;
    if (mem.lastOwner[y] === 1 - v.player) return Math.max(1, mem.lastArmy[y]) + 4;
    return 0;
  }
  function targetValue(y, force, d) {
    if (y === enemyGen && !own(y)) {
      const est = estGenArmy(t + d);
      return force > est ? 80000 / (d + 1) : -1e9;
    }
    if (opp(y) && isGen(y)) return 1e6 / (d + 1);
    let val = 0;
    if (opp(y)) {
      val = 260 + Math.min(200, A(y) * 2) + enemyAdj[y] * 60 + ownAdjE[y] * 50;
      if (castle(y)) val += 180;
      // 截击入侵者：打得过时这是最值钱的目标
      if (invDist && invDist[y] >= 0 && invDist[y] <= 3) val += 560;
    } else if (castle(y) && !own(y)) {
      const g = vis(y) ? A(y) : 45;
      val = cityVal - Math.min(140, g);
    } else if (sFog(y) && mem.terrain[y] === 0) {
      val = force > 56 ? 150 : -1e9;
    } else if (fog(y) || v.neutral_cells[(y / w) | 0][y % w]) {
      val = 62 + reveal[y] * 16;
    } else if (!vis(y)) {
      val = 56;
    }
    if (!vis(y) && mem.lastOwner[y] === 1 - v.player) val += 110;
    return val;
  }

  const sources2 = sources.slice().sort((a, b) => A(b) - A(a));
  // 入侵评估：距我主将 13 格内的最大敌栈（截击对象/收拢信号/守将标尺）
  let invader = -1, invPow = 0, invD = 99;
  if (homeDist) for (const e of enemy) {
    const d = homeDist[e];
    if (d < 2 || d > 13) continue;
    const pow = A(e) - d;
    if (pow > invPow || (pow === invPow && d < invD)) { invader = e; invPow = pow; invD = d; }
  }
  const foe = { e: invader, pow: invPow, d: invD };
  const invDist = invader >= 0 ? bfs([invader], (i) => passable(i), 40) : null;
  // 全图最大敌栈（残局守将标尺）
  let foeBig = 0, foeBigCell = -1;
  for (const e of enemy) if (A(e) > foeBig) { foeBig = A(e); foeBigCell = e; }
  let dangerous = invader >= 0 && invPow > 14 && invD <= 10;
  // 残局：全图可见，敌方最大栈只要压主将就全线退守
  if (!dangerous && foeBigCell >= 0 && homeDist) {
    const d = homeDist[foeBigCell];
    if (d >= 2 && d <= (sudd ? 16 : 8) && foeBig > Math.max(18, A(myGen) * 0.8)) dangerous = true;
  }
  function reserve(s) {
    if (s !== myGen) return 1;
    if (t < 30) return 2;
    let need = Math.max(10, Math.min(sudd ? 140 : 60, 6 + Math.floor(v.opponent_army_count * 0.06)));
    if (invader >= 0) need = Math.max(need, Math.ceil(invPow * 1.05) + 10);
    if (sudd && foeBig > need) need = Math.min(160, Math.ceil(foeBig * 0.9) + 12);
    if (t >= 1050) need = Math.max(need, Math.min(200, foeBig + 20));  // 决战前筑垒
    if (threatPower > 0) need = Math.max(need, Math.ceil(threatPower) + 15);
    if (dangerous && foeBigCell >= 0 && homeDist && homeDist[foeBigCell] <= 8) need = Math.max(need, foeBig + 15);
    return need;
  }
  let best = null, bestScore = -1e9;
  let bestCap = null, bestCapScore = -1e9;
  const offer = (s, y, score) => {
    if (score > bestScore) { bestScore = score; best = { s, y }; }
    if (!own(y) && score > bestCapScore) { bestCapScore = score; bestCap = { s, y }; }
  };

  const frontier = new Uint8Array(n);
  for (const i of mine) { nb(i, ns); for (const y of ns) if (!own(y) && !mnt(y)) { frontier[i] = 1; break; } }

  // ---------- 3.5 攻城集结：城=经济引擎（每2回合+1），圈内地利向城边集结点汇聚 ----------
  let siegeAdj = -1, siegeCity = -1, siegeNeed = 1e9;
  if (!sudd) {
    for (let x = 0; x < n; x++) {
      if (mem.terrain[x] !== 2 || own(x)) continue;   // 已知未占城
      let adjBest = -1, adjA = 0;
      nb(x, ns);
      for (const a of ns) if (own(a) && A(a) > adjA) { adjA = A(a); adjBest = a; }
      if (adjBest < 0) continue;
      const g = garrison(x);
      if (adjA - 1 > g) { offer(adjBest, x, 2500); continue; }  // 直接破城
      const need = g + 8;
      const g6 = bfs([adjBest], (i) => own(i), 6);
      let pool = adjA - 1;
      for (const s of sources) if (s !== adjBest && s !== myGen && g6[s] >= 1) pool += A(s) - 1;
      if (pool < need) continue;
      if (need < siegeNeed) { siegeAdj = adjBest; siegeCity = x; siegeNeed = need; }
    }
  }

  // ---------- 4. 矛头：最大栈的力径规划 ----------
  const spear = sources2[0] === myGen && sources2[1] !== undefined ? sources2[1] : sources2[0];
  // 力径 Dijkstra（沿己地吸兵，遇敌/城付守军）
  function spearPlan(s, depthLimit) {
    const force0 = A(s) - 1;
    const dist = new Float64Array(n).fill(Infinity);
    const steps = new Int16Array(n), force = new Float64Array(n), first = new Int32Array(n).fill(-1);
    const done = new Uint8Array(n), heap = [];
    const push = (x, c) => { let i = heap.length; heap.push([x, c]); while (i) { const p = (i - 1) >> 1; if (heap[p][1] <= c) break; heap[i] = heap[p]; i = p; } heap[i] = [x, c]; };
    const pop = () => { const top = heap[0], last = heap.pop(); if (heap.length) { let i = 0; while (2 * i + 1 < heap.length) { let j = 2 * i + 1; if (j + 1 < heap.length && heap[j + 1][1] < heap[j][1]) j++; if (heap[j][1] >= last[1]) break; heap[i] = heap[j]; i = j; } heap[i] = last; } return top; };
    dist[s] = 0; force[s] = force0 + 1; push(s, 0);
    let visited = 0, out = [];
    while (heap.length && visited < 1800) {
      const [x, c] = pop();
      if (done[x] || c !== dist[x]) continue;
      done[x] = 1; visited++;
      const d = steps[x];
      if (x !== s && !own(x) && force[x] > 0 && d <= remaining) {
        let val = targetValue(x, force[x], d);
        if (val > -1e8) {
          if (castle(x) && !own(x)) val *= 2.3; // 远程攻城加权：城是产兵引擎
          out.push({ s, step: first[x], score: val / (d + 0.7) + Math.min(26, Math.sqrt(force[x]) * 2) });
        }
      }
      if (d >= depthLimit) continue;
      nb(x, ns);
      for (const y of ns) {
        if (done[y] || mnt(y)) continue;
        if (sFog(y) && mem.terrain[y] === 0 && force[x] < 56) continue;
        const ow = own(y);
        const g = ow ? 0 : garrison(y);
        const f = force[x] - 1 + (ow ? A(y) - 1 : -g);
        if (f <= 0) continue;
        const cost = c + (ow ? 0.8 : 1.15) + g / Math.max(8, force0 * 0.35);
        if (cost < dist[y]) {
          dist[y] = cost; steps[y] = d + 1; force[y] = f;
          first[y] = x === s ? y : first[x]; push(y, cost);
        }
      }
    }
    return out;
  }

  // 矛头扩张/进攻/斩首
  if (spear >= 0 && A(spear) > reserve(spear)) {
    for (const o of spearPlan(spear, 60)) offer(o.s, o.step, o.score + 40);
  }
  // 其余大栈也做力径（截击敌栈/远程城），但只在前几名
  const cap = Math.min(sources2.length, 6);
  for (let k = 0; k < cap; k++) {
    const s = sources2[k];
    if (s === spear || A(s) <= reserve(s) || A(s) - 1 < 14) continue;
    for (const o of spearPlan(s, 40)) offer(o.s, o.step, o.score);
  }

  // 相邻直接步（兜底式扩张，含大栈优先）
  for (const s of sources2) {
    const force = A(s) - 1, res = reserve(s);
    if (A(s) <= res) continue;
    nb(s, ns);
    for (const y of ns) {
      if (own(y) || mnt(y)) continue;
      const g = garrison(y);
      if (force <= g) continue;
      let sc = targetValue(y, force, 1) + Math.min(50, force - g) * 1.6 + Math.sqrt(A(s)) * 6;
      if (s === myGen) sc -= 30;
      if (castle(y) && force - g < 6) sc -= 60;
      offer(s, y, sc);
    }
  }

  // 截击：敌大栈邻接可吃则必打
  if (foe.e >= 0) {
    for (const s of sources2) {
      if (A(s) - 1 <= A(foe.e)) continue;
      nb(s, ns);
      for (const y of ns) if (y === foe.e) offer(s, y, 950);
    }
  }

  // ---------- 5. 前流：内陆兵沿己地向前线（邻敌优先）流动增粗边境；攻城/告急改锚点 ----------
  const spearCanFight = spear >= 0 && invader >= 0 && A(spear) - 1 > A(invader) + 3;
  let anchor = -1;
  if (dangerous && !spearCanFight && myGen >= 0) anchor = myGen;      // 防线收缩
  else if (siegeAdj >= 0) anchor = siegeAdj;                         // 攻城集结
  if (anchor >= 0) {
    const g = bfs([anchor], (i) => own(i), 90);
    for (const s of sources2) {
      if (s === anchor || g[s] < 1) continue;
      if (s === myGen && A(s) < reserve(s) + 6) continue;
      nb(s, ns);
      for (const y of ns) if (own(y) && g[y] === g[s] - 1) {
        const sc = 100 + Math.sqrt(A(s)) * 3 - g[s] * 0.6 + (frontier[s] ? 0 : 38);
        offer(s, y, sc);
        break;
      }
    }
  } else {
    // 前流：兵力流向矛头战区的前线（矛头8格内的前线格）；邻敌前线另加权重
    const spearD = spear >= 0 ? bfs([spear], (i) => own(i), 90) : null;
    const eSeeds = [], nSeeds = [];
    for (const i of mine) {
      if (spearD && spearD[i] > 8) continue;             // 只管矛头战区
      nb(i, ns);
      let eAdj = false, nAdj = false;
      for (const y of ns) {
        if (own(y) || mnt(y)) continue;
        if (opp(y)) eAdj = true; else nAdj = true;
      }
      if (eAdj) eSeeds.push(i);
      if (nAdj) nSeeds.push(i);
    }
    const ed = eSeeds.length ? bfs(eSeeds, (i) => own(i), 90) : null;
    const fdSeeds = eSeeds.length ? eSeeds : nSeeds;
    const fd = fdSeeds.length ? bfs(fdSeeds, (i) => own(i), 90) : null;
    if (fd) {
      for (const s of sources2) {
        if (s === myGen && A(s) < reserve(s) + 6) continue;
        let g = null, bonus = 0;
        if (ed && ed[s] >= 2) { g = ed; bonus = 14; }
        else if (fd[s] >= 2) g = fd;
        else continue;
        nb(s, ns);
        for (const y of ns) if (own(y) && g[y] === g[s] - 1) {
          offer(s, y, 62 + bonus + Math.sqrt(A(s)) * 4 - g[s] * 0.8);
          break;
        }
      }
      // 主城余粮送向前线
      if (myGen >= 0 && A(myGen) > reserve(myGen) + 10) {
        const g = ed && ed[myGen] > 0 ? ed : fd;
        if (g[myGen] > 0) {
          nb(myGen, ns);
          for (const y of ns) if (own(y) && g[y] === g[myGen] - 1) offer(myGen, y, 70 + Math.sqrt(A(myGen)) * 3);
        }
      }
    }
  }

  // ---------- 6. 终局摊兵 ----------
  if (t >= 1310) {
    for (const s of sources2) {
      if (A(s) <= 105) continue;
      nb(s, ns);
      let tgt = -1, low = 1e9;
      for (const y of ns) if (own(y) && A(y) < low && A(y) < 90) { low = A(y); tgt = y; }
      if (tgt >= 0) offer(s, tgt, 420 + (A(s) - 105) * 0.1);
    }
  }

  // 机会成本门槛：每回合仅一步，行军/收拢必须明显优于最佳扩张步才放行（攻城/告急除外）
  if (best && own(best.y) && bestCap && !dangerous && siegeAdj < 0) {
    const margin = mem.w * mem.h <= 200 ? 46 : 28;
    if (bestCapScore > bestScore - margin) best = bestCap;
  }
  if (best) return move(best.s, best.y);

  // ---------- 7. 保底 ----------
  for (const s of sources2) {
    nb(s, ns);
    for (const y of ns) {
      if (own(y) || mnt(y)) continue;
      if (A(s) - 1 > garrison(y)) return move(s, y);
    }
  }
  if (anchor >= 0) {
    const g = bfs([anchor], (i) => own(i), 90);
    for (const s of sources2) {
      if (g[s] < 1) continue;
      nb(s, ns);
      for (const y of ns) if (own(y) && g[y] === g[s] - 1) return move(s, y);
    }
  }
  return PASS;
}

module.exports = { act, reset };
