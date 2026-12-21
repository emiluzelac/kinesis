import { packRevisions } from './revisionStorage';
import {
  SCHEMA_VERSION,
  type AdapterDescriptor,
  type Asset,
  type Observation,
  type ObservationDictionaryEntry,
  type ReasonCode,
  type ReportRevision,
  type ReportSentence,
  type SourceCategory,
  type WorkspaceState,
  type Track,
  type SubjectLink,
} from './schema';
import {
  US_PER_MIN,
  formatDurationCompactUs,
  formatIntervalUs,
} from './timecode';
import { computePositiveCoverage, fullyCovered, usableRegionTime, type SubjectRegionCoverage } from './coverage';
import { activeAnalysisRun, activeAssetTracks, currentAssetObservations, countPopulations, isReportedDetection, REPORTED_COUNT_POLICY } from './measurementPolicy';
import { sourceFamilyMap, sameSourceFamily, uncertainFamilyRelationship, assetMeasurementProblems, measurementSignature } from './sourceLineage';
import { captureReportDependencies } from './reportSnapshots';
import { validateAndMigrateWorkspace } from './workspaceValidation';

import { PINNED_MEDIAPIPE_ASSETS } from '../../config/vision-assets';
export { PINNED_MEDIAPIPE_ASSETS };

/**
 * Declared Observation Dictionary covering Phase 1–4 observable events & attributed statements.
 */
export const OBSERVATION_DICTIONARY: ObservationDictionaryEntry[] = [
  {
    event_definition_id: 'head_nod:v1',
    label: 'Head nod sequence',
    required_region: 'face',
    coordinate_system: 'Camera-relative vertical pitch oscillation (image Y-axis)',
    operational_meaning:
      'Research geometry rule: an observed pitch excursion of at least 9.5 degrees, reversal of at least 6.5 degrees, and return within 3 degrees of the earlier baseline.',
    temporal_window_note: 'A complete observed cycle takes 0.2–2.5 seconds within one continuous accepted-frame segment. Static pitch holds are not cycles. Current algorithm: 3.0-research.',
    allowed_conditions: 'Frontal or three-quarter view with unobstructed brow/chin contour.',
    disallowed_interpretations: ['agreement', 'submission', 'approval', 'compliance'],
    automated_capability: 'mediapipe_geometry_phase2',
    default_units: 'cycles',
  },
  {
    event_definition_id: 'head_turn:v1',
    label: 'Head turn direction',
    required_region: 'face',
    coordinate_system: 'Image-frame horizontal yaw (toward image-left or image-right)',
    operational_meaning:
      'Research geometry rule: yaw changes at least 16 degrees from an earlier accepted orientation and remains changed for at least 400 milliseconds. Initial static orientation is not a turn.',
    temporal_window_note: 'Measured against an earlier accepted frame within one continuous shot. Current algorithm: 3.0-research.',
    allowed_conditions: 'Visible face contour; camera angle documented in shot metadata.',
    disallowed_interpretations: ['avoidance', 'dishonesty', 'disengagement', 'deception'],
    automated_capability: 'mediapipe_geometry_phase2',
    default_units: 'direction',
  },
  {
    event_definition_id: 'visible_eye_closure:v1',
    label: 'Eye-closure model estimate',
    required_region: 'face',
    coordinate_system: 'MediaPipe AR eyeBlinkLeft and eyeBlinkRight coefficients; not directly measured eyelid aperture',
    operational_meaning:
      'A research event when both eyeBlink model coefficients exceed 0.55 (their minimum is used). The coefficients do not independently establish unoccluded visible eyelid closure.',
    temporal_window_note: 'Estimated onset to offset within accepted decoded frames; gaps split the event. Current algorithm: 3.0-research.',
    allowed_conditions: 'Eye region clear of glasses glare, hair, or severe motion blur.',
    disallowed_interpretations: ['fatigue', 'disdain', 'concealment', 'stress'],
    automated_capability: 'mediapipe_geometry_phase2',
    default_units: 'state',
  },
  {
    event_definition_id: 'mouth_opening:v1',
    label: 'Mouth-opening model estimate',
    required_region: 'face',
    coordinate_system: 'MediaPipe AR jawOpen coefficient; not directly measured lip separation',
    operational_meaning: 'A research event from mouth-opening model coefficients; it does not independently verify visible lip separation or local absence of occlusion.',
    temporal_window_note: 'Accepted decoded frames are required; missing coverage remains unknown. Current algorithm: 3.0-research.',
    allowed_conditions: 'Lower face unobstructed by hand, microphone, or mask.',
    disallowed_interpretations: ['surprise', 'shock', 'fear', 'happiness'],
    automated_capability: 'mediapipe_geometry_phase2',
    default_units: 'state',
  },
  {
    event_definition_id: 'hand_raising:v1',
    label: 'Hand raising',
    required_region: 'hands',
    coordinate_system: 'Wrist elevation relative to shoulder line in image frame',
    operational_meaning:
      'One or both visible hands elevate above the torso mid-line or shoulder line.',
    temporal_window_note: 'Tracked explicitly per person; unresolved crossings are indeterminate.',
    allowed_conditions: 'Upper body and wrist visible within frame boundaries.',
    disallowed_interpretations: ['aggression', 'defensiveness', 'confidence'],
    automated_capability: 'mediapipe_geometry_phase2',
    default_units: 'side',
  },
  {
    event_definition_id: 'arm_cross_position:v1',
    label: 'Arms crossed across torso',
    required_region: 'body',
    coordinate_system: 'Forearm overlap across torso bounding region',
    operational_meaning: 'Visible forearms folded across the front of the torso.',
    temporal_window_note: 'Duration bounded by visible entry and release within one shot.',
    allowed_conditions: 'Torso and both forearms clearly visible without heavy occlusion.',
    disallowed_interpretations: ['defensiveness', 'closed-mindedness', 'resistance'],
    automated_capability: 'mediapipe_geometry_phase2',
    default_units: 'state',
  },
  {
    event_definition_id: 'body_orientation:v1',
    label: 'Angled shoulder-axis state',
    required_region: 'body',
    coordinate_system: 'Shoulder-axis orientation relative to camera plane',
    operational_meaning: 'Research state estimate from the absolute shoulder depth difference plus the absolute shoulder height difference divided by max(0.05, horizontal shoulder span). It describes an angled shoulder axis, not an observed turn or change.',
    temporal_window_note: 'Continuous accepted-frame state segments only; camera movement is a separate possible influence. Current algorithm: 3.0-research.',
    allowed_conditions: 'Upper torso landmarks unobstructed.',
    disallowed_interpretations: ['dominance', 'engagement', 'attraction', 'anxiety'],
    automated_capability: 'mediapipe_geometry_phase2',
    default_units: 'state',
  },
  {
    event_definition_id: 'participant_statement:v1',
    label: 'Attributed participant statement',
    required_region: 'audio_transcript',
    coordinate_system: 'Verbatim transcript timestamped to source audio',
    operational_meaning:
      'Explicit spoken self-report by a participant, preserved as evidence of the statement only.',
    temporal_window_note: 'Exact speech segment interval; never treated as verified internal state.',
    allowed_conditions: 'Audible speech with attributed transcript reference and review status.',
    disallowed_interpretations: ['verified internal emotion', 'objective truthfulness'],
    automated_capability: 'human_coding_only',
    default_units: 'quote',
  },
];

export const REASON_CODE_LABELS: Record<ReasonCode, string> = {
  face_not_detected: 'Face tracking unavailable',
  hand_landmarks_not_detected: 'Hand landmarks not detected',
  hand_inputs_unavailable: 'Wrist or shoulder points unavailable',
  face_occluded: 'Face or lower face occluded / not visible',
  hand_obscured: 'Hand obscured or out of frame',
  face_too_small: 'Face bounding region too small',
  unsupported_camera_angle: 'Unsupported camera angle',
  motion_blur: 'Motion blur degraded region visibility',
  insufficient_visible_duration: 'Too few usable measurements',
  crossing_unresolved: 'Unresolved person crossing (association suspended)',
  shot_boundary_reset: 'Tracking reset at camera cut boundary',
  missing_frames: 'Dropped or unavailable source frames',
  timing_uncertain: 'Source timing or synchronization uncertain',
  uncalibrated_raw_output: 'Uncalibrated raw estimate (not a correctness probability)',
  unvalidated_detector_disabled: 'Automated detector disabled pending validation gate',
  insufficient_comparable_footage: 'Insufficient comparable footage',
  non_replayable_preview: 'Non-replayable unrecorded preview',
  low_illumination: 'Low illumination degraded landmark reliability',
  stale_live_overlay_suppressed: 'Stale live overlay suppressed due to inference lag',
  decode_failure: 'Frame decoding failed; evidence is unavailable',
  model_failure: 'Model execution failed; no visibility or event conclusion is established',
  unverified_legacy_evidence: 'Legacy evidence metadata has not been independently verified',
};

/**
 * Full Adapter Boundary Register across Phases 1–4.
 */
export const ADAPTER_REGISTRY: AdapterDescriptor[] = [
  {
    adapter_id: 'web-video-decoder:1.0.0',
    role: 'media_decoding',
    name: 'Browser Media Decoder & SHA-256 Hasher',
    version: '1.0.0',
    status: 'active',
    outputs: [
      'Decoded video presentation timestamps (requestVideoFrameCallback)',
      'Integer microsecond timeline [start_us, end_us)',
      'Streaming SHA-256 byte integrity check',
      'Container dimensions, nominal/measured FPS, VFR & decode warnings',
    ],
    score_semantics: 'Exact byte hash and decoded media timestamps (not authenticity proof)',
    license_status: 'Standard W3C browser APIs (local execution only)',
    validated_conditions: 'HTML5-decodable local video containers (MP4, WebM, MOV)',
    failure_behavior: 'Records explicit decode_warnings; never fabricates timestamps on decode failure',
    gate_reason: null,
  },
  {
    adapter_id: `mediapipe-tasks-vision:${PINNED_MEDIAPIPE_ASSETS.packageVersion}`,
    role: 'geometry_detection',
    name: 'Local MediaPipe Face / Pose / Hand Landmarker',
    version: PINNED_MEDIAPIPE_ASSETS.packageVersion,
    status: 'active',
    pinned_assets: [
      { name: PINNED_MEDIAPIPE_ASSETS.faceLandmarker.name, sha256: PINNED_MEDIAPIPE_ASSETS.faceLandmarker.sha256 },
      { name: PINNED_MEDIAPIPE_ASSETS.poseLandmarker.name, sha256: PINNED_MEDIAPIPE_ASSETS.poseLandmarker.sha256 },
      { name: PINNED_MEDIAPIPE_ASSETS.handLandmarker.name, sha256: PINNED_MEDIAPIPE_ASSETS.handLandmarker.sha256 },
    ],
    outputs: [
      '478 face landmarks generated, 106 stored per face + 3D pose transformation matrix',
      '52 MediaPipe AR blendshapes (explicitly separated from FACS AUs)',
      '33 pose landmarks & 21 hand landmarks per visible hand',
    ],
    score_semantics:
      'Uncalibrated monocular geometry estimates and AR blendshapes; NEVER substituted for FACS AU presence/intensity or presented as correctness probabilities.',
    license_status: 'Apache 2.0 (pinned local WASM + .task models)',
    validated_conditions:
      'Independent event validation in declared deployment conditions remains required. Workbench statistics are exploratory.',
    failure_behavior:
      'Background SDK logging is blocked in inference workers. Quality rules withhold unsupported measurements; missing detections do not establish physical occlusion.',
    gate_reason: null,
  },
  {
    adapter_id: 'cut-aware-tracker:2.0.0',
    role: 'tracking',
    name: 'Cut-Aware Multi-Person Track Associator',
    version: '2.0.0',
    status: 'active',
    outputs: [
      'Within-shot persistent Track IDs (independent of detector array index)',
      'Explicit face/hand-to-body spatial association',
      'Shot-cut reset & crossing_unresolved ambiguity flags',
    ],
    score_semantics: 'Temporary within-shot spatial association only; zero biometric identity search or face embeddings.',
    license_status: 'First-party local TypeScript implementation',
    validated_conditions: 'Resets cleanly at camera cuts; suspends association on overlapping crossings',
    failure_behavior: 'Emits indeterminate / crossing_unresolved rather than silently swapping person tracks',
    gate_reason: null,
  },
  {
    adapter_id: 'temporal-event-extractor:2.0.0',
    role: 'event_extraction',
    name: 'Declared Temporal Event & Shot-Cut Extractor',
    version: '2.0.0',
    status: 'active',
    outputs: [
      'Histogram discontinuity shot boundaries',
      '7 declared observable movement events (head nod, head turn, eye closure, mouth opening, hand raising, arm cross, body orientation)',
      'Separate raw and moving-average smoothed measurements',
    ],
    score_semantics:
      'Automated outputs are uncalibrated research estimates. Editable Validation Workbench checks do not establish independent validation or remove this status.',
    license_status: 'First-party deterministic temporal state machines',
    validated_conditions: 'Single continuous shot with unoccluded required anatomical region',
    failure_behavior: 'Resets temporal buffers on cuts and unobservable gaps; never interpolates across missing frames',
    gate_reason: null,
  },
  {
    adapter_id: 'indexeddb-local-store:2.0.0',
    role: 'storage',
    name: 'Local-First IndexedDB, Checkpoints & Folder Exporter',
    version: '2.0.0',
    status: 'active',
    outputs: [
      'Durable local workspace transactions (tx.oncomplete confirmed)',
      'Original media blobs, frame geometry tracks & restart notices (new run from frame zero)',
      'HTML/Print-PDF, JSON, CSV, Workspace Backup & optional File System folder export',
    ],
    score_semantics: 'Confirmed only after IDB transaction oncomplete; browser eviction risk disclosed',
    license_status: 'Standard W3C IndexedDB / File System Access API (zero cloud telemetry)',
    validated_conditions: 'Local browser storage with explicit quota and write-failure surfacing',
    failure_behavior: 'Never displays Saved before commit; surfaces QuotaExceededError and write errors visibly',
    gate_reason: null,
  },
  {
    adapter_id: 'template-report-renderer:2.0.0',
    role: 'report_rendering',
    name: 'Deterministic Asset / Subject / Event Report Renderer',
    version: '2.0.0',
    status: 'active',
    outputs: [
      'Versioned Asset, Subject, and Multi-View Event ReportRevisions',
      'Evidence-linked plain descriptions with clickable interval replay',
      'Matched-condition historical comparisons & deduplication audits',
    ],
    score_semantics: 'Deterministic approved templates only; no generative psychological extrapolation',
    license_status: 'First-party deterministic renderer',
    validated_conditions: 'Every observation sentence retains evidence_refs, hashes, and review status',
    failure_behavior: 'Invalidates dependent reports on SubjectLink or source retention changes',
    gate_reason: null,
  },
  {
    adapter_id: 'pluggable-local-facs-au:1.0.0',
    role: 'au_estimation',
    name: 'Pluggable Local FACS Action Unit Worker Adapter',
    version: 'User-configured local worker',
    status: 'configurable_local_gate',
    outputs: ['FACS AU presence estimates', 'FACS AU ordinal intensity estimates'],
    score_semantics:
      'Preserves provider raw/calibrated AU semantics separately from MediaPipe blendshapes. Never substitutes blendshapes for FACS AUs.',
    license_status:
      'Disabled by default: OpenFace 3.0 is restricted to noncommercial research; Py-Feat multitask weights lack commercial clearance. Enable only with your own cleared local worker endpoint and recorded license attestation.',
    validated_conditions: 'Requires explicit local endpoint authorization, license attestation, and held-out FACS coder validation',
    failure_behavior:
      'Remains disabled until configured and attested; network/worker failures degrade cleanly without blocking MediaPipe geometry or human coding.',
    gate_reason:
      'Licensing & Deployment Gate: Connect a commercially cleared local FACS AU worker (e.g. http://127.0.0.1:8765) and record software/weight license attestation in Settings below to activate.',
  },
];

const PROHIBITED_INFERENCE_TERMS: Array<{ term: string; pattern: RegExp; guidance: string }> = [
  { term: 'anger / angry', pattern: /\b(anger|angry)\b/i, guidance: 'Describe visible brow lowering or lip tightening instead of anger.' },
  { term: 'anxiety / anxious', pattern: /\b(anxiety|anxious)\b/i, guidance: 'Describe observable posture or movement frequency instead of anxiety.' },
  { term: 'deception / deceptive / lie / lying', pattern: /\b(deception|deceptive|lying|lies|lied|truthful|truthfulness|dishonest|dishonesty)\b/i, guidance: 'Nonverbal cues do not reliably establish deception or truthfulness.' },
  { term: 'defensiveness / defensive', pattern: /\b(defensive|defensiveness|closed-minded)\b/i, guidance: 'Describe visible arm position across the torso instead of defensiveness.' },
  { term: 'avoidance / avoidant', pattern: /\b(avoidance|avoidant|evasive)\b/i, guidance: 'Describe head orientation direction (e.g., toward image-left) instead of avoidance.' },
  { term: 'sincerity / sincere / genuine happiness', pattern: /\b(sincere|sincerity|genuine happiness|happy|happiness)\b/i, guidance: 'Describe visible lip-corner or cheek movement instead of happiness or sincerity.' },
  { term: 'attraction / attracted', pattern: /\b(attraction|attracted)\b/i, guidance: 'Do not infer attraction from appearance.' },
  { term: 'confidence / confident', pattern: /\b(confident|confidence score|low confidence person)\b/i, guidance: 'Do not infer personal confidence from posture or gaze.' },
  { term: 'stress / stressed', pattern: /\b(stressed|stress level|increasing stress)\b/i, guidance: 'Describe observable movement counts per usable time without attributing stress.' },
  { term: 'guilty / guilt / suspicious', pattern: /\b(guilt|guilty|suspicious)\b/i, guidance: 'Do not infer guilt or suspicion from appearance.' },
  { term: 'personality / mental health', pattern: /\b(personality trait|mental health|depressed|depression)\b/i, guidance: 'Mental health and personality are outside observable video analysis.' },
];

export interface InferenceValidationResult {
  valid: boolean;
  violations: Array<{ term: string; guidance: string }>;
}

export function validateNonInferentialText(
  text: string,
  sourceCategory: SourceCategory = 'human_annotation',
): InferenceValidationResult {
  if (sourceCategory === 'participant_statement') {
    return { valid: true, violations: [] };
  }
  const violations: Array<{ term: string; guidance: string }> = [];
  for (const rule of PROHIBITED_INFERENCE_TERMS) {
    if (rule.pattern.test(text)) {
      violations.push({ term: rule.term, guidance: rule.guidance });
    }
  }
  return {
    valid: violations.length === 0,
    violations,
  };
}

export function getDictionaryEntry(eventDefId: string): ObservationDictionaryEntry | undefined {
  return OBSERVATION_DICTIONARY.find((d) => d.event_definition_id === eventDefId);
}

export function generateObservationSentence(
  obs: Observation,
  subjectLabel: string,
): string {
  const def = getDictionaryEntry(obs.event_definition_id);
  const label = def ? def.label.toLowerCase() : obs.event_definition_id;
  const intervalStr = formatIntervalUs(obs.interval);
  const finalityPrefix = obs.finality === 'provisional' ? 'Provisional: ' : '';

  if (obs.source_category === 'participant_statement' && obs.transcript_source) {
    return `${finalityPrefix}${subjectLabel} stated "${obs.transcript_source.verbatim_quote}" during ${intervalStr} (attributed transcript ${obs.transcript_source.transcript_ref}; statement evidence only, not independent verification of internal state).`;
  }

  const methodTag =
    obs.source_category === 'human_annotation'
      ? 'human-coded'
      : obs.calibrated_confidence !== null
        ? `machine estimate with supplied confidence metadata (${obs.calibration_version ?? 'calibration provenance unavailable'}; not independently verified by this workspace)`
        : 'machine-estimated (uncalibrated)';

  if (obs.state === 'detected') {
    const showUnits =
      obs.units && !['direction', 'state', 'quote', 'side'].includes(obs.units);
    const valPart =
      obs.value !== null && obs.value !== ''
        ? ` (${obs.value}${showUnits ? ` ${obs.units}` : ''})`
        : '';
    return `${finalityPrefix}${subjectLabel}: ${label}${valPart} detected during ${intervalStr} [${methodTag}; review: ${obs.review_status}].`;
  }

  if (obs.state === 'not_detected') {
    return `${finalityPrefix}${subjectLabel}: ${label} was not detected within evaluated visible interval ${intervalStr} [${methodTag}; bounded to observed footage].`;
  }

  if (obs.state === 'unobservable') {
    const reasons =
      obs.reason_codes.length > 0
        ? obs.reason_codes.map((r) => REASON_CODE_LABELS[r] || r).join('; ')
        : 'required region unavailable';
    return `${finalityPrefix}${subjectLabel}: ${label} was unobservable during ${intervalStr} (${reasons}); excluded from usable denominator.`;
  }

  const reasons =
    obs.reason_codes.length > 0
      ? obs.reason_codes.map((r) => REASON_CODE_LABELS[r] || r).join('; ')
      : 'ambiguous or conflicting inputs';
  return `${finalityPrefix}${subjectLabel}: ${label} remained indeterminate during ${intervalStr} (${reasons}).`;
}

export function rateEligible(obs: Observation, tracks: Track[], observations: Observation[]) {
  return fullyCovered(obs, tracks, observations, item => {
    const region = getDictionaryEntry(item.event_definition_id)?.required_region;
    return region === 'audio_transcript' ? undefined : region;
  });
}

export function computeAssetUsableCoverage(
  asset: Asset,
  observations: Observation[],
  tracks: Track[],
  subjectLinks: SubjectLink[] = [],
  eventDefinitionId?: string,
): SubjectRegionCoverage {
  return computePositiveCoverage(asset, tracks, observations, (obs) => {
    const region = getDictionaryEntry(obs.event_definition_id)?.required_region;
    return region === 'face' || region === 'body' || region === 'hands' ? region : undefined;
  }, subjectLinks, eventDefinitionId);
}

const RESEARCH_LIMITATIONS = [
  'Research output only. Application checks and editable evaluation thresholds do not establish independent validation, calibration, or fitness for a deployment population.',
  'Observations describe measured geometry, model estimates, human annotations, or attributed statements. They do not establish emotion, sincerity, deception, intent, or biometric identity.',
  REPORTED_COUNT_POLICY,
  'Usable subject-region time includes only positively recorded measurement intervals. Missing coverage remains unknown; source duration is reported separately.',
  'Source independence and person correspondence rely on the recorded human links and lineage metadata. Unverified recording provenance remains an assumption, not an independently established fact.',
];

function scopeData(state: WorkspaceState, scope: ReportRevision['scope'], id: string) {
  const links = state.subject_links.filter((link) => link.status === 'active' && (scope !== 'subject' || link.subject_id === id));
  const subjectAssetIds = new Set(links.map((link) => link.asset_id));
  const assets = state.assets.filter((asset) => scope === 'asset' ? asset.asset_id === id
    : scope === 'event' ? asset.recording_event_id === id : subjectAssetIds.has(asset.asset_id));
  const linkedTrackIds = new Set(links.map((link) => link.track_id));
  const tracks = assets.flatMap((asset) => activeAssetTracks(state, asset)).filter((track) => scope !== 'subject' || linkedTrackIds.has(track.track_id));
  const observations = assets.flatMap((asset) => currentAssetObservations(state, asset))
    .filter((obs) => scope !== 'subject' || linkedTrackIds.has(obs.track_id))
    .sort((a, b) => a.asset_id.localeCompare(b.asset_id) || a.interval.start_us - b.interval.start_us || a.observation_id.localeCompare(b.observation_id));
  return { assets, tracks, observations, links };
}

function buildScopedReport(
  state: WorkspaceState, scope: ReportRevision['scope'], id: string, title: string,
  diffSummary: string, previousRevision?: ReportRevision | null,
): ReportRevision {
  const { assets, tracks, observations, links } = scopeData(state, scope, id);
  const coverage = assets.map((asset) => computeAssetUsableCoverage(asset,
    observations.filter((obs) => obs.asset_id === asset.asset_id),
    tracks.filter((track) => track.asset_id === asset.asset_id), links));
  const sum = (field: 'total_duration_us' | 'total_subject_us' | 'usable_face_us' | 'usable_body_us' | 'usable_hand_us') => coverage.reduce((n, cov) => n + cov[field], 0);
  const snapshot = captureReportDependencies(state, assets.map((asset) => asset.asset_id), observations.map((obs) => obs.observation_id), tracks.map((track) => track.track_id), scope !== 'subject', { scope, id });
  const replay = assets.length > 0 && assets.every((asset) => asset.replayable && asset.retention_status === 'retained' && asset.hash_verified);
  const attempts = state.analysis_runs.filter(run => assets.some(a => a.asset_id === run.asset_id)
    && run.provider_id !== 'live-capture-provisional' && ['incomplete', 'failed', 'cancelled'].includes(run.completion_state));
  const populations = countPopulations(observations);
  const sentences: ReportSentence[] = [{
    sentence_id: `sent-meta-${scope}-${id}`,
    text: `${assets.length} source recording(s), ${formatDurationCompactUs(sum('total_duration_us'))} source time, and ${formatDurationCompactUs(sum('total_subject_us'))} tracked subject-time summed across source views. Repeated views are not unique event minutes. Positive measured region coverage: face ${formatDurationCompactUs(sum('usable_face_us'))}; body ${formatDurationCompactUs(sum('usable_body_us'))}; hands ${formatDurationCompactUs(sum('usable_hand_us'))}. Event rates require their specific feature coverage; missing measurements are unknown.`,
    observation_id: null, evidence_refs: [], source_category: 'summary_meta', review_status: null,
  }, {
    sentence_id: `sent-populations-${scope}-${id}`,
    text: `Separate evidence populations: ${populations.automated} final automated detection row(s), including ${populations.confirmed} reviewed-confirmed/corrected row(s); ${populations.human} human reference annotation(s). These categories are not added to estimate physical event counts.`,
    observation_id: null, evidence_refs: [], source_category: 'summary_meta', review_status: null,
  }];
  if (scope === 'subject') {
    const baseline = computeSubjectPersonalBaseline(state, id);
    for (const row of baseline.rows) {
      if (row.total_detected === 0 && row.eligible_recordings === 0 && !row.withheld_reason) continue;
      const ids = new Set(row.representative_asset_ids);
      const contributing = observations.filter((obs) => ids.has(obs.asset_id) && obs.event_definition_id === row.event_definition_id && isReportedDetection(obs) && rateEligible(obs, tracks, observations));
      sentences.push({
        sentence_id: `sent-subj-rate-${id}-${row.event_definition_id}`,
        text: row.withheld_reason ? `${row.label}: aggregate withheld. ${row.withheld_reason}`
          : `Descriptive aggregate for ${row.label}: ${row.total_detected} final automated detection row(s) in ${row.eligible_recordings} independent source group(s), across ${formatDurationCompactUs(row.total_usable_us)} usable subject-region time (${row.mean_rate_per_usable_min?.toFixed(2)} / usable subject-min). This is an unvalidated measurement summary.`,
        observation_id: null, evidence_refs: contributing.flatMap((obs) => obs.evidence_refs), source_category: 'summary_meta', review_status: null,
      });
    }
  }
  if (scope === 'event') {
    const event = state.events.find((item) => item.recording_event_id === id)!;
    sentences.push({ sentence_id: `sent-event-${id}`, observation_id: null, evidence_refs: [], source_category: 'summary_meta', review_status: null,
      text: `Recording event: ${event.title}; asserted date ${event.asserted_date_iso ?? 'unknown'} (${event.date_precision}; provenance ${event.provenance_verified ? 'documented' : 'unverified'}). Views are listed separately in source-time coordinates. Source/subject minutes across views are not independent event minutes. Synchronization relationships and uncertainties are preserved in the dependency snapshot; no automatic cross-view event fusion is claimed.` });
  }
  for (const obs of observations) {
    const link = links.find((item) => item.track_id === obs.track_id && item.asset_id === obs.asset_id);
    const subject = state.subjects.find((item) => item.subject_id === link?.subject_id);
    const asset = assets.find((item) => item.asset_id === obs.asset_id)!;
    sentences.push({
      sentence_id: `sent-${scope}-${obs.observation_id}`,
      text: `[Source: ${asset.filename}; track: ${obs.track_id}; run: ${obs.analysis_run_id}] ${generateObservationSentence(obs, subject?.alias ?? 'Unlinked track')}`,
      observation_id: obs.observation_id, evidence_refs: structuredClone(obs.evidence_refs),
      source_category: obs.source_category, review_status: obs.review_status,
    });
  }
  const next = (previousRevision?.revision_number ?? 0) + 1;
  return {
    schema_version: SCHEMA_VERSION, report_revision_id: `rep-${scope}-${id}-r${next}-${Date.now().toString(36)}`,
    scope, scope_id: id, title, revision_number: next, created_at_iso: new Date().toISOString(),
    source_asset_ids: assets.map((asset) => asset.asset_id), source_hashes: Object.fromEntries(assets.map((asset) => [asset.asset_id, asset.content_hash])),
    analysis_run_ids: snapshot.analysis_runs.map((run) => run.analysis_run_id), review_ids: snapshot.reviews.map((review) => review.review_id),
    subject_link_revisions: Object.fromEntries(links.filter((link) => tracks.some((track) => track.track_id === link.track_id)).map((link) => [link.track_id, link.revision])),
    previous_revision_id: previousRevision?.report_revision_id ?? null, diff_summary: diffSummary, invalidated_by_change: null,
    replay_available: replay, non_replayable_notice: replay ? null : 'One or more originals are unavailable or unverified. Snapshot metadata does not guarantee present-day media availability.',
    retention_policy_snapshot: state.settings.retention_policy,
    total_duration_us: sum('total_duration_us'), total_subject_us: sum('total_subject_us'),
    usable_face_us: sum('usable_face_us'), usable_body_us: sum('usable_body_us'), usable_hand_us: sum('usable_hand_us'),
    sentences: structuredClone(sentences), limitations: [...RESEARCH_LIMITATIONS,
      ...attempts.map(run => `${run.completion_state} attempt ${run.analysis_run_id} excluded from automated results. Processed ${run.coverage.processed_frames} frames. ${run.failure_reason ?? ''}`),
      ...(coverage.some((cov) => cov.coverage_status !== 'measured') ? ['Positive coverage is missing or incomplete for one or more sources; unmeasured intervals do not enter usable denominators.'] : [])],
    dependency_snapshot: snapshot,
  };
}

export function buildAssetReportRevision(state: WorkspaceState, assetId: string, diffSummary: string, previousRevision?: ReportRevision | null): ReportRevision {
  const asset = state.assets.find((item) => item.asset_id === assetId);
  if (!asset) throw new Error(`Asset ${assetId} not found`);
  return buildScopedReport(state, 'asset', assetId, `Evidence Report: ${asset.filename}`, diffSummary, previousRevision);
}

export function buildSubjectReportRevision(state: WorkspaceState, subjectId: string, diffSummary: string, previousRevision?: ReportRevision | null): ReportRevision {
  const subject = state.subjects.find((item) => item.subject_id === subjectId);
  if (!subject) throw new Error(`Subject ${subjectId} not found`);
  return buildScopedReport(state, 'subject', subjectId, `Subject Report: ${subject.alias}`, diffSummary, previousRevision);
}

export function buildEventReportRevision(state: WorkspaceState, eventId: string, diffSummary: string, previousRevision?: ReportRevision | null): ReportRevision {
  const event = state.events.find((item) => item.recording_event_id === eventId);
  if (!event) throw new Error(`RecordingEvent ${eventId} not found`);
  return buildScopedReport(state, 'event', eventId, `Event Report: ${event.title}`, diffSummary, previousRevision);
}

export function invalidateDependentReports(reports: ReportRevision[], affectedAssetIds: string | string[], reason: string): ReportRevision[] {
  const assetIds = typeof affectedAssetIds === 'string' ? [affectedAssetIds] : affectedAssetIds;
  return reports.map((report) => report.source_asset_ids.some((id) => assetIds.includes(id)) && !report.invalidated_by_change
    ? { ...report, invalidated_by_change: reason } : report);
}

/** Invoke after any evidence/provenance mutation. Old dependency snapshots remain untouched. */
export function refreshDependentReports(state: WorkspaceState, assetIds: string[], reason: string): WorkspaceState {
  const latest = new Map<string, ReportRevision>();
  for (const report of state.report_revisions) {
    const key = `${report.scope}:${report.scope_id}`;
    if (!latest.has(key) || latest.get(key)!.revision_number < report.revision_number) latest.set(key, report);
  }
  const affected = [...latest.values()].filter((report) => report.source_asset_ids.some((id) => assetIds.includes(id))
    || scopeData(state, report.scope, report.scope_id).assets.some((asset) => assetIds.includes(asset.asset_id)));
  const affectedKeys = new Set(affected.map((report) => `${report.scope}:${report.scope_id}`));
  const revisions = state.report_revisions.map((report) => affectedKeys.has(`${report.scope}:${report.scope_id}`) && !report.invalidated_by_change ? { ...report, invalidated_by_change: reason } : report);
  for (const prior of affected) {
    if (prior.scope === 'asset' && state.assets.some((asset) => asset.asset_id === prior.scope_id)) revisions.push(buildAssetReportRevision(state, prior.scope_id, reason, prior));
    if (prior.scope === 'subject' && state.subjects.some((subject) => subject.subject_id === prior.scope_id)) revisions.push(buildSubjectReportRevision(state, prior.scope_id, reason, prior));
    if (prior.scope === 'event' && state.events.some((event) => event.recording_event_id === prior.scope_id)) revisions.push(buildEventReportRevision(state, prior.scope_id, reason, prior));
  }
  return { ...state, report_revisions: revisions };
}

export interface ComparisonSideMetrics {
  asset_id: string; filename: string; event_title: string; provider_version: string; segment_condition_summary: string;
  detected_count: number; human_reference_count: number; confirmed_detection_count: number;
  unobservable_count: number; indeterminate_count: number; usable_region_us: number; total_duration_us: number; total_subject_us: number;
  rate_per_usable_min: number | null;
}
export interface HistoricalComparisonResult {
  comparable: boolean; verdict: 'descriptive_comparison_eligible' | 'insufficient_comparable_evidence';
  event_definition_id: string; subject_id: string; left: ComparisonSideMetrics | null; right: ComparisonSideMetrics | null;
  disqualifying_reasons: string[]; comparability_caveats: string[]; deduplication_notice: string | null; incompatible_versions: boolean;
}

function comparisonSide(state: WorkspaceState, subjectId: string, asset: Asset, definitionId: string): { metrics: ComparisonSideMetrics; problems: string[] } {
  const run = activeAnalysisRun(state, asset);
  const links = state.subject_links.filter((link) => link.asset_id === asset.asset_id && link.subject_id === subjectId && link.status === 'active');
  const trackIds = new Set(links.map((link) => link.track_id));
  const tracks = activeAssetTracks(state, asset).filter((track) => trackIds.has(track.track_id));
  const currentTrackIds = new Set(tracks.map((track) => track.track_id));
  const observations = currentAssetObservations(state, asset).filter((obs) => currentTrackIds.has(obs.track_id));
  const cov = computeAssetUsableCoverage(asset, observations, tracks, links, definitionId);
  const def = getDictionaryEntry(definitionId);
  const usable = usableRegionTime(cov, def?.required_region ?? '');
  const eventObs = observations.filter((obs) => obs.event_definition_id === definitionId);
  const counts = countPopulations(eventObs.filter(obs => obs.source_category !== 'automated_measurement' || rateEligible(obs, tracks, observations)));
  const problems = assetMeasurementProblems(state, asset, definitionId);
  if (tracks.length === 0) problems.push('A human-confirmed SubjectLink to the current run is required.');
  if (!def || def.required_region === 'audio_transcript') problems.push('This event has no supported visual rate denominator.');
  if (usable <= 0) problems.push('No positively measured subject-time with the required event features. Generic region visibility is insufficient.');
  const condition = asset.segment_condition;
  return { problems, metrics: {
    asset_id: asset.asset_id, filename: asset.filename,
    event_title: state.events.find((event) => event.recording_event_id === asset.recording_event_id)?.title ?? 'Unassigned event',
    provider_version: run ? `${run.provider_id}@${run.provider_version}` : 'unknown',
    segment_condition_summary: `${condition.speaking_state} · ${condition.posture_state} · ${condition.camera_view}`,
    detected_count: counts.automated, human_reference_count: counts.human, confirmed_detection_count: counts.confirmed,
    unobservable_count: eventObs.filter((obs) => obs.source_category === 'automated_measurement' && obs.state === 'unobservable').length,
    indeterminate_count: eventObs.filter((obs) => obs.source_category === 'automated_measurement' && obs.state === 'indeterminate').length,
    usable_region_us: usable, total_duration_us: cov.total_duration_us, total_subject_us: cov.total_subject_us,
    rate_per_usable_min: problems.length === 0 ? counts.automated / (usable / US_PER_MIN) : null,
  } };
}

export function evaluateHistoricalComparison(state: WorkspaceState, subjectId: string, leftAssetId: string, rightAssetId: string, eventDefinitionId: string): HistoricalComparisonResult {
  const leftAsset = state.assets.find((asset) => asset.asset_id === leftAssetId);
  const rightAsset = state.assets.find((asset) => asset.asset_id === rightAssetId);
  const caveats = [...RESEARCH_LIMITATIONS, 'A descriptive rate difference does not establish a psychological change or a causal effect. Small measured durations can produce unstable rates.'];
  if (!leftAsset || !rightAsset) return { comparable: false, verdict: 'insufficient_comparable_evidence', event_definition_id: eventDefinitionId, subject_id: subjectId,
    left: null, right: null, disqualifying_reasons: ['Select two available sources.'], comparability_caveats: caveats, deduplication_notice: null, incompatible_versions: false };
  const left = comparisonSide(state, subjectId, leftAsset, eventDefinitionId);
  const right = comparisonSide(state, subjectId, rightAsset, eventDefinitionId);
  const problems = [...left.problems.map((reason) => `Recording A: ${reason}`), ...right.problems.map((reason) => `Recording B: ${reason}`)];
  const same = sameSourceFamily(state, leftAssetId, rightAssetId);
  if (same) problems.push('Sources share a source family or RecordingEvent (duplicate, excerpt, derivative, or same-event view); they are not independent historical recordings.');
  if (uncertainFamilyRelationship(state, leftAssetId, rightAssetId)) problems.push('Source independence is unresolved by an uncertain relationship.');
  const mismatch = measurementSignature(state, leftAsset, eventDefinitionId) !== measurementSignature(state, rightAsset, eventDefinitionId);
  if (mismatch) problems.push('Incompatible analysis definition, provider, configuration, calibration metadata, or recording conditions. Reanalyze under one method and compare matched conditions.');
  return { comparable: problems.length === 0, verdict: problems.length === 0 ? 'descriptive_comparison_eligible' : 'insufficient_comparable_evidence',
    event_definition_id: eventDefinitionId, subject_id: subjectId, left: left.metrics, right: right.metrics, disqualifying_reasons: problems,
    comparability_caveats: caveats, deduplication_notice: same ? 'One source/event family; do not count the views as independent occasions.' : null, incompatible_versions: mismatch };
}

export interface SubjectBaselineRow {
  event_definition_id: string; label: string; eligible_recordings: number; total_detected: number; total_usable_us: number;
  mean_rate_per_usable_min: number | null; min_rate_per_usable_min: number | null; max_rate_per_usable_min: number | null;
  withheld_reason: string | null; representative_asset_ids: string[];
}

export function computeSubjectPersonalBaseline(state: WorkspaceState, subjectId: string): {
  distinct_recordings: number; excluded_duplicate_or_nonreplayable: number; rows: SubjectBaselineRow[];
} {
  const ids = new Set(state.subject_links.filter((link) => link.subject_id === subjectId && link.status === 'active').map((link) => link.asset_id));
  const candidates = state.assets.filter((asset) => ids.has(asset.asset_id));
  const families = sourceFamilyMap(state);
  const familyIds = new Set(candidates.filter((asset) => asset.replayable && asset.retention_status === 'retained').map((asset) => families.get(asset.asset_id)));
  const rows = OBSERVATION_DICTIONARY.filter((def) => def.required_region !== 'audio_transcript').map((def): SubjectBaselineRow => {
    const valid = candidates.map((asset) => ({ asset, ...comparisonSide(state, subjectId, asset, def.event_definition_id) })).filter((item) => item.problems.length === 0)
      .sort((a, b) => b.metrics.usable_region_us - a.metrics.usable_region_us || a.asset.asset_id.localeCompare(b.asset.asset_id));
    const representatives = new Map<string, typeof valid[number]>();
    for (const item of valid) if (!representatives.has(families.get(item.asset.asset_id)!)) representatives.set(families.get(item.asset.asset_id)!, item);
    const selected = [...representatives.values()];
    let reason: string | null = null;
    if (selected.length === 0) reason = 'No source has a current linked track, known matching conditions, a completed versioned run, and positive usable coverage.';
    const signatures = new Set(selected.map((item) => measurementSignature(state, item.asset, def.event_definition_id)));
    if (signatures.size > 1) reason = 'Methods or recording conditions differ across source groups; an aggregate baseline is withheld.';
    if (selected.some((a, index) => selected.slice(index + 1).some((b) => uncertainFamilyRelationship(state, a.asset.asset_id, b.asset.asset_id)))) reason = 'Independence between source groups is unresolved.';
    const usable = reason ? 0 : selected.reduce((sum, item) => sum + item.metrics.usable_region_us, 0);
    const detected = reason ? 0 : selected.reduce((sum, item) => sum + item.metrics.detected_count, 0);
    const rates = reason ? [] : selected.map((item) => item.metrics.rate_per_usable_min!);
    return { event_definition_id: def.event_definition_id, label: def.label, eligible_recordings: reason ? 0 : selected.length,
      total_detected: detected, total_usable_us: usable, mean_rate_per_usable_min: usable > 0 ? detected / (usable / US_PER_MIN) : null,
      min_rate_per_usable_min: rates.length ? Math.min(...rates) : null, max_rate_per_usable_min: rates.length ? Math.max(...rates) : null,
      withheld_reason: reason, representative_asset_ids: reason ? [] : selected.map((item) => item.asset.asset_id).sort() };
  });
  return { distinct_recordings: familyIds.size, excluded_duplicate_or_nonreplayable: Math.max(0, candidates.length - familyIds.size), rows };
}

export function serializeWorkspaceBundle(state: WorkspaceState): string {
  return JSON.stringify({ bundle_type: 'observable_evidence_workspace', exported_at_iso: new Date().toISOString(), media_included: false,
    media_notice: 'Metadata backup only. Source media, geometry caches, and checkpoints are not embedded. Originals must be restored and hash-verified before replay.', workspace: packRevisions(state) });
}

export function deserializeWorkspaceBundle(jsonText: string): { ok: true; workspace: WorkspaceState; warnings?: string[] } | { ok: false; error: string } {
  try { return validateAndMigrateWorkspace(JSON.parse(jsonText), { source: 'import' }); }
  catch (error) { return { ok: false, error: error instanceof Error ? error.message : 'Failed to parse workspace JSON.' }; }
}
