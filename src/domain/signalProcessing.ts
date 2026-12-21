import {
  SCHEMA_VERSION,
  type FrameGeometrySample,
  type HeadPoseEstimateDeg,
  type NormalizedBox,
  type NormalizedPoint,
  type Observation,
  type ReasonCode,
  type Shot,
  type TrackedPersonFrame,
  type TimeIntervalUs,
  type Track,
} from './schema';
import { formatIntervalUs } from './timecode';

export interface FramePixelStats {
  histogram: Float32Array; // 48 bins (16 R + 16 G + 16 B), normalized
  mean_luminance: number; // 0..255
  blur_score: number; // Laplacian variance estimate
}

/**
 * Computes fast RGB histogram, mean luminance, and Laplacian blur estimate
 * from a downsampled RGBA frame buffer (e.g. 160x90).
 */
export function computeFramePixelStats(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
): FramePixelStats {
  const bins = 16;
  const hist = new Float32Array(bins * 3);
  const pixelCount = Math.max(1, width * height);
  const gray = new Float32Array(pixelCount);
  let lumSum = 0;

  for (let i = 0, p = 0; p < pixelCount; i += 4, p++) {
    const r = rgba[i];
    const g = rgba[i + 1];
    const b = rgba[i + 2];
    hist[r >> 4] += 1;
    hist[bins + (g >> 4)] += 1;
    hist[bins * 2 + (b >> 4)] += 1;
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    gray[p] = lum;
    lumSum += lum;
  }

  for (let i = 0; i < hist.length; i++) {
    hist[i] /= pixelCount;
  }

  // Laplacian variance for focus / motion-blur detection
  let lapSum = 0;
  let lapSqSum = 0;
  let lapCount = 0;
  for (let y = 1; y < height - 1; y++) {
    const row = y * width;
    for (let x = 1; x < width - 1; x++) {
      const idx = row + x;
      const lap =
        gray[idx - width] +
        gray[idx + width] +
        gray[idx - 1] +
        gray[idx + 1] -
        4 * gray[idx];
      lapSum += lap;
      lapSqSum += lap * lap;
      lapCount++;
    }
  }
  const meanLap = lapCount > 0 ? lapSum / lapCount : 0;
  const variance = lapCount > 0 ? Math.max(0, lapSqSum / lapCount - meanLap * meanLap) : 0;

  return {
    histogram: hist,
    mean_luminance: Math.round((lumSum / pixelCount) * 10) / 10,
    blur_score: Math.round(variance * 10) / 10,
  };
}

/**
 * L1 histogram distance in [0, 2] between consecutive frame color histograms.
 * A threshold is a research discontinuity heuristic, not a validated edit classifier.
 */
export function computeHistogramDelta(prev: Float32Array, curr: Float32Array): number {
  let diff = 0;
  const len = Math.min(prev.length, curr.length);
  for (let i = 0; i < len; i++) {
    diff += Math.abs(prev[i] - curr[i]);
  }
  return Math.round((diff / 3) * 1000) / 1000; // normalized to [0, 2]
}

/**
 * Decomposes a column-major 4x4 MediaPipe facial transformation matrix into
 * camera-relative head Euler angles (degrees).
 */
export function extractHeadPoseFromMatrix(
  m: ArrayLike<number> | null | undefined,
): HeadPoseEstimateDeg | null {
  if (!m || m.length < 16 || Array.from(m).some((v) => !Number.isFinite(v))) return null;
  // Column-major 4x4 rotation submatrix R:
  const r00 = m[0];
  const r10 = m[1];
  const r20 = m[2];
  const r21 = m[6];
  const r22 = m[10];

  const sy = Math.sqrt(r00 * r00 + r10 * r10);
  let pitchRad: number;
  let yawRad: number;
  let rollRad: number;

  if (sy > 1e-6) {
    pitchRad = Math.atan2(r21, r22);
    yawRad = Math.atan2(-r20, sy);
    rollRad = Math.atan2(r10, r00);
  } else {
    pitchRad = Math.atan2(-m[9], m[5]);
    yawRad = Math.atan2(-r20, sy);
    rollRad = 0;
  }

  const toDeg = 180 / Math.PI;
  return {
    yaw: Math.round(yawRad * toDeg * 10) / 10 + 0,
    pitch: Math.round(pitchRad * toDeg * 10) / 10 + 0,
    roll: Math.round(rollRad * toDeg * 10) / 10 + 0,
  };
}

/**
 * Computes bounding box from a set of normalized landmarks.
 */
export function computeLandmarkBox(points: NormalizedPoint[]): NormalizedBox | null {
  if (!points || points.length === 0) return null;
  let minX = 1;
  let minY = 1;
  let maxX = 0;
  let maxY = 0;
  for (const p of points) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  const x = Math.max(0, Math.min(1, minX));
  const y = Math.max(0, Math.min(1, minY));
  const w = Math.max(0.01, Math.min(1 - x, maxX - x));
  const h = Math.max(0.01, Math.min(1 - y, maxY - y));
  return { x, y, w, h };
}

/**
 * Evaluates frame-level quality gates for a detected person.
 * Never converts missing anatomy into zero movement intensity.
 */
export function evaluatePersonQualityFlags(
  person: Pick<TrackedPersonFrame, 'face_box' | 'head_pose_deg' | 'hand_landmarks' | 'association_status'>,
  frameBlurScore: number,
  frameLuminance: number,
): ReasonCode[] {
  const flags: ReasonCode[] = [];
  if (person.association_status === 'crossing_unresolved') {
    flags.push('crossing_unresolved');
  }
  if (!person.face_box) {
    flags.push('face_not_detected');
  } else if (person.face_box.h < 0.075) {
    flags.push('face_too_small');
  }
  if (person.head_pose_deg && Math.abs(person.head_pose_deg.yaw) > 52) {
    flags.push('unsupported_camera_angle');
  }
  if (frameBlurScore < 12) {
    flags.push('motion_blur');
  }
  if (frameLuminance < 22) {
    flags.push('low_illumination');
  }
  if (!person.hand_landmarks || person.hand_landmarks.length === 0) {
    flags.push('hand_landmarks_not_detected');
  }
  return flags;
}

/** Smooth only inside contiguous finite runs; neither side of a null contributes to the other. */
export function gapAwareMovingAverage(
  series: Array<number | null>,
  windowSamples: number,
): Array<number | null> {
  const half = Math.floor(Math.max(1, Math.floor(windowSamples)) / 2);
  return series.map((value, index) => {
    if (value === null || !Number.isFinite(value)) return null;
    let sum = value;
    let count = 1;
    for (const direction of [-1, 1]) {
      for (let step = 1; step <= half; step++) {
        const neighbor = series[index + direction * step];
        if (neighbor === null || neighbor === undefined || !Number.isFinite(neighbor)) break;
        sum += neighbor;
        count++;
      }
    }
    return Math.round((sum / count) * 1000) / 1000;
  });
}

export function shotIdForRun(assetId: string, analysisRunId: string, index: number): string {
  return `shot-${assetId}-${analysisRunId}-${index}`;
}

/** One canonical cut list: every accepted interior boundary remains present, including near EOF. */
export function buildShotsFromCuts(
  assetId: string,
  durationUs: number,
  cutTimestampsUs: number[],
  analysisRunId?: string,
): Shot[] {
  if (!Number.isSafeInteger(durationUs) || durationUs <= 0) return [];
  const cuts = [...new Set(cutTimestampsUs)]
    .filter((t) => Number.isSafeInteger(t) && t > 0 && t < durationUs)
    .sort((a, b) => a - b);
  const boundaries = [0, ...cuts, durationUs];
  return boundaries.slice(0, -1).map((start_us, i) => ({
    schema_version: SCHEMA_VERSION,
    shot_id: analysisRunId ? shotIdForRun(assetId, analysisRunId, i + 1) : `shot-${assetId}-${i + 1}`,
    asset_id: assetId,
    analysis_run_id: analysisRunId,
    label: `Shot ${i + 1}`,
    interval: { start_us, end_us: boundaries[i + 1] },
    boundary_reason: i === 0 ? 'initial_segment' : 'discontinuity',
    camera_view_note: i === 0
      ? 'Opening segment.'
      : `Research histogram discontinuity at ${(start_us / 1_000_000).toFixed(3)}s; verify the boundary.`,
  }));
}

export type MeasuredRegion = 'face' | 'body' | 'hands';
export interface RegionUsability {
  face: boolean;
  body: boolean;
  hands: boolean;
  reasons: Record<MeasuredRegion, ReasonCode | null>;
}

function visiblePoint(point: NormalizedPoint | undefined, threshold = 0.45): boolean {
  return !!point && Number.isFinite(point.x) && Number.isFinite(point.y)
    && point.x >= 0 && point.x <= 1 && point.y >= 0 && point.y <= 1
    && Number.isFinite(point.visibility) && point.visibility! > threshold;
}

/** Shared research eligibility policy for measurements AND positive coverage. */
export function evaluateRegionUsability(
  sample: FrameGeometrySample,
  person: TrackedPersonFrame | undefined,
): RegionUsability {
  const blocked = (reason: ReasonCode): RegionUsability => ({
    face: false, body: false, hands: false,
    reasons: { face: reason, body: reason, hands: reason },
  });
  if (sample.sample_status === 'model_failure') return blocked('model_failure');
  if (sample.sample_status === 'decode_failure') return blocked('decode_failure');
  if (sample.sample_status !== 'processed'
    || !['decoded_pts', 'live_media_time'].includes(sample.timestamp_provenance ?? '')) {
    return blocked('timing_uncertain');
  }
  if (!person) return blocked('missing_frames');
  if (person.association_status === 'crossing_unresolved') return blocked('crossing_unresolved');
  const flags = new Set(person.quality_flags);
  if (!Number.isFinite(sample.blur_score) || sample.blur_score < 12 || flags.has('motion_blur')) {
    return blocked('motion_blur');
  }
  if (!Number.isFinite(sample.mean_luminance) || sample.mean_luminance < 22 || flags.has('low_illumination')) {
    return blocked('low_illumination');
  }
  const faceReason: ReasonCode | null = !person.face_box || flags.has('face_not_detected')
    ? 'face_not_detected'
    : flags.has('face_occluded') ? 'face_occluded'
      : person.face_box.h < 0.075 || flags.has('face_too_small') ? 'face_too_small'
      : flags.has('unsupported_camera_angle') || (person.head_pose_deg && Math.abs(person.head_pose_deg.yaw) > 52)
        ? 'unsupported_camera_angle' : null;
  const pose = person.pose_landmarks;
  const shoulders = !!pose && visiblePoint(pose[11], 0.4) && visiblePoint(pose[12], 0.4);
  // Pose wrist visibility is the supported evidence for wrist elevation; a hand mesh alone
  // does not establish its position relative to a visible shoulder line.
  const wrists = !!pose && (visiblePoint(pose[15]) || visiblePoint(pose[16]));
  return {
    face: faceReason === null,
    body: shoulders,
    hands: shoulders && wrists,
    reasons: {
      face: faceReason,
      body: shoulders ? null : 'insufficient_visible_duration',
      hands: shoulders && wrists ? null : 'hand_inputs_unavailable',
    },
  };
}

/** Only an actual presented frame duration establishes a positive interval. */
export function measuredFrameInterval(sample: FrameGeometrySample, durationUs: number): TimeIntervalUs | null {
  const start_us = sample.timestamp_us;
  const frameDuration = sample.frame_duration_us;
  if (!Number.isSafeInteger(start_us) || start_us < 0 || start_us >= durationUs
    || !Number.isSafeInteger(frameDuration) || frameDuration! <= 0) return null;
  return { start_us, end_us: Math.min(durationUs, start_us + frameDuration!) };
}

export function mergeMeasuredIntervals(intervals: TimeIntervalUs[]): TimeIntervalUs[] {
  const result: TimeIntervalUs[] = [];
  for (const interval of [...intervals].sort((a, b) => a.start_us - b.start_us)) {
    if (interval.end_us <= interval.start_us) continue;
    const previous = result.at(-1);
    if (previous && interval.start_us <= previous.end_us) previous.end_us = Math.max(previous.end_us, interval.end_us);
    else result.push({ ...interval });
  }
  return result;
}

interface SignalPoint {
  interval: TimeIntervalUs;
  shot_id: string;
  crop_box: NormalizedBox | null;
  value: number | null;
  label?: string;
  evidence_timestamp_us: number | null;
}

interface SignalRun {
  interval: TimeIntervalUs;
  shot_id: string;
  peak_raw: number;
  peak_smoothed: number;
  label: string | null;
  crop_box: NormalizedBox | null;
  frame_timestamps_us: number[];
}

function smoothPoints(points: SignalPoint[], window: number): Array<number | null> {
  const result: Array<number | null> = Array(points.length).fill(null);
  let start = 0;
  while (start < points.length) {
    if (points[start].value === null) { start++; continue; }
    let end = start + 1;
    while (end < points.length && points[end].value !== null
      && points[end].shot_id === points[end - 1].shot_id
      && points[end].interval.start_us <= points[end - 1].interval.end_us) end++;
    const values = gapAwareMovingAverage(points.slice(start, end).map((p) => p.value), window);
    values.forEach((value, i) => { result[start + i] = value; });
    start = end;
  }
  return result;
}

function continuousRuns(
  points: SignalPoint[],
  smoothed: Array<number | null>,
  predicate: (raw: number, smooth: number) => boolean,
  minDurationUs: number,
): SignalRun[] {
  const runs: SignalRun[] = [];
  let active: SignalRun | null = null;
  const flush = () => {
    if (active && active.interval.end_us - active.interval.start_us >= minDurationUs) runs.push(active);
    active = null;
  };
  points.forEach((point, index) => {
    const value = point.value;
    const smooth = smoothed[index];
    if (active && (point.shot_id !== active.shot_id || point.interval.start_us > active.interval.end_us
      || (point.label !== undefined && point.label !== active.label))) flush();
    if (value === null || smooth === null || !predicate(value, smooth)) { flush(); return; }
    if (!active) {
      active = {
        interval: { ...point.interval }, shot_id: point.shot_id,
        peak_raw: value, peak_smoothed: smooth, label: point.label ?? null,
        crop_box: point.crop_box,
        frame_timestamps_us: point.evidence_timestamp_us === null ? [] : [point.evidence_timestamp_us],
      };
    } else {
      active.interval.end_us = point.interval.end_us;
      if (Math.abs(value) > Math.abs(active.peak_raw)) { active.peak_raw = value; active.crop_box = point.crop_box; }
      if (Math.abs(smooth) > Math.abs(active.peak_smoothed)) active.peak_smoothed = smooth;
      if (point.evidence_timestamp_us !== null) active.frame_timestamps_us.push(point.evidence_timestamp_us);
    }
  });
  flush();
  return runs;
}

/** Returns only uninterrupted finite sequences. No smoothing crosses cuts or unavailable frames. */
function validSequences(points: SignalPoint[]): SignalPoint[][] {
  const sequences: SignalPoint[][] = [];
  let sequence: SignalPoint[] = [];
  for (const point of points) {
    const previous = sequence.at(-1);
    if (point.value === null || (previous && (previous.shot_id !== point.shot_id
      || point.interval.start_us > previous.interval.end_us))) {
      if (sequence.length) sequences.push(sequence);
      sequence = [];
    }
    if (point.value !== null) sequence.push(point);
  }
  if (sequence.length) sequences.push(sequence);
  return sequences;
}

function runFromPoints(points: SignalPoint[], raw: number, smooth = raw): SignalRun {
  return {
    interval: { start_us: points[0].interval.start_us, end_us: points.at(-1)!.interval.end_us },
    shot_id: points[0].shot_id, peak_raw: raw, peak_smoothed: smooth,
    label: points.at(-1)!.label ?? null, crop_box: points[0].crop_box,
    frame_timestamps_us: points.flatMap((point) => point.evidence_timestamp_us === null ? [] : [point.evidence_timestamp_us]),
  };
}

/** One count requires an observed excursion, direction reversal, AND return near its starting angle. */
function completedPitchCycles(points: SignalPoint[]): SignalRun[] {
  const runs: SignalRun[] = [];
  for (const sequence of validSequences(points)) {
    let start = 0;
    let direction = 0;
    let baseline = sequence[0].value!;
    let extreme = sequence[0].value!;
    let extremeIndex = 0;
    for (let i = 1; i < sequence.length; i++) {
      const value = sequence[i].value!;
      if (sequence[i].interval.start_us - sequence[start].interval.start_us > 2_500_000) {
        start = i; baseline = value; direction = 0; extreme = value; extremeIndex = i; continue;
      }
      if (direction === 0) {
        if (Math.abs(value - baseline) <= 3) start = i;
        if (Math.abs(value - baseline) >= 9.5) {
          direction = Math.sign(value - baseline); extreme = value; extremeIndex = i;
        }
        continue;
      }
      if (direction * (value - extreme) > 0) { extreme = value; extremeIndex = i; }
      const hasReversed = i > extremeIndex && direction * (extreme - value) >= 6.5;
      const returned = Math.abs(value - baseline) <= 3;
      const elapsed = sequence[i].interval.start_us - sequence[start].interval.start_us;
      if (hasReversed && returned && elapsed >= 200_000) {
        runs.push(runFromPoints(sequence.slice(start, i + 1), Math.abs(extreme - baseline)));
        start = i; baseline = value; direction = 0; extreme = value; extremeIndex = i;
      }
    }
  }
  return runs;
}

/** Detects an observed change from an earlier angle, never the first already-held orientation. */
function headTurnRuns(points: SignalPoint[]): SignalRun[] {
  const runs: SignalRun[] = [];
  for (const sequence of validSequences(points)) {
    let anchor = 0;
    let baseline = sequence[0].value!;
    let onset = -1;
    let direction = 0;
    for (let i = 1; i < sequence.length; i++) {
      const delta = sequence[i].value! - baseline;
      if (Math.abs(delta) <= 3) anchor = i;
      if (Math.abs(delta) < 16) { onset = -1; direction = 0; continue; }
      if (onset < 0 || Math.sign(delta) !== direction) { onset = i; direction = Math.sign(delta); }
      if (sequence[i].interval.end_us - sequence[onset].interval.start_us >= 400_000) {
        const run = runFromPoints(sequence.slice(anchor, i + 1), delta);
        run.label = direction < 0 ? 'toward image-left' : 'toward image-right';
        runs.push(run);
        anchor = i; baseline = sequence[i].value!; onset = -1; direction = 0;
      }
    }
  }
  return runs;
}

// Accumulate presentation time, not frame counts. Never interpolate across a failed frame or cut.
// The 10 degree band describes direction only. It does not define a turn or infer eye gaze.
function summarizeDirection(points: SignalPoint[]) {
  const times = { left: 0, forward: 0, right: 0 };
  const eligible = points.filter(p => p.value !== null && p.evidence_timestamp_us !== null);
  if (eligible.length < 3) return;
  let duration = 0;
  for (const { value, interval } of eligible) {
    const span = interval.end_us - interval.start_us;
    times[value! <= -10 ? 'left' : value! >= 10 ? 'right' : 'forward'] += span;
    duration += span;
  }
  if (!duration) return;
  // Pick an actual frame at the time-weighted median angle for replay.
  let half = duration / 2;
  for (const p of eligible.sort((a, b) => a.value! - b.value!)) {
    half -= p.interval.end_us - p.interval.start_us;
    if (half <= 0) return { times, at_us: p.evidence_timestamp_us!, yaw_deg: Math.abs(p.value!) < 10 ? Math.trunc(p.value!) : Math.round(p.value!) };
  }
}

interface ExtractionOutput {
  directionsByTrack: Record<string, ReturnType<typeof summarizeDirection>>;
  wristPositionsByTrack: Record<string, NonNullable<Track['wrist_position_us']>>;
  observations: Observation[];
  unobservableRegionsByTrack: Record<string, Array<{ interval: TimeIntervalUs; region: MeasuredRegion; reason: ReasonCode }>>;
  usableIntervalsByTrack: Record<string, Array<{ interval: TimeIntervalUs; region: MeasuredRegion; event_definition_ids: string[] }>>;
}

/** Research measurements from positively timed frames. Legacy/unknown timing cannot establish valid exposure. */
export function extractAutomatedObservations(params: {
  assetId: string;
  sourceHash: string;
  analysisRunId: string;
  samples: FrameGeometrySample[];
  durationUs: number;
  sampleIntervalUs: number;
  smoothingWindow?: number;
  replayAvailable: boolean;
}): ExtractionOutput {
  const { assetId, sourceHash, analysisRunId, durationUs, replayAvailable, smoothingWindow = 3 } = params;
  const observations: Observation[] = [];
  const unobservableRegionsByTrack: ExtractionOutput['unobservableRegionsByTrack'] = {};
  const wristPositionsByTrack: ExtractionOutput['wristPositionsByTrack'] = {};
  const directionsByTrack: ExtractionOutput['directionsByTrack'] = {};
  const usableIntervalsByTrack: ExtractionOutput['usableIntervalsByTrack'] = {};
  const samples = [...params.samples].sort((a, b) => a.timestamp_us - b.timestamp_us);
  // Duplicate timestamps do not represent independent evidence, and contradictory duplicates are invalid.
  const duplicateTimes = new Set(samples.filter((s, i) => i > 0 && s.timestamp_us === samples[i - 1].timestamp_us).map((s) => s.timestamp_us));
  const spans = new Map<string, { first: number; last: number }>();
  samples.forEach((sample, i) => {
    for (const { track_id } of sample.persons) {
      const span = spans.get(track_id);
      if (span) span.last = i;
      else spans.set(track_id, { first: i, last: i });
    }
  });
  const hasLiveTiming = samples.some(s => s.timestamp_provenance === 'live_media_time');
  let counter = 0;
  const push = (
    trackId: string, definition: string, state: Observation['state'], run: SignalRun,
    value: string | number | null, units: string | null, semantics: string,
    description: string, reasons: ReasonCode[] = ['uncalibrated_raw_output'],
  ) => {
    const id = `obs-auto-${analysisRunId}-${++counter}`;
    const interval = { start_us: Math.max(0, run.interval.start_us), end_us: Math.min(durationUs, run.interval.end_us) };
    if (interval.end_us <= interval.start_us) return;
    const timestamps = run.frame_timestamps_us.filter((t) => t >= interval.start_us && t < interval.end_us);
    observations.push({
      schema_version: SCHEMA_VERSION, observation_id: id, analysis_run_id: analysisRunId,
      asset_id: assetId, shot_id: run.shot_id, track_id: trackId, subject_link_id: null,
      event_definition_id: definition, source_category: 'automated_measurement', interval,
      state, finality: 'final', value, units,
      raw_score: state === 'detected' ? run.peak_raw : null,
      raw_score_semantics: semantics,
      smoothed_value: state === 'detected' ? run.peak_smoothed : null,
      smoothing_window_samples: definition === 'head_nod:v1' || definition === 'head_turn:v1' ? 1 : smoothingWindow,
      calibrated_confidence: null, calibration_version: null, reason_codes: reasons,
      evidence_refs: [{
        evidence_id: `ev-${id}`, asset_id: assetId, source_hash: sourceHash, interval,
        frame_timestamps_us: timestamps, crop_box: run.crop_box,
        coordinate_space: 'normalized_display_0_1', analysis_run_id: analysisRunId,
        timestamp_provenance: hasLiveTiming ? 'live_media_time' : 'decoded_pts',
        replay_available: replayAvailable,
      }],
      review_status: 'unreviewed', plain_description: description,
      notes: 'Research estimate. Event thresholds and quality heuristics have not been independently validated; human verification is required.',
    });
  };

  // No synthetic subject or anatomical explanation is created when there are no detections.
  // The run carries processing failures and positive coverage separately.
  for (const [trackId, { first, last }] of spans) {
    // The next frame can delimit a frame, but it cannot extend a closed identity.
    const trackShot = samples[first].shot_id;
    const timeline = samples.slice(first, last + 1).filter(s => s.shot_id === trackShot);
    const signals: Record<string, SignalPoint[]> = Object.fromEntries(
      ['yaw', 'pitch', 'blink', 'mouth', 'hand', 'arms', 'body', 'face_bad', 'body_bad', 'hands_bad'].map((key) => [key, []]),
    );
    const valid: Record<MeasuredRegion, Array<{ interval: TimeIntervalUs; event_definition_ids: string[] }>> = { face: [], body: [], hands: [] };
    const wrists = { both_below: 0, either_above: 0 };
    let previousEnd: number | null = null;
    const appendGap = (interval: TimeIntervalUs, reason: ReasonCode) => {
      for (const [key, points] of Object.entries(signals)) points.push({
        interval, shot_id: trackShot, crop_box: null, evidence_timestamp_us: null,
        value: key.endsWith('_bad') ? 1 : null, label: key.endsWith('_bad') ? reason : undefined,
      });
    };
    timeline.forEach((sample, index) => {
      const frame = measuredFrameInterval(sample, durationUs);
      if (!frame) return;
      const nextTimestamp = timeline[index + 1]?.timestamp_us ?? samples[last + 1]?.timestamp_us;
      if (nextTimestamp !== undefined && nextTimestamp > frame.start_us) frame.end_us = Math.min(frame.end_us, nextTimestamp);
      if (previousEnd !== null && frame.start_us > previousEnd) appendGap({ start_us: previousEnd, end_us: frame.start_us }, 'missing_frames');
      previousEnd = frame.end_us;
      const person = sample.persons.find((candidate) => candidate.track_id === trackId);
      let eligibility = evaluateRegionUsability(sample, person);
      if (duplicateTimes.has(sample.timestamp_us)) eligibility = {
        face: false, body: false, hands: false,
        reasons: { face: 'timing_uncertain', body: 'timing_uncertain', hands: 'timing_uncertain' },
      };
      const point = (value: number | null, label?: string): SignalPoint => ({
        interval: frame, shot_id: sample.shot_id, crop_box: person?.face_box ?? person?.person_box ?? null,
        evidence_timestamp_us: sample.timestamp_provenance === 'decoded_pts' || sample.timestamp_provenance === 'live_media_time'
          ? sample.timestamp_us : null,
        value: value !== null && Number.isFinite(value) ? value : null, label,
      });
      for (const region of ['face', 'body', 'hands'] as const) {
        signals[`${region}_bad`].push(point(eligibility[region] ? 0 : 1, eligibility.reasons[region] ?? undefined));
      }
      signals.yaw.push(point(eligibility.face ? person?.head_pose_deg?.yaw ?? null : null));
      signals.pitch.push(point(eligibility.face ? person?.head_pose_deg?.pitch ?? null : null));
      const bs = person?.mediapipe_blendshapes;
      const finiteCoefficient = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;
      signals.blink.push(point(eligibility.face && bs && finiteCoefficient(bs.eyeBlinkLeft) && finiteCoefficient(bs.eyeBlinkRight)
        ? Math.min(bs.eyeBlinkLeft, bs.eyeBlinkRight) : null));
      signals.mouth.push(point(eligibility.face && bs && finiteCoefficient(bs.jawOpen) ? bs.jawOpen : null));
      let hand: number | null = null;
      let side: string | undefined;
      let arms: number | null = null;
      let body: number | null = null;
      const pose = person?.pose_landmarks;
      if (eligibility.body && pose) {
        const left = pose[11]; const right = pose[12];
        const shoulderY = (left.y + right.y) / 2;
        const shoulderSpan = Math.max(0.05, Math.abs(left.x - right.x));
        const leftVisible = visiblePoint(pose[15]); const rightVisible = visiblePoint(pose[16]);
        if (eligibility.hands && (leftVisible || rightVisible)) {
          const elevations = [
            ...(leftVisible ? [{ value: shoulderY - pose[15].y, side: 'left wrist above shoulder' }] : []),
            ...(rightVisible ? [{ value: shoulderY - pose[16].y, side: 'right wrist above shoulder' }] : []),
          ];
          // Only describe a low position when both wrists are visible. Leave the margin near
          // the shoulder line unclassified so jitter cannot imply a change in posture.
          const raised = elevations.filter((v) => v.value > 0.04);
          if (raised.length) wrists.either_above += frame.end_us - frame.start_us;
          else if (elevations.length === 2 && elevations.every(e => e.value < -0.04)) {
            wrists.both_below += frame.end_us - frame.start_us;
          }
          // A hidden wrist never contributes a coordinate or an observed zero.
          if (raised.length) {
            hand = Math.max(...raised.map((v) => v.value));
            side = raised.length === 2 ? 'both wrists above shoulders' : raised[0].side;
          } else if (leftVisible && rightVisible) hand = 0;
        }
        if (leftVisible && rightVisible && visiblePoint(pose[13], 0.4) && visiblePoint(pose[14], 0.4)) {
          const midX = (left.x + right.x) / 2;
          const lowY = shoulderY + shoulderSpan * 1.4;
          const near = pose[15].y > shoulderY && pose[15].y < lowY && pose[16].y > shoulderY && pose[16].y < lowY;
          const crossed = (left.x > right.x && pose[15].x < midX && pose[16].x > midX)
            || (right.x > left.x && pose[16].x < midX && pose[15].x > midX);
          arms = near && crossed ? 1 : 0;
        }
        if (Number.isFinite(left.z) && Number.isFinite(right.z)) {
          body = Math.abs(left.z! - right.z!) + Math.abs(left.y - right.y) / shoulderSpan;
        }
      }
      const bodyPoint = (value: number | null, label?: string) => ({ ...point(value, label), crop_box: person?.person_box ?? null });
      signals.hand.push(bodyPoint(hand, side)); signals.arms.push(bodyPoint(arms)); signals.body.push(bodyPoint(body));
      const featureSignals: Record<MeasuredRegion, Array<[string, string]>> = {
        face: [['head_nod:v1', 'pitch'], ['head_turn:v1', 'yaw'], ['visible_eye_closure:v1', 'blink'], ['mouth_opening:v1', 'mouth']],
        body: [['arm_cross_position:v1', 'arms'], ['body_orientation:v1', 'body']],
        hands: [['hand_raising:v1', 'hand']],
      };
      for (const region of ['face', 'body', 'hands'] as const) {
        if (!eligibility[region]) continue;
        const eventIds = featureSignals[region].filter(([, key]) => signals[key].at(-1)?.value !== null).map(([id]) => id);
        const previous = valid[region].at(-1);
        if (previous && previous.interval.end_us >= frame.start_us
          && previous.event_definition_ids.join('|') === eventIds.join('|')) previous.interval.end_us = frame.end_us;
        else valid[region].push({ interval: { ...frame }, event_definition_ids: eventIds });
      }
    });
    if (wrists.both_below || wrists.either_above) wristPositionsByTrack[trackId] = wrists;
    directionsByTrack[trackId] = summarizeDirection(signals.yaw);
    usableIntervalsByTrack[trackId] = (['face', 'body', 'hands'] as const)
      .flatMap((region) => valid[region].map((entry) => ({ ...entry, region })));
    unobservableRegionsByTrack[trackId] = [];
    for (const region of ['face', 'body', 'hands'] as const) {
      const points = signals[`${region}_bad`];
      for (const run of continuousRuns(points, points.map((p) => p.value), (raw) => raw === 1, 1)) {
        const reason = (run.label ?? 'missing_frames') as ReasonCode;
        unobservableRegionsByTrack[trackId].push({ interval: run.interval, region, reason });
        push(trackId, region === 'face' ? 'mouth_opening:v1' : region === 'body' ? 'body_orientation:v1' : 'hand_raising:v1',
          reason === 'crossing_unresolved' ? 'indeterminate' : 'unobservable', run, null, null,
          'Region excluded by the declared research eligibility policy',
          `${region === 'hands' ? 'Wrist/hand' : region[0].toUpperCase() + region.slice(1)} measurement unavailable (${reason.replace(/_/g, ' ')}) during ${formatIntervalUs(run.interval)}.`, [reason]);
      }
    }
    for (const run of headTurnRuns(signals.yaw)) push(trackId, 'head_turn:v1', 'detected', run,
      run.label, 'direction', 'Observed change in estimated monocular yaw from an earlier accepted frame (degrees)',
      `Research estimate: head yaw changed ${run.label} by ${Math.abs(run.peak_raw).toFixed(1)}° and remained displaced for at least 400 ms.`);
    for (const run of completedPitchCycles(signals.pitch)) push(trackId, 'head_nod:v1', 'detected', run,
      1, 'cycles', 'Observed pitch excursion and return in accepted frames; raw excursion amplitude in degrees',
      `Research estimate: one vertical head-pitch excursion and return (${run.peak_raw.toFixed(1)}°); verify the nod interpretation.`);
    const definitions = [
      { key: 'blink', id: 'visible_eye_closure:v1', min: 300_000, threshold: 0.55,
        semantics: 'MediaPipe AR min(eyeBlinkLeft, eyeBlinkRight), non-FACS; both coefficients must pass; not calibrated probability',
        value: 'estimated eyelid closure', units: 'state', description: 'Research estimate: both eyeBlink model coefficients exceeded the declared threshold; visible closure requires review.' },
      { key: 'mouth', id: 'mouth_opening:v1', min: 300_000, threshold: 0.28,
        semantics: 'MediaPipe AR jawOpen coefficient, non-FACS; not calibrated probability',
        value: 'estimated opening', units: 'state', description: 'Research estimate: jawOpen model coefficient exceeded the declared threshold; verify visible lip separation.' },
      { key: 'hand', id: 'hand_raising:v1', min: 350_000, threshold: 0.04,
        semantics: 'Normalized visible wrist elevation relative to visible shoulder line',
        value: 'wrist elevation', units: 'side', description: 'Research estimate: a visible wrist was above the shoulder line.' },
      { key: 'arms', id: 'arm_cross_position:v1', min: 500_000, threshold: 0.6,
        semantics: 'Binary research pose rule for visible wrists crossing the shoulder midline near the torso',
        value: 'estimated crossed-arm position', units: 'state', description: 'Research estimate: visible pose landmarks met the crossed-arm position rule; depth and contact require review.' },
      { key: 'body', id: 'body_orientation:v1', min: 600_000, threshold: 0.32,
        semantics: 'Normalized shoulder depth difference plus image-plane tilt; static orientation, not a movement count',
        value: 'angled shoulder axis', units: 'state', description: 'Research estimate: the shoulder axis was angled relative to the camera plane; this is an orientation state.' },
    ];
    for (const definition of definitions) {
      const points = signals[definition.key];
      const smoothed = smoothPoints(points, smoothingWindow);
      for (const run of continuousRuns(points, smoothed,
        (raw, smooth) => raw >= definition.threshold && smooth >= definition.threshold, definition.min)) {
        push(trackId, definition.id, 'detected', run, run.label ?? definition.value, definition.units,
          definition.semantics, definition.description);
      }
    }
  }
  observations.sort((a, b) => a.interval.start_us - b.interval.start_us);
  return { observations, unobservableRegionsByTrack, usableIntervalsByTrack, directionsByTrack, wristPositionsByTrack };
}
