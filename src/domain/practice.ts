import type { SoundBin } from './voice';
import type { Asset, Observation, WorkspaceState } from './schema';
import { isReportedDetection } from './measurementPolicy';
import { movement } from './reading';

export const second = 1_000_000;
export const goals = [
  'Give people time to answer',
  'Check my understanding',
  'Clarify next steps',
  'Practice my delivery',
] as const;
export const prompts = {
  Pause: 'Who spoke next? Replay to confirm the handoff.',
  Question: 'Which part of the timeline needs more work?',
  Label: 'It sounds like timing is the main concern. Is that right?',
  Mirror: 'Which words could you repeat to invite more detail?',
  Offer: 'Which of these terms matters most to you?',
  Summary: 'What did I miss in that summary?',
  Reply: 'What would make this work for you?',
  'Next step': 'Who will take the next step, and by when?',
};
export type Kind = keyof typeof prompts;
export const roles = { self: 'Me', other: 'Other person', both: 'Both', unknown: 'Unsure' };
export type Role = keyof typeof roles;
export const emptySheet = {
  goal: String(goals[0]),
  target: 4,
  alias: '',
  role: '',
  ideal: '',
  outcome: '',
  floor: '',
  assumptions: '',
  status: 'Open',
  summary: '',
  concerns: '',
  labels: '',
  questions: '',
  pin: '',
  delivery: '',
};
export type Sheet = typeof emptySheet;
export type Cue = { start: number; end: number; text: string; source: 'WebVTT' | 'Whisper' };
export const blankTurn = {
  kind: 'Question' as Kind,
  speaker: 'self' as Role,
  next: 'unknown' as Role,
  quote: '',
  confirmed: false,
  track: '',
  trackRole: 'other' as Role,
  run: '',
  start: 0,
  end: 0,
  id: '',
  owner: '',
  action: '',
  due: '',
  resolved: false,
  dismissed: false,
  pin: '',
  response: 'Open',
  draft: null as Cue | null,
};
export type Turn = typeof blankTurn & { live?: import('./practiceLive').LiveMark };
export type AudioData = {
  id: string;
  mix: SoundBin[];
  pair?: [SoundBin[], SoundBin[]];
  source: string;
  through: number;
  complete: boolean;
  me?: 0 | 1;
  stableGain?: boolean;
};
export type Gap = {
  status: 'measured' | 'brief' | 'unavailable';
  message: string;
  start?: number;
  end?: number;
  duration?: number;
  candidate?: Role;
};
export type Moment = {
  turn: Turn;
  gap: Gap;
  advice: string;
  delivery: string[];
  motion: { id: string; text: string; at: number }[];
  target: number;
};
export type Edition = {
  number: number;
  created: string;
  run: string;
  audioId: string;
  sourceRevision: number;
  moments: Moment[];
  share: string[];
  includeMoments?: string[];
  rules: 1;
};
export type Practice = {
  version: 1;
  id: string;
  assetId: string;
  hash: string;
  duration: number;
  revision: number;
  sheet: Sheet;
  turns: Turn[];
  cues: Cue[];
  audio?: AudioData;
  reference?: string;
  versions: Edition[];
};
export function newPractice(asset: Asset, sheet: Sheet): Practice {
  return {
    version: 1,
    id: crypto.randomUUID(),
    assetId: asset.asset_id,
    hash: asset.content_hash,
    duration: asset.media_properties.duration_us,
    revision: 1,
    sheet,
    turns: [],
    versions: [],
    cues: [],
  };
}
export function isSheet(data: unknown): data is Sheet {
  if (!data || typeof data !== 'object') return false;
  const sheet = data as Sheet;
  return (
    Object.entries(emptySheet).every(([key, value]) => {
      const field = sheet[key as keyof Sheet];
      return typeof value === 'string'
        ? typeof field === 'string' && field.length <= 4000
        : typeof field === 'number' && Number.isFinite(field) && field >= 0 && field <= 30;
    }) && goals.some((goal) => goal === sheet.goal)
  );
}
export function validatePractice(p: Practice, asset: Asset) {
  const bounded = (v: number) => Number.isSafeInteger(v) && v >= 0 && v <= p.duration;
  const span = (x: { start: number; end: number }) => bounded(x.start) && bounded(x.end) && x.end >= x.start;
  const text = (v: unknown) => typeof v === 'string' && v.length <= 4000;
  const validTurn = (t: Turn) =>
    span(t) &&
    !!t.id &&
    Object.hasOwn(roles, t.speaker) &&
    Object.hasOwn(roles, t.next) &&
    Object.hasOwn(prompts, t.kind) &&
    Object.entries(blankTurn).every(
      ([key, value]) => typeof value !== 'string' || text(t[key as keyof Turn]),
    ) &&
    (!t.draft || span(t.draft));
  if (
    p.version !== 1 ||
    asset.content_hash !== p.hash ||
    p.assetId !== asset.asset_id ||
    asset.media_properties.duration_us !== p.duration ||
    !Number.isInteger(p.revision) ||
    p.revision < 1 ||
    !isSheet(p.sheet) ||
    p.cues.length > 5000 ||
    !p.cues.every((c) => span(c) && c.end > c.start && text(c.text)) ||
    !p.turns.every(validTurn) ||
    new Set(p.turns.map((t) => t.id)).size !== p.turns.length ||
    !p.versions.every((v) => v.rules === 1 && v.moments.every((m) => validTurn(m.turn))) ||
    (p.audio &&
      (!bounded(p.audio.through) ||
        [p.audio.mix, ...(p.audio.pair ?? [])].some((bins) =>
          bins.some(
            (b, i) =>
              !bounded(b.start_us) ||
              !bounded(b.end_us) ||
              b.end_us - b.start_us !== 100000 ||
              (i && bins[i - 1].end_us > b.start_us),
          ),
        )))
  ) {
    throw Error('Practice data is incomplete or belongs to another recording.');
  }
}
export function parseCaptions(raw: string, offset: number, duration: number): Cue[] {
  const sections = raw
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .trim()
    .split(/\n[ \t]*\n+/);
  if (!/^WEBVTT(?:[ \t\n]|$)/.test(sections.shift() ?? '') || !Number.isFinite(offset))
    throw Error('Choose a WebVTT file and enter a valid time offset.');
  const time = (token: string) => {
    const match = /^(?:(\d{2,}):)?([0-5]\d):([0-5]\d)\.(\d{3})$/.exec(token);
    if (!match) throw Error('Check the caption timestamps.');
    return Math.round(
      ((Number(match[1] ?? 0) * 60 + Number(match[2])) * 60 +
        Number(match[3]) +
        Number(match[4]) / 1000 +
        offset) *
        second,
    );
  };
  const cues: Cue[] = [];
  for (const s of sections) {
    if (/^(NOTE|STYLE|REGION)(\s|$)/.test(s)) continue;
    const lines = s.split('\n');
    if (!lines[0].includes('-->')) lines.shift();
    const m = /^(\S+)\s+-->\s+(\S+)/.exec(lines.shift() ?? '');
    if (!m) throw Error('Check the timing line of each caption.');
    const start = time(m[1]),
      end = time(m[2]),
      text = lines
        .join(' ')
        .replace(/<[^>]*>/g, '')
        .trim();
    if (
      start < 0 ||
      end > duration ||
      end <= start ||
      !text ||
      text.length > 4000 ||
      start < (cues.at(-1)?.start ?? 0)
    )
      throw Error('Captions must be in time order and inside this recording. Check the offset.');
    cues.push({ start, end, text, source: 'WebVTT' });
  }
  if (!cues.length || cues.length > 5000) throw Error('Choose a file with 1 to 5,000 captions.');
  return cues;
}
function unmeasured(message: string): Gap {
  return { status: 'unavailable', message };
}
export function nextGap(mark: number, audio?: AudioData, cuts: number[] = []): Gap {
  if (!audio?.mix.length) return unmeasured('No audio measurements. Mark the next speaker after listening.');
  const bins = audio.mix;
  let lo = 0,
    hi = bins.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (bins[mid].end_us < mark - 200000) lo = mid + 1;
    else hi = mid;
  }
  const ends: number[] = [];
  for (let i = lo; i < bins.length && bins[i].end_us <= mark + 200000; i++)
    if (bins[i].speech && !bins[i + 1]?.speech) ends.push(i);
  if (ends.length !== 1) return unmeasured('Move the end marker closer to a clear speech boundary.');
  const i = ends[0],
    start = bins[i].end_us;
  if (cuts.some((c) => c >= Math.min(start, mark) && c <= Math.max(start, mark)))
    return unmeasured('Audio is missing or cut here. Replay the exchange.');
  let last = start;
  for (let j = i + 1; j < bins.length; j++) {
    const b = bins[j];
    if (b.start_us !== last || cuts.some((t) => t >= Math.min(mark, start) && t <= b.start_us))
      return unmeasured('Audio is missing or cut here. Replay the exchange.');
    if (b.speech) {
      const end = b.start_us,
        duration = (end - start) / second;
      const candidate =
        audio.pair && audio.me !== undefined ? firstVoice(audio.pair, audio.me, end) : undefined;
      return {
        start,
        end,
        duration,
        candidate,
        status: duration >= 0.5 ? 'measured' : 'brief',
        message:
          duration >= 0.5
            ? `Kinesis detected speech again about ${duration.toFixed(1)} seconds later.`
            : 'Speech resumed in under half a second.',
      };
    }
    last = b.end_us;
  }
  return unmeasured(
    audio.complete
      ? 'No following speech was measured.'
      : 'Finish measuring the recording to check this gap.',
  );
}
function firstVoice(pair: [SoundBin[], SoundBin[]], me: 0 | 1, time: number): Role | undefined {
  const heard = pair.map((bins) => bins.find((b) => b.start_us === time)?.speech);
  if (heard.includes(undefined) || !heard.some(Boolean)) return;
  return heard.every(Boolean) ? 'both' : heard[me] ? 'self' : 'other';
}
export function channelStats(pair: [SoundBin[], SoundBin[]], duration: number) {
  const counts = { first: 0, second: 0, both: 0, quiet: 0, unknown: duration };
  const right = new Map(pair[1].map((b) => [b.start_us, b]));
  let identical = 0,
    voiced = 0;
  for (const a of pair[0]) {
    const b = right.get(a.start_us);
    if (!b || a.end_us !== b.end_us) continue;
    const span = a.end_us - a.start_us;
    counts.unknown -= span;
    counts[a.speech ? (b.speech ? 'both' : 'first') : b.speech ? 'second' : 'quiet'] += span;
    if (a.speech || b.speech) {
      voiced++;
      if (a.db === b.db && a.speech === b.speech) identical++;
    }
  }
  return {
    ...counts,
    unreliable:
      voiced < 5 ||
      identical / voiced > 0.85 ||
      counts.both > 0.8 * (counts.first + counts.second + counts.both) ||
      Math.min(counts.first, counts.second) < 300000,
  };
}
export function suggestion(turn: Turn, gap: Gap, target: number) {
  if (turn.speaker === 'self' && ['Label', 'Mirror', 'Question'].includes(turn.kind)) {
    if (turn.next === 'other') return 'They replied. What did you learn from the answer?';
    if (turn.next === 'both')
      return 'You marked overlapping voices. Replay the handoff before drawing a conclusion.';
    if (gap.duration !== undefined && gap.duration >= 10)
      return 'Check for a mute, an edit or a break in the conversation before comparing this delay.';
    if (turn.next === 'self' && target && gap.status === 'measured' && gap.duration !== undefined) {
      const diff = target - gap.duration;
      return diff > 0
        ? `You resumed about ${diff.toFixed(1)} seconds before your practice target. Try asking once and waiting.`
        : 'You left at least as much time as you planned. How did the pause feel?';
    }
    if (turn.next === 'unknown') return 'Listen for who spoke next. Did they have time to answer?';
  }
  return turn.pin || prompts[turn.kind];
}
function pace(t: Turn) {
  const words = t.quote.trim().match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu)?.length ?? 0;
  const seconds = (t.end - t.start) / second;
  return t.speaker === 'self' && t.confirmed && words >= 3 && seconds >= 2
    ? { words, seconds, wpm: Math.round((words * 60) / seconds) }
    : null;
}
export function delivery(t: Turn, p: Practice, audio?: AudioData) {
  const rate = pace(t);
  if (!rate) return [];
  const lines = [
    `${rate.words} words in ${rate.seconds.toFixed(1)} seconds, about ${rate.wpm} words per minute including pauses.`,
  ];
  const reference = p.turns.find(
    (r) => r.id === p.reference && !r.dismissed && r.id !== t.id && r.kind === t.kind,
  );
  const base = reference && pace(reference);
  if (base) lines.push(`Your reference was ${base.wpm} words per minute.`);
  if (!audio?.pair || audio.me === undefined) return lines;
  // Compare level only within one isolated input when the user confirmed unchanged gain.
  if (reference && base && audio.stableGain) {
    const level = (turn: Turn) => {
      const bins = audio.pair![audio.me!].filter((b) => b.start_us >= turn.start && b.end_us <= turn.end);
      if (
        bins.length < 10 ||
        bins.some((b) => b.db >= -1) ||
        bins.length * 1e5 < turn.end - turn.start - 2e5 ||
        audio.pair![1 - audio.me!].some((b) => b.speech && b.start_us >= turn.start && b.end_us <= turn.end)
      )
        return;
      const levels = bins
        .filter((b) => b.speech)
        .map((b) => b.db)
        .sort((a, b) => a - b);
      if (levels.length >= 10) return levels[Math.floor(levels.length / 2)];
    };
    const here = level(t),
      prior = level(reference);
    if (here !== undefined && prior !== undefined)
      lines.push(
        here === prior
          ? 'The median speech level matched your reference.'
          : 'The median speech level was ' +
              Math.abs(here - prior) +
              ' dB ' +
              (here > prior ? 'higher' : 'lower') +
              ' than your reference.',
      );
  }

  const me = audio.pair[audio.me].filter((b) => b.start_us >= t.end - 800000 && b.end_us <= t.end);
  const other = audio.pair[1 - audio.me].filter((b) => b.start_us >= t.end - 800000 && b.end_us <= t.end);
  const voiced = me.filter((b) => b.pitch_hz && b.speech);
  if (
    me.length === 8 &&
    other.length === 8 &&
    !other.some((b) => b.speech) &&
    voiced.length >= 5 &&
    voiced.at(-1)!.end_us >= t.end - 200000 &&
    me.every((b) => b.db < -1)
  ) {
    const hz = voiced.map((b) => b.pitch_hz!);
    if (Math.max(...hz) / Math.min(...hz) < 1.85) {
      const x = voiced.map((b) => (b.start_us - t.end) / second),
        avg = x.reduce((a, b) => a + b) / x.length;
      const slope =
        hz.reduce((s, h, i) => s + (x[i] - avg) * 12 * Math.log2(h / hz[0]), 0) /
        x.reduce((s, v) => s + (v - avg) ** 2, 0);
      lines.push(
        `Estimated pitch change near the end of this turn was ${slope.toFixed(1)} semitones per second.`,
      );
    }
  }
  return lines;
}
export function confirmedMotion(t: Turn, events: Observation[], asset: Asset, cuts: number[]) {
  if (
    !t.track ||
    !['self', 'other'].includes(t.trackRole) ||
    t.run !== asset.current_analysis_run_id ||
    cuts.some((c) => c > t.start && c < t.end)
  )
    return [];
  return events
    .filter(
      (o) =>
        o.asset_id === asset.asset_id &&
        o.analysis_run_id === t.run &&
        o.track_id === t.track &&
        isReportedDetection(o) &&
        o.interval.start_us >= t.start &&
        o.interval.end_us <= t.end &&
        o.reason_codes.every((reason) => reason === 'uncalibrated_raw_output') &&
        o.evidence_refs.some(
          (e) =>
            e.asset_id === asset.asset_id &&
            e.timestamp_provenance === 'decoded_pts' &&
            e.source_hash === asset.content_hash &&
            e.analysis_run_id === t.run &&
            e.frame_timestamps_us.length > 0,
        ),
    )
    .map((o) => ({ id: o.observation_id, text: movement(o), at: o.interval.start_us }));
}
export function readMoments(p: Practice, asset: Asset, state: WorkspaceState, audio?: AudioData): Moment[] {
  const eligibleTracks = state.tracks.filter(
    (t) =>
      t.asset_id === asset.asset_id &&
      t.analysis_run_id === asset.current_analysis_run_id &&
      ['continuous', 'reset_at_cut'].includes(t.association_status),
  );
  const cuts = [
    ...(asset.manual_cut_timestamps_us ?? []),
    ...state.shots
      .filter((s) => s.asset_id === asset.asset_id && s.analysis_run_id === asset.current_analysis_run_id)
      .map((s) => s.interval.start_us)
      .filter(Boolean),
  ];
  return p.turns
    .slice()
    .sort((a, b) => a.start - b.start)
    .map((turn) => {
      const gap =
        turn.live && !turn.live.checked
          ? unmeasured('Check the approximate timer position against the original before comparing pauses.')
          : nextGap(turn.end, audio, cuts);
      return {
        turn,
        gap,
        advice: suggestion(turn, gap, p.sheet.target),
        target: p.sheet.target,
        delivery: delivery(turn, p, audio),
        motion: eligibleTracks.some(
          (t) =>
            t.track_id === turn.track && t.interval.start_us <= turn.start && t.interval.end_us >= turn.end,
        )
          ? confirmedMotion(turn, state.observations, asset, cuts)
          : [],
      };
    });
}
export function freezeReview(p: Practice, asset: Asset, moments: Moment[], audio?: AudioData): Edition {
  return {
    number: (p.versions.at(-1)?.number ?? 0) + 1,
    created: new Date().toISOString(),
    run: asset.current_analysis_run_id ?? '',
    audioId: audio?.id ?? '',
    rules: 1,
    sourceRevision: p.revision,
    moments: structuredClone(moments.filter((m) => !m.turn.dismissed)),
    share: [],
  };
}
export function followUps(moments: Moment[], picked: string[]) {
  return moments
    .filter(({ turn: t }) => !t.dismissed && t.action.trim() && picked.includes(t.id))
    .map(({ turn: t }) => ({ at: t.start, action: t.action, owner: t.owner, due: t.due }));
}

// Explicit projection for sharing. Omit plan fields, quotations, drafts and free-text prompts.
export function shareableMoments(moments: Moment[], ids: string[]) {
  return moments
    .filter((m) => !m.turn.dismissed && ids.includes(m.turn.id))
    .map(({ turn: t, gap, delivery, motion }) => {
      const text = [roles[t.speaker] + ' · ' + t.kind];
      if (gap.status === 'measured' || gap.status === 'brief') text.push(gap.message);
      if (t.next !== 'unknown') text.push('Next voice marked by reviewer · ' + roles[t.next] + '.');
      if (t.response !== 'Open' && t.kind === 'Summary')
        text.push('Reviewer marked summary as ' + t.response.toLowerCase() + '.');
      text.push(...delivery);
      if (motion.length)
        text.push(
          'Estimated movement for ' +
            roles[t.trackRole].toLowerCase() +
            ' · ' +
            motion.map((m) => m.text).join(' '),
        );
      return { at: t.start, end: t.end, text: text.join(' ') };
    });
}
