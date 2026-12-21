import test from 'node:test';
import assert from 'node:assert/strict';
import { analysisRate, FAST_FPS } from './mediaLimits';

test('long recordings are analyzed at the faster rate unless every frame is asked for', () => {
  assert.equal(analysisRate(60e6, false, 30), undefined);
  assert.equal(analysisRate(307e6, false, 29.97), FAST_FPS);
  assert.equal(analysisRate(307e6, true, 29.97), undefined);
  // A recording filmed at about the faster rate already has nothing to skip.
  assert.equal(analysisRate(307e6, false, 15), undefined);
  assert.equal(analysisRate(307e6, false, null), FAST_FPS);
});
