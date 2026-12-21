import { wordFindings } from './wordFindings';
import { passage, transcriptLabel, type ReportTranscript } from './reportTranscript';
import { readConversation, type Conversation } from './conversationMoves';
import type { Asset, Observation } from './schema';
import type { VoiceSummary } from './voice';
import { formatTimecodeUs } from './timecode';
import type { PersonRead } from './read';

type PracticeSkill = 'pause' | 'follow' | 'question' | 'return' | 'room' | 'context';
type Interval = { start_us: number; end_us: number };
export type Lesson = {
  skill: PracticeSkill;
  subject?: string;
  passage?: string;
  frameUs?: number;
  who?: string;
  title: string;
  what: string;
  listen: string;
  tryNext: string;
  range: Interval;
};
export interface Coaching {
  assetId: string;
  filename: string;
  runId: string;
  opening: string;
  /** How each visible person came across against their own normal. */
  reads?: PersonRead[];
  /** Present only when the reviewer has marked both voices in the transcript. */
  conversation?: Conversation;
  lessons: Lesson[];
  pauses: Interval[];
  timingNote?: string;
  transcript?: ReportTranscript;
  transcriptLabel?: string;
  pauseWords?: Record<number, string>;
}
export function reportHeading(c: Coaching) {
  if (c.lessons.some((l) => l.tryNext) || c.conversation?.openings.length) return 'Coaching report';
  return c.transcript ? 'Transcript and measurements' : 'Measurements only';
}
export const midpoint = (range: Interval) => Math.floor((range.start_us + range.end_us) / 2);

export function frameTargets(report: Coaching) {
  const exchanges =
    report.conversation?.openings.map(({ range }) => ({ range, frameUs: midpoint(range) })) ?? [];
  const moments = report.reads?.flatMap((r) => r.moments) ?? [];
  return [...moments, ...report.lessons, ...exchanges];
}

const seconds = (us: number) => (us / 1e6).toFixed(1);
function duration(us: number) {
  if (us < 50000) return 'less than 0.1 seconds';
  if (us < 60e6) return seconds(us) === '1.0' ? 'one second' : seconds(us) + ' seconds';
  const minutes = Math.floor(us / 60e6);
  const rest = us % 60e6;
  return (
    minutes + (minutes === 1 ? ' minute' : ' minutes') + (rest >= 1e5 ? ' ' + seconds(rest) + ' seconds' : '')
  );
}
export const atTime = (us: number) =>
  formatTimecodeUs(us)
    .replace(/^00:/, '')
    .replace(/(\.\d[1-9]?)0+$/, '$1');
export const pauseText = (gap: Interval) =>
  atTime(gap.start_us) + ' – ' + atTime(gap.end_us) + ' · ' + seconds(gap.end_us - gap.start_us) + ' s';

// Only use words already explicitly attributed in the selected report. Never interpret a draft as a quote.
export function questionLesson(
  words: string,
): Pick<Lesson, 'skill' | 'title' | 'listen' | 'tryNext'> | undefined {
  const text = words.trim();
  if (!text.endsWith('?')) return;
  if ((text.match(/\?/g) ?? []).length > 1)
    return {
      skill: 'question',
      title: 'Give each question room',
      listen: 'This passage contains several questions. Which one did the reply actually address?',
      tryNext: 'Ask the one question that matters most. Hold the second one until you hear the answer.',
    };
  if (/^(can|could|will|would|do|did|does|is|are|have|has)\b/i.test(text))
    return {
      skill: 'question',
      title: 'Make room for more than yes or no',
      listen:
        'This question can be answered in one word. That works for confirmation. Listen for what you learned about their reasons.',
      tryNext: 'If you still need detail, ask, “What would have to happen for that to work?”',
    };
  if (/^(what|how)\b/i.test(text))
    return {
      skill: 'follow',
      title: 'Follow the answer',
      listen:
        'This question invites an explanation. Did the next sentence add a constraint, a deadline or a priority?',
      tryNext:
        'Pick one important phrase from their answer. Repeat it as a short question and give them time to expand.',
    };
}

export function draftCoaching(
  source: Asset,
  runId: string,
  voice: VoiceSummary | undefined,
  events: Observation[],
  notes: Observation[],
  describe: (o: Observation) => string,
  boundaries: number[],
  audioOnly = false,
  trackNames?: ReadonlyMap<string, string>,
  trackCount = 0,
): Coaching {
  const sound = voice?.status === 'measured' ? voice : undefined;
  const continuous = (range: Interval) =>
    !boundaries.some((cut) => cut >= range.start_us && cut <= range.end_us);
  const pauses = (sound?.pauses ?? (sound?.longest_pause ? [sound.longest_pause] : [])).filter(continuous);
  // Older snapshots can still demonstrate a particular pause. A missing
  // interval only rules out a wait when we have the whole recording.
  const completeAudio =
    !!sound?.pauses &&
    sound.speech_us > 0 &&
    sound.pauses.length === sound.pause_count &&
    sound.measured_us >= source.media_properties.duration_us &&
    !sound.activity?.includes(null);
  const longest = pauses.reduce<Interval | undefined>(
    (best, g) => (!best || g.end_us - g.start_us > best.end_us - best.start_us ? g : best),
    undefined,
  );
  const transcript = source.report_transcript;
  const conversation = transcript && readConversation(transcript, pauses, boundaries, completeAudio);
  const lessons: Lesson[] = [];
  const pauseWords: Record<number, string> = {};
  if (transcript) {
    for (const gap of pauses) {
      const nearby = passage(transcript.cues, gap, boundaries, true);
      if (nearby?.before && nearby.after) {
        pauseWords[gap.start_us] = transcript.automatic
          ? 'Nearby words · “' + nearby.before + ' ' + nearby.after + '”'
          : nearby.text;
      }
    }
  }
  const changes = [sound?.pitch_change, sound?.level_change].filter((c) => !!c && continuous(c));
  function evidence(range: Interval) {
    const within = (item: Interval) => item.start_us >= range.start_us && item.end_us <= range.end_us;
    const gap = pauses.find(within);
    const change = changes.find((c) => c && within(c));
    const event = events.find((o) => within(o.interval) && o.event_definition_id !== 'body_orientation:v1');
    const facts: string[] = [];
    if (change) {
      const pitch = change.measure === 'pitch';
      facts.push(
        atTime(change.start_us) +
          ' · ' +
          (pitch ? 'Pitch' : 'The recording level') +
          (change.after > change.before ? ' rose' : ' fell') +
          ' from ' +
          change.before +
          ' to ' +
          change.after +
          (pitch ? ' Hz' : ' dB') +
          ' in one second.',
      );
    }
    if (event) {
      const subject = trackCount > 1 ? trackNames?.get(event.track_id) : undefined;
      facts.push(
        atTime(event.interval.start_us) + (subject ? ' · ' + subject : '') + ' · ' + describe(event),
      );
    }
    if (gap) {
      const pair =
        transcript && !transcript.automatic ? passage(transcript.cues, gap, boundaries, true) : undefined;
      const tail = pair?.before?.match(/(?:\S+\s+){0,4}\S+$/)?.[0].replace(/[,.;!?]+$/, '');
      const head = pair?.after
        ?.trim()
        .split(/\s+/)
        .slice(0, 6)
        .join(' ')
        .replace(/(\s+(of|our|the|a|and|to|in|on|for|with|about))+$/i, '')
        .replace(/[,.;!?]+$/, '');
      facts.push(
        atTime(gap.start_us) +
          ' · Kinesis detected no speech for ' +
          duration(gap.end_us - gap.start_us) +
          (tail && head ? ' between “' + tail + '” and “' + head + '.”' : '.'),
      );
    }
    const target = event?.interval ?? gap ?? change ?? range;
    return { what: facts.sort().join('\n'), frameUs: midpoint(target) };
  }
  for (const finding of transcript ? wordFindings(transcript, boundaries, pauses) : []) {
    const { range, title, passage: words, who, listen, tryNext } = finding;
    const split = pauses.find((g) => g.start_us >= range.start_us && g.end_us <= range.end_us);
    const pair =
      split && transcript && !transcript.automatic
        ? passage(transcript.cues, split, boundaries, true)
        : undefined;
    const link =
      (transcript?.speakers === 'one' || who) &&
      pair?.before &&
      pair.after &&
      /\bbecause\b/i.test(pair.before) &&
      /^(?:that['’]s|that is|so|we|I)\b/i.test(pair.after)
        ? 'The speaker gives a reason, pauses, then explains why it matters. '
        : '';
    lessons.push({
      skill: 'follow',
      title,
      range,
      passage: words,
      listen: link + listen,
      tryNext,
      ...evidence(range),
      who: who === 'self' ? 'You' : who === 'other' ? 'Them' : undefined,
    });
  }

  // A reviewer's attributed quotation can stand on its own without automatic captions.
  const statement = notes.find(
    (o) =>
      o.source_category === 'participant_statement' &&
      o.transcript_source &&
      questionLesson(o.transcript_source.verbatim_quote) &&
      continuous(o.interval),
  );
  if (statement && transcript?.speakers !== 'one') {
    const quote = statement.transcript_source!.verbatim_quote;
    lessons.push({
      ...questionLesson(quote)!,
      passage: '“' + quote + '”',
      who: statement.transcript_source!.speaker_label,
      ...evidence(statement.interval),
      range: statement.interval,
    });
  }

  // Measurements without supporting words are replay points, never coaching.
  if (!lessons.length && !conversation) {
    if (longest) {
      const range = longest;
      const excerpt = pauseWords[range.start_us];
      lessons.push({
        skill: 'pause',
        range,
        title: 'A gap in detected speech',
        passage: excerpt,
        what: 'Kinesis detected no speech for ' + duration(range.end_us - range.start_us) + '.',
        listen:
          excerpt && !transcript?.automatic
            ? 'The two lines fall on either side of the gap. The timing cannot explain its cause.'
            : '',
        tryNext: '',
        frameUs: midpoint(range),
      });
    }
    const event = events.find((o) => continuous(o.interval));
    if (!event && !longest && transcript?.cues.length) {
      const cue = transcript.cues.find((c) => continuous({ start_us: c.start, end_us: c.end }));
      if (cue) {
        const range = { start_us: cue.start, end_us: cue.end };
        lessons.push({
          skill: 'context',
          title: 'From the transcript',
          range,
          ...evidence(range),
          passage: '“' + cue.text + '”',
          listen: '',
          tryNext: '',
        });
      }
    }
    if (event)
      lessons.push({
        skill: 'context',
        range: event.interval,
        title: 'Movement in the video',
        subject: trackNames?.get(event.track_id),
        what: describe(event),
        listen: '',
        tryNext: '',
        passage: transcript && passage(transcript.cues, event.interval, boundaries)?.text,
        frameUs: midpoint(event.interval),
      });
  }
  const facts: string[] = [];
  if (transcript) {
    facts.push(transcriptLabel(transcript));
    if (transcript.automatic && !transcript.themes)
      facts.push(
        'Language analysis was unavailable. Check the transcript before relying on the suggestions.',
      );
    else if (!conversation && !lessons.some((l) => l.tryNext))
      facts.push(
        'No clear follow-up stood out in these words. You can replay the recording and check the transcript.',
      );
  } else if (voice?.status === 'missing') facts.push('This recording has no audio track.');
  else if (!sound) facts.push('Speech timing is unavailable for this version.');
  else if (!sound.speech_us) facts.push('Kinesis could not pick out clear speech.');
  else
    facts.push(
      'This version has no transcript. Timing alone cannot tell us what was said or why someone paused.',
    );
  if (audioOnly) facts.push('Only the audio was analyzed.');
  else if (trackCount === 1 && !transcript?.automatic)
    facts.push('Kinesis tracked one person on screen. It cannot match voices to faces.');
  else if (trackCount > 1)
    facts.push('Kinesis followed ' + trackCount + ' tracks. The same person can appear on several tracks.');
  if (lessons.some((l) => l.tryNext) && !transcript?.automatic)
    facts.push('Movement and pauses cannot establish honesty or intent.');
  return {
    assetId: source.asset_id,
    filename: source.filename,
    runId,
    opening: facts.join(' '),
    lessons,
    conversation,
    pauses,
    transcript,
    transcriptLabel: transcript && transcriptLabel(transcript),
    pauseWords,
    timingNote:
      sound && sound.pause_count > pauses.length
        ? 'Only saved gaps away from edits are shown.'
        : sound && boundaries.length
          ? 'Kinesis skips audio changes within half a second of a cut.'
          : undefined,
  };
}
