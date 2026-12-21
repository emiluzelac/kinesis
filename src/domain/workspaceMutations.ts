import type { WorkspaceState } from './schema';
import { sourceFamilyMap } from './sourceLineage';

/** Evidence edits refresh every dependent scope; report-only edits do not recurse. */
export function changedEvidenceAssetIds(before: WorkspaceState, after: WorkspaceState): string[] {
  const affected = new Set<string>();
  const previousAssets = new Map(before.assets.map((asset) => [asset.asset_id, asset]));
  const nextAssets = new Map(after.assets.map((asset) => [asset.asset_id, asset]));
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  for (const id of new Set([...previousAssets.keys(), ...nextAssets.keys()])) {
    if (!same(previousAssets.get(id), nextAssets.get(id))) affected.add(id);
  }
  for (const collection of ['shots', 'tracks', 'analysis_runs', 'observations', 'subject_links'] as const) {
    if (before[collection] === after[collection]) continue;
    const allIds = new Set([...before[collection], ...after[collection]].map((row) => row.asset_id));
    for (const id of allIds) {
      if (!same(before[collection].filter((row) => row.asset_id === id), after[collection].filter((row) => row.asset_id === id))) affected.add(id);
    }
  }
  function changed<T>(a: T[], b: T[], id: (row: T) => string) {
    if (a === b) return [];
    const old = new Map(a.map(r => [id(r),r]));
    const next = new Map(b.map(r => [id(r),r]));
    return [...a, ...b].filter(r => !same(old.get(id(r)), next.get(id(r))));
  }
  for (const r of changed(before.relationships, after.relationships, r => r.relationship_id)) {
    affected.add(r.source_asset_id); affected.add(r.target_asset_id);
  }
  const events = new Set(changed(before.events, after.events, r => r.recording_event_id).map(r => r.recording_event_id));
  for (const asset of [...before.assets, ...after.assets]) if (asset.recording_event_id && events.has(asset.recording_event_id)) affected.add(asset.asset_id);
  const subjects = new Set(changed(before.subjects, after.subjects, r => r.subject_id).map(r => r.subject_id));
  for (const link of [...before.subject_links, ...after.subject_links]) if (subjects.has(link.subject_id)) affected.add(link.asset_id);
  const reviewed = new Set(changed(before.reviews, after.reviews, r => r.review_id).map(r => r.observation_id));
  for (const obs of [...before.observations, ...after.observations]) if (reviewed.has(obs.observation_id)) affected.add(obs.asset_id);
  if (before.settings.retention_policy !== after.settings.retention_policy) {
    for (const asset of after.assets) affected.add(asset.asset_id);
  }
  // A change to one endpoint can merge or split the family of a different source
  // used by a report. Follow both graphs so removed edges are also accounted for.
  const families = [sourceFamilyMap(before), sourceFamilyMap(after)];
  let expanded = true;
  while (expanded) {
    const size = affected.size;
    for (const graph of families) {
      const roots = new Set([...affected].map((id) => graph.get(id)).filter((id) => id !== undefined));
      for (const [id, root] of graph) if (roots.has(root)) affected.add(id);
    }
    expanded = affected.size !== size;
  }
  return [...affected];
}

/** Updaters run in invocation order against the last durably committed value. */
export class DurableMutationQueue<T, R extends { ok: boolean }> {
  private tail: Promise<unknown> = Promise.resolve();
  constructor(private value: T) {}
  current(): T { return this.value; }
  replaceLoaded(value: T): void { this.value = value; }
  enqueue(update: (previous: T) => T, persist: (next: T) => Promise<R>, publish: (next: T, result: R) => void): Promise<R> {
    const operation = this.tail.then(async () => {
      const next = update(this.value);
      const result = await persist(next);
      if (result.ok) { this.value = next; publish(next, result); }
      return result;
    });
    this.tail = operation.catch(() => undefined);
    return operation;
  }
  async drain(): Promise<void> { await this.tail; }
}

export function deleteNote(state: WorkspaceState, id: string, liveAssetId?: string): WorkspaceState {
  if (liveAssetId !== undefined) {
    const asset = state.assets.find(a => a.asset_id === liveAssetId);
    const marker = asset?.live_markers?.find(m => m.marker_id === id);
    if (!asset || marker?.source_category !== 'human_annotation')
      throw new Error('Only a manual camera note can be deleted.');
    const updated = { ...asset, live_markers: asset.live_markers?.filter(m => m !== marker) };
    return { ...state, assets: state.assets.map(a => a === asset ? updated : a) };
  }

  const note = state.observations.find(o => o.observation_id === id);
  if (!note || !['human_annotation', 'participant_statement'].includes(note.source_category))
    throw new Error('Only a manually entered note can be deleted.');
  return {
    ...state,
    observations: state.observations.filter(o => o.observation_id !== id),
    reviews: state.reviews.filter(r => r.observation_id !== id),
  };
}

export function unlinkRecordings(state: WorkspaceState, id: string): WorkspaceState {
  return { ...state, relationships: state.relationships.filter(r => r.relationship_id !== id) };
}

export function eraseRemovedRecording(state: WorkspaceState, id: string): WorkspaceState {
  if (!state.assets.some(a => a.asset_id === id && a.retention_status === 'deleted_source_unavailable'))
    throw new Error('Remove the video before deleting its records.');
  const keep = (row: { asset_id: string }) => row.asset_id !== id;
  const deleted = new Set(state.observations.filter(o => !keep(o)).map(o => o.observation_id));
  const reports = state.report_revisions.filter(r => !r.source_asset_ids.includes(id) &&
    !(r.scope === 'asset' && r.scope_id === id));
  const keptIds = new Set(reports.map(r => r.report_revision_id));
  return {
    ...state,
    assets: state.assets.filter(keep),
    relationships: state.relationships.filter(r => r.source_asset_id !== id && r.target_asset_id !== id),
    shots: state.shots.filter(keep),
    tracks: state.tracks.filter(keep),
    subject_links: state.subject_links.filter(keep),
    analysis_runs: state.analysis_runs.filter(keep),
    observations: state.observations.filter(keep),
    reviews: state.reviews.filter(r => !deleted.has(r.observation_id)),
    report_revisions: reports.map(r => r.previous_revision_id && !keptIds.has(r.previous_revision_id)
      ? { ...r, previous_revision_id: null } : r),
  };
}
