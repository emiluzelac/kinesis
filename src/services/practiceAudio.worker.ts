import './workerNetworkBootstrap';
import { WEBM } from 'mediabunny';
import { openVideoInput, presentationTimeUs } from './decodedVideo';
import { analyzeSoundtrack } from './soundtrack';
import type { AudioData } from '../domain/practice';

export type AudioRequest = {
  blob: Blob;
  start: number;
  end: number;
  mode: 'measure' | 'sample';
  channel?: 0 | 1;
};
export type AudioResult = Pick<AudioData, 'pair' | 'mix' | 'source'> & { pcm?: Float32Array };
self.onmessage = async ({ data }: MessageEvent<AudioRequest>) => {
  const { blob, start, end, mode, channel } = data;
  const input = openVideoInput(blob);
  try {
    const video = await input.getPrimaryVideoTrack();
    const origin = video && (await input.getFormat()) === WEBM
      ? Math.max(0, presentationTimeUs(await video.getFirstTimestamp())) : 0;
    const tracks = await input.getAudioTracks();
    const primary = await input.getPrimaryAudioTrack();
    if (!primary) throw Error('No audio track. You can mark turns manually.');
    const stereo = (await primary.getNumberOfChannels()) === 2;
    const separate = tracks.length === 2;
    const source = separate ? 'Two tracks' : stereo ? 'Stereo' : 'Mixed audio';
    const select = (index: 0 | 1) => (separate ? { track: index } : stereo ? { channel: index } : {});
    const read = async (index?: 0 | 1, pcm?: Float32Array) => {
      const { bins, summary } = await analyzeSoundtrack(input, end, {
        start, origin,
        ...(index === undefined ? {} : select(index)),
        pcm,
      });
      if (!bins.length && summary.status === 'unavailable') {
        // Some videos outlast their soundtrack. A section wholly outside the
        // packet range has no measurements. Keep actual decoder errors visible.
        const track = separate && index !== undefined ? tracks[index] : primary;
        if (mode === 'measure' && (
          start + origin >= presentationTimeUs(await track.computeDuration()) ||
          end + origin <= presentationTimeUs(await track.getFirstTimestamp())
        )) return [];
        throw Error('Audio could not be decoded on this device.');
      }
      return bins;
    };
    if (mode === 'sample') {
      const pcm = new Float32Array(Math.ceil((end - start) * 0.016));
      const mix = await read(channel, pcm);
      if (!mix.length) throw Error('No sound measurements at this time.');
      self.postMessage({ source, pcm, mix });
    } else {
      const pair = separate || stereo ? ([await read(0), await read(1)] as AudioData['pair']) : undefined;
      let mix = await read();
      if (pair && (pair[0].length || pair[1].length)) {
        // Only compare intervals that exist on the same presentation clock in both streams.
        const right = new Map(pair[1].map((b) => [b.start_us, b]));
        const shared = pair[0].flatMap((a) => {
          const b = right.get(a.start_us);
          return b ? [{ ...a, speech: a.speech || b.speech, db: Math.max(a.db, b.db), pitch_hz: null }] : [];
        });
        if (!shared.length || shared.length < 0.95 * Math.max(pair[0].length, pair[1].length)) {
          self.postMessage({ source: 'Primary audio only · channels out of sync', mix });
          return;
        }
        mix = shared;
      }
      self.postMessage({ source, pair, mix } satisfies AudioResult);
    }
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : 'Audio analysis failed.' });
  } finally {
    input.dispose();
  }
};
