import assert from 'node:assert/strict';
import { test } from 'node:test';
import '../../extension/src/links.js';

const { classify, same, enabled, canOpen, FAMILIES } = globalThis.TurboLinks;
const SOL = 'So11111111111111111111111111111111111111112';
const EVM = '0x' + 'aB'.repeat(20);
const kind = (href) => { const t = classify(href); return t && `${t.family}:${t.kind}`; };

test('knows the pages worth loading ahead', () => {
  for (const [href, want] of [
    ['https://x.com/alon/status/1234567890', 'x:post'],
    ['https://twitter.com/alon/statuses/1234567890?s=20', 'x:post'],
    ['https://x.com/i/web/status/1234567890', 'x:post'],
    ['https://x.com/alon', 'x:profile'],
    ['https://x.com/i/communities/1234567890', 'x:community'],
    [`https://x.com/search?q=${SOL}`, 'x:search'],
    [`https://pump.fun/coin/${SOL}`, 'pumpfun:coin'],
    [`https://pump.fun/${SOL}`, 'pumpfun:coin'],
    [`https://solscan.io/token/${SOL}`, 'solscan:token'],
    [`https://solscan.io/account/${SOL}`, 'solscan:wallet'],
    [`https://solscan.io/tx/${'5'.repeat(88)}`, 'solscan:transaction'],
    [`https://dexscreener.com/solana/${SOL}`, 'dexscreener:pair'],
    [`https://dexscreener.com/base/${EVM}`, 'dexscreener:pair'],
    [`https://gmgn.ai/sol/token/${SOL}`, 'gmgn:token'],
    [`https://gmgn.ai/sol/token/ref123_${SOL}`, 'gmgn:token'],
  ]) assert.equal(kind(href), want, href);
});

test('leaves everything else alone', () => {
  for (const href of [
    'https://x.com/', 'https://x.com/home', 'https://x.com/settings/account', 'https://x.com/messages', 'https://x.com/logout',
    'https://x.com/intent/post?text=hi', 'https://x.com/search', 'https://x.com/alon/followers',
    'https://pump.fun/create', 'https://pump.fun/profile/alon', 'https://solscan.io/', 'https://dexscreener.com/solana',
    `https://axiom.trade/meme/${SOL}`, `https://trade.padre.gg/trade/solana/${SOL}`, 'https://axiom.trade/portfolio', 'https://axiom.trade/pulse', `https://axiom.trade/withdraw/${SOL}`, 'https://trade.padre.gg/settings',
    `http://pump.fun/coin/${SOL}`, `https://pump.fun:8443/coin/${SOL}`, `https://me:pw@pump.fun/coin/${SOL}`,
    `https://pump.fun.evil.com/coin/${SOL}`, `https://evil.com/https://pump.fun/coin/${SOL}`, `https://xx.com/alon/status/1`,
    'javascript:alert(1)', 'mailto:a@b.c', '', null, undefined, '::',
  ]) assert.equal(classify(href), null, String(href));
});

test('both names of X are one address', () => {
  assert.equal(classify('https://mobile.twitter.com/a/status/12').url, 'https://x.com/a/status/12');
  assert.ok(same('https://twitter.com/a/status/12/', 'https://x.com/a/status/12#top'));
  assert.ok(!same('https://x.com/a/status/12', 'https://x.com/a/status/13'));
  assert.ok(!same('https://x.com/search?q=a', 'https://x.com/search?q=b'));
  assert.ok(!same(`https://pump.fun/${SOL}`, `https://solscan.io/${SOL}`));
  assert.ok(!same('nonsense', 'nonsense'));
});

test('switches', () => {
  assert.ok(enabled({}, 'x'));
  assert.ok(!enabled({ on: false }, 'x'));
  assert.ok(!enabled({ x: false }, 'x'));
  assert.ok(!enabled({}, 'toString'));
});

test('a click is taken only when that is faster', () => {
  const post = classify('https://x.com/a/status/12');
  const other = 'https://x.com/a/status/13';
  assert.ok(!canOpen(undefined, post));
  assert.ok(!canOpen({ phase: 'boot', url: null }, post));
  assert.ok(canOpen({ phase: 'idle', url: null }, post));
  assert.ok(canOpen({ phase: 'load', url: other }, post));
  const scan = classify(`https://solscan.io/token/${SOL}`);
  assert.ok(canOpen({ phase: 'load', url: scan.url }, scan), 'already on its way there');
  assert.ok(!canOpen({ phase: 'ready', url: `https://solscan.io/token/${EVM}` }, scan), 'would be an ordinary load anyway');
});

test('every site is described for the popup', () => {
  for (const f of Object.values(FAMILIES)) assert.ok(f.label && f.what && ['inplace', 'load'].includes(f.route));
});
