import * as THREE from 'three';
import { Rng, TAU } from '../util.js';

/**
 * 顶部五角星。
 *
 * 做法：五角星轮廓本身是 10 个角点（5 外 5 内）连成的折线，
 * 沿折线密集撒点形成"线框"，再从中心向外做放射状稀疏填充，
 * 让它看起来是有厚度的立体星而不是一个平面图标。
 *
 * 星星是单面星形（薄片）：绕垂直轴自转到侧面时自然收窄成细线，这是正确效果。
 * 上升途中 billboarding（yaw=null）由调用方决定。
 */

const vertexShader = /* glsl */ `
attribute float aSize;
attribute float aSeed;

uniform float uTime;
uniform float uPixelScale;
uniform vec3 uColor;
uniform vec3 uColorCore;

varying vec3 vColor;
varying float vAlpha;

void main() {
  vec3 p = position;

  // 轻微呼吸缩放
  float breathe = 1.0 + 0.035 * sin(uTime * 0.9);
  p.xy *= breathe;

  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * mv;

  gl_PointSize = max(1.0, aSize * uPixelScale / -mv.z);

  // 星芒闪烁
  float tw = 0.75 + 0.25 * sin(uTime * 2.2 + aSeed * 30.0);
  vColor = mix(uColor, uColorCore, aSeed * 0.6);
  vAlpha = tw;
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
  a = pow(a, 1.4);

  gl_FragColor = vec4(vColor * (1.0 + a * 2.4), min(a * vAlpha * 1.25, 1.0));
}
`;

export function createStar(seed, radius = 0.46) {
  const rng = new Rng(seed);
  const pScale = radius / 0.46;   // 粒子尺寸等比跟随，保持线条粗细观感
  const pos = [];
  const sizes = [];
  const seeds = [];

  const outer = radius;
  const inner = radius * 0.4142;

  // 10 个角点：i 为偶数是外顶点。
  // 起始角取 +π/2（正上方），第 0 个外顶点就落在正上方，形成"一个角朝上"。
  const corners = [];
  for (let i = 0; i < 10; i++) {
    const ang = Math.PI / 2 + (i * Math.PI) / 5;
    const r = i % 2 === 0 ? outer : inner;
    corners.push([Math.cos(ang) * r, Math.sin(ang) * r]);
  }

  // ---------- ① 轮廓：沿 10 条边密集撒点 ----------
  for (let i = 0; i < 10; i++) {
    const a = corners[i];
    const b = corners[(i + 1) % 10];
    const seg = 36;
    for (let s = 0; s < seg; s++) {
      const t = s / seg;
      for (let k = 0; k < 3; k++) {
        const off = (rng.f() - 0.5) * 0.011;
        pos.push(
          a[0] + (b[0] - a[0]) * t + off,
          a[1] + (b[1] - a[1]) * t + off,
          (rng.f() - 0.5) * 0.035
        );
        sizes.push(rng.range(0.0095, 0.0185) * pScale);
        seeds.push(rng.f());
      }
    }
  }

  // ---------- ② 实心填充：星形内部撒点，形成实心金星 ----------
  const fillCount = 2600;
  let accepted = 0;
  let guard = 0;
  while (accepted < fillCount && guard < fillCount * 24) {
    guard++;
    const fx = (rng.f() * 2 - 1) * radius;
    const fy = (rng.f() * 2 - 1) * radius;
    // 射线法判断点在五角星（10 角点）内
    let inside = false;
    for (let i = 0, j = 9; i < 10; j = i++) {
      const xi = corners[i][0], yi = corners[i][1];
      const xj = corners[j][0], yj = corners[j][1];
      if (((yi > fy) !== (yj > fy)) && (fx < (xj - xi) * (fy - yi) / (yj - yi) + xi)) {
        inside = !inside;
      }
    }
    if (inside) {
      pos.push(fx, fy, (rng.f() - 0.5) * 0.03);
      sizes.push(rng.range(0.011, 0.019) * pScale);
      seeds.push(rng.f());
      accepted++;
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geometry.setAttribute('aSize', new THREE.Float32BufferAttribute(sizes, 1));
  geometry.setAttribute('aSeed', new THREE.Float32BufferAttribute(seeds, 1));
  geometry.computeBoundingSphere();

  const uniforms = {
    uTime: { value: 0 },
    uPixelScale: { value: 1000 },
    uColor: { value: new THREE.Color(0xffcc6e) },
    uColorCore: { value: new THREE.Color(0xfffbe8) },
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

  const group = new THREE.Group();
  group.add(points);

  return {
    group,
    uniforms,
    setPixelScale(v) {
      uniforms.uPixelScale.value = v;
    },
    /**
     * camera 传入：billboard（始终朝向相机，上升途中用）
     * camera 传 null：不动朝向（到顶后由调用方用 group.rotation 匀速自转）
     */
    update(t, camera) {
      uniforms.uTime.value = t;
      if (camera) group.quaternion.copy(camera.quaternion);
    },
  };
}
