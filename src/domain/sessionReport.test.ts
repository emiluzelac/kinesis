import test from 'node:test';
import assert from 'node:assert/strict';
import { trackFixture, evaluationWorkspace } from './evaluationFixtures';
import { buildAssetReportRevision } from './evidenceRules';
import { linkedRevision, reportFragment, sessionId } from './sessionLink';
import { measurementGaps, gapDuration } from './measurementGaps';
import { wordFindings } from './wordFindings';
import type { SpokenCue } from './reportTranscript';
import { readReport } from './reading';
import { summarizeVoice } from './voice';
import { buildReportHtmlDocument } from '../services/exporter';

const line = (start: number, end: number, text: string, who?: SpokenCue['who']): SpokenCue => ({
  start,
  end,
  text,
  ...(who && { who }),
  source: 'WebVTT',
});
const single = (text: string) => wordFindings({ speakers: 'one', cues: [line(0, 3e6, text)] }, [], []);

test('local links pin one saved version without exposing user-provided identifiers', () => {
  const a = buildAssetReportRevision(evaluationWorkspace(), 'a', 'review');
  const b = { ...a, report_revision_id: 'private/identifier?scope=person', revision_number: 2 };
  assert.equal(sessionId(a), sessionId(b));
  assert.notEqual(reportFragment(a), reportFragment(b));
  assert.match(reportFragment(b), /^#session=[a-f0-9]{12}\.[a-f0-9]{12}$/);
  assert.equal(linkedRevision([b, a], reportFragment(a)), a.report_revision_id);
  assert.equal(linkedRevision([a], reportFragment(b)), null);
  assert.equal(linkedRevision([a], ''), undefined);
});

test('gaps keep precise seeks and separate shoulder, face and track measurements', () => {
  const t = trackFixture();
  const face = { region: 'face', reason: 'face_not_detected' } as const;
  t.unobservable_intervals = [
    { ...face, interval: { start_us: 2049000, end_us: 2082000 } },
    { ...face, interval: { start_us: 2059000, end_us: 2082000 } },
    { ...face, interval: { start_us: 2449000, end_us: 2482000 } },
    {
      region: 'body',
      reason: 'insufficient_visible_duration',
      interval: { start_us: 5619000, end_us: 5852000 },
    },
  ];
  const groups = measurementGaps([t, { ...t, track_id: 'other' }]);
  assert.equal(groups.length, 4);
  assert.equal(groups[0].times.length, 3);
  assert.equal(gapDuration(groups[0].total), '66 ms');
  assert.match(groups[0].detail, /still be visible/);
  assert.match(groups[1].detail, /both shoulders/);
  assert.equal(groups[1].times[0].start_us, 5619000);
  assert.equal(gapDuration(groups[1].total), '233 ms');
});

test('the words explain why a pause matters only within the same continuous statement', () => {
  const w = evaluationWorkspace();
  const cues = [
    line(0, 1e6, "Because we don't know the cost,"),
    line(1.5e6, 3e6, "that's one of the causes of our worries about the budget."),
  ];
  w.assets[0].report_transcript = { speakers: 'one', cues };
  w.analysis_runs[0].voice = summarizeVoice(
    [...'111111111100000111111111111111'].map((s, i) => ({
      start_us: i * 1e5,
      end_us: (i + 1) * 1e5,
      speech: s === '1',
      pitch_hz: null,
      db: -24,
    })),
  );
  const saved = buildAssetReportRevision(w, 'a', 'budget');
  const [moment] = readReport(saved).coaching[0].lessons;
  assert.equal(moment.passage, '“' + cues.map((c) => c.text).join(' ') + '”');
  assert.match(moment.listen, /reason/);
  assert.match(moment.what, /0.5 seconds/);
  assert.match(moment.tryNext, /budget/);
  assert.ok(buildReportHtmlDocument(saved).includes(moment.tryNext));
  const acrossCut = wordFindings({ speakers: 'one', cues }, [1200000], []);
  const unknown = wordFindings({ speakers: 'unknown', cues }, [], []);
  for (const list of [acrossCut, unknown])
    assert.ok(list.every((r) => r.range.end_us <= 1e6 || r.range.start_us >= 1.5e6));
});

test('a missing date is reported only for a short, labeled exchange without a supplied date', () => {
  const ask = line(0, 1e6, 'When will it ship?', 'self');
  const answer = line(1e6, 2e6, 'We need approval.', 'other');
  const reading = (...cues: SpokenCue[]) =>
    wordFindings({ speakers: 'several', cues }, [], []).find((r) => r.title === 'A date is still open');
  assert.match(reading(ask, answer)!.passage, /When will it ship.*We need approval/);
  assert.equal(reading(ask, { ...answer, who: 'self' }), undefined);
  assert.equal(reading(ask, { ...answer, text: 'We need approval by Friday.' }), undefined);
  assert.equal(reading(ask, answer, line(2e6, 3e6, 'Friday.', 'other')), undefined);
});

test('wording guides follow-ups without treating movement, hedging, or negation as deceit', () => {
  assert.match(single('We can ship if finance approves.')[0].tryNext, /finance approves/);
  assert.match(single('I will try to send it.')[0].listen, /effort/);
  assert.match(single('Yes.')[0].listen, /acknowledge/);
  assert.equal(single('We are not worried about the cost.').length, 0);
  assert.equal(single('Not everyone came.').length, 0);
  assert.equal(single('The package arrived.').length, 0);
});
