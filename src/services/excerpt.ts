import { BufferTarget, Conversion, EncodedPacketSink, Output, WebMOutputFormat } from 'mediabunny';
import type { Input } from 'mediabunny';
import { validateDimensions } from './mediaLimits';

// A new file with its own media clock. The parent remains intact. No claim of
// frame-perfect synchronization between the original and this transcoded clip.
export async function transcodeExcerpt(input: Input, start: number, end: number) {
  if (
    !Number.isFinite(start) ||
    !Number.isFinite(end) ||
    start < 0 ||
    end <= start ||
    end - start > 30.000001
  ) {
    throw new Error('Select up to 30 seconds of video.');
  }
  const video = await input.getPrimaryVideoTrack();
  if (!video) throw new Error('No video track found.');
  // The playhead is rounded to microseconds. If the next packet starts less
  // than one WebM tick later, trimming the preceding sliver can produce two
  // pictures with the same timestamp. Cut both tracks at the packet boundary.
  const next = await new EncodedPacketSink(video).getPacket(start + 0.000999, { metadataOnly: true });
  if (next && next.timestamp > start && next.timestamp < end) start = next.timestamp;
  return encodeRange(input, start, end);
}

// A camera can start its audio clock before its first picture. Keep the source download-only.
// Trim both streams to the video range in a separate file and probe that file on import.
export async function transcodeCameraCopy(input: Input, progress: (percent: number) => void) {
  const video = await input.getPrimaryVideoTrack();
  if (!video) throw new Error('The camera recording has no video track.');
  const start = await video.getFirstTimestamp();
  const end = await video.computeDurationOrNull({ skipLiveWait: true });
  if (!Number.isFinite(start) || start <= 0 || !end || !Number.isFinite(end) || end <= start || end - start > 301) {
    throw new Error('Unable to verify the camera time range. Download the original to keep it.');
  }
  return encodeRange(input, start, end, progress);
}

async function encodeRange(input: Input, start: number, end: number, progress?: (percent: number) => void) {
  const video = await input.getPrimaryVideoTrack();
  if (!video) throw new Error('No video track found.');
  const width = await video.getDisplayWidth(),
    height = await video.getDisplayHeight();
  validateDimensions(width, height);
  const scale = Math.min(1, 1280 / Math.max(width, height));
  const output = new Output({ format: new WebMOutputFormat(), target: new BufferTarget() });
  const job = await Conversion.init({
    input,
    output,
    tracks: 'primary',
    trim: { start, end },
    copy: false,
    tags: {},
    video: {
      codec: 'vp8',
      width: Math.max(2, 2 * Math.round((width * scale) / 2)),
      height: Math.max(2, 2 * Math.round((height * scale) / 2)),
      fit: 'contain',
      bitrate: 2800000,
      forceTranscode: true,
    },
    audio: { codec: 'opus', bitrate: 96000, forceTranscode: true },
  });
  if (
    !job.isValid ||
    !job.utilizedTracks.includes(video) ||
    ((await input.getPrimaryAudioTrack()) && !job.utilizedTracks.some((t) => t.type === 'audio'))
  )
    throw new Error(
      'This browser cannot create a WebM excerpt with the original tracks. Import a shorter clip.',
    );
  if (progress) {
    let last = -1;
    job.onProgress = value => {
      const next = Math.min(99, Math.floor(value * 100));
      if (next !== last) progress(next);
      last = next;
    };
  }
  await job.execute();
  if (!output.target.buffer) throw new Error('No excerpt was produced.');
  return output.target.buffer;
}
