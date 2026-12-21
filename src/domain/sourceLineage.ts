import type { Asset, SourceLineageAsset, SourceRelationship, WorkspaceState } from './schema';
import { activeAnalysisRun } from './measurementPolicy';

/** The same undirected evidence-family graph governs all comparison/aggregation screens. */
export function sourceFamilyMap(state: { assets: SourceLineageAsset[]; lineage_assets?: SourceLineageAsset[]; relationships: SourceRelationship[] }): Map<string, string> {
  const assets = [...new Map([...(state.lineage_assets ?? []), ...state.assets].map((asset) => [asset.asset_id, asset])).values()];
  const parent = new Map(assets.map((asset) => [asset.asset_id, asset.asset_id]));
  const root = (id: string): string => {
    const p = parent.get(id) ?? id;
    if (p === id) return id;
    const result = root(p); parent.set(id, result); return result;
  };
  const join = (a: string, b: string) => {
    if (!parent.has(a) || !parent.has(b)) return;
    const ra = root(a), rb = root(b);
    if (ra !== rb) parent.set(ra > rb ? ra : rb, ra > rb ? rb : ra);
  };
  const hashOwner = new Map<string, string>();
  const eventOwner = new Map<string, string>();
  for (const asset of assets) {
    if (asset.content_hash) {
      const prior = hashOwner.get(asset.content_hash);
      if (prior) join(prior, asset.asset_id); else hashOwner.set(asset.content_hash, asset.asset_id);
    }
    if (asset.recording_event_id) {
      const prior = eventOwner.get(asset.recording_event_id);
      if (prior) join(prior, asset.asset_id); else eventOwner.set(asset.recording_event_id, asset.asset_id);
    }
  }
  for (const rel of state.relationships) if (rel.relation_type !== 'uncertain') join(rel.source_asset_id, rel.target_asset_id);
  return new Map(assets.map((asset) => [asset.asset_id, root(asset.asset_id)]));
}

export function sameSourceFamily(state: WorkspaceState, a: string, b: string): boolean {
  const families = sourceFamilyMap(state);
  return families.has(a) && families.get(a) === families.get(b);
}

export function latestPairRelationship(state: Pick<WorkspaceState, 'relationships'>, a: string, b: string): SourceRelationship | undefined {
  return state.relationships.filter((rel) => (rel.source_asset_id === a && rel.target_asset_id === b)
    || (rel.source_asset_id === b && rel.target_asset_id === a)).at(-1);
}

export function uncertainFamilyRelationship(state: WorkspaceState, a: string, b: string): boolean {
  const families = sourceFamilyMap(state);
  const left = families.get(a), right = families.get(b);
  return left !== right && state.relationships.some((rel) => rel.relation_type === 'uncertain' && (
    (families.get(rel.source_asset_id) === left && families.get(rel.target_asset_id) === right)
    || (families.get(rel.source_asset_id) === right && families.get(rel.target_asset_id) === left)
  ));
}

export function assetMeasurementProblems(state: WorkspaceState, asset: Asset, definitionId: string): string[] {
  const issues: string[] = [];
  if (!asset.replayable || asset.retention_status !== 'retained') issues.push('Source media is unavailable for replay.');
  if (!asset.hash_verified) issues.push('Source hash is not verified.');
  if (!asset.recording_event_id || !state.events.some((event) => event.recording_event_id === asset.recording_event_id)) issues.push('Recording event is unassigned.');
  const run = activeAnalysisRun(state, asset);
  if (!run || run.completion_state !== 'completed') issues.push('No current completed automated run.');
  if (run && run.source_hash !== asset.content_hash) issues.push('Current run does not match the source hash.');
  if (!run?.event_definition_versions[definitionId]) issues.push('Current run has no versioned definition for this event.');
  const cond = asset.segment_condition;
  if (!cond || cond.speaking_state === 'unknown' || cond.posture_state === 'unknown' || !cond.camera_view.trim() || /^(unspecified|unknown)$/i.test(cond.camera_view.trim())) issues.push('Speaking, posture, or camera conditions are unknown.');
  return issues;
}

export function measurementSignature(state: WorkspaceState, asset: Asset, definitionId: string): string | null {
  const run = activeAnalysisRun(state, asset);
  if (!run) return null;
  const calibration = [...new Set(state.observations.filter((obs) => obs.asset_id === asset.asset_id && obs.analysis_run_id === run.analysis_run_id
    && obs.event_definition_id === definitionId && obs.source_category === 'automated_measurement').map((obs) => obs.calibration_version ?? 'uncalibrated'))].sort();
  // A zero-event recording is still an uncalibrated measurement, not a different method.
  if (calibration.length === 0) calibration.push('uncalibrated');
  return JSON.stringify({
    provider: run.provider_id, version: run.provider_version, definition: run.event_definition_versions[definitionId] ?? null,
    config: run.config_fingerprint ?? run.config_summary, smoothing: run.smoothing_params ?? null, calibration,
    speaking: asset.segment_condition.speaking_state, posture: asset.segment_condition.posture_state,
    camera: asset.segment_condition.camera_view.trim().toLowerCase(),
  });
}
