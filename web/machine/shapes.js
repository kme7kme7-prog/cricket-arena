// 鱼群的「阵型」。阵型不是一张静态点图，而是一个随时间变化的目标场：
// target(t, out, count) 每帧给出第 i 条鱼此刻该去的位置 [x, y, z, glow]，
// 鱼群模拟（particles.js）负责让每条鱼带着惯性去追它。所以阵型本身也在流动：
//   漩涡   沙丁鱼风暴，一团绕竖轴打转、不停呼吸的鱼球
//   环面结 鱼沿着打结的管子一圈圈游
//   星球   球壳分纬度带各转各的，外环按开普勒速度转
//   波面   一片行波
//   旋臂   差速旋转的星系
// 关键时刻用 spacetime()（一回合真实对局的时空弹道图）和 text()（站名），
// 这两种是静态点图，用 hover() 包成阵型：每条鱼在自己的点附近绕小圈。
// 坐标大致落在半径 1.6 的球里。

const TAU = Math.PI * 2;

export function rng(seed) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  next.gauss = () => {
    const u = 1 - next(), v = next();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(TAU * v);
  };
  return next;
}

const F32 = (n) => new Float32Array(n);

/** 沙丁鱼风暴：甜甜圈状的鱼球绕竖轴转，半径和高度在呼吸，转轴缓慢摆动。 */
function mill(n, seed = 7) {
  const r = rng(seed), rho = F32(n), y0 = F32(n), th0 = F32(n), om = F32(n), ph = F32(n), g = F32(n);
  for (let i = 0; i < n; i++) {
    // 主体是一圈紧的甜甜圈，中间留洞；8% 是散在外圈的离群鱼
    const stray = r() < 0.08;
    rho[i] = stray ? 1.1 + r() * 0.5 : Math.min(1.25, Math.max(0.45, 0.86 + r.gauss() * 0.14));
    y0[i] = r.gauss() * (stray ? 0.35 : 0.2) * (1.15 - Math.min(1, Math.abs(rho[i] - 0.86) * 2));
    th0[i] = r() * TAU;
    om[i] = (0.95 + r() * 0.25) / (0.35 + rho[i]);
    ph[i] = r() * TAU;
    g[i] = r() < 0.012 ? 1 : 0;
  }
  return {
    noise: 0.85,
    target(t, out, c) {
      const tilt = 0.32 * Math.sin(t * 0.11), ct = Math.cos(tilt), st = Math.sin(tilt);
      const squash = 1 + 0.12 * Math.sin(t * 0.37);
      for (let i = 0; i < c; i++) {
        const th = th0[i] + om[i] * t;
        const rr = rho[i] * squash + 0.08 * Math.sin(t * 0.9 + y0[i] * 4 + ph[i]);
        const y = y0[i] / squash + 0.07 * Math.sin(th * 2 + t * 0.7);
        const x = rr * Math.cos(th), z = rr * Math.sin(th);
        const o = i * 4;
        out[o] = x; out[o + 1] = y * ct - z * st; out[o + 2] = y * st + z * ct; out[o + 3] = g[i];
      }
    },
  };
}

/** 环面结 (2,3)：鱼沿管子游，同时绕管轴打旋，管壁上的螺旋亮缝跟着走。 */
function knot(n, seed = 11) {
  const r = rng(seed), TAB = 2048, P = 2, Q = 3, S = 0.42, TUBE = 0.2;
  const tp = F32(TAB * 3), tn = F32(TAB * 3), tb = F32(TAB * 3);
  const curve = (u) => { const k = 2 + Math.cos(Q * u); return [k * Math.cos(P * u) * S, -Math.sin(Q * u) * S, k * Math.sin(P * u) * S]; };
  for (let k = 0; k < TAB; k++) {
    const u = (k / TAB) * TAU, c = curve(u), a = curve(u - 0.001), b = curve(u + 0.001);
    let tx = b[0] - a[0], ty = b[1] - a[1], tz = b[2] - a[2];
    let l = Math.hypot(tx, ty, tz); tx /= l; ty /= l; tz /= l;
    let bx = ty * c[2] - tz * c[1], by = tz * c[0] - tx * c[2], bz = tx * c[1] - ty * c[0];
    l = Math.hypot(bx, by, bz) || 1; bx /= l; by /= l; bz /= l;
    tp.set(c, k * 3); tb.set([bx, by, bz], k * 3); tn.set([by * tz - bz * ty, bz * tx - bx * tz, bx * ty - by * tx], k * 3);
  }
  const u0 = F32(n), v0 = F32(n), rad = F32(n), sp = F32(n), surf = new Uint8Array(n), base = F32(n);
  for (let i = 0; i < n; i++) {
    u0[i] = r(); v0[i] = r() * TAU;
    surf[i] = r() < 0.82 ? 1 : 0;
    rad[i] = surf[i] ? TUBE * (0.93 + 0.07 * r()) : TUBE * Math.sqrt(r()) * 0.5;
    sp[i] = 0.028 * (0.8 + r() * 0.4);
    base[i] = r() < 0.015 ? 1 : surf[i] ? 0 : 0.14;
  }
  return {
    noise: 0.7,
    target(t, out, c) {
      for (let i = 0; i < c; i++) {
        const u = (u0[i] + sp[i] * t) % 1;
        const k = Math.min(TAB - 1, (u * TAB) | 0) * 3;
        const v = v0[i] + t * 0.7;
        const cv = Math.cos(v) * rad[i], sv = Math.sin(v) * rad[i];
        const stripe = ((v / TAU + u * 7) % 1 + 1) % 1;
        const o = i * 4;
        out[o] = tp[k] + tn[k] * cv + tb[k] * sv;
        out[o + 1] = tp[k + 1] + tn[k + 1] * cv + tb[k + 1] * sv;
        out[o + 2] = tp[k + 2] + tn[k + 2] * cv + tb[k + 2] * sv;
        out[o + 3] = surf[i] && stripe < 0.035 ? 0.85 : base[i];
      }
    },
  };
}

/** 带环星球：球壳按纬度带差速转，环按开普勒速度转，核心一小团快速打旋。 */
function orb(n, seed = 23) {
  const r = rng(seed), kind = new Uint8Array(n), a0 = F32(n), b0 = F32(n), rr = F32(n), om = F32(n), g = F32(n);
  const tilt = 0.42, roll = 0.22, ct = Math.cos(tilt), st = Math.sin(tilt), cr = Math.cos(roll), sr = Math.sin(roll);
  for (let i = 0; i < n; i++) {
    const p = r();
    if (p < 0.56) {
      kind[i] = 0; b0[i] = Math.asin(r() * 2 - 1); a0[i] = r() * TAU;
      rr[i] = 0.8 * (0.985 + 0.015 * r());
      om[i] = 0.32 + 0.22 * Math.sin(b0[i] * 7);
      g[i] = r() < 0.01 ? 1 : Math.sin(b0[i] * 7) > 0.85 ? 0.4 : 0;
    } else if (p < 0.6) {
      kind[i] = 1; b0[i] = Math.asin(r() * 2 - 1); a0[i] = r() * TAU; rr[i] = 0.16 * Math.abs(r.gauss()); om[i] = 1.4; g[i] = 0.9;
    } else {
      kind[i] = 2;
      let rho;
      do { rho = 1.12 + r() * 0.52; } while ((rho > 1.36 && rho < 1.41) || (rho > 1.5 && rho < 1.53));
      rr[i] = rho; a0[i] = r() * TAU; b0[i] = r.gauss() * 0.012;
      om[i] = 0.5 / Math.pow(rho, 1.5);
      g[i] = rho < 1.18 ? 0.55 : r() < 0.015 ? 1 : 0;
    }
  }
  return {
    noise: 0.6,
    target(t, out, c) {
      for (let i = 0; i < c; i++) {
        const a = a0[i] + om[i] * t, o = i * 4;
        let x, y, z;
        if (kind[i] === 2) {
          const px = rr[i] * Math.cos(a), pz = rr[i] * Math.sin(a), py = b0[i];
          const y1 = py * ct - pz * st, z1 = py * st + pz * ct;
          x = px * cr - y1 * sr; y = px * sr + y1 * cr; z = z1;
        } else {
          const cb = Math.cos(b0[i]);
          x = cb * Math.cos(a) * rr[i]; y = Math.sin(b0[i]) * rr[i]; z = cb * Math.sin(a) * rr[i];
        }
        out[o] = x; out[o + 1] = y; out[o + 2] = z; out[o + 3] = g[i];
      }
    },
  };
}

/** 波面：沿 x 排线的曲面上跑着几道行波，浪尖发亮。 */
function wave(n, seed = 37) {
  const r = rng(seed), x0 = F32(n), z0 = F32(n), dy = F32(n), spark = new Uint8Array(n), LINES = 52;
  for (let i = 0; i < n; i++) {
    const onLine = r() < 0.8;
    x0[i] = r() * 3.6 - 1.8;
    z0[i] = onLine ? (Math.floor(r() * LINES) / (LINES - 1)) * 2.4 - 1.2 : r() * 2.4 - 1.2;
    dy[i] = onLine ? 0 : r.gauss() * 0.02;
    spark[i] = r() < 0.008 ? 1 : 0;
  }
  return {
    noise: 0.55,
    target(t, out, c) {
      for (let i = 0; i < c; i++) {
        const x = x0[i], z = z0[i], o = i * 4;
        const y = 0.2 * Math.sin(2.1 * x + 1.2 * z - 0.9 * t) + 0.1 * Math.sin(3.3 * z - 1.7 * x + 1 + 0.6 * t) + 0.05 * Math.sin(5.2 * x - 0.4 - 1.3 * t);
        const crest = Math.max(0, Math.min(1, (y - 0.14) / 0.2));
        out[o] = x; out[o + 1] = y + dy[i]; out[o + 2] = z; out[o + 3] = spark[i] ? 1 : crest * crest * 0.8;
      }
    },
  };
}

/** 旋臂：三条对数旋臂，内快外慢地转，核心发亮。 */
function galaxy(n, seed = 41) {
  const r = rng(seed), rho = F32(n), th0 = F32(n), y0 = F32(n), om = F32(n), g = F32(n);
  for (let i = 0; i < n; i++) {
    if (r() < 0.09) {
      const s = 0.14, x = r.gauss() * s, z = r.gauss() * s;
      rho[i] = Math.hypot(x, z); th0[i] = Math.atan2(z, x); y0[i] = r.gauss() * s * 0.5; g[i] = 0.9; om[i] = 0.9;
    } else {
      rho[i] = Math.pow(r(), 0.6) * 1.6 + 0.05;
      const arm = Math.floor(r() * 3);
      th0[i] = (arm * TAU) / 3 + rho[i] * 2.7 + r.gauss() * 0.28 / (0.6 + rho[i]);
      rho[i] += r.gauss() * 0.04;
      y0[i] = r.gauss() * 0.05 * (1.6 - rho[i] * 0.6);
      g[i] = r() < 0.022 ? 1 : 0;
      om[i] = 0.16 + 0.05 / (0.3 + rho[i]);
    }
  }
  return {
    noise: 0.8,
    target(t, out, c) {
      for (let i = 0; i < c; i++) {
        const th = th0[i] + om[i] * t, o = i * 4;
        out[o] = rho[i] * Math.cos(th); out[o + 1] = y0[i]; out[o + 2] = rho[i] * Math.sin(th); out[o + 3] = g[i];
      }
    },
  };
}

/** 把一张静态点图包成阵型：每条鱼在自己的点附近绕一个小圈。
    相位跟着位置走（只带一点随机），相邻的鱼同步绕圈、朝向一致，整片像一起侧身的鱼群。 */
export function hover(points, {radius = 0.025, noise = 0.25} = {}) {
  const n = points.length / 4, r = rng(97), w = F32(n), ph = F32(n);
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    w[i] = 1.1 + r() * 0.25;
    ph[i] = points[o] * 2.3 + points[o + 1] * 1.4 + points[o + 2] * 1.9 + r() * 0.5;
  }
  return {
    noise,
    target(t, out, c) {
      for (let i = 0; i < c; i++) {
        const o = i * 4, a = t * w[i] + ph[i];
        out[o] = points[o] + Math.cos(a) * radius;
        out[o + 1] = points[o + 1] + Math.sin(a * 1.3) * radius;
        out[o + 2] = points[o + 2] + Math.sin(a) * radius;
        out[o + 3] = points[o + 3];
      }
    },
  };
}

const put = (out, i, x, y, z, g) => { const o = i * 4; out[o] = x; out[o + 1] = y; out[o + 2] = z; out[o + 3] = g; };

/** 文字：用 2D 画布把字画出来再撒点。字体要事先加载好。 */
export function text(n, str, {font = "400 230px MiSans, 'Microsoft YaHei', sans-serif", width = 2.9, seed = 53} = {}) {
  const r = rng(seed), out = new Float32Array(n * 4);
  const cv = document.createElement('canvas');
  const g = cv.getContext('2d', {willReadFrequently: true});
  g.font = font;
  const w = Math.ceil(g.measureText(str).width) + 40, h = 300;
  cv.width = w; cv.height = h;
  g.font = font; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillStyle = '#fff';
  g.fillText(str, w / 2, h / 2 + 8);
  const px = g.getImageData(0, 0, w, h).data;
  const hits = [];
  for (let y = 0; y < h; y += 2) for (let x = 0; x < w; x += 2) if (px[(y * w + x) * 4 + 3] > 140) hits.push(x, y);
  const m = hits.length / 2;
  const sc = width / w;
  for (let i = 0; i < n; i++) {
    if (!m) { put(out, i, 0, 0, 0, 0); continue; }
    const k = Math.floor(r() * m) * 2;
    const x = (hits[k] + r() * 2 - w / 2) * sc, y = -(hits[k + 1] + r() * 2 - h / 2) * sc;
    put(out, i, x, y, r.gauss() * 0.008, r() < 0.055 ? 0.92 : 0.12);
  }
  return out;
}

/** 时空弹道图的统一坐标映射，供粒子阵型和 3D 骨架共用，确保严丝合缝。 */
export function spacetimeTransform(s) {
  const big = Math.max(s.W, s.H), half = 1.38;
  const halfW = (s.W / big) * half, halfH = (s.H / big) * half;
  const X = (x) => (x / big - s.W / big / 2) * 2 * half;
  const Z = (y) => (y / big - s.H / big / 2) * 2 * half;
  const Y = (t) => (t / Math.max(1, s.T) - 0.5) * 1.56 + 0.14;
  const floor = Y(0) - 0.06, top = Y(Math.max(1, s.T));
  return {X, Y, Z, floor, top, halfW, halfH};
}

/**
 * 时空弹道图。输入一回合真实对局的采样：
 *   walls  [[x0, y0, x1, y1], ...] 场地墙
 *   tanks  [x, y, t, ...]          坦克轨迹点
 *   shots  [x, y, t, ...]          子弹轨迹点
 *   bounce [x, y, t, ...]          反弹点
 *   kills  [x, y, t, ...]          击杀点
 * W、H 是场地尺寸，T 是回合时长（拍）。水平面是场地，时间向上。
 */
export function spacetime(n, s, seed = 67) {
  const r = rng(seed), out = new Float32Array(n * 4);
  const {X, Y, Z, floor} = spacetimeTransform(s);
  let i = 0;
  const take = (count, fn) => { const end = Math.min(n, i + count); for (; i < end; i++) fn(i); };
  // 墙：紧贴底面构成建筑感迷宫基底
  const wl = s.walls.map((w) => Math.max(0.0001, (w[2] - w[0]) + (w[3] - w[1])));
  const wsum = wl.reduce((a, b) => a + b, 0);
  const pickWall = () => { let v = r() * wsum; for (let k = 0; k < wl.length; k++) if ((v -= wl[k]) <= 0) return s.walls[k]; return s.walls[s.walls.length - 1]; };
  take(Math.round(n * 0.14), (j) => {
    if (!s.walls.length) { put(out, j, 0, floor, 0, 0); return; }
    const w = pickWall();
    put(out, j, X(w[0] + (w[2] - w[0]) * r()), floor + r() * 0.025, Z(w[1] + (w[3] - w[1]) * r()), 0);
  });
  // 坦克轨迹：紧凑清晰的上升丝带
  const tn = s.tanks.length / 3;
  take(Math.round(n * 0.22), (j) => {
    if (!tn) { put(out, j, 0, 0, 0, 0); return; }
    const k = Math.floor(r() * tn) * 3;
    put(out, j, X(s.tanks[k]) + r.gauss() * 0.004, Y(s.tanks[k + 2]), Z(s.tanks[k + 1]) + r.gauss() * 0.004, 0.22);
  });
  // 击杀点：聚焦的高能节点
  const kn = s.kills.length / 3;
  take(kn ? Math.round(n * 0.06) : 0, (j) => {
    const k = Math.floor(r() * kn) * 3, rad = 0.032 * Math.abs(r.gauss());
    const a = r() * TAU, b = Math.acos(r() * 2 - 1);
    put(out, j, X(s.kills[k]) + rad * Math.sin(b) * Math.cos(a), Y(s.kills[k + 2]) + rad * Math.cos(b), Z(s.kills[k + 1]) + rad * Math.sin(b) * Math.sin(a), 1);
  });
  // 反弹点：锐利的转向亮结
  const bn = s.bounce.length / 3;
  take(bn ? Math.round(n * 0.08) : 0, (j) => {
    const k = Math.floor(r() * bn) * 3;
    put(out, j, X(s.bounce[k]) + r.gauss() * 0.007, Y(s.bounce[k + 2]) + r.gauss() * 0.007, Z(s.bounce[k + 1]) + r.gauss() * 0.007, 0.94);
  });
  // 剩下的全是子弹轨迹
  const sn = s.shots.length / 3;
  take(n - i, (j) => {
    if (!sn) { put(out, j, X(s.W * r()), floor, Z(s.H * r()), 0); return; }
    const k = Math.floor(r() * sn) * 3;
    put(out, j, X(s.shots[k]) + r.gauss() * 0.002, Y(s.shots[k + 2]), Z(s.shots[k + 1]) + r.gauss() * 0.002, 0.4);
  });
  // 打乱顺序：降档时只算前 k 条鱼，必须是随机抽样，不能把子弹整段砍掉
  for (let a = n - 1; a > 0; a--) {
    const b = Math.floor(r() * (a + 1));
    for (let q = 0; q < 4; q++) { const t = out[a * 4 + q]; out[a * 4 + q] = out[b * 4 + q]; out[b * 4 + q] = t; }
  }
  return out;
}

// 装饰阵型的轮换顺序。漩涡（沙丁鱼风暴）是「家」，每隔一个造型回来一次（见 machine.js）。
export const DECOR = [
  {id: 'mill', no: '01', name: '沙丁鱼风暴', en: 'BAIT BALL', make: mill, dist: 4.55, pitch: 0.48},
  {id: 'knot', no: '02', name: '环面结', en: 'TORUS KNOT', make: knot, dist: 4.65, pitch: 0.42},
  {id: 'orb', no: '03', name: '带环星球', en: 'RINGED ORB', make: orb, dist: 5.35, pitch: 0.34},
  {id: 'wave', no: '04', name: '波面', en: 'WAVEFIELD', make: wave, dist: 5.1, pitch: 0.48},
  {id: 'galaxy', no: '05', name: '旋臂', en: 'SPIRAL ARMS', make: galaxy, dist: 5.25, pitch: 0.78},
];
