import * as THREE from 'three';
import { Rng, TAU } from '../util.js';

/**
 * 地面粒子光环。
 *
 * 几层同心圆环 + 外围散落星尘，
 * 内圈密、外圈疏，整体缓慢自转。
 * 这是让树"站得住"的关键：没有地面光晕，树会像浮在空中。
 */

const vertexShader = /* glsl */ `
attribute float aSize;
attribute float aSeed;
attribute float aRing;

uniform float uTime;
uniform float uPixelScale;

varying vec3 vColor;
varying float vAlpha;

void main() {
  vec3 p = position;

  // 环自身的缓慢公转：内圈稍快，外圈稍慢，产生"错动"感
  float spin = uTime * (0.085 - aRing * 0.012);
  float c = cos(spin);
  float s = sin(spin);
  p.xz = mat2(c, -s, s, c) * p.xz;

  // 轻微上下浮动，像星尘
  p.y += sin(uTime * 0.9 + aSeed * 30.0) * 0.012;

  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * mv;

  gl_PointSize = max(1.0, aSize * uPixelScale / -mv.z);

  // 冷白偏蓝，越靠内环越亮
  float inner = 1.0 - aRing * 0.16;
  vColor = mix(vec3(0.42, 0.64, 1.0), vec3(0.86, 0.94, 1.0), aSeed * 0.55) * inner;

  // 呼吸闪烁
  vAlpha = (0.55 + 0.45 * sin(uTime * 1.3 + aSeed * 45.0)) * (0.52 + 0.44 * inner);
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

  float d = sqrt(d2) * 2.0;
  float a = 1.0 - smoothstep(0.0, 1.0, d);
  a *= a;

  gl_FragColor = vec4(vColor * (1.0 + a * 0.9), a * vAlpha);
}
`;

export function createGroundRings(seed, cfg, density = 1) {
  const rng = new Rng(seed ^ 0x2f81);
  const pos = [];
  const sizes = [];
  const seeds = [];
  const rings = [];

  const ringCount = cfg.rings || 5;

  for (let r = 0; r < ringCount; r++) {
    // 最外环收到 5.74：相机在 9.6 距离、水平半视角只有 31.4°，
    // atan(6.03/9.6)=32.1° 会超出画面，环的两端被切掉看起来就不圆了。
    const baseR = 2.30 + r * 0.86;
    const count = Math.round((1500 - r * 240) * density);

    for (let i = 0; i < count; i++) {
      // 角度必须"准均匀"，不能用纯随机。
      // 纯随机（泊松）在圆周上必然形成团簇与空隙，视觉上就是环有的地方粗、
      // 有的地方细，怎么调都"不圆"。均匀分布 + 微小抖动才是均匀的光环。
      const ang = ((i + rng.range(-0.45, 0.45)) / count) * TAU;
      // ⚠️ 这里绝不能叠加 sin(ang * k) 这类周向谐波：
      // 半径上任何一个 k 次谐波，都会让环在视觉上变成 k 边形。
      // 之前写的是 sin(ang*7)*0.06，结果五圈全是七边形（谐波分析实测 k=7 最强）。
      // 环的不规则感应当只来自随机抖动，不能来自三角函数。
      const rJit = baseR + rng.range(-0.20, 0.20);
      const x = Math.cos(ang) * rJit;
      const z = Math.sin(ang) * rJit;
      const y = 0.03 + rng.range(-0.02, 0.08);

      pos.push(x, y, z);
      // 越靠外圈粒子越小、越淡
      sizes.push(rng.range(0.010, 0.026) * (1 - r * 0.09));
      seeds.push(rng.f());
      rings.push(r / ringCount);
    }
  }

  // 外围散落星尘，让光环边缘不至于太"整齐"
  const dustCount = Math.round(700 * density);
  for (let i = 0; i < dustCount; i++) {
    const ang = rng.f() * TAU;
    const r = 2.2 + Math.pow(rng.f(), 0.7) * 3.4;
    pos.push(
      Math.cos(ang) * r,
      0.02 + rng.range(0, 0.12),
      Math.sin(ang) * r
    );
    sizes.push(rng.range(0.004, 0.012));
    seeds.push(rng.f());
    rings.push(1.0);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('aSize', new THREE.Float32BufferAttribute(sizes, 1));
  geo.setAttribute('aSeed', new THREE.Float32BufferAttribute(seeds, 1));
  geo.setAttribute('aRing', new THREE.Float32BufferAttribute(rings, 1));
  geo.computeBoundingSphere();

  const uniforms = {
    uTime: { value: 0 },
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

  const points = new THREE.Points(geo, material);
  points.frustumCulled = false;
  points.position.y = 0.0;

  return {
    points,
    uniforms,
    setPixelScale(v) {
      uniforms.uPixelScale.value = v;
    },
    update(t) {
      uniforms.uTime.value = t;
    },
  };
}
