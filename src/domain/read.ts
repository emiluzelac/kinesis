import { GROUP, type Channel, type DeliveryCue, type DeliveryMoment, type DeliveryRead, type Group } from './delivery';

/**
 * Turns measured shifts from a person's own normal into a plain reading:
 * what most likely changed, what we saw, what else it could be, how sure we
 * are and what to say to test it. A read is a likelihood. It never states
 * that someone lied or told the truth.
 */
export type Confidence = 'Low' | 'Moderate' | 'Strong';
export type Fit = 'supports' | 'shift';
type Family = 'tense' | 'thinking' | 'engaged' | 'emphasis' | 'withdrawn' | 'forceful' | 'surprised' | 'unclear';
/**
 * The broad direction of a change. Checked against independently marked clips,
 * the direction is right about three times in four and the exact kind about
 * one time in three, so the direction leads and the kind is offered as likely.
 */
export type Way = 'held' | 'lifted' | 'other';
export const WAYS: Record<Way, { title: string; meaning: string }> = {
  held: {
    title: 'Held back',
    meaning: 'Their delivery tightened or dropped below their normal here. The direction is the more dependable part of the read. What kind of holding back it was is our best guess.',
  },
  lifted: {
    title: 'Lifted',
    meaning: 'Their delivery rose above their normal here, with more voice, more face or more movement. The direction is the more dependable part of the read. What was behind it is our best guess.',
  },
  other: { title: 'Other changes', meaning: 'Their delivery changed here without clearly tightening or lifting.' },
};
const WAY: Record<Family, Way> = {
  tense: 'held', withdrawn: 'held', thinking: 'held',
  engaged: 'lifted', emphasis: 'lifted', forceful: 'lifted',
  surprised: 'other', unclear: 'other',
};

export interface ReadMoment {
  range: { start_us: number; end_us: number };
  frameUs: number;
  family: Family;
  way: Way;
  /** The likely kind of change, such as "Tension". */
  title: string;
  /** Direction first, then the likely kind: "Held back, most likely tension". */
  label: string;
  /** The likeliest explanation in one sentence. */
  likely: string;
  /** What was measured, in plain words. */
  saw: string[];
  /** The other explanation worth ruling out. */
  alternative: string;
  confidence: Confidence;
  /** Why the confidence is what it is. */
  basis: string;
  /** Whether the delivery backs the words or moved away from them. */
  fit: Fit;
  /** A label to test the read, in the "it seems like…" form. */
  ask: string;
  /** True when a second explanation fits almost as well, so the alternative is specific to this moment. */
  close: boolean;
  words?: string;
}
/** Moments that share one reading, explained once. */
export interface ReadGroup {
  family: Family;
  way: Way;
  title: string;
  likely: string;
  alternative: string;
  ask: string;
  fit: Fit;
  moments: ReadMoment[];
}
export type Mark = 'steady' | 'shifted' | 'backed' | 'unseen';
export const MARKS: Record<Mark, string> = {
  steady: 'At their normal',
  shifted: 'Shifted',
  backed: 'Delivery backed it',
  unseen: 'Face not clear',
};
export interface Statement {
  range: { start_us: number; end_us: number };
  text: string;
  mark: Mark;
  /** The reading for a shifted or backed line, direction first. */
  title?: string;
}
type Line = { start: number; end: number; text: string };
export interface PersonRead {
  trackId: string;
  name: string;
  /** How this person normally looks and sounds in this recording. */
  normal: string;
  /** The overall read in two or three sentences. */
  summary: string;
  /** Everything we saw, in order, as plain paragraphs. It retells the read. It does not describe the video's content. */
  brief: string[];
  moments: ReadMoment[];
  groups: ReadGroup[];
  /** Every transcript line marked against this person's normal. Empty without a transcript. */
  statements: Statement[];
  limits: string;
}

const WEIGHTS: Record<Family, Partial<Record<Channel, number>>> = {
  // Positive weight: the channel went up. Negative: it went down.
  tense: { lip_press: 1.3, brow_lower: 1, shoulder_rise: 1, blink_rate: 1, hand_face: 0.4, pitch: 0.6, eye_narrow: 0.6, brow_inner: 0.5, pause: 0.8, body_motion: -0.5, head_motion: -0.5, smile: -0.4 },
  thinking: { gaze_off: 1.2, pause: 0.8, eyes_closed: 0.8, head_off: 0.6, blink_rate: -0.6, head_motion: -0.3 },
  engaged: { smile: 1.4, pitch: 0.7, level: 0.6, brow_raise: 0.6, head_motion: 0.5, lean: 0.5, body_motion: 0.4, eye_wide: 0.3 },
  emphasis: { brow_raise: 0.9, head_motion: 0.8, level: 0.7, pitch: 0.5, body_motion: 0.5, brow_inner: 0.4, eye_wide: 0.3 },
  withdrawn: { level: -1.1, pitch: -0.9, head_down: 1, eyes_closed: 0.8, hand_face: 1.3, smile: -0.6, pause: 0.6, brow_inner: 0.6, gaze_off: 0.4, lean: -0.4, head_motion: -0.3 },
  forceful: { level: 1.2, brow_lower: 1, pitch: 0.6, body_motion: 0.6, head_motion: 0.5, eye_narrow: 0.5, lean: 0.4, lip_press: 0.3 },
  surprised: { brow_raise: 1.2, eye_wide: 1.2, pause: 0.3 },
  unclear: {},
};
/** A family only counts when one of its defining changes is present. A lifted brow alone is not tension, and a louder voice is not pulling back. */
const NEEDS: Partial<Record<Family, Channel[]>> = {
  tense: ['lip_press', 'brow_lower', 'shoulder_rise', 'blink_rate', 'hand_face', 'pause'],
  thinking: ['gaze_off', 'eyes_closed', 'head_off'],
  engaged: ['smile', 'level', 'pitch'],
  emphasis: ['brow_raise', 'level'],
  surprised: ['eye_wide'],
  forceful: ['level'],
  withdrawn: ['level', 'pitch', 'head_down', 'eyes_closed', 'hand_face'],
};
/** A change that rules a reading out, as [channel, direction]. Nobody presses a point in a quieter voice. */
const RULES_OUT: Partial<Record<Family, [Channel, 1 | -1][]>> = {
  forceful: [['level', -1], ['smile', 1], ['hand_face', 1]],
  thinking: [['lip_press', 1], ['hand_face', 1]],
  engaged: [['level', -1], ['hand_face', 1], ['pause', 1], ['lip_press', 1], ['head_down', 1], ['eyes_closed', 1]],
  emphasis: [['level', -1]],
  withdrawn: [['level', 1]],
};
const COPY: Record<Family, { title: string; likely: string; alternative: string; ask: string; fit: Fit }> = {
  tense: {
    title: 'Tension',
    likely: 'Something about this point is uncomfortable for them or carries weight.',
    alternative: 'Concentration or physical discomfort can look the same.',
    ask: 'It seems like something about this doesn’t sit right.',
    fit: 'shift',
  },
  thinking: {
    title: 'Working it out',
    likely: 'They are searching for the answer or choosing their words, not repeating something ready-made.',
    alternative: 'They may be recalling a detail, or deciding how much to say.',
    ask: 'It sounds like that one took some thought.',
    fit: 'shift',
  },
  engaged: {
    title: 'Real interest',
    likely: 'This part matters to them. The delivery backs the words.',
    alternative: 'A well-practiced high point of a story can look the same.',
    ask: 'It sounds like this is the part you care about most.',
    fit: 'supports',
  },
  emphasis: {
    title: 'Deliberate emphasis',
    likely: 'They want this to land. It is deliberate emphasis more than a change in how they feel.',
    alternative: 'Rehearsed delivery uses the same emphasis.',
    ask: 'It sounds like this point is important to you.',
    fit: 'supports',
  },
  withdrawn: {
    title: 'Reluctance',
    likely: 'This is harder for them to say. They are less comfortable with it, or less sure of it.',
    alternative: 'They may simply be finishing a thought or getting tired.',
    ask: 'It seems like you have some reservations about this.',
    fit: 'shift',
  },
  forceful: {
    title: 'Pressing the point',
    likely: 'They feel strongly here and are pressing the point, possibly out of frustration.',
    alternative: 'Excitement or emphasis for effect can look the same.',
    ask: 'It sounds like this one is frustrating.',
    fit: 'shift',
  },
  unclear: {
    title: 'A change without a clear pattern',
    likely: 'Their delivery shifted here, but the changes do not point one way.',
    alternative: 'It may be nothing more than a change of position.',
    ask: 'It seems like something shifted for you just then.',
    fit: 'shift',
  },
  surprised: {
    title: 'Caught off guard',
    likely: 'Something registered as unexpected.',
    alternative: 'Some people raise their brows just to underline a point.',
    ask: 'It seems like that wasn’t what you expected.',
    fit: 'shift',
  },
};

const percent = (ratio: number) => Math.round(Math.abs(ratio - 1) * 100) + '%';
const seconds = (v: number) => (Math.round(v * 10) / 10).toFixed(1) + ' s';
function describe(cue: DeliveryCue, base: DeliveryRead['baseline']): string {
  const up = cue.z > 0;
  const usual = base[cue.channel]?.median ?? 0;
  switch (cue.channel) {
    case 'brow_lower': return up ? 'brows drew down' : 'brows relaxed';
    case 'brow_raise': return up ? 'brows lifted' : 'brows dropped from their usual lift';
    case 'brow_inner': return 'inner brows pulled up';
    case 'smile': return up ? 'smiled more' : 'the smile faded';
    case 'lip_press': return 'lips pressed together';
    case 'eye_wide': return 'eyes widened';
    case 'eye_narrow': return 'eyes narrowed';
    case 'gaze_off': return 'gaze left its usual line';
    case 'blink_rate':
      if (cue.value < 1) return 'stopped blinking for several seconds';
      return (up ? 'blinking sped up' : 'blinking slowed') + ' (about ' + Math.round(cue.value) + ' a minute, usually ' + Math.round(usual) + ')';
    case 'eyes_closed': return 'eyes stayed closed longer than a blink';
    case 'head_down': return 'head dropped';
    case 'head_off': return 'head turned about ' + Math.round(cue.value) + '° from its usual position';
    case 'head_motion': return up ? 'head moved more' : 'head went still';
    case 'shoulder_rise': return up ? 'shoulders drew up' : 'shoulders dropped';
    case 'body_motion': return up ? 'shifted position' : 'body went still';
    case 'lean': return up ? 'moved closer to the camera' : 'pulled back from the camera';
    case 'hand_face': return 'a hand came up to the face';
    case 'pitch': return 'voice pitch ' + (up ? 'rose ' : 'dropped ') + percent(2 ** (cue.value - usual));
    case 'level': return 'voice got ' + (up ? 'louder' : 'quieter') + ' (' + Math.round(Math.abs(cue.value - usual)) + ' dB)';
    case 'pause': return 'paused for ' + seconds(cue.value);
  }
}

/** How each reading is named inside a sentence. */
const GIST: Record<Family, string> = {
  tense: 'tension, as if this point is uncomfortable or carries weight',
  thinking: 'working it out, choosing the words instead of reciting them',
  engaged: 'real interest, with the delivery backing the words',
  emphasis: 'deliberate emphasis on a point they want to land',
  withdrawn: 'reluctance, as if this is harder to say',
  forceful: 'pressing the point, with strong feeling behind it',
  surprised: 'surprise, as if something was unexpected',
  unclear: '',
};
const clock = (us: number) => {
  const s = Math.floor(us / 1e6);
  return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
};
const length = (s: number) => (s < 90 ? Math.round(s) + ' seconds' : s < 3570 ? 'about ' + Math.round(s / 60) + ' minutes' : 'about ' + (Math.round(s / 360) / 10) + ' hours');
function heard(words: string | undefined): string {
  const text = words?.replace(/[“”"]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!text) return '';
  if (text.length <= 90) return ', around the words “' + text.replace(/[.,;:]$/, '') + '”';
  return ', around the words “' + text.slice(0, 90).replace(/\s+\S*$/, '').replace(/[.,;:]$/, '') + '…”';
}
/** Says a measured change without units, and gives it a subject so it reads as a sentence about the person. */
function plainly(saw: string[]): string {
  const plain = saw.map((item) =>
    item
      .replace(/ \(.*?\)/, '')
      .replace(/about \d+° from/, 'away from')
      .replace(/^voice pitch (rose|dropped) \d+%/, (_, way) => (way === 'rose' ? 'voice went higher' : 'voice went lower'))
      .replace(/^paused for ([\d.]+) s/, (_, s) => 'paused for ' + (Number(s) < 1.5 ? 'about a second' : 'about ' + Math.round(Number(s)) + ' seconds'))
      .replace('gaze left its usual line', 'eyes moved off where they usually rest'),
  );
  const own = plain.filter((item) => /^(a hand|the smile)/.test(item));
  const acts = plain.filter((item) => /^(smiled|shifted|stopped|paused|pulled|moved)/.test(item));
  const parts = plain.filter((item) => !own.includes(item) && !acts.includes(item));
  const groups = [own.join(', '), parts.length ? 'their ' + (acts.length || own.length ? parts.join(', ') : list(parts)) : '', acts.length ? 'they ' + acts.join(' and ') : ''].filter(Boolean);
  return groups.join(', and ');
}
const TOLD: Record<Way, string> = { held: 'holding back', lifted: 'a lift in their delivery', other: '' };
function reading(family: Family, sure: boolean): string {
  const gist = GIST[family];
  const way = TOLD[WAY[family]];
  if (!gist) return 'The changes do not point one way, so we only note it.';
  if (!way) return sure ? 'We read that as ' + gist + '.' : 'It may be ' + gist + ', but the signs were few.';
  return sure ? 'We read that as ' + way + ', most likely ' + gist + '.' : 'It looks like ' + way + ', possibly ' + gist + ', but the signs were few.';
}
const label = (family: Family) => (WAY[family] === 'other' ? COPY[family].title : WAYS[WAY[family]].title + ', most likely ' + COPY[family].title.toLowerCase());
/** One reading, told once: a single moment in full, or a repeated pattern with its times and its clearest example. */
function retell(group: ReadGroup): string {
  const [first] = group.moments;
  if (group.moments.length === 1) {
    const seen = first.saw.length ? plainly(first.saw.slice(0, 4)) : 'their delivery changed';
    return 'At ' + clock(first.range.start_us) + heard(first.words) + ': ' + seen + '. ' + reading(group.family, first.confidence !== 'Low');
  }
  // What the moments have in common, most frequent first.
  const counts = new Map<string, number>();
  for (const m of group.moments) for (const item of new Set(m.saw.map((saw) => saw.replace(/ \(.*?\)| \d+%/g, '').replace(/about \d+° from/, 'away from')))) counts.set(item, (counts.get(item) ?? 0) + 1);
  const shared = [...counts].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([item]) => item);
  const rank = { Strong: 2, Moderate: 1, Low: 0 };
  const clearest = [...group.moments].sort((a, b) => rank[b.confidence] - rank[a.confidence] || b.saw.length - a.saw.length)[0];
  const times = group.moments.map((m) => clock(m.range.start_us));
  const count = group.moments.length === 2 ? 'Twice' : (['Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten'][group.moments.length - 3] ?? group.moments.length) + ' times';
  return (
    count + ', at ' + list(times.slice(0, 8)) + (times.length > 8 ? ' and later' : '') + ', we saw the same kind of change: mostly ' + plainly(shared) + '. ' +
    reading(group.family, group.moments.some((m) => m.confidence !== 'Low')) +
    (clearest.words ? ' The clearest was at ' + clock(clearest.range.start_us) + heard(clearest.words) + '.' : '')
  );
}
function tell(read: DeliveryRead, name: string, groups: ReadGroup[], statements: Statement[]): string[] {
  const usual = normal(read, true);
  const who = name === 'This person' ? 'one person' : name;
  const first =
    'In this video we watched ' + who + ' for ' + length(read.seconds) + ' of clear face video' +
    (read.spoke_seconds ? ' and listened to ' + length(read.spoke_seconds) + ' of them speaking' : ', without their voice, because we could not tie the speech to their mouth') +
    '. ' + usual.replace('In this recording, this person', 'Most of the time, ' + (name === 'This person' ? 'this person' : name)).replace(/\.$/, '') +
    (usual.startsWith('In this recording') ? '. That is their normal here, and everything below is measured against it.' : '.');
  const out = [first];
  if (!groups.length) out.push('We found no clear change from that pattern in the parts we could measure.');
  else for (const group of groups) out.push(retell(group));
  const seen = statements.filter((s) => s.mark !== 'unseen');
  const unseen = statements.length - seen.length;
  const steady = seen.filter((s) => s.mark === 'steady').length;
  let close = groups.length
    ? seen.length
      ? 'Outside those moments nothing stood out: ' + steady + ' of ' + seen.length + ' lines were said in their normal way.'
      : 'Outside those moments nothing stood out.'
    : '';
  if (unseen) close += (close ? ' ' : '') + 'For ' + unseen + (unseen === 1 ? ' line' : ' lines') + ' the face was not clear enough to say anything.';
  close += (close ? ' ' : '') + 'None of this shows whether what was said is true. It shows where the delivery changed, which is where a question is worth asking.';
  out.push(close);
  return out;
}

const AREA: Record<Group, string> = { face: 'face', eyes: 'eyes', head: 'head', body: 'body', voice: 'voice' };
const list = (items: string[]) => new Intl.ListFormat('en-US').format(items);

export function readMoment(moment: DeliveryMoment, read: DeliveryRead): ReadMoment {
  const scores = (Object.keys(WEIGHTS) as Family[])
    .map((family) => {
      let score = 0;
      const needs = NEEDS[family];
      if (needs && !moment.cues.some((c) => needs.includes(c.channel) && Math.sign(WEIGHTS[family][c.channel]!) === Math.sign(c.z))) return { family, score };
      // Looking away is only a search for words when the words stop too.
      if (family === 'thinking' && !moment.cues.some((c) => c.channel === 'pause')) return { family, score };
      if (RULES_OUT[family]?.some(([channel, way]) => moment.cues.some((c) => c.channel === channel && Math.sign(c.z) === way))) return { family, score };
      for (const cue of moment.cues) {
        const weight = WEIGHTS[family][cue.channel];
        if (weight && Math.sign(weight) === Math.sign(cue.z)) score += Math.abs(weight) * Math.min(4, Math.abs(cue.z));
      }
      return { family, score };
    })
    .sort((a, b) => b.score - a.score);
  const second = scores[1];
  const top = scores[0].score > 0 ? scores[0] : { family: 'unclear' as Family, score: 0.01 };
  const copy = COPY[top.family];
  // Smaller changes help choose the reading. Only clear ones are reported and counted.
  const clear = moment.cues.filter((c) => Math.abs(c.z) >= 2.2);
  const groups = [...new Set(clear.map((c) => GROUP[c.channel]))];
  const margin = top.score / Math.max(second.score, 0.01);
  const close = second.score > 0 && margin < 1.25;
  let confidence: Confidence =
    top.family === 'unclear' ? 'Low' : groups.length >= 3 && clear.length >= 4 && margin >= 1.5 ? 'Strong'
      : groups.length >= 2 && clear.length >= 3 && !close ? 'Moderate' : 'Low';
  // A short recording cannot establish a dependable normal.
  if (confidence === 'Strong' && read.seconds < 60) confidence = 'Moderate';
  const basis =
    clear.length + (clear.length === 1 ? ' change in ' : ' changes across ') + list(groups.map((g) => AREA[g])) +
    (read.seconds < 60 ? ', against a normal built from only ' + read.seconds + ' s' : '') +
    (close ? '. Two explanations fit almost equally' : '') + '.';
  return {
    range: { start_us: moment.start_us, end_us: moment.end_us },
    frameUs: Math.floor((moment.start_us + moment.end_us) / 2),
    family: top.family,
    way: WAY[top.family],
    title: copy.title,
    label: label(top.family),
    likely: copy.likely,
    saw: clear.slice(0, 5).map((cue) => describe(cue, read.baseline)),
    alternative: close ? COPY[second.family].likely : copy.alternative,
    confidence,
    basis,
    fit: copy.fit,
    ask: copy.ask,
    close,
  };
}

function normal(read: DeliveryRead, plain = false): string {
  const b = read.baseline;
  const traits: string[] = [];
  const motion = b.head_motion?.median;
  if (motion !== undefined && (motion < 6 || motion > 25)) traits.push(motion < 6 ? 'holds the head fairly still' : 'moves the head a lot while talking');
  const smile = b.smile?.median;
  if (smile !== undefined) traits.push(smile > 0.3 ? 'smiles easily' : smile < 0.08 ? 'keeps a mostly neutral face' : 'smiles now and then');
  if (b.gaze_off && (b.gaze_off.median < 0.05 || b.gaze_off.median > 0.18)) traits.push(b.gaze_off.median < 0.05 ? 'keeps a steady gaze' : 'lets the gaze travel');
  if (b.blink_rate) traits.push('blinks about ' + Math.round(b.blink_rate.median) + ' times a minute');
  if (b.pitch && !plain) traits.push('speaks at around ' + Math.round(2 ** b.pitch.median) + ' Hz');
  return traits.length ? 'In this recording, this person ' + list(traits) + '.' : 'There was too little clear video to describe this person’s normal.';
}

export function readPerson(read: DeliveryRead, name: string, wordsAt: (range: { start_us: number; end_us: number }) => string | undefined, lines: Line[] = []): PersonRead {
  // Neighbouring moments with the same reading are one moment.
  const merged: DeliveryMoment[] = [];
  for (const m of read.moments) {
    const prior = merged.at(-1);
    if (prior && m.start_us - prior.end_us <= 3e6 && readMoment(prior, read).family === readMoment(m, read).family) {
      const best = new Map(prior.cues.map((c) => [c.channel, c]));
      for (const c of m.cues) if (Math.abs(c.z) > Math.abs(best.get(c.channel)?.z ?? 0)) best.set(c.channel, c);
      merged[merged.length - 1] = { start_us: prior.start_us, end_us: m.end_us, cues: [...best.values()].sort((a, b) => Math.abs(b.z) - Math.abs(a.z)) };
    } else merged.push(m);
  }
  const moments = merged.map((m) => ({ ...readMoment(m, read), words: wordsAt(m) }));
  const shifts = moments.filter((m) => m.fit === 'shift');
  const backed = moments.length - shifts.length;
  const away = moments.reduce((sum, m) => sum + (m.range.end_us - m.range.start_us) / 1e6, 0);
  const steady = Math.max(0, Math.min(100, Math.round(100 * (1 - away / Math.max(1, read.seconds)))));
  let summary: string;
  if (!moments.length)
    summary = 'Nothing moved clearly away from their normal during the time we could measure.';
  else {
    summary = 'Delivery stayed close to their normal for about ' + steady + '% of the time. ';
    summary += shifts.length
      ? shifts.length === 1
        ? 'One moment moved away from it and is worth testing. '
        : shifts.length + ' moments moved away from it and are worth testing. '
      : '';
    summary += backed ? (backed === 1 ? 'In one moment' : 'In ' + backed + ' moments') + ' the delivery rose to back what was being said.' : '';
  }
  const limits =
    'Based on ' + read.seconds + ' s of clear face video' + (read.shots ? ' across ' + read.shots + ' shots, treated as one person because only one face is ever on screen' : read.track_ids ? ', joined from ' + read.track_ids.length + ' stretches of tracking because the face stayed in the same place' : '') +
    (read.spoke_seconds ? ' and ' + read.spoke_seconds + ' s of this person speaking' : '. Voice was left out because their mouth was not seen moving during speech') +
    '. A read compares someone with their own normal and gives the likeliest explanation. It is not proof, and it cannot show that a statement is true or false.';
  const groups: ReadGroup[] = [];
  for (const m of moments) {
    let group = groups.find((g) => g.family === m.family);
    if (!group) groups.push((group = { family: m.family, way: m.way, ...COPY[m.family], moments: [] }));
    group.moments.push(m);
  }
  // Held back first, since those are the moments worth testing.
  const order: Way[] = ['held', 'lifted', 'other'];
  groups.sort((a, b) => order.indexOf(a.way) - order.indexOf(b.way));
  const overlaps = (a: { start_us: number; end_us: number }, start: number, end: number) => a.start_us < end && a.end_us > start;
  const statements = read.covered
    ? lines.map((line): Statement => {
        const range = { start_us: line.start, end_us: line.end };
        const hit = moments.find((m) => overlaps(m.range, line.start, line.end));
        const seen = read.covered!.reduce((sum, c) => sum + Math.max(0, Math.min(c.end_us, line.end) - Math.max(c.start_us, line.start)), 0);
        if (hit) return { range, text: line.text, mark: hit.fit === 'shift' ? 'shifted' : 'backed', title: hit.label };
        return { range, text: line.text, mark: seen >= (line.end - line.start) / 2 ? 'steady' : 'unseen' };
      })
    : [];
  if (statements.length) {
    const seen = statements.filter((s) => s.mark !== 'unseen');
    const steadyLines = seen.filter((s) => s.mark === 'steady').length;
    if (seen.length) summary += ' ' + steadyLines + ' of ' + seen.length + ' transcript lines were delivered at their normal.';
  }
  const usual = normal(read);
  return { trackId: read.track_id, name, normal: usual, summary: summary.trim(), brief: tell(read, name, groups, statements), moments, groups, statements, limits };
}
