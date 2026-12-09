import * as THREE from 'three';
import { CONFIG } from '../config.js';

/**
 * 程序化极光天空。
 *
 * 为什么用球体而不是全屏平面：
 *   相机绕树旋转时，平面背景会被透视拉伸，转到侧面还会露边；
 *   球体按"世界方向"着色，相当于真正的 skybox，任何角度都成立。
 *
 * 着色思路：
 *   d = 归一化世界方向 → elev = 仰角、azim = 方位角
 *   用 (cos azim, sin azim) 当噪声输入，避免 atan2 在 ±π 处的接缝把极光切成两半。
 *
 * 色彩空间（关键）：
 *   本文件里所有颜色都按"屏幕观感"（sRGB）写，
 *   末尾统一 pow(col, 2.2) 压回线性空间再交给渲染管线，
 *   否则会被渲染器当线性值再转一次 sRGB，直接过曝。
 */

const vertexShader = /* glsl */ `
varying vec3 vDir;

void main() {
  vDir = normalize(position);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const fragmentShader = /* glsl */ `
precision highp float;

uniform float uTime;
uniform float uSpeed;
uniform float uIntensity;
uniform float uStarDensity;

varying vec3 vDir;

float hash21(vec2 p) {
  p = fract(p * vec2(233.34, 851.73));
  p += dot(p, p + 23.45);
  return fract(p.x * p.y);
}

float hash31(vec3 p) {
  p = fract(p * 0.3183099 + vec3(0.11, 0.27, 0.43));
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}

float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

float fbm(vec2 p) {
  float v = 0.0;
  float amp = 0.5;
  mat2 m = mat2(0.80, 0.60, -0.60, 0.80);
  for (int i = 0; i < 5; i++) {
    v += amp * vnoise(p);
    p = m * p * 2.03;
    amp *= 0.5;
  }
  return v;
}

/* 只有 3 个八度的 fbm。
 * ridged 运算（1 - |2f-1|）会把每一层的过零点折成尖角，
 * 用 5 个八度就会在山脊上扎出几十根针。3 个八度最高才 26 频率，
 * 折出来的峰间距在屏幕上有几百像素，才是"起伏"而不是"锯齿"。
 */
float fbm3(vec2 p) {
  float v = 0.0;
  float amp = 0.5;
  mat2 m = mat2(0.80, 0.60, -0.60, 0.80);
  for (int i = 0; i < 3; i++) {
    v += amp * vnoise(p);
    p = m * p * 2.03;
    amp *= 0.5;
  }
  return v / 0.875;
}

/* 单层极光帘幕
 *
 * 这一版专门解决"锯齿感"。锯齿的来源是高频噪声抖动：
 *   fbm 基频 8.5 再叠加 5 个八度，最高到 136 频率，
 *   在球面上就是密密麻麻的针状毛刺，看起来像撕开的纸边。
 *
 * 改法：边界一律用低频正弦叠加——正弦是解析的、无限光滑的，
 * 怎么调都不会出锯齿，而且三个不同频率叠起来就是天然的波浪。
 */
vec3 auroraLayer(float elev, float azim, vec2 np, float t, float seed, float base, float amp, vec3 cLow, vec3 cHigh) {
  // ① 帘幕底边：三条不同频率的正弦叠加 → 柔和的波浪线
  float wave = sin(azim * 2.30 + t * 0.110 + seed * 1.7) * 0.026
             + sin(azim * 4.70 - t * 0.080 + seed * 3.1) * 0.014
             + sin(azim * 1.10 + t * 0.050 + seed * 0.6) * 0.020;

  float warp = fbm(np * 1.4 + seed * 4.13 + vec2(t * 0.012, t * 0.008));
  float bottom = base + wave + (warp - 0.5) * amp * 0.50;

  // 竖直方向的归一化高度（跨度拉长，帘幕更舒展）
  float h = clamp((elev - bottom) / 0.44, 0.0, 1.0);

  // ② 垂直起伏：只用低频 fbm，起伏是大尺度的、平滑的
  float jitter = (fbm(np * 2.0 + vec2(seed, h * 0.50 - t * 0.016)) - 0.5) * 0.095;
  float hJit = clamp(h + jitter, 0.0, 1.0);

  // 光带随高度缓缓左右摆动
  float bend = sin(h * 1.8 + t * 0.12 + seed * 3.0) * 0.26
             + sin(h * 4.2 - t * 0.08 + seed) * 0.10;

  // 大尺度团块：决定哪一片天空亮、哪一片留白
  float mass = fbm(np * 0.62 + vec2(seed * 5.0 + t * 0.008, seed));
  float massMask = smoothstep(0.36, 0.74, mass) * 0.96 + 0.03;

  // ③ 光带：频率降下来、过渡带拉宽 → 宽而柔的光带，不是细柱子
  // 细密光柱：fbm3 的多八度让柱子有粗有细，不会齐成门帘
  // 频率随方位变化：疏密不均，才不会像排列整齐的珠帘
  float freq = (26.0 + 14.0 * mass) * (1.0 + 0.40 * sin(np.x * 3.1 + np.y * 2.3 + seed));
  float foldRaw = vnoise(np * freq + vec2(bend, seed * 2.0) + vec2(t * 0.016, 0.0));
  float foldH = smoothstep(0.30, 0.80, foldRaw);
  foldH = pow(foldH, 1.05) * 1.72;

  // 光柱之间补一层薄雾：没有这层，"柱子"之间会露出纯黑，形成帘子的断裂感
  float haze = fbm3(np * 1.5 + vec2(seed * 2.0 + t * 0.012, h * 0.9)) * 0.42;
  foldH += haze * 0.55;

  // 顶部收束减弱，避免收成尖角
  foldH *= 1.0 - 0.32 * smoothstep(0.05, 0.62, hJit);

  // 竖直方向的能量流动
  float foldV = 0.70 + 0.56 * fbm(np * 1.9 + vec2(seed, h * 1.5 - t * 0.045));

  // 丝带层次：极轻微的横向纹理，太重会变成"横条纹"
  float bands = 0.72 + 0.28 * sin(h * 5.2 - t * 0.20 + fbm3(np * 2.4 + seed) * 5.0);
  foldV *= bands;

  // 上下衰减：底部极柔，顶部在画面之内散尽
  float vert = smoothstep(-0.34, 0.28, hJit) * (1.0 - smoothstep(0.30, 0.76, hJit));

  vec3 c = mix(cLow, cHigh, clamp(h * 1.25, 0.0, 1.0));
  return c * (vert * foldH * foldV * massMask);
}

void main() {
  vec3 d = normalize(vDir);
  float elev = d.y;
  float azim = atan(d.z, d.x);
  vec2 np = vec2(cos(azim), sin(azim));
  float t = uTime * uSpeed;

  // ---------- 天空底色 ----------
  vec3 col = mix(
    vec3(0.105, 0.135, 0.172),
    vec3(0.030, 0.045, 0.075),
    smoothstep(-0.05, 0.75, elev)
  );
  col += vec3(0.050, 0.016, 0.105) * smoothstep(0.35, 1.0, elev) * 0.60;

  // ---------- 极光弥散余晖：让天空整体带一点冷绿，避免大片死黑 ----------
  float glow = fbm(np * 1.3 + vec2(t * 0.012, t * 0.007));
  col += vec3(0.026, 0.115, 0.090) * glow * smoothstep(-0.02, 0.30, elev) * 0.45;

  // ---------- 星空 ----------
  vec3 sp = d * 92.0;
  vec3 cell = floor(sp);
  float rnd = hash31(cell);
  if (rnd > uStarDensity) {
    vec3 f = fract(sp) - 0.5;
    float star = smoothstep(0.32, 0.02, length(f));
    float tw = 0.45 + 0.55 * sin(t * 1.7 + rnd * 63.0);
    col += vec3(0.80, 0.88, 1.0) * star * tw * smoothstep(0.02, 0.26, elev) * 0.70;
  }

  // ---------- 极光三层 ----------
  col += auroraLayer(elev, azim, np, t, 0.00, 0.050, 0.070, vec3(0.14, 0.95, 0.58), vec3(0.22, 0.62, 0.95)) * 0.42;
  col += auroraLayer(elev, azim, np, t, 1.73, 0.095, 0.090, vec3(0.10, 0.88, 0.62), vec3(0.45, 0.38, 0.98)) * 0.25;
  col += auroraLayer(elev, azim, np, t, 3.41, 0.140, 0.105, vec3(0.06, 0.62, 0.52), vec3(0.32, 0.62, 0.92)) * 0.14;

  col *= uIntensity * 0.86;

  // ---------- 远山剪影（两层：远山高而偏蓝灰，近山低而更黑） ----------
  // 圆润的丘陵：两条低频 vnoise 叠加。不用 ridged——那会把轮廓折出尖角
  float ridgeA = vnoise(np * 4.0 + vec2(3.0, 1.0)) * 0.64
               + vnoise(np * 8.6 + vec2(13.0, 7.0)) * 0.36;
  float ridgeB = vnoise(np * 6.2 + vec2(11.0, 5.0)) * 0.62
               + vnoise(np * 12.5 + vec2(23.0, 3.0)) * 0.38;

  float r1 = 0.026 + 0.072 * ridgeA;
  float r2 = 0.008 + 0.044 * ridgeB;

  // 过渡带加宽到 0.013（约 0.75°）：边缘柔和，但不是糊
  float m1 = smoothstep(r1 + 0.016, r1 - 0.016, elev);
  float m2 = smoothstep(r2 + 0.014, r2 - 0.014, elev);

  // 山体带一点纵向纹理，避免整块死色
  float mtex1 = fbm3(np * 4.5 + vec2(0.0, elev * 5.0));
  float mtex2 = fbm3(np * 6.0 + vec2(7.0, elev * 6.0));

  vec3 mcol1 = vec3(0.028, 0.040, 0.056) * (0.80 + 0.40 * mtex1);
  vec3 mcol2 = vec3(0.005, 0.009, 0.014) * (0.82 + 0.36 * mtex2);

  // 先铺轮廓光晕（山脊背后透出的极光），再压山体，
  // 顺序很重要：光晕必须在山体之下，才能形成"山挡在光前面"的效果
  float rim1 = exp(-pow((elev - r1) / 0.013, 2.0));
  float rim2 = exp(-pow((elev - r2) / 0.010, 2.0));
  float rimPulse = 0.82 + 0.18 * sin(t * 0.7 + azim * 5.0);

  col += vec3(0.042, 0.135, 0.120) * rim1 * 0.38 * rimPulse;
  col += vec3(0.018, 0.055, 0.050) * rim2 * 0.18 * rimPulse;

  col = mix(col, mcol1, m1 * 0.94);
  col = mix(col, mcol2, m2);

  // ---------- 地平线雾：把山脚、地面、天空缝在一起 ----------
  float haze = smoothstep(0.15, -0.05, elev);
  col = mix(col, vec3(0.022, 0.033, 0.044), haze * 0.34);

  // ---------- 暗角 ----------
  vec2 q = d.xz * 0.92;
  col *= 1.0 - dot(q, q) * 0.18;

  // ---------- sRGB 观感 → 线性 → 软滚降 ----------
  // 不用 ACES：它的 S 曲线会把暗部压成负数后 clamp 成 0，
  // 这种自发光夜景的暗部层次会被吃干净。1-e^(-x) 暗部近乎线性，亮部平滑收敛到 1。
  col = pow(max(col, vec3(0.0)), vec3(2.2));
  col = 1.0 - exp(-col * 1.6);

  gl_FragColor = vec4(col, 1.0);
}
`;

export function createSky() {
  const uniforms = {
    uTime: { value: 0 },
    uSpeed: { value: CONFIG.sky.auroraSpeed },
    uIntensity: { value: CONFIG.sky.auroraIntensity },
    uStarDensity: { value: CONFIG.sky.starDensity },
  };

  const material = new THREE.ShaderMaterial({
    uniforms,
    vertexShader,
    fragmentShader,
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
  });

  const mesh = new THREE.Mesh(new THREE.SphereGeometry(300, 64, 48), material);
  mesh.renderOrder = -100;
  mesh.frustumCulled = false;

  return {
    mesh,
    uniforms,
    update(t) {
      uniforms.uTime.value = t;
    },
  };
}
