import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { IDBFactory, IDBObjectStore } from 'fake-indexeddb';
import { createEmptyWorkspaceState, SCHEMA_VERSION, type AssetGeometryTrack, type AnalysisCheckpoint, type WorkspaceState } from '../domain/schema';
import { clearAllLocalStorage, deleteMediaBlobFromIndexedDB, loadAnalysisCheckpoint, loadGeometryTrackFromIndexedDB, loadMediaBlobFromIndexedDB, loadWorkspaceFromIndexedDB, saveAnalysisCheckpoint, saveGeometryTrackToIndexedDB, saveWorkspaceToIndexedDB, saveWorkspaceTransaction } from './localStore';

beforeEach(() => { globalThis.indexedDB = new IDBFactory(); });

const geometry = (run: string): AssetGeometryTrack => ({ schema_version: SCHEMA_VERSION, asset_id: 'source', analysis_run_id: run, provider_version: run, sample_interval_us: 100_000, samples: [] });
const checkpoint = (): AnalysisCheckpoint => ({ asset_id: 'source', analysis_run_id: 'run-a', last_timestamp_us: 100_000, duration_us: 1_000_000, processed_frames: 1, skipped_frames: 0, model_failures: 0, updated_at_iso: new Date().toISOString() });

test('missing, loaded, and failed reads are distinct, and a failed read does not overwrite data', async () => {
  assert.deepEqual(await loadWorkspaceFromIndexedDB(), { status: 'missing' });
  const ws = createEmptyWorkspaceState();
  ws.settings.project_name = 'Preserve this evidence';
  assert.equal((await saveWorkspaceToIndexedDB(ws)).ok, true);
  const originalGet = IDBObjectStore.prototype.get;
  IDBObjectStore.prototype.get = function (...args) {
    if (this.name === 'workspace') throw new DOMException('Injected read failure', 'UnknownError');
    return originalGet.apply(this, args);
  };
  try {
    const failed = await loadWorkspaceFromIndexedDB();
    assert.equal(failed.status, 'error');
    if (failed.status === 'error') {
      assert.match(failed.error_message, /Injected read failure/);
      assert.equal(failed.recoverable_json, undefined);
    }
  } finally { IDBObjectStore.prototype.get = originalGet; }
  const recovered = await loadWorkspaceFromIndexedDB();
  assert.equal(recovered.status, 'loaded');
  if (recovered.status === 'loaded') assert.equal(recovered.workspace.settings.project_name, 'Preserve this evidence');
});

test('a successful read of invalid old data offers an unchanged recovery JSON without overwriting it', async () => {
  const raw = { ...createEmptyWorkspaceState(), schema_version: '1.0', report_revisions: null };
  assert.equal((await saveWorkspaceToIndexedDB(raw as unknown as WorkspaceState)).ok, true);
  const result = await loadWorkspaceFromIndexedDB();
  assert.equal(result.status, 'error');
  if (result.status === 'error') {
    assert.equal(result.error_code, 'WorkspaceValidationError');
    assert.deepEqual(JSON.parse(result.recoverable_json!), raw);
  }
  const again = await loadWorkspaceFromIndexedDB();
  assert.equal(again.status, 'error');
  if (again.status === 'error') assert.deepEqual(JSON.parse(again.recoverable_json!), raw);
});

test('metadata and media commit atomically; failed cloning rolls back the whole transaction', async () => {
  const old = createEmptyWorkspaceState();
  old.settings.project_name = 'Before';
  await saveWorkspaceToIndexedDB(old);
  const bad = { ...old, impossible: () => undefined } as unknown as WorkspaceState;
  const result = await saveWorkspaceTransaction({ workspace: bad, mediaPuts: [{ asset_id: 'source', blob: new Blob(['private media']) }] });
  assert.equal(result.ok, false);
  assert.equal(await loadMediaBlobFromIndexedDB('source'), null);
  const state = await loadWorkspaceFromIndexedDB();
  assert.equal(state.status, 'loaded');
  if (state.status === 'loaded') assert.equal(state.workspace.settings.project_name, 'Before');
});

test('source deletion failure preserves media and metadata; a committed deletion removes every geometry run', async () => {
  const ws = createEmptyWorkspaceState();
  assert.equal((await saveWorkspaceTransaction({ workspace: ws, mediaPuts: [{ asset_id: 'source', blob: new Blob(['private']) }], geometryPuts: [geometry('run-a')], checkpointPuts: [checkpoint()] })).ok, true);
  assert.equal((await saveGeometryTrackToIndexedDB(geometry('run-b'))).ok, true);
  const bad = { ...ws, impossible: () => undefined } as unknown as WorkspaceState;
  await assert.rejects(deleteMediaBlobFromIndexedDB('source', bad), /clone|cloned/i);
  assert.equal(await (await loadMediaBlobFromIndexedDB('source'))?.text(), 'private');
  assert.equal((await loadGeometryTrackFromIndexedDB('source', 'run-a'))?.analysis_run_id, 'run-a');
  assert.equal((await loadGeometryTrackFromIndexedDB('source', 'run-b'))?.analysis_run_id, 'run-b');
  assert.ok(await loadAnalysisCheckpoint('source'));
  await deleteMediaBlobFromIndexedDB('source', ws);
  assert.equal(await loadMediaBlobFromIndexedDB('source'), null);
  assert.equal(await loadGeometryTrackFromIndexedDB('source', 'run-a'), null);
  assert.equal(await loadGeometryTrackFromIndexedDB('source', 'run-b'), null);
  assert.equal(await loadGeometryTrackFromIndexedDB('source'), null);
  assert.equal(await loadAnalysisCheckpoint('source'), null);
});

test('geometry lookup is bound to the exact run and committed runs cannot be overwritten', async () => {
  await saveGeometryTrackToIndexedDB(geometry('run-a'));
  await saveGeometryTrackToIndexedDB(geometry('run-b'));
  assert.equal((await loadGeometryTrackFromIndexedDB('source'))?.analysis_run_id, 'run-b');
  assert.equal((await loadGeometryTrackFromIndexedDB('source', 'run-a'))?.provider_version, 'run-a');
  assert.equal(await loadGeometryTrackFromIndexedDB('source', 'unknown-run'), null);
  const overwrite = await saveGeometryTrackToIndexedDB({ ...geometry('run-a'), provider_version: 'changed' });
  assert.equal(overwrite.ok, false);
  assert.equal((await loadGeometryTrackFromIndexedDB('source', 'run-a'))?.provider_version, 'run-a');
});

test('write ordering survives a rejected operation and checkpoint errors propagate', async () => {
  const first = createEmptyWorkspaceState(); first.settings.project_name = 'First';
  const last = createEmptyWorkspaceState(); last.settings.project_name = 'Last';
  const a = saveWorkspaceToIndexedDB(first);
  const b = saveAnalysisCheckpoint({ ...checkpoint(), uncloneable: () => null } as unknown as AnalysisCheckpoint);
  const c = saveWorkspaceToIndexedDB(last);
  await assert.rejects(b, /clone|cloned/i);
  assert.equal((await a).ok, true);
  assert.equal((await c).ok, true);
  const result = await loadWorkspaceFromIndexedDB();
  assert.equal(result.status, 'loaded');
  if (result.status === 'loaded') assert.equal(result.workspace.settings.project_name, 'Last');
});

test('final publication removes its checkpoint in the same committed transaction; clear is atomic', async () => {
  const ws = createEmptyWorkspaceState();
  await saveAnalysisCheckpoint(checkpoint());
  assert.equal((await saveWorkspaceTransaction({ workspace: ws, geometryPuts: [geometry('run-a')], deleteCheckpointIds: ['source'] })).ok, true);
  assert.equal(await loadAnalysisCheckpoint('source'), null);
  const bad = { ...ws, impossible: () => undefined } as unknown as WorkspaceState;
  await assert.rejects(clearAllLocalStorage(bad), /clone|cloned/i);
  assert.ok(await loadGeometryTrackFromIndexedDB('source', 'run-a'));
  await clearAllLocalStorage(ws);
  assert.equal(await loadGeometryTrackFromIndexedDB('source', 'run-a'), null);
  assert.equal((await loadWorkspaceFromIndexedDB()).status, 'loaded');
});

test('a stale workspace cannot replace another tab’s changes, even on clear', async () => {
  const state = createEmptyWorkspaceState();
  const first = await saveWorkspaceTransaction({ workspace: state, expectedRevision: 0, mediaPuts: [{asset_id: 'one', blob: new Blob(['first'])}] });
  assert.ok(first.ok);
  for (const change of [{ clearAll: true }, { replaceWorkspace: true }, { deleteAssetIds: ['one'] }, { geometryPuts: [geometry('late')] }]) {
    const stale = await saveWorkspaceTransaction({ workspace: state, expectedRevision: 0, ...change });
    assert.equal(stale.error_code, 'WorkspaceConflict');
  }
  assert.equal(await loadGeometryTrackFromIndexedDB('source', 'late'), null);
  assert.equal(await (await loadMediaBlobFromIndexedDB('one'))?.text(), 'first');
  await assert.rejects(saveAnalysisCheckpoint(checkpoint(), 0), /another tab/i);
  const loaded = await loadWorkspaceFromIndexedDB();
  assert.equal(loaded.status, 'loaded');
  assert.equal(loaded.revision, 1);
  assert.ok((await saveWorkspaceTransaction({workspace: state, expectedRevision: 1})).ok);
});
