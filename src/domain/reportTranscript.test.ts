import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluationWorkspace } from './evaluationFixtures';
import {
  buildAssetReportRevision,
  buildSubjectReportRevision,
  serializeWorkspaceBundle,
  deserializeWorkspaceBundle,
} from './evidenceRules';
import { readReport } from './reading';
import { passage, phraseCues, splitCue, wordTime } from './reportTranscript';
import { summarizeVoice } from './voice';
import { buildReportHtmlDocument, buildReportJsonExport } from '../services/exporter';
import type { Cue } from './practice';

const cue = (start: number, end: number, text: string): Cue => ({ start, end, text, source: 'Whisper' });
const gap = { start_us: 1000000, end_us: 1800000 };
const words = [cue(0, 400000, 'I'), cue(400000, 1800000, 'have'), cue(1800000, 2350000, 'a plan.')];
const lines = phraseCues(words, [gap], []);
test('words group into phrases at the measured pause, without guessing a split in a long caption', () => {
  assert.deepEqual(lines, [cue(0, 1000000, 'I have'), words[2]]);
  assert.equal(passage(lines, gap, [], true)?.before, 'I have');
  assert.equal(passage(lines, gap, [1500000], true), undefined);
  assert.equal(passage([cue(0, 2300000, 'I have a plan.')], gap, [], true)?.before, undefined);
  assert.equal(passage(lines, { start_us: 10e6, end_us: 11e6 }, []), undefined);
});
function example() {
  const w = evaluationWorkspace();
  w.analysis_runs[0].voice = summarizeVoice(
    [...('1'.repeat(10) + '0'.repeat(8) + '1'.repeat(45))].map((s, i) => ({
      start_us: i * 100000,
      end_us: (i + 1) * 100000,
      speech: s === '1',
      pitch_hz: null,
      db: -22,
    })),
  );
  w.assets[0].report_transcript = { speakers: 'one', cues: [...lines, cue(5e6, 6e6, 'A <specific> point')] };
  return w;
}
test('a recording review uses only its saved wording and keeps it out of person reports', () => {
  const w = example();
  const saved = buildAssetReportRevision(w, 'a', 'words');
  w.report_revisions.push(saved);
  const subject = buildSubjectReportRevision(w, 'subject-A', 'subject');
  w.report_revisions.push(subject);
  assert.ok(deserializeWorkspaceBundle(serializeWorkspaceBundle(w)).ok);
  w.assets[0].report_transcript = undefined;
  const result = readReport(saved);
  const lesson = result.coaching[0].lessons[0];
  assert.equal(lesson.passage, '“I have”  /  “a plan.”');
  assert.match(lesson.listen, /cannot explain/);
  assert.equal(lesson.tryNext, '');
  const html = buildReportHtmlDocument(saved);
  assert.match(html, /One speaker/);
  assert.ok(result.items.some((r) => r.text.includes('A <specific> point')));
  assert.doesNotMatch(html, /<specific>|answer your own question|Who spoke after|budget/i);
  assert.match(html, /A &lt;specific&gt; point/);
  assert.doesNotMatch(buildReportJsonExport(subject), /<specific>|I have/);
  assert.doesNotMatch(buildReportHtmlDocument(buildAssetReportRevision(w, 'a', 'no words')), /I have/);
});
test('invalid caption timing, mixed sources and empty lines cannot be restored', () => {
  for (const invalid of [
    cue(5e6, 100e6, 'late'),
    cue(5e6, 5e6, 'empty'),
    cue(5e6, 6e6, '  '),
    cue(1, 2, 'out of order'),
    { ...cue(7e6, 8e6, 'other'), source: 'WebVTT' as const },
  ]) {
    const w = example();
    w.assets[0].report_transcript!.cues.push(invalid);
    assert.equal(deserializeWorkspaceBundle(serializeWorkspaceBundle(w)).ok, false);
  }
});

test('splitting needs a real word boundary or an explicit time inside the caption', () => {
  const line = { ...cue(0, 2350000, 'I have a plan.'), who: 'other' as const };
  assert.equal(wordTime(line, 7, words), 1800000);
  assert.equal(wordTime({ ...line, text: 'I made a plan.' }, 7, words), undefined);
  assert.equal(wordTime(line, 7, []), undefined);
  const pair = splitCue(line, 7, 1750000);
  assert.deepEqual(pair, [
    { ...line, end: 1750000, text: 'I have' },
    { ...line, start: 1750000, text: 'a plan.' },
  ]);
  for (const at of [0, 2350000, NaN, -1, 3000000]) assert.equal(splitCue(line, 7, at), undefined);
  for (const offset of [0, 4, 70]) assert.equal(splitCue(line, offset, 1e6), undefined);
});
