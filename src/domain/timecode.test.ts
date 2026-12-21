import test from 'node:test';
import assert from 'node:assert/strict';
import { crossesShotBoundary, formatIntervalUs, formatTimecodeUs, isValidInterval, unionDurationUs, signedSecondsToUs, signedUsToSeconds, mapRelationshipTimeUs } from './timecode';
import { relationshipFixture, SECOND } from './evaluationFixtures';

test('source intervals are nonnegative and half-open', () => {
  assert.equal(formatTimecodeUs(12_900_000), '00:00:12.900');
  assert.equal(formatIntervalUs({ start_us: 12_000_000, end_us: 12_900_000 }), '[00:00:12.000, 00:00:12.900)');
  assert.equal(isValidInterval({ start_us: 100, end_us: 100 }), false); assert.equal(isValidInterval({ start_us: -1, end_us: 500 }), false);
  assert.equal(crossesShotBoundary({ start_us: 4, end_us: 7 }, [5]), true); assert.equal(crossesShotBoundary({ start_us: 4, end_us: 5 }, [5]), false);
  assert.equal(unionDurationUs([{ start_us: 2, end_us: 6 }, { start_us: 4, end_us: 8 }, { start_us: 10, end_us: 12 }]), 8);
});

test('R21: signed offsets preserve negative values and reject invalid numbers', () => {
  assert.equal(signedSecondsToUs(-5), -5 * SECOND); assert.equal(signedUsToSeconds(-5 * SECOND), -5);
  assert.throws(() => signedSecondsToUs(Number.NaN)); assert.throws(() => signedSecondsToUs(Infinity)); assert.throws(() => signedUsToSeconds(0.1));
});

test('R21: reversing source/target inverts both offset and drift', () => {
  const relationship = relationshipFixture('same_event_view');
  assert.equal(mapRelationshipTimeUs(relationship, 'a', 'b', 10 * SECOND), 15 * SECOND);
  assert.equal(mapRelationshipTimeUs(relationship, 'b', 'a', 10 * SECOND), 5 * SECOND);
  relationship.sync_offset_us = -5 * SECOND;
  assert.equal(mapRelationshipTimeUs(relationship, 'a', 'b', 10 * SECOND), 5 * SECOND);
  relationship.sync_drift_ppm = 1000;
  const target = mapRelationshipTimeUs(relationship, 'a', 'b', 10 * SECOND)!;
  assert.equal(mapRelationshipTimeUs(relationship, 'b', 'a', target), 10 * SECOND);
});

test('unknown alignment is never silently treated as zero offset', () => {
  const relationship = relationshipFixture('same_event_view'); relationship.sync_offset_us = null;
  assert.equal(mapRelationshipTimeUs(relationship, 'a', 'b', 10 * SECOND), null);
  assert.equal(mapRelationshipTimeUs(undefined, 'a', 'b', 10 * SECOND), null);
  relationship.sync_offset_us = 0; assert.equal(mapRelationshipTimeUs(relationship, 'a', 'c', 10 * SECOND), null);
});
