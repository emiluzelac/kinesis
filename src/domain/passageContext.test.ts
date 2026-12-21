import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildAssetReportRevision,
  deserializeWorkspaceBundle,
  serializeWorkspaceBundle,
} from './evidenceRules';
import { evaluationWorkspace } from './evaluationFixtures';
import { findThemes, topics } from './passageContext';
import { readReport } from './reading';
import type { ReportTranscript } from './reportTranscript';
import { wordFindings } from './wordFindings';
import { reportHeading } from './coaching';

function example(): ReportTranscript {
  return {
    speakers: 'unknown',
    automatic: true,
    cues: [
      { start: 0, end: 1e6, source: 'Whisper', text: "I think I've" },
      { start: 1.8e6, end: 3e6, source: 'Whisper', text: 'always liked a challenge.' },
      { start: 3e6, end: 5e6, source: 'Whisper', text: 'Our whole group worked together.' },
    ],
    themes: [
      { first: 0, last: 1, topic: 'challenge' },
      { first: 2, last: 2, topic: 'teamwork' },
    ],
  };
}
test('the encoder compares phrases, skips ambiguous scores and discards the vectors', async () => {
  const t = example();
  const vector = (label: string) => topics.map((topic) => Number(topic === label));
  const hits = await findThemes(t.cues, [], async (texts) =>
    texts.length === topics.length * 2
      ? topics.flatMap((topic) => [vector(topic), vector(topic)])
      : texts.map((line) => (line.startsWith('I think') ? vector('challenge') : topics.map(() => 0.55))),
  );
  assert.deepEqual(hits, [{ first: 0, last: 1, topic: 'challenge' }]);
});
test('a preference and teamwork form one continuous passage without implying a voice or challenging “always”', () => {
  const t = example();
  const [lead] = wordFindings(t, [], []);
  assert.equal(lead.passage, '“' + t.cues.map((c) => c.text).join(' ') + '”');
  assert.equal(lead.who, undefined);
  assert.match(lead.tryNext, /as a team/);
  assert.deepEqual(wordFindings({ ...t, speakers: 'one', automatic: false, themes: [] }, [], []), []);
  t.cues[1].text = 'faced some difficult challenges.';
  assert.ok(!wordFindings(t, [], []).some((l) => /as a team/.test(l.tryNext)));
  t.cues[1].text = 'never liked a challenge.';
  assert.ok(!wordFindings(t, [], []).some((l) => /as a team/.test(l.tryNext)));
});
test('cut, missing time or a marked voice change separates two ideas', () => {
  const t = example();
  const joined = (cuts: number[] = []) => wordFindings(t, cuts, []).some((l) => /as a team/.test(l.tryNext));
  assert.equal(joined([3e6]), false);
  t.cues[2].start = 4.8e6;
  assert.equal(joined(), false);
  t.cues[2].start = 3e6;
  t.automatic = false;
  t.speakers = 'several';
  t.cues.forEach((c, i) => (c.who = i === 2 ? 'other' : 'self'));
  assert.equal(joined(), false);
});
test('the saved report keeps automatic passages through backup and rejects out-of-range context', () => {
  const ws = evaluationWorkspace();
  const asset = ws.assets[0];
  asset.report_transcript = example();
  const saved = buildAssetReportRevision(ws, 'a', 'automatic');
  ws.report_revisions.push(saved);
  assert.equal(reportHeading(readReport(saved).coaching[0]), 'Coaching report');
  assert.ok(deserializeWorkspaceBundle(serializeWorkspaceBundle(ws)).ok);
  asset.report_transcript!.themes![1].last = 3;
  assert.ok(!deserializeWorkspaceBundle(serializeWorkspaceBundle(ws)).ok);
  asset.report_transcript = undefined;
  assert.equal(
    reportHeading(readReport(buildAssetReportRevision(ws, 'a', 'empty')).coaching[0]),
    'Measurements only',
  );
});
