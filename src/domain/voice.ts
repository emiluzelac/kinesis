/** Source audio only. The mixed soundtrack is never attributed to a face. */
export interface SoundBin {
  start_us: number;
  end_us: number;
  db: number;
  speech: boolean;
  pitch_hz: number | null;
}
export interface VoiceChange {
  start_us: number;
  end_us: number;
  measure: 'pitch' | 'level';
  before: number;
  after: number;
}

/**
 * Pick one replay cue per measure from adjacent halves of a continuous second.
 * Require sustained separation and reject octave-sized pitch jumps. Cutoffs
 * control which moments we show, without assigning a psychological meaning.
 */
export function voiceChange(bins: SoundBin[], measure: VoiceChange['measure'], cuts: number[] = []): VoiceChange | undefined {
  let best: VoiceChange | undefined;
  let strength = 0;
  const center = (window: SoundBin[]) => {
    const values = window
      .map((b) => (measure === 'pitch' ? b.pitch_hz : b.db))
      .filter((v): v is number => v !== null)
      .sort((a, b) => a - b);
    if (values.length < 4) return null;
    return { value: values[Math.floor(values.length / 2)], low: values[1], high: values[values.length - 2] };
  };
  let consecutive = 0;
  for (let i = 0; i < bins.length; i++) {
    const b = bins[i];
    if (!b.speech || b.end_us - b.start_us !== 100000) {
      consecutive = 0;
      continue;
    }
    if (bins[i - 1]?.end_us !== b.start_us) consecutive = 0;
    if (++consecutive < 10) continue;
    if (nearEdit(bins[i-9].start_us, b.end_us, cuts)) continue;
    const a = center(bins.slice(i - 9, i - 4)),
      z = center(bins.slice(i - 4, i + 1));
    if (!a || !z || (a.low <= z.high && z.low <= a.high)) continue;
    const delta = measure === 'pitch' ? Math.abs(Math.log2(z.value / a.value)) : Math.abs(z.value - a.value);
    if (delta <= strength || (measure === 'pitch' ? delta < Math.log2(1.2) || delta >= 0.8 : delta < 6))
      continue;
    best = { start_us: bins[i - 9].start_us, end_us: b.end_us, measure, before: a.value, after: z.value };
    strength = delta;
  }
  return best;
}
export interface VoiceSummary {
  method: 'webrtc-16k-v1';
  status: 'measured' | 'missing' | 'unavailable';
  measured_us: number;
  speech_us: number;
  pause_count: number;
  /** Older revisions retained just the longest interval. */
  pauses?: { start_us: number; end_us: number }[];
  longest_pause: { start_us: number; end_us: number } | null;
  median_pitch_hz: number | null;
  speech_level_db: number | null;
  /** Relative speech occupancy across the video. null means no audio samples. */
  activity?: (number | null)[];
  pitch_change?: VoiceChange;
  level_change?: VoiceChange;
}
export interface Soundtrack {
  summary: VoiceSummary;
  bins: SoundBin[];
}

// Guard both sides of a cut by one comparison half-window. A short burst of
// room sound or a fade at the boundary can otherwise look like a delivery change.
function nearEdit(start: number, end: number, cuts: number[]) {
  return cuts.some(at => at > 0 && at >= start - 500_000 && at <= end + 500_000);
}

/** Apply current presentation rules to historical measurements without editing snapshots. */
export function reviewVoice(voice: VoiceSummary, cuts: number[]): VoiceSummary {
  if (!cuts.length) return voice;
  const pauses = (voice.pauses ?? (voice.longest_pause ? [voice.longest_pause] : []))
    .filter(gap => !nearEdit(gap.start_us, gap.end_us, cuts));
  const longest_pause = pauses.reduce<VoiceSummary['longest_pause']>((best, gap) =>
    !best || gap.end_us - gap.start_us > best.end_us - best.start_us ? gap : best, null);
  const filtered = { ...voice, pauses, longest_pause, pause_count: pauses.length };
  for (const key of ['level_change','pitch_change'] as const) {
    const cue = filtered[key];
    if (cue && nearEdit(cue.start_us, cue.end_us, cuts)) delete filtered[key];
  }
  return filtered;
}

/** Gaps of at least half a second between likely speech. A decoder gap cannot establish a pause. */
export function pauseIntervals(bins: SoundBin[], cuts: number[] = []): { start_us: number; end_us: number }[] {
  const pauses: { start_us: number; end_us: number }[] = [];
  let afterVoice: number | null = null,
    end = 0;
  for (const bin of bins) {
    if (bin.start_us !== end) afterVoice = null;
    end = bin.end_us;
    if (!bin.speech) continue;
    if (afterVoice !== null && bin.start_us - afterVoice >= 500_000 && !nearEdit(afterVoice, bin.start_us, cuts))
      pauses.push({ start_us: afterVoice, end_us: bin.start_us });
    afterVoice = end;
  }
  return pauses;
}

export function summarizeVoice(
  bins: SoundBin[],
  status: VoiceSummary['status'] = 'measured',
  durationUs = bins.at(-1)?.end_us ?? 0,
  cuts: number[] = [],
): VoiceSummary {
  const result: VoiceSummary = {
    method: 'webrtc-16k-v1',
    status,
    measured_us: 0,
    speech_us: 0,
    pause_count: 0,
    longest_pause: null,
    median_pitch_hz: null,
    speech_level_db: null,
  };
  const pitches: number[] = [],
    levels: number[] = [];
  result.pauses = pauseIntervals(bins, cuts);
  for (const pause of result.pauses) {
    result.pause_count++;
    const longest = result.longest_pause;
    if (!longest || pause.end_us - pause.start_us > longest.end_us - longest.start_us)
      result.longest_pause = pause;
  }
  for (const bin of bins) {
    result.measured_us += bin.end_us - bin.start_us;
    if (!bin.speech) continue;
    result.speech_us += bin.end_us - bin.start_us;
    if (bin.pitch_hz !== null) pitches.push(bin.pitch_hz);
    levels.push(bin.db);
  }
  const median = (values: number[]) =>
    values.length >= 3 ? values.sort((a, b) => a - b)[Math.floor(values.length / 2)] : null;
  const pitch = voiceChange(bins, 'pitch', cuts),
    level = voiceChange(bins, 'level', cuts);
  if (pitch) result.pitch_change = pitch;
  if (level) result.level_change = level;
  result.median_pitch_hz = median(pitches);
  result.speech_level_db = median(levels);
  if (durationUs && bins.length) {
    const n = Math.min(80, Math.ceil(durationUs / 100000));
    const speech = new Array<number>(n).fill(0),
      measured = new Array<number>(n).fill(0);
    for (const b of bins) {
      const i = Math.min(n - 1, Math.floor(((b.start_us + b.end_us) / 2 / durationUs) * n));
      measured[i]++;
      if (b.speech) speech[i]++;
    }
    result.activity = measured.map((m, i) => (m ? Math.round((100 * speech[i]) / m) : null));
  }
  return result;
}

/** Normalized autocorrelation on 40 ms of 16 kHz PCM. Suppress weak or ambiguous periodicity. */
export function estimatePitch(pcm: Float32Array): number | null {
  if (pcm.length < 640) return null;
  const mean = pcm.reduce((a, b) => a + b, 0) / pcm.length;
  const scores = new Float32Array(231);
  let peak = 0;
  for (let lag = 35; lag < scores.length; lag++) {
    let sum = 0,
      left = 0,
      right = 0;
    for (let i = lag; i < pcm.length; i += 2) {
      const a = pcm[i] - mean,
        b = pcm[i - lag] - mean;
      sum += a * b;
      left += a * a;
      right += b * b;
    }
    scores[lag] = sum / Math.sqrt(left * right + 1e-12);
    peak = Math.max(peak, scores[lag]);
  }
  for (let i = 36; i < 230; i++) {
    if (scores[i] >= Math.max(0.68, 0.92 * peak) && scores[i] >= scores[i - 1] && scores[i] > scores[i + 1])
      return Math.round(16000 / i);
  }
  return null;
}

export function soundAt(bins: SoundBin[], timeUs: number) {
  let lo = 0,
    hi = bins.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (bins[mid].start_us <= timeUs) lo = mid + 1;
    else hi = mid;
  }
  return lo && timeUs < bins[lo - 1].end_us ? bins[lo - 1] : null;
}

// A temporal intersection on the shared media clock, never a claim of speaker identity.
export function speechOverlap(bins: SoundBin[], start: number, end: number): number {
  let lo = 0,
    hi = bins.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (bins[mid].end_us <= start) lo = mid + 1;
    else hi = mid;
  }
  let overlap = 0;
  for (let i = lo; i < bins.length && bins[i].start_us < end; i++) {
    const bin = bins[i];
    if (bin.speech) overlap += Math.min(end, bin.end_us) - Math.max(start, bin.start_us);
  }
  return overlap;
}
