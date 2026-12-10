import * as THREE from 'three';
import { Rng, TAU } from '../util.js';

/**
 * 背景烟花。
 *
 * 做法：预生成 N 组烟花（每组 M 颗粒子），全部交给 GPU。
 * 每颗粒子只知道自己的：发射点、爆点、方向、速度、颜色、相位。
 * 位置完全由着色器按 uTime 推算，所以 CPU 每帧只更新一个 uniform。
 *
 * 时间轴（每组循环，周期 uPeriod）：
 *   0 ~ uBurst        直接在爆点炸开：向外扩散 + 重力下坠 + 淡出
 *   其余              隐藏
 *
 * 拖尾：每颗"火种"复制 (tailCount + 1) 份，副本的时间轴整体往前推
 * aTail * uTailDt —— 于是每个副本画的是这颗火种"前几帧"的位置，
 * 连起来就是一条短拖尾。副本越靠后越暗、越小。
 *
 * 各组相位随机错开，视觉上就是"随机在背景炸开"。
 */

const vertexShader = /* glsl */ `
attribute vec3 aBurst;
attribute vec3 aDir;
attribute vec3 aColor;
attribute float aTime;
attribute float aSpeed;
attribute float aSize;
attribute float aTail;
attribute float aOneShot;

uniform float uTime;
uniform float uPeriod;
uniform float uBurst;
uniform float uTailDt;
uniform float uPixelScale;

varying vec3 vColor;
varying float vAlpha;

void main() {
  // 拖尾的实现：把时间轴整体往前推 aTail * uTailDt。
  // aTail = 0 是头部，1..N 是依次更早的副本 —— 每个副本画的是
  // 同一颗火种"过去某个时刻"的位置，串起来就是拖尾。
  float lt;
  vec3 base = aBurst;

  if (aOneShot > 0.5) {
    // ---------- 点击烟花：只炸一次，不循环 ----------
    lt = uTime - aTime - aTail * uTailDt;
  } else {
    // ---------- 背景烟花：按周期循环 ----------
    lt = mod(uTime - aTime, uPeriod) - aTail * uTailDt;

    // 每轮循环给爆点一点位移，否则烟花永远在同一个位置重复。
    float cyc = floor(max(uTime - aTime, 0.0) / uPeriod);
    base += vec3(
      sin(cyc * 2.399 + aTime * 7.1) * 1.9,
      cos(cyc * 1.877 + aTime * 3.7) * 1.0,
      sin(cyc * 3.113 + aTime * 5.3) * 1.6
    );
  }

  vec3 p = base;
  float alpha = 0.0;

  if (lt >= 0.0 && lt < uBurst) {
    // ---------- 直接炸开：先快后慢 + 重力下坠 ----------
    float k = lt / uBurst;
    float dist = aSpeed * (1.0 - exp(-3.2 * k));
    p = base + aDir * dist;
    p.y -= 1.7 * k * k;

    alpha = 1.0 - k;
    alpha *= alpha;
    alpha *= smoothstep(0.0, 0.06, k);

    // 尾巴越靠后越暗，末端自然消失，不会拖成一条硬边
    alpha *= max(0.0, 1.0 - aTail * 0.025);
  }

  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * mv;

  // 拖尾副本略小，形成"头大尾细"的收束感（尾部别收太狠，避免虚线）
  gl_PointSize = max(1.0, aSize * (1.0 - aTail * 0.012) * uPixelScale / -mv.z);

  vColor = aColor;
  vAlpha = alpha;
}
`;

const fragmentShader = /* glsl */ `
precision highp float;

varying vec3 vColor;
varying float vAlpha;

void main() {
  vec2 uv = gl_PointCoord - 0.5;
  float d2 = dot(uv, uv);
  if (d2 > 0.25) discard;

  // 软圆点：靠 tailDt 加密让相邻点重叠，自然连成连续的拖尾
  float d = sqrt(d2) * 2.0;
  float a = 1.0 - smoothstep(0.0, 1.0, d);
  a *= a;

  gl_FragColor = vec4(vColor * (1.0 + a * 1.15), a * vAlpha);
}
`;

export function createFireworks(seed, cfg, density = 1) {
  const rng = new Rng(seed ^ 0x3f2a);

  const groups = Math.max(1, Math.round((cfg.groups || 6) * density));
  const per = Math.max(20, Math.round((cfg.perGroup || 140) * density));

  // 拖尾：每颗火种额外复制 tailCount 份
  const tailCount = Math.max(0, Math.round(cfg.tailCount || 0));
  const copies = tailCount + 1;

  // 循环烟花池（背景自动炸）
  const totalLoop = groups * per * copies;

  // 点击烟花池：固定槽位循环复用，每次点击占用一个槽位
  const clickSlots = Math.max(1, Math.round(cfg.clickSlots || 8));
  const clickPer = Math.max(20, Math.round(cfg.clickPer || 70));
  const clickStride = clickPer * copies;
  const totalClick = clickSlots * clickStride;

  const total = totalLoop + totalClick;

  const posAttr = new Float32Array(total * 3);
  const burst = new Float32Array(total * 3);
  const dir = new Float32Array(total * 3);
  const colors = new Float32Array(total * 3);
  const times = new Float32Array(total);
  const speeds = new Float32Array(total);
  const sizes = new Float32Array(total);
  const tails = new Float32Array(total);
  const oneshot = new Float32Array(total);

  const palette = [0xffcc66, 0xff5f5f, 0x66ccff, 0x8fffaa, 0xff8fd0, 0xf2f6ff];

  // 临时缓冲：先按"每颗火种"算好参数，再复制成 copies 份写入
  const tmp = new THREE.Color();

  let idx = 0;
  for (let g = 0; g < groups; g++) {
    // 爆点：树的后方（z 为负），横向散开。
    // 相机在 9.6 距离、垂直半视角只有 21°，画面上沿对应的高度才 7.7 左右，
    // 所以爆点高度必须控制在这个范围附近才不会跑出画面。
    const bx = rng.range(-5.5, 5.5);
    const bz = rng.range(-16.0, -7.0);
    const by = rng.range(4.5, 8.5);

    const t0 = rng.f() * cfg.period;

    tmp.setHex(palette[Math.floor(rng.f() * palette.length)]);

    for (let i = 0; i < per; i++) {
      // 球面均匀方向
      const u = rng.f() * 2.0 - 1.0;
      const th = rng.f() * TAU;
      const rr = Math.sqrt(Math.max(0, 1.0 - u * u));

      const dx = Math.cos(th) * rr;
      const dy = u;
      const dz = Math.sin(th) * rr;

      // 颜色略作明暗抖动，爆开时更有层次
      const shade = 0.72 + 0.28 * rng.f();
      const cr = tmp.r * shade;
      const cg = tmp.g * shade;
      const cb = tmp.b * shade;

      const speed = rng.range(1.4, 3.4);
      const size = rng.range(0.06, 0.10);
      const phase = t0;

      // 同一颗火种复制 copies 份，aTail 决定它在拖尾里的位置
      for (let tl = 0; tl < copies; tl++) {
        burst[idx * 3 + 0] = bx;
        burst[idx * 3 + 1] = by;
        burst[idx * 3 + 2] = bz;

        // position 用爆点，仅为了让包围球算对
        posAttr[idx * 3 + 0] = bx;
        posAttr[idx * 3 + 1] = by;
        posAttr[idx * 3 + 2] = bz;

        dir[idx * 3 + 0] = dx;
        dir[idx * 3 + 1] = dy;
        dir[idx * 3 + 2] = dz;

        colors[idx * 3 + 0] = cr;
        colors[idx * 3 + 1] = cg;
        colors[idx * 3 + 2] = cb;

        times[idx] = phase;
        speeds[idx] = speed;
        sizes[idx] = size;
        tails[idx] = tl;

        idx++;
      }
    }
  }

  // ---------- 点击烟花池：初始不可见（aTime 取极小值，lt 远大于 uBurst） ----------
  for (let s2 = 0; s2 < clickSlots; s2++) {
    for (let i = 0; i < clickStride; i++) {
      times[idx] = -1e6;
      oneshot[idx] = 1.0;
      tails[idx] = i % copies;
      sizes[idx] = 0.045;
      speeds[idx] = 2.0;
      idx++;
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(posAttr, 3));
  geometry.setAttribute('aBurst', new THREE.Float32BufferAttribute(burst, 3));
  geometry.setAttribute('aDir', new THREE.Float32BufferAttribute(dir, 3));
  geometry.setAttribute('aColor', new THREE.Float32BufferAttribute(colors, 3));
  geometry.setAttribute('aTime', new THREE.Float32BufferAttribute(times, 1));
  geometry.setAttribute('aSpeed', new THREE.Float32BufferAttribute(speeds, 1));
  geometry.setAttribute('aSize', new THREE.Float32BufferAttribute(sizes, 1));
  geometry.setAttribute('aTail', new THREE.Float32BufferAttribute(tails, 1));
  geometry.setAttribute('aOneShot', new THREE.Float32BufferAttribute(oneshot, 1));
  geometry.computeBoundingSphere();

  const uniforms = {
    uTime: { value: 0 },
    uPeriod: { value: cfg.period },
    uBurst: { value: cfg.burstTime },
    uTailDt: { value: cfg.tailDt || 0.06 },
    uPixelScale: { value: 1000 },
  };

  const material = new THREE.ShaderMaterial({
    uniforms,
    vertexShader,
    fragmentShader,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });

  const points = new THREE.Points(geometry, material);
  points.frustumCulled = false;

  /* ---------------- 点击烟花 ----------------
   * 池化：clickSlots 个槽位循环复用，每次点击占一个。
   * 只重写该槽位那一段顶点数据，并用 updateRange 精确上传 ——
   * 否则每点一次就要把 8 万颗粒子全量重传到 GPU。
   */
  const attrs = geometry.attributes;
  const slotColor = new THREE.Color();
  let clickCursor = 0;

  function markRange(name, start, count, itemSize) {
    const a = attrs[name];
    const off = start * itemSize;
    const len = count * itemSize;
    if (typeof a.clearUpdateRanges === 'function') {
      a.clearUpdateRanges();
      a.addUpdateRange(off, len);
    } else {
      a.updateRange.offset = off;
      a.updateRange.count = len;
    }
    a.needsUpdate = true;
  }

  /**
   * 在世界坐标 worldPos 处炸开一朵随机颜色的烟花。
   * 颜色按 HSL 取色相，保证饱和度和亮度一致，不会出现发灰或刺眼的色。
   * 注意：不能用 burst 当函数名 —— 上面那个 Float32Array 数组已经叫 burst 了。
   */
  function spawnBurst(worldPos) {
    const slot = clickCursor % clickSlots;
    clickCursor++;

    const start = totalLoop + slot * clickStride;
    const now = uniforms.uTime.value;

    slotColor.setHex(palette[Math.floor(rng.f() * palette.length)]);

    let k = start;
    for (let i = 0; i < clickPer; i++) {
      // 球面均匀方向
      const u = rng.f() * 2.0 - 1.0;
      const th = rng.f() * TAU;
      const rr = Math.sqrt(Math.max(0, 1.0 - u * u));

      const dx = Math.cos(th) * rr;
      const dy = u;
      const dz = Math.sin(th) * rr;

      const shade = 0.72 + 0.28 * rng.f();
      const speed = rng.range(1.4, 3.4);
      const size = rng.range(0.06, 0.10);

      for (let tl = 0; tl < copies; tl++) {
        attrs.aBurst.setXYZ(k, worldPos.x, worldPos.y, worldPos.z);
        attrs.aDir.setXYZ(k, dx, dy, dz);
        attrs.aColor.setXYZ(k, slotColor.r * shade, slotColor.g * shade, slotColor.b * shade);
        attrs.aTime.setX(k, now);
        attrs.aSpeed.setX(k, speed);
        attrs.aSize.setX(k, size);
        k++;
      }
    }

    markRange('aBurst', start, clickStride, 3);
    markRange('aDir', start, clickStride, 3);
    markRange('aColor', start, clickStride, 3);
    markRange('aTime', start, clickStride, 1);
    markRange('aSpeed', start, clickStride, 1);
    markRange('aSize', start, clickStride, 1);

    return true;
  }

  return {
    points,
    uniforms,
    count: total,
    burst: spawnBurst,
    setPixelScale(v) {
      uniforms.uPixelScale.value = v;
    },
    update(t) {
      uniforms.uTime.value = t;
    },
  };
}
