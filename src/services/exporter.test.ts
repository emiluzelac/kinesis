import test from 'node:test';
import assert from 'node:assert/strict';
import { buildReportHtmlDocument, buildReportJsonExport, buildReportObservationsCsvExport, buildObservationsCsvExport } from './exporter';
import { buildAssetReportRevision, buildSubjectReportRevision } from '../domain/evidenceRules';
import { assetFixture, evaluationWorkspace, observationFixture, relationshipFixture, trackFixture } from '../domain/evaluationFixtures';
import { sourceFamilyMap } from '../domain/sourceLineage';

test('standalone reviews use Kinesis branding and retain the JSON format identifier', () => {
  const state = evaluationWorkspace();
  const report = buildAssetReportRevision(state, 'a', 'r1');
  const html = buildReportHtmlDocument(report, state);
  assert.match(html, /\| Kinesis<\/title>/);
  assert.match(html, /<header><b>Kinesis /);
  assert.equal(JSON.parse(buildReportJsonExport(report, state)).export_type, 'observable_evidence_report');
});

test('R16: subject reports export only their snapshot observations in every format', () => {
  const state = evaluationWorkspace(); state.tracks.push(trackFixture('other-person'));
  state.observations.push(observationFixture('PRIVATE-OTHER-PERSON', 'a', 'other-person'));
  const report = buildSubjectReportRevision(state, 'subject-A', 'Subject report');
  for (const output of [buildReportHtmlDocument(report, state), buildReportJsonExport(report, state), buildReportObservationsCsvExport(report)]) {
    assert.equal(output.includes('PRIVATE-OTHER-PERSON'), false); assert.ok(output.includes('auto-a'));
  }
});

test('R16: exporting an old revision never mixes current rows, names, reviews or runs', () => {
  const state = evaluationWorkspace(), report = buildAssetReportRevision(state, 'a', 'r1');
  const before = JSON.parse(buildReportJsonExport(report, state));
  state.observations[0].review_status = 'rejected'; state.observations.push(observationFixture('ADDED-AFTER-R1')); state.assets[0].filename = 'CHANGED-AFTER-R1';
  const after = JSON.parse(buildReportJsonExport(report, state));
  delete before.exported_at_iso; delete after.exported_at_iso; assert.deepEqual(before, after);
  assert.equal(after.observations[0].review_status, 'unreviewed');
  assert.equal(buildReportHtmlDocument(report, state).includes('ADDED-AFTER-R1'), false);
  assert.equal(buildReportObservationsCsvExport(report).includes('CHANGED-AFTER-R1'), false);
});

test('legacy reports disclose missing snapshots and never reconstruct historical dependencies', () => {
  const state = evaluationWorkspace(), report = buildAssetReportRevision(state, 'a', 'legacy'); delete report.dependency_snapshot;
  const output = JSON.parse(buildReportJsonExport(report, state));
  assert.equal(output.snapshot_status, 'legacy_snapshot_unavailable'); assert.deepEqual(output.observations, []); assert.deepEqual(output.sources, []);
  assert.match(buildReportHtmlDocument(report, state), /no immutable dependency snapshot/);
  assert.throws(() => buildReportObservationsCsvExport(report), /legacy report/);
});

test('report exports include minimal transitive lineage without counting it as another report source', () => {
  const state = evaluationWorkspace();
  const bridge = assetFixture('bridge');
  bridge.filename = 'PRIVATE-UNLINKED-SOURCE';
  state.assets.push(bridge);
  state.relationships = [relationshipFixture('excerpt', 'a', 'bridge'), relationshipFixture('derivative', 'bridge', 'b')];
  const report = buildSubjectReportRevision(state, 'subject-A', 'Bridge export');
  const output = JSON.parse(buildReportJsonExport(report));
  assert.deepEqual(output.sources.map((asset: { asset_id: string }) => asset.asset_id), ['a', 'b']);
  assert.deepEqual(output.lineage_assets, [{ asset_id: 'bridge', content_hash: bridge.content_hash, recording_event_id: bridge.recording_event_id }]);
  const families = sourceFamilyMap({ assets: output.sources, lineage_assets: output.lineage_assets, relationships: output.relationships });
  assert.equal(families.get('a'), families.get('b'));
  const html = buildReportHtmlDocument(report);
  assert.match(html, /Lineage-only source dependencies/);
  assert.equal(html.includes('PRIVATE-UNLINKED-SOURCE'), false);
  assert.equal(JSON.stringify(output).includes('PRIVATE-UNLINKED-SOURCE'), false);
});

test('HTML exposes shared recording-event bridges in scoped source rows and preserves unassigned membership', () => {
  const state = evaluationWorkspace();
  const bridge = assetFixture('bridge');
  bridge.recording_event_id = state.assets[0].recording_event_id;
  state.assets.push(bridge);
  state.relationships = [relationshipFixture('derivative', 'bridge', 'b')];
  const report = buildSubjectReportRevision(state, 'subject-A', 'Event bridge');
  const families = sourceFamilyMap(report.dependency_snapshot!);
  assert.equal(families.get('a'), families.get('b'));
  const html = buildReportHtmlDocument(report);
  const sourceRow = (document: string) => document.match(/<tr><td>a<br>a\.webm<\/td>[\s\S]*?<\/tr>/)?.[0] ?? '';
  const originalRow = sourceRow(html);
  assert.match(originalRow, /<td>event-a<\/td>/, 'The scoped source must expose its membership in the bridge event');
  assert.match(html, /<tr><td>bridge<\/td>[\s\S]*?<td>event-a<\/td><\/tr>/, 'The lineage-only source must expose the matching event');

  state.assets[0].recording_event_id = 'event-unrelated';
  state.events.push({ ...state.events[0], recording_event_id: 'event-unrelated' });
  const unrelated = buildSubjectReportRevision(state, 'subject-A', 'Unrelated event');
  const unrelatedFamilies = sourceFamilyMap(unrelated.dependency_snapshot!);
  assert.notEqual(unrelatedFamilies.get('a'), unrelatedFamilies.get('b'));
  assert.match(sourceRow(buildReportHtmlDocument(unrelated)), /<td>event-unrelated<\/td>/);
  assert.equal(sourceRow(buildReportHtmlDocument(report, state)), originalRow, 'An old export must retain the saved event membership');

  state.assets[0].recording_event_id = null;
  const unassigned = buildSubjectReportRevision(state, 'subject-A', 'Unassigned event');
  assert.match(sourceRow(buildReportHtmlDocument(unassigned)), /<td>Unassigned<\/td>/);
});

test('R06: printable HTML escapes all hostile fields including a malformed revision number', () => {
  const state = evaluationWorkspace(); state.assets[0].filename = '<script>alert(1)</script>';
  state.observations[0].plain_description = '<img src=x onerror=alert(2)>';
  const report = buildAssetReportRevision(state, 'a', 'Escaping');
  (report as unknown as { revision_number: string }).revision_number = '<script>alert(3)</script>';
  const html = buildReportHtmlDocument(report, state);
  assert.equal(html.includes('<script>'), false); assert.equal(html.includes('<img src=x'), false);
  assert.ok(html.includes('&lt;script&gt;alert(3)&lt;/script&gt;')); assert.ok(html.includes("default-src 'none'"));
});

test('R06: CSV formula prefixes and control-character tricks are neutralized as literal text', () => {
  const state = evaluationWorkspace();
  for (const value of ['=1+1', '+SUM(1,2)', '-HYPERLINK("https://example.invalid")', '@SUM(A1)', '  =cmd()', '\t=1+1', '\r=1+1', '\n=1+1']) {
    const obs = observationFixture('row'); obs.plain_description = value;
    const csv = buildObservationsCsvExport([obs], state);
    assert.ok(csv.includes(`"'${value.replace(/"/g, '""')}"`));
  }
  const obs = observationFixture('row'); obs.raw_score = -0.25;
  assert.ok(buildObservationsCsvExport([obs], state).includes(',-0.25,'));
});

test('HTML identifies each source and track; JSON preserves provenance dependencies', () => {
  const state = evaluationWorkspace(), report = buildSubjectReportRevision(state, 'subject-A', 'Provenance');
  const json = JSON.parse(buildReportJsonExport(report));
  assert.equal(json.subject_links.length, 2); assert.equal(json.tracks.length, 2); assert.equal(json.events.length, 2); assert.equal(json.analysis_runs.length, 2);
  const html = buildReportHtmlDocument(report); assert.match(html, /Subject \/ track/); assert.ok(html.includes('track-a')); assert.ok(html.includes('5000000'));
});
