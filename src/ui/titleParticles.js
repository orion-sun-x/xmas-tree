import * as THREE from 'three';
import { Rng } from '../util.js';

/**
 * 献词粒子字（HUD）：把整块献词画到离屏 canvas 上，
 * 按像素采样成粒子目标点；粒子从星星附近的散射点飞入汇聚成字。
 *
 * 位置直接在 NDC（裁剪空间）里算，因此不随相机旋转/拖动改变，
 * 效果等同于固定在屏幕上的文字，但由粒子构成。
 */

const vertexShader = /* glsl */ `
attribute vec2 aStart;      // 起点（NDC）
attribute vec2 aNorm;       // 目标（文字块内归一化，[-1,1]）
attribute float aDelay;     // 汇聚延迟
attribute float aSeed;
attribute float aSize;
attribute vec3 aColor;

uniform float uProgress;
uniform vec2 uCenter;       // 文字块中心（NDC）
uniform vec2 uScale;        // 文字块半宽/半高（NDC）
uniform float uDpr;
uniform float uTime;
uniform float uGlow;        // 亮度系数：小屏压到 bloom 阈值以下，避免光污染

varying vec3 vColor;
varying float vAlpha;

void main() {
  // 各自延迟 → 参差飞入
  float t = clamp((uProgress - aDelay) / max(0.001, 1.0 - aDelay), 0.0, 1.0);
  float e = t * t * (3.0 - 2.0 * t);   // smoothstep

  vec2 target = uCenter + aNorm * uScale;
  vec2 p = mix(aStart, target, e);

  gl_Position = vec4(p, 0.0, 1.0);

  // 飞入途中粒子略大（星尘感），落位后收成细点
  gl_PointSize = aSize * uDpr * mix(2.0, 1.0, e);

  // 呼吸：明暗 + 点径同步缓慢起伏（每颗粒子相位不同，节奏错开）
  float breathe = 0.5 + 0.5 * sin(uTime * 1.15 + aSeed * 40.0);
  gl_PointSize = aSize * uDpr * mix(2.0, 1.0, e) * (0.90 + 0.20 * breathe);
  vAlpha = e * (0.74 + 0.26 * breathe);
  vColor = aColor;
}
`;

const fragmentShader = /* glsl */ `
precision highp float;

varying vec3 vColor;
varying float vAlpha;
uniform float uGlow;

void main() {
  vec2 uv = gl_PointCoord - 0.5;
  float d2 = dot(uv, uv);
  if (d2 > 0.25) discard;

  float d = sqrt(d2) * 2.0;

  // 实心点：边缘短羽化，不加外圈光晕
  float a = 1.0 - smoothstep(0.62, 1.0, d);

  // uGlow 控制整体亮度：大屏保留提亮，小屏压在 bloom 阈值下，不发光污染
  gl_FragColor = vec4(vColor * uGlow, a * vAlpha);
}
`;

const GOLD = 'rgb(255,231,187)';
const PINK = 'rgb(255,176,198)';

/** 带字距逐字绘制，返回结束 x */
function drawTracked(ctx, text, x, y, tracking) {
  for (const ch of text) {
    ctx.fillText(ch, x, y);
    x += ctx.measureText(ch).width + tracking;
  }
  return x;
}

/** 把整块献词画到离屏画布，返回画布 */
function paintDedication() {
  const W = 900;
  const H = 420;
  const cv = document.createElement('canvas');
  cv.width = W;
  cv.height = H;
  const ctx = cv.getContext('2d');
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';

  // ① 献词：SXR ♡ WLL（斜体衬线 + 字距，♡ 用粉色且略大）
  ctx.font = 'italic 44px Georgia, "Times New Roman", SimSun, serif';
  let x = 0;
  ctx.fillStyle = GOLD;
  x = drawTracked(ctx, 'SXR', x, 56, 9);
  ctx.font = 'italic 54px Georgia, "Times New Roman", SimSun, serif';
  ctx.fillStyle = PINK;
  x = drawTracked(ctx, '♡', x + 10, 56, 0);
  ctx.font = 'italic 44px Georgia, "Times New Roman", SimSun, serif';
  ctx.fillStyle = GOLD;
  drawTracked(ctx, 'WLL', x + 10, 56, 9);

  // ② 主标题
  ctx.font = 'italic 96px Georgia, "Times New Roman", "Songti SC", SimSun, serif';
  ctx.fillStyle = GOLD;
  ctx.fillText('Merry Christmas', 0, 176);

  // ③ 分隔线（左侧亮、向右渐隐）
  const grad = ctx.createLinearGradient(0, 0, 640, 0);
  grad.addColorStop(0, 'rgba(255,210,150,0.85)');
  grad.addColorStop(1, 'rgba(255,210,150,0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 252, 640, 3);

  // ④ 落款
  ctx.font = '40px "Songti SC", "STSong", SimSun, serif';
  ctx.fillStyle = GOLD;                       // 与其他行同色，不做额外提亮
  drawTracked(ctx, '圣诞快乐 · 2026', 0, 334, 12);

  return cv;
}

export function createTitleParticles(seed = 2026) {
  const rng = new Rng(seed);
  const cv = paintDedication();
  const W = cv.width;
  const H = cv.height;
  const data = cv.getContext('2d').getImageData(0, 0, W, H).data;

  // ---------- 采样：按像素取点 ----------
  // 分区采样：字号小 / 笔画细的地方（献词行、分隔线、中文落款）用更密的步长。
  // 每格再做 3×3 超采样：格内只要碰到笔画就落一个点，
  // 避免 1px 细横（宋体"圣"字这类）正好卡在两个采样行之间被整条漏掉。
  const BANDS = [
    { y0: 0,   y1: 100, step: 1.8 },   // SXR ♡ WLL
    { y0: 100, y1: 236, step: 2.2 },   // Merry Christmas
    { y0: 236, y1: 272, step: 1.7 },   // 分隔线
    { y0: 272, y1: H,   step: 1.4 },   // 圣诞快乐 · 2026
  ];

  const SUB = [-0.33, 0, 0.33];        // 3×3 子采样偏移（相对步长）

  const raw = [];
  let minX = 1e9, maxX = -1e9, minY = 1e9, maxY = -1e9;

  for (const band of BANDS) {
    for (let y = band.y0; y < band.y1; y += band.step) {
      for (let x = 0; x < W; x += band.step) {
        // 格内找第一个命中笔画的子样本（取命中的那个像素颜色）
        let hitX = -1, hitY = -1, hitA = 0;
        for (let sy = 0; sy < 3 && hitX < 0; sy++) {
          for (let sx = 0; sx < 3; sx++) {
            const ix = Math.round(x + SUB[sx] * band.step);
            const iy = Math.round(y + SUB[sy] * band.step);
            if (ix < 0 || iy < 0 || ix >= W || iy >= H) continue;
            const a = data[(iy * W + ix) * 4 + 3];
            if (a < 70) continue;
            hitX = ix; hitY = iy; hitA = a;
            break;
          }
        }
        if (hitX < 0) continue;

        const i = (hitY * W + hitX) * 4;
        const px = hitX + rng.range(-0.45, 0.45) * band.step;
        const py = hitY + rng.range(-0.45, 0.45) * band.step;
        // 用采样 alpha 调制亮度：笔画中心足亮，抗锯齿边缘自然变暗，
        // 不做额外的发光/光晕叠加，观感与普通文字一致
        const shade = 0.64 + 0.36 * (hitA / 255);
        raw.push({
          x: px,
          y: py,
          r: data[i] / 255 * shade,
          g: data[i + 1] / 255 * shade,
          b: data[i + 2] / 255 * shade,
        });
        if (px < minX) minX = px;
        if (px > maxX) maxX = px;
        if (py < minY) minY = py;
        if (py > maxY) maxY = py;
      }
    }
  }

  const cx = (minX + maxX) * 0.5;
  const cy = (minY + maxY) * 0.5;
  const halfW = Math.max(1, (maxX - minX) * 0.5);
  const halfH = Math.max(1, (maxY - minY) * 0.5);
  const ratio = halfH / halfW;              // 文字块高宽比（用于屏幕映射）

  const n = raw.length;
  const aStart = new Float32Array(n * 2);
  const aNorm = new Float32Array(n * 2);
  const aDelay = new Float32Array(n);
  const aSeed = new Float32Array(n);
  const aSize = new Float32Array(n);
  const aColor = new Float32Array(n * 3);

  // 起点：围绕星星（屏幕中上方）散射，少量来自全屏各处
  const STAR_NDC_X = 0.0;
  const STAR_NDC_Y = 0.55;

  for (let i = 0; i < n; i++) {
    const p = raw[i];
    const nx = (p.x - cx) / halfW;           // [-1,1]
    const ny = -(p.y - cy) / halfH;          // [-1,1]，y 轴翻转

    aNorm[i * 2] = nx;
    aNorm[i * 2 + 1] = ny;

    // 起点：70% 围绕星星，30% 全屏散落（更远的星尘）
    let sx, sy;
    if (rng.f() < 0.7) {
      const ang = rng.f() * Math.PI * 2;
      const rad = 0.12 + Math.pow(rng.f(), 0.6) * 0.55;
      sx = STAR_NDC_X + Math.cos(ang) * rad * 1.4;
      sy = STAR_NDC_Y + Math.sin(ang) * rad;
    } else {
      sx = rng.range(-1.3, 1.3);
      sy = rng.range(-0.9, 1.2);
    }
    aStart[i * 2] = sx;
    aStart[i * 2 + 1] = sy;

    // 从右（靠星星一侧）往左依次落位
    aDelay[i] = Math.min(0.92,
      0.06 + 0.46 * (0.5 - 0.5 * nx) + rng.f() * 0.14);

    aSeed[i] = rng.f();
    aSize[i] = rng.range(1.55, 2.45);
    aColor[i * 3] = p.r;
    aColor[i * 3 + 1] = p.g;
    aColor[i * 3 + 2] = p.b;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3)); // 未使用
  geo.setAttribute('aStart', new THREE.BufferAttribute(aStart, 2));
  geo.setAttribute('aNorm', new THREE.BufferAttribute(aNorm, 2));
  geo.setAttribute('aDelay', new THREE.BufferAttribute(aDelay, 1));
  geo.setAttribute('aSeed', new THREE.BufferAttribute(aSeed, 1));
  geo.setAttribute('aSize', new THREE.BufferAttribute(aSize, 1));
  geo.setAttribute('aColor', new THREE.BufferAttribute(aColor, 3));

  const uniforms = {
    uProgress: { value: 0 },
    uCenter: { value: new THREE.Vector2(0, 0) },
    uScale: { value: new THREE.Vector2(0.2, 0.1) },
    uDpr: { value: 1 },
    uGlow: { value: 1.08 },
    uTime: { value: 0 },
  };

  const material = new THREE.ShaderMaterial({
    uniforms,
    vertexShader,
    fragmentShader,
    transparent: true,
    depthTest: false,
    depthWrite: false,
    // 普通混合：加法混合会叠加亮度越过 bloom 阈值，产生光晕
    blending: THREE.NormalBlending,
  });

  const points = new THREE.Points(geo, material);
  points.frustumCulled = false;
  points.renderOrder = 30;

  /** 依据视口计算文字块在屏幕上的位置与尺寸 */
  function setLayout(w, h, dpr = 1) {
    const aspect = w / h;
    const wide = aspect >= 1.35;             // 横屏/宽屏：沿用桌面比例
    const narrow = w < 700;                  // 竖屏手机：与 CSS 媒体查询断点一致

    const blockW = wide ? 0.30 : (narrow ? 0.688 : 0.30);   // 竖屏手机缩至 0.86×0.8
    const left = wide ? 0.065 : (narrow ? 0.06 : 0.065);
    const top = wide ? 0.33 : (narrow ? 0.09 : 0.33);

    const sx = blockW;                       // NDC 半宽
    const sy = blockW * ratio * aspect;      // NDC 半高

    uniforms.uScale.value.set(sx, sy);
    uniforms.uCenter.value.set(
      -1 + 2 * (left + blockW * 0.5),
      1 - 2 * (top + sy * 0.5)
    );
    uniforms.uDpr.value = dpr;

    // 小屏（竖屏手机）压到全局 bloom 阈值 0.66 以下：粒子只亮不发光，
    // 避免密集文字在小屏上糊成一片光；横屏/桌面保留提亮
    uniforms.uGlow.value = (narrow && !wide) ? 0.64 : 1.08;
  }

  return {
    points,
    uniforms,
    count: n,
    setLayout,
    /** progress: 0 = 未出现，1 = 完全汇聚 */
    update(t, progress) {
      uniforms.uTime.value = t;
      uniforms.uProgress.value = progress;
    },
  };
}
