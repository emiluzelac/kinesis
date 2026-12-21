import test from 'node:test';
import assert from 'node:assert/strict';
import { readReport, reviewTime } from './reading';
import { evaluationWorkspace, trackFixture, observationFixture, SECOND } from './evaluationFixtures';
import {
  buildAssetReportRevision,
  buildSubjectReportRevision,
  deserializeWorkspaceBundle,
  serializeWorkspaceBundle,
} from './evidenceRules';
import { buildReportHtmlDocument } from '../services/exporter';
import { buildReportPdf } from '../services/pdfReport';

function interview() {
  const ws = evaluationWorkspace();
  const first = ws.tracks[0];
  first.local_label = 'Track T1';
  first.head_sample = { at_us: 250_000, yaw_deg: -16, speech: true };
  first.head_direction_us = { left: 40 * SECOND, forward: 15 * SECOND, right: 5 * SECOND };
  first.wrist_position_us = { both_below: 21 * SECOND, either_above: 3 * SECOND };
  const second = trackFixture('other', 'a', SECOND, 11 * SECOND);
  second.local_label = 'Track T2';
  second.head_sample = { at_us: 3 * SECOND, yaw_deg: 13, speech: null };
  second.head_direction_us = { left: 0, forward: 0, right: 10 * SECOND };
  second.usable_intervals = second.usable_intervals!.filter((u) => u.region !== 'hands');
  ws.tracks.push(second);
  ws.observations.push(
    {
      ...observationFixture(
        'second-turn',
        'a',
        first.track_id,
        'automated_measurement',
        8 * SECOND,
        10 * SECOND,
      ),
      value: 'toward image-right',
      review_status: 'confirmed',
    },
    {
      ...observationFixture('second-person', 'a', second.track_id),
      event_definition_id: 'head_nod:v1',
      value: 1,
      units: 'cycles',
    },
    { ...observationFixture('removed'), review_status: 'rejected' },
    { ...observationFixture('doubtful'), review_status: 'unresolved' },
    { ...observationFixture('tentative'), finality: 'provisional' },
    { ...observationFixture('other-run'), analysis_run_id: 'older' },
    observationFixture('custom', 'a', first.track_id, 'human_annotation'),
  );
  return ws;
}

test('individual accounts separate estimates from notes, review decisions, and prior runs', () => {
  const ws = interview();
  const report = buildAssetReportRevision(ws, 'a', 'test');
  const { items, totals } = readReport(report);
  assert.deepEqual(totals, { tracks: 2, movements: 3, reviewed: 1, notes: 1, analyzed: 1 });
  const [a, b] = items.filter((row) => row.coverage);
  assert.equal(a.heading, 'Subject A · Track T1');
  assert.match(a.text, /left side of the image for 40.0 s/);
  assert.match(a.text, /Both wrists were below shoulder level for 21.0 s/);
  assert.match(a.findings![0], /2 intervals \(1 left, 1 right\).*00:08.0.*2.0 s/);
  assert.equal(b.heading, 'Track T2');
  assert.match(b.text, /right side of the image throughout/);
  assert.equal(b.coverage![2].duration, 'No data');
  assert.equal(items.find((i) => i.heading === 'Nodding')?.replay?.trackId, 'other');
  assert.equal(items.filter((i) => i.heading === 'Head position').length, 2);
  assert.equal(items.find((i) => i.badge === 'Confirmed')?.replay?.timeUs, 8 * SECOND);
  assert.equal(items.find((i) => i.badge === 'Manual entry')?.subject, 'Subject A · Track T1');
  ws.subjects[0].alias = 'Changed later';
  ws.tracks[0].head_direction_us!.left = 0;
  assert.deepEqual(readReport(report).items, items);
});

test('a person report keeps source labels and excludes other tracks from narration and exports', () => {
  const ws = interview();
  ws.subjects[0].alias = 'Guest <one>';
  const saved = buildSubjectReportRevision(ws, 'subject-A', 'test');
  const { items, totals } = readReport(saved);
  assert.equal(totals.movements, 3);
  assert.equal(totals.tracks, 2);
  assert.match(items.find((i) => i.coverage)!.heading, /a.webm .*Guest <one>/);
  assert.doesNotMatch(JSON.stringify(items), /Track T2|second-person/);
  const html = buildReportHtmlDocument(saved);
  assert.doesNotMatch(html, /Track T2|second-person|Guest <one>/);
  assert.match(html, /Guest &lt;one&gt;/);
  assert.match(html, /Both wrists were below shoulder level/);
  assert.match(html, /2 intervals \(1 left, 1 right\)/);
  assert.equal(buildReportPdf(saved).type, 'application/pdf');
});

test('manual, incomplete, no visibility, and analyzed without flags give different answers', () => {
  const ws = evaluationWorkspace();
  ws.observations = [];
  const result = () =>
    readReport(buildAssetReportRevision(ws, 'a', 'test'))
      .items.map((i) => i.text)
      .join(' ');
  assert.match(result(), /No intervals were flagged/);
  assert.match(result(), /checked for nods, head turns/);
  ws.tracks[0].usable_intervals = [];
  assert.match(result(), /too limited/);
  ws.analysis_runs[0].completion_state = 'manual_coding';
  assert.match(result(), /no completed analysis/);
  assert.doesNotMatch(result(), /flagged|too limited|speech/);
  ws.analysis_runs[0].completion_state = 'cancelled';
  assert.match(result(), /did not finish/);
  assert.doesNotMatch(result(), /No intervals were flagged/);
});

test('direction and wrist duration must fit actual measured footage in saved reviews and backups', () => {
  const ws = evaluationWorkspace();
  ws.tracks[0].head_sample = { at_us: 0, yaw_deg: 2, speech: null };
  ws.tracks[0].head_direction_us = { left: 0, forward: 60 * SECOND, right: 0 };
  ws.tracks[0].wrist_position_us = { both_below: 19 * SECOND, either_above: 41 * SECOND };
  ws.report_revisions.push(buildAssetReportRevision(ws, 'a', 'test'));
  const check = () => deserializeWorkspaceBundle(serializeWorkspaceBundle(ws));
  assert.ok(check().ok);
  ws.tracks[0].wrist_position_us.either_above++;
  assert.equal(check().ok, false);
  ws.tracks[0].wrist_position_us.either_above--;
  ws.tracks[0].head_direction_us.forward--;
  assert.equal(check().ok, false);
  ws.tracks[0].head_direction_us.forward++;
  ws.tracks[0].association_status = 'crossing_unresolved';
  assert.equal(check().ok, false);
});

test('uncertain crossings, human observations and repeated nods are not interchangeable', () => {
  const ws = interview();
  const readings = () => readReport(buildAssetReportRevision(ws, 'a', 'test'));
  const nod = ws.observations.find((o) => o.observation_id === 'second-person')!;
  nod.value = 3;
  assert.match(readings().items.find((i) => i.heading === 'Nodding')!.text, /3 times/);
  assert.match(
    readings().items.find((i) => i.badge === 'Manual entry')!.text,
    /Head turn .*toward image-left/,
  );
  ws.tracks.at(-1)!.association_status = 'crossing_unresolved';
  assert.equal(readings().totals.movements, 2);
  assert.equal(
    readings().items.some((i) => i.heading === 'Nodding'),
    false,
  );
});

test('report exports include review totals and only use documented angles for head changes', () => {
  const ws = evaluationWorkspace();
  const turn = ws.observations[0];
  turn.raw_score = -18.4;
  turn.raw_score_semantics =
    'Observed change in estimated monocular yaw from an earlier accepted frame (degrees)';
  const html = () => buildReportHtmlDocument(buildAssetReportRevision(ws, 'a', 'test'));
  assert.match(html(), /Flagged intervals<.dt><dd>1/);
  assert.match(html(), /about 18° toward the left/);
  turn.raw_score_semantics = 'arbitrary score';
  assert.doesNotMatch(html(), /18°/);
  ws.analysis_runs[0].completion_state = 'manual_coding';
  assert.doesNotMatch(html(), /<dl class="overview">/);
});

test('a sustained posture is described once without suggesting it changed with the audio', () => {
  const ws = evaluationWorkspace();
  ws.tracks[0].usable_intervals = ws.tracks[0].usable_intervals!.filter((u) => u.region !== 'hands');
  ws.observations = [
    {
      ...observationFixture('posture', 'a', 'track-a', 'automated_measurement', 0, 60 * SECOND),
      event_definition_id: 'body_orientation:v1',
      units: 'state',
      value: 'angled shoulder axis',
    },
  ];
  ws.analysis_runs[0].voice = {
    method: 'webrtc-16k-v1',
    status: 'measured',
    measured_us: 60 * SECOND,
    speech_us: 40 * SECOND,
    pause_count: 0,
    longest_pause: null,
    median_pitch_hz: 166,
    speech_level_db: -25,
    pitch_change: { start_us: 5 * SECOND, end_us: 6 * SECOND, measure: 'pitch', before: 160, after: 210 },
  };
  const result = () => readReport(buildAssetReportRevision(ws, 'a', 'test')).items;
  const row = result().find((i) => i.coverage)!;
  assert.match(row.text, /Wrist position could not be measured/);
  assert.match(row.findings![0], /sustained position/);
  const pitch = () => result().find((i) => i.heading === 'Pitch rose')!.text;
  assert.doesNotMatch(pitch(), /angled shoulders/);
  ws.observations.push(observationFixture('turn'));
  assert.match(pitch(), /a head turn/);
});

test('review time labels preserve milliseconds and use one decimal for whole seconds', () => {
  assert.equal(reviewTime(3_750_000), '00:03.75');
  assert.equal(reviewTime(59_999_000), '00:59.999');
  assert.equal(reviewTime(60_000_000), '01:00.0');
});

test('a changed review keeps distinct version and playback notices in the report and exports', () => {
  const ws = interview();
  ws.assets[0].replayable = false;
  const report = buildAssetReportRevision(ws, 'a', 'test');
  report.invalidated_by_change = 'Evidence or source metadata changed';
  const rows = readReport(report).items;
  const notices = rows.filter((row) => row.notice);
  assert.deepEqual(
    notices.map((row) => row.notice),
    ['version', 'playback'],
  );
  assert.ok(rows.some((row) => row.kind === 'warning' && !row.notice));
  const html = buildReportHtmlDocument(report);
  for (const row of notices) {
    assert.equal(html.split('<h2>' + row.heading + '</h2>').length, 2);
    assert.ok(html.includes(row.text));
  }
  assert.ok(html.includes(report.invalidated_by_change));
  assert.ok(html.includes(report.non_replayable_notice!));
});

test('tracks use numeric labels and missing face data is explicit in the summary', () => {
  const ws=evaluationWorkspace();
  ws.subject_links=[];
  ws.observations=[];
  ws.tracks= [10, 2, 1].map((n) => ({
    ...trackFixture('t'+n,'a',0,n*SECOND),local_label:'T'+n,
    usable_intervals:[{region:'body' as const, interval:{start_us:0,end_us:n*SECOND}}],
    unobservable_intervals:[{region:'face' as const,reason:'face_too_small' as const,interval:{start_us:0,end_us:n*SECOND}}],
  }));
  const r=readReport(buildAssetReportRevision(ws,'a','saved'));
  assert.deepEqual(r.items.filter(i=>i.coverage).map(i=>i.heading),['T1','T2','T10']);
  assert.match(r.coaching[0].opening,/Face too small to track/);
});

test('report and HTML export show the local calendar day for a late evening review', () => {
  const report = buildAssetReportRevision(interview(), 'a', 'evening');
  report.created_at_iso = new Date(2026, 11, 16, 23, 30).toISOString();
  assert.match(readReport(report).subtitle, /^December 16, 2026/);
  assert.match(buildReportHtmlDocument(report), /December 16, 2026/);
});

test('saved reports and HTML distinguish missing tracking from an uncertain shoulder angle', () => {
  const ws = evaluationWorkspace();
  const track = ws.tracks[0];
  track.usable_intervals = track.usable_intervals!.filter(i => i.region === 'face');
  track.tracking = { shoulder_pair: false, hand_us: 0 };
  const build = () => buildAssetReportRevision(ws, 'a', 'review');
  const report = build();
  track.tracking.shoulder_pair = true;
  assert.match(buildReportHtmlDocument(report), /Shoulders<\/span>.*?<b>Not tracked<\/b>.*?Hands<\/span>.*?<b>None tracked<\/b>/);
  assert.equal(readReport(build()).coverage[1].duration, 'Unclear');
  assert.equal(readReport(report).coverage[1].duration, 'Not tracked');
  ws.analysis_runs[0].completion_state = 'manual_coding';
  assert.deepEqual(readReport(build()).coverage, []);
});
