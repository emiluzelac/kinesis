import test from 'node:test';
import assert from 'node:assert/strict';
import { estimatePitch, soundAt, speechOverlap, pauseIntervals, summarizeVoice, type SoundBin } from './voice';
import { evaluationWorkspace, trackFixture } from './evaluationFixtures';
import {
  buildAssetReportRevision,
  deserializeWorkspaceBundle,
  serializeWorkspaceBundle,
} from './evidenceRules';
import { readReport } from './reading';
import { buildReportHtmlDocument } from '../services/exporter';
import { buildReportPdf } from '../services/pdfReport';

const sound = (flags: string): SoundBin[] =>
  Array.from(flags, (flag, i) => ({
    start_us: 100000 * i,
    end_us: 100000 * (i + 1),
    speech: flag === '1',
    db: flag === '1' ? -30 : -68,
    pitch_hz: flag === '1' ? 180 : null,
  }));

test('voice windows follow video time and never count leading, trailing, or missing audio as a pause', () => {
  const bins = sound('000110000011000000');
  const summary = summarizeVoice(bins);
  assert.equal(summary.pause_count, 1);
  assert.deepEqual(summary.longest_pause, { start_us: 500000, end_us: 1000000 });
  assert.equal(summary.speech_us, 400000);
  assert.equal(summary.median_pitch_hz, 180);
  assert.equal(summary.speech_level_db, -30);
  assert.equal(soundAt(bins, 500000)?.speech, false);
  assert.equal(soundAt(bins, 1800000), null);
  assert.equal(speechOverlap(bins, 375000, 1060000), 185000);
  assert.equal(summarizeVoice(bins.filter((_, i) => i !== 7)).pause_count, 0);
  assert.equal(summarizeVoice(sound('100001')).pause_count, 0);
  assert.equal(summarizeVoice(sound('000')).median_pitch_hz, null);
});

test('periodicity estimate distinguishes known pitches and withholds silence', () => {
  for (const hz of [110, 180, 220, 320]) {
    const pcm = Float32Array.from({ length: 640 }, (_, i) => 0.4 * Math.sin((2 * Math.PI * i * hz) / 16000));
    assert.ok(Math.abs(estimatePitch(pcm)! - hz) < 3);
  }
  assert.equal(estimatePitch(new Float32Array(640)), null);
});

test('PDF and HTML share a readable immutable report with voice context and escaped names', async () => {
  const ws = evaluationWorkspace();
  ws.assets[0].filename = '<video> interview.webm';
  ws.analysis_runs[0].voice = summarizeVoice(sound('1'.repeat(55) + '0000011111'));
  ws.observations[0].speech_overlap_us = 500000;
  ws.tracks[0].head_sample = { at_us: 300000, yaw_deg: -12, speech: true };
  const report = buildAssetReportRevision(ws, 'a', 'analyzed');
  ws.report_revisions.push(report);
  assert.ok(deserializeWorkspaceBundle(serializeWorkspaceBundle(ws)).ok);
  ws.analysis_runs[0].voice = summarizeVoice([], 'missing');
  const html = buildReportHtmlDocument(report);
  assert.match(html, /&lt;video&gt;/);
  assert.doesNotMatch(html, /<video>/);
  assert.match(html, /Kinesis detected speech during 0.5 seconds/);
  assert.match(html, /12° to the left/);
  assert.match(html, /The longest lasted 0.5 seconds/);
  const pdf = buildReportPdf(report);
  assert.equal(pdf.type, 'application/pdf');
  assert.match(await pdf.slice(0, 8).text(), /^%PDF-/);
  assert.ok(readReport(report).items.some((i) => i.kind === 'voice' && i.activity?.length === 65));
});

test('no voice estimate is inferred for a silent source, missing track, or old report', () => {
  const ws = evaluationWorkspace();
  const result = () =>
    readReport(buildAssetReportRevision(ws, 'a', 'test')).items.find((i) => i.kind === 'voice')!.text;
  assert.match(result(), /No voice measurements/);
  ws.analysis_runs[0].voice = summarizeVoice([], 'missing');
  assert.match(result(), /no audio track/);
  ws.analysis_runs[0].voice = summarizeVoice(sound('0000000000'));
  assert.match(result(), /0.0 seconds as speech/);
  ws.analysis_runs[0].voice.speech_us = 2000000;
  assert.equal(deserializeWorkspaceBundle(serializeWorkspaceBundle(ws)).ok, false);
});

const transition = () =>
  sound('1111111111').map((bin, i) => (i < 5 ? bin : { ...bin, pitch_hz: 225, db: -37 }));

test('a sustained change in both measures supplies one replay window per measure', () => {
  const bins = transition();
  const v = summarizeVoice(bins);
  assert.deepEqual(v.pitch_change, {
    measure: 'pitch',
    start_us: 0,
    end_us: 1000000,
    before: 180,
    after: 225,
  });
  assert.deepEqual(v.level_change, {
    measure: 'level',
    start_us: 0,
    end_us: 1000000,
    before: -30,
    after: -37,
  });
  assert.equal(
    summarizeVoice(bins.map((b, i) => ({ ...b, pitch_hz: i >= 5 ? 360 : 180 }))).pitch_change,
    undefined,
  );
  assert.equal(
    summarizeVoice(bins.map((b, i) => ({ ...b, pitch_hz: i >= 5 ? 198 : 180, db: i >= 5 ? -26 : -30 })))
      .level_change,
    undefined,
  );
  assert.equal(
    summarizeVoice(bins.map((b, i) => (i > 7 ? { ...b, pitch_hz: null } : b))).pitch_change,
    undefined,
  );
});

test('isolated spikes, a break in speech and missing samples cannot trigger replay cues', () => {
  const spike = sound('1111111111');
  spike[7].pitch_hz = 240;
  spike[7].db = -12;
  for (const bins of [
    spike,
    transition().map((b, i) => (i === 2 ? { ...b, speech: false } : b)),
    transition().map((b, i) => (i < 5 ? b : { ...b, start_us: b.start_us + 1, end_us: b.end_us + 1 })),
    transition().map((b, i) => (i === 9 ? { ...b, end_us: 999999 } : b)),
  ]) {
    const v = summarizeVoice(bins);
    assert.equal(v.pitch_change, undefined);
    assert.equal(v.level_change, undefined);
  }
});

test('saved voice changes keep their source and include only overlapping accepted movements', async () => {
  const ws = evaluationWorkspace();
  const bins = transition().map((b) => ({
    ...b,
    start_us: b.start_us + 5000000,
    end_us: b.end_us + 5000000,
  }));
  ws.analysis_runs[0].voice = summarizeVoice(bins);
  const revision = () => buildAssetReportRevision(ws, 'a', 'test');
  const saved = revision();
  ws.report_revisions.push(saved);
  const restore = deserializeWorkspaceBundle(serializeWorkspaceBundle(ws));
  assert.ok(restore.ok);
  const result = readReport(saved);
  const rise = result.items.find((i) => i.heading === 'Pitch rose')!;
  assert.match(rise.text, /25%/);
  assert.match(rise.text, /a head turn during this second/);
  assert.equal(rise.context?.study, 'sound');
  assert.deepEqual(rise.replay, { assetId: 'a', runId: 'run-a', timeUs: 5000000 });
  assert.equal(result.references.filter((r) => r.doi === '10.1038/s41467-020-20649-4').length, 1);
  const html = buildReportHtmlDocument(saved);
  assert.match(html, /What Kinesis measured/);
  assert.ok(html.includes('https://doi.org/10.1038/s41467-020-20649-4'));
  const pdf = await buildReportPdf(saved).arrayBuffer();
  assert.ok(Buffer.from(pdf).includes('https://doi.org/10.1038/s41467-020-20649-4'));
  ws.observations[0].review_status = 'rejected';
  const fresh = () => readReport(revision()).items.find((i) => i.heading === 'Pitch rose')!.text;
  assert.doesNotMatch(fresh(), /head turn/);
  ws.observations[0].review_status = 'confirmed';
  ws.observations[0].interval = { start_us: 4000000, end_us: 5000000 };
  assert.doesNotMatch(fresh(), /head turn/);
  assert.match(readReport(saved).items.find((i) => i.heading === 'Pitch rose')!.text, /head turn/);
});

test('invalid changes cannot enter the review through a workspace backup', () => {
  for (const patch of [
    { end_us: 1000001 },
    { start_us: 60000000, end_us: 61000000 },
    { after: 360 },
    { after: 180 },
    { measure: 'level' },
  ]) {
    const ws = evaluationWorkspace();
    const v = summarizeVoice(transition());
    ws.analysis_runs[0].voice = v;
    Object.assign(v.pitch_change!, patch);
    assert.equal(deserializeWorkspaceBundle(serializeWorkspaceBundle(ws)).ok, false);
  }
});

test('a gap has an exact replay point and contextual guidance without a speaker label', () => {
  const ws = evaluationWorkspace();
  ws.analysis_runs[0].voice = summarizeVoice(sound('11100000111'));
  const result = readReport(buildAssetReportRevision(ws, 'a', 'test'));
  const gap = result.items.find((i) => i.kind === 'voice')!;
  assert.deepEqual(gap.replay, { assetId: 'a', runId: 'run-a', timeUs: 300000 });
  assert.equal(gap.context?.study, 'turn');
  assert.match(gap.context?.check ?? '', /same voice/);
  assert.match(result.guide, /anyone/);
});

test('review jumps keep the measured track even when another face appears first', () => {
  const ws = evaluationWorkspace();
  const short = trackFixture('short', 'a', 0, 1000000);
  short.head_sample = { at_us: 100000, yaw_deg: 16, speech: false };
  ws.tracks[0].head_sample = { at_us: 300000, yaw_deg: -12, speech: true };
  ws.tracks.unshift(short);
  const { items } = readReport(buildAssetReportRevision(ws, 'a', 'test'));
  assert.ok(items.some((i) => i.heading === 'Several tracks'));
  assert.deepEqual(items.find((i) => i.heading === 'Head position')?.replay, {
    assetId: 'a',
    runId: 'run-a',
    timeUs: 300000,
    trackId: 'track-a',
  });
  assert.equal(items.find((i) => i.heading === 'Head turn')?.replay?.trackId, 'track-a');
});

test('every pause on the timeline matches the saved summary', () => {
  const bin = (i: number, speech: boolean) =>
    ({ start_us: i * 100000, end_us: (i + 1) * 100000, db: -20, speech, pitch_hz: null });
  // speech 0.0-0.3, pause 0.5 s, speech, short 0.2 s gap, speech, pause 0.7 s, speech, trailing quiet
  const pattern = '111000001100110000000100000000';
  const bins = [...pattern].map((c, i) => bin(i, c === '1'));
  assert.deepEqual(pauseIntervals(bins), [
    { start_us: 300000, end_us: 800000 },
    { start_us: 1400000, end_us: 2100000 },
  ]);
  const summary = summarizeVoice(bins);
  assert.equal(summary.pause_count, 2);
  assert.deepEqual(summary.longest_pause, { start_us: 1400000, end_us: 2100000 });
  assert.deepEqual(pauseIntervals(bins.filter((_, i) => i !== 5)), [{ start_us: 1400000, end_us: 2100000 }]);
});

test('a brief noise burst beside an edit cannot end a coaching pause or set a level comparison', () => {
  const bins = sound('11111000000111111111111111');
  bins.forEach((b,i)=>{ if (i>=16) b.db=-13; });
  const raw = summarizeVoice(bins);
  assert.equal(raw.pause_count,1);
  assert.ok(raw.level_change);
  const protectedAudio = summarizeVoice(bins, 'measured', 2600000, [100000, 900000, 2200000]);
  assert.equal(protectedAudio.pause_count,0);
  assert.equal(protectedAudio.level_change,undefined);
  const w=evaluationWorkspace();
  w.assets[0].manual_cut_timestamps_us=[1300000];
  w.analysis_runs[0].voice=raw;
  const report=readReport(buildAssetReportRevision(w,'a','saved before filtering'));
  assert.equal(report.coaching[0].pauses.length,0);
  assert.match(report.coaching[0].timingNote ?? '', /half a second of a cut/);
  assert.ok(!report.items.some(i=>i.heading.includes('louder')));
  assert.ok(!report.items.some(i=>i.heading==='Speech and pauses' && i.replay));
  assert.equal(raw.pause_count,1);
});

test('the edit margin is inclusive on both sides and a separate cue remains eligible', () => {
  const bins = sound('111110000011111');
  assert.equal(pauseIntervals(bins, [1_500_000]).length, 0);
  assert.equal(pauseIntervals(bins, [1_500_001]).length, 1);
  const shifted = bins.map(b => ({ ...b, start_us: b.start_us + 2_000_000, end_us: b.end_us + 2_000_000 }));
  assert.deepEqual(pauseIntervals([...bins, ...shifted], [2_000_000]), [{ start_us: 500_000, end_us: 1_000_000 }]);
});
