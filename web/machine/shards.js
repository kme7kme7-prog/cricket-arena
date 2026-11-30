// 实体视图（有显卡时）：每条鱼是一个实体小单元，用 Three.js 画。
//
// 默认是「卵石」质感档，照着影棚静物的路子做：
// - 单元：圆润的卵石（每颗压扁的比例不同），大小按幂律分布——大多数很小，夹着少数很大的
// - 材质：白灰色物理材质 + 清漆层；单色，强调色只在关键时刻（弹道图）出现
// - 光：投影主光 + 跟着镜头走的背后轮廓光 + 影棚环境反射
// - 后期：多重采样 → 环境光遮蔽（卵石挨着的地方压暗）→ 浅景深（对焦在主体中心，前后虚）
//         → 克制的泛光 → 色调映射 → 胶片颗粒和暗角
// - 镜头贴近、运动放慢（倍率在 LOOKS 里，由 machine.js 交给鱼群模拟）
// 其它单元（?unit=grain|bead|cube|shard）保留做对比：顺着游向摆、转弯侧倾、无景深。
//
// 变换矩阵在 CPU 上算好交给 InstancedMesh，阴影、环境光遮蔽和景深才能拿到真实的几何。
// 调试：?ao=0 关环境光遮蔽，?shadow=0 关阴影，?dof=0 关景深。

import * as THREE from 'three';
import {EffectComposer} from '/vendor/three-0.170.0/addons/postprocessing/EffectComposer.js';
import {RenderPass} from '/vendor/three-0.170.0/addons/postprocessing/RenderPass.js';
import {GTAOPass} from '/vendor/three-0.170.0/addons/postprocessing/GTAOPass.js';
import {BokehPass} from '/vendor/three-0.170.0/addons/postprocessing/BokehPass.js';
import {UnrealBloomPass} from '/vendor/three-0.170.0/addons/postprocessing/UnrealBloomPass.js';
import {OutputPass} from '/vendor/three-0.170.0/addons/postprocessing/OutputPass.js';
import {ShaderPass} from '/vendor/three-0.170.0/addons/postprocessing/ShaderPass.js';
import {RoomEnvironment} from '/vendor/three-0.170.0/addons/environments/RoomEnvironment.js';
import {FOV} from '/machine/particles.js';

/** 细长的双锥鱼身：头 +z，尾 -z；腰部左右薄、上下高。不共用顶点，法线自然是平的。 */
function shardGeometry() {
  const N = [0, 0, 0.6], T = [0, 0, -0.5];
  const A = [0.045, 0, 0.08], B = [0, 0.12, 0.04], C = [-0.045, 0, 0.08], D = [0, -0.1, 0.06];
  const tris = [N, A, B, N, B, C, N, C, D, N, D, A, T, B, A, T, C, B, T, D, C, T, A, D];
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(tris.flat(), 3));
  g.computeVertexNormals();
  return g;
}

// 各档：几何、着色、尺寸分布、朝向方式、材质、后期、镜头与节奏
//   size(r)  r 是 0..1 的随机数，返回这颗的尺寸（世界单位）
//   orient   'swim' 顺着游向摆 + 转弯侧倾；'tumble' 各自绕随机轴慢慢翻滚
export const LOOKS = {
  pebble: {
    geo: () => new THREE.IcosahedronGeometry(0.5, 2), flat: false,
    size: (r) => 0.024 * (0.4 + 4.2 * r ** 5), orient: 'tumble',
    material: () => new THREE.MeshPhysicalMaterial({color: 0xffffff, metalness: 0, roughness: 0.38, clearcoat: 0.8, clearcoatRoughness: 0.22}),
    mono: true, env: 0.3, key: 3.4, rim: 1.8, exposure: 0.95, ao: {radius: 0.16, intensity: 1.15}, dof: {aperture: 0.012, maxblur: 0.014},
    bloom: [0.22, 0.5, 0.88], grain: 0.055, vignette: 0.55, bgDark: 0.6, camScale: 0.92, tempo: 0.55, count: 9000, countMobile: 5000,
  },
  grain: {
    geo: () => new THREE.SphereGeometry(0.5, 16, 10).scale(0.3, 0.3, 1), flat: false,
    size: (r) => 0.034 * (0.94 + r * 0.12), orient: 'swim',
    material: () => new THREE.MeshStandardMaterial({color: 0xffffff, metalness: 0.55, roughness: 0.25}),
    mono: false, env: 0.85, ao: {radius: 0.09, intensity: 0.85}, dof: null, bloom: [0.32, 0.5, 0.86], grain: 0, vignette: 0, bgDark: 0, camScale: 1, tempo: 1,
  },
  bead: {
    geo: () => new THREE.IcosahedronGeometry(0.5, 3), flat: false,
    size: (r) => 0.024 * (0.94 + r * 0.12), orient: 'swim',
    material: () => new THREE.MeshStandardMaterial({color: 0xffffff, metalness: 0.25, roughness: 0.28}),
    mono: false, env: 0.85, ao: {radius: 0.09, intensity: 0.85}, dof: null, bloom: [0.32, 0.5, 0.86], grain: 0, vignette: 0, bgDark: 0, camScale: 1, tempo: 1,
  },
  cube: {
    geo: () => new THREE.BoxGeometry(0.62, 0.62, 0.62), flat: true,
    size: (r) => 0.026 * (0.96 + r * 0.08), orient: 'swim',
    material: () => new THREE.MeshStandardMaterial({color: 0xffffff, metalness: 0.4, roughness: 0.35, flatShading: true}),
    mono: false, env: 0.85, ao: {radius: 0.09, intensity: 0.85}, dof: null, bloom: [0.32, 0.5, 0.86], grain: 0, vignette: 0, bgDark: 0, camScale: 1, tempo: 1,
  },
  shard: {
    geo: shardGeometry, flat: true,
    size: (r) => 0.0275 * (0.77 + r * 0.47), orient: 'swim',
    material: () => new THREE.MeshStandardMaterial({color: 0xffffff, metalness: 0.88, roughness: 0.2, flatShading: true}),
    mono: false, env: 0.85, ao: {radius: 0.09, intensity: 0.85}, dof: null, bloom: [0.32, 0.5, 0.86], grain: 0, vignette: 0, bgDark: 0, camScale: 1, tempo: 1,
  },
};

export function lookName() {
  const u = new URLSearchParams(location.search).get('unit');
  return LOOKS[u] ? u : 'pebble';
}

// 胶片颗粒 + 暗角（放在色调映射之后）
const GrainShader = {
  uniforms: {tDiffuse: {value: null}, uTime: {value: 0}, uAmount: {value: 0.05}, uVig: {value: 0.5}},
  vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
  fragmentShader: `
    uniform sampler2D tDiffuse; uniform float uTime, uAmount, uVig; varying vec2 vUv;
    float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
    void main() {
      vec4 c = texture2D(tDiffuse, vUv);
      c.rgb += (hash(vUv * 1000.0 + fract(uTime) * 61.0) - 0.5) * uAmount;
      float d = distance(vUv, vec2(0.5));
      c.rgb *= mix(1.0, smoothstep(0.92, 0.28, d), uVig);
      gl_FragColor = c;
    }`,
};

export class ShardView {
  constructor(canvas, N, seed, {dpr}) {
    const q = new URLSearchParams(location.search);
    this.cv = canvas; this.N = N; this.seed = seed; this.dpr = dpr; this.n = 0; this.pos = null; this.vel = null;
    const L = this.look = LOOKS[lookName()];
    const shadows = q.get('shadow') !== '0';
    const useAO = q.get('ao') !== '0';
    const useDof = q.get('dof') !== '0' && !!L.dof;

    const r = this.renderer = new THREE.WebGLRenderer({canvas, antialias: false, powerPreference: 'high-performance'});
    r.setPixelRatio(dpr);
    r.toneMapping = THREE.ACESFilmicToneMapping;
    r.toneMappingExposure = L.exposure ?? 1.05;
    r.shadowMap.enabled = shadows;
    r.shadowMap.type = THREE.PCFSoftShadowMap;

    const scene = this.scene = new THREE.Scene();
    scene.background = new THREE.Color(0x0c0e0e);
    scene.fog = new THREE.Fog(0x0c0e0e, 4, 9);
    const pm = new THREE.PMREMGenerator(r);
    scene.environment = pm.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environmentIntensity = L.env;
    pm.dispose();

    this.camera = new THREE.PerspectiveCamera(35, 1, 0.1, 30);

    const key = new THREE.DirectionalLight(0xffffff, L.key ?? 2.8);
    key.position.set(2.2, 3.6, 1.4);
    key.castShadow = shadows;
    key.shadow.mapSize.set(2048, 2048);
    Object.assign(key.shadow.camera, {left: -2.2, right: 2.2, top: 2.2, bottom: -2.2, near: 0.5, far: 9});
    key.shadow.bias = -0.0004;
    key.shadow.normalBias = 0.012;
    scene.add(key);
    // 轮廓光：每帧摆到镜头的斜后方，给每颗卵石勾一道亮边
    this.rim = new THREE.DirectionalLight(0xffffff, L.rim ?? 0.45);
    scene.add(this.rim);

    const mesh = this.mesh = new THREE.InstancedMesh(L.geo(), L.material(), N);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(N * 3), 3);
    mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
    mesh.castShadow = shadows; mesh.receiveShadow = shadows;
    mesh.frustumCulled = false;
    mesh.count = 0;
    scene.add(mesh);

    // 每颗的固定属性：尺寸、压扁比例、翻滚轴与转速（由种子派生）
    this.size = new Float32Array(N);
    this.squash = new Float32Array(N * 3);
    this.axis = new Float32Array(N * 3);
    this.spinRate = new Float32Array(N);
    const fr = (x) => x - Math.floor(x);
    for (let i = 0; i < N; i++) {
      const s0 = seed[i * 4], s1 = seed[i * 4 + 1], s2 = seed[i * 4 + 2], s3 = seed[i * 4 + 3];
      this.size[i] = L.size(s1);
      this.squash[i * 3] = 0.72 + 0.28 * fr(s0 * 7.31); this.squash[i * 3 + 1] = 0.62 + 0.38 * fr(s2 * 5.17); this.squash[i * 3 + 2] = 0.8 + 0.2 * fr(s3 * 3.93);
      const a = fr(s2 * 13.7) * 6.283, b = Math.acos(2 * fr(s3 * 11.3) - 1);
      this.axis[i * 3] = Math.sin(b) * Math.cos(a); this.axis[i * 3 + 1] = Math.cos(b); this.axis[i * 3 + 2] = Math.sin(b) * Math.sin(a);
      this.spinRate[i] = (0.12 + 0.35 * fr(s0 * 3.7)) * (fr(s1 * 9.1) < 0.5 ? -1 : 1);
    }
    this.fwd = new Float32Array(N * 3);
    for (let i = 0; i < N; i++) this.fwd[i * 3 + 2] = 1;
    this.bank = new Float32Array(N);
    this.lastT = 0;

    // 后期链
    const rt = new THREE.WebGLRenderTarget(1, 1, {type: THREE.HalfFloatType, samples: 4});
    const comp = this.composer = new EffectComposer(r, rt);
    comp.addPass(new RenderPass(scene, this.camera));
    if (useAO) {
      this.ao = new GTAOPass(scene, this.camera, 1, 1);
      this.ao.updateGtaoMaterial({radius: L.ao.radius, distanceExponent: 1.6, thickness: 1, scale: 1.1, samples: 12});
      this.ao.updatePdMaterial({lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 6, rings: 2, samples: 12});
      this.ao.blendIntensity = L.ao.intensity;
      comp.addPass(this.ao);
    }
    if (useDof) {
      this.dof = new BokehPass(scene, this.camera, {focus: 4, aperture: L.dof.aperture, maxblur: L.dof.maxblur});
      comp.addPass(this.dof);
    }
    this.bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), ...L.bloom);
    comp.addPass(this.bloom);
    comp.addPass(new OutputPass());
    if (L.grain || L.vignette) {
      this.grain = new ShaderPass(GrainShader);
      this.grain.uniforms.uAmount.value = L.grain;
      this.grain.uniforms.uVig.value = L.vignette;
      comp.addPass(this.grain);
    }

    this.cBase = new THREE.Color(); this.cAccent = new THREE.Color(); this.cBg = new THREE.Color(); this.cHi = new THREE.Color();
  }

  setColors(c) {
    const L = this.look;
    const lin = (rgb, out) => out.setRGB(rgb[0], rgb[1], rgb[2], THREE.SRGBColorSpace);
    lin(c.bg, this.cBg);
    if (L.bgDark) this.cBg.lerp(new THREE.Color(0x000000), L.bgDark);
    this.scene.background.copy(this.cBg);
    this.scene.fog.color.copy(this.cBg);
    const base = new THREE.Color(), flash = new THREE.Color();
    lin(c.base, base); lin(c.flash, flash);
    lin(c.accent, this.cAccent);
    if (L.mono) {
      // 单色：白灰卵石，发亮的颗粒只是更白；强调色留给关键时刻
      this.cBase.copy(flash).lerp(new THREE.Color(0xffffff), 0.2).multiplyScalar(0.5);
      this.cHi.copy(new THREE.Color(0xffffff));
    } else {
      this.cBase.copy(base).lerp(flash, 0.35).multiplyScalar(0.55);
      this.cHi.copy(this.cAccent);
    }
    this.rim.color.copy(L.mono ? new THREE.Color(0xffffff) : this.cAccent.clone().lerp(new THREE.Color(0xffffff), 0.6));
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
    const L = this.look;
    const {yaw, pitch, dist} = sim.angles();
    const cy = Math.cos(yaw), sy = Math.sin(yaw), cx = Math.cos(pitch), sx = Math.sin(pitch);
    const cam = this.camera;
    cam.position.set(-cx * sy * dist, sx * dist, cx * cy * dist);
    cam.up.set(sx * sy, cx, -sx * cy);
    cam.lookAt(0, 0, 0);
    // 轮廓光：镜头对面偏上
    this.rim.position.set(cx * sy * 3 + sx * sy * 2, -sx * 3 + cx * 2, -cx * cy * 3 - sx * cy * 2);
    this.scene.fog.near = dist - 0.6;
    this.scene.fog.far = dist + (L.mono ? 2.6 : 3.4);
    if (this.dof) this.dof.uniforms.focus.value = dist * 0.98;
    if (this.grain) this.grain.uniforms.uTime.value = sim.t;

    const n = this.n, P = this.pos, V = this.vel, S = this.seed, F = this.fwd;
    if (P) {
      const M = this.mesh.instanceMatrix.array, Cl = this.mesh.instanceColor.array;
      const t = sim.t, b = this.cBase, hi = sim.accentOn || !L.mono ? this.cAccent : this.cHi;
      const SZ = this.size, SQ = this.squash, AX = this.axis, SP = this.spinRate, BK = this.bank;
      const dt = Math.min(0.05, Math.max(0.001, t - this.lastT)); this.lastT = t;
      const ease = 1 - Math.exp(-dt * 6);
      const tumble = L.orient === 'tumble';
      for (let i = 0; i < n; i++) {
        const o = i * 4, o3 = i * 3, m = i * 16;
        const s = SZ[i] * (1 + P[o + 3] * 0.35);
        let r0x, r0y, r0z, r1x, r1y, r1z, r2x, r2y, r2z;
        if (tumble) {
          // 绕自己的随机轴慢慢翻滚（罗德里格斯公式），再按各轴压扁比例缩放
          const ax = AX[o3], ay = AX[o3 + 1], az = AX[o3 + 2];
          const ang = S[o] * 6.283 + t * SP[i], c = Math.cos(ang), sn = Math.sin(ang), k = 1 - c;
          r0x = c + ax * ax * k; r0y = ay * ax * k + az * sn; r0z = az * ax * k - ay * sn;
          r1x = ax * ay * k - az * sn; r1y = c + ay * ay * k; r1z = az * ay * k + ax * sn;
          r2x = ax * az * k + ay * sn; r2y = ay * az * k - ax * sn; r2z = c + az * az * k;
          const qx = SQ[o3] * s, qy = SQ[o3 + 1] * s, qz = SQ[o3 + 2] * s;
          r0x *= qx; r0y *= qx; r0z *= qx; r1x *= qy; r1y *= qy; r1z *= qy; r2x *= qz; r2y *= qz; r2z *= qz;
        } else {
          // 头朝游动方向（平滑转向）；速度太小时沿用上一帧的朝向
          let fx = V[o3], fy = V[o3 + 1], fz = V[o3 + 2];
          const l = Math.sqrt(fx * fx + fy * fy + fz * fz);
          const px = F[o3], py = F[o3 + 1], pz = F[o3 + 2];
          if (l > 0.02) {
            fx = px + (fx / l - px) * ease; fy = py + (fy / l - py) * ease; fz = pz + (fz / l - pz) * ease;
            const fl = Math.sqrt(fx * fx + fy * fy + fz * fz) || 1; fx /= fl; fy /= fl; fz /= fl;
            F[o3] = fx; F[o3 + 1] = fy; F[o3 + 2] = fz;
          } else { fx = px; fy = py; fz = pz; }
          let rx = fz, ry = 0, rz = -fx;
          let rl = Math.sqrt(rx * rx + rz * rz);
          if (rl < 0.05) { rx = 0; ry = -fz; rz = fy; rl = Math.sqrt(ry * ry + rz * rz) || 1; }
          rx /= rl; ry /= rl; rz /= rl;
          const ux = fy * rz - fz * ry, uy = fz * rx - fx * rz, uz = fx * ry - fy * rx;
          // 转弯侧倾：横向转弯越急倾得越多，向弯内侧
          const turn = ((fx - px) * rx + (fy - py) * ry + (fz - pz) * rz) / dt;
          const want = Math.max(-1.1, Math.min(1.1, turn * 0.35)) + (S[o + 2] - 0.5) * 0.35;
          BK[i] += (want - BK[i]) * ease;
          const ca = Math.cos(BK[i]), sa = Math.sin(BK[i]);
          r0x = (rx * ca + ux * sa) * s; r0y = (ry * ca + uy * sa) * s; r0z = (rz * ca + uz * sa) * s;
          r1x = (ux * ca - rx * sa) * s; r1y = (uy * ca - ry * sa) * s; r1z = (uz * ca - rz * sa) * s;
          r2x = fx * s; r2y = fy * s; r2z = fz * s;
        }
        M[m] = r0x; M[m + 1] = r0y; M[m + 2] = r0z; M[m + 3] = 0;
        M[m + 4] = r1x; M[m + 5] = r1y; M[m + 6] = r1z; M[m + 7] = 0;
        M[m + 8] = r2x; M[m + 9] = r2y; M[m + 10] = r2z; M[m + 11] = 0;
        M[m + 12] = P[o]; M[m + 13] = P[o + 1]; M[m + 14] = P[o + 2]; M[m + 15] = 1;
        const g = P[o + 3], k = g < 0.6 ? 0 : g > 0.95 ? 1 : (g - 0.6) / 0.35;
        Cl[o3] = b.r + (hi.r - b.r) * k; Cl[o3 + 1] = b.g + (hi.g - b.g) * k; Cl[o3 + 2] = b.b + (hi.b - b.b) * k;
      }
      this.mesh.count = n;
      this.mesh.instanceMatrix.clearUpdateRanges(); this.mesh.instanceMatrix.addUpdateRange(0, n * 16); this.mesh.instanceMatrix.needsUpdate = true;
      this.mesh.instanceColor.clearUpdateRanges(); this.mesh.instanceColor.addUpdateRange(0, n * 3); this.mesh.instanceColor.needsUpdate = true;
    }
    this.composer.render();
  }
}
