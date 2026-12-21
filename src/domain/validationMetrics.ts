import type { Observation, Review, TimeIntervalUs, ValidationAcceptanceCriteria, WorkspaceState } from './schema';
import { OBSERVATION_DICTIONARY, computeAssetUsableCoverage, getDictionaryEntry, rateEligible } from './evidenceRules';
import { activeAnalysisRun, activeAssetTracks, currentAssetObservations } from './measurementPolicy';
import { usableRegionTime } from './coverage';
import { sourceFamilyMap } from './sourceLineage';
import { isValidInterval, US_PER_SEC } from './timecode';

export function computeIntervalIoU(a: TimeIntervalUs, b: TimeIntervalUs): number {
  if (!isValidInterval(a) || !isValidInterval(b)) return 0;
  const overlap = Math.max(0, Math.min(a.end_us, b.end_us) - Math.max(a.start_us, b.start_us));
  const union = a.end_us - a.start_us + b.end_us - b.start_us - overlap;
  return union > 0 ? overlap / union : 0;
}

export interface PerEventValidationMetrics {
  event_definition_id: string; label: string; true_positives: number; false_positives: number; false_negatives: number;
  precision: number | null; recall: number | null; f1: number | null;
  mean_onset_error_ms: number | null; mean_offset_error_ms: number | null;
  fp_per_usable_subject_hour: number | null; usable_region_us: number; usable_coverage_pct: number;
  abstention_count: number; passes_criteria: boolean | null; failed_reasons: string[];
}
export interface InterAnnotatorAgreementResult {
  reviewer_pair: [string, string] | null; shared_observations: number; observed_agreement: number | null; cohens_kappa: number | null; note: string;
}
export interface ValidationStudyReport {
  evaluated_asset_count: number; split_filter: 'all' | 'calibration' | 'locked_evaluation';
  total_human_reference_events: number; total_automated_events: number; per_event: PerEventValidationMetrics[];
  inter_annotator: InterAnnotatorAgreementResult;
  /** Always false without an independently audited, immutable validation study. */
  overall_gate_passed: false;
  exploratory_criteria_met: boolean;
  scientific_status: 'research_only';
  limitations: string[];
}

function samePerson(state: WorkspaceState, a: Observation, b: Observation): boolean {
  if (a.asset_id !== b.asset_id) return false;
  const ta = state.tracks.find((track) => track.track_id === a.track_id && track.asset_id === a.asset_id);
  const tb = state.tracks.find((track) => track.track_id === b.track_id && track.asset_id === b.asset_id);
  if (!ta || !tb || ta.association_status === 'crossing_unresolved' || tb.association_status === 'crossing_unresolved') return false;
  if (a.track_id === b.track_id) return true;
  const subjects = (obs: Observation) => [...new Set(state.subject_links.filter((link) => link.status === 'active'
    && link.asset_id === obs.asset_id && link.track_id === obs.track_id).map((link) => link.subject_id))];
  const sa = subjects(a), sb = subjects(b);
  return sa.length === 1 && sb.length === 1 && sa[0] === sb[0];
}

/** Direction/side/state and cycle counts are part of a correct label, not just timing. */
export function observationValuesMatch(a: Observation, b: Observation): boolean {
  if (a.units !== b.units || a.value === null || b.value === null) return false;
  if (a.units !== getDictionaryEntry(a.event_definition_id)?.default_units) return false;
  if (['direction', 'side', 'state'].includes(a.units ?? '') && (typeof a.value !== 'string' || typeof b.value !== 'string' || !a.value.trim() || !b.value.trim())) return false;
  if (a.units === 'ms') {
    // Duration is evaluated by interval IoU and onset/offset error, not exact rounded milliseconds.
    return Number.isFinite(Number(a.value)) && Number.isFinite(Number(b.value));
  }
  if (a.units === 'cycles') return Number.isSafeInteger(Number(a.value)) && Number(a.value) > 0 && Number(a.value) === Number(b.value);
  return typeof a.value === typeof b.value && (typeof a.value === 'string'
    ? a.value.trim().toLowerCase() === (b.value as string).trim().toLowerCase() : a.value === b.value);
}

function matchEvents(state: WorkspaceState, predictions: Observation[], references: Observation[], threshold: number) {
  const preds = [...predictions].sort((a, b) => a.observation_id.localeCompare(b.observation_id));
  const refs = [...references].sort((a, b) => a.observation_id.localeCompare(b.observation_id));
  const edges = preds.map((pred) => refs.map((ref, index) => ({ index, iou: computeIntervalIoU(pred.interval, ref.interval), ref }))
    .filter((edge) => edge.iou > 0 && edge.iou >= threshold && samePerson(state, pred, edge.ref) && observationValuesMatch(pred, edge.ref))
    .sort((a, b) => b.iou - a.iou || a.ref.observation_id.localeCompare(b.ref.observation_id)));
  const assigned = new Map<number, number>();
  const visit = (predIndex: number, visited: Set<number>): boolean => {
    for (const edge of edges[predIndex]) {
      if (visited.has(edge.index)) continue;
      visited.add(edge.index);
      const prior = assigned.get(edge.index);
      if (prior === undefined || visit(prior, visited)) { assigned.set(edge.index, predIndex); return true; }
    }
    return false;
  };
  // Maximum-cardinality one-to-one matching; deterministic ordering avoids input-order-dependent TP counts.
  for (const index of preds.map((_, index) => index).sort((a, b) => edges[a].length - edges[b].length || a - b)) visit(index, new Set());
  return [...assigned].map(([refIndex, predIndex]) => ({ reference: refs[refIndex], prediction: preds[predIndex] }));
}

function splitWarnings(state: WorkspaceState): string[] {
  const warnings: string[] = [];
  const families = sourceFamilyMap(state);
  const splits = new Map<string, Set<string>>();
  for (const asset of state.assets) {
    if (asset.validation_split === 'unassigned') continue;
    const key = families.get(asset.asset_id)!;
    const set = splits.get(key) ?? new Set(); set.add(asset.validation_split); splits.set(key, set);
  }
  if ([...splits.values()].some((set) => set.size > 1)) warnings.push('A source/event family occurs in both calibration and evaluation splits; these partitions are not independent.');
  const bySubject = new Map<string, Set<string>>();
  for (const link of state.subject_links.filter((item) => item.status === 'active')) {
    const split = state.assets.find((asset) => asset.asset_id === link.asset_id)?.validation_split;
    if (!split || split === 'unassigned') continue;
    const set = bySubject.get(link.subject_id) ?? new Set(); set.add(split); bySubject.set(link.subject_id, set);
  }
  if ([...bySubject.values()].some((set) => set.size > 1)) warnings.push('A linked subject occurs in both calibration and evaluation splits; this is not a subject-disjoint evaluation.');
  return warnings;
}

/** Exploratory matching statistics. This function does not certify scientific validity or fit calibration. */
export function evaluateValidationStudy(state: WorkspaceState, splitFilter: 'all' | 'calibration' | 'locked_evaluation' = 'all', criteria = state.settings.validation_criteria): ValidationStudyReport {
  const candidates = state.assets.filter(asset => splitFilter === 'all' || asset.validation_split === splitFilter);
  const assets = candidates.filter(asset => activeAnalysisRun(state, asset)?.completion_state === 'completed');
  const observations = assets.flatMap((asset) => currentAssetObservations(state, asset));
  const refs = observations.filter((obs) => obs.source_category === 'human_annotation' && obs.finality === 'final' && obs.state === 'detected'
    && obs.review_status !== 'rejected' && obs.review_status !== 'unresolved');
  // Keep rejected detector predictions in evaluation: removing reviewed FPs would inflate precision.
  const preds = observations.filter((obs) => obs.source_category === 'automated_measurement' && obs.finality === 'final' && obs.state === 'detected');
  const criteriaValid = validCriteria(criteria);
  const mean = (values: number[]) => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
  const per_event = OBSERVATION_DICTIONARY.filter((def) => def.automated_capability === 'mediapipe_geometry_phase2').map((def): PerEventValidationMetrics => {
    const coverage = assets.map((asset) => computeAssetUsableCoverage(asset, observations.filter((obs) => obs.asset_id === asset.asset_id), activeAssetTracks(state, asset), state.subject_links, def.event_definition_id));
    const subjectTime = coverage.reduce((sum, cov) => sum + cov.total_subject_us, 0);
    const labels = refs.filter((obs) => obs.event_definition_id === def.event_definition_id);
    const predictions = preds.filter((obs) => obs.event_definition_id === def.event_definition_id);
    const matches = matchEvents(state, predictions, labels, criteriaValid ? criteria.iou_match_threshold : 1);
    const tp = matches.length, fp = predictions.length - tp, fn = labels.length - tp;
    const precision = tp + fp > 0 ? tp / (tp + fp) : null;
    const recall = tp + fn > 0 ? tp / (tp + fn) : null;
    const f1 = 2 * tp + fp + fn > 0 ? 2 * tp / (2 * tp + fp + fn) : null;
    const onset = mean(matches.map(({ prediction, reference }) => Math.abs(prediction.interval.start_us - reference.interval.start_us) / 1000));
    const offset = mean(matches.map(({ prediction, reference }) => Math.abs(prediction.interval.end_us - reference.interval.end_us) / 1000));
    const usable = coverage.reduce((sum, cov) => sum + usableRegionTime(cov, def.required_region), 0);
    const matched = new Set(matches.map(pair => pair.prediction.observation_id));
    const eligibleFp = predictions.filter(obs => !matched.has(obs.observation_id) && rateEligible(obs, state.tracks, observations)).length;
    const fpPerHour = usable > 0 ? eligibleFp / (usable / (3600 * US_PER_SEC)) : null;
    const usablePct = subjectTime > 0 ? usable / subjectTime * 100 : 0;
    const failed: string[] = [];
    if (eligibleFp < fp) failed.push('Unmatched predictions outside usable evidence are excluded from the hourly rate. Review the disputed intervals.');
    if (!criteriaValid) failed.push('Editable evaluation criteria are invalid.');
    if (!labels.length) failed.push('No eligible human reference annotations for this event.');
    if (labels.some((obs) => obs.value === null)) failed.push('A reference label has no value/direction; missing values cannot be credited as correct.');
    if (precision === null) failed.push('Precision is undefined because no final detector events were evaluated.');
    else if (precision < criteria.min_precision) failed.push(`Precision ${precision.toFixed(3)} is below ${criteria.min_precision}.`);
    if (recall !== null && recall < criteria.min_recall) failed.push(`Recall ${recall.toFixed(3)} is below ${criteria.min_recall}.`);
    if (onset !== null && onset > criteria.max_onset_error_ms) failed.push(`Mean onset error exceeds ${criteria.max_onset_error_ms} ms.`);
    if (fpPerHour === null) failed.push('Usable subject-region time is unknown or zero.');
    else if (fpPerHour > criteria.max_fp_per_usable_hour) failed.push(`Unmatched predictions per usable subject-hour exceed ${criteria.max_fp_per_usable_hour}.`);
    if (usablePct < criteria.min_usable_coverage_pct) failed.push(`Positive coverage ${usablePct.toFixed(1)}% is below ${criteria.min_usable_coverage_pct}%.`);
    return { event_definition_id: def.event_definition_id, label: def.label, true_positives: tp, false_positives: fp, false_negatives: fn,
      precision, recall, f1, mean_onset_error_ms: onset, mean_offset_error_ms: offset, fp_per_usable_subject_hour: fpPerHour,
      usable_region_us: usable, usable_coverage_pct: usablePct,
      abstention_count: observations.filter((obs) => obs.source_category === 'automated_measurement' && obs.event_definition_id === def.event_definition_id && (obs.state === 'unobservable' || obs.state === 'indeterminate')).length,
      passes_criteria: labels.length || predictions.length ? failed.length === 0 : null, failed_reasons: failed };
  });
  const obsIds = new Set(observations.map((obs) => obs.observation_id));
  const leakage = splitWarnings(state);
  return { evaluated_asset_count: assets.length, split_filter: splitFilter, total_human_reference_events: refs.length, total_automated_events: preds.length,
    per_event, inter_annotator: computeInterAnnotatorAgreement(state.reviews.filter((review) => obsIds.has(review.observation_id))),
    overall_gate_passed: false, scientific_status: 'research_only',
    exploratory_criteria_met: criteriaValid && leakage.length === 0 && per_event.every((row) => row.passes_criteria === true),
    limitations: [
      `${candidates.length - assets.length} source(s) without a completed current run excluded. Hourly rates require full event coverage. Raw matching retains disputed predictions.`,
      'Research matching statistics only. No immutable independent validation study, calibration artifact, or deployment approval is established here.',
      'Human annotations may be incomplete or influenced by model output. Unmatched predictions/reference labels are provisional FP/FN counts until exhaustive independent reference coverage is established.',
      'A split label does not freeze a dataset. Thresholds are editable; results do not establish a predeclared protocol or subject/event-disjoint holdout.',
      'All supported event classes need evaluation; unevaluated classes never count as a passing overall result.', ...leakage,
    ] };
}

export function validCriteria(criteria: ValidationAcceptanceCriteria): boolean {
  return [criteria.min_precision, criteria.min_recall, criteria.iou_match_threshold].every((value) => Number.isFinite(value) && value >= 0 && value <= 1)
    && Number.isFinite(criteria.min_usable_coverage_pct) && criteria.min_usable_coverage_pct >= 0 && criteria.min_usable_coverage_pct <= 100
    && Number.isFinite(criteria.max_onset_error_ms) && criteria.max_onset_error_ms >= 0
    && Number.isFinite(criteria.max_fp_per_usable_hour) && criteria.max_fp_per_usable_hour >= 0;
}

/** Agreement between review decisions; independence/blinding cannot be inferred from reviewer names. */
export function computeInterAnnotatorAgreement(reviews: Review[]): InterAnnotatorAgreementResult {
  const latest = new Map<string, Map<string, Review>>();
  for (const review of reviews) {
    const name = review.reviewer.trim(); if (!name) continue;
    const row = latest.get(review.observation_id) ?? new Map<string, Review>();
    const old = row.get(name);
    if (!old || Date.parse(review.reviewed_at_iso) > Date.parse(old.reviewed_at_iso) || (Date.parse(review.reviewed_at_iso) === Date.parse(old.reviewed_at_iso) && review.review_id > old.review_id)) row.set(name, review);
    latest.set(review.observation_id, row);
  }
  const names = [...new Set([...latest.values()].flatMap((row) => [...row.keys()]))].sort();
  let pair: [string, string] | null = null;
  let shared: Array<[Review['decision'], Review['decision']]> = [];
  for (let a = 0; a < names.length; a++) for (let b = a + 1; b < names.length; b++) {
    const values: typeof shared = [];
    for (const row of latest.values()) {
      const ra = row.get(names[a]), rb = row.get(names[b]); if (ra && rb) values.push([ra.decision, rb.decision]);
    }
    if (values.length > shared.length) { pair = [names[a], names[b]]; shared = values; }
  }
  const n = shared.length;
  if (!n) return { reviewer_pair: pair, shared_observations: 0, observed_agreement: null, cohens_kappa: null, note: 'At least two named reviewers must have decisions on shared observations. Independence is not established by this workflow.' };
  const po = shared.filter(([a, b]) => a === b).length / n;
  const decisions: Review['decision'][] = ['confirmed', 'corrected', 'rejected', 'unresolved'];
  const pe = decisions.reduce((sum, label) => sum + shared.filter(([a]) => a === label).length / n * shared.filter(([, b]) => b === label).length / n, 0);
  const kappa = pe < 1 ? (po - pe) / (1 - pe) : null;
  return { reviewer_pair: pair, shared_observations: n, observed_agreement: po, cohens_kappa: kappa,
    note: `Review-decision agreement over ${n} shared observation(s). Reviewer independence and blindness are not established.${kappa === null ? ' Cohen’s kappa is undefined because expected agreement is one; observed agreement is shown separately.' : ''}` };
}
