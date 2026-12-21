import type { ReportDependencySnapshot, ReportRevision, WorkspaceState } from './schema';
import { sourceFamilyMap } from './sourceLineage';

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

export function captureReportDependencies(
  state: WorkspaceState,
  assetIds: string[],
  observationIds: string[],
  scopedTrackIds: string[],
  includeUnassignedMarkers = true,
  scopeAnchor?: { scope: ReportRevision['scope']; id: string },
): ReportDependencySnapshot {
  const ids = new Set(observationIds);
  const observations = state.observations.filter(obs => ids.has(obs.observation_id));
  const trackIds = new Set([...scopedTrackIds, ...observations.map((obs) => obs.track_id)]);
  const assets = state.assets.filter((asset) => assetIds.includes(asset.asset_id)).map((asset) => ({
    ...asset,
    ...(asset.live_markers ? { live_markers: asset.live_markers.filter((marker) => includeUnassignedMarkers || (marker.track_id !== null && trackIds.has(marker.track_id))) } : {}),
  }));
  if (scopeAnchor?.scope !== 'asset') for (const a of assets) delete a.report_transcript;
  if (includeUnassignedMarkers) for (const asset of assets) for (const marker of asset.live_markers ?? []) if (marker.track_id) trackIds.add(marker.track_id);
  const linkIds = new Set(state.subject_links.filter((link) => trackIds.has(link.track_id)).map((link) => link.subject_link_id));
  for (const obs of observations) if (obs.subject_link_id) linkIds.add(obs.subject_link_id);
  let changed = true;
  while (changed) {
    changed = false;
    for (const link of state.subject_links) if (linkIds.has(link.subject_link_id) && link.supersedes_link_id && !linkIds.has(link.supersedes_link_id)) {
      linkIds.add(link.supersedes_link_id); changed = true;
    }
  }
  const subject_links = state.subject_links.filter((link) => linkIds.has(link.subject_link_id));
  for (const link of subject_links) trackIds.add(link.track_id);
  const tracks = state.tracks.filter((track) => trackIds.has(track.track_id));
  const subjectIds = new Set(subject_links.map((link) => link.subject_id));
  if (scopeAnchor?.scope === 'subject') subjectIds.add(scopeAnchor.id);
  const runIds = new Set([
    ...observations.map((obs) => obs.analysis_run_id), ...tracks.flatMap((track) => track.analysis_run_id ? [track.analysis_run_id] : []),
    ...assets.flatMap((asset) => asset.current_analysis_run_id ? [asset.current_analysis_run_id] : []),
  ]);
  const shotIds = new Set([...observations.map((obs) => obs.shot_id), ...tracks.map((track) => track.shot_id)]);
  for (const asset of assets) for (const marker of asset.live_markers ?? []) if (marker.shot_id) shotIds.add(marker.shot_id);
  for (const shot of state.shots) if (shotIds.has(shot.shot_id) && shot.analysis_run_id) runIds.add(shot.analysis_run_id);
  for (const obs of observations) for (const ref of obs.evidence_refs) runIds.add(ref.analysis_run_id);
  changed = true;
  while (changed) {
    changed = false;
    for (const run of state.analysis_runs) if (runIds.has(run.analysis_run_id) && run.supersedes_run_id && !runIds.has(run.supersedes_run_id)) {
      runIds.add(run.supersedes_run_id); changed = true;
    }
  }
  // Independence is decided on the full evidence-family graph. Preserve every
  // connected lineage dependency, including bridges with no link to this subject.
  // Only the three fields used by that graph are copied from out-of-scope assets.
  const families = sourceFamilyMap(state);
  const scopedFamilies = new Set(assetIds.map((id) => families.get(id)));
  const lineageIds = new Set(state.assets.filter((asset) => scopedFamilies.has(families.get(asset.asset_id))).map((asset) => asset.asset_id));
  const lineage_assets = state.assets.filter((asset) => lineageIds.has(asset.asset_id) && !assetIds.includes(asset.asset_id))
    .map(({ asset_id, content_hash, recording_event_id }) => ({ asset_id, content_hash, recording_event_id }));
  const snapshot: ReportDependencySnapshot = {
    snapshot_version: 1, assets, lineage_assets,
    events: state.events.filter((event) => assets.some((asset) => asset.recording_event_id === event.recording_event_id) || (scopeAnchor?.scope === 'event' && event.recording_event_id === scopeAnchor.id)),
    relationships: state.relationships.filter((rel) => lineageIds.has(rel.source_asset_id) && lineageIds.has(rel.target_asset_id)),
    shots: state.shots.filter((shot) => shotIds.has(shot.shot_id)), tracks, subject_links,
    subjects: state.subjects.filter((subject) => subjectIds.has(subject.subject_id)),
    analysis_runs: state.analysis_runs.filter((run) => runIds.has(run.analysis_run_id)), observations,
    reviews: state.reviews.filter((review) => ids.has(review.observation_id)),
  };
  // Reuse identical frozen rows across consecutive revisions, without sharing mutable
  // workspace objects. This also keeps old reports stable when the live rows change.
  const previous = scopeAnchor && [...state.report_revisions].reverse().find(r => r.scope === scopeAnchor.scope && r.scope_id === scopeAnchor.id)?.dependency_snapshot;
  const copy = structuredClone(snapshot);
  if (previous) {
    for (const [key, rows] of Object.entries(copy)) {
      const prior = previous[key as keyof ReportDependencySnapshot];
      if (!Array.isArray(rows) || !Array.isArray(prior)) continue;
      const versions = new Map(prior.filter(Object.isFrozen).map(row => [JSON.stringify(row), row]));
      rows.forEach((row, i) => { rows[i] = versions.get(JSON.stringify(row)) ?? row; });
    }
  }
  return deepFreeze(copy);
}

export const LEGACY_REPORT_NOTICE = 'This legacy revision has no immutable dependency snapshot. Only its saved sentences and evidence references are available; current workspace observations are not substituted for historical evidence.';
export const LEGACY_LINEAGE_NOTICE = 'This older snapshot did not capture lineage-only source dependencies. Its saved findings are preserved, but source independence cannot be fully reconstructed from this snapshot.';

export function reportSnapshotNotice(report: ReportRevision): string | null {
  if (!report.dependency_snapshot) return LEGACY_REPORT_NOTICE;
  return report.dependency_snapshot.lineage_assets === undefined ? LEGACY_LINEAGE_NOTICE : null;
}
