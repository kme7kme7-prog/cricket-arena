// 鱼群：每个粒子是一条有速度、有惯性的鱼，不是插值出来的点。
//
// 每帧每条鱼受四种力：
//   追随  去追阵型给它的目标点（目标点本身也在动，见 shapes.js），带上目标的速度
//   旋流  一个无散度的旋度噪声场，让相邻的鱼自然地朝同一个方向拐弯、分股、再汇合
//   掠食者 隔几秒就有一只看不见的掠食者穿过鱼群，周围的鱼炸开，过去之后洞又合上；
//          指针在屏上时，指针也是一只掠食者
//   限速  速度有上限，转弯靠转向力，所以轨迹是顺滑的弧线
// 换阵型时先把整群往外炸开、短暂放松凝聚力，再慢慢收紧，于是「打散—复合」。
//
// 模拟在 CPU 上做（类型化数组，几万条鱼每帧几毫秒）；画法是可替换的「视图」：
//   ShardView（shards.js）  有显卡：Three.js 实例化的实体小碎块，真实光照 + 后期
//   PointView（本文件）      没显卡：WebGL1 光点，每条鱼一个顺着游向拉长的小纺锤
// 运行中按实测帧率增减鱼的数量（顺序是随机的，算前 k 条就是随机抽样）。

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
export const FOV = 0.62; // 竖直视角（弧度）；竖屏时改成水平视角固定，见 lens()

/** 镜头投影系数：横屏固定竖直视角，竖屏固定水平视角，保证整团东西放得下。 */
export function lens(aspect) {
  const f = 1 / Math.tan(FOV / 2);
  return aspect < 1 ? {fx: f, fy: f * aspect} : {fx: f / aspect, fy: f};
}

export function detectTier() {
  try {
    const gl = document.createElement('canvas').getContext('webgl');
    if (!gl) return 'none';
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const name = String(ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|Basic Render|llvmpipe|Software|softpipe/i.test(name) ? 'lite' : 'full';
  } catch { return 'none'; }
}

export class Particles {
  /** View 是视图类：new View(canvas, N, seed, {tier, dpr})，要有 resize / upload / render / setColors。 */
  /** tempo：整体节奏倍率（卵石档放慢）；camScale：镜头距离倍率（卵石档贴近）。 */
  constructor(canvas, {tier = 'full', count, onStats, View = PointView, tempo = 1, camScale = 1} = {}) {
    this.cv = canvas; this.tier = tier; this.onStats = onStats;
    this.tempo = tempo; this.camScale = camScale; this.accentOn = false;
    const mobile = matchMedia('(max-width: 760px), (pointer: coarse)').matches;
    this.N = count || (tier === 'lite' ? 7000 : mobile ? 18000 : 42000);
    this.draw = this.N;
    // ?n= 固定数量（调试/测性能用），此时不自动增减
    this.minDraw = count ? this.N : Math.min(this.N, tier === 'lite' ? 2400 : 8000);
    this.dpr = tier === 'lite' ? 1 : Math.min(2, window.devicePixelRatio || 1);
    this.fpsCap = tier === 'lite' ? 30 : 0;

    const N = this.N;
    this.pos = new Float32Array(N * 4);   // x y z glow
    this.vel = new Float32Array(N * 3);
    this.tgt = new Float32Array(N * 4);
    this.prev = new Float32Array(N * 3);
    this.curl = new Float32Array(N * 3);
    this.seed = new Float32Array(N * 4);
    for (let i = 0; i < N; i++) {
      for (let k = 0; k < 4; k++) this.seed[i * 4 + k] = Math.random();
      // 开场：所有鱼挤在中心一小团里，带着向外的速度，第一帧就炸开
      const a = Math.random() * Math.PI * 2, b = Math.acos(Math.random() * 2 - 1), r = 0.12 * Math.cbrt(Math.random());
      const dx = Math.sin(b) * Math.cos(a), dy = Math.cos(b), dz = Math.sin(b) * Math.sin(a);
      this.pos.set([dx * r, dy * r, dz * r, 0], i * 4);
      const s = 1.2 + Math.random() * 1.6;
      this.vel.set([dx * s, dy * s, dz * s], i * 3);
    }
    this.view = new View(canvas, N, this.seed, {tier, dpr: this.dpr});

    this.form = null; this.formT = 0; this.fresh = true; this.parity = 0;
    this.oldForm = null; this.oldT = 0; this.tgtOld = new Float32Array(N * 4);
    this.pred = {on: false, t: 0, dur: 1.5, a: [0, 0, 0], b: [0, 0, 0], q: [0, 0, 0], next: 7};
    this.cam = {dist: 5, pitch: 0.36, yaw: 0};
    this.camTo = {dist: 5, pitch: 0.36};
    this.spin = 0.07;
    this.ptr = {x: 0, y: 0, tx: 0, ty: 0, on: 0, ton: 0, w: [0, 0, 0]};
    this.colors = {bg: [0.1, 0.12, 0.12], base: [0.66, 0.72, 0.64], accent: [0.85, 0.98, 0.3], flash: [0.91, 0.93, 0.9]};
    this.running = false; this.visible = true; this.last = 0; this.t = 0; this.lastDraw = 0;
    this.frames = 0; this.statT = 0; this.ema = 16; this.warm = 0; this.fps = 0;

    const io = new IntersectionObserver(([e]) => { this.visible = e.isIntersecting; this.kick(); });
    io.observe(canvas);
    new ResizeObserver(() => { this.view.resize(); this.renderOnce(); }).observe(canvas);
    document.addEventListener('visibilitychange', () => this.kick());
    const move = (e) => {
      const r = canvas.getBoundingClientRect();
      this.ptr.tx = ((e.clientX - r.left) / r.width) * 2 - 1;
      this.ptr.ty = 1 - ((e.clientY - r.top) / r.height) * 2;
      this.ptr.ton = 1;
    };
    canvas.addEventListener('pointermove', move);
    canvas.addEventListener('pointerdown', move);
    canvas.addEventListener('pointerleave', () => { this.ptr.ton = 0; });
    this.view.resize();
  }

  setColors(c) { Object.assign(this.colors, c); this.view.setColors(this.colors); this.renderOnce(); }

  setMode(mode) { this.mode = mode; this.view.setMode?.(mode); }

  setSpacetime(data) { this.view.setSpacetime?.(data); this.renderOnce(); }

  /**
   * 换阵型：鱼流迁徙。每条鱼有 0~MIGRATE 秒的出发延迟，没出发的继续沿旧阵型游，
   * 出发的带着一点向外的冲击游向新阵型——整群像一股股鱼流从旧造型流进新造型。
   */
  setFormation(form, {cam, burst = 0.45} = {}) {
    if (this.form && this.form !== form) { this.oldForm = this.form; this.oldT = this.formT; }
    else this.oldForm = null;
    this.form = form; this.formT = 0; this.fresh = true;
    if (burst > 0) {
      const n = this.draw, p = this.pos, v = this.vel;
      let cx = 0, cy = 0, cz = 0;
      for (let i = 0; i < n; i++) { cx += p[i * 4]; cy += p[i * 4 + 1]; cz += p[i * 4 + 2]; }
      cx /= n; cy /= n; cz /= n;
      for (let i = 0; i < n; i++) {
        const dx = p[i * 4] - cx, dy = p[i * 4 + 1] - cy, dz = p[i * 4 + 2] - cz;
        const l = Math.hypot(dx, dy, dz) || 1, s = burst * (0.6 + Math.random() * 1.4);
        v[i * 3] += (dx / l) * s; v[i * 3 + 1] += (dy / l) * s; v[i * 3 + 2] += (dz / l) * s;
      }
    }
    if (cam) Object.assign(this.camTo, cam);
    this.pred.on = false; this.pred.next = 6 + Math.random() * 3;
    this.kick();
  }

  /** 不模拟，直接把鱼摆到阵型上（减少动态效果、调试钉住用）。 */
  snapTo(form, cam) {
    this.form = form; this.formT = 9; this.oldForm = null; this.fresh = true;
    form.target(0, this.tgt, this.N);
    for (let i = 0; i < this.N; i++) {
      for (let k = 0; k < 4; k++) this.pos[i * 4 + k] = this.tgt[i * 4 + k];
      // 给一个沿阵型流向的小初速度，碎块才有朝向（静止时朝向是乱的）
      for (let k = 0; k < 3; k++) { this.prev[i * 3 + k] = this.tgt[i * 4 + k]; this.vel[i * 3 + k] = (Math.random() - 0.5) * 0.02; }
    }
    if (cam) { Object.assign(this.camTo, cam); Object.assign(this.cam, cam); }
    this.view.upload(this.pos, this.vel, this.N);
    this.renderOnce();
  }

  start() { this.running = true; this.kick(); }
  stop() { this.running = false; }
  kick() {
    if (this.raf || !this.running || !this.visible || document.hidden) return;
    this.last = performance.now();
    this.raf = requestAnimationFrame((t) => this.loop(t));
  }

  loop(now) {
    this.raf = 0;
    if (!this.running || !this.visible || document.hidden) return;
    if (this.fpsCap && now - this.lastDraw < 1000 / this.fpsCap - 2) { this.raf = requestAnimationFrame((t) => this.loop(t)); return; }
    const dt = Math.min(1 / 20, Math.max(1 / 240, (now - this.last) / 1000));
    this.last = now;
    const gap = now - this.lastDraw; this.lastDraw = now;
    if (gap < 200) this.adapt(gap);
    this.t += dt;
    this.stepCam(dt);
    this.simulate(dt);
    this.view.render(this);
    this.raf = requestAnimationFrame((t) => this.loop(t));
  }

  renderOnce() { if (!this.raf) this.view.render(this); }

  /** 按实测帧间隔增减鱼的数量。 */
  adapt(gap) {
    const budget = this.fpsCap ? 1000 / this.fpsCap : 1000 / 60;
    // 单帧长卡顿（着色器编译、在主线程重算回放、建新阵型）不算数：先削顶再进平均
    this.ema += (Math.min(gap, budget * 2) - this.ema) * 0.05;
    this.frames++;
    if ((this.warm += gap) > 2500) {
      if (this.ema > budget * 1.5 && this.draw > this.minDraw) { this.draw = Math.max(this.minDraw, Math.floor(this.draw * 0.8)); this.warm = 0; }
      else if (this.ema < budget * 1.15 && this.draw < this.N) { this.grow(Math.min(this.N, Math.floor(this.draw * 1.25))); this.warm = 1800; }
    }
    if ((this.statT += gap) > 500) {
      this.fps = Math.round((this.frames * 1000) / this.statT);
      this.frames = 0; this.statT = 0;
      this.onStats?.({fps: this.fps, count: this.draw, total: this.N, tier: this.tier});
    }
  }

  /** 加鱼：新加入的鱼从已有的某条鱼身边出发，不会从旧位置飞过来。 */
  grow(n) {
    const p = this.pos, v = this.vel, pv = this.prev;
    for (let i = this.draw; i < n; i++) {
      const j = (Math.random() * this.draw) | 0;
      for (let k = 0; k < 3; k++) { p[i * 4 + k] = p[j * 4 + k] + (Math.random() - 0.5) * 0.05; v[i * 3 + k] = v[j * 3 + k]; pv[i * 3 + k] = pv[j * 3 + k]; }
    }
    this.draw = n;
  }

  /** 最终的偏航、俯仰（含指针带来的一点视差）。两种视图共用。 */
  angles() {
    const c = this.cam, p = this.ptr;
    return {yaw: c.yaw + p.x * 0.12 * p.on, pitch: c.pitch - p.y * 0.06 * p.on, dist: c.dist * this.camScale};
  }

  stepCam(dt) {
    const c = this.cam, to = this.camTo, p = this.ptr;
    const e = 1 - Math.exp(-dt * 1.4);
    c.dist += (to.dist - c.dist) * e;
    c.pitch += (to.pitch - c.pitch) * e;
    c.yaw += dt * this.spin;
    const ep = 1 - Math.exp(-dt * 6);
    p.x += (p.tx - p.x) * ep; p.y += (p.ty - p.y) * ep; p.on += (p.ton - p.on) * (1 - Math.exp(-dt * 4));
    // 指针在焦平面上的世界坐标（给掠食者用）：相机空间 (x, y, -dist) 转回世界
    const {yaw, pitch, dist} = this.angles();
    const {fx, fy} = lens(this.cv.clientWidth / Math.max(1, this.cv.clientHeight));
    const cy = Math.cos(yaw), sy = Math.sin(yaw), cx = Math.cos(pitch), sx = Math.sin(pitch);
    const wx = (p.x * dist) / fx, wy = (p.y * dist) / fy;
    p.w[0] = wx * cy + wy * sx * sy; p.w[1] = wy * cx; p.w[2] = wx * sy - wy * sx * cy;
  }

  simulate(dt) {
    const f = this.form;
    if (!f) return;
    const n = this.draw, P = this.pos, V = this.vel, T = this.tgt, PV = this.prev, C = this.curl;
    const tempo = this.tempo;
    this.formT += dt * tempo;
    f.target(this.formT, T, n);
    // 迁徙期：MIGRATE 秒内各条鱼陆续出发，出发后用 RAMP 秒把追随力收紧到满
    const MIGRATE = 1.1, RAMP = 1.0, ft = this.formT, S = this.seed;
    const old = this.oldForm && ft < MIGRATE ? this.oldForm : null, TO = this.tgtOld;
    if (old) old.target(this.oldT + ft, TO, n);
    if (this.fresh) {
      for (let i = 0; i < n; i++) {
        const src = old && ft < S[i * 4 + 3] * MIGRATE ? TO : T;
        PV[i * 3] = src[i * 4]; PV[i * 3 + 1] = src[i * 4 + 1]; PV[i * 3 + 2] = src[i * 4 + 2];
      }
      this.fresh = false;
    }
    const settled = ft > MIGRATE + RAMP;
    const noiseBase = (f.noise ?? 1) * 0.45 * tempo;

    // 旋度噪声每帧只刷新一半的鱼（隔帧交替），省一半三角函数
    const tt = this.t * tempo, t1 = tt * 0.31, t2 = tt * 0.23, t3 = tt * 0.27, t4 = tt * 0.19, t5 = tt * 0.29, t6 = tt * 0.21;
    for (let i = this.parity; i < n; i += 2) {
      const o = i * 4, x = P[o] * 1.15, y = P[o + 1] * 1.15, z = P[o + 2] * 1.15;
      const s1 = Math.sin(1.7 * y + t1), c1 = Math.cos(1.7 * y + t1);
      const s2 = Math.sin(1.3 * z - t2), c2 = Math.cos(1.3 * z - t2);
      const s3 = Math.sin(1.9 * z + t3), c3 = Math.cos(1.9 * z + t3);
      const s4 = Math.sin(1.1 * x + t4), c4 = Math.cos(1.1 * x + t4);
      const s5 = Math.sin(1.5 * x - t5), c5 = Math.cos(1.5 * x - t5);
      const s6 = Math.sin(1.6 * y + t6), c6 = Math.cos(1.6 * y + t6);
      C[i * 3] = -1.6 * s5 * s6 - 1.9 * c3 * c4;
      C[i * 3 + 1] = -1.3 * s1 * s2 - 1.5 * c5 * c6;
      C[i * 3 + 2] = -1.1 * s3 * s4 - 1.7 * c1 * c2;
    }
    this.parity ^= 1;

    // 掠食者：自动的那只隔几秒横穿一次；指针在屏上时指针也算一只
    const pr = this.pred;
    if (pr.on) {
      pr.t += dt / pr.dur;
      if (pr.t >= 1) pr.on = false;
      else for (let k = 0; k < 3; k++) pr.q[k] = pr.a[k] + (pr.b[k] - pr.a[k]) * pr.t;
    } else if ((pr.next -= dt) <= 0 && settled) {
      const a = Math.random() * Math.PI * 2, b = (Math.random() - 0.5) * 1.2;
      const d = [Math.cos(a) * Math.cos(b), Math.sin(b), Math.sin(a) * Math.cos(b)];
      const off = [(Math.random() - 0.5) * 0.6, (Math.random() - 0.5) * 0.4, (Math.random() - 0.5) * 0.6];
      for (let k = 0; k < 3; k++) { pr.a[k] = -d[k] * 2.6 + off[k]; pr.b[k] = d[k] * 2.6 + off[k]; }
      pr.t = 0; pr.on = true; pr.next = 7 + Math.random() * 5;
    }
    const preds = [];
    if (pr.on) preds.push([pr.q[0], pr.q[1], pr.q[2], 0.5 * 0.5, 9]);
    if (this.ptr.on > 0.05) { const w = this.ptr.w; preds.push([w[0], w[1], w[2], 0.42 * 0.42, 8 * this.ptr.on]); }

    const KS = 3.6 * Math.sqrt(tempo), TVMAX = 3 * tempo, gl = Math.min(1, dt * 2.5);
    const inv = 1 / dt;
    for (let i = 0; i < n; i++) {
      const o = i * 4, o3 = i * 3;
      // 这条鱼出发了没有：没出发就追旧阵型（满追随力），出发后追新阵型，追随力从 0.25 收紧到 1
      const d = S[o + 3] * MIGRATE, waiting = old && ft < d;
      let c = 1;
      if (!waiting && ft < d + RAMP) { c = (ft - d) / RAMP; c = c <= 0 ? 0 : c * c * (3 - 2 * c); }
      const src = waiting ? TO : T;
      const tx = src[o], ty = src[o + 1], tz = src[o + 2];
      const KA = 2.4 * Math.sqrt(tempo) * (0.25 + 0.75 * c), VMAX = (2.1 + (1 - c) * 1.0) * tempo, noiseAmp = noiseBase * (1 + 0.8 * (1 - c));
      let tvx = (tx - PV[o3]) * inv, tvy = (ty - PV[o3 + 1]) * inv, tvz = (tz - PV[o3 + 2]) * inv;
      const tm = tvx * tvx + tvy * tvy + tvz * tvz;
      if (tm > TVMAX * TVMAX) { const s = TVMAX / Math.sqrt(tm); tvx *= s; tvy *= s; tvz *= s; }
      PV[o3] = tx; PV[o3 + 1] = ty; PV[o3 + 2] = tz;
      let px = P[o], py = P[o + 1], pz = P[o + 2], vx = V[o3], vy = V[o3 + 1], vz = V[o3 + 2];
      let dx = tvx + (tx - px) * KA, dy = tvy + (ty - py) * KA, dz = tvz + (tz - pz) * KA;
      const dm = dx * dx + dy * dy + dz * dz;
      if (dm > VMAX * VMAX) { const s = VMAX / Math.sqrt(dm); dx *= s; dy *= s; dz *= s; }
      let ax = (dx - vx) * KS + C[o3] * noiseAmp, ay = (dy - vy) * KS + C[o3 + 1] * noiseAmp, az = (dz - vz) * KS + C[o3 + 2] * noiseAmp;
      for (let k = 0; k < preds.length; k++) {
        const q = preds[k], rx = px - q[0], ry = py - q[1], rz = pz - q[2], d2 = rx * rx + ry * ry + rz * rz;
        if (d2 < q[3]) { const d = Math.sqrt(d2) + 0.02, s = (q[4] * (1 - d2 / q[3])) / d; ax += rx * s; ay += ry * s; az += rz * s; }
      }
      vx += ax * dt; vy += ay * dt; vz += az * dt;
      const sp = vx * vx + vy * vy + vz * vz;
      if (sp > VMAX * VMAX) { const s = VMAX / Math.sqrt(sp); vx *= s; vy *= s; vz *= s; }
      P[o] = px + vx * dt; P[o + 1] = py + vy * dt; P[o + 2] = pz + vz * dt;
      P[o + 3] += (src[o + 3] - P[o + 3]) * gl;
      V[o3] = vx; V[o3 + 1] = vy; V[o3 + 2] = vz;
    }
    this.view.upload(P, V, n);
  }
}

// ================================================================= 光点视图（没有显卡时）

const VS = `
attribute vec4 aPos;
attribute vec3 aVel;
attribute vec4 aSeed;
uniform mat4 uView, uProj;
uniform mat3 uRot;
uniform float uSize, uDof, uFocus, uMaxSize, uAlpha, uAspect, uVpH, uTime;
uniform vec3 uBase, uAccent, uFlash;
varying vec3 vCol;
varying float vA, vSharp, vStretch;
varying vec2 vDir;
void main() {
  vec4 mv = uView * vec4(aPos.xyz, 1.0);
  vec4 cp = uProj * mv;
  gl_Position = cp;
  vec4 cq = uProj * (uView * vec4(aPos.xyz + aVel * 0.08, 1.0));
  vec2 d = cq.xy / cq.w - cp.xy / cp.w;
  d.x *= uAspect;
  float dl = length(d) * uVpH * 0.5;
  vDir = dl > 0.01 ? d / length(d) : vec2(1.0, 0.0);
  float z = -mv.z;
  float g = aPos.w;
  float px = uSize * (0.6 + aSeed.y * 0.8) * (1.0 + g * 0.9) / z;
  float coc = abs(z - uFocus) * uDof;
  float w = clamp(px + coc, 1.0, uMaxSize);
  vSharp = clamp(px / w, 0.0, 1.0);
  float st = 1.0 + clamp(dl * 0.45, 0.0, 2.4) * vSharp;
  vStretch = st;
  gl_PointSize = w * st;
  // 侧面法线 = 游动方向 × 竖直；它正对镜头时这条鱼闪光
  vec3 vv = uRot * aVel;
  float sp = length(vv);
  float flash = 0.0;
  if (sp > 0.0001) {
    vec3 a = vv / sp;
    float sl = length(vec2(a.x, a.z));
    if (sl > 0.001) flash = pow(abs(a.x / sl), 7.0);
  }
  float lit = vSharp * vSharp;
  float tw = 0.85 + 0.15 * sin(uTime * 2.3 + aSeed.z * 40.0);
  vA = uAlpha * (0.22 + 0.78 * lit) * (0.45 + 1.6 * flash) * (1.0 + g * 2.0) * tw / sqrt(st);
  vCol = mix(mix(uBase, uFlash, flash * 0.85), uAccent, smoothstep(0.2, 0.9, g));
}`;

const FS = `
precision mediump float;
varying vec3 vCol;
varying float vA, vSharp, vStretch;
varying vec2 vDir;
void main() {
  vec2 q = gl_PointCoord * 2.0 - 1.0;
  q.y = -q.y;
  float al = dot(q, vDir);
  float ac = dot(q, vec2(-vDir.y, vDir.x)) * vStretch * (1.0 - 0.3 * al);
  float r2 = al * al + ac * ac;
  if (r2 > 1.0) discard;
  float soft = exp(-r2 * 4.0);
  float disc = smoothstep(1.0, 0.6, r2) * 0.6;
  gl_FragColor = vec4(vCol * mix(disc, soft, vSharp) * vA, 1.0);
}`;

export class PointView {
  constructor(canvas, N, seed, {tier, dpr}) {
    const gl = canvas.getContext('webgl', {antialias: false, alpha: false, depth: false, stencil: false, powerPreference: 'high-performance'});
    if (!gl) throw new Error('webgl unavailable');
    this.cv = canvas; this.gl = gl; this.tier = tier; this.dpr = dpr; this.n = 0;
    const sh = (type, src) => {
      const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
      return s;
    };
    const pr = gl.createProgram();
    gl.attachShader(pr, sh(gl.VERTEX_SHADER, VS));
    gl.attachShader(pr, sh(gl.FRAGMENT_SHADER, FS));
    gl.linkProgram(pr);
    if (!gl.getProgramParameter(pr, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(pr));
    gl.useProgram(pr);
    this.u = {};
    for (const k of ['uView', 'uProj', 'uRot', 'uSize', 'uDof', 'uFocus', 'uMaxSize', 'uAlpha', 'uAspect', 'uVpH', 'uTime', 'uBase', 'uAccent', 'uFlash']) this.u[k] = gl.getUniformLocation(pr, k);
    const buf = (data, loc, size) => {
      const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
      const a = gl.getAttribLocation(pr, loc); gl.enableVertexAttribArray(a); gl.vertexAttribPointer(a, size, gl.FLOAT, false, 0, 0);
      return b;
    };
    this.bPos = buf(new Float32Array(N * 4), 'aPos', 4);
    this.bVel = buf(new Float32Array(N * 3), 'aVel', 3);
    buf(seed, 'aSeed', 4);
    gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    this.colors = null;
  }

  setColors(c) { this.colors = c; }

  resize() {
    const r = this.cv.getBoundingClientRect();
    const w = Math.max(1, Math.round(r.width * this.dpr)), h = Math.max(1, Math.round(r.height * this.dpr));
    if (this.cv.width !== w || this.cv.height !== h) { this.cv.width = w; this.cv.height = h; }
  }

  upload(pos, vel, n) {
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bPos); gl.bufferSubData(gl.ARRAY_BUFFER, 0, pos.subarray(0, n * 4));
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bVel); gl.bufferSubData(gl.ARRAY_BUFFER, 0, vel.subarray(0, n * 3));
    this.n = n;
  }

  render(sim) {
    const gl = this.gl, u = this.u, W = this.cv.width, H = this.cv.height, col = sim.colors;
    gl.viewport(0, 0, W, H);
    gl.clearColor(col.bg[0], col.bg[1], col.bg[2], 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    const aspect = W / H, {fx, fy} = lens(aspect), near = 0.1, far = 30;
    gl.uniformMatrix4fv(u.uProj, false, [fx, 0, 0, 0, 0, fy, 0, 0, 0, 0, (far + near) / (near - far), -1, 0, 0, (2 * far * near) / (near - far), 0]);
    const {yaw, pitch, dist} = sim.angles();
    const cy = Math.cos(yaw), sy = Math.sin(yaw), cx = Math.cos(pitch), sx = Math.sin(pitch);
    gl.uniformMatrix4fv(u.uView, false, [cy, sx * sy, -cx * sy, 0, 0, cx, sx, 0, sy, -sx * cy, cx * cy, 0, 0, 0, -dist, 1]);
    gl.uniformMatrix3fv(u.uRot, false, [cy, sx * sy, -cx * sy, 0, cx, sx, sy, -sx * cy, cx * cy]);
    gl.uniform1f(u.uTime, sim.t);
    const proj = (Math.min(W, H) / 2) * Math.min(fx, fy);
    const lite = this.tier === 'lite';
    gl.uniform1f(u.uSize, 0.0105 * proj * (lite ? 1.35 : 1));
    gl.uniform1f(u.uDof, (lite ? 0.6 : 3) * this.dpr * (H / 900));
    gl.uniform1f(u.uFocus, dist);
    gl.uniform1f(u.uMaxSize, (lite ? 6 : 18) * this.dpr);
    gl.uniform1f(u.uAlpha, clamp(Math.sqrt(9000 / Math.max(1, this.n)) * 0.34, 0.2, 0.9) * (lite ? 1.3 : 1));
    gl.uniform1f(u.uAspect, aspect);
    gl.uniform1f(u.uVpH, H);
    gl.uniform3fv(u.uBase, col.base);
    gl.uniform3fv(u.uAccent, col.accent);
    gl.uniform3fv(u.uFlash, col.flash);
    gl.drawArrays(gl.POINTS, 0, this.n);
  }
}
