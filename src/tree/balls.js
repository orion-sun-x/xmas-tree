import * as THREE from 'three';
import { Rng, TAU } from '../util.js';

/**
 * 彩球挂饰：真正的球体几何体，不是点云。
 *
 * 为什么用 InstancedMesh：
 *   几十个球如果各建一个 Mesh，就是几十次 draw call；
 *   InstancedMesh 把同一份球面几何 + 每实例的矩阵/颜色打包，
 *   一次 draw call 全部画完，CPU 开销几乎为零。
 *
 * 着色：不依赖场景灯光系统，自己算一套球面光照——
 *   漫反射（受光面亮、背光面暗）+ 镜面高光 + 边缘光。
 *   三层叠起来，球才有"实心"的体积感，而不是一片色块。
 *
 * 生长：靠顶点缩放（scale 0 → 1），不用 alpha，
 *   这样材质可以保持不透明，深度测试正确，球不会被粒子穿透。
 */

const vertexShader = /* glsl */ `
attribute vec3 aInstColor;
attribute float aBirth;

uniform float uTime;

varying vec3 vColor;
varying vec3 vWorldPos;
varying vec2 vUv;

void main() {
  float raw = clamp((uTime - aBirth) / 0.42, 0.0, 1.0);
  float g = raw * raw * (3.0 - 2.0 * raw);
  g = max(g, 0.0001);

  vec4 worldPos = modelMatrix * instanceMatrix * vec4(position * g, 1.0);
  vWorldPos = worldPos.xyz;
  vColor = aInstColor;
  vUv = uv;

  gl_Position = projectionMatrix * viewMatrix * worldPos;
}
`;

const fragmentShader = /* glsl */ `
precision highp float;

uniform vec3 uLightDir;
uniform vec3 uCamPos;
uniform vec2 uGrid;
uniform float uTime;

varying vec3 vColor;
varying vec3 vWorldPos;
varying vec2 vUv;

void main() {
  // ---------- 矩形网格：每一格就是一片小镜子 ----------
  vec2 g = vUv * uGrid;
  vec2 cell = floor(g);
  vec2 center = (cell + 0.5) / uGrid;

  // 格中心对应的球面方向（与 SphereGeometry 的 UV 映射一致）
  float theta = (1.0 - center.y) * 3.14159265;
  float phi = center.x * 6.2831853;
  vec3 dir = vec3(-cos(phi) * sin(theta), cos(theta), sin(phi) * sin(theta));

  // ---------- 每片镜子的反射 ----------
  // 方向取格中心，所以每格内部恒定 = 整片纯色，边界才是硬跳变
  vec3 toCam = normalize(uCamPos - vWorldPos);
  vec3 r = reflect(-toCam, dir);

  float up = clamp(r.y * 0.5 + 0.5, 0.0, 1.0);
  vec3 env = mix(
    vec3(0.014, 0.020, 0.026),
    vec3(0.58, 0.90, 0.74),
    up
  );

  // ---------- 朝向主光源的镜片爆白 ----------
  float sun = pow(max(dot(r, uLightDir), 0.0), 2.4);
  env += vec3(1.0) * sun * 4.0;

  // ---------- 每片随机亮度 ----------
  float cellHash = fract(sin(dot(cell, vec2(12.9898, 78.233))) * 43758.5453);
  env *= 0.34 + 1.12 * cellHash;

  // ---------- 闪片：约 1/4 的镜片按各自相位闪烁 ----------
  // 每片镜子用 cellHash 错开相位，不会整颗球一起忽明忽暗
  float sparkleMask = smoothstep(0.66, 0.92, cellHash);
  float blink = 0.55 + 0.75 * sin(uTime * 3.4 + cellHash * 47.0);
  env += vec3(1.0, 0.985, 0.94) * sparkleMask * blink * 1.9;

  // ---------- 彩色水银 ----------
  vec3 tint = mix(vec3(1.0), vColor * 1.85, 0.74);
  vec3 col = env * tint;

  // ---------- 镜片之间的缝 ----------
  vec2 f = fract(g);
  float edge = min(min(f.x, 1.0 - f.x), min(f.y, 1.0 - f.y));
  float seam = smoothstep(0.0, 0.075, edge);
  col *= 0.30 + 0.70 * seam;

  gl_FragColor = vec4(col, 1.0);
}
`;

function radiusAt(hN, R) {
  // 与针叶生成的半径公式保持一致，球才能严丝合缝地贴在树面上
  return R * 0.94 * Math.pow(Math.max(0, 1 - hN), 0.88);
}

export function createBalls(seed, treeCfg, opts) {
  const rng = new Rng(seed ^ 0x51ed);
  const H = treeCfg.height;
  const R = treeCfg.radius;
  const baseY = 0.46;

  const count = Math.max(1, Math.round((opts.balls || 60) * (opts.density || 1)));
  const palette = (opts.ballColors || []).map((c) => new THREE.Color(c));

  // 80 个三角面 = 80 片小镜子。
  // 之前用 320 面时，球在屏幕上只有约 20px，每片不到 1 像素，
  // 拼片根本显示不出来，看起来就是个光滑球。面数必须跟屏幕尺寸匹配。
  // IcosahedronGeometry 是非索引几何，computeVertexNormals 得到的是面法线，
  // 每一片的法线朝向不同 → 反射方向不同 → 明暗差异，这就是迪斯科镜面球。
  // 迪斯科球的镜片是"矩形网格"，不是三角形片。
  // 所以几何用光滑球（保证轮廓圆），镜片网格在片元里按 UV 切出来。
  const geometry = new THREE.SphereGeometry(1, 32, 20);

  const colors = new Float32Array(count * 3);
  const births = new Float32Array(count);

  const mesh = new THREE.InstancedMesh(geometry, null, count);

  const dummy = new THREE.Object3D();
  const color = new THREE.Color();

  for (let i = 0; i < count; i++) {
    // 高度分布：偏下（上部半径小，球挤在一起会糊）
    const hN = 0.04 + Math.pow(rng.f(), 1.28) * 0.88;
    const ang = rng.f() * TAU;

    // 位置压在树面略内侧，看起来是"嵌在枝叶里"而不是浮在表面
    const rSurf = radiusAt(hN, R);
    const r = rSurf * rng.range(0.78, 0.93);
    const y = baseY + hN * (H - baseY - 0.25);

    const ballR = rng.range(0.052, 0.088);

    dummy.position.set(Math.cos(ang) * r, y, Math.sin(ang) * r);
    dummy.scale.setScalar(ballR);
    dummy.updateMatrix();
    mesh.setMatrixAt(i, dummy.matrix);

    color.copy(palette[Math.floor(rng.f() * palette.length) % palette.length]);
    colors[i * 3] = color.r;
    colors[i * 3 + 1] = color.g;
    colors[i * 3 + 2] = color.b;

    // 与灯带同一条高度时间轴：灯带扫到哪个高度，那个高度的球就亮
    births[i] = 4.15 + hN * 2.05 + rng.f() * 0.08;
  }

  geometry.setAttribute('aInstColor', new THREE.InstancedBufferAttribute(colors, 3));
  geometry.setAttribute('aBirth', new THREE.InstancedBufferAttribute(births, 1));

  const uniforms = {
    uTime: { value: 0 },
    uLightDir: { value: new THREE.Vector3(-0.52, 0.42, 0.74).normalize() },
    uCamPos: { value: new THREE.Vector3() },
    uGrid: { value: new THREE.Vector2(12, 6) },
  };

  const material = new THREE.ShaderMaterial({
    uniforms,
    vertexShader,
    fragmentShader,
  });

  mesh.material = material;
  mesh.instanceMatrix.needsUpdate = true;
  mesh.frustumCulled = false;

  return {
    mesh,
    uniforms,
    count,
    update(t, camera) {
      uniforms.uTime.value = t;
      uniforms.uCamPos.value.copy(camera.position);
    },
  };
}
