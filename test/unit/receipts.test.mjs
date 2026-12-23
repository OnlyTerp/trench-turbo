import assert from 'node:assert/strict';
import { test } from 'node:test';
import '../../extension/src/receipts.js';

const { add, summary, median, MAX } = globalThis.TurboReceipts;
const r = (wait, how = 'ready', load = 1500) => ({ t: 1, family: 'x', kind: 'post', how, wait, load });

test('median', () => {
  assert.equal(median([]), null);
  assert.equal(median([9, 1, 5]), 5);
  assert.equal(median([1, 3, 5, 100]), 4);
});

test('refuses numbers that cannot be real', () => {
  for (const bad of [r(-1), r(NaN), r(undefined), r(1e9), r(5, 'ready', -3), r(5, 'magic'), null]) assert.deepEqual(add([], bad), []);
  assert.equal(add(undefined, r(40)).length, 1);
});

test('keeps no addresses', () => {
  const [kept] = add([], { ...r(40), url: 'https://x.com/a/status/1', id: '1' });
  assert.deepEqual(Object.keys(kept).sort(), ['family', 'how', 'kind', 'load', 't', 'wait']);
});

test('keeps only the newest', () => {
  let list = [];
  for (let i = 0; i < MAX + 10; i++) list = add(list, r(i));
  assert.equal(list.length, MAX);
  assert.equal(list.at(-1).wait, MAX + 9);
});

test('ordinary opens never flatter or spoil the headline', () => {
  const s = summary([r(40), r(2000, 'cold', 2000), r(60), r(500, 'early')]);
  assert.equal(s.wait, 60);
  assert.equal(s.count, 3);
  assert.equal(s.cold, 1);
  assert.deepEqual(s.recent.map((v) => v.wait), [500, 60, 40], 'newest first');
});

test('nothing yet', () => {
  assert.deepEqual(summary(undefined), { count: 0, cold: 0, wait: null, load: null, coldWait: null, recent: [] });
});
