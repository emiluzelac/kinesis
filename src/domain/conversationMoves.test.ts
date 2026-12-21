import { summarizeVoice } from './voice';
import { draftCoaching } from './coaching';
import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluationWorkspace } from './evaluationFixtures';
import {
  buildAssetReportRevision,
  deserializeWorkspaceBundle,
  serializeWorkspaceBundle,
} from './evidenceRules';
import { fromYourSide, mirrorOf, readConversation } from './conversationMoves';
import { readReport } from './reading';
import { switchSpeaker, type Speaker, type SpokenCue } from './reportTranscript';
import { buildReportHtmlDocument, buildReportJsonExport } from '../services/exporter';
import { buildReportPdf } from '../services/pdfReport';

// Each line lasts two seconds and starts where the previous one ended, plus any silence given.
function script(...lines: [Speaker, string, number?][]) {
  let at = 0;
  return lines.map(([who, text, silence = 0]): SpokenCue => {
    const start = at + silence * 1e6;
    at = start + 2e6;
    return { who, text, start, end: at, source: 'WebVTT' };
  });
}
const read = (cues: SpokenCue[], pauses: { start_us: number; end_us: number }[] = [], cuts: number[] = []) =>
  readConversation({ speakers: 'several', cues }, pauses, cuts, true);

test('an obstacle that went unanswered becomes a mirror in their own words', () => {
  const c = read(
    script(
      ['other', 'Honestly, the timing is tough for us.'],
      ['self', 'Okay. So can we get it signed by Friday?'],
    ),
  )!;
  assert.equal(c.openings.length, 1);
  assert.equal(c.openings[0].move, 'mirror');
  assert.equal(c.openings[0].instead, '“The timing is tough?” Then stay quiet.');
  assert.match(c.headline, /concern/);
  assert.match(c.next!, /you said the timing is tough/);
});

test('a reply that mirrors, labels, asks or simply listens is not a missed opening', () => {
  for (const reply of [
    'The timing is tough?',
    'It sounds like January is a bad month.',
    'What makes it so difficult?',
    'Tough in what way, if I can ask that?',
    'Mm-hmm.',
  ])
    assert.deepEqual(
      read(script(['other', 'The timing is tough for us.'], ['self', reply]))!.openings.map((o) => o.move),
      [],
      reply,
    );
  for (const statement of ['That is not a problem.', 'No problem at all.', 'Is the budget tight?'])
    assert.equal(
      read(script(['other', statement], ['self', 'I will send the contract today.']))!.openings.length,
      0,
    );
});

test('stacked questions keep the open one, using the words that were asked', () => {
  const c = read(
    script(
      ['self', 'What would make this work for you? Is it the price?'],
      ['other', 'I mean, price is part of it.'],
    ),
  )!;
  assert.equal(c.openings[0].move, 'stacked');
  assert.equal(c.openings[0].instead, '“What would make this work for you?” Then wait.');
  assert.deepEqual(c.habits.find((h) => h.name.startsWith('Open'))!.value, '1 and 1');
});

test('a filled silence needs a pause measured between the two lines and no cut', () => {
  const cues = script(
    ['self', 'What is holding this up?'],
    ['self', 'I can move the date if that helps.', 1.2],
    ['other', 'Sure.'],
  );
  const pause = [{ start_us: 2e6, end_us: 3.2e6 }];
  const c = read(cues, pause)!;
  assert.equal(c.openings[0].move, 'wait');
  assert.match(c.openings[0].why, /1\.2 seconds/);
  assert.equal(c.habits.at(-1)!.value, '1.2 s');
  // Caption gaps alone, a cut inside the pause, or a pause elsewhere are not evidence of waiting.
  for (const [pauses, cuts] of [
    [[], []],
    [pause, [2.5e6]],
    [[{ start_us: 5.3e6, end_us: 6e6 }], []],
  ] as const)
    assert.notEqual(read(cues, [...pauses], [...cuts])!.openings[0]?.move, 'wait');
});

test('a recording with edits never claims that every wait was short', () => {
  const cues = script(['self', 'What is holding this up?'], ['other', 'Legal has not finished.']);
  assert.equal(read(cues)!.habits.at(-1)!.value, 'Under 0.5 s');
  assert.ok(!read(cues, [], [2e6])!.habits.some((h) => h.name.startsWith('Longest')));
});

test('a long gap between captions never joins two lines into one exchange', () => {
  const c = read(
    script(['other', 'The budget is tight.'], ['self', 'Here is the next slide for everyone.', 9]),
  )!;
  assert.equal(c.openings.length, 0);
});

test('“you’re right” asks for a summary and “that’s right” does not', () => {
  const c = read(
    script(
      ['other', 'January is a hard month for us.'],
      ['self', 'What makes it hard?'],
      ['other', 'You’re right. Let me think about it.'],
      ['self', 'Great, I will send the paperwork.'],
    ),
  )!;
  assert.deepEqual(
    c.openings.map((o) => o.move),
    ['right'],
  );
  assert.match(c.openings[0].instead, /It sounds like January is a hard month/);
  const agreed = read(script(['other', 'That’s right.'], ['self', 'Great, I will send the paperwork.']))!;
  assert.equal(agreed.openings.length, 0);
});

test('a yes-or-no question is only raised when the answer was short', () => {
  const short = read(script(['self', 'Can we sign by Friday?'], ['other', 'Maybe.']))!;
  assert.equal(short.openings[0].instead, '“What would it take to sign by Friday?”');
  assert.match(short.openings[0].why, /one word/);
  const long = read(
    script(
      ['self', 'Can we sign by Friday?'],
      ['other', 'If legal finishes the review on Thursday, then yes.'],
    ),
  )!;
  assert.equal(long.openings.length, 0);
});

test('what worked quotes the answer that followed', () => {
  const c = read(
    script(
      ['self', 'It seems like you have been burned by a switch before.'],
      ['other', 'You have no idea. Last year we were down for two days and I had to explain it.'],
    ),
  )!;
  assert.match(c.worked!.text, /Last year we were down for two days/);
  assert.match(c.headline, /room to talk/);
  assert.equal(c.habits.find((h) => h.name === 'Labels')!.value, '1');
  assert.equal(c.share.self + c.share.other, 100);
});

test('at most three openings, one of each kind first, in the order they happened', () => {
  const c = read(
    script(
      ['self', 'Can you do Monday?'],
      ['other', 'No.'],
      ['self', 'Can you do Tuesday? Who will attend?'],
      ['other', 'The budget is tight.'],
      ['self', 'Let me show you the new dashboard.'],
      ['other', 'We are worried about support.'],
      ['self', 'It also comes in blue.'],
    ),
  )!;
  assert.equal(c.openings.length, 3);
  assert.deepEqual(new Set(c.openings.map((o) => o.move)), new Set(['closed', 'stacked', 'mirror']));
  const starts = c.openings.map((o) => o.range.start_us);
  assert.deepEqual(
    starts,
    [...starts].sort((a, b) => a - b),
  );
});

test('mirrors stay short and are spoken from the listener’s side', () => {
  assert.equal(fromYourSide("I'm worried about my team"), 'you’re worried about your team');
  assert.equal(fromYourSide('I was stuck'), 'you were stuck');
  assert.equal(mirrorOf('we are really worried about the January bill'), 'The January bill?');
  assert.equal(mirrorOf("I can't get my boss to sign off on it"), "Can't get your boss?");
  assert.equal(mirrorOf('your price is too high'), 'Too high?');
  assert.equal(mirrorOf("they can't do anything for it"), "Can't do anything?");
});

test('one voice, unmarked lines or a missing side never produce conversation coaching', () => {
  const cues = script(['other', 'The timing is tough.'], ['self', 'Can we sign by Friday?']);
  const bare = cues.map(({ who: _, ...c }) => c);
  assert.equal(readConversation({ speakers: 'one', cues }, [], [], true), undefined);
  assert.equal(readConversation({ speakers: 'unknown', cues: bare }, [], [], true), undefined);
  assert.equal(readConversation({ speakers: 'several', cues: cues.slice(1) }, [], [], true), undefined);
});

test('a speaker mark carries to the next change and can be undone', () => {
  const cues = script(['self', 'a'], ['self', 'b'], ['self', 'c'], ['self', 'd']);
  const who = (c: SpokenCue[]) => c.map((x) => x.who![0]).join('');
  const one = switchSpeaker(cues, 1);
  assert.equal(who(one), 'sooo');
  const two = switchSpeaker(one, 3);
  assert.equal(who(two), 'soos');
  assert.equal(who(switchSpeaker(two, 1)), 'ssss');
  assert.equal(who(cues), 'ssss');
});

test('saved speaker marks survive a backup, reach every download and escape their text', async () => {
  const w = evaluationWorkspace();
  w.assets[0].report_transcript = {
    speakers: 'several',
    cues: script(['other', 'The <b>timing</b> is tough for us.'], ['self', 'Can we sign by Friday?']),
  };
  const saved = buildAssetReportRevision(w, 'a', 'marked');
  w.report_revisions.push(saved);
  assert.ok(deserializeWorkspaceBundle(serializeWorkspaceBundle(w)).ok);
  const coach = readReport(saved).coaching[0];
  assert.ok((await buildReportPdf(saved)).size > 1000);
  assert.equal(coach.conversation!.openings[0].move, 'mirror');
  assert.match(coach.transcriptLabel!, /marked who said each line/);
  const html = buildReportHtmlDocument(saved);
  assert.ok(html.includes('Say this instead'));
  assert.ok(html.indexOf(coach.conversation!.headline) < html.indexOf('Measurements and movement'));
  assert.doesNotMatch(html, /<b>timing/);
  assert.ok(JSON.parse(buildReportJsonExport(saved)).coaching[0].conversation.openings.length);
  (w.assets[0].report_transcript!.cues[0] as { who: string }).who = 'judge';
  assert.equal(deserializeWorkspaceBundle(serializeWorkspaceBundle(w)).ok, false);
});

test('edits break both sides of an exchange, including within a single caption', () => {
  const across = (first: string, second: string) =>
    read(script(['other', first], ['self', second]), [], [2e6])!;
  const missed = across('Our budget is tight.', 'Let me show you the dashboard.');
  assert.deepEqual(missed.openings, []);
  assert.equal(missed.next, undefined);
  assert.equal(across('Try the chicken.', 'Chicken?').habits[0].value, '0');
  assert.deepEqual(across('You’re right.', 'I will send the contract.').openings, []);
  assert.equal(
    read(
      script(
        ['self', 'What happened?'],
        ['other', 'Here is the full account of what we did on the very first day.'],
      ),
      [],
      [2e6],
    )!.worked,
    undefined,
  );
  const pair = script(['self', 'Will you join?'], ['self', 'How was your trip?'], ['other', 'Excellent.']);
  assert.equal(read(pair)!.openings[0].move, 'stacked');
  assert.deepEqual(read(pair, [], [2e6])!.openings, []);
  const straddled = script(['self', 'Will you join? How was your trip?'], ['other', 'Excellent.']);
  assert.deepEqual(read(straddled, [], [1e6])!.openings, []);
  assert.equal(read(straddled, [], [1e6])!.share.self, read(straddled)!.share.self);
  const after = read(
    script(
      ['other', 'Our budget is tight.'],
      ['self', 'What changed?'],
      ['other', 'You’re right.'],
      ['self', 'I can send the contract.'],
    ),
    [],
    [4e6],
  )!;
  assert.equal(after.openings[0].move, 'right');
  assert.doesNotMatch(after.openings[0].instead, /budget/);
});

test('missing speaker labels, overlapping captions and long breaks stop comparison', () => {
  const cues = script(
    ['other', 'Our budget is tight.'],
    ['self', 'I see.'],
    ['self', 'Let me change the subject.'],
  );
  delete cues[1].who;
  assert.deepEqual(read(cues)!.openings, []);
  const overlap = script(['self', 'Can we sign by Friday?'], ['other', 'Maybe.']);
  overlap[1].start -= 1e6;
  assert.deepEqual(read(overlap)!.openings, []);
  assert.equal(read(script(['other', 'We had chicken.'], ['self', 'Chicken?', 9]))!.habits[0].value, '0');
});

test('a ceiling on waiting requires complete audio and the full pause list', () => {
  const asset = evaluationWorkspace().assets[0];
  asset.report_transcript = {
    speakers: 'several',
    cues: script(['self', 'What did you do?'], ['other', 'I agreed.']),
  };
  const voice = { ...summarizeVoice([]), measured_us: asset.media_properties.duration_us, speech_us: 3e6 };
  const habits = (sound: typeof voice) =>
    draftCoaching(asset, 'run', sound, [], [], () => '', []).conversation!.habits;
  assert.equal(habits(voice).at(-1)!.value, 'Under 0.5 s');
  for (const partial of [
    { measured_us: voice.measured_us - 1 },
    { pauses: undefined },
    { pause_count: 1 },
    { speech_us: 0 },
    { activity: [1, null] },
  ])
    assert.ok(!habits({ ...voice, ...partial }).some((h) => h.value === 'Under 0.5 s'));
  asset.report_transcript.cues[1].start += 1e6;
  const gap = { start_us: 2e6, end_us: 3e6 };
  const measured = habits({ ...voice, measured_us: 4e6, pauses: [gap], pause_count: 1, longest_pause: gap });
  assert.equal(measured.at(-1)!.value, '1.0 s');
  assert.match(measured.at(-1)!.name, /measured/i);
});

test('topic introductions, clarifications and short factual answers do not earn warnings', () => {
  for (const [ask, reply] of [
    [
      "Do you know about some way or else? Some way that doesn't have chicken or beef?",
      "Yes, there's a vegetarian restaurant near my house.",
    ],
    [
      'Okay, what about the tables? Do they have table cloths or do they not have table cloths?',
      "There's no table cloths, and the tables are a little bit low.",
    ],
    ['What about the price of the food? Is it expensive or is it cheap?', "It's very cheap."],
    ['How about delivery? Can you deliver by Monday?', 'Yes.'],
    ['What about Tuesday? Or is that bad?', 'Tuesday is fine.'],
    ['Is it here? Is it here?', 'Yes.'],
    ['Does the store open at nine?', 'Yes.'],
    ['Is the call Tuesday or Wednesday?', 'Tuesday.'],
  ])
    assert.deepEqual(read(script(['self', ask], ['other', reply]))!.openings, [], ask);
  for (const ask of [
    'Did the owner of the car see what happened? Did you damage the car?',
    'What about the price? Can you deliver on Monday?',
    'Can you attend? What should I prepare?',
    'Who will sign? Who will pay?',
  ])
    assert.equal(read(script(['self', ask], ['other', 'Let me check.']))!.openings[0]?.move, 'stacked', ask);
});

test('credit a mirror with the concrete detail that followed', () => {
  const c = read(
    script(
      ['other', 'There is a chicken restaurant near my house.'],
      ['self', 'Chicken.'],
      [
        'other',
        'Yeah, they have lots of different types of chicken. They have fried chicken, baked chicken, broiled chicken, and so on.',
      ],
    ),
  )!;
  assert.match(c.worked!.text, /fried chicken, baked chicken/);
  assert.match(c.worked!.text, /repeat/i);
  assert.doesNotMatch(c.worked!.text, /Do more of that/);
});

test('do not reopen resolved, vague or already explored obstacles', () => {
  for (const [statement, reply] of [
    ["I won a place because it's quite difficult to get.", 'Congratulations on finishing it.'],
    ['Our budget was tight, but we solved it.', 'Now let me show you the dashboard.'],
    ['Our budget is tight.', 'Would a smaller budget help?'],
    ['We are worried about staffing.', 'Can we arrange extra staffing?'],
  ]) {
    const c = read(script(['other', statement], ['self', reply]))!;
    assert.deepEqual(c.openings, [], statement);
    assert.equal(c.next, undefined, statement);
  }
  const c = read(
    script(
      ['other', 'Our budget is tight.'],
      ['self', 'Let me show you the dashboard.'],
      ['other', 'We resolved the budget issue.'],
    ),
  )!;
  assert.equal(c.next, undefined);
});

test('a full answer to both topics and a repeated filler are poor practice targets', () => {
  const both = read(
    script(
      ['self', 'Who handles shipping? Who handles billing?'],
      ['other', 'Lena handles shipping and Mike handles billing.'],
    ),
  )!;
  assert.deepEqual(both.openings, []);
  const filler = read(
    script(
      ['self', 'How did the meeting go?'],
      ['other', 'Well, well, you know, um, well, you know, I mean, well, you know.'],
    ),
  )!;
  assert.equal(filler.worked, undefined);
  const story = read(
    script(['self', 'Did you finish the race? Did you meet the team?'], ['other', 'I left early.']),
  )!;
  assert.match(story.openings[0].instead, /What happened next/);
  assert.match(story.openings[0].instead, /Did you meet the team/);
});

test('a topic followed by a choice is a single request even with a pause in between', () => {
  const cues = script(
    ['self', 'What about Tuesday?'],
    ['self', 'Or is that bad?', 1],
    ['other', 'Tuesday is fine.'],
  );
  assert.deepEqual(read(cues, [{ start_us: 2e6, end_us: 3e6 }])!.openings, []);
});

test('changing just a split line preserves later speaker changes', () => {
  const cues = script(
    ['other', 'Yesterday.'],
    ['other', 'What happened?'],
    ['other', 'I was at home', 1],
    ['self', 'When?'],
  );
  const next = switchSpeaker(cues, 1, true);
  assert.deepEqual(
    next.map((c) => c.who),
    ['other', 'self', 'other', 'self'],
  );
  assert.deepEqual(switchSpeaker(next, 1, true), cues);
});
