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
uniform float uTextFade;    // 汇聚完成后粒子字形淡出（让真正的文字接手）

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
  vAlpha = e * (0.74 + 0.26 * breathe) * uTextFade;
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

/**
 * 字体栈必须与 index.html 里 #title 的 font-family 完全一致：
 * 画布既用来采样粒子，也用来定位字顶积雪 —— 只要少一个候选字族，
 * 某个字形（典型：Georgia 的老式数字 2/0/6）在画布与 DOM 里就不是同一套轮廓，
 * 雪就会整体错位。这里单独抽出来避免两处漂移。
 */
const FAMILY = 'Georgia, "Times New Roman", "Songti SC", "STSong", SimSun, serif';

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

  // 每行的「排版宽度」（含末尾字距，与 DOM 元素的 offsetWidth 同口径）。
  // 积雪层要靠它把画布坐标换算到 DOM 真字的实际横坐标 —— 不同手机浏览器
  // 命中的字体族不一样（Georgia 有/没有），同一段文字的实际宽度会差几个百分点，
  // 用固定 k 换算的话越往右错得越多。
  const widths = {};

  // ① 献词：SXR ♡ WLL（斜体衬线 + 字距，♡ 用粉色且略大）
  // ♡ 两侧间距要一致：SXR→♡ = 9(字距) + 10(间隔)，♡→WLL 也给 9+10
  // 字距一律换算成 px 与 CSS 的 em 对齐：44px × 0.205em = 9.02px
  ctx.font = `italic 44px ${FAMILY}`;
  let x = 0;
  ctx.fillStyle = GOLD;
  x = drawTracked(ctx, 'SXR', x, 56, 9.02);
  ctx.font = `italic 54px ${FAMILY}`;
  ctx.fillStyle = PINK;
  x = drawTracked(ctx, '♡', x + 10, 56, 9.02);
  ctx.font = `italic 44px ${FAMILY}`;
  ctx.fillStyle = GOLD;
  widths[44] = drawTracked(ctx, 'WLL', x + 10, 56, 9.02);

  // ② 主标题（CSS letter-spacing 0.004em × 96px = 0.384px，逐字补上）
  ctx.font = `italic 96px ${FAMILY}`;
  ctx.fillStyle = GOLD;
  widths[96] = drawTracked(ctx, 'Merry Christmas', 0, 176, 0.384);

  // ③ 分隔线（左侧亮、向右渐隐）
  const grad = ctx.createLinearGradient(0, 0, 640, 0);
  grad.addColorStop(0, 'rgba(255,210,150,0.85)');
  grad.addColorStop(1, 'rgba(255,210,150,0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 252, 640, 3);

  // ④ 落款（CSS letter-spacing 0.30em × 40px = 12px）
  // 字体栈原先是宋体优先，数字落到宋体等高数字上；而 DOM 里数字走 Georgia
  // 老式数字（2/6 有上下伸部），宽度与高度都不同 —— 这正是 2026 积雪错位的原因
  ctx.font = `40px ${FAMILY}`;
  ctx.fillStyle = GOLD;                       // 与其他行同色，不做额外提亮
  widths[40] = drawTracked(ctx, '圣诞快乐 · 2026', 0, 334, 12);

  cv.rowWidths = widths;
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
    { y0: 0,   y1: 100, step: 1.8, font: 44 },   // SXR ♡ WLL
    { y0: 100, y1: 236, step: 2.2, font: 96 },   // Merry Christmas
    { y0: 236, y1: 272, step: 1.7, font: 3  },   // 分隔线（厚度 3px）
    { y0: 272, y1: H,   step: 1.4, font: 40 },   // 圣诞快乐 · 2026
  ];

  const SUB = [-0.33, 0, 0.33];        // 3×3 子采样偏移（相对步长）

  const raw = [];
  let minX = 1e9, maxX = -1e9, minY = 1e9, maxY = -1e9;

  for (let bi = 0; bi < BANDS.length; bi++) {
    const band = BANDS[bi];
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

  // ---------- 字顶轮廓：逐列扫描 ----------
  // 积雪要贴着字顶长，就得知道「每一列的字形上沿」——抽样点太稀，
  // 相邻采样之间会漏整片笔画，雪粒就悬在空隙上方，看着像浮着一层。
  // 这里对每行的每一列从上往下找第一个不透明像素，得到逐列上沿，雪粒沿它生成。
  const snowSeeds = [];
  const COL_STEP = 0.95;                 // 列间距（画布 px）：比雪粒半径还小，轮廓才连续
  const REL_MAX = 0.45;                 // 只给每行最上面 0.45 字高以内的部分积雪（再往下就是字身，不长雪）

  for (let bi = 0; bi < BANDS.length; bi++) {
    const band = BANDS[bi];
    if (band.font < 10) continue;       // 分隔线只有 3px 薄横，不积雪（否则叠成白竖条）

    // 本行真实最高点：整行扫一遍取最靠上的一行像素
    let top = 1e9;
    for (let y = band.y0; y < band.y1 && top === 1e9; y++) {
      for (let x = 0; x < W; x++) {
        if (data[(y * W + x) * 4 + 3] >= 90) { top = y; break; }
      }
    }
    if (top === 1e9) continue;

    for (let x = 0; x < W; x += COL_STEP) {
      const ix = Math.round(x);
      let ty = -1;
      for (let y = band.y0; y < band.y1; y++) {
        if (data[(y * W + ix) * 4 + 3] >= 90) { ty = y; break; }
      }
      if (ty < 0) continue;
      const rel = (ty - top) / band.font;
      if (rel > REL_MAX) continue;      // 字身中下部不长雪，只有每行顶部那一截
      snowSeeds.push({
        x: ix,
        y: ty,                          // 该列字形上沿（整数像素，贴近真实轮廓）
        // 越靠行顶权重越大 → 雪越厚；但给个 0.62 的下限，
        // 免得小写字母 / 中文细笔画顶部只落几颗雪，看着比大写字母秃
        w: 0.62 + 0.38 * (1 - rel / REL_MAX),
        f: band.font,                   // 字号：小字行的雪粒要相应地更细
      });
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
    uTextFade: { value: 1 },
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
    const top = wide ? 0.33 : (narrow ? 0.125 : 0.33);   // 竖屏手机留出顶部控件/弹层空间

    const sx = blockW;                       // NDC 半宽
    const sy = blockW * ratio * aspect;      // NDC 半高

    uniforms.uScale.value.set(sx, sy);
    uniforms.uCenter.value.set(
      -1 + 2 * (left + blockW * 0.5),
      1 - 2 * (top + sy * 0.5)
    );
    uniforms.uDpr.value = dpr;

    // 献词已独立于 bloom 管线（在后期之后叠加），无需再压亮度
    uniforms.uGlow.value = 1;

    // 供 DOM 真字定位用：canvas 像素 → 屏幕像素的缩放系数 k，
    // 以及画布(0,0) 在屏幕上的位置（% 单位，避免换算误差）
    const k = (blockW * w * 0.5) / halfW;         // canvas px → screen px
    return {
      k,
      leftPx: left * w - minX * k,                // 画布(0,0) 的屏幕位置
      topPx: top * h - minY * k,
      leftPct: ((left * w - minX * k) / w) * 100,
      topPct: ((top * h - minY * k) / h) * 100,
      // 各行在画布里的排版宽度（画布 px，从 x=0 起算），供积雪层做水平校正
      rows: Object.keys(cv.rowWidths).map((f) => ({ f: +f, cw: cv.rowWidths[f] })),
    };
  }

  return {
    points,
    uniforms,
    count: n,
    snowSeeds,
    setLayout,
    /**
     * progress : 0 = 未出现，1 = 完全汇聚
     * textFade : 1 = 粒子字形可见，0 = 已淡出（交给 DOM 文字）
     */
    update(t, progress, textFade = 1) {
      uniforms.uTime.value = t;
      uniforms.uProgress.value = progress;
      uniforms.uTextFade.value = textFade;
      points.visible = textFade > 0.001;
    },
  };
}
