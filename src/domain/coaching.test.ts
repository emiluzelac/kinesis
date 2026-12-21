import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluationWorkspace } from './evaluationFixtures';
import {
  buildAssetReportRevision,
  deserializeWorkspaceBundle,
  serializeWorkspaceBundle,
} from './evidenceRules';
import { readReport } from './reading';
import { questionLesson, pauseText } from './coaching';
import { summarizeVoice } from './voice';
import { buildReportHtmlDocument, buildReportJsonExport } from '../services/exporter';
import { buildReportPdf } from '../services/pdfReport';
import { needsAudioReview } from '../services/audioReview';

function speech(pattern: string) {
  return [...pattern].map((flag, i) => ({
    start_us: i * 100000,
    end_us: (i + 1) * 100000,
    speech: flag === '1',
    db: -32,
    pitch_hz: null,
  }));
}
const example = speech('11100000111100000000111000');
test('reports show the same measurements on screen and in downloads from the saved version alone', async () => {
  const w = evaluationWorkspace();
  w.analysis_runs[0].voice = summarizeVoice(example);
  const saved = buildAssetReportRevision(w, 'a', 'saved');
  w.report_revisions.push(saved);
  const first = readReport(saved).coaching[0];
  assert.equal(first.pauses.length, 2);
  assert.equal(first.lessons[0].range.start_us, 1200000);
  assert.match(first.lessons[0].what, /0.8 seconds/);
  assert.match(first.lessons[0].title, /gap in detected speech/);
  w.analysis_runs[0].voice = summarizeVoice([], 'missing');
  const html = buildReportHtmlDocument(saved, w);
  for (const gap of first.pauses) assert.ok(html.includes(pauseText(gap)));
  assert.equal(first.lessons[0].tryNext, '');
  assert.ok(html.includes(first.lessons[0].what));
  assert.doesNotMatch(html, /Likely speech|Measure the break|Try this|Ask next/i);
  assert.equal(JSON.parse(buildReportJsonExport(saved, w)).coaching[0].opening, first.opening);
  assert.ok((await buildReportPdf(saved)).size > 1000);
  assert.ok(deserializeWorkspaceBundle(serializeWorkspaceBundle(w)).ok);
});
test('a cut never becomes a coaching pause and missing audio never becomes silence', () => {
  const w = evaluationWorkspace();
  w.observations = [];
  w.analysis_runs[0].voice = summarizeVoice(example, 'measured', 2600000, [1800000]);
  const draft = () => readReport(buildAssetReportRevision(w, 'a', 'saved')).coaching[0];
  assert.equal(draft().pauses.length, 1);
  assert.equal(draft().pauses[0].start_us, 300000);
  w.analysis_runs[0].voice = summarizeVoice([], 'missing');
  assert.equal(draft().lessons.length, 0);
  assert.match(draft().opening, /no audio track/);
  w.analysis_runs[0].completion_state = 'manual_coding';
  assert.equal(draft(), undefined);
});
test('old summaries retain their one known pause and corrupt new timelines cannot be restored', () => {
  const w = evaluationWorkspace();
  const summary = summarizeVoice(example);
  w.analysis_runs[0].voice = summary;
  const { pauses } = summary;
  delete summary.pauses;
  assert.ok(deserializeWorkspaceBundle(serializeWorkspaceBundle(w)).ok);
  const old = readReport(buildAssetReportRevision(w, 'a', 'old')).coaching[0];
  assert.equal(old.pauses.length, 1);
  assert.ok(old.timingNote);
  for (const invalid of [[pauses![0]], pauses!.slice().reverse(), [pauses![0], pauses![0]]]) {
    summary.pauses = invalid;
    assert.equal(deserializeWorkspaceBundle(serializeWorkspaceBundle(w)).ok, false);
  }
});
test('only reviewed wording supports a question-specific exercise', () => {
  assert.equal(questionLesson('I never agreed to that.'), undefined);
  assert.match(questionLesson('Can we deliver it?')!.title, /yes or no/);
  assert.match(questionLesson('What changed? How soon?')!.title, /each question/);
  const w = evaluationWorkspace();
  const note = w.observations[0];
  note.source_category = 'participant_statement';
  note.transcript_source = {
    speaker_label: 'Guest',
    verbatim_quote: 'How do we handle <delays>?',
    transcript_ref: 'meeting',
  };
  const draft = () => buildAssetReportRevision(w, 'a', 'feedback');
  assert.equal(readReport(draft()).coaching[0].lessons[0].title, 'Follow the answer');
  assert.doesNotMatch(buildReportHtmlDocument(draft()), /<delays>/);
  note.review_status = 'rejected';
  assert.equal(readReport(draft()).coaching[0].lessons.length, 0);
});
test('long recordings keep video tracking until either full-run limit is exceeded', () => {
  const w = evaluationWorkspace();
  const a = w.assets[0];
  a.media_properties.frame_count_estimate = 9000;
  assert.equal(needsAudioReview(a), false);
  a.media_properties.frame_count_estimate = 9001;
  assert.equal(needsAudioReview(a), false);
  a.media_properties.frame_count_estimate = 54000;
  assert.equal(needsAudioReview(a), false);
  a.media_properties.frame_count_estimate++;
  assert.equal(needsAudioReview(a), true);
  a.media_properties.frame_count_estimate = 1800;
  a.media_properties.duration_us = 1800e6;
  assert.equal(needsAudioReview(a), false);
  a.media_properties.duration_us++;
  assert.equal(needsAudioReview(a), true);
});

test('an extended audio gap is not evidence of intent or the cause of a break', () => {
  const w = evaluationWorkspace();
  w.analysis_runs[0].voice = summarizeVoice(speech('111' + '0'.repeat(135) + '111'));
  const brief = readReport(buildAssetReportRevision(w, 'a', 'gap')).coaching[0];
  assert.equal(brief.lessons[0].tryNext, '');
  assert.doesNotMatch(brief.lessons[0].listen, /mute|breath|hesitation/);
  assert.match(brief.lessons[0].what, /13.5 seconds/);
  assert.doesNotMatch(brief.lessons[0].listen, /your own question/);
});
