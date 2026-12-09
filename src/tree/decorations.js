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
  float topFade = 1.0 - 0.82 * smoothstep(3.5, 5.5, position.y);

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
  float d2 = dot(uv, uv);
  if (d2 > 0.25) discard;

  float d = sqrt(d2) * 2.0;
  float a = 1.0 - smoothstep(0.15, 1.0, d);
  a = pow(a, 1.25);

  gl_FragColor = vec4(vColor * (1.0 + a * 1.45), a * vAlpha);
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
   金色螺旋灯串
   ========================================================= */
export function createGarland(seed, treeCfg, density = 1) {
  const rng = new Rng(seed ^ 0x9e37);
  const H = treeCfg.height;
  const R = treeCfg.radius;

  const pos = [];
  const sizes = [];
  const seeds = [];
  const births = [];
  const colors = [];

  const turns = 6.4;
  const count = Math.round(3100 * density);

  const cWarm = new THREE.Color(0xffc85c);
  const cHot = new THREE.Color(0xfffbe8);
  const tmp = new THREE.Color();

  for (let i = 0; i < count; i++) {
    const t = Math.pow(i / count, 1.30);

    // 高度从树底到树顶，留一点余量
    const hN = t * 0.96;
    const y = 0.16 + hN * (H - 0.16) * 0.94;

    const ang = t * turns * TAU;

    // 贴在树表面偏外一点，避免被针叶埋掉
    const r = radiusAt(hN, R) * 0.965 + 0.02;

    // 灯串本身的粗细
    const jitter = 0.012;

    pos.push(
      Math.cos(ang) * r + rng.range(-jitter, jitter),
      y + rng.range(-jitter, jitter),
      Math.sin(ang) * r + rng.range(-jitter, jitter)
    );

    // 大部分是细线，少数是亮灯珠
    const isBulb = rng.f() > 0.87;
    sizes.push(isBulb ? rng.range(0.032, 0.054) : rng.range(0.010, 0.020));

    seeds.push(rng.f());
    // 用螺旋参数 t（0=底 1=顶）做时间轴，灯带就会沿螺旋线从下往上扫过
    births.push(4.05 + t * 2.10 + rng.f() * 0.05);

    tmp.copy(cWarm).lerp(cHot, isBulb ? rng.range(0.5, 1.0) : rng.range(0.0, 0.5));
    colors.push(tmp.r, tmp.g, tmp.b);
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
