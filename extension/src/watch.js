/* Runs on the terminals. Notices which link you are about to click, tells the
 * worker, and hands over the click when a background tab is ready to take it.
 *
 * It runs in the extension's own separate world: it cannot see or change the
 * terminal's code, its requests, or a wallet. The only thing it ever adds to the
 * page is one small dot.
 */
(() => {
  'use strict';
  const alive = () => { try { return !!chrome.runtime?.id; } catch { return false; } };
  // After an update this file is injected again beside its dead predecessor.
  if (globalThis.__turboWatch?.()) return;
  globalThis.__turboWatch = alive;
  if (window.top !== window || chrome.extension?.inIncognitoContext) return;

  const L = globalThis.TurboLinks;
  const DWELL_MS = { inplace: 100, load: 160 }; // a full page load deserves a little more certainty
  const REPEAT_MS = 4000;
  const AIM_AHEAD_MS = 200;
  const AIM_EVERY_MS = 100;

  let settings = { ...L.DEFAULTS };
  let lanes = {};

  chrome.storage.local.get('settings').then((v) => { settings = { ...L.DEFAULTS, ...v.settings }; }).catch(() => {});
  chrome.storage.session.get('lanes').then((v) => { lanes = v.lanes || {}; }).catch(() => {}); // needs the worker to have started once
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.settings) settings = { ...L.DEFAULTS, ...changes.settings.newValue };
    if (area === 'session' && changes.lanes) { lanes = changes.lanes.newValue || {}; showDot(); }
  });

  const send = (message) => (alive() ? chrome.runtime.sendMessage(message) : Promise.reject(new Error('gone')));
  const tell = (message) => { send(message).catch(() => {}); };

  /** The link under an event. The event's own path also sees inside components
   * and survives lists that redraw a row halfway through a click. A button
   * inside a link (quick buy, copy) is that button's click, never the link's. */
  function linkOf(event) {
    for (const n of event.composedPath()) {
      if (n.localName === 'a' && n.getAttribute('href')) return n;
      if (n.matches?.('button, input, select, textarea, label, [role=button], [role=switch], [role=checkbox]')) return null;
    }
    return null;
  }

  function targetOf(link) {
    const target = link && L.classify(link.getAttribute('href'), location.href);
    if (!target || !L.enabled(settings, target.family)) return null;
    return L.same(target.url, location.href) ? null : target; // already here
  }

  /* ------------------------------------------------------------- hints */

  let last = { url: '', at: 0 };
  let dwell = 0;
  let over = null; // { link, target } under the cursor

  function hint(target) {
    const now = Date.now();
    if (last.url === target.url && now - last.at < REPEAT_MS) return;
    last = { url: target.url, at: now };
    tell({ type: 'hint', target });
  }

  addEventListener('pointerover', (event) => {
    if (!settings.on || event.pointerType === 'touch') return;
    const link = linkOf(event);
    if (link === over?.link) return;
    clearTimeout(dwell);
    const target = targetOf(link);
    over = target ? { link, target } : null;
    showDot();
    if (target) dwell = setTimeout(() => hint(target), DWELL_MS[L.FAMILIES[target.family].route]);
  }, { capture: true, passive: true });

  /** Pressing the button is the decision; the click arrives about 80 ms later. */
  addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || isModified(event)) return;
    const target = targetOf(linkOf(event));
    if (target) { clearTimeout(dwell); hint(target); }
  }, { capture: true, passive: true });

  /* A cursor travelling straight at a link gives the hover away early. Looking
   * up what is at a point can force the page to redo its layout, so do it right
   * after a frame has been drawn, when that work is already done. */
  const aim = globalThis.TurboAim.create();
  const afterPaint = new MessageChannel();
  let aimedAt = 0;
  let aimQueued = false;
  afterPaint.port1.onmessage = () => {
    aimQueued = false;
    const p = aim.ahead(AIM_AHEAD_MS);
    if (!p || p.x < 0 || p.y < 0 || p.x >= innerWidth || p.y >= innerHeight) return;
    const target = targetOf(document.elementFromPoint(p.x, p.y)?.closest('a[href]'));
    if (target) hint(target);
  };
  addEventListener('pointermove', (event) => {
    if (!settings.on || event.pointerType === 'touch' || event.buttons) return;
    aim.add(event.clientX, event.clientY, event.timeStamp);
    if (aimQueued || event.timeStamp - aimedAt < AIM_EVERY_MS) return;
    aimedAt = event.timeStamp;
    if (!aim.ahead(AIM_AHEAD_MS)) return;
    aimQueued = true;
    requestAnimationFrame(() => afterPaint.port2.postMessage(0));
  }, { capture: true, passive: true });

  /* ------------------------------------------------------------- clicks */

  const isModified = (e) => e.ctrlKey || e.metaKey || e.shiftKey || e.altKey;

  // On window, in the capture phase: ahead of any handler the site has.
  addEventListener('click', (event) => {
    if (!event.isTrusted || event.defaultPrevented || event.button !== 0 || !settings.on) return;
    if (isModified(event)) { tell({ type: 'native' }); return; } // open in background, new window: your call
    const link = linkOf(event);
    if (!link || link.hasAttribute('download')) return;
    const target = targetOf(link);
    if (!target) return;
    const clickAt = Math.round(Date.now() - Math.max(0, performance.now() - event.timeStamp));
    hideDot();
    if (!alive() || !L.canOpen(lanes[target.family], target)) {
      tell({ type: 'cold', target, clickAt });
      return; // an ordinary click, untouched
    }
    event.preventDefault();
    event.stopImmediatePropagation();
    // If the worker cannot do it after all, open the link the normal way. Read
    // the address now: a live list may reuse this element for another row.
    const href = link.href.baseVal ?? link.href;
    const normally = () => window.open(href, '_blank', 'noopener,noreferrer');
    send({ type: 'open', target, clickAt }).then((r) => { if (!r?.ok) normally(); }, normally);
  }, true);

  /* ---------------------------------------------------------------- dot */

  let host = null;
  let dotEl = null;
  let dotTimer = 0;
  let dotFor = null;

  function buildDot() {
    host = document.createElement('div');
    host.style.cssText = 'all:initial;position:fixed;left:0;top:0;width:0;height:0;z-index:2147483647;pointer-events:none;contain:layout style;';
    const root = host.attachShadow({ mode: 'closed' });
    const style = document.createElement('style');
    style.textContent = `i{position:absolute;width:6px;height:6px;margin:-3px;border-radius:50%;background:#b6ff3b;
      box-shadow:0 0 0 2px rgba(7,7,10,.85),0 0 10px 1px rgba(182,255,59,.7);opacity:0;scale:.2;
      transition:opacity .14s cubic-bezier(.22,1,.36,1),scale .18s cubic-bezier(.22,1,.36,1)}
      i.on{opacity:1;scale:1}@media (prefers-reduced-motion:reduce){i{transition:none}}`;
    dotEl = document.createElement('i');
    root.append(style, dotEl);
    document.documentElement.append(host);
  }

  /** The page behind the hovered link is loaded: say so, briefly. */
  function showDot() {
    const lane = over && lanes[over.target.family];
    const ready = settings.dot && lane?.phase === 'ready' && L.same(lane.url, over.target.url);
    if (!ready || !over.link.isConnected) { hideDot(); return; }
    if (dotFor === over.link) return;
    const box = over.link.getBoundingClientRect();
    if (!box.width || !box.height) return;
    if (!host?.isConnected) buildDot();
    dotFor = over.link;
    dotEl.style.left = `${Math.min(innerWidth - 6, box.right + 1)}px`;
    dotEl.style.top = `${Math.max(6, box.top)}px`;
    requestAnimationFrame(() => { if (dotFor) dotEl.classList.add('on'); });
    // Live lists move under the cursor; a dot left on the wrong row would lie.
    clearTimeout(dotTimer);
    dotTimer = setTimeout(hideDot, 1400);
  }
  function hideDot() {
    clearTimeout(dotTimer);
    dotFor = null;
    dotEl?.classList.remove('on');
  }
  addEventListener('scroll', hideDot, { capture: true, passive: true });
})();
