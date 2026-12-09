/**
 * 数学与随机工具。
 * 关键点：所有"随机"都走带种子的 mulberry32，
 * 保证每次刷新页面生成的树完全一致（视频里的 random(cfg.seed) 就是这个作用）。
 */

export const TAU = Math.PI * 2;
export const DEG = Math.PI / 180;

/** mulberry32：小而快的 32 位种子伪随机数发生器 */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class Rng {
  constructor(seed) {
    this._next = mulberry32(seed);
  }
  f() {
    return this._next();
  }
  /** [a, b) 均匀分布 */
  range(a, b) {
    return a + (b - a) * this._next();
  }
  /** [a, b] 整数 */
  int(a, b) {
    return Math.floor(a + (b - a + 1) * this._next());
  }
  sign() {
    return this._next() < 0.5 ? -1 : 1;
  }
  pick(arr) {
    return arr[Math.floor(this._next() * arr.length) % arr.length];
  }
}

export const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
export const lerp = (a, b, t) => a + (b - a) * t;
export const smoothstep = (e0, e1, x) => {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
};

/** 阻尼插值，用于相机/鼠标的平滑跟随 */
export const damp = (cur, target, lambda, dt) =>
  cur + (target - cur) * (1 - Math.exp(-lambda * dt));

/** 把 THREE.Vector3 压进 Float32Array 的版本已在各模块内联，保持零分配 */
