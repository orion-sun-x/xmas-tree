import { Rng } from '../util.js';

/**
 * 献词字顶积雪层。
 *
 * 为什么单独一层画布：文字是 DOM，任何画在 WebGL 里的雪都会被 DOM 字挡住。
 * 所以这一层是叠在 #title 之上的 2D canvas，只画白色雪粒 —— 字的颜色完全不动，
 * 雪实实在在地盖在字的上沿。
 *
 * 关键在于「增量绘制」：雪是单调积累的，每次只画新长出来的那几颗，
 * 已经画好的像素留在画布上不动。所以每帧只画十几颗，几乎没有开销。
 */

const TAU = Math.PI * 2;
const LAYERS = 10;                // 每列雪柱的层数（层距 < 雪粒直径 → 柱体连续）
const RISE = 0.82;                // 层距（画布 px）

/**
 * 压入字顶的深度只对大字行加深。
 *
 * 雪粒是以「画布 px」为单位的绝对值：40px 的行里 1.15px 相当于字高的 5.8%，
 * 而 96px 的 Merry Christmas 里只有 2.4% —— 大字行的字顶又常是细衬线，
 * 压不够就露出一条黑缝，看着像雪浮在字母上方。小字行原本没有缝，保持原参数不动。
 */
function bigRow(font) {
  return Math.min(1, Math.max(0, (font - 44) / 52));   // 44px 及以下 = 0，96px = 1
}

/**
 * 由字顶轮廓（逐列上沿）生成雪粒。
 *
 * 雪不是「一层盖满、再盖一层」，而是每列从字顶往上一点点长高 ——
 * 所以每颗雪粒带一个 th（出现阈值 = 它所在的高度），整组按 th 排序后
 * 按比例放出即可：cover 从 0 线性走到 1，雪柱高度就线性长起来。
 */
function buildGrains(seeds, rng) {
  const grains = [];
  for (const s of seeds) {
    const small = s.f < 42 ? 0.92 : 1;                   // 小字行：雪更细，别糊住笔画
    const scale = (0.78 + 0.22 * s.w) * small;           // 行顶权重 → 厚度略有差别
    const big = bigRow(s.f);
    const sink = (1.15 + 0.95 * big) * small;            // 大字行压得更深
    // 每列一个起始相位：否则所有列会在同一瞬间一起冒头，整行"啪"地出现一条线。
    // 相位只作用在下面几层（越往上衰减到 0），所以「起步」是零散落点，
    // 而累积变厚的那几层仍然齐整 —— 同一列内部 th 依旧随层高单调递增，雪柱不会断开。
    const phase = rng.f() * 1.6;
    for (let layer = 0; layer < LAYERS; layer++) {
      const li = layer / (LAYERS - 1);
      const phaseNow = phase * Math.max(0, 1 - layer / 4.5);
      // 横向抖动随高度收缩：雪脊往上收窄，形成圆润的积雪截面，不至于散成一片雾。
      // 底层反而抖得大一点，否则一圈粒子整齐排在字顶会像给字描了一条灰边。
      const spread = (0.56 - 0.34 * li) * small;
      const rise = (-sink + layer * RISE) * (0.82 + 0.18 * s.w) * small
                 + (rng.f() - 0.5) * 0.26;
      const base = layer === 0;                          // 贴着字顶的那一层
      // 接触层再往下压一点：字形顶是抗锯齿的软边，加上粒子外圈半透明，
      // 实测 96px 行雪的可视底沿会离字顶约 2.3 画布 px，看着就是一条黑缝。
      const drop = base ? 1.55 * big * small : 0;
      grains.push({
        x: s.x + rng.range(-spread, spread),
        y: s.y - rise + drop,
        // 底层再放大一点：它的作用是"把雪焊在字上"，小了就又露缝（大字行才需要）
        r: (0.52 + rng.f() * 0.55 + s.w * 0.30) * scale * (base ? 1 + 0.35 * big : 1),
        a: base ? 0.72 + 0.26 * big + rng.f() * 0.05
                : (0.70 + rng.f() * 0.30) * (0.84 + 0.16 * li),
        // 底层的柔边也提亮：0.34 的淡雾在字顶过渡带看着像一条缝
        h: base ? 0.34 + 0.16 * big : 0.34,
        cool: rng.f(),
        f: s.f,          // 所属行（字号），绘制时用它查该行的水平映射
        // 出现顺序 = 高度顺序 + 本列相位（同层内再错开一点，避免整层齐刷刷冒出来）
        th: Math.min(0.995, (layer + rng.f() * 0.5 + phaseNow) / LAYERS),
      });
    }
  }
  // 增量绘制依赖单调顺序：排一次，之后逐颗往后画就行
  grains.sort((p, q) => p.th - q.th);
  return grains;
}

export function createSnowCover(seeds, seed = 2026) {
  const rng = new Rng(seed ^ 0x5f3a);
  const grains = buildGrains(seeds, rng);

  const cv = document.createElement('canvas');
  cv.id = 'snow-cover';
  cv.setAttribute('aria-hidden', 'true');
  Object.assign(cv.style, {
    position: 'fixed',
    left: '0',
    top: '0',
    width: '100%',
    height: '100%',
    pointerEvents: 'none',
    zIndex: '6',            // 高于 #title（auto），低于设置面板（8）
  });
  document.body.appendChild(cv);
  const ctx = cv.getContext('2d');

  let dpr = 1;
  let k = 0.5;              // canvas px → screen px
  let ox = 0, oy = 0;       // 画布(0,0) 的屏幕位置
  let released = 0;         // 已经画出来的雪粒数
  let cover = 0;            // 当前积雪程度 0~1（resize 后按它重绘）

  /**
   * 每行「画布坐标 → 屏幕横坐标」的换算表（按字号 f 索引）。
   *
   * 不能直接用统一的 k：手机浏览器没有 Georgia / 宋体时会回退到别的字族，
   * 同一串字的实际宽度和画布里量出来的不一致，用固定 k 会让雪的横坐标
   * 按比例地越错越多（右端最明显）。这里改成用 DOM 实测的 left/宽度做线性映射，
   * 字体换成什么都能跟住真字。
   */
  const rowMap = new Map();

  const TINT_STEPS = 3;     // 雪色 232/244/255 三档
  const ALPHA_STEPS = 8;    // 透明度八档

  function tintOf(tb) {
    return 232 + Math.round((tb / (TINT_STEPS - 1)) * 23);
  }

  /**
   * 批量绘制 [from, to) 区间的雪粒。
   *
   * 逐颗 fill 在上万颗时是几十毫秒级的开销 —— 手机地址栏收放会让尺寸连变好几帧，
   * 那时就会明显卡。这里把雪色/透明度/柔边量化成有限几档，同档合成一条 path 一次
   * fill：原本 2 万次调用压到几十次，视觉上看不出差别。
   */
  function drawRange(from, to) {
    if (to <= from) return;
    const halo = new Map();
    const core = new Map();
    for (let i = from; i < to; i++) {
      const g = grains[i];
      const tb = Math.min(TINT_STEPS - 1, Math.floor(g.cool * TINT_STEPS));
      const ab = Math.min(ALPHA_STEPS - 1, Math.floor(g.a * ALPHA_STEPS));
      const hb = g.h > 0.4 ? 1 : 0;
      const key = tb * 100 + ab * 2 + hb;
      // 横坐标：优先用本行 DOM 实测的位置/宽度换算，没有就退回统一 k
      const m = rowMap.get(g.f);
      const x = (m ? m.x0 + g.x * m.s : ox + g.x * k) * dpr;
      const y = (oy + g.y * k) * dpr;
      const r = Math.max(0.20, g.r * k) * dpr;
      let h = halo.get(key);
      if (!h) { h = []; halo.set(key, h); }
      h.push(x, y, r);
      let c = core.get(key);
      if (!c) { c = []; core.set(key, c); }
      c.push(x, y, r);
    }

    // 先把所有柔边铺完，再压内芯（半透明叠加，观感与逐颗绘制一致）
    for (const [key, list] of halo) {
      const tb = Math.floor(key / 100);
      const ab = Math.floor((key % 100) / 2);
      const hb = key % 2;
      const tint = tintOf(tb);
      ctx.globalAlpha = ((ab + 0.5) / ALPHA_STEPS) * (hb ? 0.50 : 0.34);
      ctx.fillStyle = `rgb(${tint},${tint},${Math.min(255, tint + 12)})`;
      ctx.beginPath();
      for (let i = 0; i < list.length; i += 3) {
        const x = list[i], y = list[i + 1], r = list[i + 2] * 2.0;
        ctx.moveTo(x + r, y);
        ctx.arc(x, y, r, 0, TAU);
      }
      ctx.fill();
    }

    for (const [key, list] of core) {
      const tb = Math.floor(key / 100);
      const ab = Math.floor((key % 100) / 2);
      const tint = tintOf(tb);
      ctx.globalAlpha = (ab + 0.5) / ALPHA_STEPS;
      ctx.fillStyle = `rgb(${Math.min(255, tint + 8)},${Math.min(255, tint + 10)},${Math.min(255, tint + 18)})`;
      ctx.beginPath();
      for (let i = 0; i < list.length; i += 3) {
        const x = list[i], y = list[i + 1], r = list[i + 2] * 0.85;
        ctx.moveTo(x + r, y);
        ctx.arc(x, y, r, 0, TAU);
      }
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  function clearAll() {
    ctx.clearRect(0, 0, cv.width, cv.height);
    released = 0;
    ctx.globalAlpha = 1;
  }

  /** 重新铺满到指定厚度（resize 后重绘用，一次性） */
  function fillTo(amount) {
    const target = Math.floor(grains.length * Math.min(1, Math.max(0, amount)));
    drawRange(0, target);
    released = target;
  }

  return {
    canvas: cv,
    count: grains.length,
    seedCount: seeds.length,

    /** 视口变化：重设画布尺寸并按当前积雪量重绘 */
    setLayout(w, h, dprNow, layout) {
      dpr = dprNow || 1;
      cv.width = Math.round(w * dpr);
      cv.height = Math.round(h * dpr);
      k = layout.k;
      ox = layout.leftPx;
      oy = layout.topPx;

      // 每行的水平映射：DOM 实测 left/宽度 ÷ 画布排版宽度（都含末尾字距，同口径）
      rowMap.clear();
      if (layout.rows) {
        for (const row of layout.rows) {
          if (!(row.width > 0) || !(row.cw > 0)) continue;
          rowMap.set(row.f, { x0: row.left, s: row.width / row.cw });
        }
      }

      clearAll();
      if (cover > 0) fillTo(cover);
    },

    /** amount: 0 = 无雪，1 = 积满（最终厚度）。线性增长即可，由调用方控节奏 */
    update(amount) {
      cover = amount;
      const target = Math.floor(grains.length * cover);
      if (target <= released) return;
      // 每帧最多补 320 颗，避免某一帧突然堆积导致卡顿
      const upto = Math.min(target, released + 320);
      drawRange(released, upto);
      released = upto;
    },

    /** 调试/重建用 */
    reset() {
      clearAll();
      if (cover > 0) fillTo(cover);
    },
  };
}
