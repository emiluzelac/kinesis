import { useRef, useState, type FormEvent } from 'react';
import {
  DangerTriangleLinear,
  InfoCircleLinear,
  GraphLinear,
  Tuning2Linear,
  ShieldCheckLinear,
} from '@emiluzelac/icona';
import type {
  ValidationAcceptanceCriteria,
  WorkspaceState,
} from '../domain/schema';
import { evaluateValidationStudy, validCriteria } from '../domain/validationMetrics';
import {
  Summary,
  Button,
  DataList,
  DataListCell,
  DataListColumn,
  DataListHeader,
  DataListRow,
  Field,
  Input,
  Label,
  Select,
} from './ui';

interface ValidationWorkspaceProps {
  state: WorkspaceState;
  onUpdateCriteria: (criteria: ValidationAcceptanceCriteria) => Promise<boolean>;
}

export function ValidationWorkspace({
  state,
  onUpdateCriteria,
}: ValidationWorkspaceProps) {
  const [splitFilter, setSplitFilter] = useState<'all' | 'calibration' | 'locked_evaluation'>('all');
  const [draft, setDraft] = useState<ValidationAcceptanceCriteria>(
    state.settings.validation_criteria,
  );
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const savePendingRef = useRef(false);
  const updateDraft = (next: ValidationAcceptanceCriteria) => {
    setDraft(next);
    setSavedNotice(null);
  };

  const selectedCount = state.assets.filter(a => splitFilter === 'all' || a.validation_split === splitFilter).length;
  const study = evaluateValidationStudy(state, splitFilter, state.settings.validation_criteria);

  const handleSaveCriteria = async (e: FormEvent) => {
    e.preventDefault();
    if (savePendingRef.current) return;
    if (!validCriteria(draft)) { setSavedNotice('Enter finite thresholds within the permitted ranges.'); return; }
    savePendingRef.current = true;
    setSaving(true);
    setSavedNotice('Saving thresholds…');
    try {
      const saved = await onUpdateCriteria({ ...draft });
      setSavedNotice(saved
        ? 'Exploratory thresholds saved. These editable settings are not a predeclared, locked study protocol.'
        : 'Thresholds were not saved. Your draft is retained; resolve the storage error and retry.');
    } catch {
      setSavedNotice('Thresholds were not saved. Your draft is retained; resolve the storage error and retry.');
    } finally {
      savePendingRef.current = false;
      setSaving(false);
    }
  };

  return (
    <div className="validation-page space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-2xl font-bold tracking-tight text-foreground">
            Check tracking accuracy
          </h1>
          <p className="max-w-3xl text-sm text-muted-foreground">
            Compare automatic measurements with observations that a person has reviewed. These results describe this workspace only.
          </p>
        </div>

        <div className="w-56">
          <Field>
            <Label htmlFor="val-split-filter">Recordings to check</Label>
            <Select
              id="val-split-filter"
              value={splitFilter}
              onChange={(e) =>
                setSplitFilter(e.target.value as 'all' | 'calibration' | 'locked_evaluation')
              }
            >
              <option value="all">All Recordings ({state.assets.length})</option>
              <option value="calibration">
                Calibration-Labeled Sources ({state.assets.filter((a) => a.validation_split === 'calibration').length})
              </option>
              <option value="locked_evaluation">
                Evaluation-Labeled Sources ({state.assets.filter((a) => a.validation_split === 'locked_evaluation').length})
              </option>
            </Select>
          </Field>
        </div>
      </div>

      {/* Summary KPI Strip */}
      <section className="validation-metrics">
        <div className="rounded-2xl glass-flat p-4 space-y-1">
          <p className="text-xs text-muted-foreground">Completed analyses</p>
          <p className="font-mono text-2xl font-bold text-foreground tabular-nums">
            {study.evaluated_asset_count} of {selectedCount}
          </p>
          <p className="text-xs text-muted-foreground">
            {selectedCount > study.evaluated_asset_count
              ? 'Validation excludes recordings with only manual notes or unfinished analysis.'
              : 'Among the selected recordings'}
          </p>
        </div>
        <div className="rounded-2xl glass-flat p-4 space-y-1">
          <p className="text-xs text-muted-foreground">Human observations</p>
          <p className="font-mono text-2xl font-bold text-foreground tabular-nums">
            {study.total_human_reference_events}
          </p>
          <p className="text-xs text-muted-foreground">
            Added by a reviewer
          </p>
        </div>
        <div className="rounded-2xl glass-flat p-4 space-y-1">
          <p className="text-xs text-muted-foreground">Detected movements</p>
          <p className="font-mono text-2xl font-bold text-foreground tabular-nums">
            {study.total_automated_events}
          </p>
          <p className="text-xs text-muted-foreground">
            From completed tracking
          </p>
        </div>
        <div className="rounded-2xl glass-flat p-4 space-y-1">
          <p className="text-xs text-muted-foreground">Accuracy</p>
          <p className="mt-1 flex items-center gap-1.5 text-sm font-semibold text-foreground">
            <DangerTriangleLinear className="size-4 text-amber-600 dark:text-amber-400" aria-hidden="true" />
            <span>Research only — unvalidated</span>
          </p>
          <p className="text-xs text-muted-foreground">
            {study.exploratory_criteria_met ? 'All exploratory per-event checks met; independent validation is still required.' : 'Exploratory checks incomplete or unmet.'}
          </p>
        </div>
      </section>

      {(!study.total_human_reference_events || !study.total_automated_events) &&
        <section className="validation-start">
          <h2>How to check a recording</h2>
          <ol>
            <li><span>Open a recording in the workspace and choose <strong>Analyze video</strong>.</span></li>
            <li><span>Use <strong>Add note</strong> to record the movements you see and when they happen.</span></li>
            <li>Return here to compare detected movements with your notes.</li>
          </ol>
          <p>Use independent reviewers and separate test recordings before drawing conclusions about accuracy.</p>
        </section>}
      <details className="validation-detail" key={study.total_human_reference_events?'with-notes':'empty'}
        open={!!(study.total_human_reference_events && study.total_automated_events)}>
        <Summary><GraphLinear />Matches and timing by movement</Summary>
      <section className="text-xs text-muted-foreground space-y-2">
        {study.limitations.map((limitation) => <p key={limitation}>{limitation}</p>)}
      </section>
      {/* Per-Event Metrics Table */}
      <section className="space-y-3">
        <div className="flex items-center gap-2">
          <ShieldCheckLinear className="size-4 text-muted-foreground" aria-hidden="true" />
          <h2 className="text-base font-semibold text-foreground">
            Results by movement
          </h2>
        </div>

        <p className="metric-help">TP, FP, and FN count true positives, false positives, and missed movements. Precision and recall measure how often a detection is correct and how many reviewed movements were found. F1 combines both.</p>
        <DataList aria-label="Validation metrics by event" columns="1.3fr 0.7fr 0.9fr 0.9fr 0.9fr 0.8fr 1.1fr">
          <DataListHeader>
            <DataListColumn>Movement</DataListColumn>
            <DataListColumn align="right">TP / FP / FN</DataListColumn>
            <DataListColumn align="right">Prec / Rec / F1</DataListColumn>
            <DataListColumn align="right">Start / end error</DataListColumn>
            <DataListColumn align="right">Unmatched per subject hour</DataListColumn>
            <DataListColumn align="right">Coverage / abstentions</DataListColumn>
            <DataListColumn>Exploratory check</DataListColumn>
          </DataListHeader>

          {study.per_event.map((row) => (
            <DataListRow key={row.event_definition_id}>
              <DataListCell>
                <p className="font-semibold text-foreground">{row.label}</p>
                <p className="font-mono text-xs text-muted-foreground">
                  {row.event_definition_id}
                </p>
              </DataListCell>
              <DataListCell align="right" className="font-mono text-xs tabular-nums">
                {row.true_positives} / {row.false_positives} / {row.false_negatives}
              </DataListCell>
              <DataListCell align="right" className="font-mono text-xs tabular-nums">
                {row.precision !== null ? row.precision.toFixed(2) : '—'} /{' '}
                {row.recall !== null ? row.recall.toFixed(2) : '—'} /{' '}
                {row.f1 !== null ? row.f1.toFixed(2) : '—'}
              </DataListCell>
              <DataListCell align="right" className="font-mono text-xs tabular-nums">
                {row.mean_onset_error_ms !== null ? `${row.mean_onset_error_ms.toFixed(1)}ms` : '—'} /{' '}
                {row.mean_offset_error_ms !== null ? `${row.mean_offset_error_ms.toFixed(1)}ms` : '—'}
              </DataListCell>
              <DataListCell align="right" className="font-mono text-xs tabular-nums">
                {row.fp_per_usable_subject_hour !== null
                  ? row.fp_per_usable_subject_hour.toFixed(1)
                  : '—'}
              </DataListCell>
              <DataListCell align="right" className="font-mono text-xs tabular-nums">
                {row.usable_coverage_pct.toFixed(1)}% · {row.abstention_count}
              </DataListCell>
              <DataListCell className="text-xs">
                {row.passes_criteria === null ? (
                  <span className="text-muted-foreground">No pairs yet</span>
                ) : row.passes_criteria ? (
                  <span className="font-medium text-emerald-700 dark:text-emerald-400">
                    Meets editable thresholds
                  </span>
                ) : (
                  <span className="text-amber-700 dark:text-amber-300">
                    {row.failed_reasons[0]}
                  </span>
                )}
              </DataListCell>
            </DataListRow>
          ))}
        </DataList>
      </section>
      </details>
      <details className="validation-detail">
        <Summary><Tuning2Linear />Review rules and accuracy thresholds</Summary>
      <section className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="space-y-4">
          <div className="space-y-1">
            <h2 className="text-base font-semibold text-foreground">
              Reviewer agreement (Cohen’s kappa)
            </h2>
            <p className="text-xs text-muted-foreground">
              Measures agreement between recorded review decisions. This interface does not establish reviewer independence or blindness to model outputs.
            </p>
          </div>

          <dl className="grid grid-cols-3 gap-3 text-xs">
            <div>
              <dt className="text-muted-foreground">Shared observations</dt>
              <dd className="mt-1 font-mono text-lg font-semibold text-foreground tabular-nums">
                {study.inter_annotator.shared_observations}
              </dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Observed agreement</dt>
              <dd className="mt-1 font-mono text-lg font-semibold text-foreground tabular-nums">
                {study.inter_annotator.observed_agreement !== null
                  ? `${(study.inter_annotator.observed_agreement * 100).toFixed(1)}%`
                  : '—'}
              </dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Cohen’s Kappa (κ)</dt>
              <dd className="mt-1 font-mono text-lg font-semibold text-foreground tabular-nums">
                {study.inter_annotator.cohens_kappa !== null
                  ? study.inter_annotator.cohens_kappa.toFixed(3)
                  : '—'}
              </dd>
            </div>
          </dl>

          <div className="flex items-start gap-2 rounded-xl bg-foreground/[0.03] p-3 text-xs text-muted-foreground">
            <InfoCircleLinear className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <span>{study.inter_annotator.note}</span>
          </div>
        </div>

        <form onSubmit={handleSaveCriteria} className="space-y-4">
          <div className="space-y-1">
            <h2 className="text-base font-semibold text-foreground">
              Exploratory thresholds
            </h2>
            <p className="text-xs text-muted-foreground">
              These values can be changed after inspecting results and do not lock a study. A deployment validation requires a separately frozen protocol, independent complete labels, appropriate holdouts, uncertainty estimates, and an audited acceptance decision.
            </p>
          </div>

          <fieldset disabled={saving} className="grid grid-cols-2 sm:grid-cols-3 gap-3">
            <Field>
              <Label htmlFor="crit-prec">Min. precision</Label>
              <Input
                id="crit-prec"
                type="number"
                step="0.05"
                min="0"
                max="1"
                value={draft.min_precision}
                onChange={(e) =>
                  updateDraft({ ...draft, min_precision: Number(e.target.value) })
                }
                className="font-mono tabular-nums"
              />
            </Field>
            <Field>
              <Label htmlFor="crit-rec">Min. recall</Label>
              <Input
                id="crit-rec"
                type="number"
                step="0.05"
                min="0"
                max="1"
                value={draft.min_recall}
                onChange={(e) =>
                  updateDraft({ ...draft, min_recall: Number(e.target.value) })
                }
                className="font-mono tabular-nums"
              />
            </Field>
            <Field>
              <Label htmlFor="crit-iou">Match IoU</Label>
              <Input
                id="crit-iou"
                type="number"
                step="0.05"
                min="0.05"
                max="1"
                value={draft.iou_match_threshold}
                onChange={(e) =>
                  updateDraft({ ...draft, iou_match_threshold: Number(e.target.value) })
                }
                className="font-mono tabular-nums"
              />
            </Field>
            <Field>
              <Label htmlFor="crit-onset">Max. start error (ms)</Label>
              <Input
                id="crit-onset"
                type="number"
                step="50"
                min="50"
                value={draft.max_onset_error_ms}
                onChange={(e) =>
                  updateDraft({ ...draft, max_onset_error_ms: Number(e.target.value) })
                }
                className="font-mono tabular-nums"
              />
            </Field>
            <Field>
              <Label htmlFor="crit-fphr">Max. unmatched per subject hour</Label>
              <Input
                id="crit-fphr"
                type="number"
                step="1"
                min="0"
                value={draft.max_fp_per_usable_hour}
                onChange={(e) =>
                  updateDraft({ ...draft, max_fp_per_usable_hour: Number(e.target.value) })
                }
                className="font-mono tabular-nums"
              />
            </Field>
            <Field>
              <Label htmlFor="crit-cov">Min. coverage (%)</Label>
              <Input
                id="crit-cov"
                type="number"
                step="5"
                min="0"
                max="100"
                value={draft.min_usable_coverage_pct}
                onChange={(e) =>
                  updateDraft({ ...draft, min_usable_coverage_pct: Number(e.target.value) })
                }
                className="font-mono tabular-nums"
              />
            </Field>
          </fieldset>

          <div className="flex items-center justify-between gap-2">
            <span role="status" className="text-xs text-muted-foreground">{savedNotice ?? ''}</span>
            <Button type="submit" variant="primary" size="sm" disabled={saving}>
              {saving ? 'Saving Criteria…' : 'Save Criteria'}
            </Button>
          </div>
        </form>
      </section>
      </details>
    </div>
  );
}
