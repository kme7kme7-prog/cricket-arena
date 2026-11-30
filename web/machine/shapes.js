// 粒子形态：每个函数把 n 个粒子摆成一个造型，返回 Float32Array(n * 4)，
// 每个粒子 [x, y, z, glow]，glow 0..1 决定它偏底色还是偏强调色、亮不亮。
// 坐标大致落在半径 1.6 的球里，镜头在 z ≈ 4.5 处看原点。
//
// 平时用的是纯装饰形态（环面结、星球、波面、星系）；关键时刻用 spacetime()，
// 把一回合真实对局摊成「时空弹道图」：水平面是场地，纵轴是时间。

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

const put = (out, i, x, y, z, g) => { const o = i * 4; out[o] = x; out[o + 1] = y; out[o + 2] = z; out[o + 3] = g; };

/** 环面结 (2,3)：一根自己打结的管子，管壁上有一道螺旋发光缝。 */
export function knot(n, seed = 11) {
  const r = rng(seed), out = new Float32Array(n * 4);
  const P = 2, Q = 3, S = 0.42, TUBE = 0.19;
  const curve = (u) => {
    const k = 2 + Math.cos(Q * u);
    return [k * Math.cos(P * u) * S, -Math.sin(Q * u) * S, k * Math.sin(P * u) * S];
  };
  for (let i = 0; i < n; i++) {
    const u = r() * TAU, v = r() * TAU;
    const c = curve(u), a = curve(u - 0.001), b = curve(u + 0.001);
    let tx = b[0] - a[0], ty = b[1] - a[1], tz = b[2] - a[2];
    let l = Math.hypot(tx, ty, tz); tx /= l; ty /= l; tz /= l;
    // 副法线 = 切线 × 径向
    let bx = ty * c[2] - tz * c[1], by = tz * c[0] - tx * c[2], bz = tx * c[1] - ty * c[0];
    l = Math.hypot(bx, by, bz) || 1; bx /= l; by /= l; bz /= l;
    const nx = by * tz - bz * ty, ny = bz * tx - bx * tz, nz = bx * ty - by * tx;
    const surf = r() < 0.78;
    const rad = surf ? TUBE * (0.93 + 0.07 * r()) : TUBE * Math.sqrt(r()) * 0.55;
    const cv = Math.cos(v) * rad, sv = Math.sin(v) * rad;
    const stripe = ((v / TAU + (u / TAU) * 7) % 1 + 1) % 1;
    const g = surf && stripe < 0.035 ? 0.85 : r() < 0.012 ? 1 : surf ? 0 : 0.15;
    put(out, i, c[0] + nx * cv + bx * sv, c[1] + ny * cv + by * sv, c[2] + nz * cv + bz * sv, g);
  }
  return out;
}

/** 星球：起伏的球壳 + 一圈带缝的环，环是倾斜的。 */
export function orb(n, seed = 23) {
  const r = rng(seed), out = new Float32Array(n * 4);
  const tilt = 0.42, roll = 0.22, ct = Math.cos(tilt), st = Math.sin(tilt), cr = Math.cos(roll), sr = Math.sin(roll);
  for (let i = 0; i < n; i++) {
    const pick = r();
    let x, y, z, g = 0;
    if (pick < 0.58) {
      const zz = r() * 2 - 1, a = r() * TAU, s = Math.sqrt(1 - zz * zz);
      x = s * Math.cos(a); y = zz; z = s * Math.sin(a);
      const bump = 1 + 0.09 * Math.sin(4 * x + 1) * Math.sin(4 * y) * Math.sin(4 * z + 2);
      const rad = 0.8 * bump * (0.985 + 0.015 * r());
      x *= rad; y *= rad; z *= rad;
      g = bump > 1.06 ? 0.45 : r() < 0.01 ? 1 : 0;
    } else if (pick < 0.62) {
      const s = 0.16 * Math.abs(r.gauss());
      const zz = r() * 2 - 1, a = r() * TAU, q = Math.sqrt(1 - zz * zz);
      x = q * Math.cos(a) * s; y = zz * s; z = q * Math.sin(a) * s; g = 0.9;
    } else {
      let rho;
      do { rho = 1.12 + r() * 0.52; } while ((rho > 1.36 && rho < 1.41) || (rho > 1.5 && rho < 1.53));
      const a = r() * TAU;
      const px = rho * Math.cos(a), pz = rho * Math.sin(a), py = r.gauss() * 0.012;
      // 绕 x 轴倾斜，再绕 z 轴滚一点
      const y1 = py * ct - pz * st, z1 = py * st + pz * ct;
      x = px * cr - y1 * sr; y = px * sr + y1 * cr; z = z1;
      g = rho < 1.18 ? 0.55 : r() < 0.015 ? 1 : 0;
    }
    put(out, i, x, y, z, g);
  }
  return out;
}

/** 波面：一片沿 x 方向排线的起伏曲面，浪尖发亮。 */
export function wave(n, seed = 37) {
  const r = rng(seed), out = new Float32Array(n * 4);
  const LINES = 52;
  for (let i = 0; i < n; i++) {
    const onLine = r() < 0.8;
    const x = r() * 3.6 - 1.8;
    const z = onLine ? (Math.floor(r() * LINES) / (LINES - 1)) * 2.4 - 1.2 : r() * 2.4 - 1.2;
    const y = 0.2 * Math.sin(2.1 * x + 1.2 * z) + 0.1 * Math.sin(3.3 * z - 1.7 * x + 1) + 0.05 * Math.sin(5.2 * x - 0.4);
    const crest = Math.max(0, Math.min(1, (y - 0.14) / 0.2));
    const g = r() < 0.008 ? 1 : crest * crest * 0.8;
    put(out, i, x, y + (onLine ? 0 : r.gauss() * 0.02), z, g);
  }
  return out;
}

/** 星系：三条对数旋臂，核心发亮。 */
export function galaxy(n, seed = 41) {
  const r = rng(seed), out = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) {
    let x, y, z, g;
    if (r() < 0.09) {
      const s = 0.14;
      x = r.gauss() * s; y = r.gauss() * s * 0.5; z = r.gauss() * s; g = 0.9;
    } else {
      const rad = Math.pow(r(), 0.6) * 1.6 + 0.05;
      const arm = Math.floor(r() * 3);
      const th = (arm * TAU) / 3 + rad * 2.7 + r.gauss() * 0.28 / (0.6 + rad);
      x = rad * Math.cos(th) + r.gauss() * 0.04;
      z = rad * Math.sin(th) + r.gauss() * 0.04;
      y = r.gauss() * 0.05 * (1.6 - rad * 0.6);
      g = r() < 0.022 ? 1 : 0;
    }
    put(out, i, x, y, z, g);
  }
  return out;
}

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
    put(out, i, x, y, r.gauss() * 0.012, r() < 0.04 ? 1 : 0.1);
  }
  return out;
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
  const big = Math.max(s.W, s.H), half = 1.45;
  const X = (x) => (x / big - s.W / big / 2) * 2 * half;
  const Z = (y) => (y / big - s.H / big / 2) * 2 * half;
  const Y = (t) => (t / Math.max(1, s.T) - 0.5) * 1.7 + 0.08;
  let i = 0;
  const take = (count, fn) => { const end = Math.min(n, i + count); for (; i < end; i++) fn(i); };
  // 墙：铺在底面
  const wl = s.walls.map((w) => Math.max(0.0001, (w[2] - w[0]) + (w[3] - w[1])));
  const wsum = wl.reduce((a, b) => a + b, 0);
  const pickWall = () => { let v = r() * wsum; for (let k = 0; k < wl.length; k++) if ((v -= wl[k]) <= 0) return s.walls[k]; return s.walls[s.walls.length - 1]; };
  const floor = Y(0) - 0.08;
  take(Math.round(n * 0.16), (j) => {
    if (!s.walls.length) { put(out, j, 0, floor, 0, 0); return; }
    const w = pickWall();
    put(out, j, X(w[0] + (w[2] - w[0]) * r()), floor + r.gauss() * 0.006, Z(w[1] + (w[3] - w[1]) * r()), 0);
  });
  // 坦克轨迹：细线，略带亮
  const tn = s.tanks.length / 3;
  take(Math.round(n * 0.2), (j) => {
    if (!tn) { put(out, j, 0, 0, 0, 0); return; }
    const k = Math.floor(r() * tn) * 3;
    put(out, j, X(s.tanks[k]) + r.gauss() * 0.008, Y(s.tanks[k + 2]), Z(s.tanks[k + 1]) + r.gauss() * 0.008, 0.25);
  });
  // 击杀点：一团最亮的
  const kn = s.kills.length / 3;
  take(kn ? Math.round(n * 0.05) : 0, (j) => {
    const k = Math.floor(r() * kn) * 3, rad = 0.05 * Math.abs(r.gauss());
    const a = r() * TAU, b = Math.acos(r() * 2 - 1);
    put(out, j, X(s.kills[k]) + rad * Math.sin(b) * Math.cos(a), Y(s.kills[k + 2]) + rad * Math.cos(b), Z(s.kills[k + 1]) + rad * Math.sin(b) * Math.sin(a), 1);
  });
  // 反弹点：小亮结
  const bn = s.bounce.length / 3;
  take(bn ? Math.round(n * 0.06) : 0, (j) => {
    const k = Math.floor(r() * bn) * 3;
    put(out, j, X(s.bounce[k]) + r.gauss() * 0.012, Y(s.bounce[k + 2]) + r.gauss() * 0.012, Z(s.bounce[k + 1]) + r.gauss() * 0.012, 0.95);
  });
  // 剩下的全是子弹轨迹
  const sn = s.shots.length / 3;
  take(n - i, (j) => {
    if (!sn) { put(out, j, X(s.W * r()), floor, Z(s.H * r()), 0); return; }
    const k = Math.floor(r() * sn) * 3;
    put(out, j, X(s.shots[k]), Y(s.shots[k + 2]), Z(s.shots[k + 1]), 0.5);
  });
  // 打乱顺序：渲染器降档时只画前 k 个，必须是随机抽样，不能把子弹整段砍掉
  for (let a = n - 1; a > 0; a--) {
    const b = Math.floor(r() * (a + 1));
    for (let q = 0; q < 4; q++) { const t = out[a * 4 + q]; out[a * 4 + q] = out[b * 4 + q]; out[b * 4 + q] = t; }
  }
  return out;
}

export const DECOR = [
  {id: 'knot', no: '01', name: '环面结', en: 'TORUS KNOT', make: knot, dist: 5.0, pitch: 0.42},
  {id: 'orb', no: '02', name: '带环星球', en: 'RINGED ORB', make: orb, dist: 5.9, pitch: 0.34},
  {id: 'wave', no: '03', name: '波面', en: 'WAVEFIELD', make: wave, dist: 5.6, pitch: 0.5},
  {id: 'galaxy', no: '04', name: '旋臂', en: 'SPIRAL ARMS', make: galaxy, dist: 5.7, pitch: 0.82},
];
