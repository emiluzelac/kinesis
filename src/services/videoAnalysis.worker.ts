import './workerNetworkBootstrap';
import { transcodeCameraCopy, transcodeExcerpt } from './excerpt';
import { recordingSoundtrack } from './soundtrack';
import { HOLD_LIMIT_US, MAX_PACKETS } from './mediaLimits';
import { VideoSampleSink, type VideoSample } from 'mediabunny';
import { computeFramePixelStats, computeHistogramDelta } from '../domain/signalProcessing';
import { decodedFrameInterval, inspectVideoInput, openVideoInput, presentationTimeUs } from './decodedVideo';
import { videoStamp } from './trackingPolicy';
import { resetTracking, runMediaPipeInference } from './mediapipeRuntime';
import type { VideoWorkerCommand, VideoWorkerEvent, DecodedAnalysisFrame } from './videoWorkerProtocol';

const scope = globalThis as unknown as {
  onmessage: ((event: MessageEvent<VideoWorkerCommand>) => void) | null;
  postMessage(event: VideoWorkerEvent, transfer?: Transferable[]): void;
};
let acknowledge: (() => void) | null = null;
let started = false;
function sendFrame(frame: DecodedAnalysisFrame): Promise<void> {
  return new Promise((resolve) => {
    acknowledge = resolve;
    scope.postMessage(frame, frame.bitmap ? [frame.bitmap] : []);
  });
}

scope.onmessage = async ({ data }) => {
  if (data.kind === 'next') { const resolve = acknowledge; acknowledge = null; resolve?.(); return; }
  if (started) return;
  started = true;
  const input = openVideoInput(data.blob);
  const frameIndex: number[] = [];
  const ambiguousTimestamps = new Set<number>();
  let decoded = 0;
  let skipped = 0;
  let duplicates = 0;
  let held: VideoSample | null = null;
  try {
    if (data.mode === 'review-copy') {
      const excerpt = await transcodeCameraCopy(input, percent => scope.postMessage({ kind: 'conversion', percent }));
      scope.postMessage({ kind: 'done', excerpt, frame_timestamps_us: [], decoded_frames: 0, skipped_frames: 0, duplicate_timestamps: 0 }, [excerpt]);
      return;
    }
    const { track, properties } = await inspectVideoInput(input, data.blob);
    const origin = properties.presentation_origin_us ?? 0;
    scope.postMessage({ kind: 'metadata', properties });
    if (data.mode === 'probe') {
      scope.postMessage({ kind: 'done', frame_timestamps_us: [], decoded_frames: 0, skipped_frames: 0, duplicate_timestamps: 0 });
      return;
    }
    if (data.mode === 'excerpt') {
      const excerpt = await transcodeExcerpt(input, data.start + origin / 1e6, data.end + origin / 1e6);
      scope.postMessage({ kind: 'done', excerpt, frame_timestamps_us: [], decoded_frames: 0, skipped_frames: 0, duplicate_timestamps: 0 }, [excerpt]);
      return;
    }
    const picking = data.mode === 'pick-face';
    if (!picking) scope.postMessage({kind: 'soundtrack', data: await recordingSoundtrack(input, properties.duration_us, origin, at => scope.postMessage({kind: 'audio-progress', at}))});
    if (typeof OffscreenCanvas === 'undefined' || !(await track.canDecode())) {
      throw new Error('This browser cannot decode the video in a worker. No seek-time or UI-thread measurement fallback is used.');
    }
    const displayWidth = await track.getDisplayWidth();
    const displayHeight = await track.getDisplayHeight();
    const width = Math.max(1, Math.min(640, Math.round(displayWidth)));
    const height = Math.max(1, Math.round(width * displayHeight / displayWidth));
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext('2d', { willReadFrequently: true });
    const statsCanvas = new OffscreenCanvas(160, 90);
    const statsContext = statsCanvas.getContext('2d', { willReadFrequently: true });
    if (!context || !statsContext) throw new Error('Worker canvas initialization failed.');
    let previousHistogram: Float32Array | null = null;
    let nextSelectedUs = 0;
    let graphTime = -1;
    let previousEnd = 0;
    let cutIndex = 0;
    const edits = data.manual_cuts_us ?? [];
    const intervalUs = data.sample_fps === undefined ? 0 : Math.round(1_000_000 / Math.max(1, Math.min(60, data.sample_fps)));
    // Faster analysis looks at fewer frames, and each one stands for the time until the next, as in a
    // recording filmed at that rate. Below ten frames a second the gaps are too long to stand in for.
    const hold = intervalUs > 0 && intervalUs <= HOLD_LIMIT_US;
    let waiting: DecodedAnalysisFrame | null = null;
    const release = async (untilUs: number | null) => {
      if (!waiting) return;
      const frame = waiting;
      waiting = null;
      if (untilUs !== null && untilUs > frame.timestamp_us) frame.frame_duration_us = Math.min(untilUs - frame.timestamp_us, 2 * intervalUs);
      await sendFrame(frame);
    };
    const process = async (sample: VideoSample, nextTimestamp: number | null) => {
      const timestamp = presentationTimeUs(sample.timestamp) - origin;
      if (timestamp < 0) { skipped++; return; }
      if (frameIndex.length === 0 && timestamp !== 0) throw new Error('The first picture could not be decoded at the expected time. Try another export.');
      if (nextTimestamp !== null && nextTimestamp <= timestamp) {
        if (!ambiguousTimestamps.has(timestamp)) duplicates++;
        ambiguousTimestamps.add(timestamp); skipped++; return;
      }
      if (ambiguousTimestamps.has(timestamp)) { skipped++; return; }
      const previous = frameIndex.at(-1);
      if (previous !== undefined && timestamp <= previous) { duplicates++; skipped++; return; }
      frameIndex.push(timestamp);
      const frameInterval = decodedFrameInterval({
        timestamp_us: timestamp, duration_us: presentationTimeUs(sample.duration),
        end_timestamp_us: presentationTimeUs(sample.timestamp + sample.duration) - origin,
      }, nextTimestamp, properties.duration_us);
      if (!frameInterval) { skipped++; return; }
      // draw honors source rotation/flip. All emitted coordinates refer to this displayed frame.
      sample.draw(context, 0, 0, width, height);
      statsContext.drawImage(canvas, 0, 0, 160, 90);
      const stats = computeFramePixelStats(statsContext.getImageData(0, 0, 160, 90).data, 160, 90);
      const delta = previousHistogram ? computeHistogramDelta(previousHistogram, stats.histogram) : 0;
      previousHistogram = stats.histogram;
      const cut = delta >= .48 && frameIndex.length > 1;
      const manual = cutIndex < edits.length && edits[cutIndex] <= timestamp;
      while (cutIndex < edits.length && edits[cutIndex] <= timestamp) cutIndex++;
      if (intervalUs && timestamp < nextSelectedUs && !cut && !manual) { skipped++; return; }
      nextSelectedUs = timestamp + intervalUs;
      let detection: DecodedAnalysisFrame['detection'] = null;
      let failure: string | undefined;
      // Only use previous landmarks within a continuous sequence, never across edits.
      if (cut || manual || timestamp > previousEnd + 1) resetTracking();
      // In faster analysis the next frame looked at is a few frames on. That is the expected step, not a break.
      previousEnd = hold ? Math.max(frameInterval.end_us, timestamp + 2 * intervalUs) : frameInterval.end_us;
      graphTime = videoStamp(timestamp, graphTime);
      try { detection = await runMediaPipeInference(canvas, 'VIDEO', graphTime); }
      catch (error) { failure = error instanceof Error ? error.message : String(error); }
      const frame: DecodedAnalysisFrame = {
        kind: 'frame', timestamp_us: timestamp, frame_duration_us: frameInterval.end_us - timestamp,
        blur_score: stats.blur_score, mean_luminance: stats.mean_luminance,
        cut_delta: delta, cut_before: cut, detection, failure_reason: failure,
        bitmap: (picking || data.include_au_bitmap) && detection ? canvas.transferToImageBitmap() : undefined,
      };
      if (hold) {
        // A frame never stands for time on the far side of a cut.
        await release(cut || manual ? null : timestamp);
        waiting = frame;
        if (failure) await release(null);
      } else await sendFrame(frame);
      // A completely unavailable required detector cannot generate a completed visibility report.
      // Abort the run after its first inference failure, retaining the explicitly failed frame.
      if (failure) throw new Error(`Required detector failed: ${failure}`);
    };
    const sink = new VideoSampleSink(track);
    for await (const sample of sink.samples(undefined, undefined, { skipLiveWait: true })) {
      if (++decoded > MAX_PACKETS) { sample.close(); throw new Error('Decoded frame count exceeds the supported packet budget.'); }
      if (held) {
        try { await process(held, presentationTimeUs(sample.timestamp) - origin); }
        catch (error) { sample.close(); throw error; }
        finally { held.close(); held = null; }
        if (picking && frameIndex.length) { sample.close(); break; }
      }
      held = sample;
    }
    if (held) { try { await process(held, null); } finally { held.close(); held = null; } }
    await release(null);
    scope.postMessage({ kind: 'done', frame_timestamps_us: frameIndex, decoded_frames: decoded, skipped_frames: skipped, duplicate_timestamps: duplicates });
  } catch (error) {
    held?.close(); held = null;
    scope.postMessage({ kind: 'error', error: error instanceof Error ? error.message : String(error),
      frame_timestamps_us: frameIndex, decoded_frames: decoded, skipped_frames: skipped, duplicate_timestamps: duplicates });
  } finally { input.dispose(); }
};
