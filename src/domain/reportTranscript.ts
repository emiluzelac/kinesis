import type { Cue } from './practice';
import type { TimeIntervalUs } from './schema';

export type Speaker = 'self' | 'other';
/** The reviewer marks each line. Nothing in the app assigns a voice automatically. */
export type SpokenCue = Cue & { who?: Speaker };
export interface ReportTranscript {
  automatic?: boolean;
  themes?: import('./passageContext').Theme[];
  speakers: 'unknown' | 'one' | 'several';
  cues: SpokenCue[];
}

export const bothMarked = (cues: SpokenCue[]) =>
  cues.some((c) => c.who === 'self') && cues.some((c) => c.who === 'other');

// Voices usually change a few times, so a mark carries on until the next change.
export function switchSpeaker(cues: SpokenCue[], index: number, singleLine = false): SpokenCue[] {
  const current = cues[index]?.who;
  if (!current) return cues;
  let stop = index + 1;
  while (!singleLine && stop < cues.length && cues[stop].who === current) stop++;
  const who: Speaker = current === 'self' ? 'other' : 'self';
  return cues.map((c, i) => (i >= index && i < stop ? { ...c, who } : c));
}

// Only suggest a timestamp for an unchanged sequence of timed words.
// Imported captions and saved phrases have no word-level timing.
export function wordTime(cue: Cue, offset: number, words: Cue[]) {
  const inside = words.filter((word) => word.start >= cue.start && word.start < cue.end);
  if (inside.map((word) => word.text).join(' ') !== cue.text) return;
  let from = 0;
  for (const word of inside) {
    if (from === offset && word.start > cue.start) return word.start;
    from += word.text.length + 1;
  }
}

export function splitCue(cue: SpokenCue, offset: number, time: number): [SpokenCue, SpokenCue] | undefined {
  const first = cue.text.slice(0, offset).trim();
  const second = cue.text.slice(offset).trim();
  if (
    !first ||
    !second ||
    !/\s/.test(cue.text[offset - 1]) ||
    !Number.isSafeInteger(time) ||
    time <= cue.start ||
    time >= cue.end
  )
    return;
  return [
    { ...cue, end: time, text: first },
    { ...cue, start: time, text: second },
  ];
}

export function transcriptLabel(t: ReportTranscript) {
  const speakers =
    t.speakers === 'one'
      ? 'One speaker selected by reviewer.'
      : bothMarked(t.cues)
        ? 'The reviewer marked who said each line.'
        : t.speakers === 'several'
          ? 'Multiple speakers selected by reviewer. Voices are unassigned.'
          : 'Speaker count unknown.';
  if (t.automatic)
    return 'Automatic English transcript. Check the words and timing against the recording before quoting anyone. Voices are unassigned.';
  return (
    (t.cues[0].source === 'Whisper' ? 'Local English transcription.' : 'Imported captions.') +
    ' ' +
    speakers +
    ' Words and timing may contain errors or omissions.'
  );
}

// Keep short phrases together, but break at measured pauses. Whisper often
// timestamps the last word of a phrase up to the onset of the next word.
export function phraseCues(words: Cue[], pauses: TimeIntervalUs[], cuts: number[]): Cue[] {
  const result: Cue[] = [];
  const boundaries = [...pauses, ...cuts.map((t) => ({ start_us: t, end_us: t }))].sort(
    (a, b) => a.start_us - b.start_us,
  );
  let index = 0;
  for (const word of words) {
    const prev = result.at(-1);
    let start = word.start;
    let split = false;
    while (index < boundaries.length) {
      const b = boundaries[index];
      if (start < (b.start_us + b.end_us) / 2) break;
      split = true;
      if (prev && prev.start < b.start_us) prev.end = Math.min(prev.end, b.start_us);
      if (word.end > b.end_us) start = Math.max(start, b.end_us);
      index++;
    }
    if (
      prev &&
      start - prev.start >= 1100000 &&
      /^(and|but|because|although|while|so|however)$/i.test(word.text)
    )
      split = true;
    if (
      prev &&
      !split &&
      !/[.!?]$/.test(prev.text) &&
      start - prev.end < 500000 &&
      start - prev.start < 4e6 &&
      prev.text.length < 76 &&
      !(/[,;]$/.test(prev.text) && prev.text.length >= 24)
    ) {
      prev.text += ' ' + word.text;
      prev.end = Math.max(prev.end, word.end);
    } else result.push({ ...word, start });
  }
  // Combine very short tails produced by the line-length limit.
  for (let i = result.length - 1; i > 0; i--) {
    const a = result[i - 1],
      b = result[i];
    if (
      b.text.split(/\s+/).length <= 3 &&
      b.start === a.end &&
      !/[.!?]$/.test(a.text) &&
      b.end - a.start < 6e6 &&
      !cuts.includes(b.start)
    ) {
      a.text += ' ' + b.text;
      a.end = b.end;
      result.splice(i, 1);
    }
  }
  return result;
}

// A caption that spans a gap does not tell us which words fell on which side.
// Never borrow dialogue from another shot or across a long stretch of missing text.
export function passage(cues: Cue[], interval: TimeIntervalUs, cuts: number[], pause = false) {
  const { start_us: start, end_us: end } = interval;
  const sameShot = (c: Cue) =>
    !cuts.some((cut) => cut > Math.min(c.start, start) && cut < Math.max(c.end, end));
  let lo = 0,
    hi = cues.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (cues[mid].start < start - 12e6) lo = mid + 1;
    else hi = mid;
  }
  const nearby: Cue[] = [];
  for (let i = lo; i < cues.length && cues[i].start <= end + 2e6; i++) {
    const c = cues[i];
    if (c.end >= start - 2e6 && c.end - c.start <= 12e6 && sameShot(c)) nearby.push(c);
  }
  const overlap = nearby.filter((c) => c.end > start && c.start < end);
  const left = nearby.filter((c) => c.end <= start).at(-1);
  const right = nearby.find((c) => c.start >= end);
  if (
    pause &&
    !overlap.length &&
    left &&
    right &&
    start - left.end <= 1.25e6 &&
    right.start - end <= 1.25e6
  ) {
    return { before: left.text, after: right.text, text: '“' + left.text + '”  /  “' + right.text + '”' };
  }
  if (!overlap.length) return;
  const lines = [...overlap];
  if (!pause && left && !/[.!?]$/.test(left.text) && lines[0].start - left.end < 350000) lines.unshift(left);
  if (!pause && right && !/[.!?]$/.test(lines.at(-1)!.text) && right.start - lines.at(-1)!.end < 350000)
    lines.push(right);
  return { text: lines.map((c) => '“' + c.text + '”').join(' ') };
}
