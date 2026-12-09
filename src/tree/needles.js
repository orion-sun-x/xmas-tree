import * as THREE from 'three';
import { Rng, TAU } from '../util.js';

/**
 * 树身针叶粒子生成器。
 *
 * 核心不是"画一棵树"，而是沿高度撒出一批枝，再从每条枝上扇出针叶点：
 *
 *   1. 高度分布 —— 用 pow 让下部枝条更密，视觉上更饱满
 *   2. 极坐标锥体 —— 该高度的可用半径 r = R * (1 - h)^0.92，
 *      再用方位角 (cos, sin) 定位枝条方向，天然形成锥形
 *   3. 枝轴与扇出 —— 每条枝有一个方向 axis，沿轴取 N 个截面，
 *      每个截面在垂直于轴的平面内（side / side2 两个基向量）散开一簇针叶
 *   4. 弧度修正 —— py += arc * sin(PI * w)，
 *      让枝不是一条直线而是微微上拱的弧，这是"自然感"的关键
 *   5. 越靠梢越细 —— spread 随 w 衰减，枝梢自然收尖
 *
 * 所有随机走带种子的 Rng，保证每次刷新树形完全一致。
 */

const vertexShader = /* glsl */ `
attribute float aBirth;
attribute float aSize;
attribute float aSeed;
attribute float aTint;

uniform float uTime;
uniform float uPixelScale;
uniform float uTreeH;
uniform float uHalo;
uniform vec3 uLightDir;
uniform float uTreeR;
uniform vec3 uColorDeep;
uniform vec3 uColorMid;
uniform vec3 uColorBright;
uniform float uGrowDur;

varying vec3 vColor;
varying float vAlpha;

void main() {
  vec3 p = position;

  // ---------- 汇聚：从地面四周向中心聚拢成树 ----------
  // 用 aSeed 拆出两个独立的随机量，省掉额外顶点属性
  float s1 = fract(aSeed * 7.31);
  float s2 = fract(aSeed * 13.73);

  // 起点：地面上某个方位，半径 3~9
  float startAng = s1 * 6.2831853;
  float startR = 3.0 + s2 * 6.0;
  vec3 startPos = vec3(cos(startAng) * startR, 0.05, sin(startAng) * startR);

  float raw = clamp((uTime - aBirth) / uGrowDur, 0.0, 1.0);
  float g = raw * raw * (3.0 - 2.0 * raw);

  p = mix(startPos, position, g);

  // 上拱弧线：像被"吸"上来，而不是直线平移
  p.y += sin(g * 3.14159265) * 0.75 * (1.0 - g * 0.45);

  // ---------- 微风摆动：高处摆幅更大 ----------
  float swayAmt = 0.010 * p.y;
  p.x += sin(uTime * 0.55 + aSeed * 6.283 + p.y * 0.7) * swayAmt;
  p.z += cos(uTime * 0.47 + aSeed * 6.283 + p.y * 0.9) * swayAmt * 0.8;

  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * mv;

  // ---------- 尺寸：世界单位 → 屏幕像素，随距离衰减 ----------
  float size = aSize * g;
  gl_PointSize = max(1.5, size * uHalo * uPixelScale / -mv.z);

  // ---------- 颜色：内部深、外侧亮 ----------
  vec3 c = uColorDeep;
  c = mix(c, uColorMid, smoothstep(0.12, 0.66, aTint));
  c = mix(c, uColorBright, smoothstep(0.74, 1.0, aTint));

  // ---------- ① 高度光照：树冠顶部受极光照射，底部被自身遮挡而沉下去 ----------
  float hN = position.y / uTreeH;
  float hLight = smoothstep(-0.05, 0.60, hN) * (1.0 - 0.55 * smoothstep(0.62, 1.0, hN));
  c *= 0.72 + 0.40 * hLight;

  // ---------- ② 方向光：径向朝向光源的一侧亮，背面沉入阴影 ----------
  // 粒子没有法线，用"树心指向该点"的水平径向近似表面朝向
  vec3 radial = normalize(vec3(position.x, 0.0, position.z) + vec3(1e-5));
  float facing = dot(radial, uLightDir);
  c *= 0.62 + 0.48 * smoothstep(-1.0, 1.0, facing);

  // ---------- ③ 体积遮挡：树心被外层枝条遮住所以暗，轮廓边缘受光所以亮 ----------
  // 这一层是"看起来是一团雾"还是"看起来有体积"的分水岭
  float rNorm = clamp(length(position.xz) / uTreeR, 0.0, 1.0);
  c *= 0.70 + 0.40 * smoothstep(0.0, 1.0, rNorm);

  // 闪烁：幅度加大，频率按 seed 错开，形成零星的萤火感
  float tw = 0.80 + 0.30 * sin(uTime * 2.0 + aSeed * 40.0);
  c *= tw;

  // 约 6% 的粒子额外提亮，作为"星点"，它们会越过泛光阈值形成光晕
  float sparkle = step(0.94, aSeed);
  c *= 1.0 + sparkle * 1.1;

  vColor = c;

  vAlpha = g;
}
`;

const fragmentShader = /* glsl */ `
precision highp float;

varying vec3 vColor;
varying float vAlpha;

void main() {
  // ---------- 亮核 + 外晕 ----------
  vec2 uv = gl_PointCoord - 0.5;
  float d2 = dot(uv, uv) * 4.0;        // 0 = 中心, 1 = 点边缘
  if (d2 > 1.0) discard;

  // 内核：一个实心的小亮心
  float core = smoothstep(0.20, 0.0, d2);

  // 外晕：从中心一路柔和衰减到边缘 —— 这层才是"光晕"
  float halo = smoothstep(1.0, 0.08, d2) * 0.34;

  float a = min(core + halo, 1.0);

  // 只有核心提亮，外晕保持原色，才不会糊成一团白
  vec3 c = vColor * (1.0 + core * 0.55);

  gl_FragColor = vec4(c, a * vAlpha);
}
`;

export function createNeedles(seed, treeCfg, density = 1) {
  const rng = new Rng(seed);
  const H = treeCfg.height;
  const R = treeCfg.radius;

  const pos = [];
  const birth = [];
  const size = [];
  const seeds = [];
  const tint = [];

  const baseY = 0.46;

  /*
   * 关键：真实松树是"轮生枝"（whorl）一层一层长的，
   * 每层有若干枝向外伸展，层与层之间有凹槽。
   * 如果按高度连续撒枝，得到的永远是一个光滑的锥面。
   */
  const LAYERS = Math.max(10, Math.round(20 * Math.min(1.2, Math.max(0.6, density))));

  const axis = new THREE.Vector3();
  const side = new THREE.Vector3();
  const side2 = new THREE.Vector3();
  const UP = new THREE.Vector3(0, 1, 0);

  /** 从某个高度、某个方位发射一根枝，沿轴扇出针叶 */
  function emitBranch(yBase, azim, len, droop, thickness, inner, layerT) {
    const ca = Math.cos(azim);
    const sa = Math.sin(azim);

    const trunkR = 0.075;
    const sx = ca * trunkR;
    const sz = sa * trunkR;

    const ex = ca * (trunkR + len);
    const ez = sa * (trunkR + len);
    const ey = yBase - len * droop;

    axis.set(ex - sx, ey - yBase, ez - sz);
    const L = axis.length();
    if (L < 1e-4) return;
    axis.multiplyScalar(1 / L);

    side.copy(UP).cross(axis);
    if (side.lengthSq() < 1e-8) side.set(1, 0, 0);
    side.normalize();
    side2.copy(axis).cross(side).normalize();

    const segs = Math.max(4, Math.round(L * (inner ? 13 : 24) * density));
    const arc = rng.range(0.07, 0.17) * L;

    for (let s = 0; s <= segs; s++) {
      const w = s / segs;

      const px = sx + axis.x * L * w;
      const py = yBase + axis.y * L * w + arc * Math.sin(Math.PI * w);
      const pz = sz + axis.z * L * w;

      const kCount = Math.max(2, Math.round((inner ? 5.6 - w * 1.8 : 10.4 - w * 4.0) * density * thickness));
      const spread = (0.028 + 0.082 * (1 - w)) * thickness * (0.7 + 0.6 * rng.f());

      for (let k = 0; k < kCount; k++) {
        const ang = rng.f() * TAU;
        const rr = spread * Math.pow(rng.f(), 0.55);
        const ox = Math.cos(ang) * rr;
        const oy = Math.sin(ang) * rr;

        const jit = L * 0.020;

        const vx = px + side.x * ox + side2.x * oy + rng.range(-jit, jit);
        let vy = py + side.y * ox + side2.y * oy + rng.range(-jit, jit);
        const vz = pz + side.z * ox + side2.z * oy + rng.range(-jit, jit);

        vy -= rr * 0.30;

        pos.push(vx, vy, vz);

        // 线性高度 → 树的视觉高度均匀上升。
        // 之前试过"累积体积映射"（更严格的匀速），但它让底部 85% 的粒子
        // 全挤在最早的 15% 高度里，结果是"底部堆很久、然后突然长高"，反而更顿挫。
        // 真正的丝滑来自：高度线性 + 0.55s 的大幅随机抖动（把队列彻底打散）。
        const hNc = Math.min(1, Math.max(0, vy / H));
        birth.push(hNc * 2.90 + rng.f() * 0.55);

        size.push(rng.range(0.013, 0.031) * (0.76 + w * 0.46));

        seeds.push(rng.f());

        // 层内短枝偏暗 → 外层亮、内层暗，层次才立得起来
        const t0 = w * 0.82 + rng.f() * 0.24;
        tint.push(Math.min(1, inner ? t0 * 0.70 : t0));
      }
    }
  }

  // ==================== 逐层生成 ====================
  for (let L = 0; L < LAYERS; L++) {
    const t = L / (LAYERS - 1);

    // 层高度：下部层间距大、上部密（真实松树的轮生规律）
    const yLayer = baseY + Math.pow(t, 1.06) * (H - baseY) * 0.955;

    // 该层半径：整体随高度收缩，每层再带 ±10% 随机，破掉光滑轮廓
    const rBase = R * 0.94 * Math.pow(1 - t, 0.88) * rng.range(0.90, 1.10);

    // ---------- 主枝：下部 15 根、上部 7 根，绕一圈 ----------
    const mainCount = Math.round(15 - 8 * t);
    for (let b = 0; b < mainCount; b++) {
      const azim = (b / mainCount) * TAU + L * 1.37 + rng.range(-0.13, 0.13);
      emitBranch(
        yLayer + rng.range(-0.065, 0.065),
        azim,
        rBase * rng.range(0.62 + 0.20 * t, 0.80 + 0.16 * t),
        rng.range(0.16, 0.28) + Math.sin(t * Math.PI) * rng.range(0.08, 0.20),
        rng.range(0.85, 1.15),
        false,
        t
      );
    }

    // ---------- 层内补枝：短、朝内，把每层填成"扇形托盘" ----------
    const fillCount = Math.round(17 - 7 * t);
    for (let b = 0; b < fillCount; b++) {
      const azim = ((b + 0.5) / fillCount) * TAU + L * 1.37 + rng.range(-0.22, 0.22);
      emitBranch(
        yLayer + rng.range(-0.150, 0.150),
        azim,
        rBase * rng.range(0.30, 0.58),
        rng.range(0.20, 0.34) + Math.sin(t * Math.PI) * rng.range(0.08, 0.18),
        rng.range(0.95, 1.35),
        true,
        t
      );
    }
  }

  // ==================== 树干：从枝缝里透出来的一小段 ====================
  for (let i = 0; i < 1600; i++) {
    const y = rng.range(0.02, 1.4);
    const r = 0.072 * (1 - y / 1.9) + 0.020;
    const a = rng.f() * TAU;
    pos.push(Math.cos(a) * r, y, Math.sin(a) * r);
    birth.push(Math.min(1, y / H) * 2.90 + rng.f() * 0.55);
    size.push(rng.range(0.011, 0.024));
    seeds.push(rng.f());
    tint.push(0.06);
  }

  const count = pos.length / 3;

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geometry.setAttribute('aBirth', new THREE.Float32BufferAttribute(birth, 1));
  geometry.setAttribute('aSize', new THREE.Float32BufferAttribute(size, 1));
  geometry.setAttribute('aSeed', new THREE.Float32BufferAttribute(seeds, 1));
  geometry.setAttribute('aTint', new THREE.Float32BufferAttribute(tint, 1));
  geometry.computeBoundingSphere();

  const uniforms = {
    uTime: { value: 0 },
    uPixelScale: { value: 1000 },
    uTreeH: { value: H },
    uHalo: { value: 1.45 },
    uLightDir: { value: new THREE.Vector3(-0.55, 0.35, 0.76).normalize() },
    uTreeR: { value: R },
    uColorDeep: { value: new THREE.Color(0x061f14) },
    uColorMid: { value: new THREE.Color(0x17804f) },
    uColorBright: { value: new THREE.Color(0x66e8ac) },
    uGrowDur: { value: treeCfg.growDuration },
  };

  const material = new THREE.ShaderMaterial({
    uniforms,
    vertexShader,
    fragmentShader,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    blending: THREE.NormalBlending,
  });

  const points = new THREE.Points(geometry, material);
  points.frustumCulled = false;

  /**
   * 整棵树的色相循环。
   * 不用每帧重建 BufferGeometry，只改三个 uniform 颜色，
   * 成本可以忽略。饱和度与亮度固定，只让色相沿色环走。
   */
  function applyHue(hueAbs) {
    const h = ((hueAbs % 1) + 1) % 1;
    uniforms.uColorDeep.value.setHSL(h, 0.88, 0.070);
    uniforms.uColorMid.value.setHSL(h, 0.84, 0.255);
    uniforms.uColorBright.value.setHSL(h, 0.86, 0.495);
  }

  return {
    points,
    uniforms,
    count,
    setPixelScale(scale) {
      uniforms.uPixelScale.value = scale;
    },
    update(t, hue01) {
      uniforms.uTime.value = t;
      if (hue01 !== undefined) applyHue(hue01);
    },
    setPalette(deep, mid, bright) {
      uniforms.uColorDeep.value.setHex(deep);
      uniforms.uColorMid.value.setHex(mid);
      uniforms.uColorBright.value.setHex(bright);
    },
  };
}
