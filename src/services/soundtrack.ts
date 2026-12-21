import { AudioSampleSink, type Input } from 'mediabunny';
import buildVad, { VADMode } from '@ozymandiasthegreat/vad/lib/embedded.js';
import { estimatePitch, summarizeVoice, type SoundBin, type Soundtrack } from '../domain/voice';

// Retain 100 ms measurements. Only a requested listening or transcription excerpt returns PCM locally.
export async function analyzeSoundtrack(input: Input, durationUs: number, options?: {
  start: number; origin?: number; track?: number; channel?: number; pcm?: Float32Array;
}): Promise<Soundtrack> {
  const absent = (status: 'missing' | 'unavailable') => ({ summary: summarizeVoice([], status), bins: [] });
  try {
    const track = options?.track === undefined ? await input.getPrimaryAudioTrack() : (await input.getAudioTracks())[options.track];
    const from = options?.start ?? 0;
    const origin = options?.origin ?? 0;
    if (!track) return absent('missing');
    if (durationUs - from > 900_000_000 || !(await track.canDecode())) return absent('unavailable');
    const VAD = await buildVad();
    const create = () => new VAD(VADMode.AGGRESSIVE, 16000);
    let vad = create();
    const bins: SoundBin[] = [];
    const pcm = new Float32Array(1600);
    const frame = new Int16Array(320);
    let start = 0,
      used = 0,
      sum = 0,
      count = 0,
      phase = 0,
      expected = 0,
      rate = 0;
    try {
      for await (const sample of new AudioSampleSink(track).samples((from + origin) / 1e6, (durationUs + origin) / 1e6, {
        skipLiveWait: true,
      })) {
        try {
          const sampleStart = Math.round(sample.timestamp * 1e6) - origin;
          if (
            sample.sampleRate < 8000 ||
            sample.numberOfChannels > 8 ||
            sample.numberOfFrames > sample.sampleRate * 2
          )
            return absent('unavailable');
          if (sample.sampleRate !== rate || Math.abs(sampleStart - expected) > 2000) {
            if (rate) {
              vad.destroy();
              vad = create();
            }
            rate = sample.sampleRate;
            start = Math.max(from, sampleStart);
            if (start < (bins.at(-1)?.end_us ?? 0)) return absent('unavailable');
            used = sum = count = phase = 0;
          }
          expected = sampleStart + Math.round((sample.numberOfFrames * 1e6) / rate);
          const mono = new Float32Array(sample.numberOfFrames);
          const plane = new Float32Array(mono.length);
          for (let channel = 0; channel < sample.numberOfChannels; channel++) {
            if (options?.channel !== undefined && channel !== options.channel) continue;
            sample.copyTo(plane, { planeIndex: channel, format: 'f32-planar' });
            for (let i = 0; i < mono.length; i++) mono[i] += plane[i] / (options?.channel === undefined ? sample.numberOfChannels : 1);
          }
          for (let i = Math.max(0, Math.ceil(((from - sampleStart) * rate) / 1e6)); i < mono.length; i++) {
            sum += mono[i];
            count++;
            phase += 16000;
            if (phase < rate) continue;
            const value = Math.max(-1, Math.min(1, sum / count));
            sum = count = 0;
            while (phase >= rate) {
              phase -= rate;
              pcm[used++] = value;
              if (used !== pcm.length) continue;
              used = 0;
              if (start + 100000 > durationUs) break;
              if (options?.pcm) {
                const at = Math.round((start - from) * 0.016);
                if (at >= 0 && at + pcm.length <= options.pcm.length) options.pcm.set(pcm, at);
              }
              let votes = 0,
                energy = 0,
                pitch: number | null = null;
              for (let j = 0; j < 5; j++) {
                for (let k = 0; k < 320; k++) {
                  const x = pcm[j * 320 + k];
                  energy += x * x;
                  frame[k] = Math.round(x * 32767);
                }
                const decision = vad.processFrame(frame);
                if (decision < 0) throw new Error('Voice detector failed');
                votes += decision;
                if (decision && j > 0 && pitch === null)
                  pitch = estimatePitch(pcm.subarray((j - 1) * 320, (j + 1) * 320));
              }
              const db = Math.round(10 * Math.log10(Math.max(1e-10, energy / pcm.length)));
              const speech = votes >= 3 && db > -65;
              bins.push({
                start_us: start,
                end_us: start + 100000,
                db,
                speech,
                pitch_hz: speech ? pitch : null,
              });
              start += 100000;
            }
          }
        } finally {
          sample.close();
        }
      }
    } finally {
      vad.destroy();
    }
    return bins.length
      ? { summary: summarizeVoice(bins, 'measured', durationUs), bins }
      : absent('unavailable');
  } catch {
    return absent('unavailable');
  }
}


// Keep audio on the video presentation clock. A short pre-roll warms the
// speech detector without counting the previous segment a second time.
export async function recordingSoundtrack(
  input: Input,
  duration: number,
  origin: number,
  progress: (at: number) => void,
): Promise<Soundtrack> {
  const minute = 60_000_000;
  if (duration <= minute) return analyzeSoundtrack(input, duration, { start: 0, origin });
  const bins: SoundBin[] = [];
  for (let at = 0; at < duration; at += minute) {
    const through = Math.min(at + minute, duration);
    const chunk = await analyzeSoundtrack(input, through, { start: Math.max(0, at - 1_000_000), origin });
    if (chunk.summary.status === 'missing') return chunk;
    for (const bin of chunk.bins) {
      if (bin.start_us >= at && bin.start_us >= (bins.at(-1)?.end_us ?? 0)) bins.push(bin);
    }
    progress(through);
  }
  return { bins, summary: summarizeVoice(bins, bins.length ? 'measured' : 'unavailable', duration) };
}
