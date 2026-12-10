import * as THREE from 'three';
import { Rng, TAU } from '../util.js';

/**
 * 地面积雪。
 *
 * 一层白色半透明圆盘铺在地面（真正的"雪地"），
 * 再加一圈白色粒子雪堆集中在树脚下（树脚厚、向外薄），
 * 让树看起来是"立在雪地上"，而不是悬空。
 */

const vertexShader = /* glsl */ `
attribute float aSize;
attribute float aSeed;

uniform float uTime;
uniform float uPixelScale;

varying float vAlpha;

void main() {
  vec3 p = position;

  // 极轻微起伏，像雪面微光
  p.y += sin(uTime * 0.5 + aSeed * 20.0) * 0.006;

  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * mv;

  gl_PointSize = max(1.0, aSize * uPixelScale / -mv.z);

  vAlpha = 0.65 + 0.15 * sin(uTime * 0.7 + aSeed * 31.0);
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
  float a = 1.0 - smoothstep(0.0, 1.0, d);
  a *= a;

  gl_FragColor = vec4(vec3(0.90, 0.94, 0.99) * (1.0 + a * 0.35), a * vAlpha * 0.6);
}
`;

export function createSnowpack(seed, density = 1) {
  const rng = new Rng(seed ^ 0x5c11);
  const group = new THREE.Group();

  /* ---------- 雪堆粒子：树脚下密、向外疏 ---------- */
  const pos = [];
  const sizes = [];
  const seeds = [];

  const count = Math.round(5000 * density);
  const maxR = 6.0;

  for (let i = 0; i < count; i++) {
    const ang = rng.f() * TAU;
    const r = Math.pow(rng.f(), 0.55) * maxR;
    const x = Math.cos(ang) * r;
    const z = Math.sin(ang) * r;

    const edge = 1.0 - r / maxR;
    const y = 0.02 + edge * 0.08 + rng.range(0, 0.03);

    pos.push(x, y, z);
    sizes.push(rng.range(0.03, 0.06) * (0.55 + 0.45 * edge));
    seeds.push(rng.f());
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('aSize', new THREE.Float32BufferAttribute(sizes, 1));
  geo.setAttribute('aSeed', new THREE.Float32BufferAttribute(seeds, 1));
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
    blending: THREE.NormalBlending,
  });

  const points = new THREE.Points(geo, material);
  points.frustumCulled = false;
  points.position.y = 0.0;
  group.add(points);

  return {
    group,
    uniforms,
    setPixelScale(v) {
      uniforms.uPixelScale.value = v;
    },
    update(t) {
      uniforms.uTime.value = t;
    },
  };
}
