import { bothMarked, type ReportTranscript, type Speaker, type SpokenCue } from './reportTranscript';
import type { TimeIntervalUs } from './schema';

// Reads a transcript whose lines the reviewer has marked as theirs or the other
// person's. Every quote is saved wording. The rules look at what was said and
// what came next. They never score sincerity, emotion or intent.

export type Move = 'mirror' | 'wait' | 'stacked' | 'right' | 'closed';
export const moveNames: Record<Move, string> = {
  mirror: 'Mirror',
  wait: 'Silence',
  stacked: 'One question',
  right: 'Summary',
  closed: 'Open question',
};
export interface SpokenLine {
  who: Speaker;
  text: string;
}
export interface Opening {
  move: Move;
  range: TimeIntervalUs;
  lines: SpokenLine[];
  why: string;
  instead: string;
}
export interface Conversation {
  headline: string;
  advice: string;
  share: Record<Speaker, number>;
  openings: Opening[];
  worked?: { range: TimeIntervalUs; text: string };
  habits: { name: string; value: string; tip: string }[];
  next?: string;
}
export const speakerNames: Record<Speaker, string> = { self: 'You', other: 'Them' };

interface Sentence extends TimeIntervalUs {
  text: string;
}
interface Turn extends TimeIntervalUs {
  segment: number;
  who: Speaker;
  cues: SpokenCue[];
  sentences: Sentence[];
  text: string;
}

const second = 1e6;
const maxHandoff = 8 * second;
const words = (s: string) => s.match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu) ?? [];
const quote = (s: string) => '“' + s + '”';
const short = (s: string, limit = 200) =>
  s.length <= limit ? s : s.slice(0, limit).replace(/\s+\S*$/, '') + '…';
const upper = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const about = (us: number) => (us / second).toFixed(1);

const fillers =
  /^(?:(?:well|so|okay|ok|yeah|yes|no|um|uh|honestly|look|listen|i mean|you know|right|and|but|great|sure|alright|now|then)\b[,.]?\s+)+/i;
const plain = (s: string) => s.trim().replace(fillers, '');
const isQuestion = (s: string) => s.trim().endsWith('?');
const isOpen = (s: string) =>
  isQuestion(s) && /^(?:what|how)\b(?!\s+(?:many|much|long|soon|often|old|far)\b)/i.test(plain(s));
const isClosed = (s: string) =>
  isQuestion(s) &&
  /^(?:can|could|will|would|should|do|did|does|is|are|was|were|have|has|isn['’]t|aren['’]t|don['’]t|can['’]t)\b/i.test(
    plain(s),
  );
const isLabel = (s: string) =>
  /\b(?:it|that) (?:sounds|seems|looks|feels) (?:like|as if)\b|^(?:sounds|seems|looks) like\b/i.test(
    plain(s),
  );

// Question marks also occur on echoes, added details and topic introductions.
// Keep the specific request in a clarification. Shared nouns alone do not
// collapse two independent requests ("Who saw the car? Who owns the car?").
const topicIntro = /^(?:what|how) about\b/i;
const common =
  /^(?:this|that|there|they|them|your|their|have|does|will|could|would|should|what|which|when|where|about|with|from|were|really|just|some|very|know|then|only|been|also|into|here|than|like|it's|you're|we're|don't|can't)$/;
const topics = (s: string) =>
  words(plain(s).toLowerCase())
    .filter((word) => word.length >= 4 && !common.test(word))
    .map((word) => word.replace(/(?:ies|s|(?<=.{5})y)$/, ''));
function sameTopic(a: string, b: string) {
  const keys = new Set(topics(a));
  return topics(b).some((word) => keys.has(word));
}
function requests(sentences: Sentence[]) {
  const result: Sentence[] = [];
  for (const sentence of sentences) {
    if (!isQuestion(sentence.text)) continue;
    const prev = result.at(-1);
    if (prev) {
      const a = plain(prev.text),
        b = plain(sentence.text);
      if (
        words(a.toLowerCase()).join(' ') === words(b.toLowerCase()).join(' ') ||
        /^(?:or|some\w*|one|a|an|the|with|without|like)\b/i.test(b)
      ) {
        result[result.length - 1] = { ...prev, end_us: sentence.end_us };
        continue;
      }
      if (
        topicIntro.test(a) &&
        (sameTopic(a, b) ||
          /^(?:is|are|do|does|can|could|will|would) (?:it|they|those|that|these)\b/i.test(b))
      ) {
        result.pop();
      }
    }
    result.push(sentence);
  }
  return result;
}

// Words people use to name an obstacle. A match points to a line worth replaying.
const obstacle =
  /\b(?:tough|hard|difficult|worr(?:y|ied|ies)|concern(?:ed|s)?|problems?|issues?|struggl\w+|stress\w*|frustrat\w+|nervous|afraid|scared|risky?|expensive|too (?:much|high|long|late|soon|many|fast|busy)|can['’]t|cannot|won['’]t|not (?:sure|ready|happy|comfortable|convinced)|budget|burned|stuck|tight|behind|overwhelmed|deadline)\b/i;
const cleared =
  /\b(?:no|not|isn['’]t|wasn['’]t|never|without|don['’]t)\b(?:\s+(?:a|an|any|the|really|that|too|big|real))*\s+(?:problems?|issues?|concern(?:ed|s)?|worr(?:y|ied)|hard|tough|difficult|expensive)\b/i;

const resolved =
  /\b(?:(?:already |now )?(?:resolved|fixed|solved|sorted out|worked out)|no longer|not anymore|under control|took care of|no (?:problem|issue|concern)s? (?:now|anymore))\b/i;

function splitSentences(cues: SpokenCue[]): Sentence[] {
  let text = '';
  const starts: number[] = [];
  for (const c of cues) {
    if (text) text += ' ';
    starts.push(text.length);
    text += c.text.trim();
  }
  const at = (offset: number) => {
    let i = starts.length - 1;
    while (i > 0 && starts[i] > offset) i--;
    return cues[i];
  };
  return [...text.matchAll(/[^.!?…]+(?:[.!?…]+["”’)]*|$)/g)]
    .map((m) => {
      const value = m[0].trim();
      const from = m.index + m[0].indexOf(value);
      return { text: value, start_us: at(from).start, end_us: at(from + value.length - 1).end };
    })
    .filter((s) => words(s.text).length > 0);
}

export function spokenTurns(cues: SpokenCue[], cuts: number[] = []): Turn[] {
  const groups: { segment: number; cues: SpokenCue[] }[] = [];
  const edits = [...cuts].sort((a, b) => a - b);
  let segment = 0,
    edit = 0;
  let previous: SpokenCue | undefined;
  for (const cue of cues) {
    // A cut at a shared boundary belongs to the new shot. Words inside a
    // caption that straddles the cut cannot be assigned to either side.
    while (edit < edits.length && edits[edit] <= cue.start) {
      edit++;
      previous = undefined;
    }
    if (!cue.who || (edit < edits.length && edits[edit] < cue.end)) {
      previous = undefined;
      continue;
    }
    if (!previous || cue.start < previous.end || cue.start - previous.end >= maxHandoff) segment++;
    const group = groups.at(-1);
    if (group?.segment === segment && previous?.who === cue.who) group.cues.push(cue);
    else groups.push({ segment, cues: [cue] });
    previous = cue;
  }
  return groups.map(({ segment, cues: group }) => ({
    segment,
    who: group[0].who!,
    cues: group,
    sentences: splitSentences(group),
    text: group.map((c) => c.text.trim()).join(' '),
    start_us: group[0].start,
    end_us: group.at(-1)!.end,
  }));
}

const swaps: Record<string, string> = {
  i: 'you',
  "i'm": 'you’re',
  "i've": 'you’ve',
  "i'd": 'you’d',
  "i'll": 'you’ll',
  we: 'you',
  "we're": 'you’re',
  "we've": 'you’ve',
  "we'd": 'you’d',
  "we'll": 'you’ll',
  me: 'you',
  us: 'you',
  my: 'your',
  our: 'your',
  mine: 'yours',
  ours: 'yours',
};
// Repeat their words from your side of the table. “I was” also needs its verb changed.
export function fromYourSide(s: string) {
  return s
    .replace(/\bI (was|am)\b/gi, (_, verb: string) => (verb.toLowerCase() === 'was' ? 'you were' : 'you are'))
    .replace(/[\p{L}]+(?:['’][\p{L}]+)?/gu, (w) => swaps[w.toLowerCase().replace('’', "'")] ?? w);
}

function obstacleClause(sentence: string) {
  if (isQuestion(sentence) || cleared.test(sentence)) return;
  const clause = sentence
    .split(/[,;:—]|\s+(?:and|but|because|so|while|although|though)\s+/i)
    .find((part) => obstacle.test(part));
  const detail = clause
    ?.trim()
    .replace(fillers, '')
    .replace(/[.!…"”]+$/, '')
    .replace(/\s+(?:for (?:us|me)|right now|at the moment|honestly|anyway|you know)$/i, '');
  if (
    !detail ||
    words(detail).length < 3 ||
    /^(?:it|that|this)(?:['’]s| is| was) (?:quite |very |so |really )?(?:difficult|hard|tough)(?: to \w+)?$/i.test(
      detail,
    )
  )
    return;
  return detail;
}
const weakEnd =
  /^(?:it|that|this|them|there|on|off|up|to|of|with|is|are|be|do|about|for|in|at|by|out|then|a|the)$/i;
export function mirrorOf(clause: string) {
  const list = clause.split(/\s+/);
  let part = clause;
  const aboutYou = /\b(?:you|your|you['’]re)\b/i.test(clause);
  if (list.length > 5 || aboutYou) {
    const tail = list.slice(-3);
    if (!aboutYou && !weakEnd.test(tail[2])) {
      while (tail.length > 1 && /^(?:of|to|for|and|in|on|with|about|at|by|is|are|this)$/i.test(tail[0]))
        tail.shift();
      part = tail.join(' ');
    } else {
      const from = clause.slice(obstacle.exec(clause)?.index ?? 0).split(/\s+/);
      const phrase = from.slice(0, aboutYou ? 3 : 4);
      while (phrase.length > 1 && weakEnd.test(phrase.at(-1)!)) phrase.pop();
      part = phrase.join(' ');
    }
  }
  return upper(fromYourSide(part)) + '?';
}
function isMirror(reply: string, before: string) {
  const said = words(fromYourSide(reply).toLowerCase());
  if (!said.length || said.length > 5 || isOpen(reply)) return false;
  const heard = new Set([...words(before.toLowerCase()), ...words(fromYourSide(before).toLowerCase())]);
  return said.every((w) => heard.has(w)) && said.some((w) => w.length > 3);
}

function openVersion(question: string) {
  const m = /^(?:can|could|will|would) (?:we|you|i) (?!like\b|mind\b|be\b)(.+)\?$/i.exec(plain(question));
  return m ? 'What would it take to ' + m[1] + '?' : 'What would have to happen for that to work?';
}

const headlines: Record<Move, [string, string]> = {
  mirror: ['A concern worth revisiting.', 'Next time, repeat their last few words and wait.'],
  wait: ['You asked, then filled the silence.', 'Next time, ask once and count to four.'],
  stacked: ['Give each question room.', 'Ask the question that matters most, then listen for the answer.'],
  right: ['“You’re right” isn’t a yes yet.', 'Summarize what you heard and give them room to correct it.'],
  closed: ['Your question got a short answer.', 'Next time, start it with “what” or “how.”'],
};
const order = Object.keys(headlines) as Move[];

export function readConversation(
  transcript: ReportTranscript,
  pauses: TimeIntervalUs[],
  cuts: number[],
  completeAudio: boolean,
): Conversation | undefined {
  if (transcript.speakers === 'one' || !bothMarked(transcript.cues)) return;
  const turns = spokenTurns(transcript.cues, cuts);
  // Caption times are approximate. Only a pause measured in the audio counts as a wait,
  // and only when it falls between these two lines with no cut.
  const waitBetween = (a: SpokenCue, b: SpokenCue) =>
    pauses.find(
      (p) =>
        p.start_us >= Math.max(a.start, a.end - second) &&
        p.end_us <= b.start + second / 2 &&
        p.start_us < b.start &&
        p.end_us - p.start_us < 10 * second &&
        !cuts.some((t) => t >= p.start_us - second / 2 && t <= p.end_us + second / 2),
    );
  const found: Opening[] = [];
  const good: { score: number; range: TimeIntervalUs; text: string }[] = [];
  const count = { mirror: 0, label: 0, open: 0, closed: 0, waits: 0 };
  let longest = 0;
  let lastObstacle: string | undefined;
  let unanswered: string | undefined;

  for (const [i, turn] of turns.entries()) {
    const before = turns[i - 1]?.segment === turn.segment ? turns[i - 1] : undefined;
    const reply = turns[i + 1]?.segment === turn.segment ? turns[i + 1] : undefined;
    if (!before) lastObstacle = unanswered = undefined;
    if (turn.who === 'other') {
      const named = turn.sentences
        .map((s) => ({ s, clause: obstacleClause(s.text) }))
        .filter((x) => x.clause)
        .at(-1);
      const settled = resolved.test(turn.text) || cleared.test(turn.text);
      if (settled) lastObstacle = unanswered = undefined;
      else if (named?.clause) {
        lastObstacle = named.clause;
        unanswered = undefined;
      }
      const right = turn.sentences.find((s) =>
        /\byou(?:['’]re| are) (?:absolutely |probably )?right\b/i.test(s.text),
      );
      if (right && reply)
        found.push({
          move: 'right',
          range: { start_us: right.start_us, end_us: reply.sentences[0]?.end_us ?? reply.end_us },
          lines: [
            {
              who: 'other',
              text: short(
                turn.sentences
                  .slice(turn.sentences.indexOf(right))
                  .map((s) => s.text)
                  .join(' '),
              ),
            },
            { who: 'self', text: short(reply.text) },
          ],
          why: 'Those words alone do not say which part they agree with. Check your understanding before moving on.',
          instead:
            lastObstacle && words(lastObstacle).length <= 10
              ? quote('It sounds like ' + fromYourSide(lastObstacle).replace(/^The\b/, 'the') + '.') +
                ' Ask “What did I miss?”'
              : 'Sum up their side in one sentence, starting with “It sounds like.” Ask “What did I miss?”',
        });
      else if (!settled && named?.clause && reply) {
        const answer = reply.sentences.slice(0, 2).map((s) => s.text);
        const clause = named.clause;
        const key = obstacle.exec(clause)![0].toLowerCase();
        const followed =
          words(reply.text).length <= 2 ||
          isMirror(answer[0] ?? '', turn.text) ||
          answer.some(
            (s) => isLabel(s) || isOpen(s) || s.toLowerCase().includes(key) || sameTopic(clause, s),
          );
        if (!followed) {
          unanswered = named.clause;
          found.push({
            move: 'mirror',
            range: { start_us: named.s.start_us, end_us: reply.sentences[0]?.end_us ?? reply.end_us },
            lines: [
              { who: 'other', text: short(named.s.text) },
              { who: 'self', text: short(answer.join(' ')) },
            ],
            why: 'Check whether your reply addressed the concern they raised. Repeating their words invites them to explain what is getting in the way.',
            instead: quote(mirrorOf(named.clause)) + ' Then stay quiet.',
          });
        }
      }
      continue;
    }

    if (unanswered && (sameTopic(unanswered, turn.text) || resolved.test(turn.text))) unanswered = undefined;
    const questions = requests(turn.sentences);
    const questionEnds = new Set(questions.map((question) => question.end_us));
    const mirrored =
      before?.who === 'other' && turn.sentences.length === 1 && isMirror(turn.text, before.text);
    const label = turn.sentences.find((s) => isLabel(s.text));
    if (mirrored) count.mirror++;
    if (label) count.label++;
    if (!mirrored) {
      count.open += questions.filter((s) => isOpen(s.text)).length;
      count.closed += questions.filter((s) => isClosed(s.text)).length;
    }

    // A question, a measured silence, then the same person again.
    let filled: Opening | undefined;
    for (const [j, cue] of turn.cues.entries()) {
      if (!isQuestion(cue.text) || !questionEnds.has(cue.end)) continue;
      const following = turn.cues[j + 1] ?? reply?.cues[0];
      if (!following) continue;
      count.waits++;
      const gap = waitBetween(cue, following);
      if (!gap) continue;
      const length = gap.end_us - gap.start_us;
      longest = Math.max(longest, length);
      if (!filled && turn.cues[j + 1]) {
        const asked = questions.filter((s) => s.end_us <= cue.end).at(-1)?.text ?? cue.text;
        filled = {
          move: 'wait',
          range: { start_us: cue.start, end_us: following.end },
          lines: [
            { who: 'self', text: short(asked) },
            {
              who: 'self',
              text: short(
                turn.cues
                  .slice(j + 1)
                  .map((c) => c.text.trim())
                  .join(' '),
              ),
            },
          ],
          why: 'You waited about ' + about(length) + ' seconds, then spoke again before they answered.',
          instead: quote(short(asked)) + ' Then count to four in your head.',
        };
      }
    }
    if (filled) found.push(filled);
    else if (questions.length > 1) {
      // When the reply explicitly covers each topic, there is little to rehearse.
      if (reply && questions.every((q) => sameTopic(q.text, reply.text))) continue;
      const best = questions.find((s) => isOpen(s.text)) ?? questions.at(-1)!;
      const asked = turn.sentences.slice(turn.sentences.indexOf(questions[0]));
      found.push({
        move: 'stacked',
        range: { start_us: questions[0].start_us, end_us: reply?.sentences[0]?.end_us ?? turn.end_us },
        lines: [
          { who: 'self', text: short(asked.map((s) => s.text).join(' ')) },
          ...(reply ? [{ who: 'other' as const, text: short(reply.text, 140) }] : []),
        ],
        why:
          'You asked ' +
          (questions.length === 2 ? 'two' : questions.length) +
          ' questions before giving them a turn. ' +
          (reply
            ? 'Listen to which one they answer first. Ask the other separately if it still matters.'
            : 'Leave space after the first so you can hear the answer before deciding what to ask next.'),
        instead: questions.every((q) => /^did\b/i.test(plain(q.text)))
          ? '“What happened next?” Let them tell the story. If you still need a detail, ask ' +
            quote(short(best.text))
          : quote(short(best.text)) + ' Then wait.',
      });
    } else if (questions.length === 1 && isClosed(questions[0].text) && !mirrored && reply) {
      const size = words(reply.text).length;
      // A short confirmation, a choice or a specific fact may be the whole answer.
      if (
        size <= 3 &&
        !/\bor\b/i.test(questions[0].text) &&
        /^(?:maybe|perhaps|possibly|no|not sure|i (?:don['’]t know|guess)|it depends|unsure|probably)[.!?]*$/i.test(
          reply.text.trim(),
        ) &&
        /^(?:can|could|will|would|should)\b/i.test(plain(questions[0].text))
      )
        found.push({
          move: 'closed',
          range: { start_us: questions[0].start_us, end_us: reply.end_us },
          lines: [
            { who: 'self', text: short(questions[0].text) },
            { who: 'other', text: reply.text },
          ],
          why:
            'The question allowed a yes or no, and you got ' +
            (size === 1 ? 'one word' : size + ' words') +
            ' back.',
          instead: quote(openVersion(questions[0].text)),
        });
    }

    const open = questions.length === 1 && isOpen(questions[0].text) ? questions[0] : undefined;
    const used = mirrored ? turn.sentences[0] : (label ?? open);
    const size = reply ? words(reply.text).length : 0;
    if (
      used &&
      reply &&
      size >= 12 &&
      !filled &&
      questions.length <= 1 &&
      new Set(topics(reply.text)).size >= 2
    )
      good.push({
        score: size * (used === open ? 1 : 1.5),
        range: { start_us: used.start_us, end_us: reply.end_us },
        text:
          (mirrored ? 'You repeated ' : label ? 'You summed up their point with ' : 'You asked ') +
          quote(short(used.text)) +
          ' They replied, ' +
          quote(short(reply.text, 155)) +
          (mirrored
            ? ' Repeating a detail gives them a chance to expand on it without steering them to a new topic.'
            : label
              ? ' Leave room for them to correct your summary or add the detail you missed.'
              : ' Pick a detail from that answer for your follow-up so you stay with their account.'),
      });
  }

  // One of each kind first, so three openings teach three different things.
  const openings: Opening[] = [];
  for (const move of order) {
    const first = found.find((o) => o.move === move);
    if (first && openings.length < 3) openings.push(first);
  }
  for (const o of [...found].sort((a, b) => order.indexOf(a.move) - order.indexOf(b.move)))
    if (openings.length < 3 && !openings.includes(o)) openings.push(o);
  const lead = openings[0];
  const worked = good.sort((a, b) => b.score - a.score)[0];
  const said = { self: 0, other: 0 };
  for (const cue of transcript.cues) if (cue.who) said[cue.who] += words(cue.text).length;
  const self = Math.round((100 * said.self) / Math.max(1, said.self + said.other));
  const [headline, advice] = lead
    ? headlines[lead.move]
    : worked
      ? ['You gave them room to talk.', 'Replay the exchange below and listen for the detail they added.']
      : [
          'No missed openings stood out.',
          'Kinesis checks for skipped obstacles, stacked questions, filled silences and short answers. Replay the part you remember best.',
        ];
  return {
    headline,
    advice,
    share: { self, other: 100 - self },
    openings: openings.sort((a, b) => a.range.start_us - b.range.start_us),
    worked: worked && { range: worked.range, text: worked.text },
    habits: [
      { name: 'Mirrors', value: String(count.mirror), tip: 'Repeat their last one to three words.' },
      { name: 'Labels', value: String(count.label), tip: 'Name what you heard: “It sounds like…”' },
      {
        name: 'Open and yes-or-no questions',
        value: count.open + ' and ' + count.closed,
        tip: 'Use “what” or “how” for detail and yes or no to confirm a fact.',
      },
      // Pauses beside an edit are left out, so a cut recording can't show that every wait was short.
      ...(longest || (completeAudio && count.waits && !cuts.length)
        ? [
            {
              name: 'Longest measured wait after a question',
              value: longest ? about(longest) + ' s' : 'Under 0.5 s',
              tip: 'Try counting to four.',
            },
          ]
        : []),
    ],
    next:
      unanswered && words(unanswered).length <= 10
        ? quote(
            'Last time you said ' +
              fromYourSide(unanswered).replace(/^The\b/, 'the') +
              '. What’s the hardest part about that?',
          )
        : undefined,
  };
}
