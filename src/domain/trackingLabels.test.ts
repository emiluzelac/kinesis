import assert from 'node:assert/strict';
import test from 'node:test';
import { shoulderLabel, handLabel, coverageRows } from './trackingLabels';
import { trackFixture, SECOND } from './evaluationFixtures';

test('missing shoulders differ from a detected pair with an uncertain angle', () => {
  assert.equal(shoulderLabel(false, null), 'Not tracked');
  assert.equal(shoulderLabel(true, null), 'Unclear');
  assert.equal(shoulderLabel(true, 0), 'Nearly level');
  assert.equal(shoulderLabel(true, 5.6), 'Tilted');
  assert.equal(handLabel(0, true), 'None tracked');
  assert.equal(handLabel(1, false), 'Unclear');
  assert.equal(handLabel(1, true), 'One tracked');
  assert.equal(handLabel(2, true), 'Two tracked');
});

test('coverage separates hand landmarks from wrist estimates without inventing data for older runs', () => {
  const t = trackFixture();
  const coverage = { usable_face_us: 60 * SECOND, usable_body_us: 0, usable_hand_us: 0, total_subject_us: 60 * SECOND };
  const rows = () => coverageRows(coverage, [t], n => String(n / SECOND) + ' s').map(c => [c.label, c.duration]);
  assert.deepEqual(rows(), [['Face','60 s'], ['Shoulders','Not tracked'], ['Wrists','No data']]);
  t.tracking = { shoulder_pair: false, hand_us: 0 };
  assert.deepEqual(rows(), [['Face','60 s'], ['Shoulders','Not tracked'], ['Hands','None tracked']]);
  t.tracking.shoulder_pair = true;
  assert.equal(rows()[1][1], 'Unclear');
  coverage.usable_body_us = 20 * SECOND;
  coverage.usable_hand_us = 10 * SECOND;
  assert.deepEqual(rows().slice(1), [['Shoulders','20 s'], ['Hands','None tracked'], ['Wrists','10 s']]);
  t.tracking.hand_us = 8 * SECOND;
  assert.deepEqual(rows().slice(2), [['Hands','8 s'], ['Wrists','10 s']]);
});

test('overlapping linked tracks never double count hand time', () => {
  const a = trackFixture(), b = trackFixture('another');
  a.tracking = b.tracking = { shoulder_pair: true, hand_us: 45 * SECOND };
  const rows = coverageRows({ usable_face_us: 60 * SECOND, usable_body_us: 60 * SECOND,
    usable_hand_us: 30 * SECOND, total_subject_us: 60 * SECOND }, [a,b], String);
  assert.ok(rows.every(r => r.fraction <= 1));
  assert.deepEqual(rows.map(r => r.label), ['Face', 'Shoulders', 'Wrists']);
});
