import type { AssetGeometryTrack, FrameGeometrySample } from './schema';

/** Select the adjacent recorded presentation timestamp, including variable frame durations. */
export function adjacentFrameTimestamp(index: number[], currentUs: number, direction: -1 | 1): number | null {
  if (!index.length) return null;
  if (direction === 1) return index.find((time) => time > currentUs) ?? index.at(-1)!;
  for (let i = index.length - 1; i >= 0; i -= 1) if (index[i] < currentUs) return index[i];
  return index[0];
}

/** Geometry is valid only within its own successfully decoded frame, never nearest-neighbor filled. */
export function geometryAtPresentationTime(track: AssetGeometryTrack | null, timeUs: number): FrameGeometrySample | null {
  if (!track) return null;
  let lo = 0; let hi = track.samples.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (track.samples[mid].timestamp_us <= timeUs) lo = mid + 1; else hi = mid;
  }
  const sample = track.samples[lo - 1];
  if (!sample || sample.sample_status !== 'processed' || sample.timestamp_provenance !== 'decoded_pts'
    || !sample.frame_duration_us || timeUs >= sample.timestamp_us + sample.frame_duration_us) return null;
  return sample;
}
