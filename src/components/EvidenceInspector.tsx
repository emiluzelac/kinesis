import { coverageRows } from '../domain/trackingLabels';
import { gapDuration, measurementGaps } from '../domain/measurementGaps';
import { useState } from 'react';
import {
  CheckCircleLinear,
  ClockCircleLinear,
  CloseCircleLinear,
  DangerTriangleLinear,
  InfoCircleLinear,
  PlayLinear,
  TrashBinTrashLinear,
} from '@emiluzelac/icona';
import {
  REASON_CODE_LABELS,
  computeAssetUsableCoverage,
  getDictionaryEntry,
} from '../domain/evidenceRules';
import type {
  AnalysisRun,
  Asset,
  Observation,
  Review,
  Subject,
  SubjectLink,
  Track,
} from '../domain/schema';
import { formatDurationCompactUs, formatIntervalUs, formatTimecodeUs } from '../domain/timecode';
import { evidenceInspectorRun } from '../domain/measurementPolicy';
import { CoverageBars } from './CoverageBars';
import { usableRegionTime } from '../domain/coverage';
import { Summary, Button, Checkbox, Field, Input, Label, Separator, Tab, TabGroup, TabList, TabPanel, TabPanels, Textarea } from './ui';

interface EvidenceInspectorProps {
  asset: Asset;
  sourceAvailable: boolean;
  viewedRunId: string | null;
  eventTitle: string | null;
  tracks: Track[];
  subjects: Subject[];
  subjectLinks: SubjectLink[];
  analysisRuns: AnalysisRun[];
  observations: Observation[];
  selectedObservation: Observation | null;
  reviews: Review[];
  onSeekToInterval: (startUs: number) => void;
  onSubmitReview: (params: {
    observationId: string;
    reviewer: string;
    decision: 'confirmed' | 'rejected' | 'unresolved';
    reasonNote: string;
  }) => Promise<boolean>;
  onEditProvenance: () => void;
  onDeleteNote: (id: string) => void;
  onDeleteSourceOriginal: (assetId: string) => void;
}

const STATE_LABEL: Record<Observation['state'], string> = {
  detected: 'Detected',
  not_detected: 'Not detected (bounded)',
  unobservable: 'Unobservable',
  indeterminate: 'Indeterminate',
};

export function EvidenceInspector({
  asset,
  eventTitle, sourceAvailable, viewedRunId,
  tracks,
  subjects,
  subjectLinks,
  analysisRuns,
  observations,
  selectedObservation,
  reviews,
  onSeekToInterval,
  onSubmitReview,
  onEditProvenance,
  onDeleteSourceOriginal,
  onDeleteNote,
}: EvidenceInspectorProps) {
  const [reviewerName, setReviewerName] = useState('');
  const [inspected, setInspected] = useState(false);
  const [savingReview, setSavingReview] = useState(false);
  const [reviewNote, setReviewNote] = useState('');
  const [reviewError, setReviewError] = useState<string | null>(null);

  const run = analysisRuns.find(r => r.analysis_run_id === viewedRunId && r.asset_id === asset.asset_id) ?? evidenceInspectorRun(analysisRuns, asset, selectedObservation);
  const coverageTracks = tracks.filter((track) => track.asset_id === asset.asset_id && (run ? track.analysis_run_id === run.analysis_run_id || (!track.analysis_run_id && !asset.current_analysis_run_id) : !track.analysis_run_id));
  const gaps = measurementGaps(coverageTracks);
  const cov = computeAssetUsableCoverage(asset, observations, coverageTracks, subjectLinks);

  const obsDef = selectedObservation
    ? getDictionaryEntry(selectedObservation.event_definition_id)
    : undefined;
  const eventCoverage = selectedObservation ? computeAssetUsableCoverage(asset, observations, coverageTracks, subjectLinks, selectedObservation.event_definition_id) : null;
  const obsReviews = selectedObservation
    ? reviews.filter((r) => r.observation_id === selectedObservation.observation_id)
    : [];

  const subjectForObs = (() => {
    if (!selectedObservation) return null;
    const link = subjectLinks.find(
      (l) => l.track_id === selectedObservation.track_id && l.status === 'active',
    );
    if (!link) return null;
    return subjects.find((s) => s.subject_id === link.subject_id) ?? null;
  })();

  const handleDecision = async (decision: 'confirmed' | 'rejected' | 'unresolved') => {
    if (!selectedObservation) return;
    if (!reviewerName.trim()) {
      setReviewError('Enter a reviewer identifier before recording a decision.');
      return;
    }
    if (savingReview) return;
    if (decision === 'confirmed' && !(sourceAvailable && inspected)) {
      setReviewError('Attach the original and inspect this interval before confirming.');
      return;
    }
    setReviewError(null);
    setSavingReview(true);
    const saved = await onSubmitReview({
      observationId: selectedObservation.observation_id,
      reviewer: reviewerName.trim(),
      decision,
      reasonNote: [sourceAvailable && inspected ? 'Reviewer attested to inspecting the source interval.' : 'Metadata-only review.', reviewNote.trim()].filter(Boolean).join(' '),
    });
    setSavingReview(false);
    if (!saved) { setReviewError('Review not saved. Your draft is still here.'); return; }
    setReviewNote('');
    setInspected(false);
  };

  return (
    <aside
      aria-label="Evidence inspector"
      className="flex flex-col frost space-y-4"
    >
      <TabGroup>
        <TabList className="w-full justify-between">
          <Tab className="flex-1 text-center">Evidence</Tab>
          <Tab className="flex-1 text-center">Coverage</Tab>
          <Tab className="flex-1 text-center">Source</Tab>
        </TabList>

        <TabPanels>
          {/* TAB 1: Selected Observation Evidence & Review */}
          <TabPanel className="space-y-4">
            {!selectedObservation ? (
              <div className="rounded-xl bg-foreground/[0.03] p-5 text-center space-y-2">
                <InfoCircleLinear className="mx-auto size-6 text-muted-foreground" aria-hidden="true" />
                <p className="text-sm font-medium text-foreground">No observation selected</p>
                <p className="text-xs text-muted-foreground">
                  Choose an observation from the list or timeline to inspect the evidence and record your decision.
                </p>
              </div>
            ) : (
              <>
                <div className="space-y-2">
                  <div className="evidence-title flex items-start justify-between gap-2">
                    <div>
                      <h3 className="text-base font-semibold text-foreground">
                        {obsDef?.label ?? selectedObservation.event_definition_id}
                      </h3>
                      <p className="text-xs text-muted-foreground">
                        {STATE_LABEL[selectedObservation.state]} · {selectedObservation.finality} ·{' '}
                        {selectedObservation.source_category.replace('_', ' ')}
                      </p>
                    </div>
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={!sourceAvailable || !asset.replayable || asset.retention_status === 'deleted_source_unavailable'}
                      onClick={() => onSeekToInterval(selectedObservation.interval.start_us)}
                    >
                      <PlayLinear className="size-3.5" aria-hidden="true" />
                      <span>Seek</span>
                    </Button>
                  </div>

                  <p className="rounded-lg bg-foreground/[0.04] p-3 text-sm leading-relaxed text-foreground">
                    {selectedObservation.plain_description}
                  </p>

                  {['human_annotation', 'participant_statement'].includes(selectedObservation.source_category) && (
                    <Button variant="outline" size="sm" onClick={() => onDeleteNote(selectedObservation.observation_id)}>
                      Delete note
                    </Button>
                  )}
                  {selectedObservation.transcript_source && (
                    <div className="rounded-lg border border-border p-3 text-xs space-y-1">
                      <p className="font-medium text-foreground">
                        Attributed Transcript ({selectedObservation.transcript_source.transcript_ref})
                      </p>
                      <p className="italic text-foreground">
                        “{selectedObservation.transcript_source.verbatim_quote}”
                      </p>
                      <p className="text-muted-foreground">
                        Evidence of what was spoken only — not independent verification of internal state.
                      </p>
                    </div>
                  )}
                </div>

                {/* Structured Provenance Facts */}
                <details className="technical-review"><Summary>Measurement details and definition</Summary>
                <dl className="grid grid-cols-2 gap-x-3 gap-y-2 text-xs">
                  <div>
                    <dt className="text-muted-foreground">Interval [start, end)</dt>
                    <dd className="font-mono font-medium text-foreground tabular-nums">
                      {formatIntervalUs(selectedObservation.interval)}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">Review status</dt>
                    <dd
                      data-testid="inspector-review-status"
                      className="font-medium capitalize text-foreground"
                    >
                      {selectedObservation.review_status}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">Track and subject</dt>
                    <dd className="text-foreground truncate">
                      {selectedObservation.track_id}
                      {subjectForObs ? ` · ${subjectForObs.alias}` : ' · Unlinked'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">Measured value</dt>
                    <dd className="font-mono text-foreground tabular-nums">
                      {selectedObservation.value !== null
                        ? `${selectedObservation.value}${
                            selectedObservation.units &&
                            !['direction', 'state', 'quote', 'side'].includes(
                              selectedObservation.units,
                            )
                              ? ` ${selectedObservation.units}`
                              : ''
                          }`
                        : 'Unknown'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">Calibrated confidence</dt>
                    <dd className="font-mono text-foreground tabular-nums">
                      {selectedObservation.calibrated_confidence !== null
                        ? `${(selectedObservation.calibrated_confidence * 100).toFixed(1)}% (${selectedObservation.calibration_version})`
                        : 'Unknown (uncalibrated)'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">Evidence reference</dt>
                    <dd className="font-mono text-foreground truncate">
                      {selectedObservation.evidence_refs[0]?.evidence_id ?? 'None'}
                    </dd>
                  </div>
                  {(selectedObservation.raw_score !== null ||
                    (selectedObservation.smoothed_value !== undefined &&
                      selectedObservation.smoothed_value !== null)) && (
                    <>
                      <div>
                        <dt className="text-muted-foreground">Raw detector score</dt>
                        <dd className="font-mono text-foreground tabular-nums">
                          {selectedObservation.raw_score !== null
                            ? selectedObservation.raw_score.toFixed(3)
                            : 'Unknown'}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-muted-foreground">Smoothed value</dt>
                        <dd className="font-mono text-foreground tabular-nums">
                          {selectedObservation.smoothed_value !== undefined &&
                          selectedObservation.smoothed_value !== null
                            ? selectedObservation.smoothed_value.toFixed(3)
                            : 'Unknown'}
                        </dd>
                      </div>
                    </>
                  )}
                </dl>
                {selectedObservation.raw_score_semantics && (
                  <p className="text-[11px] text-muted-foreground">
                    Score semantics: {selectedObservation.raw_score_semantics} (not a calibrated probability).
                  </p>
                )}

                {selectedObservation.reason_codes.length > 0 && (
                  <div className="space-y-1 rounded-lg bg-amber-500/10 border border-amber-500/30 p-3 text-xs">
                    <p className="font-semibold text-foreground">Measurement limits</p>
                    <ul className="list-disc pl-4 space-y-0.5 text-muted-foreground">
                      {selectedObservation.reason_codes.map((code) => (
                        <li key={code}>
                          <span className="font-mono text-foreground">{code}</span> —{' '}
                          {REASON_CODE_LABELS[code] ?? code}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {obsDef && (
                  <div className="space-y-1 text-xs text-muted-foreground">
                    <p className="font-medium text-foreground">Definition ({obsDef.event_definition_id})</p>
                    <p>{obsDef.operational_meaning}</p>
                    <p>
                      <span className="font-medium text-foreground">Excluded interpretations:</span>{' '}
                      {obsDef.disallowed_interpretations.join(', ')}
                    </p>
                  </div>
                )}

                </details>
                <Separator />

                {/* Human Review Workflow */}
                <div className="space-y-3">
                  <div>
                    <h4 className="text-xs font-semibold text-foreground">Your review</h4>
                    <p className="text-xs text-muted-foreground">
                      Confirm only what you can see. A movement alone cannot establish emotion or intent.
                    </p>
                  </div>

                  <Field>
                    <Label htmlFor="reviewer-input">Reviewer</Label>
                    <Input
                      id="reviewer-input"
                      value={reviewerName}
                      onChange={(e) => setReviewerName(e.target.value)}
                      placeholder="Coder initials or name"
                    />
                  </Field>

                  <Field>
                    <Label htmlFor="review-note-input">Review note (optional)</Label>
                    <Textarea
                      id="review-note-input"
                      rows={2}
                      disabled={savingReview} value={reviewNote}
                      onChange={(e) => setReviewNote(e.target.value)}
                      placeholder="Frame verification details or reason for rejection..."
                    />
                  </Field>

                  {sourceAvailable ? (
                    <Field className="flex items-start gap-2">
                      <Checkbox checked={inspected} onChange={setInspected} />
                      <Label className="cursor-pointer text-sm leading-5">I inspected this interval in the original video.</Label>
                    </Field>
                  ) : <p className="text-xs">Original unavailable. You can record a metadata-only rejection or unresolved decision.</p>}
                  {reviewError && (
                    <p role="alert" className="text-xs font-medium text-destructive">
                      {reviewError}
                    </p>
                  )}

                  <div className="decision">
                    <Button
                      variant="primary"
                      size="sm"
                      className="px-2"
                      disabled={savingReview || !inspected || !sourceAvailable || !reviewerName.trim()}
                      onClick={() => handleDecision('confirmed')}
                    >
                      <CheckCircleLinear className="size-3.5" aria-hidden="true" />
                      <span>Confirm</span>
                    </Button>
                    <Button
                      variant="secondary"
                      size="sm"
                      className="px-2"
                      onClick={() => handleDecision('unresolved')}
                    >
                      <ClockCircleLinear className="size-3.5" aria-hidden="true" />
                      <span>Unresolved</span>
                    </Button>
                    <Button
                      variant="destructive"
                      size="sm"
                      className="px-2"
                      onClick={() => handleDecision('rejected')}
                    >
                      <CloseCircleLinear className="size-3.5" aria-hidden="true" />
                      <span>Reject</span>
                    </Button>
                  </div>
                </div>

                {/* Review Trail */}
                {obsReviews.length > 0 && (
                  <div className="space-y-2 pt-1">
                    <h4 className="text-xs font-semibold text-foreground">
                      Review History ({obsReviews.length})
                    </h4>
                    <ul className="divide-y divide-border">
                      {obsReviews.map((rv) => (
                        <li
                          key={rv.review_id}
                          className="py-2 text-xs"
                        >
                          <div className="flex items-center justify-between font-medium text-foreground">
                            <span className="capitalize">{rv.decision} · {rv.reviewer}</span>
                            <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                              {rv.reviewed_at_iso.slice(0, 16).replace('T', ' ')}
                            </span>
                          </div>
                          <p className="mt-0.5 text-muted-foreground">{rv.reason_note}</p>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </>
            )}
          </TabPanel>

          {/* TAB 2: Coverage & Denominators */}
          <TabPanel className="space-y-4">
            <div className="space-y-1">
              <h3 className="text-sm font-semibold text-foreground">Measurement coverage</h3>
              <p className="text-xs text-muted-foreground">
                {run?.provider_id === 'kinesis-audio'
                  ? 'This review covers audio only.'
                  : run?.completion_state === 'completed'
                    ? 'Each bar shows how long the tracker could measure that area. Hand tracking and wrist height are measured separately.'
                    : 'There are no completed measurements in this version. Manual notes and live previews do not establish how long a body part was visible.'}
              </p>
            </div>
            {run?.completion_state === 'completed' && run.provider_id !== 'kinesis-audio' && (
              <>
                <CoverageBars
                  rows={coverageRows(cov, coverageTracks, formatDurationCompactUs)}
                  caption={`Tracked time ${formatDurationCompactUs(cov.total_subject_us)} · Recording ${formatDurationCompactUs(cov.total_duration_us)} · Coverage ${cov.coverage_status}`}
                />
                {eventCoverage && (
                  <p className="text-sm text-muted-foreground">
                    Kinesis could check for {obsDef?.label.toLowerCase() ?? 'this observation'} for{' '}
                    {formatDurationCompactUs(usableRegionTime(eventCoverage, obsDef?.required_region ?? ''))}.
                    Each movement requires specific points to be visible.
                  </p>
                )}
              </>
            )}
            <details className="space-y-3">
              <Summary className="text-sm font-medium">Analysis details</Summary>
              {run?.limitations?.filter(note => /^(AU analysis|Optional AU)/.test(note)).map(note =>
                <p key={note} className="text-xs text-muted-foreground">{note}</p>)}
              {run ? (
              <dl className="grid grid-cols-2 gap-3 text-xs">
                <div>
                  <dt className="text-muted-foreground">Analysis provider</dt>
                  <dd className="font-mono text-foreground">
                    {run.provider_id}@{run.provider_version}<br />{run.analysis_run_id}
                  </dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">Status</dt>
                  <dd className="text-foreground">{run.completion_state.replaceAll('_', ' ')}</dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">Decoded / Processed</dt>
                  <dd className="font-mono text-foreground tabular-nums">
                    {run.coverage.decoded_frames} / {run.coverage.processed_frames}
                  </dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">Skipped / Unavailable</dt>
                  <dd className="font-mono text-foreground tabular-nums">
                    {run.coverage.skipped_frames} / {run.coverage.unavailable_frames}
                  </dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">Duplicate timestamps</dt>
                  <dd className="font-mono text-foreground tabular-nums">
                    {run.coverage.duplicate_timestamps}
                  </dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">Model failures</dt>
                  <dd className="font-mono text-foreground tabular-nums">
                    {run.coverage.model_failures}
                  </dd>
                </div>
              </dl>
            ) : (
              <p className="text-xs text-muted-foreground">No matching analysis run is available for this selection. No provider or processing statistics are inferred.</p>
            )}

            </details>
            <Separator />

            <div className="space-y-1.5">
              <h4 className="text-sm font-semibold text-foreground">Tracking gaps</h4>
              {!gaps.length && <p className="text-xs text-muted-foreground">No gaps were recorded.</p>}
              {gaps.map(({ name, times, total, detail }, i) => (
                <div className="border-b border-border py-3 last:border-0" key={i}>
                  <p className="text-sm font-semibold">{name} · {gapDuration(total)} unmeasured</p>
                  <p className="mt-1 text-xs text-muted-foreground">{detail}</p>
                  <details>
                    <Summary className="text-xs font-medium">
                      {times.length === 1 ? 'Inspect 1 gap' : 'Inspect ' + times.length + ' gaps'}
                    </Summary>
                    <ul className="max-h-56 overflow-auto divide-y divide-border text-xs">
                      {times.map((t, index) => (
                        <li key={index} className="flex items-center justify-between gap-2 py-2">
                          <span className="tabular-nums">
                            {formatTimecodeUs(t.start_us)} – {formatTimecodeUs(t.end_us)}
                            <small className="block text-muted-foreground">{gapDuration(t.end_us - t.start_us)}</small>
                          </span>
                          <Button variant="ghost" size="sm" aria-label={'Inspect ' + name + ' at ' + formatTimecodeUs(t.start_us)}
                            onClick={() => onSeekToInterval(t.start_us)}>Inspect</Button>
                        </li>
                      ))}
                    </ul>
                  </details>
                </div>
              ))}
            </div>
          </TabPanel>

          {/* TAB 3: Source Provenance & Retention */}
          <TabPanel className="space-y-4">
            <div className="space-y-1">
              <h3 className="text-sm font-semibold text-foreground">Original recording</h3>
              <p className="text-xs text-muted-foreground">
                The file hash checks whether the bytes match the original import. It cannot verify what happened in the scene.
              </p>
            </div>

            <dl className="space-y-2.5 text-xs">
              <div>
                <dt className="text-muted-foreground">SHA-256 file hash</dt>
                <dd className="mt-0.5 break-all rounded-md bg-foreground/[0.04] p-2 font-mono text-[11px] text-foreground">
                  {asset.content_hash}
                </dd>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <dt className="text-muted-foreground">Imported (UTC)</dt>
                  <dd className="font-mono text-foreground tabular-nums">
                    {asset.import_date_iso.slice(0, 19).replace('T', ' ')}Z
                  </dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">Recording date</dt>
                  <dd className="font-mono text-foreground tabular-nums">
                    {asset.claimed_recording_date_iso ?? 'Unknown'}
                  </dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">Device timestamp</dt>
                  <dd className="font-mono text-foreground tabular-nums">
                    {asset.device_capture_time_iso ?? 'Unknown'}
                  </dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">Duration</dt>
                  <dd className="font-mono text-foreground tabular-nums">
                    {formatTimecodeUs(asset.media_properties.duration_us)}
                  </dd>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <dt className="text-muted-foreground">Recording event</dt>
                  <dd className="text-foreground font-medium">
                    {eventTitle ?? 'Unassigned'}
                  </dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">Validation group</dt>
                  <dd className="text-foreground capitalize">
                    {asset.validation_split.replaceAll('_', ' ')}
                  </dd>
                </div>
              </div>
              {asset.segment_condition && (
                <div className="rounded-lg bg-foreground/[0.04] p-2.5 space-y-1">
                  <dt className="font-medium text-foreground">Recording conditions</dt>
                  <dd className="text-muted-foreground">
                    Speaking: {asset.segment_condition.speaking_state} · Posture: {asset.segment_condition.posture_state} · View: {asset.segment_condition.camera_view}
                  </dd>
                </div>
              )}
              <div>
                <dt className="text-muted-foreground">Rights and consent</dt>
                <dd className="text-foreground">{asset.rights_notes}</dd>
              </div>
            </dl>

            <div>
              <Button variant="secondary" size="sm" onClick={onEditProvenance}>
                <span>Edit recording details</span>
              </Button>
            </div>

            {asset.media_properties.decode_warnings.length > 0 && (
              <div className="rounded-lg bg-amber-500/10 border border-amber-500/30 p-3 text-xs space-y-1">
                <p className="font-semibold text-foreground flex items-center gap-1.5">
                  <DangerTriangleLinear className="size-3.5 text-amber-500" aria-hidden="true" />
                  Playback and timing notes
                </p>
                <ul className="list-disc pl-4 text-muted-foreground">
                  {asset.media_properties.decode_warnings.map((w, i) => (
                    <li key={i}>{w}</li>
                  ))}
                </ul>
              </div>
            )}

            <Separator />

            <div className="space-y-2">
              <h4 className="text-xs font-semibold text-foreground">Local storage</h4>
              <p className="text-xs text-muted-foreground">
                Removing the stored video clears tracking, unfinished analysis and practice audio measurements. Saved reviews, transcripts and private notes stay here. Attach the matching file to replay it.
              </p>
              <Button
                variant="destructive"
                size="sm"
                disabled={asset.retention_status === 'deleted_source_unavailable'}
                onClick={() => onDeleteSourceOriginal(asset.asset_id)}
              >
                <TrashBinTrashLinear className="size-3.5" aria-hidden="true" />
                <span>
                  {asset.retention_status === 'deleted_source_unavailable'
                    ? 'Stored video removed'
                    : 'Remove stored video'}
                </span>
              </Button>
            </div>
          </TabPanel>
        </TabPanels>
      </TabGroup>
    </aside>
  );
}
