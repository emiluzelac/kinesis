import { contextualFindings } from './passageContext';
import type { ReportTranscript, SpokenCue } from './reportTranscript';
import type { TimeIntervalUs } from './schema';

type Reading = { title: string; listen: string; tryNext: string; weight: number };
const quote = (s: string) => '“' + s.trim() + '”';
const clean = (s: string) => s.trim().replace(/[,.:;?!]+$/, '');

// Each rule needs a visible phrase in the quoted text. Describe the scope of
// that phrase, never a person's motives or the truth of the underlying claim.
function interpret(line: string): Reading | undefined {
  const limit = line.match(
    /\b(?:I|we) (?:do not|don['’]t|cannot|can['’]t) (?:know|say|tell|predict|explain|confirm|guarantee|be sure)\b/i,
  );
  const negated = /\b(?:no|not|never|without|don['’]t) (?:really )?(?:a |any )?(?:worr|concern)/i.test(line);
  const concern = negated
    ? null
    : line.match(
        /\b(?:worr(?:y|ies|ied)|concerns?|concerned) (?:is |are )?(?:about |with )([^,.!?;]{3,80})(?=[,.!?;]|$)/i,
      );
  const causal = line.match(/\b(?:because|causes? of|leads? to|as a result|which is why)\b/i);
  if (concern && causal && limit && limit.index! < concern.index! && causal.index! < concern.index!) {
    const topic = clean(concern[1]);
    const part = line.match(/\bone of (?:the |our )?(?:causes|reasons|factors)\b/i);
    return {
      title: 'What’s behind the concern?',
      listen:
        'The speaker connects what they can’t explain to a concern about ' +
        topic +
        '. ' +
        (part
          ? 'The phrase ' + quote(part[0]) + ' leaves open what else contributes to that concern.'
          : 'The next thing to establish is whether a problem has already occurred or the speaker is describing a risk.'),
      tryNext: part
        ? 'You said “' + part[0] + '.” What else worries you about ' + topic + '?'
        : 'What have you seen so far that raises concerns about ' + topic + '?',
      weight: 10,
    };
  }
  const condition = line.match(/\b(?:only if|provided that|as long as|unless|if)\s+([^,.;!?]{3,85})/i);
  if (
    condition &&
    /\b(?:can|could|will|would|agree|yes|able|ready)\b|['’]ll\b/i.test(line) &&
    !/\b(?:wonder|know|see|check|ask) if\b/i.test(line)
  ) {
    return {
      title: 'A condition in the wording',
      listen:
        'Keep ' +
        quote(condition[0]) +
        ' attached to the statement. The outcome depends on whether that condition is met.',
      tryNext: 'How will we know whether ' + clean(condition[1]) + '?',
      weight: 9,
    };
  }
  const comparison = line.match(
    /\bmore like\s+([^.!?]{2,65}?)\s+than\s+(?:it is |it['’]s )?(?:like )?([^.!?]{2,65})/i,
  );
  if (comparison && !/\bnot (?:a (?:little )?bit )?more like/i.test(line))
    return {
      title: 'What the comparison leaves open',
      listen:
        'The speaker uses ' + quote(comparison[1]) + ' to explain the idea. Ask where the comparison holds and where it breaks down.',
      tryNext: 'What does ' + quote(comparison[1]) + ' capture that ' + quote(comparison[2]) + ' misses?',
      weight: 8,
    };
  if (limit && /,?\s+right\?$/i.test(line))
    return {
      title: 'What would “yes” mean here?',
      listen:
        'The line ends with “right?” A yes here could simply mean “I follow you.” Ask what the speaker knows before accepting the full claim.',
      tryNext: 'Which part can you explain today, and where does your understanding stop?',
      weight: 7,
    };
  if (limit)
    return {
      title: 'The limits of what’s known',
      listen:
        quote(limit[0]) +
        ' puts a limit on this claim. Ask which part is still open before treating the whole subject as unknown.',
      tryNext: 'What have you been able to verify so far, and where does the evidence stop?',
      weight: 7,
    };
  const broad = line.match(
    /\b(?:everyone|everybody|the whole (?:industry|field|team)|no one|nobody)\b/i,
  );
  if (
    broad &&
    !line.endsWith('?') &&
    !/\b(?:not|hardly) (?:everyone|everybody|always|the whole)\b/i.test(line)
  )
    return {
      title: 'How far does the claim reach?',
      listen:
        quote(broad[0]) +
        ' makes a broad claim. One example could illustrate it. To judge how far it holds, you need to know which cases were checked.',
      tryNext: 'Which examples did you check before saying ' + quote(broad[0]) + '?',
      weight: 6,
    };
  const commitment = line.match(/^(?:yes[, ]+|okay[, ]+)?(?:we|I)(?: will|['’]ll)\s+([^,.!?;]{2,80})/i);
  if (commitment && !line.endsWith('?') && !/^(?:not|never)\b/i.test(commitment[1])) {
    const tentative = /^(?:try|aim|hope|see if|do (?:my|our) best)\b/i.test(commitment[1]);
    return {
      title: tentative ? 'An intention to try' : 'Check the next step',
      listen:
        quote(commitment[0]) +
        (tentative
          ? ' promises an effort. The outcome is still open.'
          : ' describes a future action. A concrete sign of completion would make it easier to follow up.'),
      tryNext: tentative
        ? 'What would have to happen for you to commit to the result?'
        : 'How will we know when that step is complete?',
      weight: 8,
    };
  }
  if (concern)
    return {
      title: 'A stated concern',
      listen:
        'The words name ' + quote(concern[1]) + ' as a concern. The level of risk still needs evidence.',
      tryNext: 'What have you seen that makes ' + clean(concern[1]) + ' a concern?',
      weight: 6,
    };
  const uncertain = line.match(
    /\b(?:maybe|might|perhaps|possibly|probably|we hope|I hope)\b/i,
  );
  if (uncertain && !line.endsWith('?'))
    return {
      title: 'How certain is the statement?',
      listen:
        'Dropping ' +
        quote(uncertain[0]) +
        ' when you repeat this line would make it sound more certain. Keep the qualification in your summary.',
      tryNext: 'What would make you more certain about that?',
      weight: 5,
    };
  if (/^(?:yes|yeah|okay|ok|sure|right)[.!]?$/i.test(line))
    return {
      title: 'What does the answer cover?',
      listen:
        quote(line) +
        ' on its own leaves the next action unspecified. Someone can acknowledge a point without agreeing to carry it out.',
      tryNext: 'How would you like to take this forward?',
      weight: 4,
    };
}

export type Highlight = Reading & { range: TimeIntervalUs; passage: string; who?: SpokenCue['who'] };

export function wordFindings(transcript: ReportTranscript, cuts: number[], pauses: TimeIntervalUs[]) {
  const candidates: Highlight[] = contextualFindings(transcript,cuts);
  const { cues, speakers } = transcript;
  for (let i = 0; i < cues.length; i++) {
    const first = cues[i];
    const reply = cues[i + 1];
    // A missing date in an attributed reply is a narrow, checkable omission.
    // Do not imply someone dodged the question, or ignore their next sentence.
    if (
      first.who &&
      reply?.who &&
      first.who !== reply.who &&
      first.text.length + reply.text.length <= 280 &&
      /^when\b.*\?$/i.test(first.text) &&
      /\b(?:need|pending|waiting|depends|approval)\b/i.test(reply.text) &&
      !/\b(?:today|tomorrow|tonight|soon|now|later|when|after|before|once|until|by|as soon as|next|week|month|year|days?|hours?|monday|tuesday|wednesday|thursday|friday|saturday|sunday|january|february|march|april|may|june|july|august|september|october|november|december)\b|\d/i.test(
        reply.text,
      ) &&
      (i + 2 === cues.length || cues[i + 2].who === first.who) &&
      reply.start >= first.end &&
      reply.start - first.end < 4e6 &&
      reply.end - first.start < 15e6 &&
      !cuts.some((t) => t > first.start && t < reply.end)
    ) {
      const you = first.who === 'self';
      candidates.push({
        title: 'A date is still open',
        passage:
          (you ? 'You ' : 'Them ') + quote(first.text) + (you ? '   Them ' : '   You ') + quote(reply.text),
        range: { start_us: first.start, end_us: reply.end },
        listen:
          'The question asks when. This reply gives no date. Agreeing on when to check back would give both people a next step.',
        tryNext: 'When will we know enough to set a date?',
        weight: 10,
      });
    }
    // Only combine consecutive lines attributed to one speaker. Never infer
    // turns from the face count, punctuation or proximity in the soundtrack.
    let j = i;
    let line = first.text;
    while ((speakers === 'one' || first.who) && j + 1 < cues.length && j - i < 4 && !/[.!?]$/.test(line)) {
      const next = cues[j + 1];
      if (
        next.who !== first.who ||
        next.start < cues[j].end ||
        next.start - cues[j].end > 1.25e6 ||
        next.end - first.start > 12e6 ||
        line.length + next.text.length > 320 ||
        cuts.some((t) => t > first.start && t < next.end)
      )
        break;
      line += ' ' + next.text;
      j++;
    }
    const range = { start_us: first.start, end_us: cues[j].end };
    if (
      line.length > 320 ||
      range.end_us - first.start > 12e6 ||
      cuts.some((t) => t > range.start_us && t < range.end_us)
    )
      continue;
    const reading = interpret(line);
    if (!reading) continue;
    const pause = pauses.some((p) => p.start_us >= first.start && p.end_us <= range.end_us);
    candidates.push({
      ...reading,
      weight: reading.weight + Number(pause),
      range,
      passage: quote(line),
      who: first.who,
    });
  }
  const chosen: Highlight[] = [];
  for (const row of candidates.sort((a, b) => b.weight - a.weight)) {
    if (
      chosen.some(
        (c) =>
          c.title === row.title ||
          (c.range.start_us < row.range.end_us && c.range.end_us > row.range.start_us),
      )
    )
      continue;
    chosen.push(row);
    if (chosen.length === 4) break;
  }
  return chosen;
}
