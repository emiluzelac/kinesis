import { topics } from './passageContext';
import { CHANNELS } from './delivery';
import { unionDurationUs } from './timecode';
import { subtractIntervals } from './coverage';
import { validEventValue } from './eventValues';
import { unpackRevisions } from './revisionStorage';
import { SCHEMA_VERSION, type LegacyTimingClaim, type ReportDependencySnapshot, type ReportRevision, type WorkspaceState } from './schema';

export type WorkspaceValidationResult =
  | { ok: true; workspace: WorkspaceState; warnings: string[] }
  | { ok: false; error: string };

type Rule = (value: unknown, path: string) => void;
type Shape = Record<string, Rule>;
const fail = (path: string, message: string): never => { throw new Error(`${path}: ${message}`); };
const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value) &&
  (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
const text: Rule = (v, p) => { if (typeof v !== 'string') fail(p, 'expected a string'); };
const id: Rule = (v, p) => { text(v, p); if (!(v as string).trim()) fail(p, 'must not be empty'); };
const bool: Rule = (v, p) => { if (typeof v !== 'boolean') fail(p, 'expected a boolean'); };
const number: Rule = (v, p) => { if (typeof v !== 'number' || !Number.isFinite(v)) fail(p, 'expected a finite number'); };
const integer: Rule = (v, p) => { number(v, p); if (!Number.isSafeInteger(v)) fail(p, 'expected a safe integer'); };
const nonnegative: Rule = (v, p) => { number(v, p); if ((v as number) < 0) fail(p, 'must be nonnegative'); };
const count: Rule = (v, p) => { integer(v, p); nonnegative(v, p); };
const positive: Rule = (v, p) => { number(v, p); if ((v as number) <= 0) fail(p, 'must be positive'); };
const positiveInteger: Rule = (v, p) => { integer(v, p); positive(v, p); };
const bounded = (lo: number, hi: number): Rule => (v, p) => {
  number(v, p); if ((v as number) < lo || (v as number) > hi) fail(p, `must be between ${lo} and ${hi}`);
};
const optional = (rule: Rule): Rule => (v, p) => { if (v !== undefined) rule(v, p); };
const nullable = (rule: Rule): Rule => (v, p) => { if (v !== null) rule(v, p); };
const oneOf = (...choices: readonly unknown[]): Rule => (v, p) => {
  if (!choices.includes(v)) fail(p, `expected one of ${choices.map(String).join(', ')}`);
};
const array = (rule: Rule): Rule => (v, p) => {
  if (!Array.isArray(v)) fail(p, 'expected an array');
  for (let i = 0; i < (v as unknown[]).length; i++) rule((v as unknown[])[i], `${p}[${i}]`);
};
const object = (shape: Shape): Rule => (v, p) => {
  if (!isObject(v)) fail(p, 'expected an object');
  for (const key of Object.keys(v as object)) if (!Object.hasOwn(shape, key)) fail(`${p}.${key}`, 'unknown field');
  for (const [key, rule] of Object.entries(shape)) rule((v as Record<string, unknown>)[key], `${p}.${key}`);
};
const legacyTiming = object({ declared_duration_us: count, status: oneOf('unverified') });
const legacyObject = (shape: Shape): Rule => object({ ...shape, legacy_timing: optional(legacyTiming) });
const dictionary = (rule: Rule): Rule => (v, p) => {
  if (!isObject(v)) fail(p, 'expected a record object');
  for (const [key, value] of Object.entries(v as object)) {
    if (['__proto__', 'constructor', 'prototype'].includes(key) || !key.trim()) fail(p, 'unsafe or empty record key');
    rule(value, `${p}.${key}`);
  }
};
const iso: Rule = (v, p) => {
  text(v, p);
  const str = v as string;
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2}))?$/.exec(str);
  if (!match || !Number.isFinite(Date.parse(str))) fail(p, 'expected an ISO date or timestamp');
  const date = new Date(`${match![1]}-${match![2]}-${match![3]}T00:00:00.000Z`);
  if (date.getUTCFullYear() !== Number(match![1]) || date.getUTCMonth() + 1 !== Number(match![2]) || date.getUTCDate() !== Number(match![3])) fail(p, 'invalid calendar date');
};
const version = oneOf(SCHEMA_VERSION);
const reason = oneOf('face_not_detected', 'hand_landmarks_not_detected', 'hand_inputs_unavailable', 'face_occluded', 'hand_obscured', 'face_too_small', 'unsupported_camera_angle', 'motion_blur', 'insufficient_visible_duration', 'crossing_unresolved', 'shot_boundary_reset', 'missing_frames', 'timing_uncertain', 'uncalibrated_raw_output', 'unvalidated_detector_disabled', 'insufficient_comparable_footage', 'non_replayable_preview', 'low_illumination', 'stale_live_overlay_suppressed', 'model_failure', 'decode_failure', 'unverified_legacy_evidence');
const state = oneOf('detected', 'not_detected', 'unobservable', 'indeterminate');
const reviewStatus = oneOf('unreviewed', 'confirmed', 'corrected', 'rejected', 'unresolved');
const sourceCategory = oneOf('human_annotation', 'automated_measurement', 'participant_statement');
const region = oneOf('face', 'body', 'hands');
const eventRegions: Record<string, 'face' | 'body' | 'hands' | 'audio_transcript'> = {
  'head_nod:v1': 'face', 'head_turn:v1': 'face', 'visible_eye_closure:v1': 'face',
  'mouth_opening:v1': 'face', 'hand_raising:v1': 'hands', 'arm_cross_position:v1': 'body',
  'body_orientation:v1': 'body', 'participant_statement:v1': 'audio_transcript',
};
const eventId = oneOf(...Object.keys(eventRegions));
const interval: Rule = (v, p) => {
  object({ start_us: count, end_us: count })(v, p);
  const iv = v as { start_us: number; end_us: number };
  if (iv.end_us <= iv.start_us) fail(p, 'expected a nonempty half-open interval; point notes belong in live_markers');
};
const trackInterval: Rule = (v, p) => {
  object({ start_us: count, end_us: count })(v, p);
  const iv = v as { start_us: number; end_us: number };
  if (iv.end_us < iv.start_us) fail(p, 'interval end precedes its start');
};
const box: Rule = (v, p) => {
  object({ x: bounded(0, 1), y: bounded(0, 1), w: bounded(0, 1), h: bounded(0, 1) })(v, p);
  const b = v as { x: number; y: number; w: number; h: number };
  if (b.w <= 0 || b.h <= 0 || b.x + b.w > 1.000001 || b.y + b.h > 1.000001) fail(p, 'box must lie inside the normalized image and have positive area');
};
const media = object({ presentation_origin_us: optional(count), duration_us: count, width: count, height: count, nominal_fps: nullable(positive), measured_fps: nullable(positive), frame_count_estimate: nullable(count), rotation_deg: oneOf(0, 90, 180, 270), mirrored: bool, vfr_detected: bool, mime_type: text, byte_size: count, timebase_num: nullable(positiveInteger), timebase_den: nullable(positiveInteger), decode_warnings: array(text) });
const liveMarker = object({ marker_id: id, event_definition_id: id, at_us: count, plain_description: text, source_category: sourceCategory, track_id: nullable(id), shot_id: id, frame_timestamps_us: array(count), quality_flags: array(reason), timestamp_provenance: oneOf('live_media_time', 'unverified') });
const reportTranscript = object({ automatic:optional(bool), themes:optional(array(object({first:count,last:count,topic:oneOf(...topics)}))), speakers: oneOf('one', 'several', 'unknown'),
  cues: array(object({start:count,end:count,text:id,source:oneOf('Whisper','WebVTT'),who:optional(oneOf('self','other'))})) });
const asset = legacyObject({ report_transcript:optional(reportTranscript), schema_version: version, asset_id: id, recording_event_id: nullable(id), filename: id, content_hash: id, hash_verified: bool, origin: oneOf('upload', 'live_recorded', 'live_preview'), replayable: bool, download_only: optional(bool), import_date_iso: iso, device_capture_time_iso: nullable(iso), claimed_recording_date_iso: nullable(iso), claimed_date_verified: bool, media_properties: media, segment_condition: object({ speaking_state: oneOf('unknown', 'speaking', 'listening', 'mixed'), posture_state: oneOf('unknown', 'seated', 'standing', 'mixed'), camera_view: text }), validation_split: oneOf('unassigned', 'calibration', 'locked_evaluation'), rights_notes: text, retention_status: oneOf('retained', 'deleted_source_unavailable'), deleted_at_iso: nullable(iso), current_analysis_run_id: optional(nullable(id)), live_markers: optional(array(liveMarker)), manual_cut_timestamps_us: optional(array(count)) });
const event = object({ schema_version: version, recording_event_id: id, title: id, asserted_date_iso: nullable(iso), date_precision: oneOf('exact', 'approximate', 'unknown'), location: nullable(text), context_notes: text, provenance_verified: bool });
const relationship = object({ schema_version: version, relationship_id: id, source_asset_id: id, target_asset_id: id, relation_type: oneOf('same_event_view', 'derivative', 'excerpt', 'duplicate', 'uncertain'), sync_offset_us: nullable(integer), sync_drift_ppm: nullable(number), sync_uncertainty_us: nullable(count), sync_method: oneOf('manual', 'unaligned'), notes: text });
const shot = legacyObject({ schema_version: version, shot_id: id, asset_id: id, label: text, interval, boundary_reason: oneOf('initial_segment', 'edit_cut', 'discontinuity', 'camera_restart'), camera_view_note: text, analysis_run_id: optional(id) });
const track = legacyObject({
  tracking: optional(object({ shoulder_pair: bool, hand_us: count })),
  wrist_position_us: optional(object({ both_below: count, either_above: count })),
  head_direction_us: optional(object({ left: count, forward: count, right: count })),
  head_sample: optional(object({at_us:count, yaw_deg:bounded(-52,52), speech:nullable(bool)})),
  schema_version: version, track_id: id, asset_id: id, shot_id: id, local_label: text,
  color_hex: (v, p) => { text(v, p); if (!/^#[a-f0-9]{6}$/i.test(v as string)) fail(p, 'expected a six-digit hex color'); },
  interval: trackInterval,
  association_status: oneOf('continuous', 'occluded_gap', 'crossing_unresolved', 'reset_at_cut', 'unverified'),
  split_merge_notes: text, analysis_run_id: optional(id),
  usable_intervals: optional(array(object({ interval, region, event_definition_ids: optional(array(eventId)) }))),
  unobservable_intervals: array(object({ interval, region, reason })),
});
const subject = object({ schema_version: version, subject_id: id, alias: id, provenance_note: text, created_at_iso: iso });
const subjectLink = object({ schema_version: version, subject_link_id: id, revision: positiveInteger, track_id: id, asset_id: id, subject_id: id, linked_by: text, linked_at_iso: iso, supporting_note: text, status: oneOf('active', 'superseded'), supersedes_link_id: nullable(id) });
const coverage = object({ total_duration_us: count, decoded_frames: count, processed_frames: count, skipped_frames: count, unavailable_frames: count, duplicate_timestamps: count, model_failures: count, usable_face_us: count, usable_body_us: count, usable_hand_us: count, p50_latency_ms: nullable(nonnegative), p95_latency_ms: optional(nullable(nonnegative)) });
const voiceSummary = object({
  pauses: optional(array(interval)),
  pitch_change: optional(object({start_us:count,end_us:count,measure:oneOf('pitch'),before:bounded(69,450),after:bounded(69,450)})),
  level_change: optional(object({start_us:count,end_us:count,measure:oneOf('level'),before:bounded(-64,0),after:bounded(-64,0)})),
  activity: optional(array(nullable(bounded(0,100)))),
  method: oneOf('webrtc-16k-v1'), status: oneOf('missing','unavailable','measured'),
  measured_us: count, speech_us: count, pause_count: count, longest_pause: nullable(interval),
  median_pitch_hz: nullable(bounded(69,450)), speech_level_db: nullable(bounded(-100,0)),
});
const deliveryChannel = oneOf(...CHANNELS);
const deliveryRead = object({
  track_id: id, track_ids: optional(array(id)), shots: optional(count), covered: optional(array(object({ start_us: count, end_us: count }))), seconds: count, spoke_seconds: count,
  baseline: dictionary(object({ median: number, spread: positive })),
  moments: array(object({ start_us: count, end_us: count, cues: array(object({ channel: deliveryChannel, z: bounded(-6, 6), value: number })) })),
});
const analysisRun = legacyObject({ selected_face: optional(box), voice: optional(voiceSummary), delivery: optional(array(deliveryRead)), schema_version: version, analysis_run_id: id, asset_id: id, source_hash: id, provider_id: id, provider_version: id, event_definition_versions: dictionary(text), smoothing_params: optional(object({ method: oneOf('moving_average', 'none'), window_samples: positiveInteger })), config_summary: text, started_at_iso: iso, completed_at_iso: nullable(iso), completion_state: oneOf('completed', 'incomplete', 'cancelled', 'manual_coding', 'failed'), coverage, failure_reason: optional(nullable(text)), config_fingerprint: optional(text), validation_status: optional(oneOf('research', 'validated')), supersedes_run_id: optional(nullable(id)), limitations: optional(array(text)), optional_channel_failures: optional(object({ au: count })) });
const evidenceRef = object({ evidence_id: id, asset_id: id, source_hash: id, interval, frame_timestamps_us: array(count), crop_box: nullable(box), coordinate_space: oneOf('normalized_display_0_1'), analysis_run_id: id, replay_available: bool, timestamp_provenance: optional(oneOf('decoded_pts', 'live_media_time', 'manual_interval', 'unverified')) });
const observation = object({ speech_overlap_us: optional(count), schema_version: version, observation_id: id, analysis_run_id: id, asset_id: id, shot_id: id, track_id: id, subject_link_id: nullable(id), event_definition_id: id, source_category: sourceCategory, interval, state, finality: oneOf('provisional', 'final'), value: (v, p) => { if (v !== null && typeof v !== 'string') number(v, p); }, units: nullable(text), raw_score: nullable(number), raw_score_semantics: nullable(text), smoothed_value: optional(nullable(number)), smoothing_window_samples: optional(nullable(positiveInteger)), calibrated_confidence: nullable(bounded(0, 1)), calibration_version: nullable(text), reason_codes: array(reason), evidence_refs: array(evidenceRef), review_status: reviewStatus, plain_description: text, transcript_source: optional(nullable(object({ speaker_label: text, verbatim_quote: text, transcript_ref: text }))), notes: text, legacy_original_finality: optional(oneOf('final', 'provisional')) });
const review = object({ schema_version: version, review_id: id, observation_id: id, reviewer: text, reviewed_at_iso: iso, decision: oneOf('confirmed', 'corrected', 'rejected', 'unresolved'), original_state: state, corrected_state: state, original_interval: interval, corrected_interval: interval, reason_note: text });
const collections: Shape = { events: array(event), assets: array(asset), relationships: array(relationship), shots: array(shot), tracks: array(track), subjects: array(subject), subject_links: array(subjectLink), analysis_runs: array(analysisRun), observations: array(observation), reviews: array(review) };
const snapshot = object({ snapshot_version: oneOf(1), ...collections,
  lineage_assets: optional(array(object({ asset_id: id, content_hash: id, recording_event_id: nullable(id) }))),
});
const sentence = object({ sentence_id: id, text, observation_id: nullable(id), evidence_refs: array(evidenceRef), source_category: oneOf('human_annotation', 'automated_measurement', 'participant_statement', 'summary_meta'), review_status: nullable(reviewStatus) });
const report = object({ schema_version: version, report_revision_id: id, scope: oneOf('asset', 'subject', 'event'), scope_id: id, title: text, revision_number: positiveInteger, created_at_iso: iso, source_asset_ids: array(id), source_hashes: dictionary(id), analysis_run_ids: array(id), review_ids: array(id), subject_link_revisions: dictionary(positiveInteger), previous_revision_id: nullable(id), diff_summary: text, invalidated_by_change: nullable(text), replay_available: bool, non_replayable_notice: nullable(text), retention_policy_snapshot: text, usable_face_us: count, usable_body_us: count, total_duration_us: count, sentences: array(sentence), limitations: array(text), dependency_snapshot: optional(snapshot), total_subject_us: optional(count), usable_hand_us: optional(count) });
const auConfig = object({ enabled: bool, endpoint_url: text, provider_name: text, provider_version: text, license_attestation: text, validation_reference: text, allow_non_localhost: bool });
const settings = object({ schema_version: version, project_name: text, intended_use_note: text, local_only_enforced: bool, telemetry_disabled: bool, retention_policy: oneOf('retain_originals_local', 'invalidate_derived_on_source_delete'), export_include_media_default: bool, au_provider: auConfig, validation_criteria: object({ min_precision: bounded(0, 1), min_recall: bounded(0, 1), max_onset_error_ms: nonnegative, max_fp_per_usable_hour: nonnegative, min_usable_coverage_pct: bounded(0, 100), iou_match_threshold: bounded(0, 1) }) });
const workspaceRule = object({ schema_version: version, settings, ...collections, report_revisions: array(report) });

type EntitySet = Omit<ReportDependencySnapshot, 'snapshot_version'>;
function uniqueMap<T>(items: T[], key: keyof T, path: string): Map<string, T> {
  const map = new Map<string, T>();
  for (const item of items) {
    const value = item[key] as string;
    if (map.has(value)) fail(path, `duplicate ${String(key)} ${value}`);
    map.set(value, item);
  }
  return map;
}
function requireRef<T>(map: Map<string, T>, key: string, path: string): T {
  const value = map.get(key);
  if (!value) fail(path, `unknown reference ${key}`);
  return value!;
}
function within(iv: { start_us: number; end_us: number }, bounds: { start_us: number; end_us: number }, path: string): void {
  if (iv.start_us < bounds.start_us || iv.end_us > bounds.end_us) fail(path, 'interval exceeds its source bounds');
}
function same(actual: unknown, expected: unknown, path: string): void {
  if (actual !== expected) fail(path, 'reference belongs to a different source or dependency');
}

// Compare parsed evidence by content, independent of JSON object key order.
function sameEvidence(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (Array.isArray(left) && Array.isArray(right)) return left.length === right.length && left.every((v, i) => sameEvidence(v, right[i]));
  if (!isObject(left) || !isObject(right)) return false;
  return Object.keys(left).length === Object.keys(right).length && Object.keys(left).every(k => Object.hasOwn(right,k) && sameEvidence(left[k],right[k]));
}

function validateReferences(data: EntitySet, path: string, coverageBoundsFrom: EntitySet = data) {
  const assets = uniqueMap(data.assets, 'asset_id', `${path}.assets`);
  const lineageAssets = uniqueMap(data.lineage_assets ?? [], 'asset_id', `${path}.lineage_assets`);
  for (const id of lineageAssets.keys()) if (assets.has(id)) fail(`${path}.lineage_assets`, 'lineage-only source duplicates a report source');
  const events = uniqueMap(data.events, 'recording_event_id', `${path}.events`);
  const shots = uniqueMap(data.shots, 'shot_id', `${path}.shots`);
  const tracks = uniqueMap(data.tracks, 'track_id', `${path}.tracks`);
  const subjects = uniqueMap(data.subjects, 'subject_id', `${path}.subjects`);
  const links = uniqueMap(data.subject_links, 'subject_link_id', `${path}.subject_links`);
  const runs = uniqueMap(data.analysis_runs, 'analysis_run_id', `${path}.analysis_runs`);
  const observations = uniqueMap(data.observations, 'observation_id', `${path}.observations`);
  const reviews = uniqueMap(data.reviews, 'review_id', `${path}.reviews`);
  uniqueMap(data.relationships, 'relationship_id', `${path}.relationships`);
  const assetFor = (assetId: string, p: string) => requireRef(assets, assetId, p);
  const inAsset = (assetId: string, iv: { start_us: number; end_us: number }, p: string, legacy?: LegacyTimingClaim) => {
    const source = assetFor(assetId, p);
    // A legacy duration is an archived claim, not a new decoded-media measurement.
    // Keep historical intervals intact when later decoding corrects source metadata.
    within(iv, { start_us: 0, end_us: Math.max(source.media_properties.duration_us, legacy?.declared_duration_us ?? 0) }, p);
    return source;
  };
  const runFor = (runId: string, assetId: string, p: string) => {
    const run = requireRef(runs, runId, p);
    same(run.asset_id, assetId, p);
    return run;
  };
  for (const a of data.assets) {
    const p = `${path}.assets[${a.asset_id}]`;
    if (a.recording_event_id !== null) requireRef(events, a.recording_event_id, `${p}.recording_event_id`);
    if (a.origin !== 'live_preview' && !/^[a-f0-9]{64}$/i.test(a.content_hash)) fail(`${p}.content_hash`, 'recorded source requires a SHA-256 hex digest');
    if (a.download_only && (a.replayable || a.origin !== 'live_recorded')) fail(p, 'a download-only capture cannot claim replay');
    if (a.origin === 'live_preview' && (a.replayable || a.hash_verified)) fail(p, 'an unrecorded preview cannot claim replayable or hash-verified media');
    if (a.retention_status === 'deleted_source_unavailable' && a.replayable) fail(p, 'a deleted original cannot be marked replayable');
    if (a.current_analysis_run_id) runFor(a.current_analysis_run_id, a.asset_id, `${p}.current_analysis_run_id`);
    if (a.report_transcript) {
      const { cues, themes = [], automatic, speakers } = a.report_transcript;
      if (automatic && (speakers !== 'unknown' || cues.some((c) => c.who || c.source !== 'Whisper')))
        fail(p, 'invalid automatic transcript');
      if (
        themes.length > 64 ||
        themes.some(
          (t, i) =>
            t.first > t.last ||
            t.last - t.first > 1 ||
            t.last >= cues.length ||
            (i > 0 && themes[i - 1].last >= t.first),
        )
      )
        fail(p, 'invalid transcript context');
      if (!cues.length || cues.length > 5000 || a.origin === 'live_preview') fail(p, 'invalid recording transcript');
      let length = 0;
      for (const [i, cue] of cues.entries()) {
        length += cue.text.length;
        if (cue.start < (cues[i-1]?.start ?? 0) || cue.end <= cue.start || cue.end > a.media_properties.duration_us ||
            cue.source !== cues[0].source || cue.text.length > 4000 || length > 500000)
          fail(p, 'invalid caption text or timing');
      }
    }
    const markerIds = new Set<string>();
    for (const m of a.live_markers ?? []) {
      if (markerIds.has(m.marker_id)) fail(p, 'duplicate live marker ID');
      markerIds.add(m.marker_id);
      if (m.timestamp_provenance !== 'unverified' && m.at_us > a.media_properties.duration_us) fail(`${p}.live_markers`, 'point exceeds source duration');
      same(requireRef(shots, m.shot_id, p).asset_id, a.asset_id, p);
      if (m.track_id !== null) same(requireRef(tracks, m.track_id, p).asset_id, a.asset_id, p);
      if (m.timestamp_provenance !== 'unverified' && m.frame_timestamps_us.some((t) => t > a.media_properties.duration_us)) fail(p, 'marker frame exceeds source duration');
    }
    let priorCut = 0;
    for (const cut of a.manual_cut_timestamps_us ?? []) {
      if (cut <= priorCut || cut >= a.media_properties.duration_us) fail(`${p}.manual_cut_timestamps_us`, 'manual cuts must be unique, increasing, and strictly inside the source duration');
      priorCut = cut;
    }
  }
  for (const r of data.relationships) {
    for (const id of [r.source_asset_id, r.target_asset_id]) if (!lineageAssets.has(id)) assetFor(id, path);
    if (r.source_asset_id === r.target_asset_id) fail(`${path}.relationships`, 'source relationship cannot refer to itself');
    if (r.sync_method === 'unaligned' && r.sync_offset_us !== null) fail(`${path}.relationships`, 'unaligned relationship cannot claim a synchronization offset');
  }
  for (const s of data.shots) {
    inAsset(s.asset_id, s.interval, `${path}.shots[${s.shot_id}]`, s.legacy_timing);
    if (s.analysis_run_id) runFor(s.analysis_run_id, s.asset_id, path);
  }
  for (const t of data.tracks) {
    const p = `${path}.tracks[${t.track_id}]`;
    const provisionalLive = Boolean(t.analysis_run_id && runs.get(t.analysis_run_id)?.provider_id === 'live-capture-provisional');
    if (t.head_sample && (t.head_sample.at_us<t.interval.start_us || t.head_sample.at_us>=t.interval.end_us)) fail(p,'head sample outside track');
    if (!provisionalLive) {
      if (t.interval.start_us === t.interval.end_us) fail(p, 'only a provisional live point track may have zero duration');
      inAsset(t.asset_id, t.interval, p, t.legacy_timing);
    }
    const s = requireRef(shots, t.shot_id, p);
    same(s.asset_id, t.asset_id, p);
    if (t.analysis_run_id && s.analysis_run_id) same(t.analysis_run_id, s.analysis_run_id, p);
    if (!provisionalLive) within(t.interval, s.interval, p);
    if (t.analysis_run_id) runFor(t.analysis_run_id, t.asset_id, p);
    if (t.tracking && t.tracking.hand_us > t.interval.end_us - t.interval.start_us)
      fail(p, 'hand tracking exceeds track duration');
    if (t.tracking || t.wrist_position_us || t.head_direction_us) {
      if (t.association_status === 'crossing_unresolved' || t.association_status === 'unverified'
        || !t.analysis_run_id || runs.get(t.analysis_run_id)?.completion_state !== 'completed') {
        fail(p, 'positions require a completed and resolved track');
      }
    }
    if (t.wrist_position_us) {
      const { both_below, either_above } = t.wrist_position_us;
      const spans = subtractIntervals(
        (t.usable_intervals ?? []).filter(u => u.region === 'hands' && u.event_definition_ids?.includes('hand_raising:v1')).map(u => u.interval),
        t.unobservable_intervals.filter(u => u.region === 'hands').map(u => u.interval),
      );
      if (both_below + either_above <= 0 || both_below + either_above > unionDurationUs(spans)) {
        fail(p, 'wrist positions exceed measured time');
      }
    }
    if (t.head_direction_us) {
      const { left, forward, right } = t.head_direction_us;
      const spans = subtractIntervals(
        (t.usable_intervals ?? []).filter(u => u.region === 'face' && u.event_definition_ids?.includes('head_turn:v1')).map(u => u.interval),
        t.unobservable_intervals.filter(u => u.region === 'face').map(u => u.interval),
      );
      if (!t.head_sample || !spans.some(s => t.head_sample!.at_us >= s.start_us && t.head_sample!.at_us < s.end_us)
        || left + forward + right <= 0 || left + forward + right !== unionDurationUs(spans)) {
        fail(p, 'head direction needs completed tracking with matching measurement time');
      }
    }
    if (t.legacy_timing && t.usable_intervals?.length) fail(p, 'unverified legacy tracks cannot claim positive measured coverage');
    for (const gap of [...t.unobservable_intervals, ...(t.usable_intervals ?? [])]) within(gap.interval, t.interval, p);
    for (const usable of t.usable_intervals ?? []) {
      const ids = usable.event_definition_ids ?? [];
      if (new Set(ids).size !== ids.length) fail(p, 'duplicate event coverage declaration');
      for (const event of ids) if (eventRegions[event] !== usable.region) fail(p, 'event coverage is assigned to an incompatible body region');
    }
  }
  const activeTracks = new Set<string>();
  for (const l of data.subject_links) {
    const p = `${path}.subject_links[${l.subject_link_id}]`;
    same(requireRef(tracks, l.track_id, p).asset_id, l.asset_id, p);
    requireRef(subjects, l.subject_id, p);
    if (l.supersedes_link_id !== null) {
      const prior = requireRef(links, l.supersedes_link_id, p);
      same(prior.track_id, l.track_id, p);
      if (prior.revision >= l.revision) fail(p, 'superseded link must have an earlier revision');
    }
    if (l.status === 'active') {
      if (activeTracks.has(l.track_id)) fail(p, 'a track has multiple active subject links');
      activeTracks.add(l.track_id);
    }
  }
  for (const r of data.analysis_runs) {
    const p = `${path}.analysis_runs[${r.analysis_run_id}]`;
    same(r.source_hash, assetFor(r.asset_id, p).content_hash, p);
    for (const d of r.delivery ?? []) {
      for (const key of Object.keys(d.baseline)) deliveryChannel(key, p);
      for (const m of d.moments) {
        inAsset(r.asset_id, { start_us: m.start_us, end_us: Math.min(m.end_us, assetFor(r.asset_id, p).media_properties.duration_us) }, p);
        if (m.end_us <= m.start_us || !m.cues.length) fail(p, 'invalid delivery moment');
      }
    }
    if (r.voice) {
      const v = r.voice;
      if (v.pauses) {
        let previous = -1, total = 0, longest = 0;
        for (const gap of v.pauses) {
          inAsset(r.asset_id, gap, p);
          const length = gap.end_us - gap.start_us;
          if (gap.start_us <= previous || length < 500000 ||
              [v.pitch_change, v.level_change].some(cue => cue && cue.start_us < gap.end_us && cue.end_us > gap.start_us))
            fail(p, 'invalid pause timeline');
          previous = gap.end_us;
          total += length;
          longest = Math.max(longest, length);
        }
        if (v.pauses.length !== v.pause_count || total > v.measured_us - v.speech_us ||
            (v.longest_pause && !v.pauses.some(g => g.start_us === v.longest_pause?.start_us && g.end_us - g.start_us === longest && g.end_us === v.longest_pause.end_us)))
          fail(p, 'inconsistent pause timeline');
      }
      if (v.activity && (v.activity.length>80 || v.status!=='measured')) fail(p,'invalid activity timeline');
      if (v.measured_us > assetFor(r.asset_id,p).media_properties.duration_us || v.speech_us > v.measured_us
        || v.pause_count * 500000 > v.measured_us - v.speech_us || !!v.pause_count !== !!v.longest_pause
        || (!v.speech_us && (v.pause_count || v.speech_level_db !== null || v.median_pitch_hz !== null))
        || (v.status === 'measured') !== (v.measured_us > 0)) fail(p, 'inconsistent soundtrack summary');
      for (const cue of [v.pitch_change, v.level_change]) {
        if (!cue) continue;
        inAsset(r.asset_id, cue, p);
        const delta = cue.measure==='pitch' ? Math.abs(Math.log2(cue.after / cue.before)) : Math.abs(cue.after - cue.before);
        if (cue.end_us - cue.start_us !== 1000000 || v.speech_us<1000000 ||
          !Number.isInteger(cue.before) || !Number.isInteger(cue.after) ||
          (cue.measure==='pitch' ? delta<Math.log2(1.2) || delta>=.8 : delta<6) ||
          (v.longest_pause && cue.start_us < v.longest_pause.end_us && cue.end_us > v.longest_pause.start_us))
          fail(p, 'invalid voice change');
      }
      if (v.longest_pause) {
        inAsset(r.asset_id, v.longest_pause, p);
        const length = v.longest_pause.end_us - v.longest_pause.start_us;
        if (length < 500000 || length > v.measured_us - v.speech_us) fail(p, 'invalid speech gap');
      }
    }
    if (r.supersedes_run_id) {
      if (r.supersedes_run_id === r.analysis_run_id) fail(p, 'run cannot supersede itself');
      runFor(r.supersedes_run_id, r.asset_id, p);
    }
    // These metrics sum subject/track time, so two visible people can legitimately
    // contribute more usable time than the clip's wall-clock duration.
    const subjectTimeBound = coverageBoundsFrom.tracks
      .filter((track) => track.asset_id === r.asset_id && (track.analysis_run_id === r.analysis_run_id || !track.analysis_run_id))
      .reduce((sum, track) => sum + Math.max(0, track.interval.end_us - track.interval.start_us), 0);
    for (const us of [r.coverage.usable_face_us, r.coverage.usable_body_us, r.coverage.usable_hand_us]) if (us > subjectTimeBound) fail(p, 'usable coverage exceeds the available subject/track time for this run');
    if (r.completed_at_iso && Date.parse(r.completed_at_iso) < Date.parse(r.started_at_iso)) fail(p, 'completion precedes start');
  }
  const validateEvidence = (refs: WorkspaceState['observations'][number]['evidence_refs'], p: string) => {
    const ids = new Set<string>();
    for (const ref of refs) {
      if (ids.has(ref.evidence_id)) fail(p, 'duplicate evidence ID within the reference list');
      ids.add(ref.evidence_id);
      const run = runFor(ref.analysis_run_id, ref.asset_id, p);
      const source = inAsset(ref.asset_id, ref.interval, p, run.legacy_timing);
      same(ref.source_hash, source.content_hash, p);
      if (ref.interval.end_us > source.media_properties.duration_us && ref.timestamp_provenance !== 'unverified') fail(p, 'out-of-source historical evidence must retain unverified timestamp provenance');
      let previous = -1;
      for (const t of ref.frame_timestamps_us) {
        if (t <= previous || t < ref.interval.start_us || t > ref.interval.end_us) fail(p, 'frame timestamps must be strictly increasing and inside the evidence interval');
        if (ref.timestamp_provenance === 'decoded_pts' && t >= ref.interval.end_us) fail(p, 'decoded frame must fall inside the half-open interval');
        previous = t;
      }
    }
  };
  const latestReviews = new Map<string, WorkspaceState['reviews'][number]>();
  for (const review of data.reviews) {
    if (!review.reviewer.trim()) fail(path, 'reviewer attribution is required');
    const prev = latestReviews.get(review.observation_id);
    if (!prev || Date.parse(review.reviewed_at_iso) > Date.parse(prev.reviewed_at_iso)
      || (Date.parse(review.reviewed_at_iso) === Date.parse(prev.reviewed_at_iso) && review.review_id > prev.review_id)) latestReviews.set(review.observation_id, review);
  }
  for (const o of data.observations) {
    const p = `${path}.observations[${o.observation_id}]`;
    const run = runFor(o.analysis_run_id, o.asset_id, p);
    if(o.speech_overlap_us !== undefined && (!run.voice || o.speech_overlap_us > run.voice.speech_us || o.speech_overlap_us > o.interval.end_us-o.interval.start_us)) fail(p,'invalid speech overlap');
    const source = inAsset(o.asset_id, o.interval, p, run.legacy_timing);
    if (o.interval.end_us > source.media_properties.duration_us && (o.finality !== 'provisional' || !o.reason_codes.includes('unverified_legacy_evidence'))) fail(p, 'historical out-of-source intervals must remain provisional legacy evidence');
    if (o.reason_codes.includes('unverified_legacy_evidence') && o.finality !== 'provisional') fail(p, 'legacy-unverified rows cannot be finalized without a new source-bounded review');
    const s = requireRef(shots, o.shot_id, p);
    const t = requireRef(tracks, o.track_id, p);
    same(s.asset_id, o.asset_id, p); same(t.asset_id, o.asset_id, p); same(t.shot_id, o.shot_id, p);
    within(o.interval, s.interval, p);
    if (!o.reason_codes.includes('unverified_legacy_evidence')) {
      within(o.interval, t.interval, p);
      if (t.analysis_run_id) same(t.analysis_run_id, o.analysis_run_id, p);
      if (s.analysis_run_id) same(s.analysis_run_id, o.analysis_run_id, p);
      eventId(o.event_definition_id, p);
      if ((o.source_category === 'participant_statement') !== (o.event_definition_id === 'participant_statement:v1')) fail(p, 'statement category and definition disagree');
      if (o.source_category === 'participant_statement') {
        if (!o.transcript_source?.verbatim_quote.trim() || !o.transcript_source.transcript_ref.trim()) fail(p, 'transcript reference and verbatim quote required');
      } else if (o.state === 'detected' && o.finality === 'final' && !validEventValue(o)) fail(p, 'invalid measured value or units for event');
      if (o.finality === 'final' && !o.evidence_refs.length) fail(p, 'final observations require evidence');
      const latest = latestReviews.get(o.observation_id);
      same(o.review_status, latest?.decision ?? 'unreviewed', p);
      if (latest && (!sameEvidence(latest.corrected_interval, o.interval) || latest.corrected_state !== o.state)) fail(p, 'latest review contradicts the saved observation');
      for (const ref of o.evidence_refs) within(ref.interval, o.interval, p);
    }
    if (o.subject_link_id !== null) same(requireRef(links, o.subject_link_id, p).track_id, o.track_id, p);
    if (o.calibrated_confidence !== null && !o.calibration_version?.trim()) fail(p, 'calibrated confidence requires a calibration version');
    validateEvidence(o.evidence_refs, `${p}.evidence_refs`);
    for (const ref of o.evidence_refs) { same(ref.asset_id, o.asset_id, p); same(ref.analysis_run_id, o.analysis_run_id, p); }
  }
  for (const r of data.reviews) {
    const p = `${path}.reviews[${r.review_id}]`;
    const o = requireRef(observations, r.observation_id, p);
    const legacy = runs.get(o.analysis_run_id)?.legacy_timing;
    inAsset(o.asset_id, r.original_interval, p, legacy); inAsset(o.asset_id, r.corrected_interval, p, legacy);
  }
  return { assets, events, shots, tracks, subjects, links, runs, observations, reviews, validateEvidence };
}

function validateReportReferences(r: ReportRevision, data: EntitySet, path: string, workspace: EntitySet): void {
  // A subject snapshot intentionally omits other people's tracks. Full-run
  // coverage bounds come from preserved workspace tracks, never that subset.
  const refs = validateReferences(data, path, workspace);
  if (r.scope === 'asset') requireRef(refs.assets, r.scope_id, path);
  if (data.assets.some(a=>a.report_transcript && (r.scope !== 'asset' || r.scope_id !== a.asset_id)))
    fail(path, 'transcript outside recording review');
  if (r.scope === 'subject') requireRef(refs.subjects, r.scope_id, path);
  if (r.scope === 'event') requireRef(refs.events, r.scope_id, path);
  if (new Set(r.source_asset_ids).size !== r.source_asset_ids.length) fail(path, 'duplicate report source asset');
  for (const id of r.source_asset_ids) {
    const a = requireRef(refs.assets, id, path);
    same(r.source_hashes[id], a.content_hash, path);
  }
  for (const id of Object.keys(r.source_hashes)) if (!r.source_asset_ids.includes(id)) fail(path, 'source hash is outside report scope');
  const subjectTracks = new Set(data.subject_links.filter((link) => link.subject_id === r.scope_id && link.status === 'active').map((link) => link.track_id));
  for (const obs of data.observations) {
    if (!r.source_asset_ids.includes(obs.asset_id)) fail(path, 'snapshot observation is outside the declared report sources');
    if (r.scope === 'asset' && obs.asset_id !== r.scope_id) fail(path, 'snapshot includes another asset’s observations');
    if (r.scope === 'subject' && !subjectTracks.has(obs.track_id)) fail(path, 'snapshot includes another subject’s observations');
    if (r.scope === 'event' && refs.assets.get(obs.asset_id)?.recording_event_id !== r.scope_id) fail(path, 'snapshot includes another recording event’s observations');
  }
  for (const id of r.analysis_run_ids) requireRef(refs.runs, id, path);
  for (const id of r.review_ids) requireRef(refs.reviews, id, path);
  for (const [trackId, revision] of Object.entries(r.subject_link_revisions)) {
    requireRef(refs.tracks, trackId, path);
    if (!data.subject_links.some((l) => l.track_id === trackId && l.revision === revision)) fail(path, 'report link revision is not present in its snapshot');
  }
  uniqueMap(r.sentences, 'sentence_id', path);
  for (const s of r.sentences) {
    if (s.observation_id !== null) {
      const obs = requireRef(refs.observations, s.observation_id, path);
      same(s.source_category, obs.source_category, path);
      same(s.review_status, obs.review_status, path);
      if (!sameEvidence(s.evidence_refs, obs.evidence_refs)) fail(path, 'sentence evidence differs from the saved observation');
    }
    if (s.observation_id === null) {
      if (s.source_category !== 'summary_meta' || s.review_status !== null) fail(path, 'summary cannot claim an observation decision');
      for (const ref of s.evidence_refs) if (!data.observations.some(obs => obs.evidence_refs.some(item => sameEvidence(item, ref)))) fail(path, 'summary cites evidence outside the snapshot');
    }
    refs.validateEvidence(s.evidence_refs, path);
  }
}

const LEGACY_REPORT_NOTICE = 'Legacy report: immutable source dependencies were not captured. Preserved text is unverified; rebuild a new revision from reviewed evidence before relying on or exporting derived measurements.';

/** Migration never invents measured timestamps, visible intervals, or old report snapshots. */
function migrateLegacy(raw: Record<string, unknown>): Record<string, unknown> {
  const clone = structuredClone(raw);
  const upgrade = (record: Record<string, unknown>) => {
    if ('schema_version' in record) {
      if (record.schema_version !== '1.0') fail('workspace', 'legacy records must consistently declare schema version 1.0');
      record.schema_version = SCHEMA_VERSION;
    }
  };
  const declaredDurations = new Map<string, number>();
  if (Array.isArray(clone.assets)) for (const a of clone.assets) {
    if (isObject(a) && typeof a.asset_id === 'string' && isObject(a.media_properties) && Number.isSafeInteger(a.media_properties.duration_us) && (a.media_properties.duration_us as number) >= 0) declaredDurations.set(a.asset_id, a.media_properties.duration_us as number);
  }
  upgrade(clone);
  if (isObject(clone.settings)) upgrade(clone.settings);
  for (const name of [...Object.keys(collections), 'report_revisions']) {
    if (!Array.isArray(clone[name])) continue;
    for (const item of clone[name] as unknown[]) {
      if (!isObject(item)) continue;
      upgrade(item);
      if (['assets', 'shots', 'tracks', 'analysis_runs'].includes(name) && typeof item.asset_id === 'string' && declaredDurations.has(item.asset_id)) {
        item.legacy_timing = { declared_duration_us: declaredDurations.get(item.asset_id), status: 'unverified' };
      }
      if (name === 'observations') {
        if (['final', 'provisional'].includes(item.finality as string)) {
          item.legacy_original_finality = item.finality;
          item.finality = 'provisional';
        }
        if (Array.isArray(item.reason_codes)) item.reason_codes = [...new Set([...item.reason_codes, 'unverified_legacy_evidence', 'timing_uncertain'])];
      }
      if (name === 'observations' && Array.isArray(item.evidence_refs)) {
        for (const ref of item.evidence_refs) if (isObject(ref)) ref.timestamp_provenance = 'unverified';
      }
      if (name === 'report_revisions') {
        if (item.dependency_snapshot !== undefined) fail('workspace.report_revisions', 'a 1.0 report cannot claim a later immutable snapshot');
        item.invalidated_by_change = typeof item.invalidated_by_change === 'string' && item.invalidated_by_change
          ? `${item.invalidated_by_change} ${LEGACY_REPORT_NOTICE}` : LEGACY_REPORT_NOTICE;
        if (Array.isArray(item.limitations)) item.limitations = [...item.limitations, LEGACY_REPORT_NOTICE];
        if (Array.isArray(item.sentences)) for (const sentence of item.sentences) {
          if (isObject(sentence) && Array.isArray(sentence.evidence_refs)) for (const ref of sentence.evidence_refs) if (isObject(ref)) ref.timestamp_provenance = 'unverified';
        }
      }
    }
  }
  return clone;
}

/** Runtime boundary for JSON imports and persisted state, including legacy 1.0. */
export function validateAndMigrateWorkspace(
  input: unknown,
  options: { source: 'import' | 'storage' } = { source: 'import' },
): WorkspaceValidationResult {
  try {
    const candidate = isObject(input) && Object.hasOwn(input, 'workspace') ? input.workspace : input;
    if (!isObject(candidate)) fail('workspace', 'expected a workspace object');
    const raw = candidate as Record<string, unknown>;
    if (raw.schema_version !== SCHEMA_VERSION && raw.schema_version !== '1.0') fail('workspace.schema_version', 'unsupported schema version');
    const legacy = raw.schema_version === '1.0';
    const upgraded = legacy ? migrateLegacy(raw) : structuredClone(unpackRevisions(raw));
    workspaceRule(upgraded, 'workspace');
    const ws = upgraded as unknown as WorkspaceState;
    validateReferences(ws, 'workspace');
    const reports = uniqueMap(ws.report_revisions, 'report_revision_id', 'workspace.report_revisions');
    for (const r of ws.report_revisions) {
      const p = `workspace.report_revisions[${r.report_revision_id}]`;
      if (r.previous_revision_id !== null) {
        const prior = requireRef(reports, r.previous_revision_id, p);
        if (prior.scope !== r.scope || prior.scope_id !== r.scope_id || prior.revision_number >= r.revision_number) fail(p, 'invalid previous report revision');
      }
      if (r.dependency_snapshot) validateReportReferences(r, r.dependency_snapshot, `${p}.dependency_snapshot`, ws);
      else {
        // Historical references may no longer exist in live state. Preserve them,
        // but make that missing dependency guarantee explicit, never reconstruct it.
        if (!r.limitations.includes(LEGACY_REPORT_NOTICE)) r.limitations.push(LEGACY_REPORT_NOTICE);
        if (!r.invalidated_by_change) r.invalidated_by_change = LEGACY_REPORT_NOTICE;
      }
    }
    const warnings: string[] = [];
    if (legacy) warnings.push('Migrated schema 1.0 to 1.1. Existing timestamps, visibility, and report dependencies remain unverified where evidence was not preserved.');
    if (options.source === 'import') {
      ws.settings.au_provider.enabled = false;
      ws.settings.au_provider.allow_non_localhost = false;
      ws.settings.local_only_enforced = true;
      ws.settings.telemetry_disabled = true;
      warnings.push('Imported AU execution and remote transmission permissions were disabled. Enable the provider explicitly in this browser session.');
      // A portable manifest is not proof that this device has checked source bytes.
      for (const a of ws.assets) a.hash_verified = false;
    }
    return { ok: true, workspace: ws, warnings };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'Workspace validation failed.' };
  }
}
