// 坦克大战的战场渲染器：从上一代项目（show1 坦克包 app/tanks/render.mjs + presentation.mjs）搬过来，
// 画法、动画和特效保持原样。为了在别处复用，只加了三样东西：
//
//   box     画在别人画布里的一块正方形（首页用），不改画布尺寸、不清屏
//   skin    一套可选的「简笔皮肤」：颜色全部换掉；flat 为真时不画投影、渐变和发光，
//           爆炸、烟、开火改成线条画法，震屏按 skin.shake 减弱
//   基地    1v1 拆家的帧带 bases（2×2 基地、耐久、护盾、雷达报警），画在坦克下面
//   时间    这里的回放帧 frames[i] 是「第 i 拍决策前」的局面，第 T 拍发生的事画在
//           第 T 帧和第 T+1 帧之间；上一代引擎的帧是「第 T 拍之后」，所以事件时间整体晚一拍
//
// 画面只从记录下来的帧、弹道和事件采样，不看墙上时钟，同一时刻永远画出同一张图。

// ================================================================ presentation
const VECTORS = [[0, -1], [1, 0], [0, 1], [-1, 0]];
const same = (a, b) => a.x === b.x && a.y === b.y;
export const directionVector = (dir) => VECTORS[dir] || VECTORS[0];

// 子弹在两帧之间沿着记录的弹道连续走，到碰撞点消失（一拍走 3 格）
export function sampleProjectiles(frame, next, blend) {
  if (!next || blend <= 0) return (frame.bullets || []).map((b) => ({...b, trail: 0.55}));
  const paths = next.traces || [];
  // 没有弹道的老回放（抽样存的）就停在记录的位置
  if (!paths.length) return (frame.bullets || []).map((b) => ({...b, trail: 0.35}));
  return paths.flatMap((path) => {
    if (!path.cells.length) return [];
    const last = path.cells[path.cells.length - 1], distance = path.cells.length - 1;
    const survives = (next.bullets || []).some((b) => b.owner === path.owner && b.dir === path.dir && same(b, last));
    const travel = Math.min(distance, Math.max(0, blend) * 3);
    if (!survives && blend * 3 >= distance) return [];
    const i = Math.min(Math.floor(travel), distance), a = path.cells[i], b = path.cells[Math.min(i + 1, distance)];
    const t = travel - i;
    return [{owner: path.owner, dir: path.dir, x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, trail: Math.min(0.9, travel + 0.2)}];
  });
}

function impactPhase(frame, e) {
  const traces = ((frame && frame.traces) || []).filter((path) => path.cells.length
    && same(path.cells[path.cells.length - 1], e) && (e.kind !== 'frag' || path.owner === e.side));
  return traces.length ? Math.min(...traces.map((path) => (path.cells.length - 1) / 3)) : 1;
}

// frames 可以是每拍一帧，也可以是老的抽样帧；after(tick) 找「这一拍之后」的那一帧
export function prepareEffects(replay) {
  const useful = new Set(['fire', 'armorHit', 'zoneHit', 'death', 'frag', 'hit', 'brick', 'respawn', 'repair', 'rapid', 'zone', 'eliminated', 'baseHit', 'base']);
  const frames = replay.frames || [];
  const at = (tick) => {
    let lo = 0, hi = frames.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (frames[mid].tick <= tick) lo = mid; else hi = mid - 1; }
    return lo;
  };
  return (replay.events || [])
    .filter((e) => useful.has(e.kind))
    .map((e, id) => {
      const frame = frames[Math.min(frames.length - 1, at(e.tick) + 1)] || {};
      const tank = frame.tanks && frame.tanks[e.side];
      const phase = e.kind === 'fire' ? 0 : ['armorHit', 'death', 'frag', 'hit', 'brick'].includes(e.kind) ? impactPhase(frame, e) : 1;
      // 事件坐标是子弹碰撞的那一格；车身大小的特效用车的中心
      const centered = ['death', 'respawn', 'repair', 'rapid', 'zoneHit', 'eliminated'].includes(e.kind);
      const trace = (frame.traces || []).find((p) => p.owner === e.side && p.cells.length && same(p.cells[0], e));
      return {
        ...e, id,
        at: Math.max(0, e.tick + phase),
        cx: centered && tank ? tank.x + 1 : e.x + 0.5,
        cy: centered && tank ? tank.y + 1 : e.y + 0.5,
        dir: trace ? trace.dir : tank ? tank.dir : 0,
        final: e.kind === 'death' && tank && tank.lives === 0,
      };
    })
    .sort((a, b) => a.at - b.at || a.id - b.id);
}

export function recentEffects(effects, time) {
  return effects.filter((e) => e.at <= time && (e.at < time || e.tick <= time) && time - e.at < 14);
}

export function battleImpulse(events, time, reduced = false) {
  if (reduced) return {x: 0, y: 0};
  let energy = 0;
  for (const e of events) {
    const age = time - e.at;
    if (age < 0 || age > 2.4) continue;
    const power = e.kind === 'death' || e.kind === 'base' ? 0.12 : e.kind === 'baseHit' ? 0.05 : e.kind === 'armorHit' ? 0.035 : 0;
    energy += power * (1 - age / 2.4) ** 2;
  }
  energy = Math.min(0.14, energy);
  if (!energy) return {x: 0, y: 0};
  return {x: Math.sin(time * 24) * energy, y: Math.cos(time * 31) * energy * 0.65};
}

// ================================================================ 配色
export const COLORS = ['#bc6349', '#568499', '#b49444', '#7c7998'];
const sides = ['A', 'B', 'C', 'D'];
export const PALETTES = {
  paper: {
    ground: '#dddcca', alt: '#d9d8c6', grid: '#4a584a0b',
    brick: '#b88666', brickTop: '#d5b190', mortar: '#795840',
    steel: '#798477', steelTop: '#a8af96',
    water: '#9fbabd', wave: '#d8e8df',
    grass: '#849568', leaf: '#647b4d', text: '#526148',
  },
  ink: {
    ground: '#29372f', alt: '#2c3a31', grid: '#d7dfc407',
    brick: '#9b7358', brickTop: '#c09b73', mortar: '#574d39',
    steel: '#69766a', steelTop: '#93a088',
    water: '#3e646b', wave: '#82a1a1',
    grass: '#536e4b', leaf: '#789263', text: '#afbb9f',
  },
};
// 原版里写死在画法中的颜色，集中到这里；皮肤可以整套换掉
const LOOK = {
  steelShade: '#1d332b30', steelCore: '#263b354a', speck: '#59614a15',
  shadow: '#26372d38', track: '#344039', tread: '#d0cdb177',
  shine: '#ffffff28', vent: '#26362c55', barrel: '#3d4840', barrelShine: '#faf5df80',
  turretRing: '#24332f88', turretShine: '#fff8d657', hitFlash: '#fff3c3', hurtRing: '#fff8d8',
  badge: '#f4f0e4', pipOff: '#38413755',
  captionBg: '#24382eed', captionText: '#fff4d6',
  muzzle: '#fff0aa', muzzleCore: '#fffced', smoke: '#3d4238',
  spark1: '#df914f', spark2: '#fff4c2', ringDeath: '#ae6543', ringHit: '#e5aa62', flash: '#fff9e1',
  zoneFill: '#b3513c32', zoneLine: '#b75f44',
  crate: '#ede8d7', repair: '#577760', rapid: '#9b7834',
  bulletCore: '#fff9da', ink: '#24332f',
};

// ================================================================ 地形
function terrain(ctx, map, u, p, L, tick = 0, simple = false, flat = false) {
  for (let y = 0; y < 26; y++) for (let x = 0; x < 26; x++) {
    const px = x * u, py = y * u, t = map[y][x];
    if (p.ground) { ctx.fillStyle = (x + y) % 2 ? p.ground : p.alt; ctx.fillRect(px, py, u, u); }
    if (t === 1) {
      ctx.fillStyle = p.mortar;
      ctx.fillRect(px + 0.7, py + 0.7, u - 1.4, u - 1.4);
      ctx.fillStyle = p.brick;
      ctx.fillRect(px + 1.4, py + 1, u - 2.8, u * 0.43);
      ctx.fillRect(px + 1.4, py + u * 0.53, u - 2.8, u * 0.4);
      if (!simple) {
        ctx.fillStyle = p.brickTop;
        ctx.fillRect(px + 1.4, py + 1, u - 2.8, 1.5);
        ctx.fillRect(px + 1.4, py + u * 0.53, u - 2.8, 1);
        ctx.fillStyle = p.mortar;
        ctx.fillRect(px + u * 0.6, py, 1, u * 0.43);
        ctx.fillRect(px + u * 0.3, py + u * 0.5, 1, u * 0.5);
      }
    } else if (t === 2 && flat) {
      // 简笔：浅灰底 + 中灰框 + 一组对角交叉细线，像图纸里的钢构图例，不做高光倒角
      ctx.fillStyle = p.steel;
      ctx.fillRect(px + 0.5, py + 0.5, u - 1, u - 1);
      ctx.strokeStyle = p.steelTop;
      ctx.lineWidth = 1;
      ctx.strokeRect(px + 1, py + 1, u - 2, u - 2);
      ctx.strokeStyle = L.steelLine;
      ctx.lineWidth = 0.7;
      ctx.beginPath();
      ctx.moveTo(px + 2, py + 2); ctx.lineTo(px + u - 2, py + u - 2);
      ctx.moveTo(px + u - 2, py + 2); ctx.lineTo(px + 2, py + u - 2);
      ctx.stroke();
    } else if (t === 2) {
      if (!flat) { ctx.fillStyle = L.steelShade; ctx.fillRect(px + 2, py + 3, u - 2, u - 2); }
      ctx.fillStyle = p.steel;
      ctx.fillRect(px + 0.6, py + 0.6, u - 2, u - 2);
      ctx.fillStyle = p.steelTop;
      ctx.fillRect(px + 0.6, py + 0.6, u - 2, Math.max(1, u * 0.13));
      if (!simple) { ctx.fillStyle = L.steelCore; ctx.fillRect(px + u * 0.25, py + u * 0.27, u * 0.5, u * 0.47); }
    } else if (t === 3) {
      ctx.fillStyle = p.water;
      ctx.fillRect(px, py, u, u);
      ctx.strokeStyle = p.wave;
      ctx.lineWidth = Math.max(0.7, u * 0.045);
      if (!simple) for (let k = 0; k < 2; k++) {
        const offset = Math.sin(tick * 0.06 + x + y) * u * 0.05;
        ctx.beginPath();
        ctx.moveTo(px + u * 0.12, py + u * (0.3 + k * 0.4) + offset);
        ctx.lineTo(px + u * 0.7, py + u * (0.3 + k * 0.4) + offset);
        ctx.stroke();
      }
    } else if (t === 4 && flat) {
      // 简笔：建筑图纸里的绿地图例，三笔极细的斜向短撇，错开排
      if (p.grass) { ctx.fillStyle = p.grass; ctx.fillRect(px, py, u, u); }
      ctx.strokeStyle = p.leaf;
      ctx.lineWidth = 0.8;
      ctx.lineCap = 'round';
      ctx.beginPath();
      for (const [a, b] of [[0.2, 0.32], [0.58, 0.24], [0.36, 0.66], [0.74, 0.62]]) {
        ctx.moveTo(px + u * a, py + u * (b + 0.14)); ctx.lineTo(px + u * (a + 0.14), py + u * b);
      }
      ctx.stroke();
      ctx.lineCap = 'butt';
    } else if (t === 4) {
      ctx.fillStyle = p.grass;
      ctx.globalAlpha = 0.65;
      ctx.fillRect(px, py, u, u);
      ctx.globalAlpha = 1;
      if (!simple) {
        ctx.strokeStyle = p.leaf;
        ctx.lineWidth = Math.max(1, u * 0.065);
        for (let k = 0; k < 3; k++) {
          const xx = px + u * (0.18 + k * 0.3);
          ctx.beginPath();
          ctx.moveTo(xx - u * 0.09, py + u * 0.35);
          ctx.lineTo(xx, py + u * 0.69);
          ctx.lineTo(xx + u * 0.08, py + u * 0.22);
          ctx.stroke();
        }
      }
    } else if (!simple && (x * 13 + y * 7) % 11 === 0) {
      ctx.fillStyle = L.speck;
      ctx.fillRect(px + u * 0.3, py + u * 0.45, u * 0.08, u * 0.08);
    }
    ctx.strokeStyle = p.grid;
    ctx.lineWidth = 0.5;
    ctx.strokeRect(px, py, u, u);
  }
}

export function drawMini(canvas, map, theme = 'paper') {
  canvas.width = canvas.height = 156;
  terrain(canvas.getContext('2d'), map, 6, PALETTES[theme], LOOK, 0, true);
}

// ================================================================ 渲染器
export function createRenderer(canvas) {
  const ctx = canvas.getContext('2d');
  let u = 20, activeColors = COLORS, combatEvents = [], now = 0, quiet = false;
  let L = LOOK, flat = false, hollow = [], P = PALETTES.paper, showBadges = true;
  function box(x, y, w, h, color, radius = 0) {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, radius);
    ctx.fill();
  }
  function circle(x, y, r, color) {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }
  function tank(id, t, next, blend, selected, dim, focused = false) {
    if (!t || !t.onField) return;
    // 已经炸了就不画车（爆炸开始的那一刻车身消失）
    if (combatEvents.some((e) => e.kind === 'death' && e.side === id && e.tick + 1 > Math.floor(now))) return;
    const seat = sides.indexOf(id), c = activeColors[seat], empty = !!hollow[seat];
    const smooth = next && next.onField && next.lives === t.lives && Math.abs(next.x - t.x) + Math.abs(next.y - t.y) <= 1;
    const x = t.x + (smooth ? (next.x - t.x) * blend : 0), y = t.y + (smooth ? (next.y - t.y) * blend : 0);
    let angle = (t.dir * Math.PI) / 2;
    if (smooth) {
      let d = next.dir - t.dir;
      if (d > 2) d -= 4;
      if (d < -2) d += 4;
      angle += ((d * Math.PI) / 2) * blend;
    }
    const cx = (x + 1) * u, cy = (y + 1) * u;
    const hit = combatEvents.findLast((e) => ['armorHit', 'zoneHit'].includes(e.kind) && e.side === id && now - e.at < 2.5);
    const shot = combatEvents.findLast((e) => e.kind === 'fire' && e.side === id && now - e.at < 1.5);
    const kick = shot && !quiet ? Math.sin(Math.min(1, (now - shot.at) / 1.5) * Math.PI) * u * 0.15 : 0;
    ctx.save();
    ctx.globalAlpha = dim ? 0.34 : 1;
    if (focused) {
      // 主角追踪模式：极克制的四角建筑取景括号，跟着焦点坦克丝滑移动
      const pad = u * 0.3, len = u * 0.48;
      const x0 = x * u - pad, y0 = y * u - pad, w0 = 2 * u + pad * 2, h0 = 2 * u + pad * 2;
      ctx.save();
      ctx.strokeStyle = L.hurtRing || c;
      ctx.lineWidth = Math.max(1.5, u * 0.085);
      ctx.beginPath();
      ctx.moveTo(x0, y0 + len); ctx.lineTo(x0, y0); ctx.lineTo(x0 + len, y0);
      ctx.moveTo(x0 + w0 - len, y0); ctx.lineTo(x0 + w0, y0); ctx.lineTo(x0 + w0, y0 + len);
      ctx.moveTo(x0, y0 + h0 - len); ctx.lineTo(x0, y0 + h0); ctx.lineTo(x0 + len, y0 + h0);
      ctx.moveTo(x0 + w0 - len, y0 + h0); ctx.lineTo(x0 + w0, y0 + h0); ctx.lineTo(x0 + w0, y0 + h0 - len);
      ctx.stroke();
      ctx.restore();
    } else if (selected) {
      ctx.strokeStyle = c;
      ctx.lineWidth = 1.8;
      ctx.setLineDash([u * 0.2, u * 0.16]);
      ctx.strokeRect(x * u - 4, y * u - 4, 2 * u + 8, 2 * u + 8);
      ctx.setLineDash([]);
    }
    if (!flat) {
      ctx.save();
      ctx.translate(cx + u * 0.1, cy + u * 0.13);
      ctx.rotate(angle);
      box(-u * 0.8, -u * 0.8, u * 1.6, u * 1.6, L.shadow, u * 0.14);
      ctx.restore();
    }
    ctx.translate(cx, cy);
    ctx.rotate(angle);
    ctx.translate(0, kick);
    if (flat) {
      // 简笔坦克：四席都是有分量的块面，不靠细线。
      //   履带：四席都是本色实心（朱色席位压深一点），和车身之间留一道纸色缝
      //   车身：实心席位是本色实块；空心席位是本色的淡色块 + 本色粗边，炮塔仍是本色实心，远看还是一整辆车
      const roll = smooth && (next.x !== t.x || next.y !== t.y) ? (blend * 0.64) % 0.32 : 0;
      const track = L.trackOf(c, empty);
      box(-u * 0.88, -u * 0.86, u * 0.36, u * 1.72, track, u * 0.1);
      box(u * 0.52, -u * 0.86, u * 0.36, u * 1.72, track, u * 0.1);
      for (let k = 0; k < 5; k++) {
        box(-u * 0.82, (-0.7 + k * 0.32 + roll) * u, u * 0.24, u * 0.08, L.tread);
        box(u * 0.58, (-0.7 + k * 0.32 + roll) * u, u * 0.24, u * 0.08, L.tread);
      }
      // 车身外面一圈纸色，把车身和履带分开
      box(-u * 0.62, -u * 0.8, u * 1.24, u * 1.6, L.hollowFill, u * 0.16);
      box(-u * 0.56, -u * 0.74, u * 1.12, u * 1.48, empty ? L.tint(c) : c, u * 0.12);
      if (empty) {
        ctx.strokeStyle = c; ctx.lineWidth = Math.max(1.4, u * 0.1);
        ctx.beginPath(); ctx.roundRect(-u * 0.5, -u * 0.68, u * 1.0, u * 1.36, u * 0.09); ctx.stroke();
      }
      // 车尾的散热格栅：两道短横
      ctx.fillStyle = empty ? c : L.shade(c);
      ctx.fillRect(-u * 0.3, u * 0.42, u * 0.6, u * 0.07);
      ctx.fillRect(-u * 0.3, u * 0.55, u * 0.6, u * 0.07);
      // 炮管本色实心；炮塔实心席位是本色实心（一圈纸色细边），空心席位是淡色块 + 本色粗圈，
      // 这样空心车中间是一大块淡色，和实心车远看就分得开，履带和炮管又保住了分量
      box(-u * 0.13, -u * 1.1, u * 0.26, u * 1.1, c, u * 0.04);
      box(-u * 0.17, -u * 1.14, u * 0.34, u * 0.16, c, u * 0.04);
      circle(0, -u * 0.02, u * 0.4, L.hollowFill);
      circle(0, -u * 0.02, u * 0.33, empty ? L.tint(c) : c);
      if (!empty) { ctx.strokeStyle = L.shade(c); ctx.lineWidth = Math.max(1, u * 0.07); ctx.beginPath(); ctx.arc(0, -u * 0.02, u * 0.26, 0, Math.PI * 2); ctx.stroke(); }
      if (empty) { ctx.strokeStyle = c; ctx.lineWidth = Math.max(1.4, u * 0.1); ctx.beginPath(); ctx.arc(0, -u * 0.02, u * 0.29, 0, Math.PI * 2); ctx.stroke(); }
    } else {
      box(-u * 0.87, -u * 0.85, u * 0.34, u * 1.7, L.track, u * 0.08);
      box(u * 0.53, -u * 0.85, u * 0.34, u * 1.7, L.track, u * 0.08);
      for (let k = 0; k < 5; k++) {
        const roll = smooth && (next.x !== t.x || next.y !== t.y) ? (blend * 0.64) % 0.32 : 0;
        box(-u * 0.83, (-0.7 + k * 0.32 + roll) * u, u * 0.25, u * 0.1, L.tread);
        box(u * 0.58, (-0.7 + k * 0.32 + roll) * u, u * 0.25, u * 0.1, L.tread);
      }
      box(-u * 0.57, -u * 0.75, u * 1.14, u * 1.5, c, u * 0.12);
      box(-u * 0.45, -u * 0.65, u * 0.9, u * 0.22, L.shine, u * 0.03);
      box(-u * 0.38, u * 0.43, u * 0.76, u * 0.15, L.vent);
      box(-u * 0.12, -u * 1.08, u * 0.24, u * 1.08, L.barrel, u * 0.03);
      box(-u * 0.07, -u * 1.08, u * 0.07, u * 0.6, L.barrelShine);
      circle(0, 0, u * 0.43, L.turretRing);
      circle(0, -u * 0.035, u * 0.35, c);
      circle(-u * 0.1, -u * 0.14, u * 0.12, L.turretShine);
    }
    if (hit) {
      ctx.globalAlpha = Math.max(0, 1 - (now - hit.at) / 2.5) * 0.7;
      box(-u * 0.58, -u * 0.76, u * 1.16, u * 1.52, L.hitFlash, u * 0.12);
      ctx.globalAlpha = 1;
    }
    ctx.rotate(-angle);
    if (t.invincibleTicks || t.hurtTicks) {
      ctx.strokeStyle = t.hurtTicks ? L.hurtRing : c;
      ctx.lineWidth = u * 0.075;
      if (flat && !t.hurtTicks) ctx.setLineDash([u * 0.25, u * 0.2]);
      ctx.beginPath();
      ctx.arc(0, 0, u * 1.16, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    // 简笔：字母牌放到护盾圈外面，免得被圈切到；实心席位是本色实底反白字，空心席位是描边本色字（和底栏图例一致）
    if (showBadges) {
      const by = flat ? u * 1.3 : u * 0.98;
      box(-u * 0.32, by, u * 0.64, u * 0.65, flat ? (empty ? L.tint(c) : c) : L.badge, u * 0.08);
      if (flat && empty) { ctx.strokeStyle = c; ctx.lineWidth = 1.4; ctx.beginPath(); ctx.roundRect(-u * 0.32, by, u * 0.64, u * 0.65, u * 0.08); ctx.stroke(); }
      ctx.fillStyle = flat && !empty ? L.hollowFill : c;
      ctx.font = `700 ${u * 0.5}px sans-serif`;
      ctx.textAlign = 'center';
      ctx.fillText(id, 0, by + u * 0.5);
    }
    const pips = t.maxHp || 2;
    if (!selected && pips > 1) {
      const pw = 0.84 / pips;
      for (let i = 0; i < pips; i++) {
        const hp = hit ? Math.max(0, (hit.tick + 1 > Math.floor(now) ? next || t : t).hp) : t.hp;
        box((-0.42 + i * pw) * u, -u * 1.34, u * (pw - 0.08), u * 0.1, i < hp ? c : L.pipOff, u * 0.035);
      }
    }
    ctx.restore();
  }
  // 1v1 拆家的基地（2×2，坐标是左上角格）：本色描边的堡垒块，中间一面小旗，朝战场那一侧一排 5 格耐久。
  // 刚挨打时整块闪一下；护盾期间外面一圈虚线框；雷达报警时四角的括号一明一暗；耐久归零画成一块叉掉的废墟。
  function base(id, b) {
    if (!b) return;
    const seat = sides.indexOf(id), c = activeColors[seat] || L.ink;
    const tint = L.tint ? L.tint(c) : c + '38';
    const x = b.x * u, y = b.y * u, s = 2 * u, max = b.maxHp || 5, hp = Math.max(0, b.hp);
    const toField = b.y >= 13 ? -1 : 1;
    ctx.save();
    if (hp <= 0) {
      ctx.globalAlpha = 0.6;
      box(x + u * 0.16, y + u * 0.16, s - u * 0.32, s - u * 0.32, tint, u * 0.1);
      ctx.globalAlpha = 1;
      ctx.strokeStyle = c; ctx.lineWidth = Math.max(1.4, u * 0.12); ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(x + u * 0.45, y + u * 0.45); ctx.lineTo(x + s - u * 0.45, y + s - u * 0.45);
      ctx.moveTo(x + s - u * 0.45, y + u * 0.45); ctx.lineTo(x + u * 0.45, y + s - u * 0.45);
      ctx.stroke();
      ctx.restore();
      return;
    }
    box(x + u * 0.08, y + u * 0.08, s - u * 0.16, s - u * 0.16, L.hollowFill || P.ground || '#fff', u * 0.14);
    box(x + u * 0.18, y + u * 0.18, s - u * 0.36, s - u * 0.36, tint, u * 0.1);
    ctx.strokeStyle = c; ctx.lineWidth = Math.max(1.4, u * 0.1);
    ctx.beginPath(); ctx.roundRect(x + u * 0.22, y + u * 0.22, s - u * 0.44, s - u * 0.44, u * 0.08); ctx.stroke();
    // 旗杆 + 三角旗
    const fx = x + u * 0.74, fy = y + u * 0.52, pole = Math.max(1.2, u * 0.1);
    ctx.fillStyle = c;
    ctx.fillRect(fx, fy, pole, u * 0.98);
    ctx.fillRect(fx - u * 0.16, fy + u * 0.94, u * 0.42, pole);
    ctx.beginPath(); ctx.moveTo(fx + pole, fy); ctx.lineTo(fx + u * 0.66, fy + u * 0.2); ctx.lineTo(fx + pole, fy + u * 0.42); ctx.closePath(); ctx.fill();
    // 耐久：朝战场那一侧
    const by = toField < 0 ? y - u * 0.3 : y + s + u * 0.14, bw = (s - u * 0.3) / max;
    for (let i = 0; i < max; i++) box(x + u * 0.15 + i * bw, by, bw - u * 0.08, u * 0.14, i < hp ? c : L.pipOff, u * 0.03);
    const hit = combatEvents.findLast((e) => e.kind === 'baseHit' && e.side === id && now - e.at < 2);
    if (hit) {
      ctx.globalAlpha = Math.max(0, 1 - (now - hit.at) / 2) * 0.75;
      box(x + u * 0.12, y + u * 0.12, s - u * 0.24, s - u * 0.24, L.hitFlash, u * 0.12);
      ctx.globalAlpha = 1;
    }
    if (b.shieldTicks > 0) {
      ctx.strokeStyle = c; ctx.lineWidth = Math.max(1, u * 0.075);
      ctx.setLineDash([u * 0.25, u * 0.2]);
      ctx.strokeRect(x - u * 0.12, y - u * 0.12, s + u * 0.24, s + u * 0.24);
      ctx.setLineDash([]);
    }
    if (b.alert) {
      const len = u * 0.42, pad = u * 0.22;
      ctx.globalAlpha = quiet ? 0.8 : 0.45 + 0.45 * Math.sin(now * 1.6) ** 2;
      ctx.strokeStyle = L.hurtRing || c; ctx.lineWidth = Math.max(1.2, u * 0.08);
      const x0 = x - pad, y0 = y - pad, w0 = s + pad * 2;
      ctx.beginPath();
      ctx.moveTo(x0, y0 + len); ctx.lineTo(x0, y0); ctx.lineTo(x0 + len, y0);
      ctx.moveTo(x0 + w0 - len, y0); ctx.lineTo(x0 + w0, y0); ctx.lineTo(x0 + w0, y0 + len);
      ctx.moveTo(x0, y0 + w0 - len); ctx.lineTo(x0, y0 + w0); ctx.lineTo(x0 + len, y0 + w0);
      ctx.moveTo(x0 + w0 - len, y0 + w0); ctx.lineTo(x0 + w0, y0 + w0); ctx.lineTo(x0 + w0, y0 + w0 - len);
      ctx.stroke();
    }
    ctx.restore();
  }
  function ring(x, y, radius, color, width) {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.stroke();
  }
  function caption(x, y, text, color, alpha = 1) {
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.font = `600 ${u * 0.49}px MiSans, sans-serif`;
    const w = ctx.measureText(text).width + u * 0.5;
    x = Math.max(w / 2 + u * 0.2, Math.min(26 * u - w / 2 - u * 0.2, x));
    y = Math.max(u * 0.9, Math.min(25.2 * u, y));
    box(x - w / 2, y - u * 0.5, w, u * 0.86, L.captionBg, u * 0.15);
    if (L.captionBorder) {
      ctx.strokeStyle = L.captionBorder;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(x - w / 2 + 0.5, y - u * 0.5 + 0.5, w - 1, u * 0.86 - 1, u * 0.15);
      ctx.stroke();
    }
    box(x - w / 2, y - u * 0.5, u * 0.1, u * 0.86, color, u * 0.03);
    ctx.fillStyle = L.captionText;
    ctx.textAlign = 'center';
    ctx.fillText(text, x, y + u * 0.1);
    ctx.restore();
  }
  // 简笔皮肤的放射线：开火、爆炸的闪光都用它
  function rays(x, y, r0, r1, n, rot, color, width) {
    ctx.strokeStyle = color; ctx.lineWidth = width; ctx.lineCap = 'round';
    ctx.beginPath();
    for (let k = 0; k < n; k++) {
      const a = rot + (k * Math.PI * 2) / n;
      ctx.moveTo(x + Math.cos(a) * r0, y + Math.sin(a) * r0);
      ctx.lineTo(x + Math.cos(a) * r1, y + Math.sin(a) * r1);
    }
    ctx.stroke();
    ctx.lineCap = 'butt';
  }
  function effect(e) {
    const age = now - e.at;
    if (age < 0 || e.x < 0 || e.y < 0) return;
    const x = e.cx * u, y = e.cy * u, c = activeColors[sides.indexOf(e.side)] || L.spark1;
    ctx.save();
    if (e.kind === 'fire' && age < 1.4) {
      const p = age / 1.4;
      ctx.globalAlpha = (1 - p) * 0.9;
      ctx.translate(x, y);
      ctx.rotate((e.dir * Math.PI) / 2);
      if (flat) {
        // 枪口：朝前的三笔短线
        ctx.strokeStyle = L.muzzle; ctx.lineWidth = Math.max(1, u * 0.08); ctx.lineCap = 'round';
        ctx.beginPath();
        for (const a of [-0.5, 0, 0.5]) { const r0 = u * 0.2, r1 = u * (0.45 + p * 0.35); ctx.moveTo(Math.sin(a) * r0, -Math.cos(a) * r0); ctx.lineTo(Math.sin(a) * r1, -Math.cos(a) * r1); }
        ctx.stroke();
      } else {
        box(-u * 0.16, -u * (0.4 + p * 0.35), u * 0.32, u * (0.7 + p * 0.35), L.muzzle, u * 0.05);
        if (!quiet) {
          box(-u * 0.31, -u * 0.12, u * 0.62, u * 0.15, c, u * 0.04);
          circle(0, 0, u * 0.3 * (1 - p), L.muzzleCore);
        }
      }
    } else if (['death', 'armorHit', 'zoneHit', 'brick', 'hit', 'baseHit', 'base'].includes(e.kind)) {
      // 致命一击只炸一次，不叠三层中弹特效
      const lethal = combatEvents.some((other) => other.kind === 'death' && other.tick === e.tick && other.side === e.side);
      if (e.kind !== 'death' && lethal) { ctx.restore(); return; }
      const death = e.kind === 'death' || e.kind === 'base', damage = ['armorHit', 'zoneHit', 'baseHit'].includes(e.kind);
      const duration = death ? (flat ? 8.5 : 8) : damage ? (flat ? 4.2 : 4) : 2.6, p = age / duration;
      if (p < 1) {
        if (flat) {
          // 简笔纸墨特效：快起急收的 ease-out 冲击波 + 追尾射线 + 无重力俯视碎片，告别空心泡泡和均匀太阳光
          const ease = 1 - (1 - p) ** 3;
          const ease2 = 1 - (1 - p) ** 2;
          if (death) {
            // 1. 中心瞬时多边形闪爆（前 25% 时间极速绽放后收回）
            if (!quiet && p < 0.26) {
              const q = p / 0.26;
              const rOut = u * (0.55 + 0.9 * (1 - (1 - q) ** 2)) * (1 - q * 0.25);
              const rIn = rOut * 0.46;
              ctx.globalAlpha = (1 - q * q) * 0.92;
              ctx.fillStyle = L.muzzle;
              ctx.beginPath();
              for (let k = 0; k < 16; k++) {
                const a = (k * Math.PI) / 8 + e.id * 0.37;
                const rr = k % 2 ? rIn : rOut * (0.82 + ((k * 7 + e.id) % 5) * 0.08);
                if (k === 0) ctx.moveTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr);
                else ctx.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr);
              }
              ctx.closePath();
              ctx.fill();
              // 纸白内核
              ctx.fillStyle = L.hollowFill;
              ctx.beginPath();
              ctx.arc(x, y, rIn * 0.72 * (1 - q * 0.5), 0, Math.PI * 2);
              ctx.fill();
            }
            // 2. 地面淡叉痕（让爆点在散烟后多留半拍辨识度）
            ctx.globalAlpha = (1 - p) * 0.42;
            ctx.strokeStyle = L.ringDeath;
            ctx.lineWidth = Math.max(1, u * 0.07);
            const cr = u * (0.28 + 0.16 * ease);
            ctx.beginPath();
            ctx.moveTo(x - cr, y - cr); ctx.lineTo(x + cr, y + cr);
            ctx.moveTo(x + cr, y - cr); ctx.lineTo(x - cr, y + cr);
            ctx.stroke();
            // 3. 双层冲击波：外层炭黑实环 + 内层朱红细虚线环
            ctx.globalAlpha = (1 - p) * (quiet ? 0.5 : 0.88);
            ring(x, y, u * (0.4 + (quiet ? 0.95 : 1.75 * ease)), L.ringDeath, Math.max(0.7, u * 0.11 * (1 - p)));
            if (!quiet && p > 0.08) {
              const q = (p - 0.08) / 0.92, eq = 1 - (1 - q) ** 3;
              ctx.globalAlpha = (1 - q) * 0.72;
              ctx.setLineDash([Math.max(2.5, u * 0.22), Math.max(2.5, u * 0.2)]);
              ring(x, y, u * (0.3 + 1.45 * eq), L.muzzle, Math.max(0.7, u * 0.07 * (1 - q)));
              ctx.setLineDash([]);
            }
            // 4. 长短错落的追尾弹片射线（前端快、尾端追上，形成真实飞射感）
            if (!quiet && p < 0.72) {
              const q = p / 0.72;
              ctx.globalAlpha = (1 - q) * 0.9;
              ctx.lineCap = 'round';
              for (let k = 0; k < 8; k++) {
                const a = (k * Math.PI * 2) / 8 + e.id * 0.53 + ((k % 3) - 1) * 0.14;
                const reach = 1.15 + ((k * 5 + e.id) % 4) * 0.22;
                const rHead = u * (0.35 + reach * (1 - (1 - q) ** 2.4));
                const rTail = u * (0.22 + reach * (q ** 1.35));
                if (rHead <= rTail) continue;
                ctx.strokeStyle = k % 3 === 0 ? c : k % 2 ? L.muzzle : L.ringDeath;
                ctx.lineWidth = Math.max(1, u * (0.09 - 0.04 * q));
                ctx.beginPath();
                ctx.moveTo(x + Math.cos(a) * rTail, y + Math.sin(a) * rTail);
                ctx.lineTo(x + Math.cos(a) * rHead, y + Math.sin(a) * rHead);
                ctx.stroke();
              }
              ctx.lineCap = 'butt';
            }
            // 5. 俯视无重力棱角残片（减速停住后渐隐）
            if (!quiet) {
              ctx.globalAlpha = (1 - p * p) * 0.88;
              for (let k = 0; k < 8; k++) {
                const a = k * 2.39996 + e.id * 1.31;
                const dist = u * (0.35 + ease2 * (0.95 + (k % 3) * 0.32));
                const s = u * (0.14 + (k % 2) * 0.07) * (1 - p * 0.55);
                ctx.save();
                ctx.translate(x + Math.cos(a) * dist, y + Math.sin(a) * dist);
                ctx.rotate(a + ease2 * 1.4 * (k % 2 ? 1 : -1));
                ctx.fillStyle = k % 3 === 0 ? c : k % 2 ? L.spark1 : L.spark2;
                ctx.fillRect(-s * 0.65, -s * 0.4, s * 1.3, s * 0.8);
                ctx.restore();
              }
            }
          } else if (damage) {
            // 命中破甲：瞬间菱形闪核 + 锐利朱红冲击环 + 5 道短促追尾火星
            if (!quiet && p < 0.34) {
              const q = p / 0.34;
              const dr = u * (0.42 + 0.38 * (1 - (1 - q) ** 2)) * (1 - q * 0.45);
              ctx.globalAlpha = (1 - q) * 0.95;
              ctx.fillStyle = L.muzzle;
              ctx.beginPath();
              ctx.moveTo(x, y - dr); ctx.lineTo(x + dr * 0.72, y);
              ctx.lineTo(x, y + dr); ctx.lineTo(x - dr * 0.72, y);
              ctx.closePath();
              ctx.fill();
              ctx.fillStyle = L.hollowFill;
              ctx.beginPath();
              ctx.arc(x, y, dr * 0.34, 0, Math.PI * 2);
              ctx.fill();
            }
            ctx.globalAlpha = (1 - p) * (quiet ? 0.5 : 0.88);
            ring(x, y, u * (0.3 + (quiet ? 0.55 : 1.05 * ease)), L.muzzle, Math.max(0.7, u * 0.09 * (1 - p)));
            if (!quiet && p < 0.78) {
              const q = p / 0.78;
              ctx.globalAlpha = (1 - q) * 0.88;
              ctx.lineCap = 'round';
              for (let k = 0; k < 5; k++) {
                const a = k * 1.256 + e.id * 0.91 + (k % 2 ? 0.18 : -0.12);
                const reach = 0.75 + (k % 3) * 0.18;
                const rHead = u * (0.24 + reach * (1 - (1 - q) ** 2.2));
                const rTail = u * (0.16 + reach * (q ** 1.4));
                if (rHead <= rTail) continue;
                ctx.strokeStyle = k % 2 ? L.muzzle : L.spark2;
                ctx.lineWidth = Math.max(1, u * (0.075 - 0.03 * q));
                ctx.beginPath();
                ctx.moveTo(x + Math.cos(a) * rTail, y + Math.sin(a) * rTail);
                ctx.lineTo(x + Math.cos(a) * rHead, y + Math.sin(a) * rHead);
                ctx.stroke();
              }
              ctx.lineCap = 'butt';
            }
            if (!quiet) {
              ctx.globalAlpha = (1 - p) * 0.82;
              for (let k = 0; k < 4; k++) {
                const a = k * 1.57 + e.id * 1.1 + 0.35;
                const dist = u * (0.24 + ease2 * (0.62 + (k % 2) * 0.2));
                const s = u * 0.11 * (1 - p * 0.5);
                ctx.save();
                ctx.translate(x + Math.cos(a) * dist, y + Math.sin(a) * dist);
                ctx.rotate(a + 0.78);
                ctx.fillStyle = k % 2 ? L.muzzle : L.spark2;
                ctx.fillRect(-s / 2, -s / 2, s, s);
                ctx.restore();
              }
            }
          } else {
            // 砖块碎裂 / 普通碰壁：克制的微型十字闪 + 4 粒碎渣，不抢命中和爆炸的戏
            ctx.globalAlpha = (1 - p) * 0.75;
            if (!quiet) {
              const r0 = u * (0.12 + 0.25 * p), r1 = u * (0.26 + 0.36 * ease);
              rays(x, y, r0, r1, 4, e.id * 0.7 + 0.39, L.smoke, Math.max(0.8, u * 0.06 * (1 - p)));
              for (let k = 0; k < 4; k++) {
                const a = k * 1.57 + e.id * 1.3;
                const dist = u * (0.15 + ease2 * (0.38 + (k % 2) * 0.15));
                const s = u * 0.085 * (1 - p * 0.6);
                ctx.fillStyle = k % 2 ? L.smoke : L.spark2;
                ctx.fillRect(x + Math.cos(a) * dist - s / 2, y + Math.sin(a) * dist - s / 2, s, s);
              }
            } else {
              ring(x, y, u * 0.4, L.smoke, 1);
            }
          }
        } else {
          const size = death ? 2 : damage ? 1 : 0.5;
          if (!quiet) {
            if (death) {
              ctx.globalAlpha = Math.sin(Math.PI * p) * 0.24;
              for (let k = 0; k < 4; k++) {
                const a = k * 2.1 + e.id;
                const sx = x + Math.cos(a) * u * p * 0.8, sy = y + Math.sin(a) * u * p * 0.8 - p * u * 0.5, sr = u * (0.3 + p * 0.85);
                circle(sx, sy, sr, L.smoke);
              }
            }
            ctx.globalAlpha = (1 - p) ** 2;
            const glow = ctx.createRadialGradient(x, y, 0, x, y, u * size * (0.65 + p));
            glow.addColorStop(0, '#fff4ce');
            glow.addColorStop(0.3, '#ffc777b0');
            glow.addColorStop(1, '#d4753700');
            circle(x, y, u * size * (0.65 + p), glow);
            const count = death ? 12 : damage ? 8 : 5;
            for (let k = 0; k < count; k++) {
              const a = k * 2.39996 + e.id * 1.7;
              const radius = u * size * (0.15 + Math.sqrt(p) * (0.8 + (k % 3) * 0.22));
              ctx.save();
              ctx.translate(x + Math.cos(a) * radius, y + Math.sin(a) * radius + p * p * u * 0.35);
              ctx.rotate(a + p);
              box(-u * 0.055, -u * 0.1, u * 0.11, u * (0.12 + (1 - p) * 0.18), k % 3 ? L.spark1 : L.spark2);
              ctx.restore();
            }
          }
          ctx.globalAlpha = (1 - p) * (quiet ? 0.45 : 0.85);
          ring(x, y, u * size * (0.35 + (quiet ? 0.45 : p * 0.95)), death ? L.ringDeath : L.ringHit, u * 0.075 * (1 - p) + 0.5);
          if (!quiet && p < 0.23) {
            ctx.globalAlpha = (1 - p / 0.23) * 0.92;
            circle(x, y, u * size * (0.25 + p), L.flash);
          }
        }
      }
    } else if (['repair', 'rapid', 'respawn'].includes(e.kind) && age < 7) {
      const p = age / 7, ease = flat ? 1 - (1 - p) ** 3 : p;
      ctx.globalAlpha = 1 - p;
      ring(x, y, u * (quiet ? 1.3 : 0.75 + ease * 1.45), c, Math.max(0.8, u * (flat ? 0.085 * (1 - p * 0.5) : 0.07)));
    }
    ctx.restore();
  }
  function labels() {
    // 每辆车最多一条当前提示，再加一条击毁确认
    for (const id of sides) {
      const e = combatEvents.findLast((e) => e.side === id
        && ['death', 'armorHit', 'zoneHit', 'repair', 'rapid', 'respawn', 'baseHit', 'base'].includes(e.kind)
        && now - e.at < (e.kind === 'death' ? 12 : 7));
      if (!e) continue;
      const age = now - e.at, duration = e.kind === 'death' || e.kind === 'base' ? 12 : 7;
      const text = e.kind === 'base' ? `${id} 基地被拆` : e.kind === 'baseHit' ? `${id} 基地 −1`
        : e.kind === 'death' ? `${id} ${e.final ? '出局' : '被击毁'}`
        : e.kind === 'armorHit' || e.kind === 'zoneHit' ? `${id} 装甲 −1`
          : e.kind === 'repair' ? `${id} 装甲 +1`
            : e.kind === 'rapid' ? `${id} 速射就绪` : `${id} 重返战场`;
      caption(e.cx * u, (e.cy - 1.65 - (quiet ? 0 : Math.min(1, age / 5) * 0.35)) * u, text,
        activeColors[sides.indexOf(id)], Math.min(1, (duration - age) / 2));
    }
    const fragDur = flat ? 16 : 12;
    const frag = combatEvents.findLast((e) => e.kind === 'frag' && e.target && now - e.at < fragDur);
    if (frag) caption(13 * u, u * 1.1, `${frag.side}  击毁  ${frag.target}`, activeColors[sides.indexOf(frag.side)], Math.min(1, (fragDur - now + frag.at) / 2.5));
  }
  return {
    // box：{x, y, size}（CSS 像素，ctx 已经按 dpr 缩放好），画在别人画布里的这一块
    // skin：{palette, look, colors, hollow, flat, shake}，见文件开头
    draw(frame, {
      next = null, blend = 0, events = [], theme = 'paper', editing = false,
      selected = null, inspected = null, hover = null, ghost = null,
      colors = COLORS, reduced = false, box: area = null, skin = null, captions = true,
      badges = true, focusSide = null,
    } = {}) {
      activeColors = (skin && skin.colors) || colors;
      combatEvents = events;
      now = frame.tick + blend;
      quiet = reduced;
      flat = !!(skin && skin.flat);
      hollow = (skin && skin.hollow) || [];
      showBadges = badges;
      L = skin && skin.look ? {...LOOK, ...skin.look} : LOOK;
      if (!L.edge) L = {...L, edge: () => L.ink};
      P = (skin && skin.palette) || PALETTES[theme];
      const p = P, tick = frame.tick + blend;
      let size;
      ctx.save();
      if (area) {
        size = area.size;
        ctx.translate(area.x, area.y);
      } else {
        size = Math.round(canvas.clientWidth * Math.min(devicePixelRatio || 1, 2));
        if (!size) { ctx.restore(); return; }
        if (canvas.width !== size || canvas.height !== size) canvas.width = canvas.height = size;
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, size, size);
      }
      u = size / 26;
      if (p.ground) { ctx.fillStyle = p.ground; ctx.fillRect(0, 0, size, size); }
      ctx.save();
      const impulse = battleImpulse(combatEvents, now, quiet || editing);
      const k = skin && skin.shake != null ? skin.shake : 1;
      ctx.translate(impulse.x * u * k, impulse.y * u * k);
      terrain(ctx, frame.map, u, p, L, tick, false, flat);
      // 砖块在记录的子弹打到它的那一刻才打开
      if (next) for (const e of combatEvents) {
        if (e.kind === 'brick' && e.tick + 1 === next.tick) {
          if (p.ground) box(e.x * u, e.y * u, u, u, (e.x + e.y) % 2 ? p.ground : p.alt);
          else if (L.erase) box(e.x * u, e.y * u, u, u, L.erase);
        }
      }
      const margin = frame.arena && frame.arena.safeZone ? frame.arena.safeZone.min : 0;
      if (margin) {
        ctx.fillStyle = L.zoneFill;
        ctx.fillRect(0, 0, size, margin * u);
        ctx.fillRect(0, (26 - margin) * u, size, margin * u);
        ctx.fillRect(0, margin * u, margin * u, (26 - 2 * margin) * u);
        ctx.fillRect((26 - margin) * u, margin * u, margin * u, (26 - 2 * margin) * u);
        if (L.zoneHatch) {
          // 简笔：危险区叠一层极淡的 45° 剖面斜线
          ctx.save();
          ctx.beginPath();
          ctx.rect(0, 0, size, size);
          ctx.rect(margin * u, margin * u, (26 - 2 * margin) * u, (26 - 2 * margin) * u);
          ctx.clip('evenodd');
          ctx.strokeStyle = L.zoneHatch;
          ctx.lineWidth = 1;
          ctx.beginPath();
          for (let d = -size; d < size; d += Math.max(4, u * 0.5)) { ctx.moveTo(d, size); ctx.lineTo(d + size, 0); }
          ctx.stroke();
          ctx.restore();
        }
        ctx.strokeStyle = L.zoneLine;
        ctx.lineWidth = 2;
        ctx.strokeRect(margin * u, margin * u, (26 - 2 * margin) * u, (26 - 2 * margin) * u);
      }
      const supply = frame.arena && frame.arena.supply;
      if (supply) {
        const x = (supply.x + 1) * u, y = (supply.y + 1) * u;
        ctx.save();
        ctx.globalAlpha = supply.available ? 1 : 0.5;
        box(x - u * 0.65, y - u * 0.65, u * 1.3, u * 1.3, L.crate, u * 0.08);
        ctx.strokeStyle = supply.type === 'repair' ? L.repair : L.rapid;
        ctx.lineWidth = u * (flat ? 0.08 : 0.13);
        ctx.strokeRect(x - u * 0.54, y - u * 0.54, u * 1.08, u * 1.08);
        ctx.fillStyle = ctx.strokeStyle;
        ctx.textAlign = 'center';
        ctx.font = `bold ${u}px sans-serif`;
        ctx.fillText(supply.type === 'repair' ? '+' : '»', x, y + u * 0.35);
        ctx.restore();
      }
      if (frame.bases) for (const id of sides) base(id, frame.bases[id]);
      for (const id of sides) {
        const isFocus = Boolean(focusSide) && focusSide === id;
        const isDim = (ghost && ghost.id === id) || (Boolean(focusSide) && !isFocus);
        tank(id, frame.tanks[id], next && next.tanks[id], blend,
          (editing && selected === id) || inspected === id, isDim, isFocus);
      }
      for (const b of sampleProjectiles(frame, next, blend)) {
        const x = (b.x + 0.5) * u, y = (b.y + 0.5) * u, c = activeColors[sides.indexOf(b.owner)];
        const [dx, dy] = directionVector(b.dir);
        const tx = x - dx * u * b.trail, ty = y - dy * u * b.trail;
        const dimBullet = Boolean(focusSide) && b.owner !== focusSide;
        ctx.save();
        if (dimBullet) ctx.globalAlpha = 0.3;
        if (flat) {
          ctx.strokeStyle = c; ctx.globalAlpha = dimBullet ? 0.14 : 0.35;
        } else {
          const gradient = ctx.createLinearGradient(tx, ty, x, y);
          gradient.addColorStop(0, c + '00');
          gradient.addColorStop(1, c);
          ctx.strokeStyle = gradient;
        }
        ctx.lineWidth = u * 0.22;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(tx, ty);
        ctx.lineTo(x, y);
        ctx.stroke();
        ctx.globalAlpha = dimBullet ? 0.3 : 1;
        circle(x, y, u * 0.17, c);
        circle(x, y, u * 0.085, L.bulletCore);
        ctx.lineCap = 'butt';
        ctx.restore();
      }
      for (const e of combatEvents) effect(e);
      if (!editing && captions) labels();
      ctx.restore();
      if (editing && hover) {
        ctx.fillStyle = hover.valid ? '#557b5133' : '#bb553e55';
        ctx.fillRect(hover.x * u, hover.y * u, hover.size * u, hover.size * u);
        ctx.strokeStyle = hover.valid ? '#577c52' : '#b45940';
        ctx.lineWidth = 2;
        ctx.strokeRect(hover.x * u, hover.y * u, hover.size * u, hover.size * u);
      }
      if (ghost) {
        ctx.save();
        ctx.globalAlpha = 0.8;
        tank(ghost.id, {...frame.tanks[ghost.id], ...ghost}, null, 0, true, false);
        ctx.restore();
      }
      ctx.restore();
    },
  };
}
