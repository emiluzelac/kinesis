import { frameTargets } from '../domain/coaching';
import type { ReportFrames } from '../services/reportFrames';
import { linkedRevision, reportFragment, sessionId } from '../domain/sessionLink';
import { reviewVoice } from '../domain/voice';
import { ReportWords, type SaveWords } from './ReportWords';
import { CoachingReport } from './CoachingReport';
import { PracticePanel } from './PracticePanel';
import type { Sheet } from '../domain/practice';
import { CoverageBars } from './CoverageBars';
import { ReviewNav } from './ReviewDetails';
import type { Page } from '../routes';
import { activeAnalysisRun } from '../domain/measurementPolicy';
import { studies } from '../domain/conversation';
import { TrackingSignal, VoiceSignal, BodySignal, FaceSignal, HandSignal, ReviewSignal } from './SignalIcons';
import { readReport, reviewTime, type ReplayCue } from '../domain/reading';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AddFolderLinear,
  ArrowRightUpLinear,
  DangerTriangleLinear,
  DocumentAddLinear,
  DocumentTextLinear,
  DownloadLinear,
  ExportLinear,
  ImportLinear,
  PlayLinear,
  PauseLinear,
  RefreshLinear,
} from '@emiluzelac/icona';
import { reportSnapshotNotice } from '../domain/reportSnapshots';
import { serializeWorkspaceBundle } from '../domain/evidenceRules';
import type { ReportRevision, WorkspaceState } from '../domain/schema';
import { formatDurationCompactUs, formatIntervalUs } from '../domain/timecode';
import {
  buildReportObservationsCsvExport,
  buildReportHtmlDocument,
  buildReportJsonExport,
  triggerFileDownload,
} from '../services/exporter';
import {
  exportFilesToUserSelectedFolder,
  isFileSystemAccessSupported,
  type StorageEstimateInfo,
} from '../services/localStore';
import { Summary, Button, Field, Label, Select, Separator } from './ui';

// Once the words lead the report, measurements stay one tap away.
function Findings({ collapsed, children }: { collapsed: boolean; children: React.ReactNode }) {
  if (!collapsed) return <>{children}</>;
  return (
    <details className="review-more">
      <Summary className="frost">All measurements and movement</Summary>
      {children}
    </details>
  );
}

interface ReportsWorkspaceProps {
  progressMessage?: string;
  autoWords: boolean;
  onTranscript: SaveWords;
  onAnalyze: (id: string) => void;
  onPracticeAgain: (s: Sheet) => void;
  analyzingAssetId: string | null;
  preferredAssetId?: string;
  preferredRevisionId?: string;
  onRevisionChange: (id?: string) => void;
  navigate: (page: Page, assetId?: string, runId?: string) => void;
  notify: (message: string, tone?: 'success' | 'info' | 'error') => void;
  state: WorkspaceState;
  storageInfo: StorageEstimateInfo;
  onRebuildReport: (scope: ReportRevision['scope'], scopeId: string) => void;
  onGenerateSubjectReport: (subjectId: string) => void;
  onGenerateEventReport: (eventId: string) => void;
  onJumpToEvidence: (assetId: string, observationId: string | null, startUs: number, cue?: ReplayCue) => void;
  onImportVideo: () => void;
  onImportWorkspaceJson: (jsonText: string) => void | boolean | Promise<void | boolean>;
}

export function ReportsWorkspace({
  progressMessage,
  autoWords,
  onAnalyze,
  onTranscript,
  onPracticeAgain,
  analyzingAssetId,
  preferredAssetId,
  preferredRevisionId,
  onRevisionChange,
  navigate,
  notify,
  state,
  storageInfo,
  onRebuildReport,
  onGenerateSubjectReport,
  onGenerateEventReport,
  onJumpToEvidence,
  onImportVideo,
  onImportWorkspaceJson,
}: ReportsWorkspaceProps) {
  const sortedRevisions = [...state.report_revisions].sort(
    (a, b) =>
      Date.parse(b.created_at_iso) - Date.parse(a.created_at_iso) || b.revision_number - a.revision_number,
  );
  const [selectedRevId, setSelectedRevId] = useState<string | null>(() => {
    const linked = linkedRevision(sortedRevisions, location.hash);
    if (linked !== undefined) return linked;
    return sortedRevisions.find((r) => r.report_revision_id === preferredRevisionId)?.report_revision_id ??
      sortedRevisions.find((r) => r.scope === 'asset' && r.scope_id === preferredAssetId)
        ?.report_revision_id ??
      sortedRevisions[0]?.report_revision_id ?? '';
  });
  const [selectedSubjectForReport, setSelectedSubjectForReport] = useState(
    state.subjects[0]?.subject_id ?? '',
  );
  const [selectedEventForReport, setSelectedEventForReport] = useState(
    state.events[0]?.recording_event_id ?? '',
  );
  const setExportStatus = (message: string) => notify(message, 'success');
  const importInputRef = useRef<HTMLInputElement | null>(null);
  const prevRevCountRef = useRef<number>(sortedRevisions.length);

  useEffect(() => {
    if (selectedRevId !== null && sortedRevisions.length > prevRevCountRef.current && sortedRevisions[0]) {
      // An analysis finishing in another tab of the app must not replace the review being read.
      const added = state.report_revisions.slice(prevRevCountRef.current);
      const current = sortedRevisions.find((r) => r.report_revision_id === selectedRevId);
      const related = added.find(
        (r) => current && r.scope === current.scope && r.scope_id === current.scope_id,
      );
      const next = added.length === 1 && added[0].scope !== 'asset' ? added[0] : related;
      if (next || !current) setSelectedRevId((next ?? sortedRevisions[0]).report_revision_id);
    }
    prevRevCountRef.current = sortedRevisions.length;
  }, [state.report_revisions, selectedRevId]);

  const activeReport: ReportRevision | undefined =
    selectedRevId === null ? undefined : sortedRevisions.find((r) => r.report_revision_id === selectedRevId) ?? sortedRevisions[0];

  useEffect(() => {
    function followLink() {
      setSelectedRevId(linkedRevision(state.report_revisions, location.hash) ?? (location.hash.startsWith('#session=') ? null : ''));
    }
    window.addEventListener('hashchange', followLink);
    return () => window.removeEventListener('hashchange', followLink);
  }, [state.report_revisions]);

  useEffect(() => {
    if (activeReport) history.replaceState(history.state, '', reportFragment(activeReport));
    onRevisionChange(activeReport?.report_revision_id);
  }, [activeReport?.report_revision_id, onRevisionChange]);

  const reader = useMemo(() => activeReport && readReport(activeReport), [activeReport]);
  const notices = reader?.items.filter((item) => item.notice) ?? [];
  const moments = reader?.items.filter((item) => !item.notice) ?? [];
  const snapshotNotice = activeReport && reportSnapshotNotice(activeReport);
  const snapshot = activeReport?.dependency_snapshot;
  const asset = snapshot?.assets.length === 1 ? snapshot.assets[0] : null;
  const currentAsset =
    asset && state.assets.find((a) => a.asset_id === asset.asset_id && a.content_hash === asset.content_hash);
  const currentReview =
    activeReport?.scope === 'asset' &&
    currentAsset &&
    !activeReport.invalidated_by_change &&
    sortedRevisions.find((r) => r.scope === 'asset' && r.scope_id === currentAsset.asset_id) === activeReport;
  const analyzed = snapshot && asset ? activeAnalysisRun(snapshot, asset) : undefined;
  const voice =
    analyzed?.completion_state === 'completed' && analyzed.voice?.status === 'measured'
      ? reviewVoice(analyzed.voice, [...(asset?.manual_cut_timestamps_us ?? []), ...(snapshot?.shots ?? [])
        .filter(shot => shot.analysis_run_id === analyzed.analysis_run_id).map(shot => shot.interval.start_us).filter(Boolean)])
      : null;
  const firstReportPending =
    currentReview && analyzingAssetId === currentAsset?.asset_id && !reader?.totals.analyzed;
  const highlights = moments.filter((item) => item.replay).length;
  const [preparing, setPreparing] = useState(false);
  const [pictures, setPictures] = useState<{ report: ReportRevision; asset: typeof currentAsset; frames: ReportFrames }>();
  const [includeFrames, setIncludeFrames] = useState(true);
  const [editingWords,setEditingWords]=useState(false);
  const frames = activeReport && pictures?.report === activeReport && pictures.asset === currentAsset
    ? pictures.frames : undefined;
  const pictured = activeReport?.scope === 'asset' && currentAsset?.hash_verified && currentAsset.replayable &&
    currentAsset.retention_status === 'retained' && currentAsset.content_hash === activeReport.source_hashes[currentAsset.asset_id]
    ? reader?.coaching[0] : undefined;
  useEffect(() => {
    setPictures(undefined);
    if (!pictured || !activeReport || !currentAsset || !frameTargets(pictured).length) return;
    const controller = new AbortController();
    const { signal } = controller;
    void import('../services/reportFrames')
      .then(({ reportFrames }) => reportFrames(currentAsset, pictured, signal))
      .catch(() => new Map())
      .then(frames => {
        if (!signal.aborted) setPictures({ report: activeReport, asset: currentAsset, frames });
      });
    return () => controller.abort();
  }, [activeReport, currentAsset, pictured]);
  const loadingFrames = !!pictured && !!frameTargets(pictured).length && !frames;
  const handleExportPdf = async () => {
    if (!activeReport || preparing || editingWords || loadingFrames) return;
    setPreparing(true);
    try {
      const { buildReportPdf, loadReportAssets } = await import('../services/pdfReport');
      const pdf = buildReportPdf(activeReport, { ...await loadReportAssets(), frames: includeFrames ? frames : undefined });
      triggerFileDownload(
        `Kinesis-review-${activeReport.revision_number}-${Date.now()}.pdf`,
        pdf,
        'application/pdf',
      );
      setExportStatus('PDF prepared. Check your downloads for the recording review.');
    } catch {
      notify(
        'Could not create the PDF. Open Advanced tools and backups for an HTML copy, or reconnect and reload.',
        'error',
      );
    } finally {
      setPreparing(false);
    }
  };

  const handleExportHtml = () => {
    if (!activeReport) return;
    const html = buildReportHtmlDocument(activeReport, state);
    triggerFileDownload(`${activeReport.report_revision_id}.html`, html, 'text/html;charset=utf-8');
    setExportStatus('Your review is ready to open in a browser. The downloaded page excludes the video.');
  };

  const handleExportJson = () => {
    if (!activeReport) return;
    const json = buildReportJsonExport(activeReport, state);
    triggerFileDownload(`${activeReport.report_revision_id}.json`, json, 'application/json;charset=utf-8');
    setExportStatus('Exported structured JSON report with unknown (null) fields intact.');
  };

  const handleExportCsv = () => {
    if (!activeReport) return;
    if (!activeReport.dependency_snapshot) {
      notify('This version has no observation snapshot. Export the review as HTML or JSON instead.', 'info');
      return;
    }
    const csv = buildReportObservationsCsvExport(activeReport);
    triggerFileDownload(`${activeReport.report_revision_id}_observations.csv`, csv, 'text/csv;charset=utf-8');
    setExportStatus('Exported observations CSV with microsecond bounds and review status.');
  };

  const handleExportWorkspaceBundle = () => {
    const bundle = serializeWorkspaceBundle(state);
    triggerFileDownload(
      `kinesis_workspace_backup_${new Date().toISOString().replace(/[:.]/g, '-')}.json`,
      bundle,
      'application/json;charset=utf-8',
    );
    setExportStatus(
      'Exported workspace metadata JSON. Keep source video originals separately; media, geometry, and checkpoints are not in this backup.',
    );
  };

  const handleExportToFolder = async () => {
    const files: Array<{ filename: string; content: string }> = [];
    if (!activeReport) return;
    const prefix = `report-${Date.now()}-${crypto.randomUUID()}`;
    files.push(
      { filename: `${prefix}.html`, content: buildReportHtmlDocument(activeReport) },
      { filename: `${prefix}.json`, content: buildReportJsonExport(activeReport) },
    );
    if (activeReport.dependency_snapshot)
      files.push({
        filename: `${prefix}_observations.csv`,
        content: buildReportObservationsCsvExport(activeReport),
      });
    const res = await exportFilesToUserSelectedFolder(files);
    if (res.ok) {
      setExportStatus(`Saved ${files.length} durable export file(s) to local folder "${res.folderName}".`);
    } else {
      notify(`Local folder export unavailable: ${res.error}`, 'error');
    }
  };

  const handleImportFile = async (file: File) => {
    try {
      const text = await file.text();
      await onImportWorkspaceJson(text);
    } catch (error) {
      notify(`Import failed: ${error instanceof Error ? error.message : String(error)}`, 'error');
    }
  };

  const formatBytes = (b: number | null) => {
    if (b === null) return 'Unavailable';
    if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
    return `${(b / (1024 * 1024)).toFixed(2)} MB`;
  };

  const effectiveSubjectId = state.subjects.some((s) => s.subject_id === selectedSubjectForReport)
    ? selectedSubjectForReport
    : (state.subjects[0]?.subject_id ?? '');
  const effectiveEventId = state.events.some((e) => e.recording_event_id === selectedEventForReport)
    ? selectedEventForReport
    : (state.events[0]?.recording_event_id ?? '');

  return (
    <div className="session-review">
      <header className="review-lead">
        <div>
          <h1>Session review</h1>
          {activeReport && <p className="session-code">Session {sessionId(activeReport)} · Version {activeReport.revision_number}</p>}
        </div>
        {activeReport && !firstReportPending && (
          <div className="file-actions">
            <Button variant="secondary" size="sm" onClick={async () => {
              try {
                await navigator.clipboard.writeText(location.href);
                notify('Link copied. Open it in this browser with the saved session.', 'success');
              } catch {
                notify('Copy the address from your browser to reopen this version here.', 'info');
              }
            }}>Copy local link</Button>
            {pictured && frameTargets(pictured).length > 0 && (
              frames?.size ? <label className="still-choice">
                <input type="checkbox" checked={includeFrames} onChange={e => setIncludeFrames(e.target.checked)} />
                Include video stills in PDF
              </label> : <span className="still-choice">{frames ? 'No stills available' : 'Loading stills…'}</span>
            )}
            {editingWords && <span role="status" className="still-choice">Finish the transcript before exporting.</span>}
            <Button variant="outline" size="sm" onClick={handleExportPdf} disabled={preparing || editingWords || loadingFrames}>
              <DownloadLinear className="size-4" />
              {preparing ? 'Preparing…' : 'Download PDF'}
            </Button>
          </div>
        )}
      </header>
      <ReviewNav
        current="reports"
        navigate={navigate}
        assetId={asset?.asset_id ?? preferredAssetId}
        canReturn={state.assets.some(a => a.asset_id === (asset?.asset_id ?? preferredAssetId) && a.retention_status === 'retained')}
        runId={analyzed?.analysis_run_id}
      />

      {(state.subjects.length > 0 || state.events.length > 0) && (
        <section className="scope-actions" aria-label="Review by person or event">
          {state.subjects.length > 0 && (
            <div className="frost">
              <Field className="flex-1 min-w-0">
                <Label htmlFor="gen-subj-rep">Person or alias</Label>
                <Select
                  id="gen-subj-rep"
                  value={effectiveSubjectId}
                  onChange={(e) => setSelectedSubjectForReport(e.target.value)}
                >
                  {state.subjects.map((s) => (
                    <option key={s.subject_id} value={s.subject_id}>
                      {s.alias}
                    </option>
                  ))}
                </Select>
              </Field>
              <Button
                variant="secondary"
                size="default"
                onClick={() => effectiveSubjectId && onGenerateSubjectReport(effectiveSubjectId)}
              >
                <DocumentAddLinear className="size-4" aria-hidden="true" />
                <span>Review person</span>
              </Button>
            </div>
          )}

          {state.events.length > 0 && (
            <div className="frost">
              <Field className="flex-1 min-w-0">
                <Label htmlFor="gen-evt-rep">Recording event</Label>
                <Select
                  id="gen-evt-rep"
                  value={effectiveEventId}
                  onChange={(e) => setSelectedEventForReport(e.target.value)}
                >
                  {state.events.map((ev) => (
                    <option key={ev.recording_event_id} value={ev.recording_event_id}>
                      {ev.title}
                    </option>
                  ))}
                </Select>
              </Field>
              <Button
                variant="secondary"
                size="default"
                onClick={() => effectiveEventId && onGenerateEventReport(effectiveEventId)}
              >
                <DocumentAddLinear className="size-4" aria-hidden="true" />
                <span>Review event</span>
              </Button>
            </div>
          )}
        </section>
      )}

      {selectedRevId === null ? (
        <section className="no-session frost">
          <h2>This session is unavailable here</h2>
          <p>Open this link in the browser where you saved the review. Local links do not transfer recordings.</p>
          <Button onClick={() => {
            history.replaceState(history.state, '', location.pathname);
            setSelectedRevId('');
          }}>Show available sessions</Button>
        </section>
      ) : !activeReport || !reader ? (
        <section className="no-session frost">
          <ReviewSignal />
          <h2>Start with a recording</h2>
          <p>Import a video to review notes or analyze movement and speech.</p>
          <Button onClick={onImportVideo}>Choose a video</Button>
        </section>
      ) : (
        <>
          <div className="recording-choice">
            <Field className="review-picker">
              <Label htmlFor="review-selection">Recording and saved version</Label>
              <Select
                id="review-selection"
                value={activeReport.report_revision_id}
                onChange={(e) => {
                  const selected = sortedRevisions.find(r => r.report_revision_id === e.target.value);
                  if (selected) history.pushState(history.state, '', reportFragment(selected));
                  setSelectedRevId(e.target.value);
                }}
              >
                {sortedRevisions.map((rev) => (
                  <option key={rev.report_revision_id} value={rev.report_revision_id}>
                    {rev.scope === 'asset'
                      ? (rev.dependency_snapshot?.assets[0]?.filename ?? rev.title)
                      : rev.title}
                    {' · Version '}
                    {rev.revision_number}
                    {rev.invalidated_by_change ? ' (earlier version)' : ''}
                  </option>
                ))}
              </Select>
            </Field>
            {analyzingAssetId && activeReport.source_asset_ids.includes(analyzingAssetId) && (
              <div role="status" className="review-running">
                <TrackingSignal size={21} />
                <p>
                  {firstReportPending
                    ? (progressMessage ?? 'Checking movement and audio. Your report will appear here when analysis finishes.')
                    : 'Analysis in progress. This saved version only includes earlier results.'}
                </p>
                <Button size="sm" variant="outline" onClick={() => navigate('workspace', analyzingAssetId)}>
                  View progress
                </Button>
              </div>
            )}
          </div>
          {notices.length > 0 && (
            <div className="review-notices">
              {notices.map(({ notice, heading, text }) => (
                <div key={heading} className="review-notice" data-notice={notice}>
                  {notice === 'selection' ? <FaceSignal size={18} aria-hidden="true" /> : notice === 'version' ? (
                    <DangerTriangleLinear size={18} aria-hidden="true" />
                  ) : (
                    <PlayLinear size={18} aria-hidden="true" />
                  )}
                  <div>
                    <h3>{heading}</h3>
                    <p>{text}</p>
                  </div>
                  {notice === 'version' && (
                    <Button
                      size="sm"
                      onClick={() => onRebuildReport(activeReport.scope, activeReport.scope_id)}
                    >
                      <RefreshLinear className="size-4" aria-hidden="true" />
                      Update review
                    </Button>
                  )}
                </div>
              ))}
            </div>
          )}

          {reader.coaching.map((report) => (
            <CoachingReport
              key={activeReport.report_revision_id + report.assetId}
              multiple={reader.coaching.length > 1}
              editor={currentReview && currentAsset?.retention_status==='retained' && !analyzingAssetId && (
                <ReportWords onEditing={setEditingWords} asset={currentAsset} auto={autoWords} save={onTranscript} pauses={report.pauses} speech={!!voice?.speech_us}
                  cuts={[...(currentAsset.manual_cut_timestamps_us??[]), ...(snapshot?.shots??[]).filter(s=>s.analysis_run_id===report.runId).map(s=>s.interval.start_us).filter(Boolean)]}/>
              )}
              report={report}
              frames={frames}
              asset={state.assets.find(
                (a) =>
                  a.asset_id === report.assetId && a.content_hash === activeReport.source_hashes[a.asset_id],
              )}
            />
          ))}
          {currentReview &&
            currentAsset?.hash_verified &&
            currentAsset.replayable &&
            currentAsset.retention_status === 'retained' &&
            !reader.totals.analyzed &&
            !analyzingAssetId && (
              <section className="coach coaching-report frost">
                <div className="lesson-heading">
                  <h2>Get the read</h2>
                  <Button onClick={() => onAnalyze(currentAsset.asset_id)}>
                    <TrackingSignal size={18} />
                    Analyze recording
                  </Button>
                </div>
                <p>
                  Check this recording on your device. Your saved notes and previous versions will stay
                  available.
                </p>
              </section>
            )}
          {currentReview && currentAsset && (
            <PracticePanel
              key={currentAsset.asset_id}
              asset={currentAsset}
              state={state}
              again={onPracticeAgain}
            />
          )}
          <Findings collapsed={reader.coaching.length > 0}>

          {reader.totals.analyzed > 0 && (
            <div className="review-banner frost">
              <section className="review-summary" aria-label="Review overview">
                {reader.overview.map(({ label, count }, i) => {
                  const Icon = [TrackingSignal, BodySignal, ReviewSignal, DocumentTextLinear][i];
                  return (
                    <div key={label}>
                      <span>
                        <Icon size={18} /> {label}
                      </span>
                      <strong>{count}</strong>
                    </div>
                  );
                })}
                {voice && (
                  <figure aria-label="Audio overview" role="region">
                    <span>
                      <VoiceSignal size={18} /> Speech detected · {(voice.speech_us / 1e6).toFixed(1)} s
                    </span>
                    <div aria-hidden="true">
                      {voice.activity?.map((level, i) => (
                        <i
                          key={i}
                          style={{
                            height: 3 + (level ?? 0) * 0.29,
                            background:
                              level === null ? 'transparent' : level ? 'var(--sound)' : 'var(--sub)',
                          }}
                        />
                      ))}
                    </div>
                    <figcaption>
                      <PauseLinear size={14} /> Pauses <b>{voice.pause_count}</b> · Audio checked{' '}
                      {(voice.measured_us / 1e6).toFixed(1)} s
                    </figcaption>
                  </figure>
                )}
              </section>
            </div>
          )}
          {!firstReportPending && (
            <div className="review-columns">
              <section className="review-story frost">
                <div className="session-title">
                  <h2>{reader.title}</h2>
                  <p>{reader.subtitle}</p>
                </div>
                <div className="review-moments">
                  {moments.map((row, i) => {
                    const cue = row.replay;
                    const noteId =
                      row.observation?.source_category === 'automated_measurement'
                        ? null
                        : (row.observation?.observation_id ?? null);
                    const canJump =
                      cue &&
                      state.assets.some(
                        (a) =>
                          a.asset_id === cue.assetId &&
                          a.replayable &&
                          a.hash_verified &&
                          a.retention_status === 'retained' &&
                          activeReport.source_hashes[a.asset_id] === a.content_hash,
                      ) &&
                      state.analysis_runs.some(
                        (r) => r.asset_id === cue.assetId && r.analysis_run_id === cue.runId,
                      );
                    const source = row.context && studies[row.context.study];
                    const event = row.observation?.event_definition_id;
                    const Icon =
                      row.kind === 'voice'
                        ? VoiceSignal
                        : row.coverage
                          ? TrackingSignal
                          : event === 'hand_raising:v1'
                            ? HandSignal
                            : event === 'body_orientation:v1' || event === 'arm_cross_position:v1'
                              ? BodySignal
                              : row.replay &&
                                  (row.kind === 'movement' ||
                                    row.observation?.source_category === 'automated_measurement')
                                ? FaceSignal
                                : ReviewSignal;
                    return (
                      <article
                        id={'moment-' + i}
                        tabIndex={-1}
                        key={activeReport.report_revision_id + i}
                        className={'moment ' + row.kind}
                      >
                        {row.subject && <p className="moment-person">{row.subject}</p>}
                        <div className="moment-line">
                          <Icon />
                          <h3>{row.heading}</h3>
                          {row.badge && <small>{row.badge}</small>}
                          {cue && canJump && (
                            <Button
                              className="jump"
                              size="sm"
                              variant="outline"
                              onClick={() => onJumpToEvidence(cue.assetId, noteId, cue.timeUs, cue)}
                            >
                              <PlayLinear className="size-4" />
                              {noteId ? 'Go to interval' : 'View moment'}
                            </Button>
                          )}
                        </div>
                        <p>{row.text}</p>
                        {row.kind === 'movement' &&
                          !reader.totals.analyzed &&
                          asset &&
                          !analyzingAssetId &&
                          state.assets.some(
                            (a) =>
                              a.asset_id === asset.asset_id &&
                              a.replayable &&
                              a.retention_status === 'retained',
                          ) && (
                            <Button
                              className="mt-4"
                              size="sm"
                              onClick={() => navigate('workspace', asset.asset_id)}
                            >
                              <PlayLinear size={17} /> Open recording
                            </Button>
                          )}
                        {!!row.findings?.length && (
                          <ul className="track-findings">
                            {row.findings.map((finding) => (
                              <li key={finding}>{finding}</li>
                            ))}
                          </ul>
                        )}
                        {row.coverage && <CoverageBars rows={row.coverage} caption={row.coverageCaption} />}
                        {!voice && !!row.activity?.length && (
                          <figure>
                            <div className="activity-bars" aria-hidden="true">
                              {row.activity.map((v, j) => (
                                <i
                                  key={j}
                                  style={{
                                    height: 4 + (v ?? 0) * 0.27,
                                    background:
                                      v === null ? 'transparent' : v ? 'var(--sound)' : 'var(--sub)',
                                  }}
                                />
                              ))}
                            </div>
                            <figcaption>
                              Taller bars show where more of the audio sounded like speech.
                            </figcaption>
                          </figure>
                        )}
                        {row.context && source && (
                          <div className="interpret">
                            <h4>What Kinesis measured</h4>
                            <p>{row.context.meaning}</p>
                            <a
                              target="_blank"
                              rel="noopener noreferrer"
                              href={'https://doi.org/' + source.doi}
                            >
                              {source.name} <ArrowRightUpLinear className="inline-block align-middle" size={14} />
                            </a>
                          </div>
                        )}
                      </article>
                    );
                  })}
                </div>
              </section>
              <div className="review-side">
                {highlights > 1 && (
                  <section className="frost moment-index">
                    <h2>In this review</h2>
                    {moments.map((item, index) =>
                      item.replay ? (
                        <button
                          type="button"
                          key={index}
                          onClick={() => {
                            const el = document.getElementById('moment-' + index);
                            el?.focus({ preventScroll: true });
                            el?.scrollIntoView({ block: 'start' });
                          }}
                        >
                          <span>
                            {item.subject && <small>{item.subject}</small>}
                            {item.heading}
                          </span>
                          <time>{reviewTime(item.replay.timeUs)}</time>
                        </button>
                      ) : null,
                    )}
                  </section>
                )}
                <section className="frost">
                  <h2>How to read this</h2>
                  <p>{reader.guide}</p>
                </section>
                <details className="frost">
                  <Summary>Where AI helps</Summary>
                  <p>
                    MediaPipe finds points on the face, body and hands. Kinesis uses their movement to flag
                    moments for review.
                  </p>
                  <p>
                    WebRTC estimates when speech is audible. Audio measurements compare pitch and volume. No
                    speaker is identified.
                  </p>
                  <p>
                    Whisper transcribes English on this device. MiniLM compares nearby passages with example sentences to find related ideas. Kinesis uses those matches and wording rules to suggest follow-up questions. Check the quotes and context against the recording.
                  </p>
                </details>
                <details className="frost">
                  <Summary>Research sources</Summary>
                  <p>
                    These studies explain possible interpretations. They have not validated this app or any
                    individual finding.
                  </p>
                  {reader.references.map((s) => (
                    <a
                      key={s.doi}
                      href={'https://doi.org/' + s.doi}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      {s.topic}
                      <small>{s.name} <ArrowRightUpLinear className="inline-block align-middle" size={14} /></small>
                    </a>
                  ))}
                </details>
              </div>
            </div>
          )}
          </Findings>
          <details className="review-tools-menu frost">
            <Summary>Evidence and technical notes</Summary>
            <div className="grid grid-cols-2 gap-3 text-xs sm:grid-cols-3">
              {reader.coverage.map(row => (
                <div key={row.label}>
                  <p className="text-muted-foreground">{row.label}</p>
                  <p className="mt-1 font-mono font-semibold text-foreground tabular-nums">{row.duration}</p>
                </div>
              ))}
              <div>
                <p className="text-muted-foreground">Total duration</p>
                <p className="mt-1 font-mono font-semibold text-foreground tabular-nums">
                  {formatDurationCompactUs(activeReport.total_duration_us)}
                </p>
              </div>
              <div>
                <p className="text-muted-foreground">Source playback</p>
                <p className="mt-1 font-semibold text-foreground">
                  {activeReport.source_asset_ids.length > 0 &&
                  activeReport.source_asset_ids.every((id) =>
                    state.assets.some(
                      (asset) =>
                        asset.asset_id === id &&
                        asset.replayable &&
                        asset.hash_verified &&
                        asset.retention_status === 'retained' &&
                        asset.content_hash === activeReport.source_hashes[id],
                    ),
                  )
                    ? 'Available for playback checks'
                    : 'Limited or unavailable'}
                </p>
              </div>
            </div>

            <Separator />

            <div className="space-y-3">
              <h3 className="text-sm font-semibold text-foreground">Evidence-linked observations</h3>
              <ul className="divide-y divide-border">
                {activeReport.sentences.map((sent) => {
                  const primaryRef = sent.evidence_refs[0];
                  const canJump = Boolean(
                    primaryRef &&
                    sent.observation_id &&
                    state.assets.some(
                      (asset) =>
                        asset.asset_id === primaryRef.asset_id &&
                        asset.content_hash === primaryRef.source_hash &&
                        asset.hash_verified &&
                        asset.replayable &&
                        asset.retention_status === 'retained',
                    ),
                  );
                  return (
                    <li
                      key={sent.sentence_id}
                      className="flex flex-wrap items-start justify-between gap-3 py-3 text-sm first:pt-0 last:pb-0"
                    >
                      <div className="space-y-1 flex-[1_1_22rem] min-w-0">
                        <p className="leading-relaxed text-foreground">{sent.text}</p>
                        {primaryRef && (
                          <p className="font-mono text-[11px] text-muted-foreground tabular-nums">
                            Evidence {primaryRef.evidence_id} · {formatIntervalUs(primaryRef.interval)} ·
                            SHA-256 {primaryRef.source_hash.slice(0, 12)}…
                          </p>
                        )}
                      </div>
                      {canJump && primaryRef && sent.observation_id && (
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() =>
                            onJumpToEvidence(
                              primaryRef.asset_id,
                              sent.observation_id!,
                              primaryRef.interval.start_us,
                            )
                          }
                        >
                          <PlayLinear className="size-3.5" aria-hidden="true" />
                          <span>Go to interval</span>
                        </Button>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>

            <Separator />

            <div className="space-y-2">
              <h3 className="text-sm font-semibold text-foreground">
                Limitations, methods and export details
              </h3>
              <ul className="list-disc pl-5 space-y-1 text-xs text-muted-foreground">
                {snapshotNotice && <li>{snapshotNotice}</li>}
                {activeReport.invalidated_by_change && <li>{activeReport.invalidated_by_change}</li>}
                {activeReport.non_replayable_notice && <li>{activeReport.non_replayable_notice}</li>}
                {activeReport.limitations.map((lim, i) => (
                  <li key={i}>{lim}</li>
                ))}
                <li>
                  Exports omit source video blobs by default and preserve SHA-256 content hashes and integer
                  microsecond intervals.
                </li>
              </ul>
            </div>
          </details>
        </>
      )}
      <details className="review-tools-menu frost">
        <Summary>Advanced tools and backups</Summary>
        <div className="file-actions">
          <input
            ref={importInputRef}
            type="file"
            accept="application/json,.json"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) handleImportFile(f);
              e.target.value = '';
            }}
          />
          <Button variant="secondary" size="sm" onClick={() => importInputRef.current?.click()}>
            <ImportLinear className="size-4" aria-hidden="true" />
            <span>Import backup</span>
          </Button>
          {isFileSystemAccessSupported() && (
            <Button variant="secondary" size="sm" disabled={!activeReport} onClick={handleExportToFolder}>
              <AddFolderLinear className="size-4" aria-hidden="true" />
              <span>Save selected report to folder</span>
            </Button>
          )}
          <Button variant="primary" size="sm" onClick={handleExportWorkspaceBundle}>
            <ExportLinear className="size-4" aria-hidden="true" />
            <span>Back up workspace</span>
          </Button>

          {activeReport && (
            <>
            <Button variant="secondary" size="sm" onClick={handleExportHtml}>
              <DocumentTextLinear className="size-4" />
              HTML
            </Button>
              <Button variant="secondary" size="sm" onClick={handleExportJson}>
                <DownloadLinear className="size-4" aria-hidden="true" />
                <span>JSON</span>
              </Button>
              <Button
                variant="secondary"
                size="sm"
                onClick={handleExportCsv}
                disabled={!activeReport.dependency_snapshot}
                title={
                  !activeReport.dependency_snapshot
                    ? 'No historical observation snapshot is available'
                    : undefined
                }
              >
                <DownloadLinear className="size-4" aria-hidden="true" />
                <span>CSV</span>
              </Button>
            </>
          )}
        </div>
        <details className="text-sm">
          <Summary className="cursor-pointer">Storage and backup details</Summary>
          <div className="mt-3 flex flex-wrap items-center justify-between gap-3 text-xs text-muted-foreground">
            <span>
              Your browser can clear local storage. Save a workspace backup and keep the original videos
              separately. Folder export contains only the selected report in HTML, JSON and, when available,
              CSV. The workspace backup includes all people, settings and revision history. Both omit media,
              geometry and checkpoints.
            </span>
            <span className="font-mono text-foreground tabular-nums">
              Used: {formatBytes(storageInfo.usage_bytes)} · Quota: {formatBytes(storageInfo.quota_bytes)}
            </span>
          </div>
        </details>
      </details>
    </div>
  );
}
