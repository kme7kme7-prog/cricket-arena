// 实体视图（有显卡时）：精密光学仪器 + 暗调金属雕塑（Three.js）。
//
// 默认档「prism」（棱晶）：
// - 单元：CNC 倒角微棱片（32 面硬折边），暗钛陶瓷质感 + 顺流向侧倾，尺寸克制、层级分明
// - 环境光：自建高反差影棚柔光箱（纯黑暗腔 + 顶置暖白光带 + 侧冷轮廓光带 + 底缘微强调色反光），
//           告别 RoomEnvironment 的灰白塑料感
// - 材质：MeshPhysicalMaterial（暗金属 + 清漆）+ 实例级 HDR 自发光（aGlow）+ 菲涅尔边缘掠射高光，
//         普通单元沉稳如暗黑雕塑，关键信号点（反弹 / 击杀 / 波峰 / 结缝）才是精准触发泛光的 HDR 亮点
// - 舞台：装饰态配极淡赤道刻度仪；时空弹道图（FIG.RX）叠加真实迷宫墙体蓝图、上升时间标尺、
//         连续 3D 子弹/坦克轨迹细丝与反弹/击杀脉冲信标，让真实对局一眼读懂
// - 后期：4x MSAA → 精准 HDR 选择性泛光 → ACES 色调映射 → 轻光学色散 / 细腻胶片颗粒 / 暗角
//         （移除会糊出塑料光晕的单遍 BokehPass）
// 其它档（?unit=pebble|grain|bead|cube|shard）保留做对比。
// 调试：?ao=1 强制开环境光遮蔽，?ao=0 关，?shadow=0 关阴影，?dof=0 关景深。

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
import {spacetimeTransform} from '/machine/shapes.js';

/** 精密倒角微棱块：CNC 切角缎面钛陶瓷几何，宽厚比克制但有真实实体切面，能拉出完整影棚明暗过渡。 */
function prismGeometry() {
  const N = [0, 0, 0.50], T = [0, 0, -0.44];
  const z = 0.06;
  const ring = [
    [ 0.000,  0.155, z],
    [ 0.092,  0.115, z],
    [ 0.145,  0.000, z],
    [ 0.092, -0.115, z],
    [ 0.000, -0.140, z],
    [-0.092, -0.115, z],
    [-0.145,  0.000, z],
    [-0.092,  0.115, z],
  ];
  const tris = [];
  for (let i = 0; i < 8; i++) {
    const a = ring[i], b = ring[(i + 1) & 7];
    tris.push(N, b, a, T, a, b);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(tris.flat(), 3));
  g.computeVertexNormals();
  return g;
}

/** 细长的双锥鱼身（?unit=shard 对比保留）。 */
function shardGeometry() {
  const N = [0, 0, 0.6], T = [0, 0, -0.5];
  const A = [0.045, 0, 0.08], B = [0, 0.12, 0.04], C = [-0.045, 0, 0.08], D = [0, -0.1, 0.06];
  const tris = [N, A, B, N, B, C, N, C, D, N, D, A, T, B, A, T, C, B, T, D, C, T, A, D];
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(tris.flat(), 3));
  g.computeVertexNormals();
  return g;
}

/** 自建高反差影棚光箱环境贴图：纯暗腔 + 暖白顶光带 + 冰银侧轮廓带 + 主题色底缘微反光。 */
function buildStudioEnv(renderer, accentColor) {
  const pm = new THREE.PMREMGenerator(renderer);
  pm.compileEquirectangularShader();
  const s = new THREE.Scene();
  s.background = new THREE.Color(0x020303);

  const panel = (w, h, color, intensity, pos, target) => {
    const c = new THREE.Color(color).multiplyScalar(intensity);
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({color: c, side: THREE.DoubleSide}));
    m.position.set(...pos);
    m.lookAt(...target);
    s.add(m);
  };
  // 顶置宽建筑柔光带：拉出连贯丝滑的银白顶面渐变与高光
  panel(14, 4.6, 0xfff8ee, 5.2, [0.4, 5.8, 2.0], [0, 0, 0]);
  // 左后冷调掠射轮廓光带：把暗钛雕塑从影棚暗底里立体剥离
  panel(8.5, 4.8, 0xa8cae0, 3.8, [-6.0, 2.2, -3.2], [0, 0, 0]);
  // 右前柔和丝绒补光板：让实体切面读出清晰的石墨灰层次，不再碎成孤立光点
  panel(7.5, 4.4, 0xd8d5cc, 2.1, [5.6, 1.3, 4.2], [0, 0, 0]);
  // 极细高光条：让转弯侧倾的棱面闪出珠宝级切光
  panel(10, 0.55, 0xffffff, 7.8, [-1.4, 4.8, -2.2], [0, 0, 0]);
  // 底部远端主题强调色反光条：让暗钛底面悄悄吸一点卡片同源的酸绿 / 暖琥珀色
  panel(9.5, 2.8, accentColor, 1.35, [0, -4.4, -3.2], [0, 0, 0]);

  const tex = pm.fromScene(s, 0.04).texture;
  s.traverse((o) => { if (o.geometry) o.geometry.dispose(); if (o.material) o.material.dispose(); });
  pm.dispose();
  return tex;
}

/** 给 prism 材质注入实例级 HDR 自发光（aGlow）与菲涅尔掠射边缘光。 */
function makePrismMaterial(uniforms) {
  const mat = new THREE.MeshPhysicalMaterial({
    color: 0xffffff,
    metalness: 0.54,
    roughness: 0.30,
    clearcoat: 0.68,
    clearcoatRoughness: 0.16,
    flatShading: true,
  });
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uEmitColor = uniforms.uEmitColor;
    shader.uniforms.uMidEmit = uniforms.uMidEmit;
    shader.uniforms.uRimTint = uniforms.uRimTint;
    shader.uniforms.uEmitStrength = uniforms.uEmitStrength;
    shader.vertexShader = shader.vertexShader
      .replace('#include <color_pars_vertex>', `#include <color_pars_vertex>
attribute float aGlow;
varying float vGlow;`)
      .replace('#include <color_vertex>', `#include <color_vertex>
vGlow = aGlow;`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
uniform vec3 uEmitColor;
uniform vec3 uMidEmit;
uniform vec3 uRimTint;
uniform float uEmitStrength;
varying float vGlow;`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
float gHot = smoothstep(0.62, 0.96, vGlow);
float gMid = smoothstep(0.18, 0.62, vGlow) * (1.0 - gHot);
float fres = pow(1.0 - clamp(abs(dot(normalize(normal), normalize(vViewPosition))), 0.0, 1.0), 3.1);
totalEmissiveRadiance += uEmitColor * (gHot * uEmitStrength) + uMidEmit * (gMid * 0.18) + uRimTint * (fres * 0.24);`);
  };
  mat.customProgramCacheKey = () => 'aob-prism-v2';
  return mat;
}

export const LOOKS = {
  prism: {
    geo: prismGeometry, flat: true, studio: true, stage: true, customGlow: true,
    size: (r) => 0.032 * (0.62 + 0.56 * r + 0.85 * (r ** 7)), orient: 'swim',
    env: 1.45, key: 2.9, rim: 2.2, exposure: 1.08, ao: null, dof: null,
    bloom: [0.34, 0.36, 0.92], grain: 0.02, vignette: 0.42, chroma: 0.00075,
    bgDark: 0.68, camScale: 0.95, tempo: 0.72, count: 10500, countMobile: 5600,
  },
  pebble: {
    geo: () => new THREE.IcosahedronGeometry(0.5, 2), flat: false,
    size: (r) => 0.024 * (0.4 + 4.2 * r ** 5), orient: 'tumble',
    material: () => new THREE.MeshPhysicalMaterial({color: 0xffffff, metalness: 0, roughness: 0.38, clearcoat: 0.8, clearcoatRoughness: 0.22}),
    mono: true, env: 0.3, key: 3.4, rim: 1.8, exposure: 0.95, ao: {radius: 0.16, intensity: 1.15}, dof: {aperture: 0.012, maxblur: 0.014},
    bloom: [0.22, 0.5, 0.88], grain: 0.055, vignette: 0.55, chroma: 0, bgDark: 0.6, camScale: 0.92, tempo: 0.55, count: 9000, countMobile: 5000,
  },
  grain: {
    geo: () => new THREE.SphereGeometry(0.5, 16, 10).scale(0.3, 0.3, 1), flat: false,
    size: (r) => 0.034 * (0.94 + r * 0.12), orient: 'swim',
    material: () => new THREE.MeshStandardMaterial({color: 0xffffff, metalness: 0.55, roughness: 0.25}),
    mono: false, env: 0.85, ao: {radius: 0.09, intensity: 0.85}, dof: null, bloom: [0.32, 0.5, 0.86], grain: 0, vignette: 0, chroma: 0, bgDark: 0, camScale: 1, tempo: 1,
  },
  bead: {
    geo: () => new THREE.IcosahedronGeometry(0.5, 3), flat: false,
    size: (r) => 0.024 * (0.94 + r * 0.12), orient: 'swim',
    material: () => new THREE.MeshStandardMaterial({color: 0xffffff, metalness: 0.25, roughness: 0.28}),
    mono: false, env: 0.85, ao: {radius: 0.09, intensity: 0.85}, dof: null, bloom: [0.32, 0.5, 0.86], grain: 0, vignette: 0, chroma: 0, bgDark: 0, camScale: 1, tempo: 1,
  },
  cube: {
    geo: () => new THREE.BoxGeometry(0.62, 0.62, 0.62), flat: true,
    size: (r) => 0.026 * (0.96 + r * 0.08), orient: 'swim',
    material: () => new THREE.MeshStandardMaterial({color: 0xffffff, metalness: 0.4, roughness: 0.35, flatShading: true}),
    mono: false, env: 0.85, ao: {radius: 0.09, intensity: 0.85}, dof: null, bloom: [0.32, 0.5, 0.86], grain: 0, vignette: 0, chroma: 0, bgDark: 0, camScale: 1, tempo: 1,
  },
  shard: {
    geo: shardGeometry, flat: true,
    size: (r) => 0.0275 * (0.77 + r * 0.47), orient: 'swim',
    material: () => new THREE.MeshStandardMaterial({color: 0xffffff, metalness: 0.88, roughness: 0.2, flatShading: true}),
    mono: false, env: 0.85, ao: {radius: 0.09, intensity: 0.85}, dof: null, bloom: [0.32, 0.5, 0.86], grain: 0, vignette: 0, chroma: 0, bgDark: 0, camScale: 1, tempo: 1,
  },
};

export function lookName() {
  const u = new URLSearchParams(location.search).get('unit');
  return LOOKS[u] ? u : 'prism';
}

// 光学终饰着色器：极轻边缘色散 + 细腻胶片颗粒 + 深邃暗角
const OpticsShader = {
  uniforms: {tDiffuse: {value: null}, uTime: {value: 0}, uAmount: {value: 0.022}, uVig: {value: 0.44}, uChroma: {value: 0.00085}},
  vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
  fragmentShader: `
    uniform sampler2D tDiffuse; uniform float uTime, uAmount, uVig, uChroma; varying vec2 vUv;
    float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
    void main() {
      vec2 d = vUv - 0.5;
      float r2 = dot(d, d);
      vec3 col;
      if (uChroma > 0.0) {
        vec2 off = d * (uChroma * r2 * 4.0);
        col.r = texture2D(tDiffuse, vUv + off).r;
        col.g = texture2D(tDiffuse, vUv).g;
        col.b = texture2D(tDiffuse, vUv - off).b;
      } else {
        col = texture2D(tDiffuse, vUv).rgb;
      }
      // 极克制的影棚中心微背光：托出暗色雕塑轮廓，避免死黑吞边
      float studioGlow = exp(-r2 * 4.2) * 0.032;
      col += vec3(studioGlow * 0.88, studioGlow, studioGlow * 0.96);
      // 暗部克制颗粒，避免死黑里噪点泛白
      float luma = dot(col, vec3(0.299, 0.587, 0.114));
      float n = (hash(vUv * 1123.0 + fract(uTime * 1.7) * 73.0) - 0.5) * uAmount * (0.4 + 0.6 * smoothstep(0.0, 0.25, luma));
      col += n;
      float vig = mix(1.0, smoothstep(0.96, 0.26, sqrt(r2)), uVig);
      col *= vig;
      gl_FragColor = vec4(max(col, 0.0), 1.0);
    }`,
};

/** 精密赤道刻度台：在装饰态下极克制地提供空间地平线与光学仪器比例感。 */
function buildCalibRig() {
  const g = new THREE.Group();
  const y = -1.14;
  const lineMat = (opacity) => new THREE.LineBasicMaterial({color: 0xb8c8c0, transparent: true, opacity, depthWrite: false});

  const ring = (rad, segs, opacity) => {
    const pts = [];
    for (let i = 0; i <= segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      pts.push(Math.cos(a) * rad, y, Math.sin(a) * rad);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    const l = new THREE.Line(geo, lineMat(opacity));
    l.userData.baseOpacity = opacity;
    g.add(l);
  };
  ring(1.58, 128, 0.14);
  ring(1.94, 128, 0.065);

  // 72 格精密刻度 + 四个方向主十字微标
  const ticks = [];
  for (let i = 0; i < 72; i++) {
    const a = (i / 72) * Math.PI * 2, major = i % 6 === 0;
    const r0 = 1.58, r1 = major ? 1.69 : 1.63;
    ticks.push(Math.cos(a) * r0, y, Math.sin(a) * r0, Math.cos(a) * r1, y, Math.sin(a) * r1);
  }
  for (let k = 0; k < 4; k++) {
    const a = (k * Math.PI) / 2;
    ticks.push(Math.cos(a) * 1.94, y, Math.sin(a) * 1.94, Math.cos(a) * 2.16, y, Math.sin(a) * 2.16);
  }
  const tg = new THREE.BufferGeometry();
  tg.setAttribute('position', new THREE.Float32BufferAttribute(ticks, 3));
  const tl = new THREE.LineSegments(tg, lineMat(0.16));
  tl.userData.baseOpacity = 0.16;
  g.add(tl);
  return g;
}

export class ShardView {
  constructor(canvas, N, seed, {dpr}) {
    const q = new URLSearchParams(location.search);
    this.cv = canvas; this.N = N; this.seed = seed; this.dpr = dpr; this.n = 0; this.pos = null; this.vel = null;
    const L = this.look = LOOKS[lookName()];
    const shadows = q.get('shadow') !== '0';
    const aoParam = q.get('ao');
    const useAO = aoParam === '1' ? true : aoParam === '0' ? false : !!L.ao;
    const useDof = q.get('dof') !== '0' && !!L.dof;

    const r = this.renderer = new THREE.WebGLRenderer({canvas, antialias: false, powerPreference: 'high-performance'});
    r.setPixelRatio(dpr);
    r.toneMapping = THREE.ACESFilmicToneMapping;
    r.toneMappingExposure = L.exposure ?? 1.05;
    r.shadowMap.enabled = shadows;
    r.shadowMap.type = THREE.PCFSoftShadowMap;

    const scene = this.scene = new THREE.Scene();
    scene.background = new THREE.Color(0x060808);
    scene.fog = new THREE.Fog(0x060808, 4.2, 9.2);

    this.envTex = null;
    if (!L.studio) {
      const pm = new THREE.PMREMGenerator(r);
      scene.environment = pm.fromScene(new RoomEnvironment(), 0.04).texture;
      pm.dispose();
    }
    scene.environmentIntensity = L.env;

    this.camera = new THREE.PerspectiveCamera(35, 1, 0.1, 30);

    // 主光：略带暖调的建筑顶侧光
    const key = this.key = new THREE.DirectionalLight(L.studio ? 0xfff6e8 : 0xffffff, L.key ?? 2.8);
    key.position.set(2.4, 3.8, 1.6);
    key.castShadow = shadows;
    key.shadow.mapSize.set(2048, 2048);
    Object.assign(key.shadow.camera, {left: -2.2, right: 2.2, top: 2.2, bottom: -2.2, near: 0.5, far: 9});
    key.shadow.bias = -0.0004;
    key.shadow.normalBias = 0.012;
    scene.add(key);

    // 轮廓光：每帧跟在镜头斜后上方，给暗色棱片勾出银蓝锐边
    this.rim = new THREE.DirectionalLight(L.studio ? 0xc2dced : 0xffffff, L.rim ?? 0.45);
    scene.add(this.rim);

    // 指针互动高光灯：鼠标划过屏幕时，微弱柔光掠过暗钛棱片表面
    if (L.studio) {
      this.ptrLight = new THREE.PointLight(0xffffff, 0, 3.6, 2);
      scene.add(this.ptrLight);
    }

    // 材质与自定义 HDR 发光 uniform
    this.shaderUniforms = {
      uEmitColor: {value: new THREE.Color(0xd9fb51)},
      uMidEmit: {value: new THREE.Color(0x8fa89e)},
      uRimTint: {value: new THREE.Color(0x9bb2bd)},
      uEmitStrength: {value: 2.4},
    };
    const geo = L.geo();
    const mat = L.customGlow ? makePrismMaterial(this.shaderUniforms) : L.material();
    this.glowAttr = L.customGlow ? new THREE.InstancedBufferAttribute(new Float32Array(N), 1) : null;
    if (this.glowAttr) {
      this.glowAttr.setUsage(THREE.DynamicDrawUsage);
      geo.setAttribute('aGlow', this.glowAttr);
    }

    const mesh = this.mesh = new THREE.InstancedMesh(geo, mat, N);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(N * 3), 3);
    mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
    mesh.castShadow = shadows; mesh.receiveShadow = shadows;
    mesh.frustumCulled = false;
    mesh.count = 0;
    scene.add(mesh);

    // 3D 光学仪器舞台（仅 prism 启用）
    this.mode = 'decor';
    this.calibAlpha = 1;
    this.stAlpha = 0;
    this.stGroup = null;
    this.stScan = null;
    this.stBounds = null;
    if (L.stage) {
      this.calibGroup = buildCalibRig();
      scene.add(this.calibGroup);
    }

    // 每颗的固定属性
    this.size = new Float32Array(N);
    this.squash = new Float32Array(N * 3);
    this.axis = new Float32Array(N * 3);
    this.spinRate = new Float32Array(N);
    this.tone = new Float32Array(N); // 每颗微弱明暗阶差，增加材质层次感
    const fr = (x) => x - Math.floor(x);
    for (let i = 0; i < N; i++) {
      const s0 = seed[i * 4], s1 = seed[i * 4 + 1], s2 = seed[i * 4 + 2], s3 = seed[i * 4 + 3];
      this.size[i] = L.size(s1);
      this.squash[i * 3] = 0.72 + 0.28 * fr(s0 * 7.31);
      this.squash[i * 3 + 1] = 0.62 + 0.38 * fr(s2 * 5.17);
      this.squash[i * 3 + 2] = 0.8 + 0.2 * fr(s3 * 3.93);
      const a = fr(s2 * 13.7) * 6.283, b = Math.acos(2 * fr(s3 * 11.3) - 1);
      this.axis[i * 3] = Math.sin(b) * Math.cos(a);
      this.axis[i * 3 + 1] = Math.cos(b);
      this.axis[i * 3 + 2] = Math.sin(b) * Math.sin(a);
      this.spinRate[i] = (0.12 + 0.35 * fr(s0 * 3.7)) * (fr(s1 * 9.1) < 0.5 ? -1 : 1);
      this.tone[i] = 0.72 + 0.56 * fr(s0 * 5.71 + s3 * 2.13);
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
      const aoCfg = L.ao || {radius: 0.1, intensity: 0.6};
      this.ao = new GTAOPass(scene, this.camera, 1, 1);
      this.ao.updateGtaoMaterial({radius: aoCfg.radius, distanceExponent: 1.6, thickness: 1, scale: 1.1, samples: 12});
      this.ao.updatePdMaterial({lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 6, rings: 2, samples: 12});
      this.ao.blendIntensity = aoCfg.intensity;
      comp.addPass(this.ao);
    }
    if (useDof) {
      this.dof = new BokehPass(scene, this.camera, {focus: 4, aperture: L.dof.aperture, maxblur: L.dof.maxblur});
      comp.addPass(this.dof);
    }
    this.bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), ...L.bloom);
    comp.addPass(this.bloom);
    comp.addPass(new OutputPass());
    if (L.grain || L.vignette || L.chroma) {
      this.grain = new ShaderPass(OpticsShader);
      this.grain.uniforms.uAmount.value = L.grain || 0;
      this.grain.uniforms.uVig.value = L.vignette || 0;
      this.grain.uniforms.uChroma.value = L.chroma || 0;
      comp.addPass(this.grain);
    }

    this.cBase = new THREE.Color(); this.cAccent = new THREE.Color(); this.cBg = new THREE.Color(); this.cHi = new THREE.Color();
    this.cMuted = new THREE.Color();
  }

  setMode(mode) { this.mode = mode || 'decor'; }

  /** 为真实迷宫坦克回放构建 3D 建筑感时空蓝图：迷宫底墙 + 时间立柱 + 连续弹道/坦克细丝 + 反弹/击杀信标。 */
  setSpacetime(s) {
    if (!this.look.stage || !s) return;
    if (this.stGroup) {
      this.stGroup.traverse((o) => { if (o.geometry) o.geometry.dispose(); if (o.material) o.material.dispose(); });
      this.scene.remove(this.stGroup);
      this.stGroup = null;
      this.stScan = null;
    }
    const {X, Y, Z, floor, top, halfW, halfH} = spacetimeTransform(s);
    this.stBounds = {floor, top, halfW, halfH};
    const g = new THREE.Group();
    const addLines = (pts, color, opacity, tag = 'line') => {
      if (!pts.length) return null;
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
      const mat = new THREE.LineBasicMaterial({color, transparent: true, opacity: 0, depthWrite: false});
      const obj = new THREE.LineSegments(geo, mat);
      obj.userData.baseOpacity = opacity;
      obj.userData.role = tag;
      g.add(obj);
      return obj;
    };

    // 1. 场地外框 + 四角时间立柱与四分刻度（直观交代“水平面是场地，向上是时间”）
    const frame = [
      -halfW, floor, -halfH,  halfW, floor, -halfH,
       halfW, floor, -halfH,  halfW, floor,  halfH,
       halfW, floor,  halfH, -halfW, floor,  halfH,
      -halfW, floor,  halfH, -halfW, floor, -halfH,
      // 顶面极淡时间封顶框
      -halfW, top, -halfH,  halfW, top, -halfH,
       halfW, top, -halfH,  halfW, top,  halfH,
       halfW, top,  halfH, -halfW, top,  halfH,
      -halfW, top,  halfH, -halfW, top, -halfH,
    ];
    const corners = [[-halfW, -halfH], [halfW, -halfH], [halfW, halfH], [-halfW, halfH]];
    for (const [cx, cz] of corners) {
      frame.push(cx, floor, cz, cx, top, cz);
      for (let q = 1; q <= 3; q++) {
        const yy = floor + (top - floor) * (q / 4);
        const dx = cx > 0 ? -0.07 : 0.07, dz = cz > 0 ? -0.07 : 0.07;
        frame.push(cx, yy, cz, cx + dx, yy, cz, cx, yy, cz, cx, yy, cz + dz);
      }
    }
    addLines(frame, 0x9ab0a6, 0.22, 'frame');

    // 1b. 底面激光蚀刻单元格细网格（精确对应迷宫 cols x rows）
    if (s.cols && s.rows && s.cell) {
      const gridPts = [];
      for (let c = 1; c < s.cols; c++) {
        const gx = X(c * s.cell);
        gridPts.push(gx, floor, -halfH, gx, floor, halfH);
      }
      for (let r = 1; r < s.rows; r++) {
        const gz = Z(r * s.cell);
        gridPts.push(-halfW, floor, gz, halfW, floor, gz);
      }
      addLines(gridPts, 0x8ea49a, 0.065, 'frame');
    }

    // 2. 真实迷宫墙体蓝图（底面线 + 极薄抬升顶边，构成清晰可辨的迷宫平面）
    const wallPts = [], wallH = 0.048;
    for (const w of s.walls) {
      const x0 = X(w[0]), z0 = Z(w[1]), x1 = X(w[2]), z1 = Z(w[3]);
      const cx = (x0 + x1) * 0.5, cz = (z0 + z1) * 0.5;
      const horiz = Math.abs(x1 - x0) >= Math.abs(z1 - z0);
      const ax = horiz ? x0 : cx, az = horiz ? cz : z0;
      const bx = horiz ? x1 : cx, bz = horiz ? cz : z1;
      wallPts.push(ax, floor, az, bx, floor, bz);
      wallPts.push(ax, floor + wallH, az, bx, floor + wallH, bz);
      wallPts.push(ax, floor, az, ax, floor + wallH, az);
      wallPts.push(bx, floor, bz, bx, floor + wallH, bz);
    }
    addLines(wallPts, 0xcbd8d0, 0.36, 'wall');

    // 3. 连续坦克时空轨迹丝带
    const tankPts = [];
    for (const path of (s.tankPaths || [])) {
      for (let i = 0; i + 5 < path.length; i += 3) {
        tankPts.push(X(path[i]), Y(path[i + 2]), Z(path[i + 1]), X(path[i + 3]), Y(path[i + 5]), Z(path[i + 4]));
      }
    }
    addLines(tankPts, 0xe8efe8, 0.28, 'tank');

    // 4. 连续子弹反弹时空轨迹细丝
    const shotPts = [];
    for (const path of (s.shotPaths || [])) {
      for (let i = 0; i + 5 < path.length; i += 3) {
        shotPts.push(X(path[i]), Y(path[i + 2]), Z(path[i + 1]), X(path[i + 3]), Y(path[i + 5]), Z(path[i + 4]));
      }
    }
    addLines(shotPts, this.cAccent.clone().lerp(new THREE.Color(0xffffff), 0.45), 0.34, 'shot');

    // 5. 反弹与击杀 HDR 几何信标（菱形晶体 + 击杀垂线 + 定位光环）
    const makeBeacons = (arr, radius, hdrScale, role) => {
      const count = (arr?.length || 0) / 3;
      if (!count) return;
      const geo = new THREE.OctahedronGeometry(radius, 0);
      const col = this.cAccent.clone().multiplyScalar(hdrScale);
      const mat = new THREE.MeshBasicMaterial({color: col, transparent: true, opacity: 0, depthWrite: false, toneMapped: false});
      const im = new THREE.InstancedMesh(geo, mat, count);
      const dummy = new THREE.Object3D();
      for (let k = 0; k < count; k++) {
        dummy.position.set(X(arr[k * 3]), Y(arr[k * 3 + 2]), Z(arr[k * 3 + 1]));
        dummy.rotation.set(0, Math.PI * 0.25, 0);
        dummy.updateMatrix();
        im.setMatrixAt(k, dummy.matrix);
      }
      im.instanceMatrix.needsUpdate = true;
      im.userData.baseOpacity = 0.92;
      im.userData.role = role;
      im.userData.hdrScale = hdrScale;
      g.add(im);
    };
    makeBeacons(s.bounce, 0.022, 1.55, 'bounce');
    makeBeacons(s.kills, 0.044, 2.2, 'kill');

    // 击杀定位垂线（从击杀时空点垂落到迷宫底面）与水平靶环
    const killLines = [];
    const kn = (s.kills?.length || 0) / 3;
    for (let k = 0; k < kn; k++) {
      const kx = X(s.kills[k * 3]), ky = Y(s.kills[k * 3 + 2]), kz = Z(s.kills[k * 3 + 1]);
      killLines.push(kx, floor, kz, kx, ky, kz);
      const segs = 24, rad = 0.095;
      for (let j = 0; j < segs; j++) {
        const a0 = (j / segs) * Math.PI * 2, a1 = ((j + 1) / segs) * Math.PI * 2;
        killLines.push(kx + Math.cos(a0) * rad, ky, kz + Math.sin(a0) * rad, kx + Math.cos(a1) * rad, ky, kz + Math.sin(a1) * rad);
      }
    }
    addLines(killLines, this.cAccent.clone().multiplyScalar(1.3), 0.72, 'killLine');

    // 6. 缓慢上扫的时间切面框（让静态时空雕塑保持呼吸感）
    const scanPts = [
      -halfW, 0, -halfH,  halfW, 0, -halfH,
       halfW, 0, -halfH,  halfW, 0,  halfH,
       halfW, 0,  halfH, -halfW, 0,  halfH,
      -halfW, 0,  halfH, -halfW, 0, -halfH,
    ];
    this.stScan = addLines(scanPts, this.cAccent.clone(), 0.24, 'scan');
    if (this.stScan) this.stScan.position.y = floor;

    g.visible = false;
    this.stGroup = g;
    this.scene.add(g);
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
    this.cMuted.copy(base);

    if (L.studio) {
      // 重建高反差影棚光箱，让底缘强调色随主题切换（纸面=酸绿，墨色=暖琥珀）
      if (this.envTex) this.envTex.dispose();
      this.envTex = buildStudioEnv(this.renderer, this.cAccent);
      this.scene.environment = this.envTex;
      // 缎面暗钛陶瓷基色：既有影棚深邃明暗反差，又保留每个倒角切面的实体层次
      this.cBase.copy(base).lerp(flash, 0.28).multiplyScalar(0.50);
      this.cHi.copy(flash).lerp(new THREE.Color(0xffffff), 0.55);
      this.shaderUniforms.uEmitColor.value.copy(this.cAccent);
      this.shaderUniforms.uMidEmit.value.copy(base).lerp(flash, 0.5);
      this.shaderUniforms.uRimTint.value.copy(flash).lerp(new THREE.Color(0xbcd6e8), 0.45);
      this.rim.color.copy(new THREE.Color(0xc2dced).lerp(this.cAccent, 0.14));
      if (this.ptrLight) this.ptrLight.color.copy(flash).lerp(this.cAccent, 0.25);
      // 同步更新舞台线框颜色
      if (this.calibGroup) {
        this.calibGroup.traverse((o) => { if (o.material) o.material.color.copy(base).lerp(flash, 0.35); });
      }
      if (this.stGroup) {
        this.stGroup.traverse((o) => {
          if (!o.material) return;
          const role = o.userData.role;
          if (role === 'shot') o.material.color.copy(this.cAccent).lerp(new THREE.Color(0xffffff), 0.42);
          else if (role === 'bounce' || role === 'kill') o.material.color.copy(this.cAccent).multiplyScalar(o.userData.hdrScale || 1.6);
          else if (role === 'killLine') o.material.color.copy(this.cAccent).multiplyScalar(1.3);
          else if (role === 'scan') o.material.color.copy(this.cAccent);
          else if (role === 'wall') o.material.color.copy(flash).lerp(base, 0.3);
          else if (role === 'frame') o.material.color.copy(base);
        });
      }
    } else if (L.mono) {
      this.cBase.copy(flash).lerp(new THREE.Color(0xffffff), 0.2).multiplyScalar(0.5);
      this.cHi.copy(new THREE.Color(0xffffff));
      this.rim.color.set(0xffffff);
    } else {
      this.cBase.copy(base).lerp(flash, 0.35).multiplyScalar(0.55);
      this.cHi.copy(this.cAccent);
      this.rim.color.copy(this.cAccent).lerp(new THREE.Color(0xffffff), 0.6);
    }
  }

  resize() {
    const w = Math.max(1, this.cv.clientWidth), h = Math.max(1, this.cv.clientHeight);
    this.renderer.setSize(w, h, false);
    this.composer.setPixelRatio(this.dpr);
    this.composer.setSize(w, h);
    const aspect = w / h;
    this.camera.aspect = aspect;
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
    this.rim.position.set(cx * sy * 3 + sx * sy * 2.2, -sx * 3 + cx * 2.4, -cx * cy * 3 - sx * cy * 2.2);
    this.scene.fog.near = dist - 0.35;
    this.scene.fog.far = dist + (L.studio ? 3.5 : L.mono ? 2.6 : 3.4);
    if (this.dof) this.dof.uniforms.focus.value = dist * 0.98;
    if (this.grain) this.grain.uniforms.uTime.value = sim.t;

    const t = sim.t;
    const dt = Math.min(0.05, Math.max(0.001, t - this.lastT));
    this.lastT = t;

    // 指针互动高光灯：随光标滑过雕塑表面
    if (this.ptrLight) {
      const p = sim.ptr;
      this.ptrLight.position.set(p.w[0] + cam.position.x * 0.22, p.w[1] + cam.position.y * 0.22 + 0.35, p.w[2] + cam.position.z * 0.22);
      this.ptrLight.intensity = 2.4 * p.on;
    }

    // 光学仪器舞台平滑淡入淡出（装饰态显示赤道仪，弹道图态显示 3D 迷宫时空蓝图）
    if (L.stage) {
      const fade = 1 - Math.exp(-dt * 3.8);
      const wantCalib = this.mode === 'decor' ? 1 : 0;
      const wantSt = this.mode === 'replay' && this.stGroup ? 1 : 0;
      this.calibAlpha += (wantCalib - this.calibAlpha) * fade;
      this.stAlpha += (wantSt - this.stAlpha) * fade;
      if (this.calibGroup) {
        this.calibGroup.visible = this.calibAlpha > 0.01;
        this.calibGroup.rotation.y = -t * 0.025;
        if (this.calibGroup.visible) {
          for (const ch of this.calibGroup.children) ch.material.opacity = ch.userData.baseOpacity * this.calibAlpha;
        }
      }
      if (this.stGroup) {
        this.stGroup.visible = this.stAlpha > 0.01;
        if (this.stGroup.visible) {
          for (const ch of this.stGroup.children) ch.material.opacity = ch.userData.baseOpacity * this.stAlpha;
          if (this.stScan && this.stBounds) {
            const p = (t * 0.13) % 1;
            this.stScan.position.y = this.stBounds.floor + (this.stBounds.top - this.stBounds.floor) * p;
            this.stScan.material.opacity = this.stScan.userData.baseOpacity * Math.sin(p * Math.PI) * this.stAlpha;
          }
        }
      }
      // 弹道图态释放纯正主题强调色 HDR，装饰态克制为冷象牙微带强调色，让弹道图登场更具戏剧反差
      this.shaderUniforms.uEmitStrength.value = this.mode === 'replay' ? 2.45 : this.mode === 'name' ? 1.55 : 1.75;
      this.shaderUniforms.uEmitColor.value.copy(this.mode === 'replay' || sim.accentOn ? this.cAccent : this.cHi.clone().lerp(this.cAccent, 0.36));
    }

    const n = this.n, P = this.pos, V = this.vel, S = this.seed, F = this.fwd;
    if (P) {
      const M = this.mesh.instanceMatrix.array, Cl = this.mesh.instanceColor.array;
      const GL = this.glowAttr ? this.glowAttr.array : null;
      const b = this.cBase, hi = sim.accentOn || !L.mono ? this.cAccent : this.cHi;
      const SZ = this.size, SQ = this.squash, AX = this.axis, SP = this.spinRate, BK = this.bank, TN = this.tone;
      const ease = 1 - Math.exp(-dt * 6.5);
      const tumble = L.orient === 'tumble';
      const studio = !!L.studio;
      const tightScale = this.mode === 'replay' ? 0.54 : this.mode === 'name' ? 0.64 : 1.0;

      for (let i = 0; i < n; i++) {
        const o = i * 4, o3 = i * 3, m = i * 16;
        const g = P[o + 3];
        const s = SZ[i] * tightScale * (1 + g * (studio ? 0.28 : 0.35));
        let r0x, r0y, r0z, r1x, r1y, r1z, r2x, r2y, r2z;
        if (tumble) {
          const ax = AX[o3], ay = AX[o3 + 1], az = AX[o3 + 2];
          const ang = S[o] * 6.283 + t * SP[i], c = Math.cos(ang), sn = Math.sin(ang), k = 1 - c;
          r0x = c + ax * ax * k; r0y = ay * ax * k + az * sn; r0z = az * ax * k - ay * sn;
          r1x = ax * ay * k - az * sn; r1y = c + ay * ay * k; r1z = az * ay * k + ax * sn;
          r2x = ax * az * k + ay * sn; r2y = ay * az * k - ax * sn; r2z = c + az * az * k;
          const qx = SQ[o3] * s, qy = SQ[o3 + 1] * s, qz = SQ[o3 + 2] * s;
          r0x *= qx; r0y *= qx; r0z *= qx; r1x *= qy; r1y *= qy; r1z *= qy; r2x *= qz; r2y *= qz; r2z *= qz;
        } else {
          let fx = V[o3], fy = V[o3 + 1], fz = V[o3 + 2];
          const l = Math.sqrt(fx * fx + fy * fy + fz * fz);
          const px = F[o3], py = F[o3 + 1], pz = F[o3 + 2];
          if (l > 0.015) {
            fx = px + (fx / l - px) * ease; fy = py + (fy / l - py) * ease; fz = pz + (fz / l - pz) * ease;
            const fl = Math.sqrt(fx * fx + fy * fy + fz * fz) || 1; fx /= fl; fy /= fl; fz /= fl;
            F[o3] = fx; F[o3 + 1] = fy; F[o3 + 2] = fz;
          } else { fx = px; fy = py; fz = pz; }
          let rx = fz, ry = 0, rz = -fx;
          let rl = Math.sqrt(rx * rx + rz * rz);
          if (rl < 0.05) { rx = 0; ry = -fz; rz = fy; rl = Math.sqrt(ry * ry + rz * rz) || 1; }
          rx /= rl; ry /= rl; rz /= rl;
          const ux = fy * rz - fz * ry, uy = fz * rx - fx * rz, uz = fx * ry - fy * rx;
          const turn = ((fx - px) * rx + (fy - py) * ry + (fz - pz) * rz) / dt;
          const want = Math.max(-1.1, Math.min(1.1, turn * 0.35)) + (S[o + 2] - 0.5) * 0.32;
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

        if (studio) {
          // 暗钛明暗阶差 + 中高亮段略提银白；真正强调色交给 shader 的 HDR aGlow 通道，杜绝发灰发绿
          const tn = TN[i];
          const silver = g > 0.25 && g < 0.65 ? (g - 0.25) * 0.9 : 0;
          Cl[o3] = b.r * tn + (this.cHi.r - b.r * tn) * silver;
          Cl[o3 + 1] = b.g * tn + (this.cHi.g - b.g * tn) * silver;
          Cl[o3 + 2] = b.b * tn + (this.cHi.b - b.b * tn) * silver;
          if (GL) GL[i] = g;
        } else {
          const k = g < 0.6 ? 0 : g > 0.95 ? 1 : (g - 0.6) / 0.35;
          Cl[o3] = b.r + (hi.r - b.r) * k; Cl[o3 + 1] = b.g + (hi.g - b.g) * k; Cl[o3 + 2] = b.b + (hi.b - b.b) * k;
        }
      }
      this.mesh.count = n;
      this.mesh.instanceMatrix.clearUpdateRanges(); this.mesh.instanceMatrix.addUpdateRange(0, n * 16); this.mesh.instanceMatrix.needsUpdate = true;
      this.mesh.instanceColor.clearUpdateRanges(); this.mesh.instanceColor.addUpdateRange(0, n * 3); this.mesh.instanceColor.needsUpdate = true;
      if (this.glowAttr) {
        this.glowAttr.clearUpdateRanges(); this.glowAttr.addUpdateRange(0, n); this.glowAttr.needsUpdate = true;
      }
    }
    this.composer.render();
  }
}
