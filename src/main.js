import * as THREE from 'three';
import { CONFIG } from './config.js';
import { damp } from './util.js';
import { createNeedles } from './tree/needles.js';
import { createStar } from './tree/star.js';
import { createGarland, createSnowflakes } from './tree/decorations.js';
import { createBalls } from './tree/balls.js';
import { createGroundRings } from './env/ground.js';
import { createSnow } from './env/snow.js';
import { createFireworks } from './env/fireworks.js';
import { createPostFX } from './postfx.js';

/* ==================== 渲染器 ==================== */
const canvas = document.getElementById('scene');

const renderer = new THREE.WebGLRenderer({
  canvas,
  antialias: true,
  powerPreference: 'high-performance',
  stencil: false,
});
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, CONFIG.render.maxPixelRatio));
renderer.setSize(window.innerWidth, window.innerHeight, false);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.NoToneMapping;
renderer.setClearColor(0x000000, 1);

/* ==================== 场景与相机 ==================== */
const scene = new THREE.Scene();

const camera = new THREE.PerspectiveCamera(
  CONFIG.camera.fov,
  window.innerWidth / window.innerHeight,
  CONFIG.camera.near,
  CONFIG.camera.far
);

/* ==================== 树身 ==================== */
const tree = createNeedles(CONFIG.seed, CONFIG.tree, CONFIG.tree.needleDensity);
tree.points.renderOrder = -50;
scene.add(tree.points);

/* ==================== 装饰 ==================== */
const star = createStar(CONFIG.seed, 0.46 * 0.85);   // 体积缩小 15%
const STAR_Y_START = 0.30;                       // 起始：贴地面
const STAR_Y_END = CONFIG.tree.height + 0.16;    // 终点：树顶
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

/* ==================== 地面光环与飘雪 ==================== */
const groundRings = createGroundRings(CONFIG.seed, CONFIG.ground, 1.2);   // 粒子密度 +20%
groundRings.points.renderOrder = -20;
scene.add(groundRings.points);

const snow = createSnow(CONFIG.seed, CONFIG.snowfall, 1);
scene.add(snow.points);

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
    (clientX / window.innerWidth) * 2 - 1,
    -(clientY / window.innerHeight) * 2 + 1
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

/* ==================== 色相控制 ==================== */
let hueLock = 0.335; // 默认固定圣诞绿；置 null 才会自动循环（PALETTES 在其后定义，所以这里写字面值）

function currentHue(t) {
  if (hueLock !== null) return hueLock;
  return 0.315 + (t / CONFIG.render.huePeriod) % 1;
}

/* ==================== 控制面板 ==================== */
const PALETTES = {
  festive: 0.335,   // 固定圣诞绿（约 121°），不再自动变色
  ice: 0.545,
  gold: 0.105,
  rose: 0.925,
};

let bloomStrength = CONFIG.render.bloom.strength;

document.querySelectorAll('#panel .sw').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('#panel .sw').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    const key = btn.dataset.palette;
    hueLock = PALETTES[key];
  });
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

/* ==================== 主循环 ==================== */
let lastMs = 0;
let fpsAcc = 0;
let fpsCount = 0;
let degraded = false;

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
  const tEnv = ms * 0.001;
  const tIntro = introStart < 0 ? 0 : Math.max(0, tEnv - introStart);
  let dt = lastMs ? (ms - lastMs) * 0.001 : 0.016;
  if (dt > 0.05) dt = 0.05;
  lastMs = ms;

  updateCamera(dt);

  tree.update(tIntro, currentHue(tIntro));
  // 星星从地面升到树顶，全程"带路"
  const sk = Math.min(1, Math.max(0, (tIntro - 0.15) / 3.7));
  const se = sk * sk * (3 - 2 * sk);
  star.group.position.y = STAR_Y_START + (STAR_Y_END - STAR_Y_START) * se;

  star.update(tEnv, camera);
  garland.update(tIntro);
  balls.update(tIntro, camera);
  snowflakes.update(tIntro);
  groundRings.update(tEnv);
  snow.update(tEnv);
  fireworks.update(tEnv);

  postfx.render();

  // ---------- 性能兜底：持续掉帧就把设备像素比降到 1 ----------
  if (!degraded) {
    fpsAcc += 1 / Math.max(dt, 0.001);
    fpsCount++;
    if (fpsCount >= 120) {
      const avg = fpsAcc / fpsCount;
      fpsAcc = 0;
      fpsCount = 0;
      if (avg < 38 && renderer.getPixelRatio() > 1) {
        renderer.setPixelRatio(1);
        postfx.setSize(window.innerWidth, window.innerHeight);
        updatePixelScale();
        degraded = true;
      }
    }
  }
}

renderer.setAnimationLoop(frame);

/* ==================== 尺寸自适应 ==================== */
function onResize() {
  const w = window.innerWidth;
  const h = window.innerHeight;
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  renderer.setPixelRatio(
    Math.min(window.devicePixelRatio || 1, degraded ? 1 : CONFIG.render.maxPixelRatio)
  );
  renderer.setSize(w, h, false);
  postfx.setSize(w, h);
  updatePixelScale();
}
window.addEventListener('resize', onResize);

/* ==================== 收尾 ==================== */
canvas.style.cursor = 'grab';

requestAnimationFrame(() => {
  requestAnimationFrame(() => {
    document.getElementById('loader').classList.add('hide');
    if (titleEl) titleEl.classList.add('show');
    const hint = document.getElementById('hint');
    if (hint) {
      hint.classList.add('show');
      setTimeout(() => hint.classList.add('gone'), 5200);
    }
    window.__ready = true;
  });
});

window.__dbg = { scene, camera, renderer, postfx, cam, THREE, tree, fireworks };
