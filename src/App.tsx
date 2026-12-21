import { reviewVoice } from './domain/voice';
import { analyzeLongRecording, needsAudioReview } from './services/audioReview';
import { PracticePanel } from './components/PracticePanel';
import { newPractice, blankTurn, emptySheet, isSheet, type Sheet } from './domain/practice';
import { loadPractice } from './services/localStore';
import type { ReplayCue } from './domain/reading';
import { WorkspaceChrome } from './components/Console';
import { NewSession } from './components/NewSession';
import { MAX_ANALYSIS_FRAMES, offerExcerpt, MAX_SOURCE_BYTES, checkFrameBudget, checkStorageHeadroom } from './services/mediaLimits';
import { makeCameraCopy, makeExcerpt } from './services/videoWorkerClient';
import { triggerFileDownload } from './services/exporter';
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import {
  DangerTriangleLinear,
} from '@emiluzelac/icona';
import { ThemeProvider } from './theme';
import {
  Backdrop,
  Button,
  Checkbox, Dialog, DialogPanel, DialogTitle,
} from './components/ui';
import { VideoEvidenceViewer } from './components/VideoEvidenceViewer';
import { usePage, type Selection } from './components/Navigation';
import { Notification, useConfirmation } from './components/Notifications';
import { ReviewDetails, EmptyReview } from './components/ReviewDetails';
import { matchPage, type Page } from './routes';
import { EvidenceInspector } from './components/EvidenceInspector';
import { LogObservationDialog } from './components/LogObservationDialog';
import { SubjectLinkDialog } from './components/SubjectLinkDialog';
import { LiveCaptureDialog, type CompletedLiveSession } from './components/LiveCaptureDialog';
import { RecordingEventDialog } from './components/RecordingEventDialog';




import {
  SCHEMA_VERSION,
  createEmptyWorkspaceState,
  type AnalysisCheckpoint,
  type Asset,
  type AssetGeometryTrack,
  type AuProviderConfig,
  type NormalizedBox,
  type Observation,
  type RecordingEvent,
  type ReportRevision,
  type Review,
  type SegmentConditionMeta,
  type SourceRelationType,
  type Track,
  type ValidationAcceptanceCriteria,
  type ValidationSplit,
  type WorkspaceState,
} from './domain/schema';
import {
  buildAssetReportRevision,
  buildEventReportRevision,
  buildSubjectReportRevision,
  deserializeWorkspaceBundle, serializeWorkspaceBundle,
  getDictionaryEntry,
  refreshDependentReports,
} from './domain/evidenceRules';
import { formatIntervalUs, formatTimecodeUs } from './domain/timecode';
import {
  loadAnalysisCheckpoint, checkMediaStorage, listOriginals,
  loadGeometryTrackFromIndexedDB,
  loadMediaBlobFromIndexedDB,
  loadWorkspaceFromIndexedDB,
  queryStorageEstimate,
  saveWorkspaceTransaction,
  type WorkspaceTransaction,
  type SaveTransactionResult,
  type StorageEstimateInfo,
} from './services/localStore';
import { computeBlobSha256, probeVideoBlob, verifyPlayback } from './services/mediaDecoder';
import { analyzeVideoAssetLocally, type VideoAnalysisProgress } from './services/videoAnalyzer';

import { clearPreferences, readAutoTrack, readAutoWords, readEveryFrame, saveAutoTrack, saveAutoWords, saveEveryFrame } from './services/preferences';
import { analysisRate } from './services/mediaLimits';
import { changedEvidenceAssetIds, DurableMutationQueue, deleteNote, unlinkRecordings, eraseRemovedRecording } from './domain/workspaceMutations';
import { validateAndMigrateWorkspace } from './domain/workspaceValidation';
import { activeAnalysisRun, currentAssetObservations } from './domain/measurementPolicy';
import { authorizeAuEndpointForSession, revokeAuEndpointAuthorization } from './services/localAuthorization';

// Ship navigation with the workspace. A long analysis can outlive the files of a prior release.
import { ValidationWorkspace } from './components/ValidationWorkspace';
import { ComparisonWorkspace } from './components/ComparisonWorkspace';
import { ReportsWorkspace } from './components/ReportsWorkspace';
import { AdaptersGatesWorkspace } from './components/AdaptersGatesWorkspace';

function KinesisAppShell() {
  const [practiceTimeline,setPracticeTimeline] = useState<{id:string;audio?:import('./domain/voice').Soundtrack}>();
  // A prepared sheet follows only this tab until attached atomically to one recording.
  const draftKey = 'kinesis.practice.draft.v1';
  const [practiceSheet, updateSheet] = useState<Sheet | undefined>(() => {
    try {
      const draft = JSON.parse(sessionStorage.getItem(draftKey) ?? 'null');
      return isSheet(draft) ? draft : undefined;
    } catch { return undefined; }
  });
  const setPracticeSheet = (sheet?: Sheet) => {
    updateSheet(sheet);
    try {
      if (sheet) sessionStorage.setItem(draftKey, JSON.stringify(sheet));
      else sessionStorage.removeItem(draftKey);
    } catch { if (sheet) setImportNotice('This tab cannot save the draft. Import a recording before reloading.', 'info'); }
  };
  const [copyProgress, setCopyProgress] = useState<number | null>(null);
  const excerptJob=useRef<AbortController|null>(null);
  const [extracting,setExtracting]=useState(false);
  const [autoTrack, setAutoTrack] = useState(readAutoTrack);
  const chooseAutoTrack = (on: boolean) => { setAutoTrack(on); saveAutoTrack(on); };
  const [everyFrame, setEveryFrame] = useState(readEveryFrame);
  const chooseEveryFrame = (on: boolean) => { setEveryFrame(on); saveEveryFrame(on); };
  const [autoWords, setAutoWords] = useState(readAutoWords);
  const autoWordsRef = useRef(autoWords);
  const chooseAutoWords = (on: boolean) => { autoWordsRef.current = on; setAutoWords(on); saveAutoWords(on); };
  const [referenceOpen, setReferenceOpen] = useState(false);
  const [revisionId, setRevisionId] = useState<string>();
  const cameraGuard = useRef<(() => boolean | Promise<boolean>) | null>(null);
  const {confirmAction, confirmation, cancelConfirmation} = useConfirmation();
  const [reportSource, setReportSource] = useState<string>();
  const selectedRef = useRef<string|null>(null);
  const [workspace, setWorkspace] = useState<WorkspaceState>(() => createEmptyWorkspaceState());
  const [hydrated, setHydrated] = useState(false);
  const [hydrateAttempt, setHydrateAttempt] = useState(0);
  const [recoveryJson, setRecoveryJson] = useState<string | null>(null);
  const readyRef = useRef(false);
  const storageRevision = useRef(0);
  const channel = useRef<BroadcastChannel | null>(null);
  const [conflictDraft, setConflictDraft] = useState<WorkspaceState | null>(null);
  const [staleTab, setStaleTab] = useState(false);
  const [restorePreview, setRestorePreview] = useState<{ incoming: WorkspaceState; removals: string[]; revision: number } | null>(null);
  const [mediaIssue, setMediaIssue] = useState('');
  const workspaceEpochRef = useRef(0);
  const exclusiveMutationRef = useRef(false);
  const mutationQueueRef = useRef(new DurableMutationQueue<WorkspaceState, SaveTransactionResult>(createEmptyWorkspaceState()));
  const [workspaceGeneration, setWorkspaceGeneration] = useState(0);
  const [mediaGeneration, setMediaGeneration] = useState(0);
  const [reviewCue, setReviewCue] = useState<ReplayCue | null>(null);
  const [viewRunId, setViewRunId] = useState<string | null>(null);

  const [selectedAssetId, setSelectedAssetId] = useState<string | null>(null);
  const [selectedObservationId, setSelectedObservationId] = useState<string | null>(null);
  const [selectedTrackFilter, setSelectedTrackFilter] = useState<string[] | null>(null);
  const [currentTimeUs, setCurrentTimeUs] = useState<number>(0);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [isDraggingFile, setIsDraggingFile] = useState(false);

  // Active local video URL, geometry track, and resumable analysis checkpoint
  const [activeMediaUrl, setActiveMediaUrl] = useState<string | null>(null);
  const [activeGeometryTrack, setActiveGeometryTrack] = useState<AssetGeometryTrack | null>(null);
  const [activeCheckpoint, setActiveCheckpoint] = useState<AnalysisCheckpoint | null>(null);
  const [analysisProgress, setAnalysisProgress] = useState<VideoAnalysisProgress | null>(null);
  const analysisAbortRef = useRef<AbortController | null>(null);
  const analysisJobRef = useRef<Promise<void> | null>(null);
  const analysisGenerationRef = useRef(0);
  const [analysisAssetId, setAnalysisAssetId] = useState<string | null>(null);

  // Durable save confirmation state (NEVER shows Saved until IndexedDB tx.oncomplete resolves)
  const [saveState, setSaveState] = useState<{
    status: 'loading' | 'saving' | 'saved' | 'error';
    savedAtIso: string | null;
    errorMessage: string | null;
  }>({
    status: 'loading',
    savedAtIso: null,
    errorMessage: null,
  });
  const [storageInfo, setStorageInfo] = useState<StorageEstimateInfo>({
    usage_bytes: null,
    quota_bytes: null,
    persisted: null,
  });
  type NoticeTone = 'info' | 'error' | 'success';
  const [importNotice, setNotice] = useState<{message: string; tone: NoticeTone} | null>(null);
  const setImportNotice = useCallback((message: string | null, tone: NoticeTone = 'info') =>
    setNotice(message ? { message, tone } : null), []);

  // Dialog states
  const [annotationStart, setAnnotationStart] = useState<number | null>(null);
  const [eventDialogOpen, setEventDialogOpen] = useState(false);
  const [linkingTrack, setLinkingTrack] = useState<Track | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const backupInputRef = useRef<HTMLInputElement | null>(null);
  const restoreOriginalInputRef = useRef<HTMLInputElement | null>(null);
  const restoreTargetRef = useRef<string | null>(null);
  const workspaceRef = useRef<WorkspaceState>(workspace);
  const dismissNotice = useCallback(() => setImportNotice(null), []);
  const restoreSelection = (source: WorkspaceState, entry: Selection | null) => {
    const asset = source.assets.find(a => a.asset_id === entry?.assetId) ?? source.assets.find(isPresent) ??
      (matchPage(location.pathname) === 'details' ? source.assets[0] : undefined);
    const obs = source.observations.find(o => o.asset_id === asset?.asset_id && o.observation_id === entry?.observationId);
    const run = source.analysis_runs.find(r => r.asset_id === asset?.asset_id && r.analysis_run_id === entry?.runId);
    setSelectedAssetId(asset?.asset_id ?? null);
    setSelectedObservationId(obs?.observation_id ?? null);
    setViewRunId(run?.analysis_run_id ?? null);
    setSelectedTrackFilter(null);
    setReviewCue(null);
    const time = entry?.timeUs;
    setCurrentTimeUs(asset && typeof time === 'number' && asset.asset_id === entry?.assetId &&
      time >= 0 && time <= asset.media_properties.duration_us ? time : obs?.interval.start_us ?? 0);
    setReportSource(asset?.asset_id);
    setRevisionId(source.report_revisions.find(r => r.report_revision_id === entry?.revisionId)?.report_revision_id);
  };
  const {page: activeNav, visit} = usePage({
    assetId: selectedAssetId, observationId: selectedObservationId, runId: viewRunId, revisionId, timeUs: isPlaying ? undefined : currentTimeUs,
  }, hydrated, (entry) => {
    setIsPlaying(false);
    setReferenceOpen(false);
    setAnnotationStart(null);
    setEventDialogOpen(false);
    setLinkingTrack(null);
    setRestorePreview(null);
    cancelConfirmation();
    restoreSelection(workspaceRef.current, entry);
  }, () => cameraGuard.current?.() ?? true);

  const navigate = async (page: Page, recordingId?: string, runId?: string) => {
    if (activeNav === 'camera' && page !== activeNav && cameraGuard.current && !await cameraGuard.current()) return;
    setIsPlaying(false);
    setReferenceOpen(false);
    if (recordingId && recordingId !== selectedAssetId) selectAsset(recordingId);
    if (runId && workspace.analysis_runs.some(run => run.analysis_run_id === runId && run.asset_id === recordingId)) {
      if (recordingId !== selectedAssetId || runId !== displayedRunId) {
        setViewRunId(runId);
        setSelectedObservationId(null);
        setCurrentTimeUs(0);
        setSelectedTrackFilter(null);
        setReviewCue(null);
      }
      if (page === 'details') setRevisionId(revisionId);
    }
    if (page === 'reports') {
      if (activeNav !== 'reports' && activeNav !== 'details') setRevisionId(undefined);
      setReportSource(recordingId ?? selectedAssetId ?? undefined);
    }
    visit(page);
  };


  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return;
    const listener = new BroadcastChannel('observable-workspace');
    channel.current = listener;
    listener.onmessage = ({ data }) => {
      if (data > storageRevision.current) setStaleTab(true);
    };
    return () => { listener.close(); channel.current = null; };
  }, []);

  // A failed read is never interpreted as an empty workspace.
  useEffect(() => {
    let active = true;
    readyRef.current = false;
    setHydrated(false);
    setSaveState((state) => ({ ...state, status: 'loading', errorMessage: null }));
    (async () => {
      const stored = await loadWorkspaceFromIndexedDB();
      if (!active) return;
      if (stored.status === 'error') {
        setRecoveryJson(stored.recoverable_json ?? null);
        setSaveState({ status: 'error', savedAtIso: null, errorMessage: stored.error_message });
        return;
      }
      storageRevision.current = stored.status === 'loaded' ? stored.revision : 0;
      setRecoveryJson(null);
      try { await checkMediaStorage(); setMediaIssue(''); }
      catch (error) {
        setMediaIssue(`This browser cannot store video. Use a persistent browser profile. ${error instanceof Error ? error.message : String(error)}`);
      }
      if (!active) return;
      const loaded = stored.status === 'loaded' ? stored.workspace : createEmptyWorkspaceState();
      mutationQueueRef.current.replaceLoaded(loaded);
      workspaceRef.current = loaded;
      setWorkspace(loaded);
      restoreSelection(loaded, history.state);
      readyRef.current = true;
      setHydrated(true);
      setSaveState({ status: 'saved', savedAtIso: null, errorMessage: null });
      if (stored.status === 'loaded' && stored.warnings.length) setImportNotice(stored.warnings.join(' '));
      setStorageInfo(await queryStorageEstimate());
    })();
    return () => { active = false; };
  }, [hydrateAttempt]);

  const commitWorkspace = useCallback(async (
    updater: (previous: WorkspaceState) => WorkspaceState,
    options: Omit<WorkspaceTransaction, 'workspace'> & { refreshReports?: boolean; reason?: string } = {},
  ): Promise<boolean> => {
    if (!readyRef.current) return false;
    const epoch = workspaceEpochRef.current;
    setSaveState((state) => ({ ...state, status: 'saving', errorMessage: null }));
    try {
      const result = await mutationQueueRef.current.enqueue((previous) => {
        if (epoch !== workspaceEpochRef.current) return previous;
        let next = updater(previous);
        if (options.refreshReports !== false) {
          const affected = changedEvidenceAssetIds(previous, next);
          next = refreshDependentReports(next, affected, options.reason ?? 'Evidence or source metadata changed');
          for (const asset of next.assets) {
            if (!previous.assets.some((old) => old.asset_id === asset.asset_id) && !next.report_revisions.some((report) => report.scope === 'asset' && report.scope_id === asset.asset_id)) {
              next = { ...next, report_revisions: [...next.report_revisions, buildAssetReportRevision(next, asset.asset_id, options.reason ?? 'Source added')] };
            }
          }
        }
        const validation = validateAndMigrateWorkspace(next, { source: 'storage' });
        if (!validation.ok) throw new Error(`The change failed evidence validation and was not saved: ${validation.error}`);
        return next;
      }, async (next) => {
        if (epoch !== workspaceEpochRef.current) return { ok: false, saved_at_iso: null, error_code: 'SupersededOperation', error_message: 'Workspace replacement superseded this action.' };
        const saved = await saveWorkspaceTransaction({ ...options, workspace: next, expectedRevision: storageRevision.current });
        if (saved.error_code === 'WorkspaceConflict') { setConflictDraft(next); setStaleTab(true); }
        return saved;
      }, (next, saved) => {
        storageRevision.current = saved.revision!;
        channel.current?.postMessage(saved.revision);
        workspaceRef.current = next;
        setWorkspace(next);
      });
      setSaveState({ status: result.ok ? 'saved' : 'error', savedAtIso: result.saved_at_iso, errorMessage: result.error_message });
      setStorageInfo(await queryStorageEstimate());
      return result.ok;
    } catch (error) {
      setSaveState({ status: 'error', savedAtIso: null, errorMessage: error instanceof Error ? error.message : 'Could not commit the workspace.' });
      return false;
    }
  }, []);

  const stopActiveAnalysis = useCallback(async () => {
    excerptJob.current?.abort();
    analysisGenerationRef.current += 1;
    analysisAbortRef.current?.abort();
    await analysisJobRef.current;
  }, []);

  useEffect(() => () => {
    analysisGenerationRef.current += 1;
    analysisAbortRef.current?.abort();
    revokeAuEndpointAuthorization();
  }, []);

  const selectedAsset = useMemo(
    () =>
      workspace.assets.find((a) => a.asset_id === selectedAssetId && (activeNav !== 'workspace' || isPresent(a))) ??
      workspace.assets.find(isPresent) ??
      null,
    [workspace.assets, selectedAssetId, activeNav],
  );

  selectedRef.current = selectedAsset?.asset_id ?? null;

  const inspectedObservation = workspace.observations.find((obs) => obs.asset_id === selectedAsset?.asset_id && obs.observation_id === selectedObservationId) ?? null;
  const displayedRunId = inspectedObservation?.analysis_run_id ?? viewRunId ?? (selectedAsset ? activeAnalysisRun(workspace, selectedAsset)?.analysis_run_id : null);
  const displayedRun = workspace.analysis_runs.find(r => r.analysis_run_id === displayedRunId);

  // Changing a viewed run reloads only geometry. The verified original and player stay mounted.
  useEffect(() => {
    let url: string | undefined;
    let cancelled = false;
    setActiveMediaUrl(null);
    if (!selectedAsset?.replayable || selectedAsset.retention_status !== 'retained') return;
    (async () => {
      const blob = await loadMediaBlobFromIndexedDB(selectedAsset.asset_id);
      if (!blob || await computeBlobSha256(blob) !== selectedAsset.content_hash) throw new Error('Missing or mismatched original. Attach the matching file.');
      if (cancelled) return;
      url = URL.createObjectURL(blob);
      setActiveMediaUrl(url);
    })().catch(error => { if (!cancelled) setImportNotice(String(error), 'error'); });
    return () => { cancelled = true; if (url) URL.revokeObjectURL(url); };
  }, [selectedAsset?.asset_id, selectedAsset?.replayable, selectedAsset?.retention_status, selectedAsset?.content_hash, mediaGeneration]);

  useEffect(() => {
    let cancelled = false;
    setSelectedTrackFilter(null);
    setActiveGeometryTrack(null); setActiveCheckpoint(null);
    if (!selectedAsset || selectedAsset.retention_status !== 'retained') return;
    Promise.all([loadGeometryTrackFromIndexedDB(selectedAsset.asset_id, displayedRunId ?? undefined),
      loadAnalysisCheckpoint(selectedAsset.asset_id)]).then(([geom, cp]) => {
      if (cancelled) return;
      if (geom && (!geom.source_hash || geom.source_hash === selectedAsset.content_hash)) setActiveGeometryTrack(geom);
      setActiveCheckpoint(cp);
    }).catch(error => { if (!cancelled) setImportNotice(`Could not load geometry. ${String(error)}`, 'error'); });
    return () => { cancelled = true; };
  }, [selectedAsset?.asset_id, selectedAsset?.content_hash, selectedAsset?.retention_status, displayedRunId, mediaGeneration]);

  const assetShots = useMemo(
    () =>
      workspace.shots
        .filter((s) => s.asset_id === selectedAsset?.asset_id && (!s.analysis_run_id || s.analysis_run_id === displayedRunId))
        .sort((a, b) => a.interval.start_us - b.interval.start_us),
    [workspace.shots, selectedAsset, displayedRunId],
  );

  const assetTracks = useMemo(
    () => workspace.tracks.filter((t) => t.asset_id === selectedAsset?.asset_id && (!t.analysis_run_id || t.analysis_run_id === displayedRunId)),
    [workspace.tracks, selectedAsset, displayedRunId],
  );

  const trackNames=useMemo(()=>new Map(assetTracks.map((t,i)=>[t.track_id, 'Track '+(i+1)])),[assetTracks]);
  const assetObservations = useMemo(
    () =>
      workspace.observations
        .filter(
          (o) =>
            o.asset_id === selectedAsset?.asset_id &&
            o.analysis_run_id === displayedRunId &&
            (selectedTrackFilter === null || selectedTrackFilter.includes(o.track_id)),
        )
        .sort((a, b) => a.interval.start_us - b.interval.start_us),
    [workspace.observations, selectedAsset, selectedTrackFilter, displayedRunId],
  );

  const selectedObservation = useMemo(
    () => assetObservations.find((o) => o.observation_id === selectedObservationId) ?? null,
    [assetObservations, selectedObservationId],
  );

  const selectAsset = (assetId: string) => {
    setIsPlaying(false);
    setSelectedAssetId(assetId);
    setReviewCue(null);
    setRevisionId(undefined);
    setViewRunId(null);
    setSelectedTrackFilter(null);
    const asset = workspace.assets.find((item) => item.asset_id === assetId);
    const firstObs = asset ? currentAssetObservations(workspace, asset).find((obs) => (obs.state === 'detected' || obs.source_category !== 'automated_measurement') && obs.analysis_run_id === activeAnalysisRun(workspace, asset)?.analysis_run_id) : null;
    setSelectedObservationId(firstObs?.observation_id ?? null);
    setCurrentTimeUs(firstObs?.interval.start_us ?? 0);
  };

  // A saved review can refer to a removed recording. Never carry its clock or run into a different player.
  useEffect(() => {
    if (hydrated && activeNav === 'workspace' && selectedAsset && selectedAssetId !== selectedAsset.asset_id)
      selectAsset(selectedAsset.asset_id);
  }, [hydrated, activeNav, selectedAssetId, selectedAsset?.asset_id]);

  const handleRunAutomatedAnalysis = useCallback(async (assetId: string, restart: boolean, localOnly = false, choice?: NormalizedBox | null | 'auto') => {
    if (analysisJobRef.current || !readyRef.current || exclusiveMutationRef.current) {
      setImportNotice('Wait for the current analysis to finish or cancel it first.');
      return;
    }
    const generation = ++analysisGenerationRef.current;
    const controller = new AbortController();
    analysisAbortRef.current = controller;
    setAnalysisAssetId(assetId);
    setIsPlaying(false);
    const job = (async () => {
      try {
        const targetAsset = workspaceRef.current.assets.find((asset) => asset.asset_id === assetId);
        if (!targetAsset) return;
        const estimated = targetAsset.media_properties.frame_count_estimate ?? 0;
        const audioOnly = needsAudioReview(targetAsset);
        if (!audioOnly) checkFrameBudget(estimated);
        await checkStorageHeadroom(audioOnly ? Math.ceil(targetAsset.media_properties.duration_us / 100000) * 128 : estimated * 8192);
        const blob = await loadMediaBlobFromIndexedDB(assetId);
        if (!blob) throw new Error('Original media is missing. Attach the matching original file to this source.');
        if (controller.signal.aborted) return;
        const checkpoint = restart ? await loadAnalysisCheckpoint(assetId) : null;
        // Reruns preserve the active selection. Null explicitly returns to group tracking.
        const selectedFace = choice === null || choice === 'auto' ? undefined : choice ?? (checkpoint
          ? checkpoint.selected_face : activeAnalysisRun(workspaceRef.current, targetAsset)?.selected_face);
        const hasPrivatePlan = !!(await loadPractice(targetAsset));
        const autoSelectFace = choice === 'auto' ? targetAsset.origin === 'upload' && !hasPrivatePlan : checkpoint?.auto_select_face;
        const privateRun = localOnly || hasPrivatePlan || !!selectedFace || autoSelectFace;
        const onProgress = (progress: VideoAnalysisProgress) => {
          // Tracking can finish before the transcript. Publish one save phase for both.
          if (progress.phase !== 'saving' && generation === analysisGenerationRef.current)
            setAnalysisProgress(selectedFace ? { ...progress, onePerson: true } : progress);
        };
        const output = audioOnly ? await analyzeLongRecording(targetAsset, controller.signal, onProgress) : await analyzeVideoAssetLocally({
          asset: targetAsset, blob, selectedFace, autoSelectFace,
          // A file import never authorizes transmitting face crops.
          auConfig: privateRun ? createEmptyWorkspaceState().settings.au_provider : workspaceRef.current.settings.au_provider,
          getWorkspaceRevision: () => storageRevision.current,
          resumeFromCheckpoint: checkpoint, manualCutTimestampsUs: targetAsset.manual_cut_timestamps_us,
          sampleFps: analysisRate(targetAsset.media_properties.duration_us, readEveryFrame(), targetAsset.media_properties.measured_fps ?? targetAsset.media_properties.nominal_fps),
          signal: controller.signal,
          onProgress,
        });
        if (generation !== analysisGenerationRef.current) return;
        const voice = output.run.voice;
        const duration = targetAsset.media_properties.duration_us;
        let transcript = targetAsset.report_transcript;
        let missing = 'No speech was detected.';
        if (
          output.run.completion_state === 'completed' &&
          !transcript &&
          voice?.status === 'measured' &&
          voice.speech_us > 0
        ) {
          if (hasPrivatePlan)
            missing =
              'Private practice stays separate. Add words in Session review if you want a recording transcript.';
          else if (!autoWordsRef.current) missing = 'Automatic transcripts are off.';
          else if (duration > 900e6) missing = 'Import captions for recordings over 15 minutes.';
          else {
            const progress = (message: string) =>
              onProgress({
                phase: 'transcribing',
                onePerson: !!output.run.selected_face,
                message,
                processed_frames: 0,
                estimated_total_frames: 0,
                duration_us: duration,
                current_time_us: 0,
                p50_latency_ms: null,
                model_failures: 0,
                detected_persons_last_frame: 0,
                preview: output.geometryTrack,
              });
            try {
              const cuts = [
                ...(targetAsset.manual_cut_timestamps_us ?? []),
                ...output.shots.map((s) => s.interval.start_us).filter(Boolean),
              ];
              const { recognizeRecording, withContext } = await import('./services/recordingTranscript');
              const audio = reviewVoice(voice, cuts);
              const { cues } = await recognizeRecording(
                targetAsset,
                audio.status === 'measured' ? (audio.pauses ?? []) : [],
                cuts,
                controller.signal,
                progress,
              );
              const result = await withContext(
                { speakers: 'unknown', cues, automatic: true },
                cuts,
                controller.signal,
                progress,
              );
              if (autoWordsRef.current && !controller.signal.aborted) transcript = result;
              else missing = 'Transcription skipped.';
            } catch {
              missing = controller.signal.aborted
                ? 'Transcription skipped.'
                : 'Transcription couldn’t finish. Retry in Session review.';
            }
          }
        } else if (voice?.status !== 'measured') missing = 'No usable speech track.';
        if (generation !== analysisGenerationRef.current) return;
        setAnalysisProgress(
          (previous) => previous && { ...previous, phase: 'saving', message: 'Saving your review' },
        );
        const saved = await commitWorkspace((previous) => {
          if (!previous.assets.some((asset) => asset.asset_id === assetId)) return previous;
          return {
            ...previous,
            assets: previous.assets.map((asset) =>
              asset.asset_id === assetId
                ? {
                    ...asset,
                    ...(transcript && !asset.report_transcript ? { report_transcript: transcript } : {}),
                    current_analysis_run_id:
                      output.run.completion_state === 'completed'
                        ? output.run.analysis_run_id
                        : asset.current_analysis_run_id,
                    media_properties: output.mediaProperties ?? asset.media_properties,
                  }
                : asset,
            ),
            shots: [...previous.shots, ...output.shots],
            tracks: [...previous.tracks, ...output.tracks],
            analysis_runs: [
              ...previous.analysis_runs,
              {
                ...output.run,
                supersedes_run_id: previous.analysis_runs.some(
                  (run) => run.analysis_run_id === output.run.supersedes_run_id && run.asset_id === assetId,
                )
                  ? output.run.supersedes_run_id
                  : null,
              },
            ],
            observations: [...previous.observations, ...output.observations],
          };
        }, { geometryPuts: [output.geometryTrack], checkpointPuts: output.checkpoint ? [output.checkpoint] : [], deleteCheckpointIds: output.checkpoint ? [] : [assetId], reason: `Analysis run ${output.run.analysis_run_id}: ${output.run.completion_state}` });
        if (!saved) return;
        if (selectedRef.current === assetId) setActiveCheckpoint(output.checkpoint);
        if (selectedRef.current === assetId && output.run.completion_state==='completed') {
          setViewRunId(null); setSelectedObservationId(null); setSelectedTrackFilter(null);
          setActiveGeometryTrack(output.geometryTrack);
        }
        setImportNotice(output.cancelled
          ? 'Analysis stopped. Your partial results are saved in history. Restarting scans the video from the beginning.'
          : output.run.completion_state !== 'completed'
            ? `Analysis ${output.run.completion_state}. ${output.run.failure_reason ?? 'See Review details for more information.'}`
            : (audioOnly ? 'Audio analysis complete. ' : 'Tracking complete. ') +
              (transcript ? 'Your report includes a timed transcript.' : 'Measurements saved. ' + missing),
          output.cancelled ? 'info' : output.run.completion_state === 'completed' ? 'success' : 'error');
      } catch (error) {
        if (controller.signal.aborted) { setImportNotice('Audio analysis stopped. Your recording is still available.'); return; }
        if (generation === analysisGenerationRef.current) setImportNotice(`Analysis error: ${error instanceof Error ? error.message : String(error)}`, 'error');
      } finally {
        setAnalysisProgress(null); setAnalysisAssetId(null); analysisAbortRef.current = null;
      }
    })();
    analysisJobRef.current = job;
    try { await job; } finally { if (analysisJobRef.current === job) analysisJobRef.current = null; }
  }, [commitWorkspace]);

  const [pendingImports,setPendingImports]=useState<string[]>([]);
  useEffect(()=>{
    if(!pendingImports.length || analysisAssetId || analysisJobRef.current || exclusiveMutationRef.current) return;
    const [id,...rest]=pendingImports;
    setPendingImports(rest);
    if(workspaceRef.current.assets.some(a=>a.asset_id===id && a.replayable)) void handleRunAutomatedAnalysis(id,false,true,'auto');
  },[pendingImports,analysisAssetId,handleRunAutomatedAnalysis,workspaceGeneration]);

  const handleCancelAutomatedAnalysis = () => {
    analysisAbortRef.current?.abort();
  };

  const handleImportVideoFile = async (file: File, restoreAssetId?: string, excerpt?: {source:Asset;start:number | 'first-frame';signal:AbortSignal}) => {
    if (!readyRef.current || exclusiveMutationRef.current) return;
    const epoch = workspaceEpochRef.current;
    if (mediaIssue) return;
    setImportNotice(`Hashing and probing ${file.name} locally…`);
    try {
      if (file.size > MAX_SOURCE_BYTES && !restoreAssetId) throw new Error('Local imports support up to 512 MiB. Select a shorter clip.');
      await checkStorageHeadroom(file.size);
      const downloadingOnly = restoreAssetId && workspaceRef.current.assets.find(asset => asset.asset_id === restoreAssetId)?.download_only;
      if (!downloadingOnly) await verifyPlayback(file, excerpt?.signal);
      const [sha256, mediaProps] = await Promise.all([computeBlobSha256(file), downloadingOnly ? null : probeVideoBlob(file, excerpt?.signal)]);
      if (epoch !== workspaceEpochRef.current || excerpt?.signal.aborted) return;
      if (restoreAssetId) {
        const original = workspaceRef.current.assets.find((asset) => asset.asset_id === restoreAssetId);
        if (!original || original.content_hash !== sha256) throw new Error('This file does not match the source SHA-256. The existing evidence has not been changed.');
        const saved = await commitWorkspace((previous) => ({
          ...previous,
          assets: previous.assets.map((asset) => asset.asset_id === restoreAssetId
            ? { ...asset, replayable: !asset.download_only, retention_status: 'retained' as const, deleted_at_iso: null, hash_verified: true } : asset),
          observations: previous.observations.map((obs) => obs.asset_id === restoreAssetId ? { ...obs, evidence_refs: obs.evidence_refs.map((ref) => ref.source_hash === sha256 ? { ...ref, replay_available: !original.download_only } : ref) } : obs),
        }), { mediaPuts: [{ asset_id: restoreAssetId, blob: file }], reason: 'Matching original source reattached and SHA-256 verified' });
        if (!saved) setImportNotice(null);
        if (saved) { setMediaGeneration((value) => value + 1); setImportNotice(`Matching original attached to ${original.filename}. Existing evidence IDs and revisions were preserved.`, 'success'); }
        return;
      }
      if (!mediaProps) throw new Error('Video timing unavailable.');
      const assetId = `asset-${crypto.randomUUID()}`;
      const runId = `run-manual-${crypto.randomUUID()}`;
      const shotId = `shot-${runId}-1`;
      const nowIso = new Date().toISOString();
      const durationUs = mediaProps.duration_us;
      const sheet = !excerpt && starting ? practiceSheet : undefined;
      const duplicateOf = workspaceRef.current.assets.find((asset) => asset.content_hash === sha256);
      const newAsset: Asset = {
        schema_version: SCHEMA_VERSION, asset_id: assetId, current_analysis_run_id: runId,
        recording_event_id: null, filename: file.name, content_hash: sha256, hash_verified: true,
        origin: 'upload', replayable: true, import_date_iso: nowIso, device_capture_time_iso: null,
        claimed_recording_date_iso: null, claimed_date_verified: false, media_properties: mediaProps,
        segment_condition: { speaking_state: 'unknown', posture_state: 'unknown', camera_view: 'Unspecified' },
        validation_split: excerpt?.source.validation_split ?? 'unassigned', rights_notes: excerpt ? 'Transcoded local excerpt. Verify source rights before sharing.' : 'User-imported local recording. Rights and consent have not been verified.',
        retention_status: 'retained', deleted_at_iso: null,
      };
      const saved = await commitWorkspace((previous) => ({
        ...previous, assets: [newAsset, ...previous.assets],
        relationships: excerpt ? [...previous.relationships, {
          schema_version:SCHEMA_VERSION, relationship_id:`rel-${crypto.randomUUID()}`,
          source_asset_id:excerpt.source.asset_id, target_asset_id:assetId, relation_type:'excerpt',
          sync_offset_us:null, sync_drift_ppm:null, sync_uncertainty_us:null, sync_method:'unaligned',
          notes: excerpt.start === 'first-frame'
            ? `Review copy of ${excerpt.source.filename}. Trimmed to the first and last video frames. Camera markers remain with the original. Check alignment separately.`
            : `Locally transcoded from ${excerpt.source.filename}, requested start ${excerpt.start}s. Excerpt clock is independent. Verify alignment before pairing.`,
        }] : duplicateOf ? [...previous.relationships, {
          schema_version: SCHEMA_VERSION, relationship_id: `rel-${crypto.randomUUID()}`,
          source_asset_id: duplicateOf.asset_id, target_asset_id: assetId, relation_type: 'duplicate',
          sync_offset_us: 0, sync_drift_ppm: 0, sync_uncertainty_us: 0, sync_method: 'manual',
          notes: 'Verified SHA-256 match on import; this is not an independent recording.',
        }] : previous.relationships,
        shots: [...previous.shots, {
          schema_version: SCHEMA_VERSION, shot_id: shotId, analysis_run_id: runId, asset_id: assetId,
          label: 'Manual coding segment', interval: { start_us: 0, end_us: durationUs },
          boundary_reason: 'initial_segment', camera_view_note: 'Unsegmented source. No automated shot detection yet.',
        }],
        tracks: [...previous.tracks, {
          schema_version: SCHEMA_VERSION, track_id: `track-${runId}-manual`, analysis_run_id: runId,
          asset_id: assetId, shot_id: shotId, local_label: 'Manual annotation track', color_hex: '#3b82f6',
          interval: { start_us: 0, end_us: durationUs }, association_status: 'unverified',
          split_merge_notes: 'Manual annotation container, not a detected person. Assign subject identity only after reviewing this source.',
          unobservable_intervals: [], usable_intervals: [],
        }],
        analysis_runs: [...previous.analysis_runs, {
          schema_version: SCHEMA_VERSION, analysis_run_id: runId, asset_id: assetId, source_hash: sha256,
          provider_id: 'manual-human-coding', provider_version: '1.1.0', event_definition_versions: {},
          config_summary: 'Manual coding workspace; no automatic visibility or event measurements.',
          started_at_iso: nowIso, completed_at_iso: nowIso, completion_state: 'manual_coding', validation_status: 'research',
          coverage: { total_duration_us: durationUs, decoded_frames: 0, processed_frames: 0, skipped_frames: 0,
            unavailable_frames: 0, duplicate_timestamps: 0, model_failures: 0,
            usable_face_us: 0, usable_body_us: 0, usable_hand_us: 0, p50_latency_ms: null },
        }],
      }), { startPractice: sheet && newPractice(newAsset, sheet), mediaPuts: [{ asset_id: assetId, blob: file }], reason: `Imported ${file.name}; visibility and automated measurements not yet established` });
      if (!saved) { setImportNotice(null); return; }
      window.scrollTo(0, 0);
      visit('workspace'); setSelectedAssetId(assetId); setSelectedObservationId(null); setViewRunId(null); setCurrentTimeUs(0);
      setReferenceOpen(false); setRevisionId(undefined); setIsPlaying(false);
      if (sheet) setPracticeSheet(undefined);
      if (!autoTrack && needsAudioReview(newAsset)) {
        const limit = (mediaProps.frame_count_estimate ?? 0) > MAX_ANALYSIS_FRAMES ? '54,000 frame limit' : '30-minute limit';
        setImportNotice(`SHA-256 verified. This video exceeds the ${limit}. Check the audio or select a shorter clip.`);
        return;
      }
      if (!autoTrack && !excerpt && offerExcerpt(mediaProps.frame_count_estimate ?? 0,durationUs)) {
        setImportNotice('SHA-256 verified. Track one person or everyone for the full recording. For a short clip, choose Track from here.', 'success');
        return;
      }
      if (excerpt?.start === 'first-frame') {
        setImportNotice('Review copy saved. Your original and camera notes are unchanged. Choose Analyze video when ready.', 'success');
        return;
      }
      if (autoTrack || excerpt) {
        setPendingImports(ids=>[...ids,assetId]);
        setImportNotice('Preparing your coaching report on this device.'+(duplicateOf ? ' These bytes match an existing recording.' : ''), 'success');
        return;
      }
      setImportNotice(duplicateOf ? `Imported ${file.name}; the bytes match ${duplicateOf.filename}. The files count as one source.`
        : `Saved on this device. SHA-256 verified. Analysis is off.`, 'success');
    } catch (error) {
      setImportNotice(`Import error: ${error instanceof Error ? error.message : String(error)}`, 'error');
    }
  };

  const handleCompleteLiveSession = async (session: CompletedLiveSession): Promise<boolean> => {
    if (!readyRef.current || exclusiveMutationRef.current) return false;
    const epoch = workspaceEpochRef.current;
    try {
      const assetId = `asset-live-${session.capture_session_id}`;
      const runId = `run-live-${session.capture_session_id}`;
      const isRecorded = session.mode === 'recorded_default' && session.blob !== null;
      const sha256 = session.blob ? await computeBlobSha256(session.blob) : `non-replayable-${assetId}`;
      let probeError = '';
      const recordedProperties = session.blob ? await probeVideoBlob(session.blob).then(properties => {
        // Existing live markers are on the camera clock. Keep a separate copy when clocks differ.
        if (properties.presentation_origin_us) throw new Error('Camera timing needs a review copy.');
        return properties;
      }).catch(error => {
        probeError = error instanceof Error ? error.message : String(error);
        return null;
      }) : null;
      if (epoch !== workspaceEpochRef.current) return false;
      const mapShot = (id: string) => `shot-${runId}-${id}`;
      const mapTrack = (id: string) => `track-${runId}-${id}`;
      const samples = session.liveSamples.map((sample) => ({ ...sample,
        shot_id: mapShot(sample.shot_id),
        timestamp_provenance: isRecorded ? 'unverified' as const : sample.timestamp_provenance,
        persons: sample.persons.map((person) => ({ ...person, track_id: mapTrack(person.track_id) })),
      }));
      const durationUs = recordedProperties?.duration_us ?? session.duration_us;
      const geometry: AssetGeometryTrack = {
        schema_version: SCHEMA_VERSION, asset_id: assetId, analysis_run_id: runId,
        source_hash: sha256, provider_version: 'mediapipe-live-provisional', sample_interval_us: 0, samples,
      };
      const shotIds = new Set([mapShot(session.shot_id), ...samples.map((sample) => sample.shot_id), ...session.markers.map((marker) => mapShot(marker.shot_id))]);
      const trackRecords = new Map<string, Track>();
      for (const sample of samples) for (const person of sample.persons) {
        const old = trackRecords.get(person.track_id);
        const end = sample.timestamp_us + (sample.frame_duration_us ?? 0);
        trackRecords.set(person.track_id, {
          schema_version: SCHEMA_VERSION, track_id: person.track_id, analysis_run_id: runId,
          asset_id: assetId, shot_id: sample.shot_id, local_label: person.track_id.split('-').slice(-1)[0],
          color_hex: old?.color_hex ?? '#3b82f6',
          interval: { start_us: Math.min(old?.interval.start_us ?? sample.timestamp_us, sample.timestamp_us), end_us: Math.max(old?.interval.end_us ?? end, end) },
          association_status: 'unverified', split_merge_notes: 'Provisional live sample identity. Continuous visibility and alignment to the recording are unverified.',
          usable_intervals: [], unobservable_intervals: [],
        });
      }
      const newAsset: Asset = {
        schema_version: SCHEMA_VERSION, asset_id: assetId, current_analysis_run_id: runId,
        recording_event_id: null,
        filename: `live_${session.started_wall_iso.replace(/[:.]/g, '-')}.${isRecorded ? (session.blob?.type.includes('mp4') ? 'mp4' : 'webm') : 'summary'}`,
        content_hash: sha256, hash_verified: isRecorded, origin: isRecorded ? 'live_recorded' : 'live_preview',
        download_only: isRecorded && !recordedProperties, replayable: isRecorded && !!recordedProperties, import_date_iso: session.stopped_wall_iso, device_capture_time_iso: session.started_wall_iso,
        claimed_recording_date_iso: session.started_wall_iso, claimed_date_verified: false,
        media_properties: recordedProperties ?? {
          duration_us: durationUs, width: session.width, height: session.height,
          nominal_fps: session.nominal_fps, measured_fps: session.measured_fps, frame_count_estimate: null,
          rotation_deg: 0, mirrored: false, vfr_detected: false,
          mime_type: session.blob?.type || 'application/x-non-replayable-preview', byte_size: session.blob?.size ?? 0, timebase_num: 1, timebase_den: 1_000_000,
          decode_warnings: [probeError || 'Unrecorded camera preview. No source file or decoded frame timeline exists.'],
        },
        segment_condition: { speaking_state: 'unknown', posture_state: 'unknown', camera_view: 'Live camera' },
        validation_split: 'unassigned', rights_notes: 'Local camera session. Consent and recording rights are user supplied.',
        retention_status: 'retained', deleted_at_iso: null,
        live_markers: session.markers.map((marker) => ({
          marker_id: marker.marker_id, event_definition_id: marker.event_definition_id, at_us: marker.start_us,
          plain_description: marker.note, source_category: marker.source === 'manual_live' ? 'human_annotation' : 'automated_measurement',
          track_id: marker.track_id && trackRecords.has(mapTrack(marker.track_id)) ? mapTrack(marker.track_id) : null,
          shot_id: mapShot(marker.shot_id), frame_timestamps_us: marker.frame_timestamps_us,
          quality_flags: marker.quality_flags, timestamp_provenance: isRecorded ? 'unverified' : marker.timestamp_provenance,
        })),
      };
      const practice = session.practice ? newPractice(newAsset, session.practice.sheet) : undefined;
      if (practice && session.practice) {
        practice.turns = session.practice.marks.filter(m => m.at >= 0 && m.at <= durationUs).map(m => ({
          ...blankTurn, kind: 'Pause' as const, id: crypto.randomUUID(), run: runId, start: m.at, end: m.at, live: m,
        }));
      }
      const saved = await commitWorkspace((previous) => ({ ...previous,
        assets: [newAsset, ...previous.assets.filter((asset) => asset.asset_id !== assetId)],
        shots: [...previous.shots, ...[...shotIds].map((shotId) => ({
          schema_version: SCHEMA_VERSION, shot_id: shotId, analysis_run_id: runId, asset_id: assetId,
          label: 'Provisional live session', interval: { start_us: 0, end_us: durationUs },
          boundary_reason: 'initial_segment' as const, camera_view_note: 'Live samples require post-session analysis for alignment and temporal event extraction.',
        }))],
        tracks: [...previous.tracks, ...trackRecords.values()],
        analysis_runs: [...previous.analysis_runs, {
          schema_version: SCHEMA_VERSION, analysis_run_id: runId, asset_id: assetId, source_hash: sha256,
          provider_id: 'live-capture-provisional', provider_version: '1.1.0', event_definition_versions: {},
          config_summary: 'Point samples only. No duration detections or usable-time claims from live capture.',
          started_at_iso: session.started_wall_iso, completed_at_iso: session.stopped_wall_iso,
          completion_state: 'incomplete', validation_status: 'research',
          limitations: ['Live notes are provisional points, not counted temporal events.', 'Camera and recording clocks have not been aligned. Run post-session analysis for decoded source evidence.', `Camera media-time origin: ${session.media_time_origin_us ?? 'unavailable'} us; recording offset: unknown.`],
          coverage: { total_duration_us: durationUs, decoded_frames: session.decoded_frames ?? 0,
            processed_frames: samples.filter((sample) => sample.sample_status !== 'model_failure').length,
            skipped_frames: session.skipped_inference_frames, unavailable_frames: session.unavailable_frames,
            duplicate_timestamps: 0, model_failures: session.model_failures,
            usable_face_us: 0, usable_body_us: 0, usable_hand_us: 0, p50_latency_ms: session.p50_lag_ms },
        }],
      }), { startPractice: practice, mediaPuts: session.blob ? [{ asset_id: assetId, blob: session.blob }] : [], geometryPuts: [geometry], reason: 'Saved live session and provisional point notes atomically' });
      if (!saved) return false;
      setPracticeSheet(undefined);
      window.scrollTo(0, 0);
      visit(recordedProperties ? 'workspace' : 'details', true);
      setRevisionId(undefined); setReferenceOpen(false);
      setSelectedAssetId(assetId); setSelectedObservationId(null); setViewRunId(null); setCurrentTimeUs(0);
      setImportNotice(`Saved live session. ${session.markers.length ? 'Camera notes appear in Session review with approximate times.' : ''}`, 'success');
      if (probeError) setImportNotice(probeError.includes('Camera timing needs a review copy')
        ? 'Recording preserved for download. Create a review copy to play or analyze it.'
        : `Recording preserved for download. Replay and analysis unavailable. ${probeError}`, 'error');
      if (recordedProperties && session.runAuthoritativeAfterSave) {
        setPendingImports(ids => [...ids, assetId]);
        if (analysisJobRef.current) setImportNotice('Recording saved. Analysis will start after the current video finishes.', 'success');
      }
      return true;
    } catch (error) {
      setImportNotice(`Live session save failed: ${error instanceof Error ? error.message : String(error)}`, 'error');
      return false;
    }
  };

  const handleMarkShotAtCurrentTime = async () => {
    if (!selectedAsset || analysisJobRef.current) return;
    const cutUs = Math.round(currentTimeUs);
    if (!(cutUs > 0 && cutUs < selectedAsset.media_properties.duration_us)) {
      setImportNotice('Select a time inside this source to declare a cut.'); return;
    }
    const saved = await commitWorkspace((previous) => ({ ...previous,
      assets: previous.assets.map((asset) => asset.asset_id === selectedAsset.asset_id
        ? { ...asset, manual_cut_timestamps_us: [...new Set([...(asset.manual_cut_timestamps_us ?? []), cutUs])].sort((a, b) => a - b) }
        : asset),
    }), { reason: `Manual cut declared at ${formatTimecodeUs(cutUs)}; prior runs retain their original segmentation` });
    if (saved) setImportNotice('Cut saved at ' + formatTimecodeUs(cutUs) + '. It will apply the next time you analyze this recording.', 'success');
  };

  const handleSaveObservation = async (payload: {
    event_definition_id: string;
    track_id: string;
    shot_id: string;
    source_category: Observation['source_category'];
    state: Observation['state'];
    start_us: number;
    end_us: number;
    value: string | null;
    units: string | null;
    reason_codes: Observation['reason_codes'];
    plain_description: string;
    transcript_quote?: string;
    transcript_ref?: string;
  }) => {
    if (!selectedAsset) return false;
    const obsId = `obs-${Date.now().toString(36)}`;
    const shot = workspace.shots.find((item) => item.shot_id === payload.shot_id && item.asset_id === selectedAsset.asset_id);
    const manualTrack: Track | null = !payload.track_id && shot && displayedRunId ? {
      schema_version: SCHEMA_VERSION, track_id: `track-manual-${crypto.randomUUID()}`, analysis_run_id: displayedRunId,
      asset_id: selectedAsset.asset_id, shot_id: shot.shot_id, local_label: `Manual track ${assetTracks.length + 1}`,
      color_hex: '#3b82f6', interval: { start_us: payload.start_us, end_us: payload.end_us }, association_status: 'unverified',
      split_merge_notes: 'Manually selected interval. No automatic person association or visibility claim.',
      usable_intervals: [], unobservable_intervals: [],
    } : null;
    const track = manualTrack ?? assetTracks.find(t => t.track_id === payload.track_id);
    const run = workspace.analysis_runs.find(item => item.analysis_run_id === track?.analysis_run_id);
    if (!track || !shot || !run || track.shot_id !== shot.shot_id || payload.start_us < Math.max(track.interval.start_us, shot.interval.start_us) || payload.end_us > Math.min(track.interval.end_us, shot.interval.end_us) || payload.end_us <= payload.start_us) {
      setImportNotice('Choose a valid interval inside one track and shot.'); return false;
    }
    const activeLink = workspace.subject_links.find(
      (l) => l.track_id === payload.track_id && l.status === 'active',
    );

    const newObs: Observation = {
      schema_version: SCHEMA_VERSION,
      observation_id: obsId,
      analysis_run_id: run.analysis_run_id,
      asset_id: selectedAsset.asset_id,
      shot_id: payload.shot_id,
      track_id: track.track_id,
      subject_link_id: activeLink?.subject_link_id ?? null,
      event_definition_id: payload.event_definition_id,
      source_category: payload.source_category,
      interval: { start_us: payload.start_us, end_us: payload.end_us },
      state: payload.state,
      finality: 'final',
      value: payload.value,
      units: payload.units,
      raw_score: null,
      raw_score_semantics: null,
      calibrated_confidence: null,
      calibration_version: null,
      reason_codes: payload.reason_codes,
      evidence_refs: [
        {
          evidence_id: `ev-${Date.now().toString(36)}`,
          asset_id: selectedAsset.asset_id,
          source_hash: selectedAsset.content_hash,
          interval: { start_us: payload.start_us, end_us: payload.end_us },
          frame_timestamps_us: [],
          crop_box: null,
          timestamp_provenance: 'manual_interval',
          coordinate_space: 'normalized_display_0_1',
          analysis_run_id: run.analysis_run_id,
          replay_available:
            selectedAsset.replayable && selectedAsset.retention_status === 'retained',
        },
      ],
      review_status: 'unreviewed',
      plain_description: payload.plain_description,
      transcript_source:
        payload.source_category === 'participant_statement' && payload.transcript_quote
          ? {
              speaker_label: 'Participant',
              verbatim_quote: payload.transcript_quote,
              transcript_ref: payload.transcript_ref!,
            }
          : null,
      notes: '',
    };

    const saved = await commitWorkspace((previous) => ({ ...previous, tracks: manualTrack ? [...previous.tracks, manualTrack] : previous.tracks, observations: [...previous.observations, newObs] }),
      { reason: `Added ${payload.event_definition_id} (${payload.state}) at ${formatIntervalUs(newObs.interval)}` });
    if (saved) { setImportNotice('Note saved.', 'success'); setSelectedTrackFilter(null); setSelectedObservationId(obsId); setCurrentTimeUs(payload.start_us); }
    return saved;
  };

  const handleSubmitReview = async (params: {
    observationId: string;
    reviewer: string;
    decision: 'confirmed' | 'rejected' | 'unresolved';
    reasonNote: string;
  }) => {
    const obs = workspace.observations.find((o) => o.observation_id === params.observationId);
    if (!obs || !params.reviewer.trim() || (params.decision === 'confirmed' && !activeMediaUrl)) return false;

    const newReview: Review = {
      schema_version: SCHEMA_VERSION,
      review_id: `rev-${Date.now().toString(36)}`,
      observation_id: obs.observation_id,
      reviewer: params.reviewer,
      reviewed_at_iso: new Date().toISOString(),
      decision: params.decision,
      original_state: obs.state,
      corrected_state: obs.state,
      original_interval: obs.interval,
      corrected_interval: obs.interval,
      reason_note: params.reasonNote,
    };

    const saved = await commitWorkspace((previous) => ({ ...previous,
      observations: previous.observations.map((item) => item.observation_id === obs.observation_id ? { ...item, review_status: params.decision } : item),
      reviews: [newReview, ...previous.reviews],
    }), { reason: `Review (${params.decision}) by ${params.reviewer} on ${obs.event_definition_id}` });
    if (saved) setImportNotice('Review saved.', 'success');
    return saved;
  };

  const handleSaveSubjectLink = async (payload: {
    trackId: string;
    subjectId: string | null;
    newSubjectAlias?: string;
    linkedBy: string;
    supportingNote: string;
  }) => {
    if (!selectedAsset) return false;
    const saved = await commitWorkspace((prev) => {
      let targetSubjectId = payload.subjectId;
      let nextSubjects = prev.subjects;

      if (!targetSubjectId && payload.newSubjectAlias) {
        targetSubjectId = `subj-${Date.now().toString(36)}`;
        nextSubjects = [
          ...prev.subjects,
          {
            schema_version: SCHEMA_VERSION,
            subject_id: targetSubjectId,
            alias: payload.newSubjectAlias,
            provenance_note: `Created manually by ${payload.linkedBy}`,
            created_at_iso: new Date().toISOString(),
          },
        ];
      }
      if (!targetSubjectId) return prev;

      const existingActive = prev.subject_links.find(
        (l) => l.track_id === payload.trackId && l.status === 'active',
      );
      const nextRevNum = existingActive ? existingActive.revision + 1 : 1;
      const newLinkId = `link-${Date.now().toString(36)}`;
      const subjAlias =
        nextSubjects.find((s) => s.subject_id === targetSubjectId)?.alias ?? targetSubjectId;

      const updatedLinks = [
        ...prev.subject_links.map((l) =>
          l.track_id === payload.trackId && l.status === 'active'
            ? { ...l, status: 'superseded' as const }
            : l,
        ),
        {
          schema_version: SCHEMA_VERSION,
          subject_link_id: newLinkId,
          revision: nextRevNum,
          track_id: payload.trackId,
          asset_id: selectedAsset.asset_id,
          subject_id: targetSubjectId,
          linked_by: payload.linkedBy,
          linked_at_iso: new Date().toISOString(),
          supporting_note: payload.supportingNote,
          status: 'active' as const,
          supersedes_link_id: existingActive?.subject_link_id ?? null,
        },
      ];

      const updatedObs = prev.observations.map((o) =>
        o.track_id === payload.trackId ? { ...o, subject_link_id: newLinkId } : o,
      );

      return {
        ...prev,
        subjects: nextSubjects,
        subject_links: updatedLinks,
        observations: updatedObs,
      };
    });
    if (saved) setImportNotice('Subject link saved. Dependent asset, subject and event reports have new revisions.', 'success');
    return saved;
  };

  const handleSaveAssetMetadata = async (payload: {
    asset_id: string;
    recording_event_id: string | null;
    new_event?: {
      title: string;
      asserted_date_iso: string | null;
      date_precision: RecordingEvent['date_precision'];
      location: string | null;
      context_notes: string;
    };
    claimed_recording_date_iso: string | null;
    segment_condition: SegmentConditionMeta;
    validation_split: ValidationSplit;
    rights_notes: string;
  }) => {
    const saved = await commitWorkspace((prev) => {
      let eventId = payload.recording_event_id;
      let nextEvents = prev.events;
      if (payload.new_event) {
        eventId = `evt-${Date.now().toString(36)}`;
        nextEvents = [
          ...prev.events,
          {
            schema_version: SCHEMA_VERSION,
            recording_event_id: eventId,
            title: payload.new_event.title,
            asserted_date_iso: payload.new_event.asserted_date_iso,
            date_precision: payload.new_event.date_precision,
            location: payload.new_event.location,
            context_notes: payload.new_event.context_notes,
            provenance_verified: false,
          },
        ];
      }

      const nextAssets = prev.assets.map((a) =>
        a.asset_id === payload.asset_id
          ? {
              ...a,
              recording_event_id: eventId,
              claimed_recording_date_iso: payload.claimed_recording_date_iso,
              segment_condition: payload.segment_condition,
              validation_split: payload.validation_split,
              rights_notes: payload.rights_notes,
            }
          : a,
      );

      return {
        ...prev,
        events: nextEvents,
        assets: nextAssets,
      };
    });
    if (saved) setImportNotice('Updated source metadata and dependent report revisions.', 'success');
    return saved;
  };

  const removeNote = async (id: string, liveAssetId?: string) => {
    if (!await confirmAction({
      title: 'Delete this note?', action: 'Delete note',
      message: liveAssetId
        ? 'This removes the camera note. Earlier saved reviews keep their original text.'
        : 'This removes the note and its decisions from the recording and validation. Earlier saved reviews keep their original text.',
    })) return;
    if (await commitWorkspace(state => deleteNote(state, id, liveAssetId), {reason: 'Note deleted'})) {
      setSelectedObservationId(null);
      setRevisionId(undefined);
      setImportNotice('Note deleted.', 'success');
    }
  };

  const removeLink = async (id: string) => {
    if (!await confirmAction({
      title: 'Unlink these recordings?', action: 'Unlink recordings',
      message: 'This deletes the selected link and its timing offset. Both recordings, their notes and earlier reviews stay here.',
    })) return;
    if (await commitWorkspace(state => unlinkRecordings(state, id), {reason: 'Recording link removed'}))
      setImportNotice('Recordings unlinked.', 'success');
  };

  const eraseRecords = async (id: string) => {
    const state = workspaceRef.current;
    const asset = state.assets.find(a => a.asset_id === id && !isPresent(a));
    if (!asset || exclusiveMutationRef.current) return;
    const reports = state.report_revisions.filter(r => r.source_asset_ids.includes(id)).length;
    if (!await confirmAction({
      title: 'Permanently delete saved records?', file: asset.filename, action: 'Delete records',
      message: `This deletes the recording entry, notes, findings, transcripts, links, private practice and ${reports} saved report version${reports === 1 ? '' : 's'}, including any combined reports that use it. Other recordings and files on disk stay intact. Earlier reports for other recordings may retain link details. This cannot be undone.`,
    }) || exclusiveMutationRef.current) return;
    if (await commitWorkspace(previous => eraseRemovedRecording(previous, id), {
      deleteAssetIds: [id], reason: 'Removed recording records deleted',
    })) {
      setRevisionId(undefined);
      setReportSource(undefined);
      const next = workspaceRef.current.assets.find(isPresent);
      if (next) selectAsset(next.asset_id);
      else { setSelectedAssetId(null); setSelectedObservationId(null); setViewRunId(null); setCurrentTimeUs(0); }
      visit('start');
      setImportNotice('Saved records deleted.', 'success');
    }
  };

  const handleDeleteSourceOriginal = async (assetId: string, leave = false) => {
    if (exclusiveMutationRef.current) return;
    const name = workspaceRef.current.assets.find((asset) => asset.asset_id === assetId)?.filename ?? 'this video';
    if (!await confirmAction({
      title: 'Remove this video?', file: name, action: 'Remove video',
      message: 'This deletes the stored video and tracking data, unfinished analysis and practice audio measurements from this browser. The filename, notes, saved findings, transcripts and private practice text stay here. Files on disk and separate clips are untouched. Attach the matching original in Review details to replay it.',
    })) return;
    if (exclusiveMutationRef.current) return;
    exclusiveMutationRef.current = true;
    try {
    setPendingImports([]);
    await stopActiveAnalysis();
    const saved = await commitWorkspace((previous) => ({ ...previous,
      assets: previous.assets.map((asset) => asset.asset_id === assetId
        ? { ...asset, hash_verified: false, replayable: false, retention_status: 'deleted_source_unavailable' as const, deleted_at_iso: new Date().toISOString() } : asset),
      observations: previous.observations.map((obs) => obs.asset_id === assetId ? { ...obs, evidence_refs: obs.evidence_refs.map((ref) => ({ ...ref, replay_available: false })) } : obs),
    }), { deleteAssetIds: [assetId], reason: 'Stored video and tracking removed from this browser. Replay requires the matching original.' });
    if (saved) { setActiveGeometryTrack(null); setActiveCheckpoint(null); setMediaGeneration((value) => value + 1); }
    if (saved) setImportNotice(`Removed ${name}.`, 'success');
    if (saved && leave) {
      const next = workspaceRef.current.assets.find(isPresent);
      if (next) selectAsset(next.asset_id);
      else { setIsPlaying(false); setSelectedAssetId(null); setSelectedObservationId(null); setViewRunId(null); setCurrentTimeUs(0); }

    }
    } finally { exclusiveMutationRef.current = false; }
  };

  const handleRebuildReport = async (scope: ReportRevision['scope'], scopeId: string) => {
    await commitWorkspace((prev) => {
      const prevRev = [...prev.report_revisions]
        .filter((r) => r.scope === scope && r.scope_id === scopeId)
        .sort((a, b) => b.revision_number - a.revision_number)[0];
      const rebuilt =
        scope === 'subject'
          ? buildSubjectReportRevision(prev, scopeId, 'Rebuilt subject report revision', prevRev)
          : scope === 'event'
            ? buildEventReportRevision(prev, scopeId, 'Rebuilt event report revision', prevRev)
            : buildAssetReportRevision(
                prev,
                scopeId,
                'Rebuilt revision after upstream SubjectLink or retention change',
                prevRev,
              );
      return { ...prev, report_revisions: [...prev.report_revisions, rebuilt] };
    });
  };

  const handleGenerateSubjectReport = async (subjectId: string) => {
    await commitWorkspace((prev) => {
      const prevRev = [...prev.report_revisions]
        .filter((r) => r.scope === 'subject' && r.scope_id === subjectId)
        .sort((a, b) => b.revision_number - a.revision_number)[0];
      const rep = buildSubjectReportRevision(
        prev,
        subjectId,
        prevRev ? 'Updated subject aggregation report' : 'Initial subject-level evidence report',
        prevRev,
      );
      return { ...prev, report_revisions: [...prev.report_revisions, rep] };
    });
  };

  const handleGenerateEventReport = async (eventId: string) => {
    await commitWorkspace((prev) => {
      const prevRev = [...prev.report_revisions]
        .filter((r) => r.scope === 'event' && r.scope_id === eventId)
        .sort((a, b) => b.revision_number - a.revision_number)[0];
      const rep = buildEventReportRevision(
        prev,
        eventId,
        prevRev ? 'Updated multi-view event report' : 'Initial multi-view event evidence report',
        prevRev,
      );
      return { ...prev, report_revisions: [...prev.report_revisions, rep] };
    });
  };

  const handleAddRelationship = async (payload: {
    source_asset_id: string;
    target_asset_id: string;
    relation_type: SourceRelationType;
    sync_offset_us: number | null;
    sync_drift_ppm?: number | null;
    sync_uncertainty_us: number | null;
    notes: string;
  }) => {
    return commitWorkspace((prev) => ({
      ...prev,
      relationships: [
        ...prev.relationships,
        {
          schema_version: SCHEMA_VERSION,
          relationship_id: `rel-${Date.now().toString(36)}`,
          source_asset_id: payload.source_asset_id,
          target_asset_id: payload.target_asset_id,
          relation_type: payload.relation_type,
          sync_offset_us: payload.sync_offset_us,
          sync_drift_ppm: payload.sync_drift_ppm ?? null,
          sync_uncertainty_us: payload.sync_uncertainty_us,
          sync_method: payload.sync_offset_us !== null ? 'manual' : 'unaligned',
          notes: payload.notes,
        },
      ],
    }));
  };

  const handleUpdateRelationshipOffset = async (relationshipId: string, nextOffsetUs: number) => {
    await commitWorkspace((prev) => ({
      ...prev,
      relationships: prev.relationships.map((r) =>
        r.relationship_id === relationshipId
          ? { ...r, sync_offset_us: nextOffsetUs, sync_method: 'manual' }
          : r,
      ),
    }));
  };

  const handleImportWorkspaceJson = async (jsonText: string) => {
    const parsed = deserializeWorkspaceBundle(jsonText);
    if (!parsed.ok) { setImportNotice(`Workspace import rejected: ${parsed.error}`, 'error'); return; }
    if (exclusiveMutationRef.current) return;
    const revision = storageRevision.current;
    const incoming = parsed.workspace;
    try {
      const removals = new Set(await listOriginals());
      for (const asset of incoming.assets) {
        const blob = asset.origin !== 'live_preview' && asset.retention_status === 'retained' && removals.has(asset.asset_id)
          ? await loadMediaBlobFromIndexedDB(asset.asset_id) : null;
        asset.hash_verified = !!blob && await computeBlobSha256(blob) === asset.content_hash;
        if (asset.hash_verified) removals.delete(asset.asset_id);
        asset.replayable = asset.hash_verified && !asset.download_only;
      }
      const playable = new Set(incoming.assets.filter(a => a.replayable).map(a => a.asset_id));
      for (const obs of incoming.observations) for (const ref of obs.evidence_refs) ref.replay_available = playable.has(ref.asset_id);
      setRestorePreview({ incoming, removals: [...removals], revision });
    } catch (error) { setImportNotice(`Unable to verify local originals. ${String(error)}`, 'error'); }
  };

  const confirmRestore = async () => {
    if (!restorePreview || exclusiveMutationRef.current) return;
    exclusiveMutationRef.current = true;
    setRestorePreview(null);
    try {
      setPendingImports([]);
      await stopActiveAnalysis();
      await mutationQueueRef.current.drain();
      if (restorePreview.revision !== storageRevision.current) {
        setImportNotice('The workspace changed while you were reviewing it. Import the backup again for an updated preview.');
        return;
      }
      workspaceEpochRef.current += 1;
      const clean = restorePreview.incoming;
      const saved = await commitWorkspace(() => clean, { refreshReports: false, replaceWorkspace: true });
      if (!saved) return;
      revokeAuEndpointAuthorization();
      setPracticeSheet(undefined);
      if (activeNav === 'reports') history.replaceState({}, '', location.pathname);
      setWorkspaceGeneration(value => value + 1);
      if (activeNav === 'start') visit('workspace');
      setRevisionId(undefined); setReportSource(clean.assets[0]?.asset_id); setReferenceOpen(false);
      setSelectedAssetId(clean.assets[0]?.asset_id ?? null); setSelectedObservationId(null); setViewRunId(null);
      setIsPlaying(false); setCurrentTimeUs(0); setMediaGeneration(value => value + 1);
      setImportNotice(`Restored ${clean.assets.length} source record(s). Attach missing originals by SHA-256. AU network access requires a fresh authorization in this session.`, 'success');
    } finally { exclusiveMutationRef.current = false; }
  };

  const handleUpdateAuProvider = async (config: AuProviderConfig): Promise<boolean> => {
    revokeAuEndpointAuthorization();
    if (config.enabled) {
      const result = authorizeAuEndpointForSession(config.endpoint_url);
      if (!result.ok) { setImportNotice(result.error, 'error'); return false; }
    }
    const saved = await commitWorkspace((previous) => ({ ...previous, settings: { ...previous.settings, au_provider: config } }));
    if (!saved) revokeAuEndpointAuthorization();
    return saved;
  };

  const handleUpdateValidationCriteria = async (criteria: ValidationAcceptanceCriteria) => {
    return commitWorkspace((prev) => ({
      ...prev,
      settings: { ...prev.settings, validation_criteria: criteria },
    }));
  };

  const handleClearLocalWorkspace = async () => {
    if (!await confirmAction({
      title: 'Clear this workspace?', action: 'Delete everything',
      message: 'This permanently deletes all recordings, tracking data, notes, reviews, private practice data, and settings from this browser. Save a backup and your original files first.',
    })) return;
    if (exclusiveMutationRef.current) return;
    exclusiveMutationRef.current = true;
    try {
    setPendingImports([]);
    await stopActiveAnalysis();
    workspaceEpochRef.current += 1;
    await mutationQueueRef.current.drain();
    revokeAuEndpointAuthorization();
    setRevisionId(undefined);
    const saved = await commitWorkspace(() => createEmptyWorkspaceState(), { clearAll: true, refreshReports: false });
    if (!saved) return;
    setPracticeSheet(undefined);
    clearPreferences(); setAutoTrack(readAutoTrack()); setEveryFrame(readEveryFrame()); autoWordsRef.current=readAutoWords(); setAutoWords(autoWordsRef.current);
    setSelectedAssetId(null); setSelectedObservationId(null); setViewRunId(null);
    setActiveMediaUrl(null); setActiveGeometryTrack(null); setActiveCheckpoint(null); setCurrentTimeUs(0); visit('workspace');
    setImportNotice('Cleared all local evidence records and media after the storage transaction completed.', 'success');
    } finally { exclusiveMutationRef.current = false; }
  };

  const handleDropVideo = async (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDraggingFile(false);
    const files = Array.from(e.dataTransfer.files ?? []);
    const videoFiles = files.filter(
      (file) => file.type.startsWith('video/') || /\.(mp4|webm|mov|mkv|m4v)$/i.test(file.name),
    );
    if (practiceSheet && starting && videoFiles.length > 1) {
      setImportNotice('Choose one recording for the private plan.'); return;
    }
    if (videoFiles.length > 0) {
      for (const vf of videoFiles) {
        await handleImportVideoFile(vf);
      }
    } else if (files.length > 0) {
      setImportNotice('Please drop a decodable local video file (MP4, WebM, or MOV).');
    }
  };

  const activeInvalidatedReportsCount = workspace.report_revisions.filter(
    (r) =>
      r.invalidated_by_change !== null &&
      !workspace.report_revisions.some(
        (newer) =>
          newer.scope === r.scope &&
          newer.scope_id === r.scope_id &&
          newer.revision_number > r.revision_number,
      ),
  ).length;

  const selectedEventTitle =
    selectedAsset?.recording_event_id
      ? workspace.events.find((e) => e.recording_event_id === selectedAsset.recording_event_id)
          ?.title ?? null
      : null;

  const createCameraCopy = async () => {
    if (copyProgress !== null) { excerptJob.current?.abort(); return; }
    if (excerptJob.current || !selectedAsset?.download_only || exclusiveMutationRef.current) return;
    const job = new AbortController();
    excerptJob.current = job;
    setCopyProgress(0);
    try {
      const blob = await loadMediaBlobFromIndexedDB(selectedAsset.asset_id);
      if (!blob || await computeBlobSha256(blob) !== selectedAsset.content_hash) throw new Error('Attach the matching original first.');
      job.signal.throwIfAborted();
      const bytes = await makeCameraCopy(blob, job.signal, setCopyProgress);
      job.signal.throwIfAborted();
      const file = new File([bytes], selectedAsset.filename + ' · review copy.webm', { type: 'video/webm' });
      await handleImportVideoFile(file, undefined, {source: selectedAsset, start: 'first-frame', signal: job.signal});
    } catch (error) {
      if (job.signal.aborted) setImportNotice('Copy canceled.');
      else setImportNotice('Could not create a review copy. ' + String(error), 'error');
    } finally {
      excerptJob.current = null;
      setCopyProgress(null);
    }
  };
  const makeClip=async()=>{
    if(excerptJob.current){if (extracting) excerptJob.current.abort();return;}
    if(!selectedAsset || !selectedAsset.replayable || exclusiveMutationRef.current) return;
    const job=new AbortController();
    excerptJob.current=job;
    setExtracting(true);setIsPlaying(false);
    try {
      const start=currentTimeUs/1e6, end=Math.min(start+30,selectedAsset.media_properties.duration_us/1e6);
      if(end-start<.5) throw new Error('Choose a start point at least half a second before the end.');
      const blob=await loadMediaBlobFromIndexedDB(selectedAsset.asset_id);
      if(!blob || await computeBlobSha256(blob)!==selectedAsset.content_hash) throw new Error('Attach the matching original first.');
      const bytes=await makeExcerpt(blob,start,end,job.signal);
      job.signal.throwIfAborted();
      const file=new File([bytes],`${selectedAsset.filename} · excerpt from ${start.toFixed(1)}s.webm`,{type:'video/webm'});
      await handleImportVideoFile(file,undefined,{source:selectedAsset,start,signal:job.signal});
    } catch(e) {setImportNotice(job.signal.aborted ? 'Excerpt canceled.' : String(e));}
    finally {excerptJob.current=null;setExtracting(false);}
  };
  const openReport = () => navigate('reports');
  const importVideo = () => fileInputRef.current?.click();
  const openCamera = () => navigate('camera');
  const seek = (time: number) => { setIsPlaying(false); setCurrentTimeUs(time); };
  const showReference = (open: boolean) => {
    setIsPlaying(false);
    setReferenceOpen(open);
    if (open) requestAnimationFrame(() => document.querySelector('.review-player')?.scrollIntoView({block:'start'}));
    else if (!selectedObservation) requestAnimationFrame(() => document.querySelector('.review-grid')?.scrollIntoView({block:'start'}));
  };
  const openNote = () => { setIsPlaying(false); setAnnotationStart(currentTimeUs); };
  const viewerProgress = analysisAssetId === selectedAsset?.asset_id ? analysisProgress : null;
  // Keep earlier group results out of the preview while following one person.
  const focusedPreview = viewerProgress?.onePerson;
  const viewer = selectedAsset && (activeNav === 'workspace' || activeNav === 'details') ? (
              <VideoEvidenceViewer
                shots={assetShots}
                practice={activeNav==='workspace' && practiceTimeline?.id===selectedAsset.asset_id ? practiceTimeline : undefined}
                observations={focusedPreview ? [] : assetObservations}
                asset={selectedAsset} trackNames={trackNames} reference={activeNav === 'details'} sources={workspace.assets} onSource={selectAsset} onRemove={()=>void handleDeleteSourceOriginal(selectedAsset.asset_id,true)}
                onExcerpt={makeClip} extracting={extracting}
                onAutoTrack={chooseAutoTrack} autoTrack={autoTrack} onReport={openReport}
                openDetails={() => navigate('details')}
                mediaUrl={activeMediaUrl}
                geometryTrack={!focusedPreview && activeGeometryTrack?.analysis_run_id === displayedRunId ? activeGeometryTrack : null}
                reads={focusedPreview ? undefined : displayedRun?.delivery}
                onePerson={!!displayedRun?.selected_face}
                replayTrackId={
                  !focusedPreview && reviewCue?.assetId===selectedAsset.asset_id && reviewCue.runId===displayedRunId &&
                  Math.abs(reviewCue.timeUs-currentTimeUs)<1_000_000 && selectedTrackFilter===null
                    ? reviewCue.trackId : undefined
                }
                selectedTrackIds={focusedPreview ? null : selectedTrackFilter}
                currentTimeUs={currentTimeUs}
                isPlaying={isPlaying}
                onTimeChangeUs={setCurrentTimeUs}
                onPlayingChange={setIsPlaying}
                selectedObservation={focusedPreview ? null : selectedObservation}
                analysisProgress={viewerProgress}
                providerEnabled={workspace.settings.au_provider.enabled}
                analysisBusy={!!analysisAssetId || pendingImports.length > 0}
                checkpoint={activeCheckpoint}
                onRunAutomatedAnalysis={(resume, choice) => {
                  const rerun = choice === undefined && !resume && displayedRun;
                  return handleRunAutomatedAnalysis(selectedAsset.asset_id, resume, choice !== undefined,
                    rerun ? rerun.selected_face ?? null : choice);
                }}
                onCancelAutomatedAnalysis={handleCancelAutomatedAnalysis}
                onMarkShotAtCurrentTime={handleMarkShotAtCurrentTime}
                onOpenLogObservation={openNote}
              />

  ) : null;
  const firstRemoved = workspace.assets.find(a => !isPresent(a));
  const starting = activeNav === 'start' || (activeNav === 'workspace' && !selectedAsset);
  const isDesk = activeNav !== 'workspace' && !starting;
  return (
    <div className="min-h-svh flex flex-col overflow-x-clip"
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return;
        if (activeNav === 'camera') { e.preventDefault(); return; }
        // Unhandled files make the browser leave the app and open them.
        e.preventDefault();
        // Dialogs bubble here through React, and must not start an import behind themselves.
        if (e.currentTarget.contains(e.target as Node)) setIsDraggingFile(true);
      }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setIsDraggingFile(false); }}
      onDrop={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return;
        if (activeNav !== 'camera' && e.currentTarget.contains(e.target as Node)) void handleDropVideo(e);
        else { e.preventDefault(); setIsDraggingFile(false); }
      }}>
      <Backdrop className="ambient" />
      {isDraggingFile && !starting && <div className="drop-overlay" aria-hidden="true">Release to import your video</div>}

      {/* Hidden file pickers */}
      <input
        ref={fileInputRef}
        disabled={!hydrated || !!mediaIssue}
        type="file"
        accept="video/*"
        multiple={!(starting && practiceSheet)}
        className="hidden"
        onChange={async (e) => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = '';
          for (const f of files) {
            await handleImportVideoFile(f);
          }
        }}
      />
      <input ref={restoreOriginalInputRef} type="file" accept="video/*" className="hidden" aria-label="Attach matching original"
        onChange={async (event) => {
          const file = event.target.files?.[0]; const assetId = restoreTargetRef.current; restoreTargetRef.current = null; event.target.value = '';
          if (file && assetId) await handleImportVideoFile(file, assetId);
        }} />
      <input
        ref={backupInputRef}
        type="file"
        accept="application/json,.json"
        className="hidden"
        onChange={async (e) => {
          const f = e.target.files?.[0];
          if (f) await handleImportWorkspaceJson(await f.text());
          e.target.value = '';
        }}
      />

      <WorkspaceChrome
        active={activeNav}
        outdated={activeInvalidatedReportsCount}
        onImport={importVideo}
        blocked={!hydrated || !!mediaIssue}
        recordings={workspace.assets}
        selected={starting ? undefined : selectedAsset?.asset_id}
        onSelect={(id) => navigate('workspace', id)}
        navigate={navigate}
      >
      <main id="main-content" tabIndex={-1} className={isDesk?'command-space':'studio-main'}>
        <div className={isDesk?'panel-content':'studio-content'}>
        {mediaIssue && <p role="alert" className="text-sm text-destructive">{mediaIssue}</p>}
        {staleTab && <div role="alert" className="glass-flat p-4 rounded-xl text-sm space-y-2">
          <p>Another tab saved changes. Reload to use the latest workspace. Copy any unsaved notes first.</p>
          {conflictDraft && <Button size="sm" onClick={() => triggerFileDownload(`unsaved-${Date.now()}.json`, serializeWorkspaceBundle(conflictDraft), 'application/json')}>Download unsaved metadata</Button>}
          <Button size="sm" variant="outline" onClick={() => window.location.reload()}>Reload workspace</Button>
        </div>}
        {saveState.status === 'error' && (
          <div
            role="alert"
            className="flex flex-wrap items-center gap-2 rounded-xl border border-destructive/40 bg-destructive/10 px-4 py-3 text-xs font-medium text-foreground"
          >
            <DangerTriangleLinear className="size-4 shrink-0 text-destructive" aria-hidden="true" />
            <span>Could not complete this action. {saveState.errorMessage} Existing records have not been replaced.</span>
            {!hydrated && <Button variant="outline" size="sm" onClick={() => setHydrateAttempt((value) => value + 1)}>Retry loading</Button>}
            {recoveryJson && <Button variant="outline" size="sm" onClick={() => {
              const url = URL.createObjectURL(new Blob([recoveryJson], { type: 'application/json' }));
              const anchor = document.createElement('a'); anchor.href = url; anchor.download = 'kinesis-original-recovery.json'; anchor.click();
              window.setTimeout(() => URL.revokeObjectURL(url), 1000);
            }}>Download existing data</Button>}
          </div>
        )}

        {importNotice && <Notification key={importNotice.message}
          message={importNotice.message} dismiss={dismissNotice} tone={importNotice.tone} />}

        {hydrated && starting && (
          <NewSession autoWords={autoWords} onAutoWords={chooseAutoWords} sheet={practiceSheet} onSheet={setPracticeSheet}
            dragging={isDraggingFile}
            autoTrack={autoTrack}
            onAutoTrack={chooseAutoTrack}
            onImport={importVideo}
            blocked={!!mediaIssue}
            onCamera={openCamera}
            onRestore={() => backupInputRef.current?.click()}
            onResume={selectedAsset && isPresent(selectedAsset) ? () => visit('workspace') : undefined}
            onRemoved={firstRemoved ? () => navigate('details', firstRemoved.asset_id) : undefined}
          />
        )}

        {hydrated && activeNav === 'workspace' && selectedAsset && (
          <>
            <h1 className="sr-only">Evidence workspace · {selectedAsset.filename}</h1>
            {viewer}
            <PracticePanel onTimeline={setPracticeTimeline} key={selectedAsset.asset_id} asset={selectedAsset} state={workspace}
              now={currentTimeUs} seek={seek} pause={() => setIsPlaying(false)} review={openReport} />
          </>
        )}

        {hydrated && activeNav === 'details' && (
          selectedAsset ? (
            <ReviewDetails
              workspace={workspace}
              asset={selectedAsset}
              tracks={assetTracks}
              observations={assetObservations}
              shots={assetShots}
              runId={displayedRunId}
              selectedId={selectedObservation?.observation_id}
              currentTimeUs={currentTimeUs}
              filter={selectedTrackFilter}
              setFilter={setSelectedTrackFilter}
              selectAsset={selectAsset}
              selectRun={(runId) => { setRevisionId(undefined); setViewRunId(runId); setSelectedObservationId(null); setSelectedTrackFilter(null); }}
              onInspect={(obs) => { seek(obs.interval.start_us); setSelectedObservationId(obs.observation_id); }}
              seek={seek}
              editEvent={() => setEventDialogOpen(true)}
              linkTrack={setLinkingTrack}
              eventTitle={selectedEventTitle}
              onAddNote={openNote}
              canAnnotate={!!activeMediaUrl && !analysisProgress}
              copyProgress={copyProgress}
              onCopy={createCameraCopy}
              onEraseRecords={() => eraseRecords(selectedAsset.asset_id)}
              onDeleteLiveNote={id => removeNote(id, selectedAsset.asset_id)}
              onAttach={() => { restoreTargetRef.current = selectedAsset.asset_id; restoreOriginalInputRef.current?.click(); }}
              onDownload={async () => {
                    const blob = await loadMediaBlobFromIndexedDB(selectedAsset.asset_id);
                    if (blob && await computeBlobSha256(blob) === selectedAsset.content_hash) triggerFileDownload(selectedAsset.filename, blob);
                    else setImportNotice('Original unavailable or hash mismatch. Attach the matching file.', 'error');
              }}
              saveStatus={saveState.status}
              navigate={navigate}
              referenceOpen={referenceOpen}
              toggleReference={() => showReference(!referenceOpen)}
              viewer={viewer}
              inspector={
            <EvidenceInspector
              key={`${workspaceGeneration}-${selectedAsset.asset_id}-${displayedRunId}-${selectedObservation?.observation_id}`}
              sourceAvailable={!!activeMediaUrl}
              viewedRunId={displayedRunId ?? null}
              asset={selectedAsset}
              eventTitle={selectedEventTitle}
              tracks={assetTracks.filter(track => !selectedTrackFilter || selectedTrackFilter.includes(track.track_id))}
              subjects={workspace.subjects}
              subjectLinks={workspace.subject_links}
              analysisRuns={workspace.analysis_runs}
              observations={assetObservations}
              selectedObservation={selectedObservation}
              reviews={workspace.reviews}
              onSeekToInterval={(time) => { seek(time); showReference(true); }}
              onSubmitReview={handleSubmitReview}
              onDeleteNote={removeNote}
              onEditProvenance={() => setEventDialogOpen(true)}
              onDeleteSourceOriginal={handleDeleteSourceOriginal}
            />
              }
            />
          ) : <EmptyReview onImport={importVideo} navigate={navigate} />
        )}

        {hydrated && activeNav === 'camera' && (
          <LiveCaptureDialog autoAnalyze={autoTrack} sheet={practiceSheet}
            open
            mediaIssue={mediaIssue}
            leaveGuard={cameraGuard}
            onClose={(saved) => { if (!saved) visit('workspace', true); }}
            onCompleteSession={handleCompleteLiveSession}
          />
        )}

        {hydrated && activeNav === 'validation' && (
          <ValidationWorkspace
            state={workspace}
            onUpdateCriteria={handleUpdateValidationCriteria}
          />
        )}

        {hydrated && activeNav === 'comparison' && (
          <ComparisonWorkspace
            state={workspace}
            onAddRelationship={handleAddRelationship}
            onUpdateRelationshipOffset={handleUpdateRelationshipOffset}
            onDeleteRelationship={removeLink}
            onInspectAsset={(assetId) => {
              selectAsset(assetId);
              visit('workspace');
            }}
            onRequestImportVideo={() => fileInputRef.current?.click()}
            onReanalyzeAsset={(assetId) => {
              selectAsset(assetId);
              visit('workspace');
              handleRunAutomatedAnalysis(assetId, false);
            }}
          />
        )}

        {hydrated && activeNav === 'reports' && (
          <ReportsWorkspace progressMessage={analysisProgress?.phase==='transcribing'?analysisProgress.message:undefined} autoWords={autoWords} onAnalyze={id => handleRunAutomatedAnalysis(id, false, true)} onPracticeAgain={s => {
            setPracticeSheet({ ...emptySheet, goal: s.goal, target: s.target, delivery: s.delivery });
            void navigate('start');
          }} analyzingAssetId={analysisAssetId} key={workspaceGeneration} preferredAssetId={reportSource} preferredRevisionId={revisionId} onRevisionChange={setRevisionId} navigate={navigate} notify={setImportNotice} onImportVideo={importVideo}
            state={workspace}
            storageInfo={storageInfo}
            onTranscript={(asset, transcript) => commitWorkspace(previous => {
              const current = previous.assets.find(a=>a.asset_id===asset.asset_id);
              if (current !== asset || current.retention_status !== 'retained')
                throw Error('Recording changed. Reopen its current review before saving words.');
              return {...previous, assets:previous.assets.map(a=>a===current ? {...a,report_transcript:transcript} : a)};
            }, {reason:'Recording transcript updated'})}
            onRebuildReport={handleRebuildReport}
            onGenerateSubjectReport={handleGenerateSubjectReport}
            onGenerateEventReport={handleGenerateEventReport}
            onJumpToEvidence={(assetId, obsId, startUs, cue) => {
              setReviewCue(cue ?? null);
              setReferenceOpen(false);
              window.scrollTo(0,0);
              setSelectedAssetId(assetId);
              setSelectedObservationId(obsId);
              setViewRunId(cue?.runId ?? workspace.observations.find((obs) => obs.observation_id === obsId)?.analysis_run_id ?? null);
              setSelectedTrackFilter(null);
              setCurrentTimeUs(startUs);
              setIsPlaying(false);
              visit(obsId ? 'details' : 'workspace');
            }}
            onImportWorkspaceJson={handleImportWorkspaceJson}
          />
        )}

        {hydrated && activeNav === 'gates' && (
          <AdaptersGatesWorkspace
            settings={workspace.settings} autoTrack={autoTrack} onAutoTrack={chooseAutoTrack}
            autoWords={autoWords} onAutoWords={chooseAutoWords}
            everyFrame={everyFrame} onEveryFrame={chooseEveryFrame}
            onUpdateAuProvider={handleUpdateAuProvider}
            onClearLocalWorkspace={handleClearLocalWorkspace}
          />
        )}
        </div>
      </main>
      </WorkspaceChrome>

      {restorePreview && <Dialog open onClose={() => setRestorePreview(null)}>
        <DialogPanel className="max-w-lg space-y-4">
          <DialogTitle>Replace this workspace?</DialogTitle>
          <p className="text-sm">Current workspace · {workspace.assets.length} sources, {workspace.observations.length} observations, {workspace.reviews.length} reviews, {workspace.report_revisions.length} reports</p>
          <p className="text-sm">Incoming backup · {restorePreview.incoming.assets.length} sources, {restorePreview.incoming.observations.length} observations, {restorePreview.incoming.reviews.length} reviews, {restorePreview.incoming.report_revisions.length} reports</p>
          <p className="text-sm">Private practice is excluded from backups. Practice for unmatched sources will be removed. This replaces all metadata and removes checkpoints, unmatched geometry and {restorePreview.removals.length} unmatched originals. {restorePreview.incoming.assets.filter(a => a.hash_verified).length} local originals match. Save copies first.</p>
          <div className="max-h-40 overflow-auto space-y-1">
            {restorePreview.removals.map(id => {
              const filename = workspace.assets.find(a => a.asset_id === id)?.filename ?? id;
              return <Button key={id} size="sm" variant="outline" onClick={async () => {
                const blob = await loadMediaBlobFromIndexedDB(id);
                if (blob) triggerFileDownload(filename, blob);
              }}>Download {filename}</Button>;
            })}
          </div>
          <Button size="sm" variant="outline" onClick={() => triggerFileDownload(`before-restore-${Date.now()}.json`, serializeWorkspaceBundle(workspace), 'application/json')}>Back up current metadata</Button>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setRestorePreview(null)}>Cancel</Button>
            <Button variant="destructive" onClick={confirmRestore}>Replace workspace</Button>
          </div>
        </DialogPanel>
      </Dialog>}
      {/* Modals */}
      {selectedAsset && annotationStart !== null && (
        <LogObservationDialog key={`${selectedAsset.asset_id}-${displayedRunId}`}
          open
          onClose={() => setAnnotationStart(null)}
          asset={selectedAsset}
          shots={assetShots}
          tracks={assetTracks}
          initialTimeUs={annotationStart}
          onSaveObservation={handleSaveObservation}
        />
      )}

      {selectedAsset && (
        <RecordingEventDialog
          open={eventDialogOpen}
          onClose={() => setEventDialogOpen(false)}
          asset={selectedAsset}
          events={workspace.events}
          onSaveAssetMetadata={handleSaveAssetMetadata}
        />
      )}

      <SubjectLinkDialog
        open={linkingTrack !== null}
        onClose={() => setLinkingTrack(null)}
        track={linkingTrack}
        subjects={workspace.subjects}
        currentSubjectId={
          linkingTrack
            ? (workspace.subject_links.find(
                (l) => l.track_id === linkingTrack.track_id && l.status === 'active',
              )?.subject_id ?? null)
            : null
        }
        onSaveLink={handleSaveSubjectLink}
      />

      {confirmation}
    </div>
  );
}

/** Removed videos keep their notes and reports, but never open by default. */
const isPresent = (asset: Asset) => asset.retention_status !== 'deleted_source_unavailable';

export default function App() {
  return (
    <ThemeProvider>
      <KinesisAppShell />
    </ThemeProvider>
  );
}
