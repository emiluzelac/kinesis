import { hasShoulderPair } from '../domain/trackingLabels';
import { SCAN_PERIOD_MS, SOLO_AFTER } from './trackingPolicy';
import { PAGE_FRAMES, measurementRow, pageWriter } from './framePages';
import { speechOverlap, soundAt, summarizeVoice } from '../domain/voice';
import { HOLD_LIMIT_US, MAX_ANALYSIS_FRAMES, MAX_TRACKED_SAMPLES, usePages, checkFrameBudget } from './mediaLimits';
import {
  SCHEMA_VERSION,
  type AnalysisCheckpoint, type AnalysisRun, type Asset, type AssetGeometryTrack, type AuProviderConfig,
  type FrameGeometrySample, type MediaProperties, type NormalizedBox, type Observation, type Shot, type Track,
} from '../domain/schema';
import { PINNED_MEDIAPIPE_ASSETS } from '../domain/evidenceRules';
import { CutAwareMultiPersonTracker, SelectedFaceTracker, associateAnatomyToPersons, openingCloseUp, reliableAnatomy } from '../domain/multiPersonTracker';
import { buildShotsFromCuts, evaluateRegionUsability, extractAutomatedObservations, shotIdForRun } from '../domain/signalProcessing';
import { deliveryRecorder } from '../domain/delivery';
import { saveAnalysisCheckpoint } from './localStore';
import { requestLicensedAuEstimates, validateAuProviderAuthorization } from './auProvider';
import { videoWorkerEvents } from './videoWorkerClient';
import { computeBlobSha256 } from './mediaDecoder';
import type { VideoWorkerCommand, VideoWorkerEvent } from './videoWorkerProtocol';

export interface VideoAnalysisProgress {
  onePerson?: boolean;
  preview?: AssetGeometryTrack;
  phase: 'loading_models' | 'processing_audio' | 'processing_frames' | 'extracting_events' | 'transcribing' | 'saving';
  processed_frames: number;
  estimated_total_frames: number;
  current_time_us: number;
  duration_us: number;
  p50_latency_ms: number | null;
  model_failures: number;
  detected_persons_last_frame: number;
  message: string;
}
export interface VideoAnalysisOutput {
  run: AnalysisRun;
  shots: Shot[];
  tracks: Track[];
  observations: Observation[];
  geometryTrack: AssetGeometryTrack;
  mediaProperties: MediaProperties | null;
  cancelled: boolean;
  /** Atomically publish with workspace + geometry. null means delete the interrupted-work notice. */
  checkpoint: AnalysisCheckpoint | null;
}
export interface VideoAnalysisParams {
  autoSelectFace?: boolean;
  selectedFace?: NormalizedBox;
  asset: Asset;
  blob: Blob;
  auConfig: AuProviderConfig;
  /** Omit to evaluate every decoded frame. Sparse preview never treats unprocessed time as visible. */
  sampleFps?: number;
  manualCutTimestampsUs?: number[];
  /** An interrupted run is deterministically restarted under a NEW ID; never splice old state. */
  resumeFromCheckpoint?: AnalysisCheckpoint | null;
  /** Retained for API compatibility only. Historical samples are deliberately never merged into a new run. */
  existingSamples?: FrameGeometrySample[];
  signal?: AbortSignal;
  getWorkspaceRevision?: () => number;
  onProgress?: (progress: VideoAnalysisProgress) => void;
}
export interface AnalysisDependencies {
  events(command: Extract<VideoWorkerCommand, { kind: 'start' }>, signal?: AbortSignal): AsyncIterable<VideoWorkerEvent>;
  saveCheckpoint(checkpoint: AnalysisCheckpoint, expectedRevision?: number): Promise<void>;
}
const defaultDependencies: AnalysisDependencies = {
  events: videoWorkerEvents, saveCheckpoint: saveAnalysisCheckpoint,
};
export const READ_VERSION = 'delivery-3';
const EVENT_IDS = ['head_nod:v1', 'head_turn:v1', 'visible_eye_closure:v1', 'mouth_opening:v1', 'hand_raising:v1', 'arm_cross_position:v1', 'body_orientation:v1'];
export const RESEARCH_EVENT_VERSION = '3.0-research';
function percentile(values: number[], p: number): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return Math.round(sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] * 10) / 10;
}
async function configFingerprint(sampleFps: number | undefined, selectedFace?: NormalizedBox): Promise<string> {
  const config = JSON.stringify({
    // The rectangle belongs to the recording. Comparisons use the selection method.
    anatomy: 'upright-shoulders-v1', ...(selectedFace && { selection: 'opening-face-v1' }),
    algorithms: RESEARCH_EVENT_VERSION, read: READ_VERSION, native_frames: sampleFps === undefined, sample_fps: sampleFps ?? null,
    tracking: 'adaptive-video-1-4-6-v1', solo_after: SOLO_AFTER, scan_period_ms: SCAN_PERIOD_MS,
    face_search: 'pose-or-prior-box-crop-0.3125', mesh: 478, smoothing_window: 3, cut_histogram_threshold: .48, maximum_display_width: 640,
    quality: { min_laplacian_variance: 12, min_luminance: 22, max_yaw_degrees: 52, min_face_height: .075 },
    model_hashes: [PINNED_MEDIAPIPE_ASSETS.faceLandmarker.sha256, PINNED_MEDIAPIPE_ASSETS.poseLandmarker.sha256, PINNED_MEDIAPIPE_ASSETS.handLandmarker.sha256],
  });
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(config))), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Injectable I/O boundaries let regressions exercise the same production state machine. */
export function createVideoAnalyzer(dependencies: AnalysisDependencies = defaultDependencies) {
  return async function analyzeVideo(params: VideoAnalysisParams): Promise<VideoAnalysisOutput> {
    const { asset, blob, auConfig, signal, onProgress, resumeFromCheckpoint } = params;
    if (params.sampleFps !== undefined && (!Number.isFinite(params.sampleFps) || params.sampleFps < 1 || params.sampleFps > 60)) {
      throw new Error('Sparse preview rate must be between 1 and 60 fps, or omitted for all decoded frames.');
    }
    if (resumeFromCheckpoint && (resumeFromCheckpoint.asset_id !== asset.asset_id
      || (resumeFromCheckpoint.source_hash && resumeFromCheckpoint.source_hash !== asset.content_hash))) {
      throw new Error('The interrupted-work notice belongs to a different source; start a new analysis without that notice.');
    }
    const actualSourceHash = await computeBlobSha256(blob);
    if (actualSourceHash !== asset.content_hash) {
      throw new Error('Source SHA-256 mismatch. Attach the matching original before producing analysis evidence.');
    }
    const analysisRunId = `run-mp-${crypto.randomUUID()}`;
    const started = new Date().toISOString();
    const autoSelect = params.autoSelectFace ?? resumeFromCheckpoint?.auto_select_face;
    let selectedFace = params.selectedFace ?? resumeFromCheckpoint?.selected_face;
    let selection = selectedFace && new SelectedFaceTracker(selectedFace);
    let fingerprint = await configFingerprint(params.sampleFps, selectedFace);
    const sampleIntervalUs = params.sampleFps === undefined ? 0 : Math.round(1_000_000 / params.sampleFps);
    const samples: FrameGeometrySample[] = [];
    let frameIndex: number[] = [];
    const cuts: number[] = [];
    const appliedManualCuts = new Map<number, number>();
    const requestedCuts = [...new Set(params.manualCutTimestampsUs ?? [])]
      .filter((t) => Number.isSafeInteger(t) && t > 0).sort((a, b) => a - b);
    let nextManualCut = 0;
    let mediaProperties: MediaProperties | null = null;
    let durationUs = Number.isSafeInteger(asset.media_properties.duration_us) && asset.media_properties.duration_us > 0
      ? asset.media_properties.duration_us : 0;
    let estimatedFrames = asset.media_properties.frame_count_estimate ?? 0;
    let processed = 0;
    let decoded = 0;
    let skipped = 0;
    let duplicates = 0;
    let modelFailures = 0;
    let recoveredFaces = 0;
    let recoveryUnavailable = false;
    let singleFrames = 0;
    let auFailures = 0;
    let auSuccesses = 0;
    let cancelled = signal?.aborted ?? false;
    let failure: string | null = null;
    let finished = false;
    let shotIndex = 1;
    const latencies: number[] = [];
    let personSamples = 0;
    let recentMedian: number | null = null;
    const tracker = new CutAwareMultiPersonTracker(asset.asset_id, analysisRunId);
    const delivery = deliveryRecorder(evaluateRegionUsability);
    const tracking = new Map<string, NonNullable<Track['tracking']>>();
    const authorization = validateAuProviderAuthorization(auConfig);
    const preview: AssetGeometryTrack = {
      schema_version: SCHEMA_VERSION, asset_id: asset.asset_id, analysis_run_id: analysisRunId,
      source_hash: asset.content_hash, provider_version: 'preview', sample_interval_us: sampleIntervalUs, samples,
    };
    let writePage: ReturnType<typeof pageWriter> | undefined;
    async function flushPage() {
      if (!writePage || !preview.samples.length) return;
      const rows = preview.samples;
      await writePage(rows);
      preview.samples = [];
    }
    const progress = (phase: VideoAnalysisProgress['phase'], message: string) => onProgress?.({
      preview, phase, onePerson: !!selection, processed_frames: processed, estimated_total_frames: estimatedFrames,
      current_time_us: samples.at(-1)?.timestamp_us ?? 0, duration_us: durationUs,
      p50_latency_ms: recentMedian, model_failures: modelFailures,
      detected_persons_last_frame: samples.at(-1)?.persons.length ?? 0, message,
    });
    const checkpoint = (): AnalysisCheckpoint => ({
      ...(autoSelect && !selectedFace && { auto_select_face: true }),
      ...(selectedFace && { selected_face: selectedFace }),
      asset_id: asset.asset_id, analysis_run_id: analysisRunId,
      last_timestamp_us: samples.at(-1)?.timestamp_us ?? 0, duration_us: durationUs,
      processed_frames: processed, skipped_frames: skipped, model_failures: modelFailures,
      updated_at_iso: new Date().toISOString(), restart_required: true,
      source_hash: asset.content_hash, config_fingerprint: fingerprint,
    });
    progress('loading_models', resumeFromCheckpoint
      ? 'Restarting interrupted analysis from the beginning under a new run; previous evidence is retained.'
      : 'Decoding native frames and verifying local model assets in a worker…');
    try {
      if (signal?.aborted) throw new DOMException('Analysis cancelled.', 'AbortError');
      for await (const event of dependencies.events({
        kind: 'start', mode: 'analyze', blob, sample_fps: params.sampleFps, manual_cuts_us: requestedCuts, include_au_bitmap: authorization.authorized,
      }, signal)) {
        if (signal?.aborted) {
          if (event.kind === 'frame') event.bitmap?.close();
          throw new DOMException('Analysis cancelled.', 'AbortError');
        }
        if (event.kind === 'conversion') continue;
        if (event.kind === 'audio-progress') {
          onProgress?.({phase: 'processing_audio', processed_frames: 0, estimated_total_frames: estimatedFrames,
            current_time_us: event.at, duration_us: durationUs, p50_latency_ms: null, model_failures: 0,
            detected_persons_last_frame: 0, message: 'Checking speech and pauses'});
          continue;
        }
        if (event.kind === 'soundtrack') {
          preview.soundtrack = event.data;
          progress('loading_models','Preparing movement tracking');
          continue;
        }
        if (event.kind === 'metadata') {
          mediaProperties = event.properties;
          durationUs = event.properties.duration_us;
          estimatedFrames = params.sampleFps === undefined ? event.properties.frame_count_estimate ?? 0
            : Math.ceil(durationUs / sampleIntervalUs);
          checkFrameBudget(estimatedFrames);
          if (usePages(estimatedFrames)) {
            preview.samples = [];
            writePage = pageWriter(preview, mediaProperties);
          }
          await dependencies.saveCheckpoint(checkpoint(), params.getWorkspaceRevision?.());
          continue;
        }
        if (event.kind === 'done' || event.kind === 'error') {
          decoded = event.decoded_frames; skipped = event.skipped_frames; duplicates += event.duplicate_timestamps;
          frameIndex = event.frame_timestamps_us;
          if (event.kind === 'error') failure = event.error;
          else finished = true;
          break;
        }
        if (samples.length >= MAX_ANALYSIS_FRAMES) { event.bitmap?.close(); throw new Error('Frame budget reached. Use a shorter excerpt.'); }
        if (!mediaProperties) { event.bitmap?.close(); throw new Error('Decoded frame arrived without source metadata.'); }
        if (!Number.isSafeInteger(event.timestamp_us) || event.timestamp_us < 0 || event.timestamp_us >= durationUs
          || !Number.isSafeInteger(event.frame_duration_us) || event.frame_duration_us <= 0) {
          event.bitmap?.close(); throw new Error('Decoder returned invalid frame timing.');
        }
        if (samples.length && event.timestamp_us <= samples.at(-1)!.timestamp_us) {
          duplicates++;
          const prior = samples.at(-1)!;
          prior.sample_status = 'decode_failure'; prior.failure_reason = 'Non-unique presentation timestamp'; prior.frame_duration_us = 0;
          event.bitmap?.close(); throw new Error('Decoder returned repeated or non-monotonic frame timestamps.');
        }
        decoded++;
        frameIndex.push(event.timestamp_us);
        let manualBoundary = false;
        while (nextManualCut < requestedCuts.length && requestedCuts[nextManualCut] <= event.timestamp_us) {
          const requested = requestedCuts[nextManualCut++];
          if (samples.length && requested < durationUs) { manualBoundary = true; appliedManualCuts.set(requested, event.timestamp_us); }
        }
        if (samples.length && (event.cut_before || manualBoundary)) { cuts.push(event.timestamp_us); shotIndex++; }
        const shotId = shotIdForRun(asset.asset_id, analysisRunId, shotIndex);
        let persons: FrameGeometrySample['persons'] = [];
        try {
          if (event.detection) {
            // Resolve competing poses and wrists first. Only the selected person
            // can then reach AU requests, geometry, events, coverage or the read.
            const people = reliableAnatomy(associateAnatomyToPersons(event.detection));
            if (autoSelect && !processed && !selection) {
              selectedFace = openingCloseUp(people);
              if (selectedFace) {
                selection = new SelectedFaceTracker(selectedFace);
                fingerprint = await configFingerprint(params.sampleFps, selectedFace);
              }
            }
            const candidates = selection
              ? selection.select(people, event.timestamp_us, event.frame_duration_us, shotIndex > 1)
              : people;
            if (selection && !processed && !candidates.length)
              throw new Error('The selected face could not be confirmed in the opening frame. Choose the person again.');
            if (event.detection.profile === 'single') singleFrames++;
            recoveryUnavailable ||= !!event.detection.recovery_unavailable;
            recoveredFaces += candidates.filter(person => person.face_recovered).length;
            latencies.push(event.detection.latency_ms);
            if (latencies.length === 1 || latencies.length % 16 === 0) recentMedian = percentile(latencies.slice(-128), .5);
            if (authorization.authorized) {
              let canvas = event.bitmap ? document.createElement('canvas') : null;
              if (canvas && event.bitmap) {
                canvas.width = event.bitmap.width; canvas.height = event.bitmap.height;
                const context = canvas.getContext('2d');
                if (context) context.drawImage(event.bitmap, 0, 0);
                else canvas = null;
              }
              for (const candidate of candidates) {
                if (!candidate.face_box) continue;
                if (!canvas) { candidate.au_failure_reason = 'No decoded pixels available for the optional AU request.'; auFailures++; continue; }
                const result = await requestLicensedAuEstimates(auConfig, canvas, candidate.face_box, { signal });
                if (signal?.aborted) throw new DOMException('Analysis cancelled.', 'AbortError');
                if (result.ok) { auSuccesses++; candidate.licensed_facs_aus = result.au_estimates; candidate.licensed_facs_provenance = result.provenance; }
                else { candidate.au_failure_reason = result.error ?? 'Optional AU request failed.'; auFailures++; }
              }
            }
            persons = tracker.update(event.timestamp_us, shotId, candidates, event.blur_score, event.mean_luminance, event.frame_duration_us);
            processed++;
          } else {
            modelFailures++;
            tracker.update(event.timestamp_us, shotId, [], event.blur_score, event.mean_luminance, event.frame_duration_us);
            failure = event.failure_reason ?? 'Required model inference did not return a result.';
          }
          personSamples += persons.length;
          if (personSamples > MAX_TRACKED_SAMPLES) throw new Error('Person geometry budget reached. Use a shorter excerpt.');
          const row: FrameGeometrySample = {
            timestamp_us: event.timestamp_us, frame_duration_us: Math.min(event.frame_duration_us, durationUs - event.timestamp_us),
            timestamp_provenance: 'decoded_pts', sample_status: event.detection ? 'processed' : 'model_failure',
            failure_reason: event.failure_reason, shot_id: shotId, blur_score: event.blur_score,
            mean_luminance: event.mean_luminance, cut_delta: event.cut_delta, persons,
          };
          // Paged recordings discard hand meshes from measurement rows.
          // Count accepted frames here, while the same points as playback are available.
          for (const person of persons) {
            const seen = tracking.get(person.track_id) ?? { shoulder_pair: false, hand_us: 0 };
            seen.shoulder_pair ||= hasShoulderPair(person);
            if (person.hand_landmarks?.length) seen.hand_us += row.frame_duration_us ?? 0;
            tracking.set(person.track_id, seen);
          }
          delivery.add(row);
          if (writePage) {
            preview.samples.push(row);
            samples.push(measurementRow(row));
            if (preview.samples.length >= PAGE_FRAMES) await flushPage();
          } else samples.push(row);
        } finally { event.bitmap?.close(); }
        if (samples.length % (writePage ? 60 : 8) === 0) await dependencies.saveCheckpoint(checkpoint(), params.getWorkspaceRevision?.());
        progress('processing_frames', `Research analysis: ${processed} native frame(s) processed; ${persons.length} current spatial track(s).`);
      }
    } catch (error) {
      if (signal?.aborted || (error instanceof Error && error.name === 'AbortError')) cancelled = true;
      else failure = error instanceof Error ? error.message : String(error);
    }
    if (writePage && !failure) await flushPage();
    cancelled ||= signal?.aborted ?? false;
    if (!finished && !failure && !cancelled) failure = 'Decoder ended before confirming completion.';
    if (finished && processed === 0 && !failure) failure = 'No positively timed frame was successfully analyzed.';
    progress('extracting_events', 'Extracting research measurements and positively established coverage…');
    const shots = buildShotsFromCuts(asset.asset_id, durationUs, cuts, analysisRunId);
    if (preview.soundtrack?.bins.length) {
      const boundaries = [...requestedCuts, ...shots.map(s => s.interval.start_us).filter(Boolean)];
      preview.soundtrack.summary = summarizeVoice(preview.soundtrack.bins, 'measured', durationUs, boundaries);
    }
    for (const shot of shots) {
      const requests = [...appliedManualCuts].filter(([, actual]) => actual === shot.interval.start_us).map(([requested]) => requested);
      if (requests.length) {
        shot.boundary_reason = 'edit_cut';
        shot.camera_view_note = `Manually requested boundary at ${requests.join(', ')} µs, applied at decoded frame PTS ${shot.interval.start_us} µs. The source edit is a user assertion, not an automatic authenticity finding.`;
      }
    }
    const extracted = extractAutomatedObservations({
      assetId: asset.asset_id, sourceHash: asset.content_hash, analysisRunId, samples, durationUs,
      sampleIntervalUs, smoothingWindow: 3, replayAvailable: asset.replayable && asset.retention_status === 'retained',
    });
    if (preview.soundtrack?.summary.status==='measured') {
      for(const o of extracted.observations) {
        o.speech_overlap_us = speechOverlap(preview.soundtrack.bins,o.interval.start_us,o.interval.end_us);
      }
    }
    const tracks = tracker.finalizeTracks(durationUs).map((track) => {
      const direction = extracted.directionsByTrack[track.track_id];
      const include = !failure && !cancelled && track.association_status !== 'crossing_unresolved';
      return {
        ...track,
        ...(include && {
          tracking: tracking.get(track.track_id),
          wrist_position_us: extracted.wristPositionsByTrack[track.track_id],
        }),
        ...(include && direction && {
          head_direction_us: direction.times,
          head_sample: {
            at_us: direction.at_us,
            yaw_deg: direction.yaw_deg,
            speech: soundAt(preview.soundtrack?.bins ?? [], direction.at_us)?.speech ?? null,
          },
        }),
        unobservable_intervals: extracted.unobservableRegionsByTrack[track.track_id] ?? [],
        usable_intervals: extracted.usableIntervalsByTrack[track.track_id] ?? [],
      };
    });
    const usable = (region: 'face' | 'body' | 'hands') => tracks.reduce((sum, track) => sum + track.usable_intervals
      .filter((item) => item.region === region).reduce((value, item) => value + item.interval.end_us - item.interval.start_us, 0), 0);
    const limitations = [
      'Research measurements: heuristic event and quality thresholds have not been independently validated.',
      'Spatial tracks do not establish biometric identity. Missing detections and unresolved crossings require new track IDs.',
      'Only accepted decoded-frame presentation intervals contribute positive region coverage. No internal mental state is inferred.',
      'Configured detector limits: up to four faces, four poses, and six hands per frame; complete scene coverage is not guaranteed.',
    ];
    if (selection) {
      limitations.push('Movement covers only the person selected in the opening frame. Audio and transcripts cover the whole recording.');
      if (selection.stoppedAtUs !== undefined)
        limitations.push(`Visual tracking ended at ${(selection.stoppedAtUs / 1e6).toFixed(2)} s because the shot changed or the selected face could no longer be followed safely.`);
    }
    if (recoveryUnavailable) limitations.push('The second face search stopped working. Some smaller faces may be missing.');
    if (recoveredFaces) limitations.push(`A second search around the estimated head found ${recoveredFaces} face samples. These samples do not establish head direction.`);
    if (params.sampleFps !== undefined)
      limitations.push(sampleIntervalUs <= HOLD_LIMIT_US
        ? `Faster analysis: ${params.sampleFps} frames a second were analyzed, and each stands for the time until the next. A movement shorter than that, such as a quick blink, can be missed. Analyze every frame in Settings for the full detail.`
        : 'Sparse preview: unprocessed frame intervals are unavailable; continuous events cannot bridge them.');
    if (resumeFromCheckpoint) limitations.push(`Restarted from frame zero after interrupted run ${resumeFromCheckpoint.analysis_run_id}; no prior samples or counters were reused.`);
    if (requestedCuts.some((cut) => !appliedManualCuts.has(cut))) limitations.push('One or more requested cut times had no eligible interior decoded frame and were not applied.');
    if (cancelled) limitations.push('Interrupted analysis. Counts reflect acknowledged frames only; restart begins a new complete run.');
    limitations.push(!auConfig.enabled ? 'Optional AU analysis disabled.' : !authorization.authorized
      ? `AU analysis skipped. ${authorization.reason}`
      : `AU analysis returned ${auSuccesses} result(s) and ${auFailures} failure(s). Only eligible face crops were requested.`);
    if (auFailures) limitations.push(`${auFailures} optional AU request(s) failed; these failures do not establish zero AU activation.`);
    if (!tracks.length && !failure) limitations.push('No person track was established in the processed frames; no anatomical cause for non-detection is asserted.');
    const voiced = preview.soundtrack?.summary.status === 'measured' ? preview.soundtrack : undefined;
    // Only the stretch where people could not be told apart is left out. A trusted track that ended at one keeps what was measured before it.
    const unresolved = new Set(tracks.filter((t) => t.local_label.startsWith('Unresolved segment')).map((t) => t.track_id));
    const reads = failure || cancelled ? [] : delivery.finish(voiced?.bins, voiced?.summary.pauses, unresolved)
      .map((read) => ({ ...read, covered: read.covered?.map((c) => ({ ...c, end_us: Math.min(c.end_us, durationUs) })).filter((c) => c.end_us > c.start_us), moments: read.moments.map((m) => ({ ...m, end_us: Math.min(m.end_us, durationUs) })).filter((m) => m.end_us > m.start_us) }));
    const run: AnalysisRun = {
      ...(selectedFace && { selected_face: selectedFace }),
      voice: preview.soundtrack?.summary,
      ...(!failure && !cancelled && { delivery: reads }),
      schema_version: SCHEMA_VERSION, analysis_run_id: analysisRunId, asset_id: asset.asset_id, source_hash: asset.content_hash,
      provider_id: 'mediapipe-tasks-vision', provider_version: PINNED_MEDIAPIPE_ASSETS.packageVersion,
      event_definition_versions: Object.fromEntries(EVENT_IDS.map((id) => [id, RESEARCH_EVENT_VERSION])),
      smoothing_params: { method: 'moving_average', window_samples: 3 },
      config_summary: `${selection ? "One person selected in the opening frame. " : ""}Research ${RESEARCH_EVENT_VERSION}; verified local MediaPipe ${PINNED_MEDIAPIPE_ASSETS.packageVersion}; ${params.sampleFps === undefined ? 'all native decoded frames' : sampleIntervalUs <= HOLD_LIMIT_US ? `faster analysis at ${params.sampleFps} frames a second` : `sparse ${params.sampleFps} fps preview`}; timestamped video tracking with ${singleFrames} single-person frames and periodic group checks. The single-person model uses temporal smoothing. The hand model runs on every frame while a hand is in view or was within the last second, and otherwise checks about three times a second.`,
      config_fingerprint: fingerprint, validation_status: 'research', started_at_iso: started, completed_at_iso: new Date().toISOString(),
      completion_state: cancelled ? 'incomplete' : failure ? (processed ? 'incomplete' : 'failed') : 'completed',
      failure_reason: failure, supersedes_run_id: resumeFromCheckpoint?.analysis_run_id ?? asset.current_analysis_run_id ?? null,
      limitations, optional_channel_failures: { au: auFailures },
      coverage: {
        total_duration_us: durationUs, decoded_frames: decoded, processed_frames: processed,
        skipped_frames: skipped, unavailable_frames: Math.max(0, decoded - processed - skipped),
        duplicate_timestamps: duplicates, model_failures: modelFailures,
        usable_face_us: usable('face'), usable_body_us: usable('body'), usable_hand_us: usable('hands'),
        p50_latency_ms: percentile(latencies, .5), p95_latency_ms: percentile(latencies, .95),
      },
    };
    const geometryTrack: AssetGeometryTrack = {
      ...preview,
      schema_version: SCHEMA_VERSION, asset_id: asset.asset_id, analysis_run_id: analysisRunId, source_hash: asset.content_hash,
      provider_version: `mediapipe-tasks-vision@${PINNED_MEDIAPIPE_ASSETS.packageVersion}`,
      sample_interval_us: sampleIntervalUs, frame_timestamps_us: [...new Set(frameIndex)].sort((a, b) => a - b),
    };
    progress('saving', 'Preparing this run for atomic local publication with its geometry and evidence…');
    return {
      run, shots, tracks, observations: run.completion_state === 'completed' ? extracted.observations : extracted.observations.map(o => ({ ...o, finality: 'provisional' })), geometryTrack, mediaProperties, cancelled,
      checkpoint: run.completion_state === 'completed' ? null : checkpoint(),
    };
  };
}

export const analyzeVideoAssetLocally = createVideoAnalyzer();
