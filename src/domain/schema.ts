export const SCHEMA_VERSION = '1.1' as const;

export type ObservationState =
  | 'detected'
  | 'not_detected'
  | 'unobservable'
  | 'indeterminate';

export type FinalityState = 'provisional' | 'final';

export type ReviewStatus =
  | 'unreviewed'
  | 'confirmed'
  | 'corrected'
  | 'rejected'
  | 'unresolved';

export type SourceCategory =
  | 'human_annotation'
  | 'automated_measurement'
  | 'participant_statement';

export type AssetOrigin = 'upload' | 'live_recorded' | 'live_preview';

export type ValidationSplit = 'unassigned' | 'calibration' | 'locked_evaluation';

export type ReasonCode =
  | 'face_not_detected'
  | 'hand_landmarks_not_detected'
  | 'hand_inputs_unavailable'
  // Retained for historical records and explicit human observations; absence of
  // detector output alone does not establish either physical cause.
  | 'face_occluded'
  | 'hand_obscured'
  | 'face_too_small'
  | 'unsupported_camera_angle'
  | 'motion_blur'
  | 'insufficient_visible_duration'
  | 'crossing_unresolved'
  | 'shot_boundary_reset'
  | 'missing_frames'
  | 'timing_uncertain'
  | 'uncalibrated_raw_output'
  | 'unvalidated_detector_disabled'
  | 'insufficient_comparable_footage'
  | 'non_replayable_preview'
  | 'low_illumination'
  | 'stale_live_overlay_suppressed'
  | 'model_failure'
  | 'decode_failure'
  | 'unverified_legacy_evidence';

/**
 * Half-open interval in integer microseconds relative to asset start: [start_us, end_us).
 */
export interface TimeIntervalUs {
  start_us: number;
  end_us: number;
}

export interface NormalizedPoint {
  x: number;
  y: number;
  z?: number;
  visibility?: number;
}

export interface NormalizedBox {
  x: number; // 0..1
  y: number; // 0..1
  w: number; // 0..1
  h: number; // 0..1
}

export interface SegmentConditionMeta {
  speaking_state: 'unknown' | 'speaking' | 'listening' | 'mixed';
  posture_state: 'unknown' | 'seated' | 'standing' | 'mixed';
  camera_view: string;
}

export interface MediaProperties {
  /** Native video PTS corresponding to zero on the review clock. */
  presentation_origin_us?: number;
  duration_us: number;
  width: number;
  height: number;
  nominal_fps: number | null;
  measured_fps: number | null;
  frame_count_estimate: number | null;
  rotation_deg: 0 | 90 | 180 | 270;
  mirrored: boolean;
  vfr_detected: boolean;
  mime_type: string;
  byte_size: number;
  timebase_num: number | null;
  timebase_den: number | null;
  decode_warnings: string[];
}

export interface LegacyTimingClaim {
  declared_duration_us: number;
  status: 'unverified';
}

export interface Asset {
  legacy_timing?: LegacyTimingClaim;
  schema_version: typeof SCHEMA_VERSION;
  asset_id: string;
  recording_event_id: string | null;
  filename: string;
  content_hash: string; // Real streaming SHA-256 hex digest
  hash_verified: boolean;
  origin: AssetOrigin;
  replayable: boolean;
  /** Original camera bytes retained without a verified decoder timeline. */
  download_only?: boolean;
  import_date_iso: string;
  device_capture_time_iso: string | null;
  claimed_recording_date_iso: string | null;
  claimed_date_verified: boolean;
  media_properties: MediaProperties;
  segment_condition: SegmentConditionMeta;
  validation_split: ValidationSplit;
  rights_notes: string;
  retention_status: 'retained' | 'deleted_source_unavailable';
  deleted_at_iso: string | null;
  /** Explicit selected run. Legacy assets without this field require reconciliation. */
  current_analysis_run_id?: string | null;
  /** Provisional live point notes. These are not counted as duration-based behavior events. */
  live_markers?: LivePointMarker[];
  manual_cut_timestamps_us?: number[];
  /** Explicitly included in recording reviews. Private practice drafts stay separate. */
  report_transcript?: import('./reportTranscript').ReportTranscript;
}

export interface LivePointMarker {
  marker_id: string;
  event_definition_id: string;
  at_us: number;
  plain_description: string;
  source_category: SourceCategory;
  track_id: string | null;
  shot_id: string;
  frame_timestamps_us: number[];
  quality_flags: ReasonCode[];
  timestamp_provenance: 'live_media_time' | 'unverified';
}

export interface RecordingEvent {
  schema_version: typeof SCHEMA_VERSION;
  recording_event_id: string;
  title: string;
  asserted_date_iso: string | null;
  date_precision: 'exact' | 'approximate' | 'unknown';
  location: string | null;
  context_notes: string;
  provenance_verified: boolean;
}

export type SourceRelationType =
  | 'same_event_view'
  | 'derivative'
  | 'excerpt'
  | 'duplicate'
  | 'uncertain';

export interface SourceRelationship {
  schema_version: typeof SCHEMA_VERSION;
  relationship_id: string;
  source_asset_id: string;
  target_asset_id: string;
  relation_type: SourceRelationType;
  sync_offset_us: number | null;
  sync_drift_ppm: number | null;
  sync_uncertainty_us: number | null;
  sync_method: 'manual' | 'unaligned';
  notes: string;
}

export interface Shot {
  legacy_timing?: LegacyTimingClaim;
  schema_version: typeof SCHEMA_VERSION;
  shot_id: string;
  asset_id: string;
  label: string;
  interval: TimeIntervalUs;
  boundary_reason: 'initial_segment' | 'edit_cut' | 'discontinuity' | 'camera_restart';
  camera_view_note: string;
  analysis_run_id?: string;
}

export type TrackAssociationStatus =
  | 'continuous'
  | 'occluded_gap'
  | 'crossing_unresolved'
  | 'reset_at_cut'
  | 'unverified';

export interface Track {
  /** Accepted landmark presence. Hand time counts each frame once, even with two hands. */
  tracking?: { shoulder_pair: boolean; hand_us: number };
  /** Time in each image-relative direction, using only frames eligible for yaw measurement. */
  head_direction_us?: { left: number; forward: number; right: number };
  /** Wrist positions relative to the shoulder midpoint. Excludes ambiguous or hidden wrists. */
  wrist_position_us?: { both_below: number; either_above: number };
  /** One eligible presented frame for descriptive review, separate from event counts. */
  head_sample?: { at_us: number; yaw_deg: number; speech: boolean | null };
  legacy_timing?: LegacyTimingClaim;
  schema_version: typeof SCHEMA_VERSION;
  track_id: string;
  asset_id: string;
  shot_id: string;
  local_label: string;
  color_hex: string;
  interval: TimeIntervalUs;
  association_status: TrackAssociationStatus;
  split_merge_notes: string;
  analysis_run_id?: string;
  /** Positive measured coverage. Missing/empty does not imply visibility. */
  usable_intervals?: Array<{
    interval: TimeIntervalUs;
    region: 'face' | 'body' | 'hands';
    event_definition_ids?: string[];
  }>;
  unobservable_intervals: Array<{
    interval: TimeIntervalUs;
    region: 'face' | 'body' | 'hands';
    reason: ReasonCode;
  }>;
}

export interface Subject {
  schema_version: typeof SCHEMA_VERSION;
  subject_id: string;
  alias: string;
  provenance_note: string;
  created_at_iso: string;
}

export interface SubjectLink {
  schema_version: typeof SCHEMA_VERSION;
  subject_link_id: string;
  revision: number;
  track_id: string;
  asset_id: string;
  subject_id: string;
  linked_by: string;
  linked_at_iso: string;
  supporting_note: string;
  status: 'active' | 'superseded';
  supersedes_link_id: string | null;
}

export interface CoverageMetrics {
  total_duration_us: number;
  decoded_frames: number;
  processed_frames: number;
  skipped_frames: number;
  unavailable_frames: number;
  duplicate_timestamps: number;
  model_failures: number;
  usable_face_us: number;
  usable_body_us: number;
  usable_hand_us: number;
  p50_latency_ms: number | null;
  p95_latency_ms?: number | null;
}

export interface AnalysisRun {
  /** Opening face box for a single-person run. Omitted when tracking everyone. */
  selected_face?: NormalizedBox;
  voice?: import('./voice').VoiceSummary;
  /** Each tracked person compared with their own normal. Absent on runs made before the read. */
  delivery?: import('./delivery').DeliveryRead[];
  legacy_timing?: LegacyTimingClaim;
  schema_version: typeof SCHEMA_VERSION;
  analysis_run_id: string;
  asset_id: string;
  source_hash: string;
  provider_id: string;
  provider_version: string;
  event_definition_versions: Record<string, string>;
  smoothing_params?: {
    method: 'moving_average' | 'none';
    window_samples: number;
  };
  config_summary: string;
  started_at_iso: string;
  completed_at_iso: string | null;
  completion_state: 'completed' | 'incomplete' | 'cancelled' | 'manual_coding' | 'failed';
  coverage: CoverageMetrics;
  failure_reason?: string | null;
  config_fingerprint?: string;
  validation_status?: 'research' | 'validated';
  supersedes_run_id?: string | null;
  limitations?: string[];
  optional_channel_failures?: { au: number };
}

export interface EvidenceRef {
  evidence_id: string;
  asset_id: string;
  source_hash: string;
  interval: TimeIntervalUs;
  frame_timestamps_us: number[];
  crop_box: NormalizedBox | null;
  coordinate_space: 'normalized_display_0_1';
  analysis_run_id: string;
  replay_available: boolean;
  timestamp_provenance?: 'decoded_pts' | 'live_media_time' | 'manual_interval' | 'unverified';
}

export interface Observation {
  speech_overlap_us?: number;
  legacy_original_finality?: FinalityState;
  schema_version: typeof SCHEMA_VERSION;
  observation_id: string;
  analysis_run_id: string;
  asset_id: string;
  shot_id: string;
  track_id: string;
  subject_link_id: string | null;
  event_definition_id: string;
  source_category: SourceCategory;
  interval: TimeIntervalUs;
  state: ObservationState;
  finality: FinalityState;
  value: number | string | null;
  units: string | null;
  raw_score: number | null;
  raw_score_semantics: string | null;
  smoothed_value?: number | null;
  smoothing_window_samples?: number | null;
  calibrated_confidence: number | null;
  calibration_version: string | null;
  reason_codes: ReasonCode[];
  evidence_refs: EvidenceRef[];
  review_status: ReviewStatus;
  plain_description: string;
  transcript_source?: {
    speaker_label: string;
    verbatim_quote: string;
    transcript_ref: string;
  } | null;
  notes: string;
}

export interface Review {
  schema_version: typeof SCHEMA_VERSION;
  review_id: string;
  observation_id: string;
  reviewer: string;
  reviewed_at_iso: string;
  decision: Exclude<ReviewStatus, 'unreviewed'>;
  original_state: ObservationState;
  corrected_state: ObservationState;
  original_interval: TimeIntervalUs;
  corrected_interval: TimeIntervalUs;
  reason_note: string;
}

export interface ReportSentence {
  sentence_id: string;
  text: string;
  observation_id: string | null;
  evidence_refs: EvidenceRef[];
  source_category: SourceCategory | 'summary_meta';
  review_status: ReviewStatus | null;
}

export interface ReportRevision {
  schema_version: typeof SCHEMA_VERSION;
  report_revision_id: string;
  scope: 'asset' | 'subject' | 'event';
  scope_id: string;
  title: string;
  revision_number: number;
  created_at_iso: string;
  source_asset_ids: string[];
  source_hashes: Record<string, string>;
  analysis_run_ids: string[];
  review_ids: string[];
  subject_link_revisions: Record<string, number>;
  previous_revision_id: string | null;
  diff_summary: string;
  invalidated_by_change: string | null;
  replay_available: boolean;
  non_replayable_notice: string | null;
  retention_policy_snapshot: string;
  usable_face_us: number;
  usable_body_us: number;
  total_duration_us: number;
  sentences: ReportSentence[];
  limitations: string[];
  /** Required for new revisions; omitted only for preserved legacy reports. */
  dependency_snapshot?: ReportDependencySnapshot;
  total_subject_us?: number;
  usable_hand_us?: number;
}

/** Minimal source metadata needed to reconstruct lineage without exposing other evidence. */
export type SourceLineageAsset = Pick<Asset, 'asset_id' | 'content_hash' | 'recording_event_id'>;

/** Immutable, explicitly scoped evidence used to generate one report revision. */
export interface ReportDependencySnapshot {
  snapshot_version: 1;
  assets: Asset[];
  /** Lineage-only dependencies are not report sources and carry no observations or live markers. */
  lineage_assets?: SourceLineageAsset[];
  events: RecordingEvent[];
  relationships: SourceRelationship[];
  shots: Shot[];
  tracks: Track[];
  subjects: Subject[];
  subject_links: SubjectLink[];
  analysis_runs: AnalysisRun[];
  observations: Observation[];
  reviews: Review[];
}

export interface AuEstimateProvenance {
  provider_name: string;
  provider_version: string;
  model_id: string;
  score_semantics: string;
  score_min: number;
  score_max: number;
  validation_reference: string | null;
  contract_version?: 'observable-au/1';
  model_version?: string;
  score_type?: 'binary_presence' | 'occurrence_probability' | 'ordinal_intensity' | 'continuous_intensity';
  calibration?: {
    status: 'uncalibrated' | 'calibrated';
    version: string | null;
    reference: string | null;
  };
}

export interface HeadPoseEstimateDeg {
  yaw: number;
  pitch: number;
  roll: number;
}

export interface TrackedPersonFrame {
  track_id: string;
  color_hex: string;
  association_status: TrackAssociationStatus;
  person_box: NormalizedBox;
  face_box: NormalizedBox | null;
  /** Full display mesh in MediaPipe order, xyz in 1/10,000 units. Absent on older runs. */
  face_mesh?: Int16Array;
  face_recovered?: boolean;
  /** Compact sampled face contour/key points for fast overlay rendering */
  face_landmarks: NormalizedPoint[] | null;
  /** 33 MediaPipe Pose landmarks when detected */
  pose_landmarks: NormalizedPoint[] | null;
  /** Associated 21-point hand landmarks (0, 1, or 2 hands) */
  hand_landmarks: NormalizedPoint[][] | null;
  head_pose_deg: HeadPoseEstimateDeg | null;
  /** MediaPipe 52 AR blendshape coefficients — NEVER substituted for FACS AUs */
  mediapipe_blendshapes: Record<string, number> | null;
  /** Populated ONLY by an explicitly authorized, commercially cleared local FACS AU worker */
  licensed_facs_aus?: Record<string, number> | null;
  licensed_facs_provenance?: AuEstimateProvenance | null;
  au_failure_reason?: string | null;
  quality_flags: ReasonCode[];
}

export interface FrameGeometrySample {
  timestamp_us: number;
  shot_id: string;
  blur_score: number;
  mean_luminance: number;
  cut_delta: number;
  persons: TrackedPersonFrame[];
  sample_status?: 'processed' | 'model_failure' | 'decode_failure';
  timestamp_provenance?: 'decoded_pts' | 'live_media_time' | 'unverified';
  frame_duration_us?: number;
  failure_reason?: string;
}

export interface FramePage {
  start_us: number;
  end_us: number;
  payload: Blob;
  people: boolean;
}

export interface AssetGeometryTrack {
  /** Original-clock replay pages for longer runs. Legacy tracks keep samples inline. */
  pages?: FramePage[];
  movement_by_track?: Record<string, Record<number, number>>;
  au_samples?: FrameGeometrySample[];
  soundtrack?: import('./voice').Soundtrack;
  schema_version: typeof SCHEMA_VERSION;
  asset_id: string;
  analysis_run_id: string;
  provider_version: string;
  sample_interval_us: number;
  samples: FrameGeometrySample[];
  /** Presentation-order index of all decoded source frames, not nominal sample positions. */
  frame_timestamps_us?: number[];
  source_hash?: string;
}

export interface AnalysisCheckpoint {
  auto_select_face?: boolean;
  selected_face?: NormalizedBox;
  asset_id: string;
  analysis_run_id: string;
  last_timestamp_us: number;
  duration_us: number;
  processed_frames: number;
  skipped_frames: number;
  model_failures: number;
  updated_at_iso: string;
  restart_required?: boolean;
  source_hash?: string;
  config_fingerprint?: string;
}

export interface AuProviderConfig {
  enabled: boolean;
  endpoint_url: string;
  provider_name: string;
  provider_version: string;
  license_attestation: string;
  validation_reference: string;
  allow_non_localhost: boolean;
}

export interface ValidationAcceptanceCriteria {
  min_precision: number;
  min_recall: number;
  max_onset_error_ms: number;
  max_fp_per_usable_hour: number;
  min_usable_coverage_pct: number;
  iou_match_threshold: number;
}

export interface ProjectSettings {
  schema_version: typeof SCHEMA_VERSION;
  project_name: string;
  intended_use_note: string;
  local_only_enforced: boolean;
  telemetry_disabled: boolean;
  retention_policy: 'retain_originals_local' | 'invalidate_derived_on_source_delete';
  export_include_media_default: boolean;
  au_provider: AuProviderConfig;
  validation_criteria: ValidationAcceptanceCriteria;
}

export interface WorkspaceState {
  schema_version: typeof SCHEMA_VERSION;
  settings: ProjectSettings;
  events: RecordingEvent[];
  assets: Asset[];
  relationships: SourceRelationship[];
  shots: Shot[];
  tracks: Track[];
  subjects: Subject[];
  subject_links: SubjectLink[];
  analysis_runs: AnalysisRun[];
  observations: Observation[];
  reviews: Review[];
  report_revisions: ReportRevision[];
}

export interface ObservationDictionaryEntry {
  event_definition_id: string;
  label: string;
  required_region: 'face' | 'body' | 'hands' | 'audio_transcript';
  coordinate_system: string;
  operational_meaning: string;
  temporal_window_note: string;
  allowed_conditions: string;
  disallowed_interpretations: string[];
  automated_capability: 'mediapipe_geometry_phase2' | 'human_coding_only';
  default_units: string | null;
}

export interface AdapterDescriptor {
  adapter_id: string;
  role:
    | 'media_decoding'
    | 'geometry_detection'
    | 'au_estimation'
    | 'tracking'
    | 'event_extraction'
    | 'storage'
    | 'report_rendering';
  name: string;
  version: string;
  status: 'active' | 'configurable_local_gate';
  pinned_assets?: Array<{ name: string; sha256: string }>;
  outputs: string[];
  score_semantics: string;
  license_status: string;
  validated_conditions: string;
  failure_behavior: string;
  gate_reason: string | null;
}

export function createEmptyWorkspaceState(): WorkspaceState {
  return {
    schema_version: SCHEMA_VERSION,
    settings: {
      schema_version: SCHEMA_VERSION,
      project_name: 'Local Evidence Workspace',
      intended_use_note:
        'Evidence-based description of visible facial and body movements; excludes psychological, emotional, deception, or biometric identity claims.',
      local_only_enforced: true,
      telemetry_disabled: true,
      retention_policy: 'invalidate_derived_on_source_delete',
      export_include_media_default: false,
      au_provider: {
        enabled: false,
        endpoint_url: 'http://127.0.0.1:8765/v1/au-analyze',
        provider_name: '',
        provider_version: '',
        license_attestation: '',
        validation_reference: '',
        allow_non_localhost: false,
      },
      validation_criteria: {
        min_precision: 0.75,
        min_recall: 0.7,
        max_onset_error_ms: 400,
        max_fp_per_usable_hour: 12,
        min_usable_coverage_pct: 50,
        iou_match_threshold: 0.3,
      },
    },
    events: [],
    assets: [],
    relationships: [],
    shots: [],
    tracks: [],
    subjects: [],
    subject_links: [],
    analysis_runs: [],
    observations: [],
    reviews: [],
    report_revisions: [],
  };
}
