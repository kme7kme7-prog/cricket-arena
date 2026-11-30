// 坦克大战的战场渲染器：从上一代项目（show1 坦克包 app/tanks/render.mjs + presentation.mjs）搬过来，
// 画法、动画和特效保持原样。为了在别处复用，只加了三样东西：
//
//   box     画在别人画布里的一块正方形（首页用），不改画布尺寸、不清屏
//   skin    一套可选的「简笔皮肤」：颜色全部换掉；flat 为真时不画投影、渐变和发光，
//           爆炸、烟、开火改成线条画法，震屏按 skin.shake 减弱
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
  const useful = new Set(['fire', 'armorHit', 'zoneHit', 'death', 'frag', 'hit', 'brick', 'respawn', 'repair', 'rapid', 'zone', 'eliminated']);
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
    const power = e.kind === 'death' ? 0.12 : e.kind === 'armorHit' ? 0.035 : 0;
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
  let L = LOOK, flat = false, hollow = [], P = PALETTES.paper;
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
  function tank(id, t, next, blend, selected, dim) {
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
    ctx.globalAlpha = dim ? 0.4 : 1;
    if (selected) {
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
    box(-u * 0.87, -u * 0.85, u * 0.34, u * 1.7, L.track, u * 0.08);
    box(u * 0.53, -u * 0.85, u * 0.34, u * 1.7, L.track, u * 0.08);
    for (let k = 0; k < 5; k++) {
      const roll = smooth && (next.x !== t.x || next.y !== t.y) ? (blend * 0.64) % 0.32 : 0;
      box(-u * 0.83, (-0.7 + k * 0.32 + roll) * u, u * 0.25, u * 0.1, L.tread);
      box(u * 0.58, (-0.7 + k * 0.32 + roll) * u, u * 0.25, u * 0.1, L.tread);
    }
    box(-u * 0.57, -u * 0.75, u * 1.14, u * 1.5, empty ? L.hollowFill : c, u * 0.12);
    if (empty) {
      ctx.strokeStyle = c; ctx.lineWidth = Math.max(1.2, u * 0.09);
      ctx.beginPath(); ctx.roundRect(-u * 0.52, -u * 0.7, u * 1.04, u * 1.4, u * 0.1); ctx.stroke();
    }
    if (!flat) box(-u * 0.45, -u * 0.65, u * 0.9, u * 0.22, L.shine, u * 0.03);
    box(-u * 0.38, u * 0.43, u * 0.76, u * 0.15, flat ? (empty ? c : L.edge(c)) : L.vent);
    box(-u * 0.12, -u * 1.08, u * 0.24, u * 1.08, L.barrel, u * 0.03);
    if (!flat) box(-u * 0.07, -u * 1.08, u * 0.07, u * 0.6, L.barrelShine);
    if (flat) {
      circle(0, -u * 0.035, u * 0.35, empty ? c : c);
      ctx.strokeStyle = L.edge(c); ctx.lineWidth = Math.max(1, u * 0.06);
      ctx.beginPath(); ctx.arc(0, -u * 0.035, u * 0.35, 0, Math.PI * 2); ctx.stroke();
    } else {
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
    box(-u * 0.32, u * 0.98, u * 0.64, u * 0.65, L.badge, u * 0.08);
    if (flat) { ctx.strokeStyle = c; ctx.lineWidth = 1; ctx.beginPath(); ctx.roundRect(-u * 0.32, u * 0.98, u * 0.64, u * 0.65, u * 0.08); ctx.stroke(); }
    ctx.fillStyle = c;
    ctx.font = `700 ${u * 0.5}px sans-serif`;
    ctx.textAlign = 'center';
    ctx.fillText(id, 0, u * 1.48);
    if (!selected) {
      for (let i = 0; i < 2; i++) {
        const hp = hit ? Math.max(0, (hit.tick + 1 > Math.floor(now) ? next || t : t).hp) : t.hp;
        box((-0.42 + i * 0.46) * u, -u * 1.34, u * 0.38, u * 0.1, i < hp ? c : L.pipOff, u * 0.035);
      }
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
    } else if (['death', 'armorHit', 'zoneHit', 'brick', 'hit'].includes(e.kind)) {
      // 致命一击只炸一次，不叠三层中弹特效
      const lethal = combatEvents.some((other) => other.kind === 'death' && other.tick === e.tick && other.side === e.side);
      if (e.kind !== 'death' && lethal) { ctx.restore(); return; }
      const death = e.kind === 'death', damage = ['armorHit', 'zoneHit'].includes(e.kind);
      const duration = death ? 8 : damage ? 4 : 2.6, p = age / duration;
      if (p < 1) {
        const size = death ? 2 : damage ? 1 : 0.5;
        if (!quiet) {
          if (death) {
            ctx.globalAlpha = Math.sin(Math.PI * p) * (flat ? 0.7 : 0.24);
            for (let k = 0; k < 4; k++) {
              const a = k * 2.1 + e.id;
              const sx = x + Math.cos(a) * u * p * 0.8, sy = y + Math.sin(a) * u * p * 0.8 - p * u * 0.5, sr = u * (0.3 + p * 0.85);
              if (flat) ring(sx, sy, sr, L.smoke, 1);
              else circle(sx, sy, sr, L.smoke);
            }
          }
          ctx.globalAlpha = (1 - p) ** 2;
          if (flat) {
            rays(x, y, u * size * (0.25 + p * 0.5), u * size * (0.65 + p), death ? 10 : damage ? 7 : 5, e.id * 0.7, L.muzzle, Math.max(1.2, u * 0.08));
          } else {
            const glow = ctx.createRadialGradient(x, y, 0, x, y, u * size * (0.65 + p));
            glow.addColorStop(0, '#fff4ce');
            glow.addColorStop(0.3, '#ffc777b0');
            glow.addColorStop(1, '#d4753700');
            circle(x, y, u * size * (0.65 + p), glow);
          }
          const count = death ? 12 : damage ? 8 : 5;
          for (let k = 0; k < count; k++) {
            const a = k * 2.39996 + e.id * 1.7;
            const radius = u * size * (0.15 + Math.sqrt(p) * (0.8 + (k % 3) * 0.22));
            ctx.save();
            ctx.translate(x + Math.cos(a) * radius, y + Math.sin(a) * radius + p * p * u * 0.35);
            ctx.rotate(a + p);
            box(-u * 0.055, -u * 0.1, u * 0.11, u * (0.12 + (1 - p) * 0.18), k % 3 ? L.spark1 : (flat && death ? c : L.spark2));
            ctx.restore();
          }
        }
        ctx.globalAlpha = (1 - p) * (quiet ? 0.45 : 0.85);
        ring(x, y, u * size * (0.35 + (quiet ? 0.45 : p * 0.95)), death ? L.ringDeath : L.ringHit, u * 0.075 * (1 - p) + 0.5);
        if (!quiet && !flat && p < 0.23) {
          ctx.globalAlpha = (1 - p / 0.23) * 0.92;
          circle(x, y, u * size * (0.25 + p), L.flash);
        }
      }
    } else if (['repair', 'rapid', 'respawn'].includes(e.kind) && age < 7) {
      const p = age / 7;
      ctx.globalAlpha = 1 - p;
      ring(x, y, u * (quiet ? 1.3 : 0.8 + p * 1.4), c, u * 0.07);
    }
    ctx.restore();
  }
  function labels() {
    // 每辆车最多一条当前提示，再加一条击毁确认
    for (const id of sides) {
      const e = combatEvents.findLast((e) => e.side === id
        && ['death', 'armorHit', 'zoneHit', 'repair', 'rapid', 'respawn'].includes(e.kind)
        && now - e.at < (e.kind === 'death' ? 12 : 7));
      if (!e) continue;
      const age = now - e.at, duration = e.kind === 'death' ? 12 : 7;
      const text = e.kind === 'death' ? `${id} ${e.final ? '出局' : '被击毁'}`
        : e.kind === 'armorHit' || e.kind === 'zoneHit' ? `${id} 装甲 −1`
          : e.kind === 'repair' ? `${id} 装甲 +1`
            : e.kind === 'rapid' ? `${id} 速射就绪` : `${id} 重返战场`;
      caption(e.cx * u, (e.cy - 1.65 - (quiet ? 0 : Math.min(1, age / 5) * 0.35)) * u, text,
        activeColors[sides.indexOf(id)], Math.min(1, (duration - age) / 2));
    }
    const frag = combatEvents.findLast((e) => e.kind === 'frag' && e.target && now - e.at < 12);
    if (frag) caption(13 * u, u * 1.1, `${frag.side}  击毁  ${frag.target}`, activeColors[sides.indexOf(frag.side)], Math.min(1, (12 - now + frag.at) / 2));
  }
  return {
    // box：{x, y, size}（CSS 像素，ctx 已经按 dpr 缩放好），画在别人画布里的这一块
    // skin：{palette, look, colors, hollow, flat, shake}，见文件开头
    draw(frame, {
      next = null, blend = 0, events = [], theme = 'paper', editing = false,
      selected = null, inspected = null, hover = null, ghost = null,
      colors = COLORS, reduced = false, box: area = null, skin = null, captions = true,
    } = {}) {
      activeColors = (skin && skin.colors) || colors;
      combatEvents = events;
      now = frame.tick + blend;
      quiet = reduced;
      flat = !!(skin && skin.flat);
      hollow = (skin && skin.hollow) || [];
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
      for (const id of sides) tank(id, frame.tanks[id], next && next.tanks[id], blend,
        (editing && selected === id) || inspected === id, ghost && ghost.id === id);
      for (const b of sampleProjectiles(frame, next, blend)) {
        const x = (b.x + 0.5) * u, y = (b.y + 0.5) * u, c = activeColors[sides.indexOf(b.owner)];
        const [dx, dy] = directionVector(b.dir);
        const tx = x - dx * u * b.trail, ty = y - dy * u * b.trail;
        if (flat) {
          ctx.strokeStyle = c; ctx.globalAlpha = 0.35;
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
        ctx.globalAlpha = 1;
        circle(x, y, u * 0.17, c);
        circle(x, y, u * 0.085, L.bulletCore);
        ctx.lineCap = 'butt';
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
