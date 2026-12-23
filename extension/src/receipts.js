/* Timing records, kept on this computer only.
 *
 * One record per opened page:
 *   wait  ms from the click until the page was on screen with its content
 *   load  ms that page took to load, whether or not anyone was waiting for it
 *   how   'ready' loaded before the click, 'early' was still loading,
 *         'cold' an ordinary open with no head start
 * No addresses are stored, only which site and what kind of page.
 */
(() => {
  'use strict';
  if (globalThis.TurboReceipts) return;

  const MAX = 60;
  const HOW = ['ready', 'early', 'cold'];

  const median = (list) => {
    if (!list.length) return null;
    const s = [...list].sort((a, b) => a - b);
    const m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  };

  /** A clean record, or null if the numbers cannot be real. */
  function clean(r) {
    const wait = Math.round(r?.wait);
    const load = Math.round(r?.load);
    if (!(wait >= 0 && wait < 60000) || !(load >= 0 && load < 120000) || !HOW.includes(r.how)) return null;
    return { t: Math.round(r.t) || 0, family: String(r.family), kind: String(r.kind), how: r.how, wait, load };
  }

  function add(list, record) {
    const r = clean(record);
    return r ? [...(list || []), r].slice(-MAX) : (list || []);
  }

  /** What the popup shows. Cold opens are counted but kept out of the headline,
   * which describes opens Turbo handled. */
  function summary(list) {
    const all = (list || []).map(clean).filter(Boolean);
    const fast = all.filter((r) => r.how !== 'cold');
    const cold = all.filter((r) => r.how === 'cold');
    return {
      count: fast.length,
      cold: cold.length,
      wait: median(fast.map((r) => r.wait)),
      load: median(fast.map((r) => r.load)),
      coldWait: median(cold.map((r) => r.wait)),
      recent: fast.slice(-6).reverse(),
    };
  }

  globalThis.TurboReceipts = { add, summary, median, MAX };
})();
