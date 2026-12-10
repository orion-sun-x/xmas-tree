import * as THREE from 'three';
import { Rng, TAU } from '../util.js';

/**
 * 装饰层：金色螺旋灯串 + 彩球 / 雪花挂饰。
 *
 * 两套东西共用同一套粒子着色器，用逐顶点颜色区分，
 * 这样整个场景的 draw call 只多两个。
 *
 * 位置一律贴树表面：r(h) = R * (1 - h)^0.92，
 * 和针叶用的是同一个半径公式，所以装饰会严丝合缝地"挂"在树上。
 */

const vertexShader = /* glsl */ `
attribute float aSize;
attribute float aSeed;
attribute float aBirth;
attribute vec3 aColor;

uniform float uTime;
uniform float uPixelScale;

varying vec3 vColor;
varying float vAlpha;

void main() {
  vec3 p = position;

  // 挂饰随树轻微摆动
  float sway = 0.006 * position.y;
  p.x += sin(uTime * 0.7 + aSeed * 6.283) * sway;
  p.z += cos(uTime * 0.6 + aSeed * 6.283) * sway;

  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * mv;

  gl_PointSize = max(1.0, aSize * uPixelScale / -mv.z);

  // 出现时间：让挂饰比树稍晚一点亮起来
  float raw = clamp((uTime - aBirth) / 0.30, 0.0, 1.0);
  float g = raw * raw * (3.0 - 2.0 * raw);

  // 闪烁
  float tw = 0.78 + 0.22 * sin(uTime * 1.9 + aSeed * 30.0);

  // 接近树尖时淡出，避免顶部糊成一团金光
  float topFade = 1.0 - 0.82 * smoothstep(2.5, 4.0, position.y);

  vColor = aColor;
  vAlpha = tw * g * topFade;
}
`;

const fragmentShader = /* glsl */ `
precision highp float;

varying vec3 vColor;
varying float vAlpha;

void main() {
  vec2 uv = gl_PointCoord - 0.5;
  vec2 d = uv * 2.0;          // -1 ~ 1
  float r = length(d);
  if (r > 1.0) discard;

  // 发光粒子：亮核 + 光晕 + 星芒（参考星光圣诞树 pass1，不做实感灯珠）
  float core = exp(-r * r * 16.0) * 0.9;
  float glow = exp(-r * r * 4.0) * 0.25 * (1.0 - smoothstep(0.7, 1.0, r));
  float ray = exp(-min(abs(d.x), abs(d.y)) * 40.0 - r * 4.0) * 0.32;
  vec3 c = mix(vColor, vec3(1.0, 0.97, 0.85), core * 0.45);
  float a = (core + glow + ray) * vAlpha;

  gl_FragColor = vec4(c * (1.0 + core * 0.6), a);
}
`;

function radiusAt(hN, R) {
  return R * Math.pow(Math.max(0, 1 - hN), 0.92);
}

function makeMaterial(uniforms) {
  return new THREE.ShaderMaterial({
    uniforms,
    vertexShader,
    fragmentShader,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
}

/* =========================================================
   黄色螺旋光带：完全照飘雪粒子的做法（小软圆点），只换成黄色，
   沿螺旋绕树 2.5 圈分布，星星扫过时点亮，粒子缓慢呼吸。
   ========================================================= */
export function createGarland(seed, treeCfg, density = 1) {
  const rng = new Rng(seed ^ 0x9e37);
  const H = treeCfg.height;
  const R = treeCfg.radius;

  const pos = [];
  const trailT = [];
  const seeds = [];
  const sizes = [];

  const turns = 2.5;
  const hStart = 0.16;
  const count = Math.round(1120 * density);

  // 按当地周长加权选高度：顶部圈短少撒，整体亮度均匀
  const pickT = () => {
    for (;;) {
      const t = rng.f();
      const hN = hStart + t * (0.96 - hStart);
      if (rng.f() < Math.pow(1 - hN, 0.92) + 0.08) return t;
    }
  };

  for (let i = 0; i < count; i++) {
    const t = pickT();
    const hN = hStart + t * (0.96 - hStart);
    const y = 0.34 + hN * (H - 0.34) * 0.94;
    const ang = t * turns * TAU + rng.range(-0.16, 0.16);
    const r = radiusAt(hN, R) * 0.965 + 0.02 + rng.range(0, 0.10);

    pos.push(
      Math.cos(ang) * r,
      y + rng.range(-0.06, 0.06),
      Math.sin(ang) * r
    );
    trailT.push(hN / 0.96);
    seeds.push(rng.f());
    sizes.push(rng.range(0.03, 0.09));     // 粒子大小 ×2
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('aTrailT', new THREE.Float32BufferAttribute(trailT, 1));
  geo.setAttribute('aSeed', new THREE.Float32BufferAttribute(seeds, 1));
  geo.setAttribute('aSize', new THREE.Float32BufferAttribute(sizes, 1));
  geo.computeBoundingSphere();

  const garlandVertexShader = /* glsl */ `
attribute float aTrailT;
attribute float aSeed;
attribute float aSize;

uniform float uTime;
uniform float uPixelScale;
uniform float uProgress;

varying float vAlpha;

void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  gl_PointSize = max(1.0, aSize * uPixelScale / -mv.z);

  // 星星扫过（进度超过本粒子高度）才点亮
  float lit = smoothstep(aTrailT - 0.02, aTrailT + 0.02, uProgress);

  // 呼吸（和飘雪同款明暗起伏）
  vAlpha = lit * (0.5 + 0.5 * sin(uTime * 1.1 + aSeed * 40.0));
}
`;

  const garlandFragmentShader = /* glsl */ `
precision highp float;

varying float vAlpha;

void main() {
  vec2 uv = gl_PointCoord - 0.5;
  float d2 = dot(uv, uv);
  if (d2 > 0.25) discard;

  // 和飘雪同款小软圆点，只是黄色
  float d = sqrt(d2) * 2.0;
  float a = 1.0 - smoothstep(0.1, 1.0, d);
  a *= a;

  gl_FragColor = vec4(vec3(1.0, 0.82, 0.40) * (1.0 + a * 0.6), a * vAlpha * 0.75);
}
`;

  const uniforms = {
    uTime: { value: 0 },
    uPixelScale: { value: 1000 },
    uProgress: { value: 0 },
  };

  const material = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: garlandVertexShader,
    fragmentShader: garlandFragmentShader,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,   // 和飘雪一致
  });

  const points = new THREE.Points(geo, material);
  points.frustumCulled = false;

  return {
    points,
    uniforms,
    setPixelScale(v) {
      uniforms.uPixelScale.value = v;
    },
    update(t, progress) {
      uniforms.uTime.value = t;
      uniforms.uProgress.value = progress;
    },
  };
}

/* =========================================================
   雪花挂饰（六角形，仍用点云——它本来就是薄片）
   彩球已经独立到 balls.js，用真实球体几何
   ========================================================= */
export function createSnowflakes(seed, treeCfg, opts) {
  const rng = new Rng(seed ^ 0x7c31);
  const H = treeCfg.height;
  const R = treeCfg.radius;
  const baseY = 0.46;

  const pos = [];
  const sizes = [];
  const seeds = [];
  const births = [];
  const colors = [];

  const flakeCount = Math.round((opts.snowflakes || 30) * (opts.density || 1));

  for (let f = 0; f < flakeCount; f++) {
    const hN = 0.06 + Math.pow(rng.f(), 1.30) * 0.88;
    const ang = rng.f() * TAU;
    const rSurf = R * 0.94 * Math.pow(Math.max(0, 1 - hN), 0.88);
    const r = rSurf * rng.range(0.88, 1.00);
    const y = baseY + hN * (H - baseY - 0.2);

    const cx = Math.cos(ang) * r;
    const cz = Math.sin(ang) * r;

    const arm = rng.range(0.042, 0.068);
    const rot = rng.f() * TAU;

    for (let a = 0; a < 6; a++) {
      const aa = rot + (a * TAU) / 6;
      for (let s = 1; s <= 3; s++) {
        const t = s / 3;
        pos.push(cx + Math.cos(aa) * arm * t, y + Math.sin(aa) * arm * t, cz + rng.range(-0.004, 0.004));
        sizes.push(0.011 + 0.004 * (1 - t));
        seeds.push(rng.f());
        births.push(3.9 + hN * 0.6 + rng.f() * 0.4);
        colors.push(0.92, 0.97, 1.0);
      }
    }
    pos.push(cx, y, cz);
    sizes.push(0.014);
    seeds.push(rng.f());
    births.push(4.25 + hN * 1.95);
    colors.push(1.0, 1.0, 1.0);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('aSize', new THREE.Float32BufferAttribute(sizes, 1));
  geo.setAttribute('aSeed', new THREE.Float32BufferAttribute(seeds, 1));
  geo.setAttribute('aBirth', new THREE.Float32BufferAttribute(births, 1));
  geo.setAttribute('aColor', new THREE.Float32BufferAttribute(colors, 3));
  geo.computeBoundingSphere();

  const uniforms = {
    uTime: { value: 0 },
    uPixelScale: { value: 1000 },
  };

  const points = new THREE.Points(geo, makeMaterial(uniforms));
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
