import { CanvasSink } from 'mediabunny';
import type { Asset } from '../domain/schema';
import { frameTargets, type Coaching } from '../domain/coaching';
import { openVideoInput, presentationTimeUs } from './decodedVideo';
import { original } from './practiceAudio';

export type ReportFrame = { at: number; jpeg: string; width: number; height: number };
export type ReportFrames = Map<number, ReportFrame>;

// Never persist a copy of the picture in the review, backup or media cache.
// Recheck the bytes even when the current workspace says the file is verified.
export async function reportFrames(asset: Asset, coach: Coaching, signal: AbortSignal) {
  const frames: ReportFrames = new Map();
  if (
    asset.asset_id !== coach.assetId ||
    !asset.hash_verified ||
    !asset.replayable ||
    asset.retention_status !== 'retained' ||
    !frameTargets(coach).length
  )
    return frames;
  const blob = await original(asset);
  signal.throwIfAborted();
  const input = openVideoInput(blob);
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track || !(await track.canDecode())) return frames;
    const { presentation_origin_us: origin = 0, width, height } = asset.media_properties;
    const scale = Math.min(1, 720 / Math.max(width, height));
    const sink = new CanvasSink(track, {
      width: Math.max(1, Math.round(width * scale)),
      height: Math.max(1, Math.round(height * scale)),
      fit: 'contain',
      poolSize: 1,
    });
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (!ctx) return frames;
    for (const { frameUs, range } of frameTargets(coach)) {
      signal.throwIfAborted();
      if (frameUs == null || frames.has(frameUs)) continue;
      const frame = await sink.getCanvas((frameUs + origin) / 1e6).catch(() => null);
      if (!frame) continue;
      const at = presentationTimeUs(frame.timestamp) - origin;
      // A preceding keyframe or stale picture must not stand in for a missing frame.
      if (
        at < range.start_us ||
        at > frameUs ||
        at >= range.end_us ||
        at + presentationTimeUs(frame.duration) <= frameUs
      )
        continue;
      canvas.width = frame.canvas.width;
      canvas.height = frame.canvas.height;
      ctx.drawImage(frame.canvas, 0, 0);
      frames.set(frameUs, {
        at,
        width: canvas.width,
        height: canvas.height,
        jpeg: canvas.toDataURL('image/jpeg', 0.86),
      });
    }
  } finally {
    input.dispose();
  }
  return frames;
}
