import test from 'node:test';
import assert from 'node:assert/strict';
import { holdForTracking } from './playbackHold';

const at = (o: Partial<Parameters<typeof holdForTracking>[0]>) => holdForTracking({
  holding: false, positionUs: 0, readyUs: 5_000_000, durationUs: 40_000_000, frameUs: 33_367, rate: 1, ...o });

test('playback runs while tracked frames are ahead and holds before they run out', () => {
  assert.equal(at({ positionUs: 1_000_000 }), false);
  assert.equal(at({ positionUs: 4_900_000 }), true);
  assert.equal(at({ positionUs: 9_000_000 }), true);
});
test('a held video waits for a useful lead instead of stuttering frame by frame', () => {
  assert.equal(at({ holding: true, positionUs: 4_000_000 }), true);
  assert.equal(at({ holding: true, positionUs: 2_900_000 }), false);
});
test('low frame rates hold while a tracked frame is still on screen', () => {
  assert.equal(at({ positionUs: 4_700_000, frameUs: 166_667 }), true);
});
test('faster playback needs a longer lead', () => {
  assert.equal(at({ positionUs: 4_750_000, rate: 2 }), true);
  assert.equal(at({ holding: true, positionUs: 2_900_000, rate: 2 }), true);
});
test('once the end is tracked nothing holds', () => {
  assert.equal(at({ holding: true, positionUs: 39_900_000, readyUs: 40_000_000 }), false);
  assert.equal(at({ holding: true, positionUs: 39_900_000, readyUs: 39_966_633 }), false);
});
