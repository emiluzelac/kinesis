import test from 'node:test';
import assert from 'node:assert/strict';
import { adjacentFrameTimestamp, geometryAtPresentationTime } from './frameNavigation';
import type { AssetGeometryTrack } from './schema';

test('frame steps follow a variable-rate decoded index rather than nominal fps', () => {
  const pts = [0, 16_667, 66_667, 100_000];
  assert.equal(adjacentFrameTimestamp(pts, 0, 1), 16_667);
  assert.equal(adjacentFrameTimestamp(pts, 16_667, 1), 66_667);
  assert.equal(adjacentFrameTimestamp(pts, 66_667, -1), 16_667);
  assert.equal(adjacentFrameTimestamp([], 0, 1), null);
});

test('overlays never bridge a missing interval, failed sample, or unverified live clock', () => {
  const frame = { timestamp_us: 0, frame_duration_us: 30_000, sample_status: 'processed', timestamp_provenance: 'decoded_pts', persons: [] };
  const track = { samples: [frame, { ...frame, timestamp_us: 100_000, sample_status: 'model_failure' }, { ...frame, timestamp_us: 200_000, timestamp_provenance: 'unverified' }] } as unknown as AssetGeometryTrack;
  assert.equal(geometryAtPresentationTime(track, 29_999), frame);
  assert.equal(geometryAtPresentationTime(track, 30_000), null);
  assert.equal(geometryAtPresentationTime(track, 60_000), null);
  assert.equal(geometryAtPresentationTime(track, 100_000), null);
  assert.equal(geometryAtPresentationTime(track, 200_000), null);
});
