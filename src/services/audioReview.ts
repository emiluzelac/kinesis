import { SCHEMA_VERSION, type Asset } from '../domain/schema';
import { buildShotsFromCuts } from '../domain/signalProcessing';
import { summarizeVoice, type SoundBin } from '../domain/voice';
import { measureAudio } from './practiceAudio';
import type { VideoAnalysisOutput, VideoAnalysisProgress } from './videoAnalyzer';
import { MAX_ANALYSIS_FRAMES, MAX_TRACKING_US } from './mediaLimits';

export function needsAudioReview(asset: Asset) {
  return (
    (asset.media_properties.frame_count_estimate ?? 0) > MAX_ANALYSIS_FRAMES ||
    asset.media_properties.duration_us > MAX_TRACKING_US
  );
}

// Use the same source clock and report transaction for recordings above the vision budget.
// This run makes zero frame coverage claims. No private notes, roles or transcript enter the run.
export async function analyzeLongRecording(
  asset: Asset,
  signal: AbortSignal,
  progress: (value: VideoAnalysisProgress) => void,
): Promise<VideoAnalysisOutput> {
  const {
    asset_id,
    content_hash: source_hash,
    media_properties: { duration_us },
  } = asset;
  const analysis_run_id = 'audio-' + crypto.randomUUID();
  const started_at_iso = new Date().toISOString();
  const cuts = asset.manual_cut_timestamps_us ?? [];
  let bins: SoundBin[] = [];
  const update = (current_time_us: number) =>
    progress({
      phase: 'processing_audio',
      current_time_us,
      duration_us,
      processed_frames: 0,
      estimated_total_frames: 0,
      p50_latency_ms: null,
      model_failures: 0,
      detected_persons_last_frame: 0,
      message: 'Preparing an audio report',
    });
  update(0);
  await measureAudio(asset, undefined, signal, async (data) => {
    bins = data.mix;
    update(data.through);
  });
  signal.throwIfAborted();
  const voice = summarizeVoice(bins, 'measured', duration_us, cuts);
  const identity = { schema_version: SCHEMA_VERSION, asset_id, source_hash, analysis_run_id };
  return {
    run: {
      ...identity,
      provider_id: 'kinesis-audio',
      provider_version: '1.0',
      voice,
      event_definition_versions: {},
      config_summary: 'Local audio analysis in one-minute segments',
      started_at_iso,
      completed_at_iso: new Date().toISOString(),
      completion_state: 'completed',
      supersedes_run_id: asset.current_analysis_run_id ?? null,
      validation_status: 'research',
      coverage: {
        total_duration_us: duration_us,
        decoded_frames: 0,
        processed_frames: 0,
        skipped_frames: 0,
        unavailable_frames: 0,
        duplicate_timestamps: 0,
        model_failures: 0,
        usable_face_us: 0,
        usable_body_us: 0,
        usable_hand_us: 0,
        p50_latency_ms: null,
      },
      limitations: ['This recording exceeds the full video analysis budget. Only sound was measured.'],
    },
    shots: buildShotsFromCuts(asset_id, duration_us, cuts, analysis_run_id).map((s) => ({
      ...s,
      ...(s.interval.start_us
        ? { boundary_reason: 'edit_cut' as const, camera_view_note: 'Manually marked cut.' }
        : {}),
    })),
    geometryTrack: {
      ...identity,
      provider_version: 'kinesis-audio',
      sample_interval_us: 100000,
      samples: [],
      soundtrack: { summary: voice, bins },
    },
    tracks: [],
    observations: [],
    cancelled: false,
    mediaProperties: null,
    checkpoint: null,
  };
}
