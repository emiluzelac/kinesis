/** Synthetic application-contract fixtures; they do not establish detector accuracy. */
import { createEmptyWorkspaceState, SCHEMA_VERSION, type Asset, type AnalysisRun, type Observation, type SourceRelationship, type Track, type WorkspaceState } from './schema';

export const SECOND = 1_000_000;
export const FIXTURE_DATE = '2026-12-14T12:00:00.000Z';
const definitions = ['head_nod:v1', 'head_turn:v1', 'visible_eye_closure:v1', 'mouth_opening:v1', 'hand_raising:v1', 'arm_cross_position:v1', 'body_orientation:v1'];

export function assetFixture(id = 'a'): Asset {
  return { schema_version: SCHEMA_VERSION, asset_id: id, recording_event_id: `event-${id}`, filename: `${id}.webm`,
    content_hash: (id === 'a' ? 'a' : id === 'b' ? 'b' : 'c').repeat(64), hash_verified: true, origin: 'upload', replayable: true,
    import_date_iso: FIXTURE_DATE, device_capture_time_iso: null, claimed_recording_date_iso: null, claimed_date_verified: false,
    media_properties: { duration_us: 60 * SECOND, width: 1280, height: 720, nominal_fps: 30, measured_fps: 30, frame_count_estimate: 1800,
      rotation_deg: 0, mirrored: false, vfr_detected: false, mime_type: 'video/webm', byte_size: 1000, timebase_num: 1, timebase_den: SECOND, decode_warnings: [] },
    segment_condition: { speaking_state: 'speaking', posture_state: 'seated', camera_view: 'Frontal' }, validation_split: 'locked_evaluation',
    rights_notes: 'Synthetic fixture', retention_status: 'retained', deleted_at_iso: null, current_analysis_run_id: `run-${id}` };
}
export function runFixture(id = 'a'): AnalysisRun {
  return { schema_version: SCHEMA_VERSION, analysis_run_id: `run-${id}`, asset_id: id, source_hash: assetFixture(id).content_hash,
    provider_id: 'research-geometry', provider_version: '3.0-research', event_definition_versions: Object.fromEntries(definitions.map((key) => [key, '3.0-research'])),
    config_summary: 'Identical fixture method', started_at_iso: FIXTURE_DATE, completed_at_iso: FIXTURE_DATE, completion_state: 'completed',
    coverage: { total_duration_us: 60 * SECOND, decoded_frames: 1800, processed_frames: 1800, skipped_frames: 0, unavailable_frames: 0, duplicate_timestamps: 0, model_failures: 0,
      usable_face_us: 60 * SECOND, usable_body_us: 60 * SECOND, usable_hand_us: 60 * SECOND, p50_latency_ms: null } };
}
export function trackFixture(id = 'track-a', assetId = 'a', start = 0, end = 60 * SECOND): Track {
  return { schema_version: SCHEMA_VERSION, track_id: id, asset_id: assetId, shot_id: `shot-${assetId}`, analysis_run_id: `run-${assetId}`, local_label: id,
    color_hex: '#000000', interval: { start_us: start, end_us: end }, association_status: 'continuous', split_merge_notes: '', unobservable_intervals: [],
    usable_intervals: ['face', 'body', 'hands'].map((region) => ({ region: region as 'face' | 'body' | 'hands', interval: { start_us: start, end_us: end },
      event_definition_ids: region === 'face' ? definitions.slice(0, 4) : region === 'body' ? definitions.slice(5) : ['hand_raising:v1'] })) };
}
export function observationFixture(id: string, assetId = 'a', trackId = `track-${assetId}`, category: Observation['source_category'] = 'automated_measurement', start = 5 * SECOND, end = 6 * SECOND): Observation {
  return { schema_version: SCHEMA_VERSION, observation_id: id, analysis_run_id: `run-${assetId}`, asset_id: assetId, shot_id: `shot-${assetId}`, track_id: trackId,
    subject_link_id: null, event_definition_id: 'head_turn:v1', source_category: category, interval: { start_us: start, end_us: end }, state: 'detected', finality: 'final',
    value: 'toward image-left', units: 'direction', raw_score: null, raw_score_semantics: null, calibrated_confidence: null, calibration_version: null, reason_codes: [],
    evidence_refs: [{ evidence_id: `ev-${id}`, asset_id: assetId, source_hash: assetFixture(assetId).content_hash, interval: { start_us: start, end_us: end }, frame_timestamps_us: [start], crop_box: null,
      coordinate_space: 'normalized_display_0_1', analysis_run_id: `run-${assetId}`, replay_available: true }], review_status: 'unreviewed', plain_description: `Description ${id}`, notes: '' };
}
export function relationshipFixture(type: SourceRelationship['relation_type'], source = 'a', target = 'b'): SourceRelationship {
  return { schema_version: SCHEMA_VERSION, relationship_id: `relationship-${source}-${target}-${type}`, source_asset_id: source, target_asset_id: target,
    relation_type: type, sync_offset_us: 5 * SECOND, sync_drift_ppm: null, sync_uncertainty_us: null, sync_method: 'manual', notes: 'Fixture relationship' };
}
export function evaluationWorkspace(): WorkspaceState {
  const state = createEmptyWorkspaceState();
  state.assets = [assetFixture('a'), assetFixture('b')];
  state.events = state.assets.map((asset) => ({ schema_version: SCHEMA_VERSION, recording_event_id: asset.recording_event_id!, title: `Event ${asset.asset_id}`,
    asserted_date_iso: null, date_precision: 'unknown', location: null, context_notes: 'Fixture', provenance_verified: false }));
  state.analysis_runs = [runFixture('a'), runFixture('b')];
  state.tracks = [trackFixture('track-a', 'a'), trackFixture('track-b', 'b')];
  state.shots = state.assets.map((asset) => ({ schema_version: SCHEMA_VERSION, shot_id: `shot-${asset.asset_id}`, asset_id: asset.asset_id, analysis_run_id: `run-${asset.asset_id}`,
    label: 'Full fixture source', interval: { start_us: 0, end_us: 60 * SECOND }, boundary_reason: 'initial_segment', camera_view_note: 'Frontal' }));
  state.subjects = [{ schema_version: SCHEMA_VERSION, subject_id: 'subject-A', alias: 'Subject A', provenance_note: 'Fixture', created_at_iso: FIXTURE_DATE }];
  state.subject_links = state.tracks.map((track) => ({ schema_version: SCHEMA_VERSION, subject_link_id: `link-${track.track_id}`, revision: 1, track_id: track.track_id, asset_id: track.asset_id,
    subject_id: 'subject-A', linked_by: 'Fixture reviewer', linked_at_iso: FIXTURE_DATE, supporting_note: 'Explicit fixture correspondence', status: 'active', supersedes_link_id: null }));
  state.observations = [observationFixture('auto-a'), observationFixture('auto-b', 'b')];
  return state;
}
