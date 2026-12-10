import * as THREE from 'three';
import { Rng, TAU, clamp } from '../util.js';

/**
 * 圣诞树：粒子针叶簇（移植自「星光圣诞树」参考源码）。
 *
 * 树形算法（反混淆还原自芝麻糊作品 ZMH-TREE-20261114，原生 WebGL2 粒子树）：
 *   1. 树干轴 trunkAxis：微弯的中心轴。
 *   2. 树冠螺旋路径 spiralPath：决定「贴近度」，针叶靠近它时偏金黄。
 *   3. 轮生枝 12 层 REF_TIERS：每层 [高度, 半径, 枝数]，底部大、顶部收尖。
 *   4. 枝条 branchPoint：从主干沿径向伸出 + 三次曲线下垂。
 *   5. 针叶簇 needleCluster：沿枝条方向散布 + 垂直/侧向羽状张开，形成松针簇。
 *   6. 颜色：深墨绿 → 中绿 → 青绿 tint → 金黄（贴近螺旋路径）→ 亮绿高光。
 *
 * 渲染用 THREE.Points + 点精灵软圆点（正常混合，靠 bloom 提亮亮部）。
 * 配色面板（applyHue）保留：5 个颜色 uniform 按相对色相偏移生成。
 */

/* ---------------- 参考树常量 ---------------- */
const REF_TIERS = [
  [0.80, 2.10, 10], [1.17, 1.99, 10], [1.56, 1.84, 10], [1.97, 1.69, 10],
  [2.40, 1.54, 9], [2.82, 1.34, 8], [3.24, 1.17, 8], [3.64, 0.99, 7],
  [4.03, 0.78, 7], [4.42, 0.59, 6], [4.77, 0.39, 5], [5.05, 0.25, 4],
];
const REF_R = 3.06;   // 参考树冠半径
const SP_N = 81;      // 螺旋路径采样点

/* ---------------- 着色器 ---------------- */
const vertexShader = /* glsl */ `
attribute float aShade;   // 明暗 0~1（深墨绿→彩色）
attribute float aTint;    // 青绿 tint
attribute float aWarm;    // 金黄贴近度
attribute float aHi;      // 高光强度（2.6% 粒子非零）
attribute float aLum;     // 亮度抖动
attribute float aBirth;   // 出生高度（生长动画）
attribute float aSize;    // 点径

uniform float uTime;
uniform float uPixelScale;

varying float vShade;
varying float vTint;
varying float vWarm;
varying float vHi;
varying float vLum;
varying float vAlpha;
varying vec3 vWorldPos;

void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  gl_PointSize = max(1.0, aSize * uPixelScale / -mv.z);

  // 生长：从下往上渐显
  float grow = smoothstep(aBirth - 0.05, aBirth + 0.35, uTime);
  vAlpha = grow;

  vShade = aShade;
  vTint = aTint;
  vWarm = aWarm;
  vHi = aHi;
  vLum = aLum;
  vWorldPos = position;
}
`;

const fragmentShader = /* glsl */ `
precision highp float;

uniform vec3 uDeep;
uniform vec3 uMid;
uniform vec3 uTeal;
uniform vec3 uWarm;
uniform vec3 uBright;
uniform vec3 uLightDir;

varying float vShade;
varying float vTint;
varying float vWarm;
varying float vHi;
varying float vLum;
varying float vAlpha;
varying vec3 vWorldPos;

void main() {
  vec2 uv = gl_PointCoord - 0.5;
  float d2 = dot(uv, uv);
  if (d2 > 0.25) discard;
  float d = sqrt(d2) * 2.0;

  // 软圆点（参考树 pass0：a = 1 - smoothstep(0.29, 0.98, r)）
  float a = 1.0 - smoothstep(0.29, 0.98, d);
  if (a < 0.15) discard;

  // 针叶颜色：深墨绿 → 中绿 → 青绿 → 金黄 → 亮绿高光
  vec3 col = mix(uMid, uTeal, vTint);
  col = mix(col, uWarm, vWarm);
  col = mix(uDeep, col, vShade);
  col = mix(col, uBright, vHi);
  col *= vLum;

  // 方向光：朝向光源的针叶亮、背光暗（参考树 key 因子，立体感关键）
  float key = 0.82 + 0.32 * dot(normalize(vWorldPos.xz + vec2(0.001)), normalize(uLightDir.xz));
  col *= key;

  gl_FragColor = vec4(col, a * vAlpha);
}
`;

/* ---------------- 树生成 ---------------- */
export function createNeedles(seed, treeCfg, density = 1) {
  const rng = new Rng(seed);
  const H = treeCfg.height;
  const R = treeCfg.radius;
  const baseY = 0.46;

  // 参考树粒子 25 万偏密，这里整体降一档让针叶有间隙透空（避免糊成绒面）
  density = density * 0.42;

  // 参考树 → 我们坐标的映射
  const syY = (H - 0.25 - baseY) / (5.05 - 0.8);   // 树冠高度缩放
  const sxz = R / REF_R;                            // 半径缩放

  /* ---------- 向量工具（零分配） ---------- */
  function sub(a, b) { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
  function add(a, b) { return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]; }
  function mul(a, s) { return [a[0] * s, a[1] * s, a[2] * s]; }
  function lerpV(a, b, t) {
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
  }
  function cross(a, b) {
    return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  }
  function norm(a) {
    const l = Math.hypot(a[0], a[1], a[2]) || 1;
    return [a[0] / l, a[1] / l, a[2] / l];
  }
  /** [cos(a)*r, y, sin(a)*r] */
  function cyl(a, r, y) { return [Math.cos(a) * r, y, Math.sin(a) * r]; }

  /* ---------- 参考树形函数（参考树坐标空间） ---------- */
  function trunkAxis(y) {
    return [0.046 * Math.sin(1.51 * y), y, 0.057 * Math.sin(1.26 * y + 1) - 0.048];
  }

  function spiralPath(t) {
    const angle = 2.48 + t * TAU * 2.72 + 0.39 * Math.sin(8.8 * t) - 0.15 * Math.sin(20 * t);
    const y = 0.24 + 5.23 * t + 0.17 * Math.sin(angle + 0.9) * (1 - t) + 0.055 * Math.sin(31 * t);
    const r = 3.06 * Math.pow(1 - t, 1.08) + 0.15 + 0.19 * Math.sin(24 * t) * (1 - t);
    return [Math.cos(angle) * r, y, Math.sin(angle) * r];
  }

  const spSamples = [];
  for (let i = 0; i < SP_N; i++) spSamples.push(spiralPath(i / (SP_N - 1)));

  function branchPoint(y, angle, r, t) {
    const drop = r * (0.27 * t - 0.39 * t * t + 0.24 * t * t * t);
    const twist = angle + 0.12 * t * t * Math.sin(2.4 * angle);
    const ax = trunkAxis(y);
    return [ax[0] + Math.cos(twist) * r * t, ax[1] + drop, ax[2] + Math.sin(twist) * r * t];
  }

  /* ---------- 粒子缓冲（参考树坐标先生成） ---------- */
  const pos = [];
  const shadeArr = [];
  const tintArr = [];
  const warmArr = [];
  const hiArr = [];
  const lumArr = [];
  const sizeArr = [];

  function pushP(p, shade, tint, warm, hi, lum, size) {
    pos.push(p[0], p[1], p[2]);
    shadeArr.push(shade);
    tintArr.push(tint);
    warmArr.push(warm);
    hiArr.push(hi);
    lumArr.push(lum);
    sizeArr.push(size);
  }

  /* ---------- 针叶簇 ---------- */
  function needleCluster(start, end, dark, spread, tierR, scale) {
    const dir = norm(sub(end, start));
    const up = norm(cross([0, 1, 0], dir));
    const side = cross(dir, up);
    const count = Math.max(6, Math.floor((51 + 148 * tierR) * density));

    const mid = lerpV(start, end, 0.55);
    const midT = clamp(Math.round((mid[1] - 0.24) / 5.23 * (SP_N - 1)), 0, SP_N - 1);
    const near = spSamples[midT];
    const dx = mid[0] - near[0];
    const dz = mid[2] - near[2];
    const closeness = 0.30 * Math.exp(-1.1 * (dx * dx + dz * dz));

    for (let i = 0; i < count; i++) {
      const u = Math.pow(rng.f(), 0.92);
      const spreadR = Math.pow(1 - u, 0.52) * (0.47 + 0.53 * Math.sin(Math.PI * u));
      const a = (rng.f() - rng.f()) * spread * spreadR;
      const b = (rng.f() - rng.f()) * spread * 0.59 * spreadR + 0.032 * Math.sin(u * Math.PI);

      const base = lerpV(start, end, u);
      const p = add(add(base, mul(up, a)), mul(side, b));

      const rad = Math.hypot(p[0], p[2]);
      const light = Math.min(1, 0.22 + 0.55 * rad + 0.05 * p[1]);
      const shade = clamp((0.14 + 0.43 * u + 0.18 * dark) * light * scale + rng.range(-0.1, 0.15), 0.03, 1);
      const tint = 0.18 + 0.14 * Math.sin(3.9 * p[1] + 2.9 * p[0]);

      const r2 = rng.f();
      const hi = r2 < 0.015 ? rng.range(0.22, 0.5) : 0;
      const lum = rng.range(0.52, 0.78);
      const size = rng.range(0.015, 0.029) * (r2 < 0.08 ? 1.27 : 1);

      pushP(p, shade, tint, closeness, hi, lum, size);
    }
  }

  /* ---------- 主循环：12 层轮生枝 ---------- */
  for (let ti = 0; ti < REF_TIERS.length; ti++) {
    const tierY = REF_TIERS[ti][0];
    const tierR = REF_TIERS[ti][1];
    const tierN = REF_TIERS[ti][2];

    for (let i = 0; i < tierN; i++) {
      const angle = (i / tierN) * TAU + 1.47 * ti + rng.range(-0.19, 0.19);
      const y = tierY + rng.range(-0.11, 0.1);
      const r = tierR * rng.range(0.62, 1.22) * (1 + 0.06 * Math.cos(3 * angle + ti));
      const scale = rng.range(0.77, 1.25);
      const subN = Math.round(8 + 3.6 * r);

      for (let k = 1; k <= subN; k++) {
        const t = k / (subN + 1);
        const start = branchPoint(y, angle, r, t);
        const dirSign = (k % 2) ? 1 : -1;
        const sd = angle + dirSign * rng.range(0.71, 1.34);
        const spread = (0.073 + 0.24 * r * Math.pow(Math.sin(Math.PI * t), 0.8)) * rng.range(0.75, 1.28);

        const end = add(start, cyl(sd, spread, spread * rng.range(-0.24, 0.42)));
        needleCluster(start, end, 0.15, 0.04 + 0.37 * spread, spread, scale);

        const mid2 = lerpV(start, end, rng.range(0.38, 0.6));
        const end2 = add(mid2, cyl(sd - 0.55 * dirSign,
          spread * rng.range(0.34, 0.65), spread * rng.range(0.21, 0.56)));
        needleCluster(mid2, end2, 0.42, 0.031 + 0.22 * spread, 0.65 * spread, scale);
      }

      // 末端针叶簇
      const s0 = branchPoint(y, angle, r, 0.64);
      const s1 = branchPoint(y, angle, r, 1.09);
      needleCluster(s0, s1, 0.6, 0.066 + 0.032 * r, 0.42 * r, scale);

      // 条件侧枝
      if (i % 2 === ti % 2) {
        const b0 = branchPoint(y + rng.range(0.06, 0.14), angle, r, 0.12);
        const b1 = add(b0, cyl(angle + rng.range(0.15, 0.42), r * rng.range(0.43, 0.63), rng.range(0.17, 0.32)));
        needleCluster(b0, b1, 0.3, 0.054 + 0.065 * r, 0.55 * r, 0.9 * scale);

        const bMid = lerpV(b0, b1, 0.53);
        const b2 = add(bMid, cyl(angle - 0.65, 0.21 * r, rng.range(0.11, 0.2)));
        needleCluster(bMid, b2, 0.15, 0.075, 0.25 * r, 0.87 * scale);
      }
    }
  }

  /* ---------- 映射到我们坐标 + 构建 Buffer ---------- */
  const n = shadeArr.length;
  const positions = new Float32Array(n * 3);
  const aShade = new Float32Array(n);
  const aTint = new Float32Array(n);
  const aWarm = new Float32Array(n);
  const aHi = new Float32Array(n);
  const aLum = new Float32Array(n);
  const aBirth = new Float32Array(n);
  const aSize = new Float32Array(n);

  for (let i = 0; i < n; i++) {
    const x = pos[i * 3];
    const y = pos[i * 3 + 1];
    const z = pos[i * 3 + 2];
    const yOurs = baseY + (y - 0.8) * syY;
    positions[i * 3] = x * sxz;
    positions[i * 3 + 1] = yOurs;
    positions[i * 3 + 2] = z * sxz;

    aShade[i] = shadeArr[i];
    aTint[i] = tintArr[i];
    aWarm[i] = warmArr[i];
    aHi[i] = hiArr[i];
    aLum[i] = lumArr[i];
    aBirth[i] = clamp(yOurs / H, 0, 1);
    aSize[i] = sizeArr[i] * sxz;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('aShade', new THREE.Float32BufferAttribute(aShade, 1));
  geo.setAttribute('aTint', new THREE.Float32BufferAttribute(aTint, 1));
  geo.setAttribute('aWarm', new THREE.Float32BufferAttribute(aWarm, 1));
  geo.setAttribute('aHi', new THREE.Float32BufferAttribute(aHi, 1));
  geo.setAttribute('aLum', new THREE.Float32BufferAttribute(aLum, 1));
  geo.setAttribute('aBirth', new THREE.Float32BufferAttribute(aBirth, 1));
  geo.setAttribute('aSize', new THREE.Float32BufferAttribute(aSize, 1));
  geo.computeBoundingSphere();

  const uniforms = {
    uDeep: { value: new THREE.Color() },
    uMid: { value: new THREE.Color() },
    uTeal: { value: new THREE.Color() },
    uWarm: { value: new THREE.Color() },
    uBright: { value: new THREE.Color() },
    uLightDir: { value: new THREE.Vector3(-0.5, 0.3, 0.82).normalize() },
    uTime: { value: 0 },
    uPixelScale: { value: 1000 },
  };

  const material = new THREE.ShaderMaterial({
    uniforms,
    vertexShader,
    fragmentShader,
    transparent: true,
    depthWrite: true,
  });

  const mesh = new THREE.Points(geo, material);
  mesh.frustumCulled = false;
  mesh.renderOrder = -50;

  // 树干：CylinderGeometry 实心柱（棕色），从地面到树冠底部（顶部被枝叶遮住）
  const trunkGeo = new THREE.CylinderGeometry(0.10, 0.20, 1.0, 10);
  const trunkMat = new THREE.MeshBasicMaterial({ color: 0x4a3222 });
  const trunkMesh = new THREE.Mesh(trunkGeo, trunkMat);
  trunkMesh.position.y = 0.5;
  trunkMesh.renderOrder = -52;

  // 树身 + 树干合成一个 Group
  const group = new THREE.Group();
  group.add(mesh);
  group.add(trunkMesh);

  /**
   * 配色：完整跟随选中的 RGB（色相/饱和度/明度都跟随）。
   * 以选中色为主色 uMid，其余 4 色按「深→中→青→金黄→亮」的相对关系推导。
   */
  const _tmpColor = new THREE.Color();
  const _hsl = { h: 0, s: 0, l: 0 };
  function applyColor(r, g, b) {
    _tmpColor.setRGB(r, g, b);
    _tmpColor.getHSL(_hsl);
    const h = _hsl.h, s = _hsl.s, l = _hsl.l;
    uniforms.uDeep.value.setHSL(h, clamp(s * 0.9, 0, 1), clamp(l * 0.30, 0.015, 0.6));
    uniforms.uMid.value.setHSL(h, s, l);
    uniforms.uTeal.value.setHSL(h + 0.04, clamp(s * 0.88, 0, 1), clamp(l * 0.94, 0, 1));
    uniforms.uWarm.value.setHSL(h - 0.22, clamp(s * 0.9, 0, 1), clamp(l * 1.12, 0, 1));
    uniforms.uBright.value.setHSL(h, clamp(s * 0.85, 0, 1), clamp(l * 1.5, 0, 1));
  }
  applyColor(33 / 255, 186 / 255, 61 / 255);   // 默认 RGB(33,186,61)

  return {
    mesh: group,
    uniforms,
    count: n,
    setPixelScale(v) {
      uniforms.uPixelScale.value = v;
    },
    update(t, color) {
      uniforms.uTime.value = t;
      if (color !== undefined) applyColor(color.r, color.g, color.b);
    },
  };
}
