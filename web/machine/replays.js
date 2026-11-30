// 首页右侧的对局预览：三个游戏各挑一场能回放的真实对局，用页面的纸面三色重画。
//
//   将军棋    /api/state 里挑一场留着回放帧的 1v1，画领地、山、城和兵力
//   坦克大战  /api/tanks/brawl/matches 里挑一场能回放的，画地形、缩圈、坦克和子弹
//   迷宫坦克  /api/maze/duel/matches 里挑一场，回放只存动作，在浏览器里用服务器同一份
//             引擎重算，哈希对不上就不播；画墙、坦克和每颗子弹的弹道
//
// 拿不到回放就如实说拿不到，不拿假数据凑。

const TAU = Math.PI * 2;

export function rgba(hex, a = 1) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex).trim());
  const n = m ? parseInt(m[1], 16) : 0x808080;
  return `rgba(${n >> 16 & 255},${n >> 8 & 255},${n & 255},${a})`;
}

// 席位画法：0 墨色实心、1 朱色实心、2 墨色空心、3 朱色空心。四人场靠实心/空心再分一次，
// 不另外造颜色。
const hue = (C, s) => (s % 2 ? C.accent : C.ink);
const hollow = (s) => s >= 2;
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

function fitSquare(B) {
  const S = Math.floor(Math.min(B.w, B.h));
  return {S, x: Math.round(B.x + (B.w - S) / 2), y: Math.round(B.y + (B.h - S) / 2)};
}

function cross(g, x, y, r) {
  g.moveTo(x - r, y - r); g.lineTo(x + r, y + r);
  g.moveTo(x + r, y - r); g.lineTo(x - r, y + r);
}

// 斜线排线：画山、画缩圈外的危险区。45° 的线在格子里自己截断，不用 clip。
function hatch(g, x, y, w, h, step) {
  for (let d = step; d < w + h; d += step) {
    const ax = x + Math.max(0, d - h), ay = y + Math.min(d, h);
    const bx = x + Math.min(d, w), by = y + Math.max(0, d - w);
    g.moveTo(ax, ay); g.lineTo(bx, by);
  }
}

const short = (id) => String(id || '').slice(0, 6).toUpperCase();

// 主城：三个尖的皇冠
function crown(g, cx, cy, w) {
  const h = w * 0.72, l = cx - w / 2, r = cx + w / 2, t = cy - h / 2, b = cy + h / 2;
  g.beginPath();
  g.moveTo(l, b); g.lineTo(l, t); g.lineTo(cx - w / 4, cy); g.lineTo(cx, t - h * 0.1);
  g.lineTo(cx + w / 4, cy); g.lineTo(r, t); g.lineTo(r, b); g.closePath();
  g.fill();
}
// 城：上沿带三个垛口的框
function castle(g, x, y, s) {
  const L = x + s * 0.17, R = x + s * 0.83, T = y + s * 0.3, B = y + s * 0.84, h = s * 0.1, w = (R - L) / 5;
  g.beginPath();
  g.moveTo(L, B); g.lineTo(L, T - h); g.lineTo(L + w, T - h); g.lineTo(L + w, T); g.lineTo(L + 2 * w, T);
  g.lineTo(L + 2 * w, T - h); g.lineTo(L + 3 * w, T - h); g.lineTo(L + 3 * w, T); g.lineTo(L + 4 * w, T);
  g.lineTo(L + 4 * w, T - h); g.lineTo(R, T - h); g.lineTo(R, B); g.closePath();
  g.stroke();
}

// ================================================================= 将军棋
// k：第几场。候选按「分出胜负、长度适中、越长越靠前」排好，换一局就往后挪一个。
export async function loadGenerals(getJson, {state, k = 0} = {}) {
  const st = await (state || getJson('/api/state'));
  const list = (st.matches || []).filter((m) => m.playable && (m.rows || []).length === 2);
  if (!list.length) throw new Error('现在没有留着回放帧的将军棋对局');
  const decisive = list.filter((m) => m.rows.some((r) => r.result === '胜'));
  const fit = (m) => (m.turns >= 300 && m.turns <= 1100 ? 1 : 0);
  const order = (decisive.length ? decisive : list).slice().sort((a, b) => fit(b) - fit(a) || b.turns - a.turns);
  const pick = order[k % order.length];

  const data = await getJson(`/api/matches/${encodeURIComponent(pick.id)}/replay`);
  const frames = data.frames || [];
  const n = data.width, N = n * (data.height || n), T = frames.length;
  if (!T || !n || frames[0].cells.length !== N) throw new Error('回放帧的格式对不上');
  // 压成定长数组再丢掉原始帧：原始 JSON 是二十万个小对象
  const TER = {plain: 0, mountain: 1, city: 2, general: 3};
  const ter = new Uint8Array(T * N), own = new Int8Array(T * N), army = new Int32Array(T * N);
  const turns = new Int32Array(T);
  for (let f = 0; f < T; f++) {
    const cells = frames[f].cells;
    turns[f] = frames[f].turn ?? f;
    for (let i = 0; i < N; i++) {
      const c = cells[i], j = f * N + i;
      ter[j] = TER[c.terrain] ?? 0; own[j] = c.owner; army[j] = c.army || 0;
    }
  }
  const names = (data.seats || []).map((s) => s.name);
  const win = pick.rows.find((r) => r.result === '胜');
  const frameAt = (t) => Math.min(T - 1, Math.max(0, Math.floor(t)));
  const tally = (t) => {
    const base = frameAt(t) * N, land = [0, 0], troops = [0, 0];
    for (let i = 0; i < N; i++) { const o = own[base + i]; if (o === 0 || o === 1) { land[o]++; troops[o] += army[base + i]; } }
    return {land, troops};
  };

  return {
    game: 'generals', id: pick.id, tag: short(pick.id), count: order.length,
    href: `/ladder/?watch=${encodeURIComponent(pick.id)}`,
    seats: names.map((name, i) => ({name, style: i})),
    versus: names.join(' vs '),
    winner: win ? win.seat : -1,
    result: data.result || pick.result || '',
    total: T - 1, rate: 16, hold: 4,
    clock: (t) => `第 ${turns[frameAt(t)]} / ${turns[T - 1]} 回合`,
    // 图例里的实时数字：占了多少格、手上一共多少兵（占地多不一定赢，兵力突然掉下去才是看点）
    values(t) {
      const {land, troops} = tally(t);
      return land.map((v, i) => `${v} 格 · ${troops[i].toLocaleString('zh-CN')} 兵`);
    },
    // 对波条：黑方占的比例，格数和兵力各算一半
    balance(t) {
      const {land, troops} = tally(t);
      const share = (a) => (a[0] + a[1] ? a[0] / (a[0] + a[1]) : 0.5);
      return 0.5 * share(land) + 0.5 * share(troops);
    },
    draw(g, B, t, C) {
      const {S, x: x0, y: y0} = fitSquare(B), s = S / n, base = frameAt(t) * N;
      const at = (i) => [x0 + (i % n) * s, y0 + Math.floor(i / n) * s];
      // 底格
      g.strokeStyle = C.grid; g.lineWidth = 1; g.beginPath();
      for (let i = 0; i <= n; i++) {
        const p = Math.round(i * s) + 0.5;
        g.moveTo(x0 + p, y0 + 0.5); g.lineTo(x0 + p, y0 + S + 0.5);
        g.moveTo(x0 + 0.5, y0 + p); g.lineTo(x0 + S + 0.5, y0 + p);
      }
      g.stroke();
      // 四层要一眼分开：空地是纸色，山是暖灰底加深色斜线，黑方是偏冷的墨灰实块，红方是淡朱实块
      g.fillStyle = C.mtn;
      for (let i = 0; i < N; i++) if (ter[base + i] === 1) { const [x, y] = at(i); g.fillRect(x + 1, y + 1, s - 1, s - 1); }
      g.strokeStyle = C.mtnLine; g.lineWidth = 1; g.beginPath();
      for (let i = 0; i < N; i++) {
        if (ter[base + i] !== 1) continue;
        const [x, y] = at(i);
        hatch(g, x + 1, y + 1, s - 2, s - 2, Math.max(3, s / 5.5));
      }
      g.stroke();
      for (let i = 0; i < N; i++) {
        const o = own[base + i];
        if (o !== 0 && o !== 1) continue;
        const [x, y] = at(i);
        g.fillStyle = o ? C.fill1 : C.fill0;
        g.fillRect(x + 1, y + 1, s - 1, s - 1);
      }
      // 城：带垛口的框；主城：实心块里一顶皇冠
      for (let i = 0; i < N; i++) {
        const tt = ter[base + i];
        if (tt < 2) continue;
        const [x, y] = at(i), o = own[base + i];
        const col = o === 0 ? C.ink : o === 1 ? C.accent : C.faint;
        if (tt === 3) {
          g.fillStyle = col; g.fillRect(x + s * 0.1, y + s * 0.1, s * 0.8, s * 0.8);
          g.fillStyle = C.bg; crown(g, x + s / 2, y + s * 0.33, s * 0.34);
        } else {
          g.strokeStyle = col; g.lineWidth = Math.max(1.2, s * 0.06); g.lineJoin = 'miter';
          castle(g, x, y, s);
        }
      }
      // 兵力
      if (s < 15) return;
      g.textAlign = 'center'; g.textBaseline = 'middle';
      const fs = Math.min(15, s * 0.33), fsg = Math.min(13, s * 0.27);
      for (let i = 0; i < N; i++) {
        const a = army[base + i], tt = ter[base + i];
        if (a <= 0 || tt === 1) continue;
        const [x, y] = at(i), o = own[base + i];
        const txt = a >= 1000 ? `${(a / 1000).toFixed(a >= 10000 ? 0 : 1)}k` : String(a);
        if (tt === 3) { g.font = `700 ${fsg}px ${C.font}`; g.fillStyle = C.bg; g.fillText(txt, x + s / 2, y + s * 0.66); continue; }
        g.font = `600 ${tt === 2 ? fs * 0.9 : fs}px ${C.font}`;
        g.fillStyle = o === 0 ? C.ink : o === 1 ? C.accentText : C.faint;
        g.fillText(txt, x + s / 2, y + (tt === 2 ? s * 0.6 : s / 2 + 0.5));
      }
    },
  };
}

// ================================================================= 坦克大战
export async function loadTanks(getJson, {k = 0} = {}) {
  const list = ((await getJson('/api/tanks/brawl/matches?limit=60')).matches || []).filter((m) => m.playable);
  if (!list.length) throw new Error('现在没有能回放的坦克对局');
  const order = list.slice().sort((a, b) => String(b.at).localeCompare(String(a.at)));
  const pick = order[k % order.length];
  const data = await getJson(`/api/tanks/brawl/replay?id=${encodeURIComponent(pick.id)}`);
  const frames = data.frames || [];
  if (!frames.length) throw new Error('这场坦克对局没有帧');
  const n = data.width || 26;
  const SIDES = ['A', 'B', 'C', 'D'];
  const seats = SIDES.map((side) => (data.seats || []).find((s) => s.side === side)).filter(Boolean);
  const events = (data.events || []).filter((e) => e.x >= 0);
  const pickEv = (...kinds) => events.filter((e) => kinds.includes(e.kind));
  const deaths = pickEv('death', 'eliminated'), hits = pickEv('hit', 'armorHit'), fires = pickEv('fire'), bricks = pickEv('brick');
  const total = frames[frames.length - 1].tick;
  const winner = seats.findIndex((s) => s.rank === 1);
  const DIRS = [[0, -1], [1, 0], [0, 1], [-1, 0]];
  const idx = (t) => {
    let lo = 0, hi = frames.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (frames[mid].tick <= t) lo = mid; else hi = mid - 1; }
    return lo;
  };
  const recent = (list, t, span) => list.filter((e) => e.tick <= t && t - e.tick < span);
  // 足迹：每帧取车身中点（车身占 2×2）和车头方向，复活或一帧跳太远就断成新的一段
  const trails = SIDES.map(() => []), cur = SIDES.map(() => null);
  for (const f of frames) {
    SIDES.forEach((side, s) => {
      const tk = f.tanks && f.tanks[side];
      if (!tk || !tk.onField) { cur[s] = null; return; }
      let seg = cur[s];
      const L = seg ? seg.length : 0;
      if (!seg || Math.abs(tk.x + 1 - seg[L - 4]) + Math.abs(tk.y + 1 - seg[L - 3]) > 6) { seg = cur[s] = []; trails[s].push(seg); }
      seg.push(tk.x + 1, tk.y + 1, f.tick, tk.dir);
    });
  }
  // 两帧之间按格子走：先横后竖还是先竖后横，看后一帧车头朝哪（最后一段顺着车头）。
  // 返回走到 q 处的位置和那一刻的朝向
  const along = (ax, ay, bx, by, dirB, q) => {
    const horiz = dirB === 1 || dirB === 3;
    const ex = horiz ? ax : bx, ey = horiz ? by : ay;
    const l1 = Math.abs(ex - ax) + Math.abs(ey - ay), l2 = Math.abs(bx - ex) + Math.abs(by - ey);
    const facing = (dx, dy, fb) => (dx > 0 ? 1 : dx < 0 ? 3 : dy > 0 ? 2 : dy < 0 ? 0 : fb);
    const d = q * (l1 + l2);
    if (l1 && d <= l1) return [ax + (ex - ax) * d / l1, ay + (ey - ay) * d / l1, facing(ex - ax, ey - ay, dirB), ex, ey];
    const r = l2 ? (d - l1) / l2 : 1;
    return [ex + (bx - ex) * r, ey + (by - ey) * r, dirB, ex, ey];
  };
  const WIN = 80; // 足迹只留最近这么多拍，越旧越淡
  // 子弹在两帧之间插值：下一帧里找同一个主人、同一个方向、在同一条射线上往前走了的那颗
  const ahead = (b, z, d) => (d[0] ? z.y === b.y && Math.sign(z.x - b.x) === d[0] : z.x === b.x && Math.sign(z.y - b.y) === d[1])
    && Math.abs(z.x - b.x) + Math.abs(z.y - b.y) <= 14;

  return {
    game: 'tanks', id: pick.id, tag: short(pick.id), count: order.length,
    href: `/tanks/?replay=${encodeURIComponent(pick.id)}`,
    seats: seats.map((s, i) => ({name: s.name, style: i})),
    versus: `${seats.length} 人混战`,
    winner, result: data.result || pick.result || '',
    total, rate: 12, hold: 4,
    clock: (t) => `第 ${Math.min(total, Math.floor(t))} / ${total} 拍`,
    values(t) {
      const f = frames[idx(t)];
      return seats.map((s) => {
        const sc = f.scores && f.scores[s.side];
        if (!sc) return '';
        return sc.status === 'eliminated' ? `${sc.points} 分 · 出局` : `${sc.points} 分`;
      });
    },
    draw(g, B, t, C) {
      const {S, x: x0, y: y0} = fitSquare(B), u = S / n;
      const i = idx(t), A = frames[i], Z = frames[i + 1] || A;
      const k = Z.tick > A.tick ? clamp01((t - A.tick) / (Z.tick - A.tick)) : 0;
      const P = (cx, cy) => [x0 + cx * u, y0 + cy * u];
      g.strokeStyle = C.grid; g.lineWidth = 1; g.strokeRect(x0 + 0.5, y0 + 0.5, S - 1, S - 1);
      // 方格纸：每两格一个小点，空地不至于一片白
      g.fillStyle = C.grid;
      for (let y = 2; y < n; y += 2) for (let x = 2; x < n; x += 2) g.fillRect(x0 + x * u - 1, y0 + y * u - 1, 2, 2);
      // 地形：砖是两块半砖，钢是实心块，河是两道细线，草是几粒点
      const map = A.map || [];
      const cell = (x, y) => (map[y] || [])[x];
      g.fillStyle = C.brick;
      for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
        if (cell(x, y) !== 1) continue;
        const [px, py] = P(x, y);
        g.fillRect(px + u * 0.06, py + u * 0.06, u * 0.88, u * 0.4);
        g.fillRect(px + u * 0.06, py + u * 0.54, u * 0.88, u * 0.4);
      }
      // 钢块连成一整片：所有格子放进同一条路径一次填，半透明叠两遍会在格缝处出深线
      g.fillStyle = C.steel; g.beginPath();
      for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (cell(x, y) === 2) g.rect(x0 + x * u - 0.25, y0 + y * u - 0.25, u + 0.5, u + 0.5);
      g.fill();
      g.strokeStyle = C.hatch; g.lineWidth = 1; g.beginPath();
      for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
        if (cell(x, y) !== 3) continue;
        const [px, py] = P(x, y);
        g.moveTo(px, py + u * 0.35); g.lineTo(px + u, py + u * 0.35); g.moveTo(px, py + u * 0.7); g.lineTo(px + u, py + u * 0.7);
      }
      g.stroke();
      g.fillStyle = C.hatch;
      for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
        if (cell(x, y) !== 4) continue;
        const [px, py] = P(x, y), r = Math.max(0.8, u * 0.07);
        g.fillRect(px + u * 0.22, py + u * 0.28, r * 2, r * 2);
        g.fillRect(px + u * 0.66, py + u * 0.44, r * 2, r * 2);
        g.fillRect(px + u * 0.38, py + u * 0.74, r * 2, r * 2);
      }
      // 缩圈：圈外打斜线，圈边一道朱色虚线
      const zone = A.arena && A.arena.safeZone;
      if (zone && zone.min > 0) {
        const lo = zone.min * u, hi = (zone.max + 1) * u, step = Math.max(4, u * 0.55);
        g.strokeStyle = C.hatch; g.beginPath();
        hatch(g, x0, y0, S, lo, step); hatch(g, x0, y0 + hi, S, S - hi, step);
        hatch(g, x0, y0 + lo, lo, hi - lo, step); hatch(g, x0 + hi, y0 + lo, S - hi, hi - lo, step);
        g.stroke();
        g.save(); g.setLineDash([4, 4]); g.strokeStyle = C.accent; g.globalAlpha = 0.7;
        g.strokeRect(x0 + lo + 0.5, y0 + lo + 0.5, hi - lo - 1, hi - lo - 1); g.restore();
      }
      // 补给箱：2×2 的空心框加十字，落地后填一层淡底
      const sup = A.arena && A.arena.supply;
      if (sup) {
        const [sx, sy] = P(sup.x, sup.y), w = u * 2;
        if (sup.available) { g.fillStyle = C.fill0; g.fillRect(sx + 2, sy + 2, w - 4, w - 4); }
        g.strokeStyle = C.ink; g.lineWidth = 1; g.strokeRect(sx + 2.5, sy + 2.5, w - 5, w - 5);
        g.beginPath(); g.moveTo(sx + w / 2, sy + w * 0.3); g.lineTo(sx + w / 2, sy + w * 0.7); g.moveTo(sx + w * 0.3, sy + w / 2); g.lineTo(sx + w * 0.7, sy + w / 2); g.stroke();
      }
      // 足迹：最近几秒走过的路，沿格子横竖折，越旧越淡；实心的两席画实线，空心的两席画虚线
      g.lineJoin = 'round'; g.lineCap = 'round'; g.lineWidth = Math.max(1, u * 0.12);
      for (let s = 0; s < 4; s++) {
        g.strokeStyle = hue(C, s);
        g.setLineDash(hollow(s) ? [u * 0.4, u * 0.32] : []);
        for (const seg of trails[s]) {
          if (seg[2] > t || seg[seg.length - 2] < t - WIN) continue;
          for (let j = 4; j < seg.length; j += 4) {
            const ta = seg[j - 2], tb = seg[j + 2];
            if (ta > t) break;
            if (tb < t - WIN) continue;
            const q = tb > t ? clamp01((t - ta) / (tb - ta)) : 1;
            const [bx, by, , ex, ey] = along(seg[j - 4], seg[j - 3], seg[j], seg[j + 1], seg[j + 3], q);
            const d1 = Math.abs(ex - seg[j - 4]) + Math.abs(ey - seg[j - 3]), dq = q * (d1 + Math.abs(seg[j] - ex) + Math.abs(seg[j + 1] - ey));
            g.globalAlpha = 0.5 * clamp01(1 - (t - Math.min(t, tb)) / WIN);
            g.beginPath();
            const [ax, ay] = P(seg[j - 4], seg[j - 3]); g.moveTo(ax, ay);
            if (dq > d1) { const [mx, my] = P(ex, ey); g.lineTo(mx, my); }
            const [cx, cy] = P(bx, by); g.lineTo(cx, cy);
            g.stroke();
          }
        }
      }
      g.setLineDash([]); g.globalAlpha = 1;
      // 砖被打碎：几粒碎屑往外散
      g.fillStyle = C.faint;
      for (const e of recent(bricks, t, 16)) {
        const a = (t - e.tick) / 16, [cx, cy] = P(e.x + 0.5, e.y + 0.5), r = u * (0.3 + a * 0.9);
        g.globalAlpha = 0.7 * (1 - a);
        for (let m = 0; m < 4; m++) { const ang = m * 1.57 + 0.6; g.fillRect(cx + Math.cos(ang) * r - 1.5, cy + Math.sin(ang) * r - 1.5, 3, 3); }
      }
      // 倒下：一圈往外扩，之后留一个淡淡的叉
      g.lineWidth = Math.max(1.5, u * 0.16);
      for (const d of deaths) {
        if (d.tick > t) continue;
        const s = SIDES.indexOf(d.side), age = t - d.tick, [cx, cy] = P(d.x + 1, d.y + 1);
        g.strokeStyle = hue(C, s);
        if (age < 24) { g.globalAlpha = 0.7 * (1 - age / 24); g.beginPath(); g.arc(cx, cy, u * (0.8 + 2 * age / 24), 0, TAU); g.stroke(); }
        g.globalAlpha = 0.25 + 0.6 * clamp01(1 - age / 40);
        g.beginPath(); cross(g, cx, cy, u * 0.55); g.stroke();
      }
      // 中弹：一个小圈闪开
      g.lineWidth = 1.5;
      for (const e of recent(hits, t, 14)) {
        const a = (t - e.tick) / 14, [cx, cy] = P(e.x + 0.5, e.y + 0.5);
        g.strokeStyle = hue(C, SIDES.indexOf(e.side)); g.globalAlpha = 0.8 * (1 - a);
        g.beginPath(); g.arc(cx, cy, u * (0.45 + a * 1.1), 0, TAU); g.stroke();
      }
      // 开火：枪口一个四角小星
      g.lineWidth = Math.max(1, u * 0.1);
      for (const e of recent(fires, t, 5)) {
        const a = (t - e.tick) / 5, [cx, cy] = P(e.x + 0.5, e.y + 0.5), r = u * (0.25 + 0.3 * a);
        g.strokeStyle = hue(C, SIDES.indexOf(e.side)); g.globalAlpha = 1 - a;
        g.beginPath(); g.moveTo(cx - r, cy); g.lineTo(cx + r, cy); g.moveTo(cx, cy - r); g.lineTo(cx, cy + r); g.stroke();
      }
      g.globalAlpha = 1;
      // 子弹：插值后的位置加一截曳光
      for (const b of A.bullets || []) {
        const s = SIDES.indexOf(b.owner), d = DIRS[b.dir] || DIRS[0];
        const z = (Z.bullets || []).find((q) => q.owner === b.owner && q.dir === b.dir && ahead(b, q, d));
        if (!z && k > 0.5) continue;
        const bx = z ? b.x + (z.x - b.x) * k : b.x, by = z ? b.y + (z.y - b.y) * k : b.y;
        const [cx, cy] = P(bx + 0.5, by + 0.5);
        g.strokeStyle = hue(C, s); g.lineWidth = Math.max(1, u * 0.12); g.globalAlpha = 0.45;
        g.beginPath(); g.moveTo(cx - d[0] * u * 1.6, cy - d[1] * u * 1.6); g.lineTo(cx, cy); g.stroke();
        g.globalAlpha = 1; g.fillStyle = hue(C, s);
        g.beginPath(); g.arc(cx, cy, Math.max(1.6, u * 0.2), 0, TAU); g.fill();
      }
      // 坦克：车身两侧是履带（顺着车头方向），中间挖一个炮塔孔，再伸出炮管；
      // 位置在两帧之间插值，一次跳太远（复活）就不插
      for (let s = 0; s < 4; s++) {
        const side = SIDES[s], a = A.tanks && A.tanks[side], z = Z.tanks && Z.tanks[side];
        if (!a || !a.onField) continue;
        let x = a.x, y = a.y, dir = a.dir;
        if (z && z.onField && Math.abs(z.x - a.x) + Math.abs(z.y - a.y) <= 6) [x, y, dir] = along(a.x, a.y, z.x, z.y, z.dir, k);
        const [px, py] = P(x, y), w = u * 2, col = hue(C, s), cx = px + u, cy = py + u;
        const hp = a.maxHp ? clamp01(a.hp / a.maxHp) : 1, m = u * 0.12, tw = u * 0.36, vert = dir === 0 || dir === 2;
        g.globalAlpha = 0.55 + 0.45 * hp;
        g.fillStyle = hollow(s) ? C.bg : col; g.fillRect(px + m, py + m, w - 2 * m, w - 2 * m);
        g.strokeStyle = hollow(s) ? col : C.bg; g.lineWidth = Math.max(1, u * 0.1);
        g.beginPath();
        if (vert) { g.moveTo(px + m + tw, py + m); g.lineTo(px + m + tw, py + w - m); g.moveTo(px + w - m - tw, py + m); g.lineTo(px + w - m - tw, py + w - m); }
        else { g.moveTo(px + m, py + m + tw); g.lineTo(px + w - m, py + m + tw); g.moveTo(px + m, py + w - m - tw); g.lineTo(px + w - m, py + w - m - tw); }
        g.stroke();
        if (hollow(s)) { g.lineWidth = Math.max(1.5, u * 0.16); g.strokeRect(px + m, py + m, w - 2 * m, w - 2 * m); }
        g.fillStyle = hollow(s) ? col : C.bg; g.beginPath(); g.arc(cx, cy, u * 0.28, 0, TAU); g.fill();
        const d = DIRS[dir] || DIRS[0];
        g.strokeStyle = col; g.lineWidth = Math.max(2, u * 0.3); g.lineCap = 'butt';
        g.beginPath(); g.moveTo(cx + d[0] * u * 0.28, cy + d[1] * u * 0.28); g.lineTo(cx + d[0] * u * 1.45, cy + d[1] * u * 1.45); g.stroke();
        if (a.invincibleTicks > 0) {
          g.save(); g.setLineDash([3, 3]); g.lineWidth = 1; g.globalAlpha = 0.6;
          g.strokeRect(px - 1.5, py - 1.5, w + 3, w + 3); g.restore();
        }
        g.globalAlpha = 1;
      }
    },
  };
}

// ================================================================= 迷宫坦克
export async function loadMaze(getJson, {k = 0} = {}) {
  const list = ((await getJson('/api/maze/duel/matches?limit=24')).matches || []).filter((m) => m.playable);
  if (!list.length) throw new Error('现在没有能回放的迷宫坦克对局');
  // 挑打得最热闹的排前面：击杀多，反弹击杀加倍
  const fun = (m) => {
    const f = m.seats.map((s) => s.fight || {});
    const sum = (key) => f.reduce((a, x) => a + (x[key] || 0), 0);
    return sum('kills') + 3 * sum('bounceKills') - sum('selfKills');
  };
  const order = list.slice().sort((a, b) => fun(b) - fun(a));
  const pick = order[k % order.length];
  const [pl, en, data] = await Promise.all([
    import('/maze/player.js'), import('/maze-engine/engine/engine.js'),
    getJson(`/api/maze/replay?id=${encodeURIComponent(pick.id)}`),
  ]);
  const player = new pl.ReplayPlayer(data.replay);
  if (!player.timeline.verified) throw new Error(`回放校验没通过：${player.timeline.reason}`);
  const R = en.RULES, tl = player.timeline;
  const names = (data.match && data.match.seats || pick.seats).map((s) => s.name);
  const winner = data.match && Number.isInteger(data.match.winner) ? data.match.winner : (pick.winner ?? -1);

  // 弹道：飞行中的子弹只记拐点（直线段不用存中间点；导弹会拐弯，隔几拍记一次），
  // 落地以后整条留在图上，一回合结束才清掉。车辙：每辆车隔几拍记一个点，也是一回合一清。
  let live = new Map(), dead = [], marks = [], ruts = [];
  const clear = () => { live = new Map(); dead = []; marks = []; ruts = []; };
  const reset = () => { player.seek(0); clear(); };
  function stepTo(target) {
    target = Math.min(player.total, Math.floor(target));
    if (target < player.tick) reset();
    let budget = 600;
    while (player.tick < target && budget-- > 0) {
      const evs = player.advance(), st = player.state;
      for (const e of evs) {
        if (e.type === 'roundStart') clear();
        else if (e.type === 'kill') { const v = st.tanks[e.victim]; if (v) marks.push({x: v.x, y: v.y, seat: e.victim, tick: player.tick}); }
      }
      if (player.tick % 5 === 0) {
        for (const tk of st.tanks) {
          if (!tk.alive) continue;
          const r = ruts[tk.seat] || (ruts[tk.seat] = []);
          r.push(tk.x, tk.y);
        }
      }
      const seen = new Set();
      for (const sh of st.shots) {
        seen.add(sh.id);
        let tr = live.get(sh.id);
        if (!tr) { tr = {owner: sh.owner, pts: [sh.x, sh.y], wb: sh.wb || 0, n: 0}; live.set(sh.id, tr); }
        else if ((sh.wb || 0) !== tr.wb || (sh.kind === 'missile' && ++tr.n % 4 === 0)) { tr.pts.push(sh.x, sh.y); tr.wb = sh.wb || 0; }
        tr.hx = sh.x; tr.hy = sh.y;
      }
      for (const [id, tr] of live) if (!seen.has(id)) { if (tr.hx !== undefined) tr.pts.push(tr.hx, tr.hy); dead.push(tr); live.delete(id); }
    }
  }
  const roundOf = (t) => tl.rounds.findIndex((r) => t >= r.start && t <= r.end) + 1 || tl.rounds.length;
  const fmt = (ticks) => { const s = Math.floor(ticks / R.tps); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
  const line = (g, p, hx, hy) => {
    g.beginPath(); g.moveTo(p[0], p[1]);
    for (let i = 2; i < p.length; i += 2) g.lineTo(p[i], p[i + 1]);
    if (hx !== undefined) g.lineTo(hx, hy);
    g.stroke();
  };
  // 弹道的拐点（反弹点）画成小圆点，像工程图上的节点
  const knots = (g, p, r) => { for (let i = 2; i < p.length - 2; i += 2) { g.moveTo(p[i] + r, p[i + 1]); g.arc(p[i], p[i + 1], r, 0, TAU); } };

  return {
    game: 'maze', id: pick.id, tag: short(pick.id), count: order.length,
    href: `/maze/?replay=${encodeURIComponent(pick.id)}`,
    seats: names.map((name, i) => ({name, style: i})),
    versus: names.join(' vs '),
    winner, result: (data.match && data.match.scores) ? `${names[0]} ${data.match.scores[0]} : ${data.match.scores[1]} ${names[1]}` : '',
    total: player.total, rate: R.tps, hold: 4,
    reset,
    clock: (t) => `第 ${roundOf(t)} / ${tl.rounds.length} 回合 · ${fmt(t)}`,
    // 图例里的实时数字：已经赢下的回合
    values(t) {
      const won = names.map(() => 0);
      for (const r of tl.rounds) if (r.end <= t && Number.isInteger(r.winner) && r.winner >= 0) won[r.winner]++;
      return won.map((v) => `${v} 回合`);
    },
    draw(g, B, t, C) {
      stepTo(t);
      const st = player.state, m = st.maze, W = m.cols * m.cell, H = m.rows * m.cell;
      const sc = Math.min(B.w / W, B.h / H);
      g.save();
      g.translate(Math.round(B.x + (B.w - W * sc) / 2), Math.round(B.y + (B.h - H * sc) / 2));
      g.scale(sc, sc);
      const px = 1 / sc;
      // 格点
      g.fillStyle = C.grid;
      for (let r = 0; r <= m.rows; r++) for (let c = 0; c <= m.cols; c++) g.fillRect(c * m.cell - 1.5 * px, r * m.cell - 1.5 * px, 3 * px, 3 * px);
      g.lineJoin = 'round'; g.lineCap = 'round';
      // 车辙：这一回合每辆车走过的路，细虚线
      g.lineWidth = 1.2 * px; g.setLineDash([5 * px, 6 * px]); g.globalAlpha = 0.4;
      ruts.forEach((r, s) => { if (r && r.length >= 4) { g.strokeStyle = hue(C, s); line(g, r); } });
      g.setLineDash([]); g.globalAlpha = 1;
      // 落地的弹道（淡）和飞行中的弹道（深），拐点都点一个小圆
      g.lineWidth = px;
      for (const tr of dead) { g.strokeStyle = tr.owner ? C.trail1 : C.trail0; line(g, tr.pts); }
      for (const o of [0, 1]) { g.fillStyle = o ? C.trail1 : C.trail0; g.beginPath(); for (const tr of dead) if (tr.owner === o) knots(g, tr.pts, 1.8); g.fill(); }
      g.lineWidth = 1.4 * px;
      for (const tr of live.values()) {
        g.strokeStyle = tr.owner ? C.live1 : C.live0; line(g, tr.pts, tr.hx, tr.hy);
        g.fillStyle = g.strokeStyle; g.beginPath(); knots(g, [...tr.pts, tr.hx, tr.hy], 2.6); g.fill();
      }
      // 激光
      for (const b of st.beams || []) {
        g.strokeStyle = hue(C, b.owner); g.globalAlpha = clamp01(b.ttl / R.laserShowTicks); g.lineWidth = 2.5 * px;
        line(g, b.pts || b.points || []);
      }
      g.globalAlpha = 1;
      // 墙
      g.fillStyle = C.wall;
      for (const w of m.walls) g.fillRect(w[0], w[1], w[2] - w[0], w[3] - w[1]);
      // 武器箱：一个转 45° 的小空心方块
      g.strokeStyle = C.faint; g.lineWidth = 1.5 * px;
      for (const c of st.crates || []) {
        const r = R.crateRadius * 0.7;
        g.beginPath(); g.moveTo(c.x, c.y - r); g.lineTo(c.x + r, c.y); g.lineTo(c.x, c.y + r); g.lineTo(c.x - r, c.y); g.closePath(); g.stroke();
      }
      // 地雷
      for (const mn of st.mines || []) {
        g.strokeStyle = hue(C, mn.owner); g.lineWidth = 1.5 * px;
        g.beginPath(); g.arc(mn.x, mn.y, R.mineRadius * 0.5, 0, TAU); g.stroke();
        g.fillStyle = hue(C, mn.owner); g.beginPath(); g.arc(mn.x, mn.y, 2, 0, TAU); g.fill();
      }
      // 击杀：先一圈往外扩，之后留一个叉
      for (const k2 of marks) {
        const age = player.tick - k2.tick;
        g.strokeStyle = hue(C, k2.seat);
        if (age < 40) { g.lineWidth = 2 * px; g.globalAlpha = 0.7 * (1 - age / 40); g.beginPath(); g.arc(k2.x, k2.y, 12 + age * 1.1, 0, TAU); g.stroke(); }
        g.lineWidth = 2.2 * px; g.globalAlpha = 0.55; g.beginPath(); cross(g, k2.x, k2.y, 8); g.stroke();
      }
      g.globalAlpha = 1;
      // 坦克：实心车身，两条履带缝，炮塔挖一个纸色的孔，再伸出炮管
      const L = R.tankLength, Wd = R.tankWidth;
      for (const tk of st.tanks) {
        if (!tk.alive) continue;
        const col = hue(C, tk.seat);
        g.save(); g.translate(tk.x, tk.y); g.rotate(tk.heading * TAU / R.ang);
        g.fillStyle = col;
        g.fillRect(-L / 2, -Wd / 2, L, Wd);
        g.fillRect(0, -2.3, R.barrelLength + 2, 4.6);
        g.strokeStyle = C.bg; g.lineWidth = 1.3; g.lineCap = 'butt';
        g.beginPath();
        g.moveTo(-L / 2 + 1.5, -Wd / 2 + 4.5); g.lineTo(L / 2 - 1.5, -Wd / 2 + 4.5);
        g.moveTo(-L / 2 + 1.5, Wd / 2 - 4.5); g.lineTo(L / 2 - 1.5, Wd / 2 - 4.5);
        g.stroke();
        g.fillStyle = C.bg; g.beginPath(); g.arc(-1, 0, 4.2, 0, TAU); g.fill();
        g.restore();
      }
      // 子弹头
      for (const sh of st.shots) {
        g.fillStyle = hue(C, sh.owner);
        g.beginPath(); g.arc(sh.x, sh.y, Math.max(2.4, sh.r || 3), 0, TAU); g.fill();
      }
      g.restore();
    },
  };
}

export const LOADERS = {generals: loadGenerals, tanks: loadTanks, maze: loadMaze};

// ================================================================= 播放台
// 一块 canvas，按时间推进当前这场回放；放完停几秒再从头。看不见（滚出视口、切走标签页）就不推进。
export class ReplayStage {
  constructor(canvas, {onFrame, reduced = false} = {}) {
    this.cv = canvas; this.g = canvas.getContext('2d');
    this.onFrame = onFrame; this.reduced = reduced;
    this.rp = null; this.t = 0; this.wait = 0; this.last = 0;
    // reserve：HUD 的字在方框上下各占多高，由页面量好了告诉这里，画面避开它们
    this.visible = true; this.C = null; this.reserve = {top: 56, bottom: 54};
    this.resize = this.resize.bind(this);
    new ResizeObserver(this.resize).observe(canvas);
    new IntersectionObserver(([e]) => { this.visible = e.isIntersecting; }).observe(canvas);
    this.resize();
    this.loop = this.loop.bind(this);
    requestAnimationFrame(this.loop);
  }
  setColors(C) { this.C = C; this.paint(); }
  resize() {
    const dpr = Math.min(2, devicePixelRatio || 1), r = this.cv.getBoundingClientRect();
    this.w = r.width; this.h = r.height;
    this.cv.width = Math.max(1, Math.round(r.width * dpr)); this.cv.height = Math.max(1, Math.round(r.height * dpr));
    this.dpr = dpr; this.paint();
  }
  // 换场和从头再放时整块淡出淡入（canvas 的 CSS opacity，不和画面里各自的透明度打架）
  fade(on) { this.cv.style.opacity = on ? '1' : '0'; }
  show(rp) {
    this.rp = rp; this.wait = 0;
    this.fade(false);
    if (rp) requestAnimationFrame(() => requestAnimationFrame(() => this.fade(true)));
    if (rp) {
      rp.reset?.();
      // 减少动态效果：不自动播，停在终盘前一点，画面上有足够的内容
      this.t = this.reduced ? Math.floor(rp.total * 0.7) : 0;
    }
    this.paint();
  }
  loop(now) {
    requestAnimationFrame(this.loop);
    const dt = Math.min(0.1, (now - (this.last || now)) / 1000);
    this.last = now;
    if (!this.rp || !this.visible || document.hidden) return;
    if (!this.reduced) {
      if (this.t < this.rp.total) this.t = Math.min(this.rp.total, this.t + dt * this.rp.rate);
      else {
        this.wait += dt;
        if (this.wait > this.rp.hold - 0.6) this.fade(false);
        if (this.wait > this.rp.hold) { this.wait = 0; this.rp.reset?.(); this.t = 0; this.fade(true); }
      }
    }
    this.paint();
  }
  paint() {
    const {g, C, rp} = this;
    if (!C) return;
    g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    g.clearRect(0, 0, this.w, this.h);
    if (!rp) return;
    const side = this.w < 520 ? 12 : 22, {top, bottom} = this.reserve;
    const B = {x: side, y: top, w: this.w - side * 2, h: this.h - top - bottom};
    if (B.w < 40 || B.h < 40) return;
    g.globalAlpha = 1;
    try { rp.draw(g, B, this.t, C); } catch (e) { console.warn('回放画不出来', e); this.rp = null; return; }
    g.globalAlpha = 1;
    this.onFrame?.(this.t, rp);
  }
}
