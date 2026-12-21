import type { AnalysisRun, Asset, Observation, Track, WorkspaceState } from './schema';

/** One explicit run owns current automated results. Older runs remain evidence history. */
export function activeAnalysisRun(state: Pick<WorkspaceState, 'analysis_runs'>, asset: Asset): AnalysisRun | undefined {
  if (asset.current_analysis_run_id !== undefined) {
    return asset.current_analysis_run_id === null ? undefined : state.analysis_runs.find((run) => run.asset_id === asset.asset_id && run.analysis_run_id === asset.current_analysis_run_id);
  }
  const runs = state.analysis_runs.filter((run) => run.asset_id === asset.asset_id)
    .sort((a, b) => Date.parse(b.started_at_iso) - Date.parse(a.started_at_iso) || b.analysis_run_id.localeCompare(a.analysis_run_id));
  return runs.find((run) => run.completion_state === 'completed')
    ?? runs.find((run) => run.completion_state === 'manual_coding');
}

export function evidenceInspectorRun(analysisRuns: AnalysisRun[], asset: Asset, observation: Observation | null): AnalysisRun | undefined {
  return observation
    ? analysisRuns.find((run) => run.analysis_run_id === observation.analysis_run_id && run.asset_id === asset.asset_id && observation.asset_id === asset.asset_id)
    : activeAnalysisRun({ analysis_runs: analysisRuns }, asset);
}

export function activeAssetTracks(state: WorkspaceState, asset: Asset): Track[] {
  const run = activeAnalysisRun(state, asset);
  if (run && ['incomplete', 'failed', 'cancelled'].includes(run.completion_state) && run.provider_id !== 'live-capture-provisional') return [];
  return state.tracks.filter((track) => track.asset_id === asset.asset_id && (
    run ? track.analysis_run_id === run.analysis_run_id || (!track.analysis_run_id && !asset.current_analysis_run_id) : !track.analysis_run_id
  ));
}

export function currentAssetObservations(state: WorkspaceState, asset: Asset): Observation[] {
  const run = activeAnalysisRun(state, asset);
  return state.observations.filter((obs) => obs.asset_id === asset.asset_id && (
    obs.source_category !== 'automated_measurement' || (run?.completion_state === 'completed' && obs.analysis_run_id === run.analysis_run_id)
  ));
}

export const REPORTED_COUNT_POLICY = 'Final detections from the current automated run, excluding rejected and unresolved rows. Human annotations are a separate reference population; confirmed detections are a subset, not additional events.';

export function isReportedDetection(obs: Observation): boolean {
  return obs.source_category === 'automated_measurement' && obs.finality === 'final'
    && obs.state === 'detected' && obs.review_status !== 'rejected' && obs.review_status !== 'unresolved';
}

export function countPopulations(observations: Observation[]): { automated: number; human: number; confirmed: number } {
  const automated = observations.filter(isReportedDetection);
  return {
    automated: automated.length,
    human: observations.filter((obs) => obs.source_category === 'human_annotation' && obs.finality === 'final'
      && obs.state === 'detected' && obs.review_status !== 'rejected' && obs.review_status !== 'unresolved').length,
    confirmed: automated.filter((obs) => obs.review_status === 'confirmed' || obs.review_status === 'corrected').length,
  };
}
