import type { Asset, TimeIntervalUs } from '../domain/schema';
import type { Cue } from '../domain/practice';
import { phraseCues, type ReportTranscript } from '../domain/reportTranscript';
import { sample } from './practiceAudio';
import { interpretPassages, transcribe } from './speechAssets';

type Progress = (message: string) => void;
export async function recognizeRecording(
  asset: Asset,
  pauses: TimeIntervalUs[],
  cuts: number[],
  signal: AbortSignal,
  progress: Progress,
) {
  progress('Reading the audio on this device…');
  const { pcm, end, bins } = await sample(asset, 0, asset.media_properties.duration_us / 1e6, signal);
  signal.throwIfAborted();
  const words = await transcribe(pcm, 0, end, signal, progress, true);
  const audible = bins.filter((b) => b.speech);
  let i = 0;
  const timedWords: Cue[] = words.filter((w) => {
    while (i < audible.length && audible[i].end_us < w.start - 300000) i++;
    return i < audible.length && audible[i].start_us < w.start + 400000;
  });
  // A recognizer can return a word with no length, one past the end, or one out of order.
  // Drop those lines instead of letting one of them reject the whole analysis on save.
  const duration = asset.media_properties.duration_us;
  let latest = 0;
  const cues = phraseCues(timedWords, pauses, cuts)
    .map((cue) => ({ ...cue, end: Math.min(cue.end, duration) }))
    .filter((cue) => {
      if (!cue.text.trim() || cue.end <= cue.start || cue.start < latest) return false;
      latest = cue.start;
      return true;
    });
  if (!cues.length) throw Error('No timed words returned. Try importing captions.');
  return { cues, timedWords };
}

export async function withContext(
  transcript: ReportTranscript,
  cuts: number[],
  signal: AbortSignal,
  progress: Progress,
): Promise<ReportTranscript> {
  // A failed model download must not discard words or cause stale themes to
  // survive an edit. Older reviews and failed runs can still show their quotes.
  const { themes: _, ...words } = transcript;
  try {
    const themes = await interpretPassages(words.cues, cuts, signal, progress);
    return { ...words, themes };
  } catch {
    signal.throwIfAborted();
    return words;
  }
}
