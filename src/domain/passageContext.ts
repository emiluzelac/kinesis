import type { ReportTranscript, SpokenCue } from './reportTranscript';
import type { Highlight } from './wordFindings';

// The local encoder compares the transcript with general examples. It receives
// text only. Speaker labels constrain passage boundaries outside the model.
const examples = {
  challenge: [
    'I love a challenge. I want to do something that stretches me.',
    'I enjoy difficult work. It motivates me to try harder.',
  ],
  teamwork: [
    'We pulled together as a group to accomplish something.',
    'People working together and depending on the team.',
  ],
  impact: [
    'It helps people in more than one way.',
    'It benefits us here and it will be useful in the future.',
  ],
  obstacle: [
    'The obstacle is that we are waiting for approval.',
    'There is something blocking us from moving forward.',
  ],
  plan: ['Here is what we will do next.', 'We have a plan for when this will be delivered.'],
  uncertainty: [
    'I am not sure yet. We still need to find out.',
    'We cannot tell yet whether that will work.',
  ],
  risk: ['I am worried about possible risks.', 'What concerns us is the uncertainty.'],
  change: ['My view has changed since then.', 'I used to think differently before that happened.'],
  result: ['We finished the work and reached our target.', 'This was the result of what we did.'],
};
export const topics = Object.keys(examples) as (keyof typeof examples)[];
export type Theme = { first: number; last: number; topic: keyof typeof examples };
type Span = Pick<Theme, 'first' | 'last'>;
type Vector = number[];
type Encode = (texts: string[]) => Promise<Vector[]>;
const similarity = (a: Vector, b: Vector) => a.reduce((sum, x, i) => sum + x * b[i], 0);
const words = (cues: SpokenCue[], s: Span) =>
  cues
    .slice(s.first, s.last + 1)
    .map((c) => c.text)
    .join(' ');
function continuous(cues: SpokenCue[], { first, last }: Span, cuts: number[]) {
  const start = cues[first]?.start,
    end = cues[last]?.end;
  if (
    start == null ||
    end == null ||
    last < first ||
    end - start > 15e6 ||
    cuts.some((c) => c > start && c < end)
  )
    return false;
  for (let i = first + 1; i <= last; i++) {
    const gap = cues[i].start - cues[i - 1].end;
    if (gap < 0 || gap > 1.5e6 || cues[i].who !== cues[first].who) return false;
  }
  return true;
}

// Compare both a short phrase and its continuation. The encoder sees whole
// passages, including paraphrases. Discard ambiguous matches and all vectors.
export async function findThemes(cues: SpokenCue[], cuts: number[], encode: Encode): Promise<Theme[]> {
  const anchors = await encode(topics.flatMap((t) => examples[t]));
  const windows: Span[] = [];
  for (let first = 0; first < cues.length; first++) {
    for (const last of [first, first + 1]) {
      if (last > first && /[.?!]$/.test(cues[first].text)) continue;
      const span = { first, last };
      if (!continuous(cues, span, cuts)) continue;
      const text = words(cues, span);
      if (text.length <= 260 && text.split(/\s+/).length >= 4 && !text.endsWith('?')) windows.push(span);
    }
  }
  const hits: (Theme & { score: number })[] = [];
  // Keep inference bounded on a phone, including unusual caption files.
  const stride = Math.max(1, Math.ceil(windows.length / 800));
  const sampled = windows.filter((_, i) => i % stride === 0);
  for (let i = 0; i < sampled.length; i += 12) {
    const batch = sampled.slice(i, i + 12);
    const vectors = await encode(batch.map((span) => words(cues, span)));
    vectors.forEach((v, j) => {
      const [best, next] = topics
        .map((topic, k) => ({
          topic,
          score: Math.max(similarity(anchors[2 * k], v), similarity(anchors[2 * k + 1], v)),
        }))
        .sort((a, b) => b.score - a.score);
      if (best.score >= 0.44 && best.score - next.score >= 0.055) hits.push({ ...batch[j], ...best });
    });
  }
  const accepted: Theme[] = [];
  for (const { score: _, ...hit } of hits.sort((a, b) => b.score - a.score)) {
    if (!accepted.some((s) => s.first <= hit.last && hit.first <= s.last)) accepted.push(hit);
    if (accepted.length === 64) break;
  }
  return accepted.sort((a, b) => a.first - b.first);
}

type Prompt = Pick<Highlight, 'listen' | 'title' | 'tryNext'>;
// Joint evidence is stronger than tagging two isolated sentences. A proposed
// question invites the speaker to explain the link rather than asserting it.
function bridge(a: Theme['topic'], b: Theme['topic']): Prompt | undefined {
  if (a === 'challenge' && b === 'teamwork')
    return {
      title: 'What made the challenge worth taking on?',
      listen:
        'The passage starts with a personal reason for doing difficult work and ends with what a team can achieve. Following up on the team gives you a chance to hear how someone else helped solve a specific problem.',
      tryNext: 'Can you tell me about a challenge you faced as a team? What did someone else bring to it?',
    };
  if (a === 'obstacle' && b === 'plan')
    return {
      title: 'What has to happen first?',
      listen:
        'The plan follows a description of what could hold it up. Check which part can start now and which part depends on someone else.',
      tryNext: 'What could you do first if that obstacle is still there tomorrow?',
    };
  if ((a === 'uncertainty' || a === 'risk') && b === 'plan')
    return {
      title: 'What would change the plan?',
      listen:
        'The discussion moves from an open question to a next step. A plan can be useful even while something is unresolved. Ask what would make the next step change.',
      tryNext: 'What would you need to learn before you went ahead?',
    };
  if (a === 'teamwork' && b === 'result')
    return {
      title: 'Who made the difference?',
      listen:
        'A group effort and an outcome come up together. Asking about one decision can reveal how people divided the work.',
      tryNext: 'Which decision changed the outcome, and who was involved?',
    };
}

export function contextualFindings(t: ReportTranscript, cuts: number[]): Highlight[] {
  const { cues, themes = [] } = t;
  const output: Highlight[] = [];
  for (const [i, hit] of themes.entries()) {
    if (!continuous(cues, hit, cuts) || (t.speakers === 'several' && !cues[hit.first].who)) continue;
    const next = themes[i + 1];
    let { first, last } = hit;
    let prompt: Prompt | undefined;
    if (
      next &&
      next.first > last &&
      next.first - last <= 2 &&
      continuous(cues, { first, last: next.last }, cuts)
    ) {
      prompt = bridge(hit.topic, next.topic);
      if (prompt) last = next.last;
    }
    // Retain the start of a sentence split by a short pause.
    if (
      first > 0 &&
      !/[.!?]$/.test(cues[first - 1].text) &&
      cues[first - 1].text.length <= 62 &&
      continuous(cues, { first: first - 1, last }, cuts)
    )
      first--;
    let passage = words(cues, { first, last });
    if (
      passage.length > 300 ||
      /\b(?:never|not(?! just\b| only\b)|don['’]t|didn['’]t|wasn['’]t|isn['’]t|can['’]t|hate|dislike|no longer)\b/i.test(
        passage,
      )
    )
      continue;
    // A reference to difficult work can describe a burden. Only characterize
    // it as motivation if the words themselves express a preference.
    if (
      hit.topic === 'challenge' &&
      !/\b(lik(?:e|ed)|enjoy(?:ed)?|lov(?:e|ed)|motivates?|motivated|drawn to|wanted to|want to|excites?|excited)\b/i.test(
        passage,
      )
    )
      continue;
    const joined = !!prompt;
    if (!prompt && hit.topic === 'challenge' && /\b(?:I|my|we)\b/i.test(passage)) {
      prompt = {
        title: 'What drew you to the challenge?',
        listen:
          'The words describe an attraction to difficult work. A specific choice would show what that means in practice.',
        tryNext: 'What’s a difficult task you chose when there was an easier option?',
      };
    }
    if (!prompt && hit.topic === 'impact') {
      if (
        last + 1 < cues.length &&
        /^but (?:also )?/i.test(cues[last + 1].text) &&
        continuous(cues, { first, last: last + 1 }, cuts)
      )
        last++;
      passage = words(cues, { first, last });
      const pair = passage.match(/\bnot (?:just|only) (.{3,78}?),? but (?:also )?(.{3,86}?)[,.;!?]?$/i);
      if (pair) {
        const future = /\bfuture\b/i.test(pair[1]) && /\b(here|now|today|home)\b/i.test(pair[2]);
        const subject = passage.slice(0, pair.index).match(/\b(?:the|these|those) ([a-z]{3,}s)\b/i)?.[1];
        prompt = {
          title: future ? 'Who benefits today?' : 'Who benefits from the work?',
          listen: future
            ? 'The words “' +
              pair[2] +
              '” bring a future goal back to the present. A listener can see why this work might matter to them. One example would show what actually changed.'
            : 'The phrase “' +
              pair[2] +
              '” adds a second benefit. Ask for an example to find out whether the same people saw both results.',
          tryNext:
            future && subject
              ? 'Can you give me one example of how those ' + subject + ' have helped people here?'
              : 'Who saw that second benefit, and what changed for them?',
        };
      }
    }
    if (!prompt && hit.topic === 'change' && /\b(I|my|we)\b/i.test(passage))
      prompt = {
        title: 'What changed along the way?',
        listen:
          'The wording compares an earlier view with a later one. The useful detail is what happened in between.',
        tryNext: 'Which experience changed how you saw it?',
      };
    if (!prompt && hit.topic === 'teamwork' && !/\b(?:no|not|without)\b/i.test(passage))
      prompt = {
        title: 'How did the group work together?',
        listen:
          'The passage credits a shared effort. One concrete contribution would make the division of work clearer.',
        tryNext: 'When did someone else’s contribution change what you were able to do?',
      };
    if (!prompt || passage.length > 300) continue;
    // The timing identifies a passage. Only a reviewer can identify a speaker.
    const quotes = '“' + passage + '”';
    output.push({
      ...prompt,
      weight: joined ? 13 : 8,
      who: cues[first].who,
      range: { start_us: cues[first].start, end_us: cues[last].end },
      passage: quotes,
    });
  }
  return output;
}
