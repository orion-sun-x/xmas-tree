/**
 * 全局配置。所有可调参数集中在这里，方便后续做控制面板与性能降级。
 */
export const CONFIG = {
  seed: 20261225,

  render: {
    maxPixelRatio: 2,
    exposure: 1.0,
    huePeriod: 78,
    bloom: {
      strength: 0.38,
      radius: 0.18,
      threshold: 0.66,
    },
  },

  camera: {
    fov: 42,
    near: 0.1,
    far: 600,
    distance: 9.6,
    height: 3.6,
    targetY: 2.9,
    autoSpeed: 0.028,
  },

  tree: {
    height: 5.6,
    radius: 2.05,
    layers: 380,
    needleDensity: 1.0,
    needleLength: 0.62,
    branchSpread: 0.085,
    trunkRadius: 0.1,
    growDuration: 0.95,      // 单颗粒子从地面汇聚到位的时长（一层一层来，所以要短）
  },

  sky: {
    auroraSpeed: 1.0,
    auroraIntensity: 0.78,
    starDensity: 0.9925,
  },

  ornaments: {
    balls: 38,
    snowflakes: 30,
    crystals: 30,
  },

  ground: {
    rings: 5,
    ringParticles: 1400,
    radius: 7.4,
  },

  fireworks: {
    groups: 8,
    perGroup: 150,
    period: 6.0,
    burstTime: 3.2,
    tailCount: 8,        // 拖尾副本数（不含头部），总粒子 = perGroup × (tailCount+1)
    tailDt: 0.0375,      // 副本间隔 → 拖尾总长仍是 0.30s，但采样点更密（不显虚线）

    // 点击烟花：槽位循环复用。12 个槽位 ≈ 连点 12 次才开始覆盖最早那朵，
    // 正常手速点不到这个数量，不会看到半截烟花凭空消失。
    clickSlots: 12,
    clickPer: 60,
    clickDistance: 16,   // 沿射线取多远作为炸点；只影响透视大小，不影响屏幕位置
  },

  snowfall: {
    count: 764,          // 546 × 1.4（累计：原 420 → +30% → +40%）
    area: 16,
    fallSpeed: 0.42,
  },

  palette: {
    needles: [0x2fe08a, 0x18b06a, 0x7df5b8, 0x0d7a4e],
    star: 0xffd98a,
    garland: 0xffc46b,
    ballColors: [0xbf332e, 0xc9983d, 0xb9c5d3, 0x4685ad, 0xbd5e7c, 0x7d5aa6],
    ground: [0xcfe8ff, 0x9fd8ff, 0xffffff],
  },

  preview: {
    needleDensity: 0.55,
    bloomStrength: 0.55,
  },
};
