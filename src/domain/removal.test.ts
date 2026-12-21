import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluationWorkspace, observationFixture, relationshipFixture } from './evaluationFixtures';
import { buildAssetReportRevision, buildSubjectReportRevision, refreshDependentReports } from './evidenceRules';
import { changedEvidenceAssetIds, eraseRemovedRecording, deleteNote, unlinkRecordings } from './workspaceMutations';
import { validateAndMigrateWorkspace } from './workspaceValidation';

test('delete a note without suppressing measured events or rewriting historical reviews', () => {
  const state = evaluationWorkspace();
  state.observations.push(observationFixture('note', 'a', 'track-a', 'human_annotation'));
  const older = buildAssetReportRevision(state, 'a', 'before');
  state.report_revisions.push(older);
  assert.throws(() => deleteNote(state, 'auto-a'));
  const changed = deleteNote(state, 'note');
  const next = refreshDependentReports(changed, changedEvidenceAssetIds(state, changed), 'deleted');
  assert.equal(next.observations.length, 2);
  assert.equal(next.report_revisions.length, 2);
  assert.ok(older.dependency_snapshot!.observations.some(o=>o.observation_id==='note'));
  assert.ok(!next.report_revisions[1].dependency_snapshot!.observations.some(o=>o.observation_id==='note'));
  assert.ok(validateAndMigrateWorkspace(next,{source:'storage'}).ok);
});

test('unlinking keeps both recordings and permanent deletion is scoped to removed sources', () => {
  const state = evaluationWorkspace();
  const link=relationshipFixture('same_event_view');
  state.relationships.push(link);
  const unlinked=unlinkRecordings(state,link.relationship_id);
  assert.equal(unlinked.assets.length,2);
  assert.equal(unlinked.relationships.length,0);
  assert.throws(() => eraseRemovedRecording(state,'a'));
  state.report_revisions.push(buildAssetReportRevision(state,'a','one'),buildAssetReportRevision(state,'b','two'),buildSubjectReportRevision(state,'subject-A','both'));
  Object.assign(state.assets[0],{retention_status:'deleted_source_unavailable',replayable:false,hash_verified:false});
  const saved = eraseRemovedRecording(state,'a');
  assert.deepEqual(saved.assets.map(a=>a.asset_id),['b']);
  assert.equal(saved.relationships.length,0);
  assert.equal(saved.observations.length,1);
  assert.equal(saved.report_revisions.length,1);
  const next = refreshDependentReports(saved,changedEvidenceAssetIds(state,saved),'deleted');
  assert.ok(validateAndMigrateWorkspace(next,{source:'storage'}).ok);
});

test('manual camera notes can be deleted without affecting automatic or unrelated markers', () => {
  const state = evaluationWorkspace();
  const marker = {
    marker_id: 'live-1', event_definition_id: 'head_nod:v1', at_us: 0, plain_description: 'Live point',
    source_category: 'human_annotation' as const, track_id: 'track-a',
    shot_id: state.shots[0].shot_id, frame_timestamps_us: [], quality_flags: [],
    timestamp_provenance: 'unverified' as const,
  };
  state.assets[0].live_markers = [marker, { ...marker, marker_id: 'auto', source_category: 'automated_measurement' }];
  assert.throws(() => deleteNote(state, 'auto', 'a'));
  assert.throws(() => deleteNote(state, marker.marker_id, 'b'));
  const changed = deleteNote(state, marker.marker_id, 'a');
  assert.deepEqual(changed.assets[0].live_markers?.map(m => m.marker_id), ['auto']);
  assert.equal(state.assets[0].live_markers.length, 2);
  assert.deepEqual([...changedEvidenceAssetIds(state, changed)], ['a']);
});
