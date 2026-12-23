import assert from 'node:assert/strict';
import { test } from 'node:test';
import '../../extension/src/aim.js';

const run = (points) => { const a = globalThis.TurboAim.create(); for (const p of points) a.add(...p); return a.ahead(200); };

test('a straight, deliberate move is extended', () => {
  const p = run([[0, 0, 0], [10, 5, 10], [20, 10, 20], [30, 15, 30]]);
  assert.ok(Math.abs(p.x - 230) < 1 && Math.abs(p.y - 115) < 1, JSON.stringify(p));
});
test('resting, flicking, turning and too few points say nothing', () => {
  assert.equal(run([[0, 0, 0], [1, 0, 50], [2, 0, 100]]), null, 'resting');
  assert.equal(run([[0, 0, 0], [500, 0, 10], [1000, 0, 20]]), null, 'flick');
  assert.equal(run([[0, 0, 0], [20, 0, 10], [40, 0, 20], [40, 20, 30], [40, 40, 40]]), null, 'turn');
  assert.equal(run([[0, 0, 0], [10, 0, 10]]), null, 'too few');
  assert.equal(run([[0, 0, 5], [10, 0, 5], [20, 0, 5]]), null, 'no time passed');
});
test('old movement is forgotten', () => {
  assert.equal(run([[0, 0, 0], [10, 0, 10], [20, 0, 20], [20, 0, 400]]), null);
});
