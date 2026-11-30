// 粒子云渲染器：手写 WebGL1，不依赖任何库。
//
// 每个粒子有两套位置（from / to），切换形态时按各自的延迟错峰过渡，过渡中途被吹散一下再聚拢；
// 平时叠一层缓慢流动的正弦场，让整团东西在「呼吸」。
// 景深：离焦平面越远的点画得越大、越淡（散景），总亮度大致守恒。
// 指针：屏幕空间里把指针附近的点推开。
//
// 性能分档：
//   full  有显卡：几万个点，2 倍像素
//   lite  软件渲染（没有显卡的机器）：几千个点，1 倍像素，30 帧
// 运行中还会按实测帧率增减绘制数量（粒子顺序是打乱的，画前 k 个就是随机抽样）。

const VS = `
attribute vec4 aFrom;
attribute vec4 aTo;
attribute vec3 aSeed;
uniform mat4 uView, uProj;
uniform float uMorph, uTime, uNoise, uScatter, uSize, uDof, uFocus, uMaxSize, uAlpha, uAspect;
uniform vec3 uPtr, uBase, uAccent;
varying vec3 vCol;
varying float vA, vSharp;
vec3 flow(vec3 p, float t) {
  return vec3(sin(p.y * 1.9 + t * 0.53) + sin(p.z * 2.7 - t * 0.31),
              sin(p.z * 2.1 + t * 0.41) + sin(p.x * 2.3 + t * 0.67),
              sin(p.x * 1.7 - t * 0.47) + sin(p.y * 2.9 + t * 0.23)) * 0.5;
}
void main() {
  float k = clamp((uMorph - aSeed.x * 0.45) / 0.55, 0.0, 1.0);
  k = k * k * (3.0 - 2.0 * k);
  vec3 p = mix(aFrom.xyz, aTo.xyz, k);
  float g = mix(aFrom.w, aTo.w, k);
  float bump = sin(3.14159 * k);
  vec3 f = flow(p * 1.4 + aSeed.z * 3.0, uTime);
  p += f * (uNoise * (0.6 + aSeed.y) + uScatter * bump) + normalize(p + 0.0001) * uScatter * bump * 0.7;
  vec4 mv = uView * vec4(p, 1.0);
  vec4 cp = uProj * mv;
  vec2 ndc = cp.xy / cp.w;
  vec2 d = ndc - uPtr.xy; d.x *= uAspect;
  float L = length(d);
  float push = uPtr.z * smoothstep(0.34, 0.0, L) * 0.1;
  ndc += d / (L + 0.0001) * push * vec2(1.0 / uAspect, 1.0);
  cp.xy = ndc * cp.w;
  gl_Position = cp;
  float z = -mv.z;
  float px = uSize * (0.55 + aSeed.y * 0.9) * (1.0 + g * 1.1) / z;
  float coc = abs(z - uFocus) * uDof;
  float s = clamp(px + coc, 1.0, uMaxSize);
  gl_PointSize = s;
  vSharp = clamp(px / s, 0.0, 1.0);
  float lit = vSharp * vSharp;
  float tw = 0.75 + 0.25 * sin(uTime * 1.7 + aSeed.z * 40.0);
  vA = uAlpha * (0.22 + 0.78 * lit) * (1.0 + g * 2.2) * tw;
  vCol = mix(uBase, uAccent, smoothstep(0.2, 0.9, g));
}`;

const FS = `
precision mediump float;
varying vec3 vCol;
varying float vA, vSharp;
void main() {
  vec2 q = gl_PointCoord * 2.0 - 1.0;
  float r2 = dot(q, q);
  if (r2 > 1.0) discard;
  float soft = exp(-r2 * 5.0);
  float disc = smoothstep(1.0, 0.6, r2) * 0.6;
  gl_FragColor = vec4(vCol * mix(disc, soft, vSharp) * vA, 1.0);
}`;

const smooth = (t) => t * t * (3 - 2 * t);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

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
  constructor(canvas, {tier = 'full', count, onStats} = {}) {
    const gl = canvas.getContext('webgl', {antialias: false, alpha: false, depth: false, stencil: false, powerPreference: 'high-performance'});
    if (!gl) throw new Error('webgl unavailable');
    this.cv = canvas; this.gl = gl; this.tier = tier; this.onStats = onStats;
    const mobile = matchMedia('(max-width: 760px), (pointer: coarse)').matches;
    this.N = count || (tier === 'lite' ? 7000 : mobile ? 18000 : 42000);
    this.draw = this.N;
    this.minDraw = Math.min(this.N, tier === 'lite' ? 2400 : 8000);
    this.dpr = tier === 'lite' ? 1 : Math.min(2, window.devicePixelRatio || 1);
    this.fpsCap = tier === 'lite' ? 30 : 0;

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
    for (const k of ['uView', 'uProj', 'uMorph', 'uTime', 'uNoise', 'uScatter', 'uSize', 'uDof', 'uFocus', 'uMaxSize', 'uAlpha', 'uAspect', 'uPtr', 'uBase', 'uAccent']) this.u[k] = gl.getUniformLocation(pr, k);

    const N = this.N;
    this.from = new Float32Array(N * 4);
    this.to = new Float32Array(N * 4);
    this.seed = new Float32Array(N * 3);
    for (let i = 0; i < N; i++) { this.seed[i * 3] = Math.random(); this.seed[i * 3 + 1] = Math.random(); this.seed[i * 3 + 2] = Math.random(); }
    const buf = (data, loc, size) => {
      const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
      const a = gl.getAttribLocation(pr, loc); gl.enableVertexAttribArray(a); gl.vertexAttribPointer(a, size, gl.FLOAT, false, 0, 0);
      return b;
    };
    this.bFrom = buf(this.from, 'aFrom', 4);
    this.bTo = buf(this.to, 'aTo', 4);
    buf(this.seed, 'aSeed', 3);
    gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);

    this.morphStart = -1e9; this.morphDur = 1; this.scatter = 0;
    this.cam = {dist: 4.4, pitch: 0.4, yaw: 0};
    this.camTo = {dist: 4.4, pitch: 0.4};
    this.spin = 0.09;
    this.noise = 0.035; this.noiseTo = 0.035;
    this.ptr = {x: 0, y: 0, tx: 0, ty: 0, on: 0, ton: 0};
    this.colors = {bg: [0.1, 0.12, 0.12], base: [0.7, 0.75, 0.7], accent: [0.85, 0.98, 0.3]};
    this.running = false; this.visible = true; this.last = 0; this.t = 0; this.lastDraw = 0;
    this.frames = 0; this.statT = 0; this.ema = 16; this.warm = 0; this.fps = 0;

    const io = new IntersectionObserver(([e]) => { this.visible = e.isIntersecting; this.kick(); });
    io.observe(canvas);
    new ResizeObserver(() => this.resize()).observe(canvas);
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
    this.resize();
  }

  setColors({bg, base, accent}) { this.colors = {bg, base, accent}; this.renderOnce(); }

  /** 当前（不含流动噪声）的位置，切换时从这里接着走，不会跳。 */
  settle() {
    const now = performance.now() / 1000;
    const m = (now - this.morphStart) / this.morphDur;
    const {from, to, seed, N} = this;
    if (m >= 1) { from.set(to); return; }
    for (let i = 0; i < N; i++) {
      const k = smooth(clamp((m - seed[i * 3] * 0.45) / 0.55, 0, 1));
      const o = i * 4;
      for (let j = 0; j < 4; j++) from[o + j] += (to[o + j] - from[o + j]) * k;
    }
  }

  /** 换形态。target 是 Float32Array(N*4)；cam 可带 dist / pitch。 */
  morph(target, {dur = 2.6, scatter = 0.32, cam} = {}) {
    this.settle();
    this.to.set(target.subarray(0, this.N * 4));
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bFrom); gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.from);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bTo); gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.to);
    this.morphStart = performance.now() / 1000; this.morphDur = dur; this.scatter = scatter;
    if (cam) Object.assign(this.camTo, cam);
    this.kick();
  }

  /** 不过渡，直接摆好（首帧用）。 */
  place(target, cam) {
    this.to.set(target.subarray(0, this.N * 4));
    this.from.set(this.to);
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bFrom); gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.from);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bTo); gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.to);
    this.morphStart = -1e9;
    if (cam) { Object.assign(this.camTo, cam); Object.assign(this.cam, cam); }
    this.renderOnce();
  }

  resize() {
    const r = this.cv.getBoundingClientRect();
    const w = Math.max(1, Math.round(r.width * this.dpr)), h = Math.max(1, Math.round(r.height * this.dpr));
    if (this.cv.width !== w || this.cv.height !== h) { this.cv.width = w; this.cv.height = h; }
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
    const dt = Math.min(0.1, (now - this.last) / 1000);
    if (this.fpsCap && now - this.lastDraw < 1000 / this.fpsCap - 2) { this.raf = requestAnimationFrame((t) => this.loop(t)); return; }
    this.last = now;
    const gap = now - this.lastDraw; this.lastDraw = now;
    if (gap < 200) this.adapt(gap);
    this.t += dt;
    this.step(dt);
    this.render();
    this.raf = requestAnimationFrame((t) => this.loop(t));
  }

  /** 按实测帧间隔增减绘制数量。 */
  adapt(gap) {
    this.ema += (gap - this.ema) * 0.08;
    this.frames++;
    if ((this.warm += gap) > 1500) {
      const budget = this.fpsCap ? 1000 / this.fpsCap : 1000 / 60;
      if (this.ema > budget * 1.45 && this.draw > this.minDraw) { this.draw = Math.max(this.minDraw, Math.floor(this.draw * 0.75)); this.warm = 0; }
      else if (this.ema < budget * 1.1 && this.draw < this.N) { this.draw = Math.min(this.N, Math.floor(this.draw * 1.15)); this.warm = 600; }
    }
    if ((this.statT += gap) > 500) {
      this.fps = Math.round((this.frames * 1000) / this.statT);
      this.frames = 0; this.statT = 0;
      this.onStats?.({fps: this.fps, count: this.draw, total: this.N, tier: this.tier});
    }
  }

  step(dt) {
    const c = this.cam, to = this.camTo, p = this.ptr;
    const e = 1 - Math.exp(-dt * 1.6);
    c.dist += (to.dist - c.dist) * e;
    c.pitch += (to.pitch - c.pitch) * e;
    c.yaw += dt * this.spin;
    this.noise += (this.noiseTo - this.noise) * e;
    const ep = 1 - Math.exp(-dt * 4);
    p.x += (p.tx - p.x) * ep; p.y += (p.ty - p.y) * ep; p.on += (p.ton - p.on) * (1 - Math.exp(-dt * 3));
  }

  renderOnce() { if (!this.raf) this.render(); }

  render() {
    const gl = this.gl, u = this.u, W = this.cv.width, H = this.cv.height;
    gl.viewport(0, 0, W, H);
    const b = this.colors.bg;
    gl.clearColor(b[0], b[1], b[2], 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    const aspect = W / H, fov = 0.62, f = 1 / Math.tan(fov / 2), near = 0.1, far = 30;
    // 竖屏时把视野放宽，保证整团东西放得下
    const fx = aspect < 1 ? f : f / aspect, fy = aspect < 1 ? f * aspect : f;
    gl.uniformMatrix4fv(u.uProj, false, [fx, 0, 0, 0, 0, fy, 0, 0, 0, 0, (far + near) / (near - far), -1, 0, 0, (2 * far * near) / (near - far), 0]);
    const c = this.cam, p = this.ptr;
    const yaw = c.yaw + p.x * 0.35 * p.on, pitch = c.pitch - p.y * 0.16 * p.on;
    const cy = Math.cos(yaw), sy = Math.sin(yaw), cx = Math.cos(pitch), sx = Math.sin(pitch);
    gl.uniformMatrix4fv(u.uView, false, [cy, sx * sy, -cx * sy, 0, 0, cx, sx, 0, sy, -sx * cy, cx * cy, 0, 0, 0, -c.dist, 1]);
    const now = performance.now() / 1000;
    gl.uniform1f(u.uMorph, (now - this.morphStart) / this.morphDur);
    gl.uniform1f(u.uTime, this.t);
    gl.uniform1f(u.uNoise, this.noise);
    gl.uniform1f(u.uScatter, this.scatter);
    const proj = (Math.min(W, H) / 2) * Math.min(fx, fy);
    const lite = this.tier === 'lite';
    gl.uniform1f(u.uSize, 0.0105 * proj * (lite ? 1.35 : 1));
    gl.uniform1f(u.uDof, (lite ? 0.9 : 6) * this.dpr * (H / 900));
    gl.uniform1f(u.uFocus, c.dist);
    gl.uniform1f(u.uMaxSize, (lite ? 5 : 24) * this.dpr);
    gl.uniform1f(u.uAlpha, clamp(Math.sqrt(9000 / this.draw) * 0.34, 0.2, 0.9) * (lite ? 1.3 : 1));
    gl.uniform1f(u.uAspect, aspect);
    gl.uniform3f(u.uPtr, p.x, p.y, p.on);
    gl.uniform3fv(u.uBase, this.colors.base);
    gl.uniform3fv(u.uAccent, this.colors.accent);
    gl.drawArrays(gl.POINTS, 0, this.draw);
  }
}
