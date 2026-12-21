import { MAX_PACKETS, validateDimensions } from './mediaLimits';
import { ALL_FORMATS, WEBM, BlobSource, EncodedPacketSink, Input, type InputVideoTrack } from 'mediabunny';
import type { MediaProperties, TimeIntervalUs } from '../domain/schema';

export interface FrameTiming { timestamp_us: number; duration_us: number; end_timestamp_us?: number; }

/** PTS conversion retains short clips and refuses non-finite, unsafe, or negative presentation times. */
export function presentationTimeUs(seconds: number): number {
  const result = Math.round(seconds * 1_000_000);
  if (!Number.isFinite(seconds) || !Number.isSafeInteger(result)) throw new Error('Media timestamp is not representable in integer microseconds.');
  return result;
}

/** Bound a decoded frame by both its declared end and the next presentation timestamp. */
export function decodedFrameInterval(
  frame: FrameTiming,
  nextTimestampUs: number | null,
  mediaEndUs: number,
): TimeIntervalUs | null {
  if (!Number.isSafeInteger(frame.timestamp_us) || frame.timestamp_us < 0
    || !Number.isSafeInteger(mediaEndUs) || mediaEndUs <= frame.timestamp_us) return null;
  const knownEnd = Number.isSafeInteger(frame.duration_us) && frame.duration_us > 0
    ? (frame.end_timestamp_us ?? frame.timestamp_us + frame.duration_us) : null;
  // A zero-duration last frame has unknown presentation support; do not invent one frame of exposure.
  const end_us = Math.min(mediaEndUs, nextTimestampUs ?? Infinity, knownEnd ?? nextTimestampUs ?? frame.timestamp_us);
  return end_us > frame.timestamp_us ? { start_us: frame.timestamp_us, end_us } : null;
}

export function packetTimingSummary(timings: FrameTiming[], timeResolution: number) {
  const displayed = timings.filter((p) => Number.isSafeInteger(p.timestamp_us) && p.timestamp_us >= 0)
    .sort((a, b) => a.timestamp_us - b.timestamp_us);
  const deltas = displayed.slice(1).map((p, i) => p.timestamp_us - displayed[i].timestamp_us).filter((d) => d > 0);
  const toleranceUs = Math.max(2, Number.isFinite(timeResolution) && timeResolution > 0 ? Math.ceil(1_000_000 / timeResolution) : 2);
  const minDelta = deltas.reduce((min, delta) => Math.min(min, delta), Infinity);
  const maxDelta = deltas.reduce((max, delta) => Math.max(max, delta), 0);
  const vfr = deltas.length >= 2 && maxDelta - minDelta > toleranceUs;
  const elapsed = displayed.length > 1 ? displayed.at(-1)!.timestamp_us - displayed[0].timestamp_us : 0;
  return {
    frameCount: displayed.length,
    averageFps: elapsed > 0 ? (displayed.length - 1) * 1_000_000 / elapsed : null,
    vfrDetected: vfr,
    cadenceEstablished: deltas.length >= 2,
    duplicateTimestamps: displayed.length - new Set(displayed.map((p) => p.timestamp_us)).size,
  };
}

/** WebM lead-in is shared by all streams. Keep MP4 edit-list preroll separate. */
export function presentationOriginUs(timings: FrameTiming[], webm: boolean): number {
  const first = timings.reduce((min, frame) =>
    Number.isSafeInteger(frame.timestamp_us) && frame.timestamp_us >= 0
      ? Math.min(min, frame.timestamp_us) : min, Infinity);
  if (!Number.isFinite(first) || (first > 0 && !webm)) {
    throw new Error('We could not match video timing to playback. Try exporting a new WebM or H.264 MP4.');
  }
  return first;
}

/** Demux metadata from actual video packets, including finite end timing for finalized WebM recordings. */
export async function inspectVideoInput(input: Input, blob: Blob): Promise<{ track: InputVideoTrack; properties: MediaProperties }> {
  const track = await input.getPrimaryVideoTrack();
  if (!track) throw new Error('The source has no video track. Audio-only sources cannot provide visual evidence.');
  const [width, height, rotation, mirrored, timeResolution, endSeconds] = await Promise.all([
    track.getSquarePixelWidth(), track.getSquarePixelHeight(), track.getRotation(), track.getFlip(),
    track.getTimeResolution(), track.computeDurationOrNull({ skipLiveWait: true }),
  ]);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    throw new Error('Video dimensions could not be established from the source; no placeholder dimensions were assigned.');
  }
  if (endSeconds === null || !Number.isFinite(endSeconds) || endSeconds <= 0) {
    throw new Error('The video has no finite positive presentation duration. Finalize the recording or provide a supported source.');
  }
  const durationUs = presentationTimeUs(endSeconds);
  if (durationUs <= 0) throw new Error('Video duration is below the supported timestamp resolution.');
  validateDimensions(width, height);
  const packets: FrameTiming[] = [];
  const sink = new EncodedPacketSink(track);
  for await (const packet of sink.packets(undefined, undefined, { metadataOnly: true, skipLiveWait: true })) {
    if (packets.length >= MAX_PACKETS) throw new Error('Too many video packets for local indexing. Use a shorter clip.');
    packets.push({ timestamp_us: presentationTimeUs(packet.timestamp), duration_us: presentationTimeUs(packet.duration) });
  }
  const timing = packetTimingSummary(packets, timeResolution);
  if (timing.frameCount === 0) throw new Error('No presentable video packets were found in the source.');
  const origin = presentationOriginUs(packets, (await input.getFormat()) === WEBM);
  if (origin >= durationUs) throw new Error('The video has no playable frames. Try another export.');
  const warnings = [
    'Timing and dimensions were demuxed from the primary video track. Packet metadata is not proof that a frame decoded successfully.',
    origin ? `Review starts at the first picture, ${origin / 1000} ms into the original. Audio and video use the same offset.`
      : 'The first picture starts at zero.',
    'Automated measurements are research estimates; source authenticity and internal mental states are not established.',
  ];
  if (!timing.cadenceEstablished) warnings.push('Too few packet timestamps to establish constant or variable frame cadence.');
  if (timing.duplicateTimestamps) warnings.push(`${timing.duplicateTimestamps} duplicate packet timestamp(s); duplicate decoded timestamps are excluded from evidence.`);
  return {
    track,
    properties: {
      ...(origin ? { presentation_origin_us: origin } : {}),
      duration_us: durationUs - origin, width, height, rotation_deg: rotation, mirrored,
      nominal_fps: null, measured_fps: timing.averageFps, frame_count_estimate: timing.frameCount,
      vfr_detected: timing.vfrDetected, mime_type: blob.type || 'application/octet-stream', byte_size: blob.size,
      timebase_num: Number.isFinite(timeResolution) && timeResolution > 0 ? 1 : null,
      timebase_den: Number.isFinite(timeResolution) && timeResolution > 0 ? timeResolution : null,
      decode_warnings: warnings,
    },
  };
}

export function openVideoInput(blob: Blob): Input {
  return new Input({ source: new BlobSource(blob), formats: ALL_FORMATS });
}
