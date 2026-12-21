import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { IDBFactory } from 'fake-indexeddb';
import {
  loadPractice,
  savePractice,
  saveWorkspaceTransaction,
  loadWorkspaceFromIndexedDB,
} from './localStore';
import { evaluationWorkspace } from '../domain/evaluationFixtures';
import { buildAssetReportRevision, serializeWorkspaceBundle } from '../domain/evidenceRules';
import { buildReportHtmlDocument, buildReportJsonExport, buildReportObservationsCsvExport } from './exporter';
import { emptySheet, newPractice } from '../domain/practice';
beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
});
test('private practice shares the asset transaction and stays outside normal exports', async () => {
  const workspace = evaluationWorkspace(),
    a = workspace.assets[0];
  const record = newPractice(a, { ...emptySheet, floor: 'sensitive-terms', pin: 'sensitive-terms' });
  const result = await saveWorkspaceTransaction({ workspace, startPractice: record });
  assert.equal(result.ok, true);
  assert.deepEqual(await loadPractice(a), record);
  const loaded = await loadWorkspaceFromIndexedDB();
  assert.equal(loaded.status, 'loaded');
  if (loaded.status !== 'loaded') return;
  const review = buildAssetReportRevision(loaded.workspace, a.asset_id, 'test');
  for (const text of [
    serializeWorkspaceBundle(loaded.workspace),
    buildReportJsonExport(review),
    buildReportHtmlDocument(review),
    buildReportObservationsCsvExport(review),
  ])
    assert.doesNotMatch(text, /sensitive-terms/);
  await saveWorkspaceTransaction({ workspace, clearAll: true });
  assert.equal(await loadPractice(a), undefined);
});
test('a stale tab cannot overwrite a plan or resurrect a deleted record', async () => {
  const workspace = evaluationWorkspace(),
    a = workspace.assets[0],
    record = newPractice(a, emptySheet);
  await saveWorkspaceTransaction({ workspace, startPractice: record });
  const next = { ...record, revision: 2 };
  await savePractice(a, record, next);
  await assert.rejects(savePractice(a, record, next), /another tab/);
  await savePractice(a, next);
  await assert.rejects(savePractice(a, next, { ...next, revision: 3 }), /another tab/);
  assert.equal(await loadPractice(a), undefined);
});
test('source removal clears derived bins and retains notes, replacing the workspace removes unrelated practice', async () => {
  const workspace = evaluationWorkspace(),
    a = workspace.assets[0],
    record = newPractice(a, emptySheet);
  record.audio = { source: 'test', mix: [], through: 0, complete: false, id: 'run' };
  await saveWorkspaceTransaction({ workspace, startPractice: record });
  await saveWorkspaceTransaction({ workspace, deleteAssetIds: [a.asset_id] });
  const retained = await loadPractice(a);
  assert.ok(retained);
  assert.equal(retained.audio, undefined);
  await saveWorkspaceTransaction({ workspace: { ...workspace, assets: [] }, replaceWorkspace: true });
  assert.equal(await loadPractice(a), undefined);
});
test('erasing saved records deletes only the chosen recording’s private practice', async () => {
  const workspace = evaluationWorkspace();
  const [a, b] = workspace.assets;
  const first = newPractice(a, emptySheet);
  const second = newPractice(b, emptySheet);
  await saveWorkspaceTransaction({ workspace, startPractice: first });
  await saveWorkspaceTransaction({ workspace, startPractice: second });
  const result = await saveWorkspaceTransaction({
    workspace: { ...workspace, assets: [b] },
    deleteAssetIds: [a.asset_id],
  });
  assert.equal(result.ok, true);
  assert.equal(await loadPractice(a), undefined);
  assert.deepEqual(await loadPractice(b), second);
});
