import * as THREE from 'three';
import { Rng } from '../util.js';

/**
 * 飘雪。
 *
 * 不做 CPU 逐帧更新：粒子的下落用 mod 在着色器里循环，
 * 落到地面就直接回到顶部，所以无论跑多久 CPU 都是零开销。
 */

const vertexShader = /* glsl */ `
attribute float aSize;
attribute float aSeed;
attribute float aSpeed;

uniform float uTime;
uniform float uPixelScale;
uniform float uAreaY;

varying float vAlpha;

void main() {
  vec3 p = position;

  // 下落 + 循环：落到 0 以下就回到顶部
  p.y = mod(p.y - uTime * aSpeed, uAreaY);

  // 水平方向随风飘摆
  p.x += sin(uTime * 0.42 + aSeed * 6.283) * 0.75;
  p.z += cos(uTime * 0.35 + aSeed * 6.283) * 0.75;

  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * mv;

  gl_PointSize = max(1.0, aSize * uPixelScale / -mv.z);

  // 靠近顶部和底部的雪淡出，避免循环时突兀
  float hN = p.y / uAreaY;
  vAlpha = smoothstep(0.0, 0.12, hN) * (1.0 - smoothstep(0.82, 1.0, hN));
  vAlpha *= 0.5 + 0.5 * sin(uTime * 1.1 + aSeed * 40.0);
}
`;

const fragmentShader = /* glsl */ `
precision highp float;

varying float vAlpha;

void main() {
  vec2 uv = gl_PointCoord - 0.5;
  float d2 = dot(uv, uv);
  if (d2 > 0.25) discard;

  float d = sqrt(d2) * 2.0;
  float a = 1.0 - smoothstep(0.1, 1.0, d);
  a *= a;

  gl_FragColor = vec4(vec3(0.85, 0.93, 1.0) * (1.0 + a * 0.6), a * vAlpha * 0.75);
}
`;

export function createSnow(seed, cfg, density = 1) {
  const rng = new Rng(seed ^ 0x7a31);
  const count = Math.round((cfg.count || 400) * density);

  const areaXZ = cfg.area || 16;
  const areaY = 13.0;

  const pos = [];
  const sizes = [];
  const seeds = [];
  const speeds = [];

  for (let i = 0; i < count; i++) {
    pos.push(
      rng.range(-areaXZ * 0.5, areaXZ * 0.5),
      rng.range(0, areaY),
      rng.range(-areaXZ * 0.5, areaXZ * 0.5)
    );
    sizes.push(rng.range(0.012, 0.038));
    seeds.push(rng.f());
    speeds.push((cfg.fallSpeed || 0.42) * rng.range(0.55, 1.5));
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('aSize', new THREE.Float32BufferAttribute(sizes, 1));
  geo.setAttribute('aSeed', new THREE.Float32BufferAttribute(seeds, 1));
  geo.setAttribute('aSpeed', new THREE.Float32BufferAttribute(speeds, 1));
  geo.computeBoundingSphere();

  const uniforms = {
    uTime: { value: 0 },
    uPixelScale: { value: 1000 },
    uAreaY: { value: areaY },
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
