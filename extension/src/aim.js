/* Where is the cursor going?
 *
 * Fed pointer positions, answers with a point a moment ahead, but only when the
 * hand is moving fast enough to be headed somewhere and straight enough to mean
 * it. A wrong answer costs one background page load and is never visible.
 *
 * Ported from PaperTrench's trajectory predictor.
 */
(() => {
  'use strict';
  if (globalThis.TurboAim) return;

  const WINDOW_MS = 160;     // older positions say nothing about intent now
  const MAX_POINTS = 12;
  const MIN_SPEED = 0.15;    // px per ms; slower is resting or reading
  const MAX_SPEED = 5;       // faster is a flick across the screen
  const MIN_STRAIGHT = 0.85; // cosine between the older and newer half

  const velocity = (a, b) => (b.t > a.t ? { x: (b.x - a.x) / (b.t - a.t), y: (b.y - a.y) / (b.t - a.t) } : null);

  function create() {
    let points = [];
    return {
      add(x, y, t) {
        points.push({ x, y, t });
        points = points.filter((p) => p.t >= t - WINDOW_MS).slice(-MAX_POINTS);
      },
      ahead(ms) {
        if (points.length < 3) return null;
        const last = points[points.length - 1];
        const mid = points[Math.floor(points.length / 2)];
        const all = velocity(points[0], last);
        const early = velocity(points[0], mid);
        const late = velocity(mid, last);
        if (!all || !early || !late) return null;
        const speed = Math.hypot(all.x, all.y);
        if (speed < MIN_SPEED || speed > MAX_SPEED) return null;
        const size = Math.hypot(early.x, early.y) * Math.hypot(late.x, late.y);
        if (!size || (early.x * late.x + early.y * late.y) / size < MIN_STRAIGHT) return null;
        return { x: last.x + all.x * ms, y: last.y + all.y * ms };
      },
    };
  }

  globalThis.TurboAim = { create };
})();
