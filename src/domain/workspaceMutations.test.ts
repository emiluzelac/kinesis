import assert from 'node:assert/strict';
import test from 'node:test';
import { DurableMutationQueue, changedEvidenceAssetIds } from './workspaceMutations';
import { createEmptyWorkspaceState, type WorkspaceState } from './schema';

test('concurrent edits use committed state and failed transactions publish nothing', async () => {
  const queue = new DurableMutationQueue<number, { ok: boolean }>(0);
  const published: number[] = [];
  let release!: () => void;
  const paused = new Promise<void>((resolve) => { release = resolve; });
  const first = queue.enqueue((v) => v + 1, async () => { await paused; return { ok: true }; }, (v) => published.push(v));
  const failed = queue.enqueue((v) => v + 100, async () => ({ ok: false }), (v) => published.push(v));
  const last = queue.enqueue((v) => v + 2, async () => ({ ok: true }), (v) => published.push(v));
  assert.equal(queue.current(), 0);
  release(); await Promise.all([first, failed, last]);
  assert.equal(queue.current(), 3); assert.deepEqual(published, [1, 3]);
});

test('metadata, links, reviews and relationships identify affected report sources', () => {
  const before = createEmptyWorkspaceState();
  const after = { ...before, relationships: [{ source_asset_id: 'a', target_asset_id: 'b' }] } as WorkspaceState;
  assert.deepEqual(changedEvidenceAssetIds(before, after).sort(), ['a', 'b']);
  assert.deepEqual(changedEvidenceAssetIds(before, { ...before, report_revisions: [] }), []);
});

test('lineage edits refresh transitive sources through both old and new event families', () => {
  const before = { ...createEmptyWorkspaceState(), assets: ['a', 'b', 'c', 'd'].map((id) => ({
    asset_id: id, content_hash: id, recording_event_id: ['a', 'c'].includes(id) ? 'event-1' : 'event-2',
  })) } as unknown as WorkspaceState;
  const after = { ...before, relationships: [{ source_asset_id: 'a', target_asset_id: 'b', relation_type: 'derivative' }] } as WorkspaceState;
  assert.deepEqual(changedEvidenceAssetIds(before, after).sort(), ['a', 'b', 'c', 'd']);
  assert.deepEqual(changedEvidenceAssetIds(after, before).sort(), ['a', 'b', 'c', 'd']);
});
