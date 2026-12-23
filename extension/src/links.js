/* Which links Turbo handles, and what each one is.
 *
 * Loaded by the worker, by both content scripts and by the popup, so all four
 * always agree. Anything not matched here is left completely alone: an unknown
 * link must behave as if the extension were not installed.
 */
(() => {
  'use strict';
  if (globalThis.TurboLinks) return;

  // Solana addresses are base58, EVM ones are hex. The terminals trade both.
  const ADDRESS = '(?:0x[0-9a-fA-F]{40,64}|[1-9A-HJ-NP-Za-km-z]{32,44})';
  const END = '(?:$|[/?#])';

  /* route: how a tab that is already open gets to a new page.
   *   'inplace'  the site's own router can be asked to go there (no reload)
   *   'load'     an ordinary page load in the background tab
   * park: a page to keep open before any link is hovered. Only for sites where
   *   starting the app is most of the wait.
   */
  const FAMILIES = {
    x: { label: 'X', what: 'Posts, profiles and communities', route: 'inplace', park: 'https://x.com/home' },
    pumpfun: { label: 'pump.fun', what: 'Coin pages', route: 'load', park: null },
    solscan: { label: 'Solscan', what: 'Tokens, wallets and transactions', route: 'load', park: null },
    dexscreener: { label: 'DEX Screener', what: 'Pair pages', route: 'load', park: null },
    gmgn: { label: 'GMGN', what: 'Token pages', route: 'load', park: null },
  };

  const HOSTS = [
    ['x', /^(?:(?:www|mobile)\.)?(?:x|twitter)\.com$/],
    ['pumpfun', /^(?:www\.)?pump\.fun$/],
    ['solscan', /^(?:www\.)?solscan\.io$/],
    ['dexscreener', /^(?:www\.)?dexscreener\.com$/],
    ['gmgn', /^(?:www\.)?gmgn\.ai$/],
  ];

  function familyOfHost(hostname) {
    const h = String(hostname || '').toLowerCase();
    const hit = HOSTS.find(([, re]) => re.test(h));
    return hit ? hit[0] : null;
  }

  // First path segments on X that are app screens rather than people.
  const X_SCREENS = new Set(['home', 'explore', 'notifications', 'messages', 'compose', 'settings', 'search',
    'hashtag', 'i', 'intent', 'share', 'login', 'logout', 'signup', 'account', 'about', 'tos', 'privacy',
    'jobs', 'download', 'help', 'follower_requests', 'communities', 'places', 'topics']);

  function classifyX(url) {
    const path = url.pathname;
    const canonical = 'https://x.com' + path + url.search;
    if (/^\/i\/communities\/\d+/.test(path)) return { kind: 'community', url: canonical };
    if (/^\/search\/?$/.test(path) && url.searchParams.get('q')) return { kind: 'search', url: canonical };
    const post = /^\/(?:i\/web|([A-Za-z0-9_]{1,15}))\/status(?:es)?\/(\d+)/.exec(path);
    if (post) {
      if (post[1] && X_SCREENS.has(post[1].toLowerCase())) return null;
      return { kind: 'post', id: post[2], url: canonical };
    }
    const who = /^\/([A-Za-z0-9_]{1,15})\/?$/.exec(path);
    if (who && !X_SCREENS.has(who[1].toLowerCase())) return { kind: 'profile', id: who[1].toLowerCase(), url: canonical };
    return null;
  }

  // One path test per site. Only pages named here count; wallet, portfolio and
  // settings pages on the same hosts never match.
  const PAGES = {
    pumpfun: [['coin', new RegExp('^/(?:coin/)?' + ADDRESS + END)]],
    solscan: [['token', new RegExp('^/token/' + ADDRESS + END)], ['wallet', new RegExp('^/(?:account|address)/' + ADDRESS + END)],
      ['transaction', /^\/tx\/[1-9A-HJ-NP-Za-km-z]{43,96}(?:$|[/?#])/]],
    dexscreener: [['pair', new RegExp('^/[a-z0-9]+/' + ADDRESS + END)]],
    gmgn: [['token', new RegExp('^/[a-z0-9]+/token/(?:[A-Za-z0-9]+_)?' + ADDRESS + END)]],
  };
  const ORIGIN = {
    pumpfun: 'https://pump.fun', solscan: 'https://solscan.io', dexscreener: 'https://dexscreener.com',
    gmgn: 'https://gmgn.ai',
  };

  /** { family, kind, url, id? } for a link Turbo handles, otherwise null. */
  function classify(href, base) {
    let url;
    try { url = new URL(href, base); } catch { return null; }
    if (url.protocol !== 'https:' || url.port || url.username) return null;
    const family = familyOfHost(url.hostname);
    if (!family) return null;
    if (family === 'x') {
      const x = classifyX(url);
      return x && { family, ...x };
    }
    const page = PAGES[family].find(([, re]) => re.test(url.pathname));
    return page ? { family, kind: page[0], url: ORIGIN[family] + url.pathname + url.search } : null;
  }

  /** Do two addresses show the same page? Ignores the fragment, a trailing
   * slash, and which of X's two names was used. */
  function same(a, b) {
    try {
      const ua = new URL(a);
      const ub = new URL(b);
      const trim = (u) => u.pathname.replace(/\/+$/, '') + u.search;
      const fa = familyOfHost(ua.hostname);
      return (fa ? fa === familyOfHost(ub.hostname) : ua.host === ub.host) && trim(ua) === trim(ub);
    } catch { return false; }
  }

  const DEFAULTS = Object.freeze({
    on: true, dot: true,
    x: true, pumpfun: true, solscan: true, dexscreener: true, gmgn: true,
  });

  /** Is this family switched on? */
  const enabled = (settings, family) => {
    const s = { ...DEFAULTS, ...settings };
    return s.on && Object.hasOwn(FAMILIES, family) && s[family] === true;
  };

  /** Would this background tab beat a normal click on this link? The page uses
   * this to decide whether to take the click, the worker to honour it. */
  function canOpen(lane, target) {
    if (!lane) return false;
    if (lane.url && same(lane.url, target.url)) return true;
    return FAMILIES[target.family].route === 'inplace' && lane.phase !== 'boot';
  }

  // Where Turbo works from. Coin pages on the terminals themselves are never
  // touched: they can place orders, and the terminals already move between them
  // without a page load.
  const TERMINAL_URLS = ['https://axiom.trade/*', 'https://trade.padre.gg/*'];

  globalThis.TurboLinks = { FAMILIES, DEFAULTS, TERMINAL_URLS, classify, same, familyOfHost, enabled, canOpen };
})();
