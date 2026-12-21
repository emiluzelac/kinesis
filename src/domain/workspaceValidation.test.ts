import test from 'node:test';
import assert from 'node:assert/strict';
import { createEmptyWorkspaceState, SCHEMA_VERSION, type WorkspaceState, type ReportRevision } from './schema';
import { validateAndMigrateWorkspace } from './workspaceValidation';
import { buildSubjectReportRevision } from './evidenceRules';

function fixture(): WorkspaceState {
  const ws = createEmptyWorkspaceState();
  ws.assets.push({ schema_version: SCHEMA_VERSION, asset_id: 'source', recording_event_id: null, filename: 'source.webm', content_hash: 'a'.repeat(64), hash_verified: true, origin: 'upload', replayable: true, import_date_iso: '2026-12-15T12:00:00.000Z', device_capture_time_iso: null, claimed_recording_date_iso: null, claimed_date_verified: false, media_properties: { duration_us: 1_000_000, width: 640, height: 480, nominal_fps: null, measured_fps: null, frame_count_estimate: null, rotation_deg: 0, mirrored: false, vfr_detected: false, mime_type: 'video/webm', byte_size: 42, timebase_num: null, timebase_den: null, decode_warnings: [] }, segment_condition: { speaking_state: 'unknown', posture_state: 'unknown', camera_view: '' }, validation_split: 'unassigned', rights_notes: '', retention_status: 'retained', deleted_at_iso: null, current_analysis_run_id: 'run' });
  ws.shots.push({ schema_version: SCHEMA_VERSION, shot_id: 'shot', asset_id: 'source', analysis_run_id: 'run', label: 'Shot', interval: { start_us: 0, end_us: 1_000_000 }, boundary_reason: 'initial_segment', camera_view_note: '' });
  ws.tracks.push({ schema_version: SCHEMA_VERSION, track_id: 'track', asset_id: 'source', shot_id: 'shot', analysis_run_id: 'run', local_label: 'T1', color_hex: '#ffffff', interval: { start_us: 0, end_us: 1_000_000 }, association_status: 'unverified', split_merge_notes: '', unobservable_intervals: [] });
  ws.analysis_runs.push({ schema_version: SCHEMA_VERSION, analysis_run_id: 'run', asset_id: 'source', source_hash: 'a'.repeat(64), provider_id: 'manual', provider_version: '1', event_definition_versions: {}, config_summary: '', started_at_iso: '2026-12-15T12:00:00.000Z', completed_at_iso: null, completion_state: 'manual_coding', coverage: { total_duration_us: 1_000_000, decoded_frames: 0, processed_frames: 0, skipped_frames: 0, unavailable_frames: 0, duplicate_timestamps: 0, model_failures: 0, usable_face_us: 0, usable_body_us: 0, usable_hand_us: 0, p50_latency_ms: null } });
  ws.observations.push({ schema_version: SCHEMA_VERSION, observation_id: 'obs', analysis_run_id: 'run', asset_id: 'source', shot_id: 'shot', track_id: 'track', subject_link_id: null, event_definition_id: 'head_turn:v1', source_category: 'human_annotation', interval: { start_us: 100_000, end_us: 200_000 }, state: 'indeterminate', finality: 'provisional', value: null, units: null, raw_score: null, raw_score_semantics: null, calibrated_confidence: null, calibration_version: null, reason_codes: ['timing_uncertain'], evidence_refs: [{ evidence_id: 'ev', asset_id: 'source', source_hash: 'a'.repeat(64), interval: { start_us: 100_000, end_us: 200_000 }, frame_timestamps_us: [], crop_box: null, coordinate_space: 'normalized_display_0_1', analysis_run_id: 'run', replay_available: true, timestamp_provenance: 'manual_interval' }], review_status: 'unreviewed', plain_description: 'An interval selected for later review.', notes: '' });
  return ws;
}
function legacyReport(): ReportRevision {
  return { schema_version: SCHEMA_VERSION, report_revision_id: 'report', scope: 'asset', scope_id: 'source', title: 'Original report', revision_number: 1, created_at_iso: '2026-12-15T12:00:00.000Z', source_asset_ids: ['source'], source_hashes: { source: 'a'.repeat(64) }, analysis_run_ids: ['run'], review_ids: [], subject_link_revisions: {}, previous_revision_id: null, diff_summary: 'Original', invalidated_by_change: null, replay_available: true, non_replayable_notice: null, retention_policy_snapshot: 'retain_originals_local', usable_face_us: 0, usable_body_us: 0, total_duration_us: 1_000_000, sentences: [{ sentence_id: 's1', text: 'The original report wording must remain unchanged.', observation_id: 'obs', evidence_refs: [], source_category: 'human_annotation', review_status: 'unreviewed' }], limitations: [] };
}

test('import validates every required collection and rejects untrusted executable or nonsensical values', () => {
  const mutations: Array<(ws: any) => void> = [
    (ws) => { ws.report_revisions = null; },
    (ws) => { ws.subjects = {}; },
    (ws) => { ws.assets[0].media_properties.duration_us = NaN; },
    (ws) => { ws.assets[0].media_properties.byte_size = Infinity; },
    (ws) => { ws.observations[0].interval.start_us = 0.1; },
    (ws) => { ws.observations[0].interval.end_us = 50_000; },
    (ws) => { ws.observations[0].state = 'angry'; },
    (ws) => { ws.report_revisions = [{ ...legacyReport(), revision_number: '</title><script>1</script>' }]; },
    (ws) => { ws.settings.au_provider.trusted_remote_permission = true; },
    (ws) => { ws.assets[0].import_date_iso = '2026-02-30'; },
    (ws) => { ws.assets[0].content_hash = 'not-a-sha256'; },
    (ws) => { ws.observations[0].calibrated_confidence = 0.9; },
    (ws) => { ws.observations[0].evidence_refs[0].crop_box = { x: 0.9, y: 0, w: 0.5, h: 0.5 }; },
  ];
  for (const mutate of mutations) {
    const ws = fixture(); mutate(ws);
    const result = validateAndMigrateWorkspace(ws);
    assert.equal(result.ok, false, mutate.toString());
  }
  assert.equal(validateAndMigrateWorkspace(fixture()).ok, true);
});

test('neutral missing-region reasons round-trip while historical physical-cause reasons stay unchanged', () => {
  for (const reasons of [
    ['face_not_detected', 'hand_landmarks_not_detected', 'hand_inputs_unavailable'],
    ['face_occluded', 'hand_obscured'],
  ] as const) {
    const ws = fixture();
    ws.observations[0].reason_codes = [...reasons];
    ws.tracks[0].unobservable_intervals = reasons.map((reason) => ({
      region: reason.startsWith('face_') ? 'face' : 'hands',
      interval: { start_us: 0, end_us: 1_000_000 }, reason,
    }));
    const imported = validateAndMigrateWorkspace(JSON.parse(JSON.stringify(ws)), { source: 'storage' });
    assert.equal(imported.ok, true, imported.ok ? undefined : imported.error);
    if (!imported.ok) continue;
    assert.deepEqual(imported.workspace.observations[0].reason_codes, reasons);
    assert.deepEqual(imported.workspace.tracks[0].unobservable_intervals.map((gap) => gap.reason), reasons);
  }
  const invalid = fixture();
  (invalid.observations[0].reason_codes as string[]) = ['guessed_occlusion'];
  assert.equal(validateAndMigrateWorkspace(invalid).ok, false);
});

test('duplicate IDs, broken references, invalid cuts, and mismatched source evidence are rejected', () => {
  const mutations: Array<(ws: WorkspaceState) => void> = [
    (ws) => { ws.assets.push(structuredClone(ws.assets[0])); },
    (ws) => { ws.observations[0].track_id = 'missing-track'; },
    (ws) => { ws.tracks[0].shot_id = 'missing-shot'; },
    (ws) => { ws.observations[0].evidence_refs[0].source_hash = 'b'.repeat(64); },
    (ws) => { ws.analysis_runs[0].coverage.usable_face_us = 2_000_000; },
    (ws) => { ws.assets[0].manual_cut_timestamps_us = [0]; },
    (ws) => { ws.assets[0].manual_cut_timestamps_us = [500_000, 500_000]; },
    (ws) => { ws.assets[0].manual_cut_timestamps_us = [1_000_000]; },
  ];
  for (const mutate of mutations) {
    const ws = fixture(); mutate(ws);
    assert.equal(validateAndMigrateWorkspace(ws).ok, false, mutate.toString());
  }
});

test('multiperson run coverage is bounded by subject time, and event coverage must match its region', () => {
  const ws = fixture();
  ws.tracks.push({ ...structuredClone(ws.tracks[0]), track_id: 'second-person' });
  ws.analysis_runs[0].coverage.usable_face_us = 2_000_000;
  ws.tracks[0].usable_intervals = [{ interval: { start_us: 0, end_us: 1_000_000 }, region: 'face', event_definition_ids: ['head_turn:v1'] }];
  assert.equal(validateAndMigrateWorkspace(ws).ok, true);
  ws.analysis_runs[0].coverage.usable_face_us = 2_000_001;
  assert.equal(validateAndMigrateWorkspace(ws).ok, false);
  ws.analysis_runs[0].coverage.usable_face_us = 2_000_000;
  ws.tracks[0].usable_intervals![0].event_definition_ids = ['hand_raising:v1'];
  assert.equal(validateAndMigrateWorkspace(ws).ok, false);
  ws.tracks[0].usable_intervals![0].event_definition_ids = ['unsupported_emotion:v1'];
  assert.equal(validateAndMigrateWorkspace(ws).ok, false);
});

test('portable input cannot activate AU execution or remote permissions and input objects are not mutated', () => {
  const ws = fixture();
  ws.settings.au_provider.enabled = true;
  ws.settings.au_provider.allow_non_localhost = true;
  ws.settings.au_provider.endpoint_url = 'https://untrusted.invalid/v1/au-analyze';
  ws.settings.local_only_enforced = false;
  const imported = validateAndMigrateWorkspace({ workspace: ws });
  assert.equal(imported.ok, true);
  if (imported.ok) {
    assert.equal(imported.workspace.settings.au_provider.enabled, false);
    assert.equal(imported.workspace.settings.au_provider.allow_non_localhost, false);
    assert.equal(imported.workspace.settings.local_only_enforced, true);
    assert.equal(imported.workspace.assets[0].hash_verified, false);
  }
  assert.equal(ws.settings.au_provider.enabled, true);
  assert.equal(ws.assets[0].hash_verified, true);
});

test('schema 1.0 migration preserves original report text without inventing dependencies or measured visibility', () => {
  const ws: any = fixture();
  ws.report_revisions = [legacyReport()];
  ws.schema_version = '1.0'; ws.settings.schema_version = '1.0';
  for (const key of ['assets', 'shots', 'tracks', 'analysis_runs', 'observations', 'report_revisions']) for (const item of ws[key]) item.schema_version = '1.0';
  delete ws.tracks[0].usable_intervals;
  delete ws.observations[0].evidence_refs[0].timestamp_provenance;
  const result = validateAndMigrateWorkspace(ws, { source: 'storage' });
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.workspace.schema_version, '1.1');
    assert.equal(result.workspace.report_revisions[0].sentences[0].text, ws.report_revisions[0].sentences[0].text);
    assert.equal(result.workspace.report_revisions[0].dependency_snapshot, undefined);
    assert.match(result.workspace.report_revisions[0].invalidated_by_change!, /unverified/);
    assert.equal(result.workspace.tracks[0].usable_intervals, undefined);
    assert.equal(result.workspace.observations[0].evidence_refs[0].timestamp_provenance, 'unverified');
  }
});

test('a corrected short legacy source keeps its archived padded intervals unverified and rejects new out-of-source evidence', () => {
  const old: any = fixture();
  old.observations[0].finality = 'final';
  old.observations[0].interval = { start_us: 800_000, end_us: 900_000 };
  old.observations[0].evidence_refs[0].interval = { start_us: 800_000, end_us: 900_000 };
  delete old.tracks[0].analysis_run_id;
  delete old.shots[0].analysis_run_id;
  old.schema_version = '1.0'; old.settings.schema_version = '1.0';
  for (const key of ['assets', 'shots', 'tracks', 'analysis_runs', 'observations']) for (const item of old[key]) item.schema_version = '1.0';
  const migrated = validateAndMigrateWorkspace(old, { source: 'storage' });
  assert.equal(migrated.ok, true, migrated.ok ? undefined : migrated.error);
  if (!migrated.ok) return;
  const ws = migrated.workspace;
  assert.equal(ws.observations[0].legacy_original_finality, 'final');
  assert.equal(ws.observations[0].finality, 'provisional');
  assert.deepEqual(ws.observations[0].interval, { start_us: 800_000, end_us: 900_000 });
  assert.equal(ws.tracks[0].legacy_timing?.declared_duration_us, 1_000_000);
  ws.assets[0].media_properties.duration_us = 400_000;
  ws.assets[0].current_analysis_run_id = 'decoded-run';
  ws.analysis_runs.push({ ...structuredClone(ws.analysis_runs[0]), analysis_run_id: 'decoded-run', legacy_timing: undefined, provider_id: 'decoded-research', coverage: { ...ws.analysis_runs[0].coverage, total_duration_us: 400_000 } });
  const reloaded = validateAndMigrateWorkspace(ws, { source: 'storage' });
  assert.equal(reloaded.ok, true, reloaded.ok ? undefined : reloaded.error);
  ws.observations.push({ ...structuredClone(ws.observations[0]), observation_id: 'new-invalid', analysis_run_id: 'decoded-run' });
  assert.equal(validateAndMigrateWorkspace(ws).ok, false, 'A new run cannot inherit the old duration claim');
});

test('nested report snapshots are fully validated rather than trusting a claimed version tag', () => {
  const ws = fixture();
  const { assets, events, relationships, shots, tracks, subjects, subject_links, analysis_runs, observations, reviews } = structuredClone(ws);
  const revision = legacyReport();
  revision.sentences[0].evidence_refs = structuredClone(observations[0].evidence_refs);
  revision.dependency_snapshot = { snapshot_version: 1, assets, events, relationships, shots, tracks, subjects, subject_links, analysis_runs, observations, reviews };
  ws.report_revisions = [revision];
  assert.equal(validateAndMigrateWorkspace(ws).ok, true);
  revision.dependency_snapshot.observations[0].track_id = 'outside-snapshot';
  assert.equal(validateAndMigrateWorkspace(ws).ok, false);
});

test('a subject snapshot remains valid when the original two-person run has twice its scoped usable time', () => {
  const ws = fixture();
  ws.tracks[0].usable_intervals = [{ interval: { start_us: 0, end_us: 1_000_000 }, region: 'face', event_definition_ids: ['head_turn:v1'] }];
  ws.tracks.push({ ...structuredClone(ws.tracks[0]), track_id: 'other-person' });
  ws.analysis_runs[0].coverage.usable_face_us = 2_000_000;
  for (const [subjectId, trackId] of [['person-a', 'track'], ['person-b', 'other-person']]) {
    ws.subjects.push({ schema_version: SCHEMA_VERSION, subject_id: subjectId, alias: subjectId, provenance_note: 'Manually linked for the test', created_at_iso: '2026-12-15T12:00:00.000Z' });
    ws.subject_links.push({ schema_version: SCHEMA_VERSION, subject_link_id: `link-${subjectId}`, revision: 1, track_id: trackId, asset_id: 'source', subject_id: subjectId, linked_by: 'reviewer', linked_at_iso: '2026-12-15T12:00:00.000Z', supporting_note: '', status: 'active', supersedes_link_id: null });
  }
  ws.report_revisions.push(buildSubjectReportRevision(ws, 'person-a', 'Create scoped revision'));
  assert.equal(ws.report_revisions[0].dependency_snapshot?.tracks.length, 1);
  assert.equal(ws.report_revisions[0].dependency_snapshot?.analysis_runs[0].coverage.usable_face_us, 2_000_000);
  const result = validateAndMigrateWorkspace(ws);
  assert.equal(result.ok, true, result.ok ? undefined : result.error);
});

test('unverified live point notes retain their camera clock without inventing duration or replay alignment', () => {
  const ws = fixture();
  ws.observations = [];
  ws.analysis_runs[0].provider_id = 'live-capture-provisional';
  ws.tracks[0].interval = { start_us: 1_200_000, end_us: 1_200_000 };
  ws.assets[0].live_markers = [{ marker_id: 'point', event_definition_id: 'head_turn:v1', at_us: 1_200_000, plain_description: 'An observed orientation sample.', source_category: 'automated_measurement', track_id: 'track', shot_id: 'shot', frame_timestamps_us: [1_200_000], quality_flags: ['timing_uncertain'], timestamp_provenance: 'unverified' }];
  const result = validateAndMigrateWorkspace(ws);
  assert.equal(result.ok, true);
  if (result.ok) assert.equal(result.workspace.assets[0].live_markers![0].at_us, 1_200_000);
  ws.analysis_runs[0].provider_id = 'ordinary-analysis';
  assert.equal(validateAndMigrateWorkspace(ws).ok, false);
});
