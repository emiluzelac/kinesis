import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assetFixture, evaluationWorkspace, relationshipFixture } from './evaluationFixtures';
import { alignAnchors, mapRelationshipTimeUs } from './timecode';
import { pauseState } from './practiceLive';
import {
  blankTurn,
  channelStats,
  delivery,
  emptySheet,
  followUps,
  freezeReview,
  shareableMoments,
  newPractice,
  nextGap,
  parseCaptions,
  readMoments,
  second,
  suggestion,
  validatePractice,
  type AudioData,
  type Turn,
} from './practice';

function audio(gap = 12): AudioData {
  return {
    id: 'mix',
    source: 'fixture',
    complete: true,
    through: 43.3 * second,
    mix: Array.from({ length: gap + 2 }, (_, i) => ({
      start_us: 41900000 + i * 100000,
      end_us: 42000000 + i * 100000,
      speech: i === 0 || i === gap + 1,
      db: -45,
      pitch_hz: null,
    })),
  };
}
const question: Turn = {
  ...blankTurn,
  id: 'turn',
  start: 39 * second,
  end: 42 * second,
  quote: 'Which terms matter the most?',
  confirmed: true,
};
test('a mixed gap is timed, and only a confirmed self resumption is compared with the target', () => {
  const gap = nextGap(question.end, audio());
  assert.equal(gap.duration, 1.2);
  assert.equal(gap.candidate, undefined);
  for (const next of ['unknown', 'both', 'other'] as const)
    assert.doesNotMatch(suggestion({ ...question, next }, gap, 4), /before your practice target/);
  assert.match(suggestion({ ...question, next: 'self' }, gap, 4), /2.8 seconds/);
  assert.equal(nextGap(question.end, audio(4)).status, 'brief');
  assert.equal(nextGap(question.end, audio(5)).status, 'measured');
  assert.equal(nextGap(question.end + 200001, audio()).status, 'unavailable');
});
test('uncertain boundaries, cuts, missing bins and trailing quiet never invent a pause', () => {
  const a = audio();
  assert.equal(nextGap(question.end, a, [question.end + 50000]).status, 'unavailable');
  a.mix.splice(5, 1);
  assert.equal(nextGap(question.end, a).status, 'unavailable');
  const b = audio();
  b.mix.pop();
  assert.equal(nextGap(question.end, b).status, 'unavailable');
  const c = audio();
  c.mix[2].speech = true;
  assert.equal(nextGap(question.end, c).status, 'unavailable');
});
test('no agreement or pressure decision from negation, quotes, missing fields or a single frame', () => {
  const w = evaluationWorkspace();
  for (const quote of ['I did not say yes.', 'She said “sure”.', 'Sure, that works.', '']) {
    const p = newPractice(w.assets[0], emptySheet);
    p.turns = [{ ...question, kind: 'Reply', speaker: 'other', quote, confirmed: false }];
    const [item] = readMoments(p, w.assets[0], w);
    assert.equal(item.motion.length, 0);
    assert.doesNotMatch(item.advice, /agreement|pressure|counterfeit|skeptic|dishonest/i);
    assert.equal(item.delivery.length, 0);
  }
});
test('isolated channel order matters, duplicates and missing time are kept separate', () => {
  const a = audio();
  const left = a.mix.map((b, i) => ({ ...b, speech: i < 6 })),
    right = a.mix.map((b, i) => ({ ...b, speech: i > 7 }));
  const pair: NonNullable<AudioData['pair']> = [left, right];
  assert.equal(channelStats(pair, 2 * second).unreliable, false);
  assert.equal(channelStats(pair, 2 * second).unknown, 600000);
  assert.equal(channelStats([left, left], 2 * second).unreliable, true);
  assert.equal(nextGap(question.end, { ...a, pair, me: 0 }).candidate, 'other');
  assert.equal(nextGap(question.end, { ...a, pair, me: 1 }).candidate, 'self');
});
test('pace includes internal pauses and requires confirmed self words and time', () => {
  const p = newPractice(assetFixture(), emptySheet);
  assert.match(delivery(question, p).join(''), /100 words per minute/);
  for (const t of [
    { ...question, confirmed: false },
    { ...question, speaker: 'other' as const },
    { ...question, start: question.end },
  ])
    assert.deepEqual(delivery(t, p), []);
});
test('VTT offsets, validation and inert cue text', () => {
  const cue = 'WEBVTT\n\nline number\n00:01.000 --> 00:02.600\n<v Bob>I said yes.</v>';
  assert.deepEqual(parseCaptions(cue, 1, 4 * second), [
    { source: 'WebVTT', start: 2000000, end: 3600000, text: 'I said yes.' },
  ]);
  for (const bad of [cue + '\n\nmalformed', cue.replace('01.000', '03.100'), ''])
    assert.throws(() => parseCaptions(bad, 0, 5 * second));
  assert.throws(() => parseCaptions(cue, -2, 4 * second));
});
test('only the matched visible track and current decoded evidence can accompany the turn', () => {
  const w = evaluationWorkspace(),
    a = w.assets[0],
    p = newPractice(a, emptySheet);
  const event = w.observations[0];
  event.evidence_refs[0].timestamp_provenance = 'decoded_pts';
  event.reason_codes = ['uncalibrated_raw_output'];
  const t: Turn = {
    ...question,
    start: 4 * second,
    end: 7 * second,
    trackRole: 'other',
    track: 'track-a',
    run: 'run-a',
  };
  p.turns = [t];
  const read = () => readMoments(p, a, w)[0].motion;
  assert.equal(read().length, 1);
  assert.match(read()[0].text, /left/);
  t.trackRole = 'unknown';
  assert.equal(read().length, 0);
  t.trackRole = 'other';
  w.tracks[0].association_status = 'crossing_unresolved';
  assert.equal(read().length, 0);
  w.tracks[0].association_status = 'continuous';
  a.manual_cut_timestamps_us = [5500000];
  assert.equal(read().length, 0);
  a.manual_cut_timestamps_us = [];
  event.review_status = 'rejected';
  assert.equal(read().length, 0);
  event.review_status = 'confirmed';
  a.current_analysis_run_id = 'new';
  assert.equal(read().length, 0);
});
test('versions preserve corrections, follow-up export includes only selected fields', () => {
  const w = evaluationWorkspace(),
    a = w.assets[0],
    p = newPractice(a, { ...emptySheet, floor: 'PRIVATE' });
  p.turns = [{ ...question, action: 'Send dates', owner: 'Alex', pin: 'SECRET' }];
  const moments = readMoments(p, a, w, audio());
  const v = freezeReview(p, a, moments);
  p.turns[0].action = 'Changed';
  assert.equal(v.moments[0].turn.action, 'Send dates');
  assert.deepEqual(followUps(v.moments, []), []);
  assert.deepEqual(shareableMoments(v.moments, []), []);
  assert.doesNotMatch(
    JSON.stringify(shareableMoments(v.moments, ['turn'])),
    /SECRET|PRIVATE|Which terms|Send dates/,
  );
  assert.deepEqual(followUps(v.moments, ['turn']), [
    { action: 'Send dates', owner: 'Alex', at: 39 * second, due: '' },
  ]);
  assert.throws(() => validatePractice({ ...p, assetId: 'different' }, a));
  assert.throws(() => validatePractice({ ...p, turns: [{ ...question, end: 61 * second }] }, a));
});
test('one manual timer can start immediately, repeat independently of cards, and fail closed', () => {
  for (const elapsed of [0, 0.2, 1.2, 1.233, 3.9]) assert.equal(pauseState(elapsed, 4, true), 'waiting');
  assert.equal(pauseState(4, 4, true), 'target');
  assert.equal(pauseState(7, 0, true), 'waiting');
  assert.equal(pauseState(7, 0, true, [false, true]), 'other');
  assert.equal(pauseState(5, 4, false), 'unavailable');
  assert.equal(pauseState(1, 4, true, [false, true]), 'other');
  assert.equal(pauseState(1, 4, true, [true, false]), 'self');
  assert.equal(pauseState(1, 4, true, [true, true]), 'overlap');
});
test('two anchors recover offset and drift in either direction and reject invalid times', () => {
  const { offset, ppm } = alignAnchors(['0', '1', '50', '51.1'], 60 * second, 60 * second, 30);
  const relation = { ...relationshipFixture('same_event_view'), sync_offset_us: offset, sync_drift_ppm: ppm };
  assert.equal(mapRelationshipTimeUs(relation, 'a', 'b', 50 * second), 51100000);
  assert.equal(mapRelationshipTimeUs(relation, 'b', 'a', 51100000), 50000000);
  assert.throws(() => alignAnchors(['0', '1', '0', '2'], 60 * second, 60 * second, 10));
  assert.throws(() => alignAnchors(['0', '1', '50', '61'], 60 * second, 60 * second, 10));
  assert.throws(() => alignAnchors(['0', '1', '50', '51'], 60 * second, 60 * second, null));
});
