// 碎块视图（有显卡时）：每条鱼是一个实体小碎片，用 Three.js 画。
//
// - 碎片是细长的双锥鱼身（侧面高、身子薄），平面着色，每个面明暗分明
// - 朝向：头朝游动方向；转弯时向弯内侧倾，相邻的鱼一起转弯就一起侧倾、一起闪光
// - 深色金属：平时大多是暗的剪影，侧面转到对着光时才亮；强调色只给反弹点和击杀点
// - 不透明 + 深度遮挡：前面的挡住后面的，不会像叠加光点那样糊成一层雾
// - 光照：一盏投影的主光 + 一盏补光 + 室内环境反射；碎片之间互相投影
// - 后期：多重采样抗锯齿 → 环境光遮蔽（碎片挨得近的地方压暗）→ 克制的泛光 → 色调映射
// - 纵深靠雾：远处的碎片淡进背景色，不用景深模糊
//
// 变换矩阵在 CPU 上算好交给 InstancedMesh，阴影和环境光遮蔽才能拿到真实的几何。
// 调试：?ao=0 关掉环境光遮蔽，?shadow=0 关掉阴影。

import * as THREE from 'three';
import {EffectComposer} from '/vendor/three-0.170.0/addons/postprocessing/EffectComposer.js';
import {RenderPass} from '/vendor/three-0.170.0/addons/postprocessing/RenderPass.js';
import {GTAOPass} from '/vendor/three-0.170.0/addons/postprocessing/GTAOPass.js';
import {UnrealBloomPass} from '/vendor/three-0.170.0/addons/postprocessing/UnrealBloomPass.js';
import {OutputPass} from '/vendor/three-0.170.0/addons/postprocessing/OutputPass.js';
import {RoomEnvironment} from '/vendor/three-0.170.0/addons/environments/RoomEnvironment.js';
import {FOV} from '/machine/particles.js';

/** 细长的双锥鱼身：头 +z，尾 -z；腰部左右薄、上下高，两侧是会反光的「鱼腹」。
    不共用顶点，法线自然是平的。 */
function shardGeometry() {
  const N = [0, 0, 0.6], T = [0, 0, -0.5];
  const A = [0.045, 0, 0.08], B = [0, 0.12, 0.04], C = [-0.045, 0, 0.08], D = [0, -0.1, 0.06];
  const tris = [N, A, B, N, B, C, N, C, D, N, D, A, T, B, A, T, C, B, T, D, C, T, A, D];
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(tris.flat(), 3));
  g.computeVertexNormals();
  return g;
}

// 各种单元：几何、平面着色与否、尺寸（世界单位）与个体差、材质
const UNITS = {
  shard: {geo: shardGeometry, flat: true, size: 0.0275, vary: 0.47, metal: 0.88, rough: 0.2},
  bead: {geo: () => new THREE.IcosahedronGeometry(0.5, 3), flat: false, size: 0.024, vary: 0.12, metal: 0.25, rough: 0.28},
  grain: {geo: () => new THREE.SphereGeometry(0.5, 16, 10).scale(0.3, 0.3, 1), flat: false, size: 0.034, vary: 0.12, metal: 0.55, rough: 0.25},
  cube: {geo: () => new THREE.BoxGeometry(0.62, 0.62, 0.62), flat: true, size: 0.026, vary: 0.08, metal: 0.4, rough: 0.35},
};

export class ShardView {
  constructor(canvas, N, seed, {dpr}) {
    const q = new URLSearchParams(location.search);
    this.cv = canvas; this.N = N; this.seed = seed; this.dpr = dpr; this.n = 0; this.pos = null; this.vel = null;
    this.useAO = q.get('ao') !== '0';
    const shadows = q.get('shadow') !== '0';
    // 单元形状（对比用）：bead 光滑珠子 / grain 米粒椭球 / cube 小方块 / shard 碎片
    this.unit = UNITS[q.get('unit')] ? q.get('unit') : 'shard';

    const r = this.renderer = new THREE.WebGLRenderer({canvas, antialias: false, powerPreference: 'high-performance'});
    r.setPixelRatio(dpr);
    r.toneMapping = THREE.ACESFilmicToneMapping;
    r.toneMappingExposure = 1.05;
    r.shadowMap.enabled = shadows;
    r.shadowMap.type = THREE.PCFSoftShadowMap;

    const scene = this.scene = new THREE.Scene();
    scene.background = new THREE.Color(0x101414);
    scene.fog = new THREE.Fog(0x101414, 4, 9);
    const pm = new THREE.PMREMGenerator(r);
    scene.environment = pm.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environmentIntensity = 0.85;
    pm.dispose();

    this.camera = new THREE.PerspectiveCamera(35, 1, 0.1, 30);

    const key = new THREE.DirectionalLight(0xffffff, 2.8);
    key.position.set(2.2, 3.6, 1.4);
    key.castShadow = shadows;
    key.shadow.mapSize.set(2048, 2048);
    Object.assign(key.shadow.camera, {left: -2.2, right: 2.2, top: 2.2, bottom: -2.2, near: 0.5, far: 9});
    key.shadow.bias = -0.0004;
    key.shadow.normalBias = 0.012;
    scene.add(key);
    this.fill = new THREE.DirectionalLight(0xffffff, 0.45);
    this.fill.position.set(-3, -1.2, -2);
    scene.add(this.fill);

    const U = UNITS[this.unit];
    this.sizeBase = U.size; this.sizeVar = U.vary;
    const mat = new THREE.MeshStandardMaterial({color: 0xffffff, metalness: U.metal, roughness: U.rough, flatShading: U.flat});
    const mesh = this.mesh = new THREE.InstancedMesh(U.geo(), mat, N);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(N * 3), 3);
    mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
    mesh.castShadow = shadows; mesh.receiveShadow = shadows;
    mesh.frustumCulled = false;
    mesh.count = 0;
    scene.add(mesh);

    this.fwd = new Float32Array(N * 3);
    for (let i = 0; i < N; i++) this.fwd[i * 3 + 2] = 1;
    this.bank = new Float32Array(N); // 每条鱼当前的侧倾角（平滑过）
    this.lastT = 0;

    // 后期链：多重采样渲染目标 → 环境光遮蔽 → 泛光 → 输出（色调映射 + sRGB）
    const rt = new THREE.WebGLRenderTarget(1, 1, {type: THREE.HalfFloatType, samples: 4});
    const comp = this.composer = new EffectComposer(r, rt);
    comp.addPass(new RenderPass(scene, this.camera));
    if (this.useAO) {
      this.ao = new GTAOPass(scene, this.camera, 1, 1);
      this.ao.updateGtaoMaterial({radius: 0.09, distanceExponent: 1.6, thickness: 1, scale: 1.1, samples: 12});
      this.ao.updatePdMaterial({lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 6, rings: 2, samples: 12});
      this.ao.blendIntensity = 0.85;
      comp.addPass(this.ao);
    }
    this.bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.32, 0.5, 0.86);
    comp.addPass(this.bloom);
    comp.addPass(new OutputPass());

    this.cBase = new THREE.Color(); this.cAccent = new THREE.Color(); this.cBg = new THREE.Color();
  }

  setColors(c) {
    const lin = (rgb, out) => out.setRGB(rgb[0], rgb[1], rgb[2], THREE.SRGBColorSpace);
    lin(c.bg, this.cBg);
    this.scene.background.copy(this.cBg);
    this.scene.fog.color.copy(this.cBg);
    // 碎片本色：压暗的银灰（亮度主要来自金属反射和高光），发亮的碎片取强调色
    const base = new THREE.Color(), flash = new THREE.Color();
    lin(c.base, base); lin(c.flash, flash);
    this.cBase.copy(base).lerp(flash, 0.35).multiplyScalar(0.55);
    lin(c.accent, this.cAccent);
    this.fill.color.copy(this.cAccent).lerp(new THREE.Color(0xffffff), 0.6);
  }

  resize() {
    const w = Math.max(1, this.cv.clientWidth), h = Math.max(1, this.cv.clientHeight);
    this.renderer.setSize(w, h, false);
    this.composer.setPixelRatio(this.dpr);
    this.composer.setSize(w, h);
    const aspect = w / h;
    this.camera.aspect = aspect;
    // 横屏固定竖直视角，竖屏固定水平视角（和光点视图一致）
    this.camera.fov = THREE.MathUtils.radToDeg(aspect < 1 ? 2 * Math.atan(Math.tan(FOV / 2) / aspect) : FOV);
    this.camera.updateProjectionMatrix();
  }

  upload(pos, vel, n) { this.pos = pos; this.vel = vel; this.n = n; }

  render(sim) {
    const {yaw, pitch, dist} = sim.angles();
    const cy = Math.cos(yaw), sy = Math.sin(yaw), cx = Math.cos(pitch), sx = Math.sin(pitch);
    const cam = this.camera;
    cam.position.set(-cx * sy * dist, sx * dist, cx * cy * dist);
    cam.up.set(sx * sy, cx, -sx * cy);
    cam.lookAt(0, 0, 0);
    this.scene.fog.near = dist - 0.6;
    this.scene.fog.far = dist + 3.4;

    const n = this.n, P = this.pos, V = this.vel, S = this.seed, F = this.fwd;
    if (P) {
      const M = this.mesh.instanceMatrix.array, Cl = this.mesh.instanceColor.array;
      const t = sim.t, b = this.cBase, a = this.cAccent, BK = this.bank;
      const dt = Math.min(0.05, Math.max(0.001, t - this.lastT)); this.lastT = t;
      const ease = 1 - Math.exp(-dt * 6);
      for (let i = 0; i < n; i++) {
        const o = i * 4, o3 = i * 3, m = i * 16;
        // 头朝游动方向（向新方向平滑转过去）；速度太小时沿用上一帧的朝向
        let fx = V[o3], fy = V[o3 + 1], fz = V[o3 + 2];
        const l = Math.sqrt(fx * fx + fy * fy + fz * fz);
        const px = F[o3], py = F[o3 + 1], pz = F[o3 + 2];
        if (l > 0.02) {
          fx = px + (fx / l - px) * ease; fy = py + (fy / l - py) * ease; fz = pz + (fz / l - pz) * ease;
          const fl = Math.sqrt(fx * fx + fy * fy + fz * fz) || 1; fx /= fl; fy /= fl; fz /= fl;
          F[o3] = fx; F[o3 + 1] = fy; F[o3 + 2] = fz;
        } else { fx = px; fy = py; fz = pz; }
        // 右 = 竖直 × 前（前方几乎竖直时换一根参考轴），上 = 前 × 右
        let rx = fz, ry = 0, rz = -fx;
        let rl = Math.sqrt(rx * rx + rz * rz);
        if (rl < 0.05) { rx = 0; ry = -fz; rz = fy; rl = Math.sqrt(ry * ry + rz * rz) || 1; }
        rx /= rl; ry /= rl; rz /= rl;
        const ux = fy * rz - fz * ry, uy = fz * rx - fx * rz, uz = fx * ry - fy * rx;
        // 侧倾：横向转弯速度（朝向变化投到「右」轴上）越大倾得越多，向弯内侧；每条鱼再带一点固定的个体差
        const turn = ((fx - px) * rx + (fy - py) * ry + (fz - pz) * rz) / dt;
        const want = Math.max(-1.1, Math.min(1.1, turn * 0.35)) + (S[o + 2] - 0.5) * 0.35;
        BK[i] += (want - BK[i]) * ease;
        const ang = BK[i], ca = Math.cos(ang), sa = Math.sin(ang);
        const s = this.sizeBase * (1 + (S[o + 1] - 0.5) * this.sizeVar) * (1 + P[o + 3] * 0.35);
        const r2x = (rx * ca + ux * sa) * s, r2y = (ry * ca + uy * sa) * s, r2z = (rz * ca + uz * sa) * s;
        const u2x = (ux * ca - rx * sa) * s, u2y = (uy * ca - ry * sa) * s, u2z = (uz * ca - rz * sa) * s;
        M[m] = r2x; M[m + 1] = r2y; M[m + 2] = r2z; M[m + 3] = 0;
        M[m + 4] = u2x; M[m + 5] = u2y; M[m + 6] = u2z; M[m + 7] = 0;
        M[m + 8] = fx * s; M[m + 9] = fy * s; M[m + 10] = fz * s; M[m + 11] = 0;
        M[m + 12] = P[o]; M[m + 13] = P[o + 1]; M[m + 14] = P[o + 2]; M[m + 15] = 1;
        const g = P[o + 3], k = g < 0.6 ? 0 : g > 0.95 ? 1 : (g - 0.6) / 0.35;
        Cl[o3] = b.r + (a.r - b.r) * k; Cl[o3 + 1] = b.g + (a.g - b.g) * k; Cl[o3 + 2] = b.b + (a.b - b.b) * k;
      }
      this.mesh.count = n;
      this.mesh.instanceMatrix.clearUpdateRanges(); this.mesh.instanceMatrix.addUpdateRange(0, n * 16); this.mesh.instanceMatrix.needsUpdate = true;
      this.mesh.instanceColor.clearUpdateRanges(); this.mesh.instanceColor.addUpdateRange(0, n * 3); this.mesh.instanceColor.needsUpdate = true;
    }
    this.composer.render();
  }
}
