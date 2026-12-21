import test from 'node:test';
import assert from 'node:assert/strict';
import { computeInterAnnotatorAgreement, computeIntervalIoU, evaluateValidationStudy } from './validationMetrics';
import { SCHEMA_VERSION, type Review } from './schema';
import { evaluationWorkspace, observationFixture, trackFixture, SECOND, FIXTURE_DATE } from './evaluationFixtures';

function oneSource() { const state = evaluationWorkspace(); state.assets = [state.assets[0]]; state.observations = []; return state; }
const metric = (state: ReturnType<typeof evaluationWorkspace>) => evaluateValidationStudy(state, 'locked_evaluation').per_event.find((row) => row.event_definition_id === 'head_turn:v1')!;
const reference = (id = 'reference', track = 'track-a', start = 5 * SECOND, end = 6 * SECOND) => observationFixture(id, 'a', track, 'human_annotation', start, end);

test('temporal IoU respects half-open boundaries and rejects invalid intervals', () => {
  assert.equal(computeIntervalIoU({ start_us: 0, end_us: 2 }, { start_us: 1, end_us: 3 }), 1 / 3);
  assert.equal(computeIntervalIoU({ start_us: 0, end_us: 1 }, { start_us: 1, end_us: 2 }), 0);
  assert.equal(computeIntervalIoU({ start_us: 4, end_us: 2 }, { start_us: 1, end_us: 3 }), 0);
});

test('correct person/value matches give timing metrics without a scientific gate pass', () => {
  const state = oneSource();
  state.observations = [reference('h1', 'track-a', 5 * SECOND, 7 * SECOND), reference('h2', 'track-a', 20 * SECOND, 22 * SECOND),
    observationFixture('a1', 'a', 'track-a', 'automated_measurement', 5.1 * SECOND, 7.05 * SECOND),
    observationFixture('a2', 'a', 'track-a', 'automated_measurement', 20.1 * SECOND, 22.15 * SECOND)];
  const report = evaluateValidationStudy(state, 'locked_evaluation'), row = metric(state);
  assert.equal(row.true_positives, 2); assert.equal(row.false_positives, 0); assert.equal(row.false_negatives, 0);
  assert.equal(row.precision, 1); assert.equal(row.recall, 1); assert.equal(row.f1, 1);
  assert.equal(row.mean_onset_error_ms, 100); assert.equal(row.mean_offset_error_ms, 100); assert.equal(row.passes_criteria, true);
  assert.equal(report.overall_gate_passed, false); assert.equal(report.scientific_status, 'research_only'); assert.equal(report.exploratory_criteria_met, false);
  assert.equal(evaluateValidationStudy(state, 'calibration').evaluated_asset_count, 0);
});

test('R13: a prediction on another person cannot claim the simultaneous reference', () => {
  const state = oneSource(); state.tracks.push(trackFixture('other-person'));
  state.observations = [reference(), observationFixture('wrong-person', 'a', 'other-person')];
  const row = metric(state);
  assert.equal(row.true_positives, 0); assert.equal(row.false_positives, 1); assert.equal(row.false_negatives, 1); assert.equal(row.f1, 0);
});

test('R13: opposite direction and missing direction cannot claim a correct event', () => {
  for (const value of ['toward image-right', null]) {
    const state = oneSource(); state.observations = [reference(), { ...observationFixture('wrong-value'), value }];
    const row = metric(state); assert.equal(row.true_positives, 0); assert.equal(row.false_positives, 1); assert.equal(row.false_negatives, 1);
  }
});

test('explicit subject correspondence permits cross-track matching; ambiguous association does not', () => {
  const state = oneSource(); state.tracks.push(trackFixture('reference-track'));
  state.subject_links.push({ ...state.subject_links[0], track_id: 'reference-track', subject_link_id: 'reference-link' });
  state.observations = [reference('human', 'reference-track'), observationFixture('prediction')];
  assert.equal(metric(state).true_positives, 1);
  state.tracks[0].association_status = 'crossing_unresolved'; assert.equal(metric(state).true_positives, 0);
});

test('R14: FP rates sum valid time across two people instead of counting the video once', () => {
  const state = oneSource(); state.tracks.push(trackFixture('other-person'));
  state.observations = [reference(), observationFixture('correct'), observationFixture('unmatched', 'a', 'other-person', 'automated_measurement', 40 * SECOND, 41 * SECOND)];
  const row = metric(state); assert.equal(row.usable_region_us, 120 * SECOND); assert.equal(row.fp_per_usable_subject_hour, 30);
});

test('unknown coverage cannot pass a descriptive coverage check', () => {
  const state = oneSource(); delete state.tracks[0].usable_intervals;
  state.observations = [reference(), observationFixture('correct')];
  const row = metric(state); assert.equal(row.usable_region_us, 0); assert.equal(row.fp_per_usable_subject_hour, null); assert.equal(row.passes_criteria, false);
});

test('review-rejected predictions remain in detector evaluation and provisional rows do not', () => {
  const state = oneSource();
  state.observations = [reference(), observationFixture('correct'), { ...observationFixture('rejected', 'a', 'track-a', 'automated_measurement', 40 * SECOND, 41 * SECOND), review_status: 'rejected' }, { ...observationFixture('pending'), finality: 'provisional' }];
  assert.equal(metric(state).false_positives, 1); assert.equal(evaluateValidationStudy(state).total_automated_events, 2);
});

test('one-to-one event matching is independent of prediction input order', () => {
  const state = oneSource();
  state.observations = [reference('h1', 'track-a', 0, 10 * SECOND), reference('h2', 'track-a', 8 * SECOND, 18 * SECOND),
    observationFixture('broad', 'a', 'track-a', 'automated_measurement', 4 * SECOND, 14 * SECOND),
    observationFixture('narrow', 'a', 'track-a', 'automated_measurement', 0, 4 * SECOND)];
  assert.equal(metric(state).true_positives, 2); state.observations.reverse(); assert.equal(metric(state).true_positives, 2);
});

test('threshold checks use unrounded precision', () => {
  const state = oneSource(); state.settings.validation_criteria.min_precision = 0.6668; state.settings.validation_criteria.max_fp_per_usable_hour = 100;
  state.observations = [reference('h1'), reference('h2', 'track-a', 20 * SECOND, 21 * SECOND), observationFixture('a1'), observationFixture('a2', 'a', 'track-a', 'automated_measurement', 20 * SECOND, 21 * SECOND), observationFixture('fp', 'a', 'track-a', 'automated_measurement', 40 * SECOND, 41 * SECOND)];
  assert.equal(metric(state).precision, 2 / 3); assert.equal(metric(state).passes_criteria, false);
});

test('dataset labels do not establish independence and cross-split subjects/families are flagged', () => {
  const state = evaluationWorkspace(); state.assets[0].validation_split = 'calibration'; state.assets[1].recording_event_id = state.assets[0].recording_event_id;
  const report = evaluateValidationStudy(state); assert.equal(report.overall_gate_passed, false);
  assert.ok(report.limitations.some((text) => text.includes('source/event family'))); assert.ok(report.limitations.some((text) => text.includes('linked subject')));
});

function review(id: string, obs: string, reviewer: string, decision: Review['decision'], time = FIXTURE_DATE): Review {
  return { schema_version: SCHEMA_VERSION, review_id: id, observation_id: obs, reviewer, reviewed_at_iso: time, decision,
    original_state: 'detected', corrected_state: 'detected', original_interval: { start_us: 0, end_us: SECOND }, corrected_interval: { start_us: 0, end_us: SECOND }, reason_note: 'Fixture' };
}

test('R25: identical constant decisions have observed agreement but undefined kappa', () => {
  const result = computeInterAnnotatorAgreement([review('1', 'item', 'A', 'confirmed'), review('2', 'item', 'B', 'confirmed')]);
  assert.equal(result.observed_agreement, 1); assert.equal(result.cohens_kappa, null); assert.match(result.note, /undefined/); assert.match(result.note, /not established/);
});

test('review agreement uses actual latest timestamps, independent of input order', () => {
  const input = [review('old', 'item', 'A', 'confirmed', '2026-12-13T12:00:00.000Z'), review('new', 'item', 'A', 'rejected'), review('b', 'item', 'B', 'confirmed')];
  assert.equal(computeInterAnnotatorAgreement(input).observed_agreement, 0);
  assert.deepEqual(computeInterAnnotatorAgreement(input), computeInterAnnotatorAgreement([...input].reverse()));
});

test('nondegenerate kappa is calculated over review decisions without claiming blinded coding', () => {
  const result = computeInterAnnotatorAgreement([review('1', 'o1', 'A', 'confirmed'), review('2', 'o1', 'B', 'confirmed'), review('3', 'o2', 'A', 'confirmed'), review('4', 'o2', 'B', 'confirmed'), review('5', 'o3', 'A', 'rejected'), review('6', 'o3', 'B', 'rejected'), review('7', 'o4', 'A', 'confirmed'), review('8', 'o4', 'B', 'rejected')]);
  assert.equal(result.observed_agreement, 0.75); assert.equal(result.cohens_kappa, 0.5);
});
