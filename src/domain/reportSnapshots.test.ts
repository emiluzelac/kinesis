import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSubjectReportRevision, computeSubjectPersonalBaseline } from './evidenceRules';
import { assetFixture, evaluationWorkspace, observationFixture, relationshipFixture, runFixture, trackFixture } from './evaluationFixtures';
import { createEmptyWorkspaceState, type WorkspaceState } from './schema';
import { reportSnapshotNotice } from './reportSnapshots';
import { sourceFamilyMap, uncertainFamilyRelationship } from './sourceLineage';
import { validateAndMigrateWorkspace } from './workspaceValidation';

function addUnlinkedSource(state: WorkspaceState, id: string, hashCharacter: string): void {
  const asset = assetFixture(id);
  asset.content_hash = hashCharacter.repeat(64);
  state.assets.push(asset);
  state.events.push({ ...state.events[0], recording_event_id: asset.recording_event_id!, title: id });
  state.shots.push({ ...state.shots[0], shot_id: `shot-${id}`, asset_id: id, analysis_run_id: `run-${id}` });
  state.analysis_runs.push({ ...runFixture(id), source_hash: asset.content_hash });
  state.tracks.push(trackFixture(`track-${id}`, id));
  const observation = observationFixture(`other-person-${id}`, id);
  observation.evidence_refs[0].source_hash = asset.content_hash;
  state.observations.push(observation);
  asset.live_markers = [{ marker_id: `private-${id}`, track_id: `track-${id}`, shot_id: `shot-${id}`,
    event_definition_id: 'head_turn:v1', source_category: 'human_annotation', quality_flags: [],
    at_us: 100_000, timestamp_provenance: 'unverified', frame_timestamps_us: [], plain_description: `Other person's private marker ${id}` }];
}

test('a subject snapshot preserves transitive lineage without adding sources or exposing unlinked evidence', () => {
  const state = evaluationWorkspace();
  addUnlinkedSource(state, 'bridge', 'c');
  addUnlinkedSource(state, 'unrelated', 'd');
  state.relationships = [relationshipFixture('excerpt', 'a', 'bridge'), relationshipFixture('derivative', 'bridge', 'b')];
  const report = buildSubjectReportRevision(state, 'subject-A', 'Lineage regression');
  const snapshot = report.dependency_snapshot!;
  const reconstructed = { ...createEmptyWorkspaceState(), ...snapshot };
  assert.deepEqual(report.source_asset_ids, ['a', 'b']);
  assert.deepEqual(snapshot.assets.map((asset) => asset.asset_id), ['a', 'b']);
  assert.deepEqual(snapshot.lineage_assets, [{ asset_id: 'bridge', content_hash: 'c'.repeat(64), recording_event_id: 'event-bridge' }]);
  assert.equal(snapshot.relationships.length, 2);
  assert.deepEqual(snapshot.observations.map((observation) => observation.observation_id), ['auto-a', 'auto-b']);
  assert.deepEqual(snapshot.tracks.map((track) => track.track_id), ['track-a', 'track-b']);
  assert.equal(JSON.stringify(snapshot).includes('private-bridge'), false);
  assert.equal(JSON.stringify(snapshot).includes('unrelated'), false);
  assert.equal(sourceFamilyMap(snapshot).get('a'), sourceFamilyMap(snapshot).get('b'));
  assert.deepEqual(computeSubjectPersonalBaseline(reconstructed, 'subject-A'), computeSubjectPersonalBaseline(state, 'subject-A'));
  state.report_revisions = [report];
  const validation = validateAndMigrateWorkspace(state);
  assert.equal(validation.ok, true, validation.ok ? '' : validation.error);
  state.assets.find((asset) => asset.asset_id === 'bridge')!.content_hash = 'e'.repeat(64);
  assert.equal(snapshot.lineage_assets![0].content_hash, 'c'.repeat(64));
  assert.equal(Object.isFrozen(snapshot.lineage_assets![0]), true);
});

test('lineage closure includes hash and recording-event bridges and preserves uncertainty between families', () => {
  const state = evaluationWorkspace();
  addUnlinkedSource(state, 'left-bridge', 'c');
  addUnlinkedSource(state, 'right-bridge', 'd');
  state.assets.find((asset) => asset.asset_id === 'left-bridge')!.content_hash = state.assets[0].content_hash;
  state.assets.find((asset) => asset.asset_id === 'right-bridge')!.recording_event_id = state.assets[1].recording_event_id;
  state.relationships = [relationshipFixture('uncertain', 'left-bridge', 'right-bridge')];
  const snapshot = buildSubjectReportRevision(state, 'subject-A', 'Uncertain lineage').dependency_snapshot!;
  const reconstructed = { ...createEmptyWorkspaceState(), ...snapshot };
  assert.deepEqual(snapshot.lineage_assets!.map((asset) => asset.asset_id), ['left-bridge', 'right-bridge']);
  assert.notEqual(sourceFamilyMap(snapshot).get('a'), sourceFamilyMap(snapshot).get('b'));
  assert.equal(uncertainFamilyRelationship(reconstructed, 'a', 'b'), true);
  assert.deepEqual(computeSubjectPersonalBaseline(reconstructed, 'subject-A'), computeSubjectPersonalBaseline(state, 'subject-A'));
  state.relationships[0].relation_type = 'derivative';
  const linked = buildSubjectReportRevision(state, 'subject-A', 'Confirmed lineage').dependency_snapshot!;
  assert.equal(sourceFamilyMap(linked).get('a'), sourceFamilyMap(linked).get('b'));
});

test('snapshot validation rejects extra lineage evidence, duplicates, and dangling endpoints while preserving older snapshots', () => {
  const state = evaluationWorkspace();
  addUnlinkedSource(state, 'bridge', 'c');
  state.relationships = [relationshipFixture('derivative', 'a', 'bridge'), relationshipFixture('derivative', 'bridge', 'b')];
  state.report_revisions = [buildSubjectReportRevision(state, 'subject-A', 'Validation fixture')];
  for (const mutate of [
    (snapshot: any) => { snapshot.lineage_assets[0].live_markers = []; },
    (snapshot: any) => { snapshot.lineage_assets.push({ ...snapshot.lineage_assets[0] }); },
    (snapshot: any) => { snapshot.lineage_assets[0].asset_id = 'a'; },
    (snapshot: any) => { snapshot.lineage_assets = []; },
  ]) {
    const candidate = structuredClone(state);
    mutate(candidate.report_revisions[0].dependency_snapshot);
    assert.equal(validateAndMigrateWorkspace(candidate).ok, false, mutate.toString());
  }
  const legacy = evaluationWorkspace();
  legacy.report_revisions = [buildSubjectReportRevision(legacy, 'subject-A', 'Before lineage field')];
  const candidate = structuredClone(legacy);
  delete candidate.report_revisions[0].dependency_snapshot!.lineage_assets;
  assert.equal(validateAndMigrateWorkspace(candidate).ok, true);
  assert.match(reportSnapshotNotice(candidate.report_revisions[0])!, /source independence cannot be fully reconstructed/);
  assert.equal(reportSnapshotNotice(state.report_revisions[0]), null);
});
