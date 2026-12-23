/* Runs on the pages links lead to. Asks the worker once what this tab is; for a
 * tab the user opened themselves the answer is "nothing" and it goes quiet.
 *
 * In a background tab it does three jobs: move on to a new address, notice when
 * the page has really loaded, and time how long the user waited once it is shown.
 */
(() => {
  'use strict';
  if (window.top !== window || globalThis.__turboArrive) return;
  globalThis.__turboArrive = true;

  const L = globalThis.TurboLinks;
  const family = L.familyOfHost(location.hostname);
  if (!family) return;

  const ROUTE_GIVE_UP_MS = 5000;   // in the background, where nobody is waiting
  const ROUTE_IGNORED_MS = 2000;   // on screen, if X has not reacted at all
  // An ordinary page is finished when nothing has changed or arrived for a while.
  // The wait is only for certainty: the time reported is the last change itself.
  const QUIET_MS = 1000;
  const BUSY_CAP_MS = 3000;   // live pages never sit still; stop waiting for that
  const REVEAL_MAX_MS = 500;  // bringing a tab forward takes a tenth of this
  const DOUBLE_CLICK_MS = 300;
  const CHECK_GRACE_MS = 8000; // most bot checks pass by themselves and then load the page

  const send = (message) => { try { chrome.runtime.sendMessage(message).catch(() => {}); } catch { /* extension updated */ } };
  const $ = (selector) => document.querySelector(selector);
  const plainTitle = () => document.title.replace(/^\(\d+\+?\)\s*/, ''); // X puts its unread count here
  /** Did a bot check, a block or an error come instead of the page? That is for
   * the user to deal with, and must never count as a page that loaded. */
  function refused() {
    const status = performance.getEntriesByType('navigation')[0]?.responseStatus;
    return status === 403 || status === 429 || status >= 500 || /^just a moment/i.test(document.title);
  }
  const isHidden = () => document.visibilityState !== 'visible';

  /** Resolve with the time `test` first holds, re-checking as the page changes.
   * Watching for changes matters: timers barely run in background tabs. */
  function when(test, signal) {
    return new Promise((resolve) => {
      const done = () => { observer.disconnect(); clearInterval(timer); };
      const check = () => { if (signal.aborted) done(); else if (test()) { done(); resolve(performance.now()); } };
      const observer = new MutationObserver(check);
      observer.observe(document, { childList: true, subtree: true });
      const timer = setInterval(check, 200);
      check();
    });
  }

  /** Resolve with the time an ordinary page finished loading. */
  function settled(signal) {
    return new Promise((resolve) => {
      const from = performance.now();
      let changed = from;
      const mutations = new MutationObserver(() => { changed = performance.now(); });
      const arrivals = new PerformanceObserver(() => { changed = performance.now(); });
      mutations.observe(document, { childList: true, subtree: true });
      arrivals.observe({ type: 'resource' });
      const timer = setInterval(() => {
        const loadedAt = performance.getEntriesByType('navigation')[0]?.loadEventEnd;
        if (!signal.aborted && !loadedAt) return;
        const now = performance.now();
        const quiet = now - changed > QUIET_MS;
        if (!signal.aborted && !quiet && now - Math.max(from, loadedAt) < BUSY_CAP_MS) return;
        mutations.disconnect();
        arrivals.disconnect();
        clearInterval(timer);
        // Still busy: count only what is certain, which is that it had loaded.
        if (!signal.aborted) resolve(Math.max(loadedAt, quiet ? changed : from));
      }, 100);
    });
  }

  // X has two looks, and only one of them labels its parts. Both have a main
  // area once the app is up, and both name the page in the title.
  const appIsUp = () => !!$('main, [data-testid="primaryColumn"]');
  // "Post not found" and "account suspended" are answers too, and useful ones.
  const refusal = () => (/\b404 error\b/i.test(document.title) && document.title)
    || $('[data-testid="error-detail"], [data-testid="empty_state_header_text"]')?.textContent || '';

  /** Is the X page this target names actually on screen? `before` is what was
   * there when X was asked to move, because the old page stays up for a while. */
  function arrived(target, before) {
    const moved = !before || plainTitle() !== before.title;
    if (refusal() && (moved || refusal() !== before.refusal)) return true;
    if (target.kind === 'post') return (moved || before.on === target.url) && !!$(`article a[href*="/status/${target.id}"]`);
    if (target.kind === 'profile') return plainTitle().toLowerCase().includes(`(@${target.id})`) && appIsUp();
    return (moved || before.on === target.url) && appIsUp();
  }

  let job = null; // { target, routed, from, loaded: Promise, abort }
  let on = null;  // address of the last target seen to arrive

  function begin(target, routed, start) {
    job?.abort.abort();
    const abort = new AbortController();
    const mine = { target, routed, abort, from: routed ? performance.now() : 0, loaded: start(abort.signal) };
    job = mine;
    mine.loaded.then((at) => {
      if (job !== mine) return;
      if (!routed && refused()) {
        setTimeout(() => { if (job === mine) send({ type: 'refused' }); }, CHECK_GRACE_MS);
        return;
      }
      on = target?.url || null;
      send({ type: 'ready', target, routed, ms: Math.round(at - mine.from) });
    });
    return mine;
  }

  /** This document was loaded for `target`, or as a parking page if null. */
  function fromLoad(target) {
    if (family !== 'x') begin(target, false, settled);
    // X can be sent on as soon as its first screen is up. Signed out, that is a
    // welcome page without the app behind it, which only its title gives away.
    else begin(target, false, (signal) => when(() => refused() || (target ? arrived(target) : appIsUp() || !/^X?$/.test(plainTitle())), signal));
  }

  /** Ask X's own router to go to `target`, keeping the page alive. The address
   * is replaced, not added, so Back behaves as in a brand-new tab. */
  function route(target) {
    const before = { title: plainTitle(), refusal: refusal(), on };
    const mine = begin(target, true, (signal) => when(() => arrived(target, before), signal));
    const url = new URL(target.url);
    history.replaceState({ ...history.state, key: Math.random().toString(36).slice(2, 10) }, '', url.pathname + url.search);
    dispatchEvent(new PopStateEvent('popstate', { state: history.state }));
    // Never reload a page someone may be reading. It is only safe while it is
    // hidden, or if X plainly ignored us and still shows the old page.
    const ignored = () => plainTitle() === before.title && L.same(location.href, target.url);
    const watchdog = setInterval(() => {
      const waited = performance.now() - mine.from;
      if (job !== mine) clearInterval(watchdog);
      else if (waited > ROUTE_GIVE_UP_MS && !isHidden() && !ignored()) { clearInterval(watchdog); mine.abort.abort(); }
      else if (waited > (isHidden() ? ROUTE_GIVE_UP_MS : ROUTE_IGNORED_MS) && (isHidden() || ignored())) {
        clearInterval(watchdog);
        if (ignored()) send({ type: 'ignored' });
        location.replace(target.url);
      }
    }, 250);
    mine.loaded.then(() => clearInterval(watchdog));
  }

  /** The user is here: note when they could first see the loaded page. */
  async function timeIt() {
    const mine = job;
    const visibility = () => new Promise((r) => document.addEventListener('visibilitychange', r, { once: true }));
    const asked = performance.now();
    if (isHidden()) await visibility();
    // Took too long: they had already gone elsewhere, and only now came back.
    if (performance.now() - asked > REVEAL_MAX_MS) { send({ type: 'shown', skip: true }); return; }
    const left = visibility().then(() => null);
    const painted = new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(performance.now()))));
    // Someone who looks away before it is done has stopped waiting; no number
    // taken after that would mean anything.
    const times = await Promise.race([Promise.all([painted, mine.loaded]), left]);
    if (job !== mine) return;
    if (!times) { send({ type: 'shown', skip: true }); return; }
    if (!mine.routed && refused()) { send({ type: 'shown', refused: true }); return; }
    const at = Math.round(Date.now() - performance.now() + Math.max(...times));
    send({ type: 'shown', at, routed: mine.routed, ms: Math.round(times[1] - mine.from) });
  }

  /* A background tab is marked in its own session storage. If Chrome restarts
   * and brings the tab back, the mark is how Turbo knows to tidy it away, and
   * that a tab without one is the user's. Being looked at removes it. */
  const MARK = 'trench-turbo-background-tab';
  const mark = {
    get: () => { try { return sessionStorage.getItem(MARK) === '1'; } catch { return false; } },
    set: () => { try { sessionStorage.setItem(MARK, '1'); } catch { /* storage blocked */ } },
    clear: () => { try { sessionStorage.removeItem(MARK); } catch { /* storage blocked */ } },
  };

  /** The second half of a double-click must not press something on this page. */
  function ignoreDoubleClick() {
    const stop = (event) => { if (event.isTrusted) { event.preventDefault(); event.stopImmediatePropagation(); } };
    const kinds = ['pointerdown', 'mousedown', 'mouseup', 'click'];
    for (const kind of kinds) addEventListener(kind, stop, true);
    setTimeout(() => { for (const kind of kinds) removeEventListener(kind, stop, true); }, DOUBLE_CLICK_MS);
  }

  function inBackground() {
    if (!isHidden()) return;
    mark.set();
    document.addEventListener('visibilitychange', () => { mark.clear(); ignoreDoubleClick(); }, { once: true });
  }

  chrome.runtime.onMessage.addListener((message, _sender, reply) => {
    if (message?.type === 'there?') reply(true);
    else if (message?.type === 'route') {
      const url = new URL(message.target.url);
      if (url.origin !== location.origin || (family === 'x' && document.readyState === 'loading')) { reply({ ok: false }); return; }
      reply({ ok: true });
      if (family === 'x' && !message.reload && appIsUp()) route(message.target);
      else location.replace(url.href); // an ordinary load, but Back will not lead to pages nobody saw
    } else if (message?.type === 'shown?' && job?.target && L.same(job.target.url, message.target.url)) {
      timeIt(); // a page still on its way out must not answer for the next one
    }
  });

  if (!isHidden()) mark.clear();
  let hello;
  try { hello = chrome.runtime.sendMessage({ type: 'hello', url: location.href, marked: mark.get() }); } catch { return; }
  hello.then((role) => {
    if (!role) return;
    if (role.role === 'lane') inBackground();
    if (job) return; // asked to move before this answer came
    fromLoad(role.target);
    if (role.role === 'shown') timeIt();
  }).catch(() => {});
})();
