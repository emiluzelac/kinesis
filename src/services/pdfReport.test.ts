import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { buildAssetReportRevision } from '../domain/evidenceRules';
import { evaluationWorkspace, observationFixture } from '../domain/evaluationFixtures';
import { readReport } from '../domain/reading';
import { summarizeVoice } from '../domain/voice';
import { buildPracticePdf, buildReportPdf } from './pdfReport';
import type { ReportAssets } from './pdfLayout';

function weight(name: string) {
  return new Uint8Array(
    readFileSync(new URL('../../public/assets/dm-sans-' + name + '.ttf', import.meta.url)),
  ).buffer;
}
const assets: ReportAssets = { fonts: [weight('regular'), weight('bold')] };
const poppler = spawnSync('pdftotext', ['-v']).status === 0;
async function extract(pdf: Blob) {
  const result = spawnSync('pdftotext', ['-layout', '-', '-'], {
    input: Buffer.from(await pdf.arrayBuffer()),
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout
    .split('\f')
    .filter((page) => page.trim())
    .map((p) => p.replace(/\s+/g, ' '));
}

test('the PDF uses saved tracks, embeds both DM Sans weights and links the research', async () => {
  const w = evaluationWorkspace();
  const saved = buildAssetReportRevision(w, 'a', 'saved');
  w.subjects[0].alias = 'later change';
  const lesson = readReport(saved).coaching[0].lessons[0];
  assert.equal(lesson.subject, 'Subject A · track-a');
  assert.equal(lesson.skill, 'context');
  const pdf = buildReportPdf(saved, assets);
  const body = Buffer.from(await pdf.arrayBuffer()).toString('latin1');
  assert.equal(body.match(/\/FontFile2 /g)?.length, 2);
  assert.ok(body.includes('https://doi.org/10.1146/annurev-psych-010418-103145'));
  assert.match(body, /\/Dest \[/);
  if (poppler) {
    const pages = await extract(pdf);
    assert.match(pages[0], /Session [0-9a-f]{12} .*Subject A · track-a/);
    assert.doesNotMatch(pages.join(' '), /later change/);
    assert.doesNotMatch(pages.join(' '), /Practice at|Lesson 01|Try this|Original media included/);
    assert.match(pages[0], /Movement in the video/);
    assert.ok(pages.at(-1)?.includes('Research sources'));
  }
});

test('long notes and all pauses survive page breaks without filler exercises', { skip: !poppler }, async () => {
  const w = evaluationWorkspace();
  const bins = [...('111100000000'.repeat(49) + '111')].map((s, i) => ({
    start_us: i * 100000,
    end_us: (i + 1) * 100000,
    db: -25,
    pitch_hz: null,
    speech: s === '1',
  }));
  w.analysis_runs[0].voice = summarizeVoice(bins);
  w.observations.push(
    {
      ...observationFixture('note', 'a', 'track-a', 'human_annotation'),
      plain_description: 'StartOfNote ' + 'Timing matters. '.repeat(590) + 'EndOfNote',
    },
    {
      ...observationFixture('rejected', 'a', 'track-a', 'human_annotation'),
      review_status: 'rejected',
      plain_description: 'DoNotExport',
    },
  );
  const report = buildAssetReportRevision(w, 'a', 'test');
  const pages = await extract(buildReportPdf(report, assets));
  const text = pages.join(' ');
  assert.match(text, /StartOfNote.*EndOfNote/);
  assert.doesNotMatch(text, /DoNotExport/);
  assert.equal(text.match(/0\.8 s\b/g)?.length, 49);
  assert.doesNotMatch(text, /Practice at|Measure the break in speech/);
  assert.match(text, /A gap in detected speech/);
  assert.ok(pages.every((p, i) => p.includes(i + 1 + ' / ' + pages.length)));
});

test(
  'a manual review has no fabricated exercise and a shared export only includes selected fields',
  { skip: !poppler },
  async () => {
    const w = evaluationWorkspace();
    w.analysis_runs = [];
    w.observations = [];
    w.assets[0].current_analysis_run_id = null;
    const pages = await extract(buildReportPdf(buildAssetReportRevision(w, 'a', 'manual'), assets));
    assert.equal(pages.length, 1);
    assert.match(pages[0], /Manual review/);
    assert.doesNotMatch(pages[0], /Practice at|Try instead/);
    const row = {
      at: 2e6,
      action: 'Ask about the schedule',
      owner: 'Zoë',
      due: 'Friday',
      quote: 'Hidden quote',
      plan: 'Private plan',
    };
    const shared = await extract(buildPracticePdf([], [row], assets));
    assert.match(shared[0], /Ask about the schedule.*Zoë.*Friday/);
    assert.doesNotMatch(shared[0], /Hidden quote|Private plan|Research sources|Revision/);
  },
);

test(
  'the timed transcript and follow-up use the saved recording, including the last phrase',
  { skip: !poppler },
  async () => {
    const ws = evaluationWorkspace();
    ws.analysis_runs[0].voice = summarizeVoice(
      [...'11110000000011111111111'].map((s, i) => ({
        start_us: i * 100000,
        end_us: (i + 1) * 100000,
        speech: s === '1',
        db: -25,
        pitch_hz: null,
      })),
    );
    ws.assets[0].report_transcript = {
      speakers: 'one',
      cues: [
        { start: 0, end: 400000, source: 'WebVTT', text: 'Maybe we' },
        { start: 1200000, end: 1700000, source: 'WebVTT', text: 'need one day.' },
        { start: 1700000, end: 2100000, source: 'WebVTT', text: 'That is the final line.' },
      ],
    };
    const saved = buildAssetReportRevision(ws, 'a', 'captions');
    ws.assets[0].report_transcript = undefined;
    const pages = await extract(buildReportPdf(saved, assets));
    const output = pages.join(' ');
    assert.match(output, /Timed transcript.*That is the final line/);
    assert.match(output, /Maybe we need one day.*Ask next.*What would make you more certain/);
    assert.doesNotMatch(output, /budget|interrupt|with a partner|Who spoke after/);
  },
);
