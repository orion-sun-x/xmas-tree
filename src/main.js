import * as THREE from 'three';
// 版本参数用于破除浏览器/CDN 缓存：改了代码就把 V 加一，避免手机拿到旧模块
import { CONFIG } from './config.js?v=20261211n';
import { damp } from './util.js?v=20261211n';
import { createNeedles } from './tree/needles.js?v=20261211n';
import { createStar } from './tree/star.js?v=20261211n';
import { createGarland, createSnowflakes } from './tree/decorations.js?v=20261211n';
import { createBalls } from './tree/balls.js?v=20261211n';
import { createGroundRings } from './env/ground.js?v=20261211n';
import { createSky } from './env/sky.js?v=20261211n';
import { createSnow } from './env/snow.js?v=20261211n';
import { createSnowpack } from './env/snowpack.js?v=20261211n';
import { createFireworks } from './env/fireworks.js?v=20261211n';
import { createPostFX } from './postfx.js?v=20261211n';
import { createTitleParticles } from './ui/titleParticles.js?v=20261211n';
import { createSnowCover } from './ui/snowCover.js?v=20261211n';

/* ==================== 渲染器 ==================== */
const canvas = document.getElementById('scene');

const renderer = new THREE.WebGLRenderer({
  canvas,
  antialias: true,
  powerPreference: 'high-performance',
  stencil: false,
});
/**
 * 渲染用的视口尺寸 —— 必须取 documentElement 的 client 尺寸。
 *
 * #title 的 left/top 是百分比（基准 = 初始包含块 = documentElement 的 client 尺寸），
 * 积雪画布又是 100%×100%（同一基准）。而 window.innerHeight 在手机上会跟着
 * 地址栏/工具栏收起展开变化，两者会差出几十 px：粒子与雪层按 innerHeight 算、
 * DOM 真字按包含块算，积雪就和字错开了；等下一次 resize（此时两者刚好相等）又对齐。
 * 统一到 client 尺寸后，三者永远同源。
 */
function viewSize() {
  const de = document.documentElement;
  return {
    w: de.clientWidth || window.innerWidth,
    h: de.clientHeight || window.innerHeight,
  };
}

const V0 = viewSize();
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, CONFIG.render.maxPixelRatio));
renderer.setSize(V0.w, V0.h, false);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.NoToneMapping;
renderer.setClearColor(0x000000, 1);

/* ==================== 场景与相机 ==================== */
const scene = new THREE.Scene();

const camera = new THREE.PerspectiveCamera(
  CONFIG.camera.fov,
  V0.w / V0.h,
  CONFIG.camera.near,
  CONFIG.camera.far
);

/* ==================== 树身 ==================== */
const tree = createNeedles(CONFIG.seed, CONFIG.tree, CONFIG.tree.needleDensity);
tree.mesh.renderOrder = -50;
scene.add(tree.mesh);

/* ==================== 装饰 ==================== */
const star = createStar(CONFIG.seed, 0.46 * 0.85 * 0.7);   // 体积缩小约 30%
const STAR_Y_START = 0.34;                       // 起始：树冠底部（灯带起点）
const STAR_Y_END = CONFIG.tree.height + 0.16;    // 终点：树顶
const STAR_TURNS = 4.0;                          // 星星螺旋圈数（6 圈减到 4 圈）
const STAR_R = CONFIG.tree.radius;               // 螺旋半径
const STAR_SPIN_SPEED = (Math.PI * 2) / 12;      // 到顶后自转：12 秒/圈（匀速缓慢）
const STAR_SPIN_DELAY = 5.65;                    // 自转起点：0.15 + 5.5（到达树顶）
const TITLE_START = 6.35;                        // 献词粒子开始汇聚：星星到顶后 0.7s
const TITLE_DUR = 2.80;                          // 汇聚时长
const TITLE_DONE = TITLE_START + TITLE_DUR;      // 汇聚完成：真正的文字接手
const TEXT_FADE_START = TITLE_DONE - 0.20;       // 粒子字形开始淡出
const TEXT_FADE_DUR = 0.55;                      // 粒子字形淡出时长
const DOM_FADE_START = TITLE_DONE - 0.05;        // DOM 真字开始淡入（与粒子交叉过渡）
const DOM_FADE_DUR = 0.55;
const SNOW_START = TITLE_DONE - 0.4;              // 字成形后开始积雪
const SNOW_DUR = 20.0;                           // 20s 内字顶积雪由无到有、线性长厚
let starYawBase = null;                          // 自转起始朝向（对齐相机方位，切换无跳变）
star.group.position.set(0, STAR_Y_START, 0);
star.group.renderOrder = -30;
scene.add(star.group);

const garland = createGarland(CONFIG.seed, CONFIG.tree, CONFIG.tree.needleDensity);
garland.points.renderOrder = -40;
scene.add(garland.points);

// 彩球：真实球体几何（InstancedMesh），一次 draw call
const balls = createBalls(CONFIG.seed, CONFIG.tree, {
  balls: CONFIG.ornaments.balls,
  ballColors: CONFIG.palette.ballColors,
  density: 1,
});
balls.mesh.renderOrder = -36;
scene.add(balls.mesh);

// 雪花：薄片，继续用点云
const snowflakes = createSnowflakes(CONFIG.seed, CONFIG.tree, {
  snowflakes: CONFIG.ornaments.snowflakes,
  density: 1,
});
snowflakes.points.renderOrder = -34;
scene.add(snowflakes.points);

// 献词粒子字：屏幕空间（HUD），星星到顶后粒子汇聚成字
// 单独放一个 HUD 场景，在 bloom 之后叠加渲染，不参与全局辉光
const hudScene = new THREE.Scene();
const titleParticles = createTitleParticles(CONFIG.seed);
titleParticles.setLayout(V0.w, V0.h, renderer.getPixelRatio());
hudScene.add(titleParticles.points);

/* ==================== 地面光环与飘雪 ==================== */
const groundRings = createGroundRings(CONFIG.seed, CONFIG.ground, 1.2);   // 粒子密度 +20%
groundRings.points.renderOrder = -20;
scene.add(groundRings.points);

const snow = createSnow(CONFIG.seed, CONFIG.snowfall, 1);
scene.add(snow.points);

const snowpack = createSnowpack(CONFIG.seed, 1);
snowpack.group.renderOrder = -22;
scene.add(snowpack.group);

/* ---------------- 极光天空 ---------------- */
const sky = createSky();
scene.add(sky.mesh);

/* ---------------- 背景烟花 ---------------- */
const fireworks = createFireworks(CONFIG.seed, CONFIG.fireworks, 1);
fireworks.points.renderOrder = -80;
scene.add(fireworks.points);


/* ==================== 后期 ==================== */
const postfx = createPostFX(renderer, scene, camera, CONFIG.render.bloom);

/* ==================== 粒子尺寸换算 ==================== */
function updatePixelScale() {
  const h = renderer.getSize(new THREE.Vector2()).y * renderer.getPixelRatio();
  const scale = h / (2 * Math.tan((CONFIG.camera.fov * Math.PI) / 360));
  tree.setPixelScale(scale);
  star.setPixelScale(scale);
  garland.setPixelScale(scale);
  snowflakes.setPixelScale(scale);
  groundRings.setPixelScale(scale);
  snow.setPixelScale(scale);
  snowpack.setPixelScale(scale);
  fireworks.setPixelScale(scale);
}
updatePixelScale();

/* ==================== 相机控制 ==================== */
const cam = {
  auto: 0,
  autoOn: true,
  spin: 0,        // 拖拽累积的水平角
  tilt: 0,        // 拖拽累积的俯仰
  spinTarget: 0,
  tiltTarget: 0,
  dragging: false,
  lastX: 0,
  lastY: 0,
  downX: 0,       // 按下时的坐标，用来判断"单击"还是"拖拽"
  downY: 0,
  downT: 0,
};

const titleEl = document.getElementById('title');

// 字顶积雪层：叠在文字之上的独立 2D 画布（画在 WebGL 里的雪会被 DOM 字挡住）
const snowCover = titleEl
  ? createSnowCover(titleParticles.snowSeeds, CONFIG.seed)
  : null;

// 首次布局：粒子字块 / DOM 真字 / 积雪画布 三者对齐（resize、画质切换都会重算）
layoutTitle(V0.w, V0.h);

// 只在按住拖拽时旋转；鼠标单纯移动不再带动镜头（原先的视差会让人感觉画面在抖）
window.addEventListener('pointermove', (e) => {
  if (!cam.dragging) return;

  cam.spinTarget += (e.clientX - cam.lastX) * 0.006;
  cam.tiltTarget = Math.max(-0.35, Math.min(0.35, cam.tiltTarget + (e.clientY - cam.lastY) * 0.003));
  cam.lastX = e.clientX;
  cam.lastY = e.clientY;
});

canvas.addEventListener('pointerdown', (e) => {
  cam.dragging = true;
  cam.lastX = e.clientX;
  cam.lastY = e.clientY;
  cam.downX = e.clientX;
  cam.downY = e.clientY;
  cam.downT = performance.now();
  canvas.setPointerCapture(e.pointerId);
  canvas.style.cursor = 'grabbing';
});

/* ---------------- 单击放烟花 ----------------
 * 按下同时承担"拖拽旋转"和"单击放烟花"两个动作，
 * 所以要在抬起时判断：位移小、按得短，才算单击。
 */
const clickRay = new THREE.Raycaster();
const clickNdc = new THREE.Vector2();
const clickWorld = new THREE.Vector3();

function burstAtPointer(clientX, clientY) {
  clickNdc.set(
    (clientX / viewSize().w) * 2 - 1,
    -(clientY / viewSize().h) * 2 + 1
  );
  camera.updateMatrixWorld();
  clickRay.setFromCamera(clickNdc, camera);

  // 沿射线取固定距离：屏幕投影位置必然等于点击处，距离只决定透视大小。
  // 取 16 与背景烟花所在深度接近，粒子尺寸才协调。
  clickRay.ray.at(CONFIG.fireworks.clickDistance || 16, clickWorld);
  fireworks.burst(clickWorld);
}

canvas.addEventListener('pointerup', (e) => {
  const moved = Math.hypot(e.clientX - cam.downX, e.clientY - cam.downY);
  const held = performance.now() - cam.downT;
  if (moved < 6 && held < 500) burstAtPointer(e.clientX, e.clientY);

  cam.dragging = false;
  canvas.style.cursor = 'grab';
});

canvas.addEventListener('pointercancel', () => {
  cam.dragging = false;
  canvas.style.cursor = 'grab';
});

function updateCamera(dt) {
  if (cam.autoOn) cam.auto += dt * CONFIG.camera.autoSpeed;

  cam.spin = damp(cam.spin, cam.spinTarget, 6, dt);
  cam.tilt = damp(cam.tilt, cam.tiltTarget, 6, dt);

  // 竖屏时拉远，保证整棵树都在画面里
  const portrait = camera.aspect < 1;
  const fit = portrait ? 1.52 : camera.aspect < 1.4 ? 1.2 : 1;
  const dist = CONFIG.camera.distance * fit;

  // 竖版：视线抬高（targetY 上调），让整棵树往下挪，顶部腾出一条文字带
  const targetY = portrait ? 3.9 : CONFIG.camera.targetY;

  const a = cam.auto + cam.spin;
  const y = CONFIG.camera.height + cam.tilt * 4.2;

  camera.position.set(Math.sin(a) * dist, Math.max(1.2, y), Math.cos(a) * dist);
  camera.lookAt(0, targetY, 0);
}

/* ==================== 配色控制 ==================== */
let colorLock = { r: 33 / 255, g: 186 / 255, b: 61 / 255 }; // 默认 RGB(33,186,61)

function currentColor() {
  return colorLock;
}

/* ==================== 控制面板 ==================== */
let bloomStrength = CONFIG.render.bloom.strength;

// 全色域调色板：点击色块弹出系统取色器，选任意颜色
const paletteSwatch = document.getElementById('palette-swatch');
const palettePicker = document.getElementById('palette-picker');

// 手机端的色相滑块：只调色相，饱和度/明度跟随当前色
const hueInput = document.getElementById('opt-hue');

function syncHueSlider() {
  if (!hueInput) return;
  const hsl = { h: 0, s: 0, l: 0 };
  new THREE.Color(colorLock.r, colorLock.g, colorLock.b).getHSL(hsl);
  hueInput.value = String(Math.round(hsl.h * 360));
}

if (paletteSwatch && palettePicker) {
  // label 包裹 input，点击 label 原生触发取色器，无需手动 click
  palettePicker.addEventListener('input', (e) => {
    const hex = e.target.value;
    colorLock = {
      r: parseInt(hex.slice(1, 3), 16) / 255,
      g: parseInt(hex.slice(3, 5), 16) / 255,
      b: parseInt(hex.slice(5, 7), 16) / 255,
    };
    paletteSwatch.style.setProperty('--c', hex);
    syncHueSlider();
  });
}

if (hueInput) {
  hueInput.addEventListener('input', () => {
    const hsl = { h: 0, s: 0, l: 0 };
    new THREE.Color(colorLock.r, colorLock.g, colorLock.b).getHSL(hsl);
    const c = new THREE.Color().setHSL(
      parseFloat(hueInput.value) / 360,
      Math.max(0.38, hsl.s),      // 灰色系时给一点饱和度，否则滑到任何位置都不变色
      hsl.l
    );
    colorLock = { r: c.r, g: c.g, b: c.b };
    const hex = '#' + c.getHexString();
    if (palettePicker) palettePicker.value = hex;
    if (paletteSwatch) paletteSwatch.style.setProperty('--c', hex);
  });
  syncHueSlider();
}

/* ---------- 手机端：滑块点按钮才弹出 ---------- */
const panelEl = document.getElementById('panel');
const btnBloom = document.getElementById('btn-bloom');

function closePops() {
  if (!panelEl) return;
  panelEl.classList.remove('pop-color', 'pop-bloom');
  if (btnBloom) btnBloom.classList.remove('active');
}

function togglePop(name, btn) {
  if (!panelEl) return;
  const willOpen = !panelEl.classList.contains(name);
  closePops();
  if (willOpen) {
    panelEl.classList.add(name);
    if (btn) btn.classList.add('active');
  }
}

if (btnBloom) {
  btnBloom.addEventListener('click', (e) => {
    e.stopPropagation();
    togglePop('pop-bloom', btnBloom);
  });
}

// 手机上点色块：展开色相滑块，而不是弹系统取色器
if (paletteSwatch) {
  paletteSwatch.addEventListener('click', (e) => {
    if (window.innerWidth > 700) return;   // 桌面照旧弹取色器
    e.preventDefault();
    togglePop('pop-color', null);
  });
}

// 点面板以外的任意处收起滑块
document.addEventListener('pointerdown', (e) => {
  if (panelEl && !panelEl.contains(e.target)) closePops();
});

const rotateBtn = document.getElementById('opt-rotate');
if (rotateBtn) {
  rotateBtn.addEventListener('click', () => {
    cam.autoOn = !cam.autoOn;
    rotateBtn.classList.toggle('active', cam.autoOn);
  });
}

const bloomInput = document.getElementById('opt-bloom');
if (bloomInput) {
  bloomInput.addEventListener('input', () => {
    bloomStrength = parseFloat(bloomInput.value);
    postfx.setBloom({ strength: bloomStrength });
  });
}

// 恢复默认：配色 / 自转 / 辉光 回到初始状态
const resetBtn = document.getElementById('opt-reset');
if (resetBtn) {
  resetBtn.addEventListener('click', () => {
    // ① 配色回到默认绿 RGB(33,186,61)
    const hex = '#21ba3d';
    colorLock = { r: 33 / 255, g: 186 / 255, b: 61 / 255 };
    if (palettePicker) palettePicker.value = hex;
    if (paletteSwatch) {
      paletteSwatch.style.setProperty('--c', hex);
      paletteSwatch.classList.add('active');
    }
    syncHueSlider();

    // ② 自转打开
    cam.autoOn = true;
    if (rotateBtn) rotateBtn.classList.add('active');

    // ③ 辉光回到初始值
    bloomStrength = CONFIG.render.bloom.strength;
    if (bloomInput) bloomInput.value = String(bloomStrength);
    postfx.setBloom({ strength: bloomStrength });
  });
}

/* ==================== 主循环 ==================== */
let lastMs = 0;
let fpsAcc = 0;
let fpsCount = 0;
let domFadeLast = -1;        // DOM 献词当前透明度（避免每帧写样式）

/* ---------- 画质自适应 ----------
 * 掉帧时**不再一刀砍到 dpr=1**（那会让整屏和献词明显发糊），
 * 只降一档到 75%，且像素比有 1.5 的下限；帧率回升会自动还原。 */
const QUALITY_SCALES = [1, 0.75];
let qualityIdx = 0;
let recoverStreak = 0;

function baseDpr() {
  return Math.min(window.devicePixelRatio || 1, CONFIG.render.maxPixelRatio);
}

function currentDpr() {
  const base = baseDpr();
  return Math.min(base, Math.max(1.5, base * QUALITY_SCALES[qualityIdx]));
}

/** 重算献词相关布局：粒子块、DOM 真实文字、字顶积雪画布三者的坐标必须一致 */
function layoutTitle(w, h) {
  const layout = titleParticles.setLayout(w, h, renderer.getPixelRatio());
  if (!layout) return layout;
  if (titleEl) {
    titleEl.style.left = layout.leftPct.toFixed(3) + '%';
    titleEl.style.top = layout.topPct.toFixed(3) + '%';
    titleEl.style.setProperty('--k', layout.k.toFixed(4));   // 无单位：CSS 里 calc(Npx * var(--k))

    // 量出每行真字在屏幕上的实际 left / 宽度。
    // 手机浏览器命中的字体族不一定相同（Georgia、宋体有的机型没有），
    // 同一串字的实际宽度会差几个百分点 —— 积雪层按这个实测值换算横坐标，
    // 就不会出现"越往右雪和字错得越多"的位移。
    if (layout.rows) {
      for (const row of layout.rows) {
        const el = row.f === 96 ? titleEl.querySelector('h1')
                 : row.f === 44 ? titleEl.querySelector('.dedication')
                 : titleEl.querySelector('.credit');
        if (!el) continue;
        const r = el.getBoundingClientRect();
        row.left = r.left;
        row.width = r.width;
      }
    }
  }
  if (snowCover) snowCover.setLayout(w, h, window.devicePixelRatio || 1, layout);
  return layout;
}

function applyQuality() {
  const v = viewSize();
  renderer.setPixelRatio(currentDpr());
  renderer.setSize(v.w, v.h, false);
  postfx.setSize(v.w, v.h);
  updatePixelScale();
  layoutTitle(v.w, v.h);
}

/* ==================== 开场动画时钟 ====================
 * 解锁前冻结在 0：树不生长、星星不升空、装饰不出现，
 * 只保留星空/飘雪/烟花这些氛围动画。解锁后才从 0 开始走。 */
let introStart = -1;   // -1 = 冻结在起点
function startIntro() {
  if (introStart < 0) introStart = performance.now() * 0.001;
}
if (window.__xmasStarted) {
  startIntro();
} else {
  window.addEventListener('xmas:start', startIntro);
}

function frame(ms) {
  watchViewport();          // 尺寸/像素比一变（手机工具栏收展）立刻重排，避免积雪错位

  const tEnv = ms * 0.001;
  const tIntro = introStart < 0 ? 0 : Math.max(0, tEnv - introStart);
  let dt = lastMs ? (ms - lastMs) * 0.001 : 0.016;
  if (dt > 0.05) dt = 0.05;
  lastMs = ms;

  updateCamera(dt);

  tree.update(tIntro, currentColor());
  // 星星随螺旋光带螺旋上升到树顶（4 圈，减慢）
  const sk = Math.min(1, Math.max(0, (tIntro - 0.15) / 5.5));
  const se = sk * sk * (3 - 2 * sk);
  const sAngle = se * STAR_TURNS * Math.PI * 2;
  const sR = STAR_R * Math.pow(1 - se, 0.92) * 0.9;
  const sY = STAR_Y_START + (STAR_Y_END - STAR_Y_START) * se;
  star.group.position.set(
    Math.cos(sAngle) * sR,
    sY,
    Math.sin(sAngle) * sR
  );

  // 到顶后：绕垂直轴匀速缓慢自转（纯时间驱动，不随视角/拖动改变）
  const spinT = tIntro - STAR_SPIN_DELAY;
  if (spinT <= 0) {
    star.update(tEnv, camera);           // 上升途中：billboard 朝向相机
  } else {
    if (starYawBase === null) {
      starYawBase = Math.atan2(camera.position.x, camera.position.z);
    }
    star.group.rotation.set(0, starYawBase + spinT * STAR_SPIN_SPEED, 0);
    star.update(tEnv, null);             // 到顶后：纯自转，不再 billboard
  }
  garland.update(tIntro, se);   // 光带绕树，星星扫过时点亮（se = 上升进度）

  // 献词粒子字：星星到顶后开始，粒子从星星处汇聚成字；
  // 汇聚完成后粒子淡出、真正的文字淡入（同一个位置，交叉过渡）
  const titleP = Math.min(1, Math.max(0, (tIntro - TITLE_START) / TITLE_DUR));
  const textFade = 1 - Math.min(1, Math.max(0, (tIntro - TEXT_FADE_START) / TEXT_FADE_DUR));
  titleParticles.update(tEnv, titleP, textFade);

  // DOM 真字：按同一套布局定位，汇聚完成前淡入；字顶积雪随时间增厚
  if (titleEl) {
    const f = Math.min(1, Math.max(0, (tIntro - DOM_FADE_START) / DOM_FADE_DUR));
    if (Math.abs(f - domFadeLast) > 0.004) {
      domFadeLast = f;
      titleEl.style.opacity = f.toFixed(3);
    }
  }

  // 字顶积雪：从无到有线性长厚（不做缓动 —— 缓动会在中段忽然「一片冒出来」）
  if (snowCover) {
    const sg = Math.min(1, Math.max(0, (tIntro - SNOW_START) / SNOW_DUR));
    snowCover.update(sg);
  }
  balls.update(tIntro, camera);
  snowflakes.update(tIntro);
  groundRings.update(tEnv);
  snow.update(tEnv);
  snowpack.update(tEnv);
  sky.update(tEnv);
  fireworks.update(tEnv);

  postfx.render();

  // 献词 HUD：在 bloom 之后叠加，不参与辉光，颜色亮度可完全按设计来
  renderer.autoClear = false;
  renderer.render(hudScene, camera);
  renderer.autoClear = true;

  // ---------- 画质自适应：掉帧只降一档（75%），回升自动还原 ----------
  fpsAcc += 1 / Math.max(dt, 0.001);
  fpsCount++;
  if (fpsCount >= 120) {
    const avg = fpsAcc / fpsCount;
    fpsAcc = 0;
    fpsCount = 0;

    if (avg < 40 && qualityIdx < QUALITY_SCALES.length - 1) {
      qualityIdx++;
      recoverStreak = 0;
      applyQuality();
    } else if (avg > 55 && qualityIdx > 0) {
      // 连续 3 次统计窗口都回升才加质量，避免来回抖
      recoverStreak++;
      if (recoverStreak >= 3) {
        qualityIdx--;
        recoverStreak = 0;
        applyQuality();
      }
    } else {
      recoverStreak = 0;
    }
  }
}

renderer.setAnimationLoop(frame);

/* ==================== 尺寸自适应 ==================== */
function onResize() {
  const { w, h } = viewSize();
  vwLast = w;
  vhLast = h;
  dprLast = window.devicePixelRatio || 1;
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  // 尺寸变了就重建 buffer 已经够贵了，像素比没变就别再 setPixelRatio（会二次重建）
  const dpr = currentDpr();
  if (renderer.getPixelRatio() !== dpr) renderer.setPixelRatio(dpr);
  renderer.setSize(w, h, false);
  postfx.setSize(w, h);
  updatePixelScale();
  layoutTitle(w, h);
}
window.addEventListener('resize', onResize);
window.addEventListener('orientationchange', onResize);

/* 手机的地址栏 / 工具栏显隐有时不会派发 resize（或者延迟很久），
 * 但包含块尺寸已经变了 —— 那样粒子、DOM 字、积雪层就各自错开。
 * 每帧比一次尺寸，变了立刻重排，成本只是两次属性读取。 */
let vwLast = 0, vhLast = 0, dprLast = 0;
function watchViewport() {
  const { w, h } = viewSize();
  const dpr = window.devicePixelRatio || 1;
  if (w === vwLast && h === vhLast && dpr === dprLast) return;
  onResize();
}

/* ==================== 收尾 ==================== */
canvas.style.cursor = 'grab';

requestAnimationFrame(() => {
  requestAnimationFrame(() => {
    document.getElementById('loader').classList.add('hide');
    // 献词改由粒子汇聚呈现（#title 仅保留作文本备份，不再显示）
    const hint = document.getElementById('hint');
    if (hint) {
      hint.classList.add('show');
      setTimeout(() => hint.classList.add('gone'), 5200);
    }
    window.__ready = true;
  });
});

window.__dbg = {
  scene, camera, renderer, postfx, cam, THREE, tree, fireworks,
  hudScene, titleParticles,
  // 画质档位调试：setQuality(0|1)，getQuality() 看当前像素比
  setQuality(i) {
    qualityIdx = Math.max(0, Math.min(QUALITY_SCALES.length - 1, i));
    applyQuality();
    return currentDpr();
  },
  getQuality() {
    return { idx: qualityIdx, dpr: +currentDpr().toFixed(2), base: baseDpr() };
  },
};
