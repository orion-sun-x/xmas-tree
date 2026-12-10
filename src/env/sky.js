import * as THREE from 'three';
import { CONFIG } from '../config.js';

/**
 * 程序化极光天空（星空 + 极光）。
 *
 * 极光移植自一份参考实现的 GPU shader（curtain 帘幕函数）：
 *   用一维 hash/noise/spline 生成 6 条流动的极光幕，
 *   颜色为绿 / 蓝 / 紫 / 粉的低温配色，随时间缓慢呼吸、翻卷。
 *
 * 为什么用球体而不是全屏平面：
 *   相机绕树旋转时，平面背景会被透视拉伸，转到侧面还会露边；
 *   球体按"世界方向"着色，相当于真正的 skybox，任何角度都成立。
 *
 * 坐标映射（关键）：
 *   参考实现里极光是"屏幕空间"的（x=水平方位 -0.156~1.189，y=高度 0~382）。
 *   这里映射到天空球方向：x = azim/2π + 0.5，y = (0.85 - elev) * 450，
 *   于是极光环绕整个天空、出现在地平线上方。
 *
 * 色彩空间：
 *   所有颜色按"屏幕观感"（sRGB）写，末尾 pow(col, 2.2) 压回线性，
 *   再交给渲染管线，避免被当成线性值二次转 sRGB 导致过曝。
 */

const vertexShader = /* glsl */ `
out vec3 vDir;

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

in vec3 vDir;
out vec4 fragColor;

/* ---------- 星空 hash ---------- */
float hash31(vec3 p) {
  p = fract(p * 0.3183099 + vec3(0.11, 0.27, 0.43));
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}

/* ---------- 极光：一维 hash / noise / spline ---------- */
float hash1(float x) {
  x = fract(x * 0.1031);
  x *= x + 33.33;
  return fract(x * (x + x));
}

float noise1(float x) {
  float cell = floor(x);
  float f = fract(x);
  return mix(hash1(cell), hash1(cell + 1.0), f * f * (3.0 - 2.0 * f));
}

float spline(float control[9], float x) {
  float t = x * 8.0;
  int k = min(7, int(t));
  t -= float(k);
  float previous = control[max(k - 1, 0)];
  float a = control[k];
  float b = control[k + 1];
  float following = control[min(k + 2, 8)];
  return a + 0.5 * t * (b - previous + t * (2.0 * previous - 5.0 * a + 4.0 * b - following
    + t * (3.0 * a - previous - 3.0 * b + following)));
}

/* ---------- 极光帘幕 ---------- */
vec3 curtain(vec2 p, vec2 range, float edge[9], float energy[9],
  vec3 lip, vec3 high, float span, float seed, float movement, float t) {
  float x = (p.x - range.x) / (range.y - range.x);
  if (x <= 0.0 || x >= 1.0) return vec3(0.0);

  float phase = t * (0.121 + seed * 0.0017) - x * 8.9 + seed;
  float breathing = sin(phase) + 0.38 * sin(t * 0.103 + x * 14.7 - seed);

  float bent = clamp(x + 0.029 * sin(phase) + 0.019 * sin(t * 0.148 + 13.0 * x + seed), 0.001, 0.999);
  float longFold = noise1(bent * 11.1 + seed - t * 0.038) - 0.5;
  float wrinkle = noise1(bent * 21.1 + seed * 2.18 + t * 0.029) - 0.5;
  float tide = noise1(bent * 8.4 - t * 0.263 + seed * 2.92);
  float foldRise = smoothstep(0.18, 0.86, tide);
  float edgeY = spline(edge, bent) + movement * (breathing + 1.34 * (foldRise - 0.44))
    + longFold * 15.0 + wrinkle * 6.0;

  float h = edgeY - p.y;
  if (h < -43.0 || h > span * 3.3) return vec3(0.0);

  float curl = 0.13 + 0.76 * (noise1(bent * 4.2 + seed * 3.9) - 0.5);
  float along = bent + h * 0.0015 * curl
    + (0.011 * sin(h * 0.019 + seed + 5.0 * x) - 0.011 * sin(seed + 5.0 * x));
  float coarse = noise1(along * 8.9 + seed * 5.2 + t * 0.115);
  float lobes = noise1(along * 19.3 + seed * 17.5 - t * 0.071);
  float streak = noise1(along * (71.0 + seed * 0.79) + seed * 3.2 + t * 0.105);
  float shortRay = smoothstep(0.56, 0.94, lobes) * smoothstep(0.46, 0.94, streak);
  float lengthen = 0.67 + 0.68 * noise1(along * 12.0 + seed * 7.0 + t * 0.023) + 0.16 * sin(phase - 0.45);

  float up = max(h, 0.0);
  float down = max(-h, 0.0);
  float outside = exp(-down * down / (145.0 + span * 2.0));
  float atmospheric = exp(-up * up / (span * span * 2.55));
  float column = exp(-up * up / (span * span * lengthen * lengthen * 2.8));

  float edgeWidth = 5.2 + 7.7 * coarse + 3.1 * foldRise;
  float seam = exp(-pow((h - 2.2) / edgeWidth, 2.0));
  float fold = 0.55 + 0.49 * coarse + 0.17 * lobes;
  float heat = noise1(along * 7.6 + seed * 0.56 - t * 0.184);
  float hot = 0.67 + 0.48 * heat;
  float filling = smoothstep(0.0, 0.12, x) * (1.0 - smoothstep(0.87, 1.0, x));
  float amount = max(0.0, spline(energy, bent)) * filling;

  vec3 color = mix(lip, high, 0.79 * smoothstep(8.0, span * 1.20, up));
  float plume = noise1(along * 8.4 - t * 0.263 + seed * 2.92);
  float cloudTop = span * (0.48 + 0.29 * lobes);
  float cloud = smoothstep(9.0, span * 0.38, up) * exp(-pow((up - cloudTop) / (span * 0.46), 2.0));
  vec3 glow = color * (0.35 * atmospheric * fold + 0.20 * column * shortRay
    + 0.37 * cloud * smoothstep(0.38, 0.91, plume));
  glow += lip * seam * (0.084 + 0.148 * lobes + 0.05 * heat);

  return glow * (amount * hot * outside * 1.56);
}

void main() {
  vec3 d = normalize(vDir);
  float elev = d.y;
  float azim = atan(d.z, d.x);
  float t = uTime * uSpeed;

  /* ---------- 天空底色：地平线附近偏冷蓝，高处更深 ---------- */
  vec3 col = mix(vec3(0.030, 0.045, 0.075), vec3(0.105, 0.135, 0.172), smoothstep(-0.05, 0.75, elev));

  /* ---------- 星空 ---------- */
  vec3 sp = d * 92.0;
  vec3 cell = floor(sp);
  float rnd = hash31(cell);
  if (rnd > uStarDensity) {
    vec3 f = fract(sp) - 0.5;
    float star = smoothstep(0.32, 0.02, length(f));
    float tw = 0.45 + 0.55 * sin(t * 1.7 + rnd * 63.0);
    col += vec3(0.80, 0.88, 1.0) * star * tw * smoothstep(0.02, 0.26, elev) * 0.70;
  }

  /* ---------- 极光：6 条帘幕（绿 / 紫 / 蓝 / 绿 / 紫 / 粉） ---------- */
  float x = azim / 6.28318 + 0.5;
  float y = (0.30 - elev) * 900.0;
  vec2 p = vec2(x, y);
  vec3 light = vec3(0.0);

  light += curtain(p, vec2(-0.156, 0.514),
    float[9](135.0, 92.0, 91.0, 80.0, 62.0, 83.0, 130.0, 151.0, 147.0),
    float[9](0.10, 0.35, 0.34, 0.33, 0.55, 0.35, 0.23, 0.12, 0.015),
    vec3(41.0, 214.0, 160.0) / 255.0, vec3(34.0, 104.0, 173.0) / 255.0, 48.0, 18.28, 17.0, t);

  light += curtain(p, vec2(0.115, 0.548),
    float[9](100.0, 122.0, 135.0, 160.0, 181.0, 166.0, 149.0, 119.0, 103.0),
    float[9](0.03, 0.09, 0.18, 0.33, 0.57, 0.38, 0.24, 0.08, 0.01),
    vec3(104.0, 76.0, 222.0) / 255.0, vec3(147.0, 60.0, 214.0) / 255.0, 47.0, 3.66, 12.0, t);

  light += curtain(p, vec2(0.655, 1.17),
    float[9](198.0, 222.0, 236.0, 274.0, 269.0, 231.0, 244.0, 208.0, 182.0),
    float[9](0.02, 0.13, 0.20, 0.31, 0.54, 0.37, 0.10, 0.08, 0.02),
    vec3(28.0, 154.0, 226.0) / 255.0, vec3(31.0, 95.0, 187.0) / 255.0, 45.0, 42.17, 14.0, t);

  light += curtain(p, vec2(0.509, 1.189),
    float[9](144.0, 185.0, 224.0, 233.0, 214.0, 157.0, 130.0, 172.0, 146.0),
    float[9](0.01, 0.08, 0.36, 0.86, 0.72, 0.48, 0.82, 0.43, 0.05),
    vec3(47.0, 246.0, 157.0) / 255.0, vec3(29.0, 145.0, 150.0) / 255.0, 72.0, 11.92, 26.0, t);

  light += curtain(p, vec2(0.550, 1.127),
    float[9](102.0, 89.0, 104.0, 136.0, 148.0, 151.0, 106.0, 93.0, 113.0),
    float[9](0.005, 0.12, 0.32, 0.70, 0.77, 0.53, 0.42, 0.25, 0.05),
    vec3(119.0, 93.0, 247.0) / 255.0, vec3(227.0, 57.0, 141.0) / 255.0, 69.0, 7.84, 20.0, t);

  light += curtain(p, vec2(0.647, 1.105),
    float[9](38.0, 54.0, 71.0, 103.0, 106.0, 73.0, 61.0, 89.0, 83.0),
    float[9](0.00, 0.11, 0.32, 0.40, 0.24, 0.39, 0.47, 0.12, 0.01),
    vec3(232.0, 74.0, 150.0) / 255.0, vec3(122.0, 44.0, 156.0) / 255.0, 38.0, 29.92, 15.0, t);

  // 水平向两侧渐暗、垂直向地平线渐隐（原版同款衰减）
  float mast = (x - 0.50) / 0.119;
  light *= (1.0 - 0.88 * exp(-mast * mast)) * (1.0 - smoothstep(301.0, 382.0, y));

  // 隐藏 azim 接缝：x 接近 0/1（atan2 的 ±π 跳变处）渐隐到 0，
  // 否则相机转到 -x 轴方向时会看到极光被生硬切断
  light *= smoothstep(0.0, 0.13, x) * (1.0 - smoothstep(0.87, 1.0, x));

  col += light * 1.20;

  /* ---------- 强度 & 色彩空间 ---------- */
  col *= uIntensity * 0.86;
  col = pow(max(col, vec3(0.0)), vec3(2.2));
  col = 1.0 - exp(-col * 1.6);

  fragColor = vec4(col, 1.0);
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
    glslVersion: THREE.GLSL3,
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
