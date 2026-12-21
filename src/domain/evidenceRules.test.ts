import test from 'node:test';
import assert from 'node:assert/strict';
import { buildAssetReportRevision, buildSubjectReportRevision, buildEventReportRevision, computeAssetUsableCoverage, computeSubjectPersonalBaseline,
  evaluateHistoricalComparison, refreshDependentReports, invalidateDependentReports, validateNonInferentialText, deserializeWorkspaceBundle, serializeWorkspaceBundle } from './evidenceRules';
import { activeAssetTracks, evidenceInspectorRun } from './measurementPolicy';
import { sourceFamilyMap } from './sourceLineage';
import { evaluationWorkspace, observationFixture, trackFixture, relationshipFixture, assetFixture, SECOND } from './evaluationFixtures';

const compare = (state = evaluationWorkspace()) => evaluateHistoricalComparison(state, 'subject-A', 'a', 'b', 'head_turn:v1');
const baselineRow = (state = evaluationWorkspace()) => computeSubjectPersonalBaseline(state, 'subject-A').rows.find((row) => row.event_definition_id === 'head_turn:v1')!;

test('inference text checks remain separate from attributed participant statements', () => {
  assert.equal(validateNonInferentialText('Crossed arms indicate defensiveness and deception.', 'human_annotation').valid, false);
  assert.equal(validateNonInferentialText('Forearms folded across the torso while the head turned toward image-left.', 'human_annotation').valid, true);
  assert.equal(validateNonInferentialText('I felt angry and stressed.', 'participant_statement').valid, true);
});

test('R14: absent positive measurements never imply full visibility', () => {
  const state = evaluationWorkspace();
  delete state.tracks[0].usable_intervals;
  const cov = computeAssetUsableCoverage(state.assets[0], [], [state.tracks[0]]);
  assert.equal(cov.usable_face_us, 0); assert.equal(cov.usable_body_pct, 0);
  assert.equal(cov.unknown_face_us, 60 * SECOND); assert.equal(cov.coverage_status, 'unknown');
  assert.equal(compare(state).comparable, false);
  assert.equal(computeAssetUsableCoverage(state.assets[0], [], []).usable_face_pct, 0);
});

test('unverified live/manual identity containers do not claim source-aligned subject time', () => {
  const state = evaluationWorkspace(); state.tracks[0].association_status = 'unverified';
  const cov = computeAssetUsableCoverage(state.assets[0], [], [state.tracks[0]]);
  assert.equal(cov.total_subject_us, 0); assert.equal(cov.usable_face_us, 0); assert.equal(cov.coverage_status, 'unknown');
});

test('R14: subject presence bounds valid time; independent people contribute independent subject time', () => {
  const state = evaluationWorkspace();
  state.tracks[0] = trackFixture('track-a', 'a', 50 * SECOND, 60 * SECOND);
  state.observations[0] = observationFixture('auto-a', 'a', 'track-a', 'automated_measurement', 55 * SECOND, 56 * SECOND);
  const result = compare(state);
  assert.equal(result.comparable, true); assert.equal(result.left?.usable_region_us, 10 * SECOND); assert.equal(result.left?.rate_per_usable_min, 6);
  const two = [trackFixture('first'), trackFixture('second')];
  assert.equal(computeAssetUsableCoverage(state.assets[0], [], two).usable_face_us, 120 * SECOND);
});

test('R14: region-specific positive intervals are clipped, unioned, and reduced only by that subject’s gaps', () => {
  const state = evaluationWorkspace(), track = state.tracks[0];
  track.usable_intervals!.push({ region: 'face', interval: { start_us: 10 * SECOND, end_us: 80 * SECOND } });
  track.unobservable_intervals.push({ region: 'face', interval: { start_us: 8 * SECOND, end_us: 13 * SECOND }, reason: 'face_occluded' });
  track.unobservable_intervals.push({ region: 'hands', interval: { start_us: 0, end_us: 20 * SECOND }, reason: 'hand_obscured' });
  const otherGap = observationFixture('other-gap', 'a', 'other'); otherGap.state = 'unobservable'; otherGap.interval = { start_us: 0, end_us: 60 * SECOND };
  const cov = computeAssetUsableCoverage(state.assets[0], [otherGap], [track]);
  assert.equal(cov.usable_face_us, 55 * SECOND); assert.equal(cov.usable_body_us, 60 * SECOND); assert.equal(cov.usable_hand_us, 40 * SECOND);
});

test('R14: simultaneous tracks linked to the same subject are unioned, not summed', () => {
  const state = evaluationWorkspace();
  state.tracks.push(trackFixture('second-view-track'));
  state.subject_links.push({ ...state.subject_links[0], subject_link_id: 'second-link', track_id: 'second-view-track' });
  const cov = computeAssetUsableCoverage(state.assets[0], [], state.tracks, state.subject_links);
  assert.equal(cov.total_subject_us, 60 * SECOND); assert.equal(cov.usable_face_us, 60 * SECOND);
});

test('event denominators require exact features: visible shoulders do not expose arm crossing; missing head matrix does not expose nods', () => {
  const state = evaluationWorkspace();
  state.tracks[0].usable_intervals = [
    { region: 'body', interval: { start_us: 0, end_us: 60 * SECOND }, event_definition_ids: ['body_orientation:v1'] },
    { region: 'face', interval: { start_us: 0, end_us: 60 * SECOND }, event_definition_ids: ['mouth_opening:v1', 'visible_eye_closure:v1'] },
  ];
  const generic = computeAssetUsableCoverage(state.assets[0], [], [state.tracks[0]]);
  assert.equal(generic.usable_body_us, 60 * SECOND); assert.equal(generic.usable_face_us, 60 * SECOND);
  assert.equal(computeAssetUsableCoverage(state.assets[0], [], [state.tracks[0]], [], 'arm_cross_position:v1').usable_body_us, 0);
  assert.equal(computeAssetUsableCoverage(state.assets[0], [], [state.tracks[0]], [], 'head_nod:v1').usable_face_us, 0);
  assert.equal(evaluateHistoricalComparison(state, 'subject-A', 'a', 'b', 'head_nod:v1').comparable, false);
});

test('legacy generic region intervals do not invent event-specific coverage and one channel gap does not erase another', () => {
  const state = evaluationWorkspace();
  for (const item of state.tracks[0].usable_intervals!) delete item.event_definition_ids;
  assert.equal(computeAssetUsableCoverage(state.assets[0], [], [state.tracks[0]]).usable_face_us, 60 * SECOND);
  assert.equal(compare(state).left?.usable_region_us, 0);
  state.tracks[0] = trackFixture();
  const gap = observationFixture('head-channel-gap'); gap.state = 'indeterminate'; gap.interval = { start_us: 0, end_us: 30 * SECOND };
  assert.equal(computeAssetUsableCoverage(state.assets[0], [gap], [state.tracks[0]], [], 'head_turn:v1').usable_face_us, 30 * SECOND);
  assert.equal(computeAssetUsableCoverage(state.assets[0], [gap], [state.tracks[0]], [], 'mouth_opening:v1').usable_face_us, 60 * SECOND);
});

test('R15: human reference annotations do not add automated events; confirmed rows are a subset', () => {
  const state = evaluationWorkspace();
  const before = compare(state);
  state.observations.push(observationFixture('reference', 'a', 'track-a', 'human_annotation'));
  state.observations[0].review_status = 'confirmed';
  const after = compare(state);
  assert.equal(after.left?.detected_count, 1); assert.equal(after.left?.human_reference_count, 1); assert.equal(after.left?.confirmed_detection_count, 1);
  assert.equal(after.left?.rate_per_usable_min, before.left?.rate_per_usable_min);
  assert.equal(baselineRow(state).total_detected, 2);
  const report = buildSubjectReportRevision(state, 'subject-A', 'Population test');
  assert.ok(report.sentences.some((sentence) => sentence.text.includes('categories are not added')));
});

test('R15: current run selection excludes historical and provisional detector rows', () => {
  const state = evaluationWorkspace();
  const oldRun = { ...state.analysis_runs[0], analysis_run_id: 'old-run', started_at_iso: '2026-01-01T00:00:00.000Z' };
  state.analysis_runs.unshift(oldRun);
  state.observations.push({ ...observationFixture('old'), analysis_run_id: oldRun.analysis_run_id });
  state.observations.push({ ...observationFixture('preview'), finality: 'provisional' });
  state.observations.push({ ...observationFixture('rejected'), review_status: 'rejected' });
  assert.equal(compare(state).left?.detected_count, 1);
  const report = buildAssetReportRevision(state, 'a', 'Current run');
  assert.equal(report.dependency_snapshot?.observations.some((obs) => obs.observation_id === 'old'), false);
});

test('R18: an uncertain relationship cannot override a known common event', () => {
  const state = evaluationWorkspace(); state.assets[1].recording_event_id = state.assets[0].recording_event_id;
  assert.equal(compare(state).comparable, false);
  state.relationships.push(relationshipFixture('uncertain'));
  assert.equal(compare(state).comparable, false);
  assert.equal(computeSubjectPersonalBaseline(state, 'subject-A').distinct_recordings, 1);
});

test('R18: duplicate, excerpt, derivative and same-view groups are direction/order independent', () => {
  for (const type of ['duplicate', 'excerpt', 'derivative', 'same_event_view'] as const) {
    const state = evaluationWorkspace(); state.relationships.push(relationshipFixture(type, 'b', 'a'));
    const first = computeSubjectPersonalBaseline(state, 'subject-A');
    state.subject_links.reverse(); state.assets.reverse();
    const second = computeSubjectPersonalBaseline(state, 'subject-A');
    assert.equal(first.distinct_recordings, 1); assert.deepEqual(first, second);
    assert.equal(compare(state).comparable, false); assert.equal(baselineRow(state).total_detected, 1);
  }
});

test('R18: lineage is transitive and matching hashes join source groups', () => {
  const state = evaluationWorkspace(); state.assets.push(assetFixture('c'));
  state.relationships.push(relationshipFixture('derivative', 'a', 'c'), relationshipFixture('excerpt', 'c', 'b'));
  const groups = sourceFamilyMap(state); assert.equal(groups.get('a'), groups.get('b'));
  assert.equal(compare(state).comparable, false);
  state.relationships = []; state.assets[1].content_hash = state.assets[0].content_hash;
  assert.equal(sourceFamilyMap(state).get('a'), sourceFamilyMap(state).get('b'));
});

test('R18: pair and baseline both withhold incompatible methods, definitions, configurations and conditions', () => {
  for (const change of [
    (state: ReturnType<typeof evaluationWorkspace>) => { state.analysis_runs[1].provider_version = 'other'; },
    (state: ReturnType<typeof evaluationWorkspace>) => { state.analysis_runs[1].event_definition_versions['head_turn:v1'] = 'older'; },
    (state: ReturnType<typeof evaluationWorkspace>) => { state.analysis_runs[1].config_summary = 'Different thresholds'; },
    (state: ReturnType<typeof evaluationWorkspace>) => { state.assets[1].segment_condition.camera_view = 'Profile'; },
    (state: ReturnType<typeof evaluationWorkspace>) => { state.assets[1].segment_condition.speaking_state = 'listening'; },
  ]) {
    const state = evaluationWorkspace(); change(state);
    assert.equal(compare(state).comparable, false); assert.equal(baselineRow(state).mean_rate_per_usable_min, null); assert.ok(baselineRow(state).withheld_reason);
  }
});

test('R18: unresolved independence and unknown current-track identity withhold comparisons', () => {
  const state = evaluationWorkspace(); state.relationships.push(relationshipFixture('uncertain'));
  assert.equal(compare(state).comparable, false); assert.equal(baselineRow(state).mean_rate_per_usable_min, null);
  state.relationships = []; state.tracks[0].analysis_run_id = 'old-run';
  assert.equal(activeAssetTracks(state, state.assets[0]).length, 0); assert.equal(compare(state).comparable, false);
});

test('R16: report snapshots preserve subject scope and cannot mutate with the workspace', () => {
  const state = evaluationWorkspace(); state.tracks.push(trackFixture('other-person'));
  state.observations.push(observationFixture('other-person-observation', 'a', 'other-person'));
  const report = buildSubjectReportRevision(state, 'subject-A', 'Initial');
  assert.equal(report.dependency_snapshot?.observations.length, 2);
  assert.equal(report.dependency_snapshot?.observations.some((obs) => obs.track_id === 'other-person'), false);
  state.observations[0].review_status = 'rejected'; state.assets[0].filename = 'Changed name';
  assert.equal(report.dependency_snapshot?.observations[0].review_status, 'unreviewed');
  assert.equal(report.dependency_snapshot?.assets[0].filename, 'a.webm');
  assert.equal(Object.isFrozen(report.dependency_snapshot?.observations[0]), true);
  const before = structuredClone(report.sentences);
  state.observations[0].evidence_refs[0].frame_timestamps_us.push(5_500_000);
  assert.deepEqual(report.sentences, before);
});

test('R16: subject snapshots exclude other people and unassigned live point notes', () => {
  const state = evaluationWorkspace(); state.tracks.push(trackFixture('other-person'));
  const point = { marker_id: 'own-point', event_definition_id: 'head_turn:v1', at_us: SECOND, plain_description: 'Own point note', source_category: 'human_annotation' as const,
    track_id: 'track-a', shot_id: 'shot-a', frame_timestamps_us: [], quality_flags: [], timestamp_provenance: 'unverified' as const };
  state.assets[0].live_markers = [point, { ...point, marker_id: 'other-point', track_id: 'other-person' }, { ...point, marker_id: 'unassigned-point', track_id: null }];
  const report = buildSubjectReportRevision(state, 'subject-A', 'Live note scope');
  assert.deepEqual(report.dependency_snapshot?.assets[0].live_markers?.map((marker) => marker.marker_id), ['own-point']);
  assert.equal(report.dependency_snapshot?.observations.some((obs) => obs.observation_id === 'own-point'), false);
});

test('R26: inspector resolves the exact observation run and uses current run only for asset summaries', () => {
  const state = evaluationWorkspace();
  const manual = { ...state.analysis_runs[0], analysis_run_id: 'initial-manual', provider_id: 'manual-human-coding', completion_state: 'manual_coding' as const };
  state.analysis_runs.unshift(manual);
  assert.equal(evidenceInspectorRun(state.analysis_runs, state.assets[0], state.observations[0])?.analysis_run_id, 'run-a');
  assert.equal(evidenceInspectorRun(state.analysis_runs, state.assets[0], null)?.analysis_run_id, 'run-a');
  assert.equal(evidenceInspectorRun(state.analysis_runs, state.assets[0], { ...state.observations[0], analysis_run_id: 'initial-manual' })?.analysis_run_id, 'initial-manual');
  assert.equal(evidenceInspectorRun(state.analysis_runs, state.assets[0], { ...state.observations[0], analysis_run_id: 'missing-run' }), undefined);
});

test('R17: a review refreshes asset, subject and event reports while preserving old snapshots', () => {
  const state = evaluationWorkspace();
  state.report_revisions = [buildAssetReportRevision(state, 'a', 'Initial'), buildSubjectReportRevision(state, 'subject-A', 'Initial'), buildEventReportRevision(state, 'event-a', 'Initial')];
  state.observations[0].review_status = 'rejected';
  const updated = refreshDependentReports(state, ['a'], 'Review rejected auto-a');
  assert.equal(updated.report_revisions.length, 6);
  for (const old of updated.report_revisions.slice(0, 3)) {
    assert.equal(old.invalidated_by_change, 'Review rejected auto-a'); assert.equal(old.dependency_snapshot?.observations.find((obs) => obs.observation_id === 'auto-a')?.review_status, 'unreviewed');
  }
  for (const fresh of updated.report_revisions.slice(3)) {
    assert.equal(fresh.revision_number, 2); assert.equal(fresh.invalidated_by_change, null);
    assert.equal(fresh.dependency_snapshot?.observations.find((obs) => obs.observation_id === 'auto-a')?.review_status, 'rejected');
  }
});

test('R17: reassigning a source refreshes both its old and newly affected event scopes', () => {
  const state = evaluationWorkspace();
  state.report_revisions = [buildEventReportRevision(state, 'event-a', 'Initial'), buildEventReportRevision(state, 'event-b', 'Initial')];
  state.assets[0].recording_event_id = 'event-b';
  const updated = refreshDependentReports(state, ['a'], 'Source reassigned');
  assert.equal(updated.report_revisions.length, 4);
  assert.deepEqual(updated.report_revisions[2].source_asset_ids, []);
  assert.deepEqual(updated.report_revisions[3].source_asset_ids, ['a', 'b']);
  const parsed = deserializeWorkspaceBundle(serializeWorkspaceBundle(updated));
  assert.equal(parsed.ok, true, !parsed.ok ? parsed.error : undefined);
});

test('empty subject reports retain their scope entity without inventing sources or observations', () => {
  const state = evaluationWorkspace(); state.subject_links = [];
  state.report_revisions = [buildSubjectReportRevision(state, 'subject-A', 'No linked evidence')];
  assert.deepEqual(state.report_revisions[0].source_asset_ids, []);
  assert.equal(state.report_revisions[0].dependency_snapshot?.subjects[0].subject_id, 'subject-A');
  const parsed = deserializeWorkspaceBundle(serializeWorkspaceBundle(state));
  assert.equal(parsed.ok, true, !parsed.ok ? parsed.error : undefined);
});

test('event snapshots retain exact relationship offsets and identity dependencies', () => {
  const state = evaluationWorkspace(); state.assets[1].recording_event_id = 'event-a'; state.relationships = [relationshipFixture('same_event_view')];
  const report = buildEventReportRevision(state, 'event-a', 'Multi-view');
  assert.equal(report.dependency_snapshot?.relationships[0].sync_offset_us, 5 * SECOND);
  assert.equal(report.dependency_snapshot?.subject_links.length, 2);
  assert.ok(report.sentences.some((sentence) => sentence.text.includes('not independent event minutes')));
  assert.equal(invalidateDependentReports([report], 'a', 'Changed')[0].invalidated_by_change, 'Changed');
});

test('workspace parsing preserves null unknowns and rejects structurally invalid state', () => {
  const state = evaluationWorkspace();
  const parsed = deserializeWorkspaceBundle(serializeWorkspaceBundle(state));
  assert.equal(parsed.ok, true, !parsed.ok ? parsed.error : undefined);
  if (parsed.ok) { assert.equal(parsed.workspace.assets[0].claimed_recording_date_iso, null); assert.equal(parsed.workspace.observations[0].calibrated_confidence, null); }
  assert.equal(deserializeWorkspaceBundle(JSON.stringify({ schema_version: '1.1', assets: [], observations: null })).ok, false);
});
