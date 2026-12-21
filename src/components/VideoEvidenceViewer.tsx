import { readPerson } from '../domain/read';
import { reliableAnatomy } from '../domain/multiPersonTracker';
import { useFramePage } from './useFramePage';
import { pageMovement } from '../services/framePages';
import { offerExcerpt } from '../services/mediaLimits';
import { needsAudioReview } from '../services/audioReview';
import { FaceSignal, ReviewSignal } from './SignalIcons';
import { FacePicker } from './FacePicker';
import { LayerStrip } from './Console';
import { paintTracking, initialLayers } from './trackingInk';
import { reviewVoice } from '../domain/voice';
import { Readings, SoundRail } from './Studio';
import { movementActivity } from '../domain/movement';
import { Popover, PopoverButton, PopoverPanel } from './ui/popover';
import { getDictionaryEntry } from '../domain/evidenceRules';
import { triggerFileDownload } from '../services/exporter';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AddCircleLinear,
  AltArrowDownLinear,
  UnreadLinear,
  LayersLinear,
  MaximizeLinear,
  MinimizeLinear,
  VolumeLoudLinear,
  VolumeCrossLinear,
  Tuning2Linear,
  CpuBoltLinear,
  DangerTriangleLinear,
  EyeClosedLinear,
  EyeLinear,
  PauseLinear,
  PlayLinear,
  ScissorsLinear,
  SkipNextLinear,
  SkipPreviousLinear,
  StopLinear,
  TrashBinTrashLinear,
} from '@emiluzelac/icona';
import type {
  AnalysisCheckpoint,
  Asset,
  AssetGeometryTrack,
  FrameGeometrySample,
  NormalizedBox,
  Observation,
} from '../domain/schema';
import { formatTimecodeUs, secondsToUs, usToSeconds } from '../domain/timecode';
import {
  computeContainedMediaRect,
  mapNormalizedBoxToDisplay,
  type DisplayRect,
} from '../services/mediaDecoder';
import { holdForTracking } from '../domain/playbackHold';
import { adjacentFrameTimestamp, geometryAtPresentationTime } from '../domain/frameNavigation';
import type { VideoAnalysisProgress } from '../services/videoAnalyzer';
import { Listbox, ListboxButton, ListboxOptions, ListboxOption } from '@headlessui/react';
import { Summary, Button, Switch } from './ui';

interface VideoEvidenceViewerProps {
  shots: import('../domain/schema').Shot[];
  practice?: {audio?:import('../domain/voice').Soundtrack};
  observations: Observation[];
  asset: Asset;
  extracting: boolean;
  onExcerpt: () => void;
  trackNames: Map<string, string>;
  reference: boolean;
  openDetails: () => void;
  sources: Asset[];
  onSource: (id: string) => void;
  onRemove: () => void;
  onReport: () => void;
  autoTrack: boolean;
  onAutoTrack: (v: boolean) => void;
  mediaUrl: string | null;
  geometryTrack: AssetGeometryTrack | null;
  reads?: import('../domain/delivery').DeliveryRead[];
  replayTrackId?: string;
  selectedTrackIds: string[] | null;
  currentTimeUs: number;
  isPlaying: boolean;
  onTimeChangeUs: (nextUs: number) => void;
  onPlayingChange: (playing: boolean) => void;
  selectedObservation: Observation | null;
  analysisProgress: VideoAnalysisProgress | null;
  providerEnabled: boolean;
  analysisBusy: boolean;
  checkpoint: AnalysisCheckpoint | null;
  onePerson?: boolean;
  onRunAutomatedAnalysis: (resume: boolean, choice?: NormalizedBox | null) => void;
  onCancelAutomatedAnalysis: () => void;
  onMarkShotAtCurrentTime: () => void;
  onOpenLogObservation: () => void;
}

const isRemoved = (a: Asset) => a.retention_status === 'deleted_source_unavailable';
function RecordingPicker({asset, sources, onSource}: Pick<VideoEvidenceViewerProps, 'asset' | 'sources' | 'onSource'>) {
  const available = sources.filter(a => !isRemoved(a));
  if (available.length < 2) return <span className="recording-name" title={asset.filename}>{asset.filename}</span>;
  return (
    <Listbox value={asset.asset_id} onChange={onSource}>
      <ListboxButton className="recording-choice-button" aria-label={'Current recording, ' + asset.filename} title={asset.filename}>
        <span>{asset.filename}</span><AltArrowDownLinear size={17}/>
      </ListboxButton>
      <ListboxOptions anchor="bottom start" className="recording-options glass" aria-label="Recordings">
        {available.map(a => (
          <ListboxOption key={a.asset_id} value={a.asset_id}>
            <span>{a.filename}<small>{formatTimecodeUs(a.media_properties.duration_us)} · {new Date(a.import_date_iso).toLocaleString('en-US')}</small></span>
            {a.asset_id === asset.asset_id && <UnreadLinear size={18}/>}
          </ListboxOption>
        ))}
      </ListboxOptions>
    </Listbox>
  );
}

function AnalysisStatus({
  progress,
  holding,
  bypass,
  stop,
}: {
  progress: VideoAnalysisProgress;
  holding: boolean;
  bypass: () => void;
  stop: () => void;
}) {
  const { phase, estimated_total_frames: total, processed_frames: frames } = progress;
  const processing = phase === 'processing_frames';
  // Skip model startup and avoid promising completion until the local save succeeds.
  const [started, setStarted] = useState<number>();
  useEffect(() => {
    if (processing) setStarted(performance.now());
  }, [processing]);
  const elapsed = started ? (performance.now() - started) / 1000 : 0;
  const percent = phase === 'processing_audio' ? Math.min(99, Math.floor(progress.current_time_us * 100 / progress.duration_us)) : processing && total > 0 ? Math.min(99, Math.floor((frames * 100) / total)) : undefined;
  const remaining = frames > 0 ? Math.round((elapsed * (total - frames)) / frames) : 0;
  const eta =
    processing && elapsed >= 4 && frames >= 12 && remaining >= 5
      ? 'About ' +
        (remaining < 60 ? Math.ceil(remaining / 5) * 5 + ' sec' : Math.ceil(remaining / 60) + ' min') +
        ' left'
      : '';
  const label = {
    loading_models: 'Checking audio and preparing tracking',
    processing_frames: progress.onePerson ? 'Tracking one person' : 'Tracking movement',
    processing_audio: 'Checking speech and pauses',
    extracting_events: 'Checking movements and timing',
    transcribing: progress.message,
    saving: 'Saving your review',
  }[phase];
  return (
    <div data-testid="analysis-progress-bar" className="tracking-progress">
      <div className="progress-line">
        <strong>
          <span role="status">{label}</span>
          {percent !== undefined && ' · ' + percent + '%'}
          {eta && <small>{eta}</small>}
        </strong>
        <Button size="sm" variant="outline" onClick={stop} disabled={phase === 'saving'}>
          <StopLinear size={15} /> {phase === 'transcribing' ? 'Skip transcript' : 'Stop analysis'}
        </Button>
      </div>
      <progress aria-label={label} value={percent} max={100} />
      <div className="progress-line">
        {holding ? (
          <>
            <span>Video paused while tracking catches up. Analysis will continue if you play.</span>
            <Button variant="ghost" size="sm" onClick={bypass}>
              Play without tracking
            </Button>
          </>
        ) : (
          <span>You can watch now. Keep this tab open until analysis finishes for the full review.</span>
        )}
      </div>
    </div>
  );
}

export function VideoEvidenceViewer({
  practice,
  shots,
  observations,
  asset,
  onExcerpt,
  extracting,
  trackNames,
  reference,
  openDetails,
  sources,
  onSource,
  onRemove,
  onReport,
  autoTrack,
  onAutoTrack,
  mediaUrl,
  geometryTrack,
  reads,
  selectedTrackIds,
  replayTrackId,
  currentTimeUs,
  isPlaying,
  onTimeChangeUs,
  onPlayingChange,
  selectedObservation,
  analysisProgress,
  providerEnabled,
  analysisBusy,
  checkpoint,
  onePerson,
  onRunAutomatedAnalysis,
  onCancelAutomatedAnalysis,
  onMarkShotAtCurrentTime,
  onOpenLogObservation,
}: VideoEvidenceViewerProps) {
  const [picking, setPicking] = useState(false);
  const [layers, setLayers] = useState(initialLayers);
  const [audio, setAudio] = useState(true);
  const [muted, setMuted] = useState(false);
  const [volume, setVolume] = useState(1);
  useEffect(() => {
    if (videoRef.current) {
      videoRef.current.volume = volume;
      videoRef.current.muted = muted;
    }
  }, [muted, volume, mediaUrl]);
  const [showReadings, setShowReadings] = useState(true);
  const [focusMode, setFocusMode] = useState(false);
  const [showOverlays, setShowOverlays] = useState(true);
  const [showDetailedLandmarks, setShowDetailedLandmarks] = useState(true);
  const [showRawBlendshapes, setShowRawBlendshapes] = useState(false);
  const [mirrored, setMirrored] = useState(false);
  const [playbackRate, setPlaybackRate] = useState<number>(1);
  const [containerSize, setContainerSize] = useState({ width: 0, height: 0 });
  const [seekPending, setSeekPending] = useState(false);
  const [presentedTimeUs, setPresentedTimeUs] = useState<number | null>(null);
  const [measuredPtsNote, setMeasuredPtsNote] = useState<string | null>(null);

  const [holding, setHolding] = useState(false);
  const [skipHold, setSkipHold] = useState(false);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const overlayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);

  const durationUs = asset.media_properties.duration_us;
  const originUs = asset.media_properties.presentation_origin_us ?? 0;
  const frameIndex = geometryTrack?.frame_timestamps_us ?? [];

  useEffect(() => {
    if (!focusMode) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setFocusMode(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [focusMode]);
  useEffect(() => {
    setPicking(false);
    setFocusMode(false);
    setMirrored(false);
    setMeasuredPtsNote(null);
    setPresentedTimeUs(null);
    setSeekPending(false);
  }, [asset.asset_id, mediaUrl]);

  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const update = () => {
      setContainerSize({ width: el.clientWidth, height: el.clientHeight });
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Real <video> synchronization
  useEffect(() => {
    if (!mediaUrl) return;
    const video = videoRef.current;
    if (!video) return;
    video.playbackRate = playbackRate;
    const targetSec = usToSeconds(currentTimeUs + originUs);
    // The playback clock leads the last presented frame, especially at low FPS.
    // Feeding frame timestamps back as seeks can interrupt audio or undo an ended event.
    if (isPlaying && !video.paused) return;
    if (video.ended && currentTimeUs >= durationUs) return;
    if (Math.abs(video.currentTime - targetSec) > 0.0000005) {
      setSeekPending(true);
      setMeasuredPtsNote('Seeking; frame presentation not yet confirmed');
      video.currentTime = targetSec;
    }
  }, [mediaUrl, currentTimeUs, durationUs, playbackRate, isPlaying, originUs]);

  useEffect(() => {
    if (!mediaUrl) return;
    const video = videoRef.current;
    if (!video) return;
    if (isPlaying && !holding) {
      video.play().catch(() => onPlayingChange(false));
    } else {
      video.pause();
    }
  }, [mediaUrl, isPlaying, holding, onPlayingChange]);

  useEffect(() => {
    if (!mediaUrl) return;
    const video = videoRef.current as
      | (HTMLVideoElement & {
          requestVideoFrameCallback?: (
            cb: (now: number, meta: { mediaTime: number; presentedFrames: number }) => void,
          ) => number;
          cancelVideoFrameCallback?: (handle: number) => void;
        })
      | null;
    if (!video) return;

    let handle: number | null = null;
    // Chrome may deliver the presented frame before the asynchronous seeking
    // event. Hold that frame until seeked, and discard it if the target changes.
    let queued: { target: number; ptsUs: number } | null = null;
    const onSeeking = () => {
      if (!video.seeking) return;
      setSeekPending(true);
      setPresentedTimeUs(null);
    };
    video.addEventListener('seeking', onSeeking);
    if (video.requestVideoFrameCallback) {
      const present = (ptsUs: number) => {
        setPresentedTimeUs(ptsUs);
        setSeekPending(false);
        // A frame posted before a paused seek can arrive after the new target.
        // Keep its overlay tied to presentation, but never rewind the user's edit cursor.
        if (!video.ended && !video.paused) onTimeChangeUs(ptsUs);
        setMeasuredPtsNote(`Presented frame at ${formatTimecodeUs(ptsUs)}`);
      };
      const onSeeked = () => {
        if (video.seeking) return;
        if (video.paused && !video.ended) onTimeChangeUs(Math.max(0, secondsToUs(video.currentTime) - originUs));
        if (queued && Math.abs(queued.target - video.currentTime) < 0.000001) present(queued.ptsUs);
        queued = null;
      };
      const onFrame = (_now: number, meta: { mediaTime: number }) => {
        const ptsUs = Math.max(0, secondsToUs(meta.mediaTime) - originUs);
        if (video.seeking) {
          queued = { target: video.currentTime, ptsUs };
          setSeekPending(true);
        } else {
          queued = null;
          present(ptsUs);
        }
        handle = video.requestVideoFrameCallback(onFrame);
      };
      video.addEventListener('seeked', onSeeked);
      handle = video.requestVideoFrameCallback(onFrame);
      return () => {
        video.removeEventListener('seeking', onSeeking);
        video.removeEventListener('seeked', onSeeked);
        if (handle !== null) video.cancelVideoFrameCallback(handle);
      };
    }

    const onTimeUpdate = () => {
      onTimeChangeUs(Math.max(0, secondsToUs(video.currentTime) - originUs));
      setSeekPending(false);
      setMeasuredPtsNote('Playback clock only; browser frame timestamp unavailable');
    };
    video.addEventListener('timeupdate', onTimeUpdate);
    return () => {
      video.removeEventListener('timeupdate', onTimeUpdate);
      video.removeEventListener('seeking', onSeeking);
    };
  }, [mediaUrl, onTimeChangeUs, originUs]);

  const mediaRect: DisplayRect = useMemo(
    () =>
      computeContainedMediaRect(
        containerSize.width,
        containerSize.height,
        asset.media_properties.width,
        asset.media_properties.height,
        asset.media_properties.rotation_deg,
      ),
    [
      containerSize.width,
      containerSize.height,
      asset.media_properties.width,
      asset.media_properties.height,
      asset.media_properties.rotation_deg,
    ],
  );

  const saved = geometryTrack?.provider_version === 'mediapipe-live-provisional' ? null : geometryTrack;

  const { width: sourceWidth, height: sourceHeight } = asset.media_properties;
  const movement = useMemo(
    () =>
      saved?.movement_by_track ? pageMovement(saved,selectedTrackIds,durationUs) : saved?.samples.length
        ? movementActivity(
            saved.samples,
            durationUs,
            { width: sourceWidth, height: sourceHeight },
            selectedTrackIds,
          )
        : undefined,
    [saved, durationUs, sourceWidth, sourceHeight, selectedTrackIds],
  );
  // A previous audio-only review has no geometry to display while video tracking runs.
  const savedVision = saved && saved.provider_version !== 'kinesis-audio';
  const measurements = savedVision ? saved : analysisProgress?.preview ?? saved;
  const tracking =
    !savedVision &&
    (analysisProgress?.phase === 'loading_models' || analysisProgress?.phase === 'processing_frames');
  const lastTracked = tracking ? analysisProgress?.preview?.samples.at(-1) : undefined;
  const frameUs = lastTracked?.frame_duration_us ?? 0;
  const readyUs = lastTracked ? lastTracked.timestamp_us + frameUs : analysisProgress?.preview?.pages?.at(-1)?.end_us ?? 0;
  const drawsTracking = showOverlays && (layers.face || layers.body || layers.hands || layers.frame);
  const mayHold = isPlaying && tracking && drawsTracking && !skipHold;
  useEffect(() => {
    setHolding(
      (was) =>
        mayHold &&
        holdForTracking({
          holding: was,
          positionUs: currentTimeUs,
          readyUs,
          durationUs,
          frameUs,
          rate: playbackRate,
        }),
    );
  }, [mayHold, currentTimeUs, readyUs, durationUs, frameUs, playbackRate]);
  useEffect(() => {
    if (!tracking) setSkipHold(false);
  }, [tracking]);
  const recordedSound = practice?.audio ?? measurements?.soundtrack;
  const sound = useMemo(() => {
    if (!recordedSound) return;
    const cuts = [...(asset.manual_cut_timestamps_us ?? []), ...shots.map(s => s.interval.start_us).filter(Boolean)];
    return { ...recordedSound, summary: reviewVoice(recordedSound.summary, cuts) };
  }, [recordedSound, recordedSound?.summary, asset.manual_cut_timestamps_us, shots]);
  const page = useFramePage(measurements, presentedTimeUs);
  const presentedSample =
    seekPending || presentedTimeUs === null
      ? null
      : geometryAtPresentationTime(page.frames, presentedTimeUs);
  // A delayed frame callback must not paint another moment over a paused seek target.
  const activeSample =
    !isPlaying &&
    presentedSample &&
    presentedTimeUs !== currentTimeUs &&
    geometryAtPresentationTime(page.frames, currentTimeUs) !== presentedSample
      ? null
      : presentedSample;
  // Validate older geometry before applying display filters, so hiding a face
  // cannot bring back the unrelated pose that was drawn over it.
  const visible = reliableAnatomy(activeSample?.persons ?? [])
    .filter(p => selectedTrackIds === null || selectedTrackIds.includes(p.track_id));
  const focusId = selectedObservation?.track_id ?? replayTrackId;
  // Never substitute a different person's readings when a replayed track is missing.
  const inspected = visible.find((p) => p.track_id === focusId) ?? (replayTrackId ? undefined : visible[0]);
  const personRead = useMemo(() => {
    const found = reads?.find((r) => r.track_id === inspected?.track_id || (!!inspected && r.track_ids?.includes(inspected.track_id))) ?? (reads?.length === 1 ? reads[0] : undefined);
    return found && readPerson(found, 'This person', () => undefined);
  }, [reads, inspected?.track_id]);
  const region =
    selectedObservation && getDictionaryEntry(selectedObservation.event_definition_id)?.required_region;
  const activeCropBox =
    reference &&
    selectedObservation &&
    activeSample &&
    inspected?.track_id === selectedObservation.track_id &&
    activeSample.shot_id === selectedObservation.shot_id &&
    selectedObservation.asset_id === asset.asset_id &&
    geometryTrack?.asset_id === asset.asset_id &&
    inspected.association_status !== 'crossing_unresolved' &&
    selectedObservation.analysis_run_id === geometryTrack?.analysis_run_id &&
    activeSample.timestamp_us >= selectedObservation.interval.start_us &&
    activeSample.timestamp_us < selectedObservation.interval.end_us &&
    selectedObservation.evidence_refs.some(
      (ref) =>
        ref.asset_id === asset.asset_id &&
        ref.source_hash === asset.content_hash &&
        ref.analysis_run_id === geometryTrack?.analysis_run_id &&
        ref.frame_timestamps_us.includes(activeSample.timestamp_us),
    )
      ? region === 'face'
        ? inspected.face_box
        : inspected.person_box
      : null;

  // Draw synchronized MediaPipe landmarks, skeletons, track boxes & active evidence crop
  useEffect(() => {
    const canvas = overlayCanvasRef.current;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(1, containerSize.width);
    const h = Math.max(1, containerSize.height);
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    if (!showOverlays) return;

    if (activeSample)
      paintTracking(ctx, mediaRect, visible, mirrored, showDetailedLandmarks, focusId, layers);

    // 2. Render active observation crop highlight
    if (activeCropBox && selectedObservation) {
      const cb = mapNormalizedBoxToDisplay(activeCropBox, mediaRect, mirrored);
      ctx.save();
      ctx.strokeStyle = '#83f7fa';
      ctx.lineWidth = 2;
      ctx.strokeRect(cb.left, cb.top, cb.width, cb.height);
      const tag =
        getDictionaryEntry(selectedObservation.event_definition_id)?.label ?? 'Selected observation';
      ctx.font = '600 11px "IBM Plex Mono", monospace';
      const tw = ctx.measureText(tag).width;
      const ty = Math.max(18, cb.top - 6);
      ctx.fillStyle = 'rgba(6, 78, 59, 0.88)';
      ctx.fillRect(cb.left, ty - 13, tw + 10, 17);
      ctx.fillStyle = '#a7f3d0';
      ctx.fillText(tag, cb.left + 5, ty - 1);
      ctx.restore();
    }
  }, [
    containerSize.width,
    containerSize.height,
    showOverlays,
    showDetailedLandmarks,
    layers,
    activeSample,
    selectedTrackIds,
    mediaRect,
    mirrored,
    activeCropBox,
    focusId,
    selectedObservation,
  ]);

  const stepFrame = (direction: -1 | 1) => {
    onPlayingChange(false);
    const next =
      adjacentFrameTimestamp(frameIndex, activeSample?.timestamp_us ?? currentTimeUs, direction) ??
      Math.max(0, Math.min(durationUs, currentTimeUs + direction * 100_000));
    // Explicit controls always seek; they never pass through the playback drift tolerance.
    if (videoRef.current && Math.abs(videoRef.current.currentTime - usToSeconds(next + originUs)) < 0.0000005) return;
    if (videoRef.current) videoRef.current.currentTime = usToSeconds(next + originUs);
    setSeekPending(true);
    onTimeChangeUs(next);
  };

  const replayBlocked = !asset.replayable || asset.retention_status === 'deleted_source_unavailable';

  // Top active blendshapes for optional raw inspector
  const topBlendshapes = useMemo(() => {
    if (!showRawBlendshapes || !activeSample) return [];
    const firstWithBs = inspected;
    if (!firstWithBs?.mediapipe_blendshapes) return [];
    return Object.entries(firstWithBs.mediapipe_blendshapes)
      .filter(([name]) => name !== '_neutral')
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6);
  }, [showRawBlendshapes, activeSample, inspected]);
  const auRows = useMemo(
    () =>
      (geometryTrack?.au_samples ?? geometryTrack?.samples)?.flatMap((sample) =>
        sample.persons.flatMap((person) =>
          (selectedTrackIds === null || selectedTrackIds.includes(person.track_id)) &&
          (person.licensed_facs_aus || person.au_failure_reason)
            ? [
                {
                  timestamp_us: sample.timestamp_us,
                  track_id: person.track_id,
                  scores: person.licensed_facs_aus,
                  provenance: person.licensed_facs_provenance,
                  failure: person.au_failure_reason,
                },
              ]
            : [],
        ),
      ) ?? [],
    [geometryTrack, selectedTrackIds],
  );

  const hasPerson = useMemo(() => geometryTrack?.pages?.some(p => p.people) || geometryTrack?.samples.some((s) => s.persons.length > 0), [geometryTrack]);
  const long = needsAudioReview(asset);
  const excerpt = offerExcerpt(asset.media_properties.frame_count_estimate ?? 0,durationUs);
  const audioOnly = saved?.provider_version === 'kinesis-audio' && !analysisProgress;
  const hasVision = !long && !audioOnly;
  const personButton = !replayBlocked && hasVision && !analysisProgress && (
    <Button size="sm" variant="outline" disabled={!mediaUrl || analysisBusy}
      title={onePerson ? 'Change person or track everyone' : 'Track one person'}
      aria-label={onePerson ? 'Change person' : 'Track one person'}
      onClick={() => { onPlayingChange(false); setPicking(true); }}>
      <FaceSignal size={18} />
      <span>{onePerson ? 'Change person' : 'Track one person'}</span>
    </Button>
  );
  const state = analysisProgress
    ? analysisProgress.phase === 'transcribing' ? 'Preparing coaching' : analysisProgress.phase === 'processing_audio' ? 'Checking audio' : 'Tracking in progress'
    : audioOnly ? 'Audio only' : page.failed ? 'Tracking data unavailable' : page.pending ? 'Loading tracking…'
    : !drawsTracking
      ? 'Overlay hidden'
      : !saved
        ? long
          ? 'Select an excerpt'
          : 'Manual review'
        : !hasPerson
          ? 'No person detected'
          : seekPending
            ? 'Seeking…'
            : !activeSample
              ? 'No measurement here'
              : !visible.length
                ? selectedTrackIds !== null
                  ? 'Tracks filtered'
                  : 'No person in this frame'
                : onePerson ? 'One person' : 'Tracking on';
  return (
    <section aria-label="Source media viewer" className={'studio' + (focusMode ? ' studio-focus' : '')}>
      {picking && !analysisBusy && <FacePicker key={asset.asset_id} assetId={asset.asset_id}
        changing={!!onePerson} onClose={() => setPicking(false)}
        onChoose={choice => { setPicking(false); onRunAutomatedAnalysis(false, choice); }} />}
      <div className="screen">
        {!reference && (
          <div className="recording-bar">
            <div className="source-picker">
              <RecordingPicker asset={asset} sources={sources} onSource={onSource} />
              {!isRemoved(asset) && (
                <button
                  type="button"
                  className="remove-source"
                  aria-label="Remove video"
                  title="Remove video"
                  onClick={onRemove}
                >
                  <TrashBinTrashLinear aria-hidden="true" />
                </button>
              )}
              {!replayBlocked && (
                <span className="media-size">
                  {asset.media_properties.width} × {asset.media_properties.height}
                </span>
              )}
            </div>
            <div className="recording-actions">
              {!replayBlocked && (
                <span className={'tracking-state' + (visible.length && drawsTracking ? ' lit' : '')}>
                  <i />
                  {state}
                </span>
              )}
              <Button
                size="sm"
                className="console-action"
                variant="outline"
                aria-label="Add note"
                title="Add note"
                disabled={replayBlocked || !mediaUrl || !!analysisProgress}
                onClick={() => {
                  setFocusMode(false);
                  onOpenLogObservation();
                }}
              >
                <AddCircleLinear />
                <span>Add note</span>
              </Button>
              <Button
                size="sm"
                className="console-action details-action"
                variant="outline"
                aria-label="Review details"
                title="Review details"
                onClick={openDetails}
              >
                <Tuning2Linear />
                <span>Details</span>
              </Button>
              <Button
                size="sm"
                className="console-action"
                variant={saved ? 'primary' : 'outline'}
                aria-label="View report"
                title="View coaching report"
                onClick={onReport}
              >
                <ReviewSignal />
                <span>View report</span>
              </Button>
            </div>
          </div>
        )}
        <LayerStrip
          available={hasVision && (!!measurements || !!analysisProgress)}
          layers={layers}
          change={(next) => {
            setLayers(next);
            setShowOverlays(true);
          }}
          hidden={!showOverlays}
          audio={audio}
          onAudio={measurements || analysisProgress ? () => setAudio((v) => !v) : undefined}
        >
          <Popover className="relative">
            <PopoverButton aria-label="Layers" title="Layers" className="studio-button">
              <LayersLinear />
              <span>Layers</span>
            </PopoverButton>
            <PopoverPanel
              anchor={false}
              role="region"
              aria-label="Video layers"
              className="layer-menu absolute right-0 top-full mt-3 space-y-3 w-64 p-4"
            >
              {(
                [
                  ['Tracking overlay', showOverlays, setShowOverlays],
                  ['Face detail', showDetailedLandmarks, setShowDetailedLandmarks],
                  ['Voice and movement', showReadings, setShowReadings],
                  ['Mirror video', mirrored, setMirrored],
                  ['Automatic read', autoTrack, onAutoTrack],
                ] as const
              )
                .filter(
                  ([label]) =>
                    ['Mirror video', 'Automatic read'].includes(label) ||
                    (!!(measurements || analysisProgress) &&
                      (label === 'Voice and movement' || hasVision)),
                )
                .map(([label, checked, change]) => (
                  <label className="flex items-center justify-between" key={label}>
                    {!hasVision && label === 'Voice and movement' ? 'Voice readings' : label}
                    <Switch aria-label={!hasVision && label === 'Voice and movement' ? 'Voice readings' : label} checked={checked} onChange={change} />
                  </label>
                ))}
              <p className="text-xs text-muted-foreground">
                {measurements || analysisProgress
                  ? 'Amber shows where Kinesis detected speech. Pitch and volume are compared with this recording.'
                  : long ? 'Create an audio report for this recording or track a shorter section to see movement.'
                  : 'Analyze this video to see movement and speech layers. This setting applies to future imports.'}
              </p>
            </PopoverPanel>
          </Popover>
        </LayerStrip>
        {/* Dominant media viewport */}
        <div
          ref={stageRef}
          data-testid="video-stage"
          className="image-plane relative w-full overflow-hidden select-none"
        >
          {replayBlocked ? (
            <div className="flex h-full w-full flex-col items-center justify-center gap-3 p-6 text-center text-white/85">
              <DangerTriangleLinear className="size-8 text-amber-400" aria-hidden="true" />
              <div className="space-y-1 max-w-md">
                <p className="text-sm font-semibold">
                  {asset.retention_status === 'deleted_source_unavailable'
                    ? 'Video removed from this browser'
                    : asset.origin === 'live_preview'
                      ? 'Non-replayable live preview summary'
                      : asset.hash_verified
                        ? 'Recording saved for download only'
                        : asset.origin === 'upload'
                          ? 'Original upload missing'
                          : 'Original camera recording missing'}
                </p>
                <p className="text-xs text-white/65">
                  {asset.retention_status === 'deleted_source_unavailable'
                    ? 'Notes and saved findings are available in Session review. Attach the matching original in Review details to replay it.'
                    : asset.origin === 'live_preview'
                      ? 'This live preview was not recorded. Its point notes cannot be replayed against a source file.'
                      : asset.hash_verified
                        ? asset.media_properties.decode_warnings[0]
                        : 'Attach the matching original to restore playback. The backup contains metadata only.'}
                </p>
              </div>
            </div>
          ) : mediaUrl ? (
            <>
              <video
                ref={videoRef}
                muted={muted}
                src={mediaUrl}
                playsInline
                onEnded={() => {
                  onPlayingChange(false);
                  onTimeChangeUs(durationUs);
                  setSeekPending(false);
                }}
                className="h-full w-full object-contain"
                style={{
                  transform: mirrored ? 'scaleX(-1)' : undefined,
                }}
              />
              <canvas
                ref={overlayCanvasRef}
                data-testid="geometry-overlay-canvas"
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 h-full w-full"
              />
            </>
          ) : (
            <div className="flex h-full w-full flex-col items-center justify-center gap-2 p-6 text-center text-white/75">
              <EyeClosedLinear className="size-7 text-white/50" aria-hidden="true" />
              <p className="text-sm font-medium">Opening verified video…</p>
            </div>
          )}
        </div>
        {!reference && !replayBlocked && (measurements || analysisProgress) && (hasVision || audio) && (
          <Readings
            movement={hasVision}
            audio={audio}
            seek={(us) => {
              onPlayingChange(false);
              onTimeChangeUs(us);
            }}
            open={showReadings}
            toggle={() => setShowReadings((v) => !v)}
            person={inspected}
            sample={activeSample}
            sound={sound}
            read={personRead}
            position={currentTimeUs}
            asset={asset}
            mirror={mirrored}
            processing={!!analysisProgress}
            trackName={inspected ? trackNames.get(inspected.track_id) : undefined}
          />
        )}
        <div className="transport frost">
          {!replayBlocked && (!saved || audioOnly) && !analysisProgress && (
            <div className="studio-hint">
              <div>
                <strong>
                  {audioOnly ? 'This report covers audio only' : long ? 'Track a shorter section' : checkpoint ? 'Analysis interrupted' : 'Ready to watch'}
                </strong>
                <p>
                  {long
                    ? 'Full tracking supports up to 54,000 frames and 30 minutes. Choose a starting point to track up to 30 seconds in a separate clip.'
                    : audioOnly ? 'Movement tracking is now available for this recording. Analyze it again to add video measurements.'
                    : checkpoint
                      ? 'Restart from the beginning or keep reviewing by hand.'
                      : excerpt ? 'Choose one person, analyze everyone or save up to 30 seconds from the playhead.'
                      : 'Choose one person or analyze everyone in the recording.'}
                  {!long &&
                    !practice && providerEnabled &&
                    ' Your configured facial analysis service can receive face crops if authorized.'}
                </p>
              </div>
              {long && !audioOnly && <Button size="sm" disabled={!mediaUrl || analysisBusy} onClick={() => onRunAutomatedAnalysis(false)}>Create audio report</Button>}
              {(long || excerpt) && (
                <Button size="sm" onClick={onExcerpt} disabled={!mediaUrl || (analysisBusy && !extracting)}>
                  <ScissorsLinear size={17} />
                  {extracting ? 'Cancel excerpt' : 'Track from here'}
                </Button>
              )}
              {personButton}
              {!long && (
                <Button
                  size="sm"
                  onClick={() => onRunAutomatedAnalysis(!!checkpoint)}
                  disabled={!mediaUrl || analysisBusy}
                >
                  <CpuBoltLinear size={18} />
                  {checkpoint ? 'Restart analysis' : 'Analyze video'}
                </Button>
              )}
            </div>
          )}
          {analysisProgress && (
            <AnalysisStatus
              progress={analysisProgress}
              holding={holding}
              bypass={() => setSkipHold(true)}
              stop={onCancelAutomatedAnalysis}
            />
          )}

          <SoundRail
            observations={observations}
            sound={audio ? sound : undefined}
            movement={movement}
            position={currentTimeUs}
            duration={durationUs}
            disabled={!mediaUrl || replayBlocked}
            seek={(us) => {
              onPlayingChange(false);
              onTimeChangeUs(us);
            }}
          />
          {/* Transport & analysis control bar */}

          <div className="transport-main">
            <Button
              variant="primary"
              size="sm"
              disabled={replayBlocked || !mediaUrl}
              onClick={() => {
                if (!isPlaying && currentTimeUs >= durationUs) {
                  onTimeChangeUs(0);
                }
                onPlayingChange(!isPlaying);
              }}
              aria-label={isPlaying ? 'Pause playback' : 'Play playback'}
            >
              {isPlaying ? (
                <PauseLinear className="size-4" aria-hidden="true" />
              ) : (
                <PlayLinear className="size-4" aria-hidden="true" />
              )}
            </Button>

            <Button
              variant="secondary"
              size="icon"
              disabled={replayBlocked || !mediaUrl}
              onClick={() => stepFrame(-1)}
              aria-label={frameIndex.length ? 'Previous decoded frame' : 'Back 0.1 seconds'}
              title={
                frameIndex.length ? 'Previous decoded frame' : 'Back 0.1 seconds (no decoded frame index)'
              }
            >
              <SkipPreviousLinear className="size-4" aria-hidden="true" />
            </Button>
            <Button
              variant="secondary"
              size="icon"
              disabled={replayBlocked || !mediaUrl}
              onClick={() => stepFrame(1)}
              aria-label={frameIndex.length ? 'Next decoded frame' : 'Forward 0.1 seconds'}
              title={
                frameIndex.length ? 'Next decoded frame' : 'Forward 0.1 seconds (no decoded frame index)'
              }
            >
              <SkipNextLinear className="size-4" aria-hidden="true" />
            </Button>

            <div className="volume">
              <button
                aria-label={muted || volume === 0 ? 'Unmute' : 'Mute'}
                title={muted || volume === 0 ? 'Unmute' : 'Mute'}
                disabled={!mediaUrl || replayBlocked}
                onClick={() => {
                  if (volume === 0) setVolume(1);
                  setMuted(volume === 0 ? false : !muted);
                }}
              >
                {muted || volume === 0 ? <VolumeCrossLinear /> : <VolumeLoudLinear />}
              </button>
              <input
                type="range"
                aria-label="Volume"
                min={0}
                max={1}
                step={0.01}
                value={muted ? 0 : volume}
                disabled={!mediaUrl || replayBlocked}
                onChange={(e) => {
                  setMuted(false);
                  setVolume(Number(e.target.value));
                }}
              />
            </div>
            <button
              type="button"
              onClick={() => setPlaybackRate((r) => (r === 1 ? 0.5 : r === 0.5 ? 1.5 : 1))}
              className="ml-1 cursor-pointer rounded-md glass-flat px-2.5 py-1.5 font-mono text-xs font-medium text-foreground tabular-nums hover:bg-foreground/5"
              aria-label={`${playbackRate}× playback speed. Cycle speed`}
            >
              {playbackRate}×
            </button>

            <div
              data-testid="viewer-timecode"
              className="ml-2 font-mono text-xs text-foreground tabular-nums"
            >
              <span className="font-semibold">
                {seekPending ? 'Seek target: ' : ''}
                {formatTimecodeUs(currentTimeUs)}
              </span>
              <span className="timecode-total text-muted-foreground"> / {formatTimecodeUs(durationUs)}</span>
            </div>
          </div>

          <div className="transport-actions">
            {saved && personButton}
            {checkpoint && saved && !analysisProgress && (
              <Button
                variant="secondary"
                size="sm"
                disabled={replayBlocked || !mediaUrl || analysisBusy}
                title="Restart from the beginning"
                onClick={() => onRunAutomatedAnalysis(true)}
              >
                <CpuBoltLinear className="size-4" aria-hidden="true" />
                <span>Restart analysis</span>
              </Button>
            )}
            {(saved || replayBlocked) && !audioOnly && !long && !checkpoint && !analysisProgress && (
              <Button
                variant="secondary"
                size="sm"
                disabled={replayBlocked || !mediaUrl || analysisBusy}
                aria-label={saved ? 'Run again' : 'Analyze video'}
                title={saved ? 'Run again' : 'Analyze video'}
                onClick={() => onRunAutomatedAnalysis(false)}
              >
                <CpuBoltLinear className="size-4" aria-hidden="true" />
                <span>{saved ? 'Run again' : 'Analyze video'}</span>
              </Button>
            )}
            {reference && (
              <Button
                variant="secondary"
                size="sm"
                aria-label="Mark cut"
                title="Mark a cut for the next analysis"
                onClick={onMarkShotAtCurrentTime}
                disabled={replayBlocked || !mediaUrl || analysisBusy}
              >
                <ScissorsLinear className="size-4" aria-hidden="true" />
                <span>Mark cut</span>
              </Button>
            )}
          </div>
          <button
            className="console-icon focus-control"
            title={focusMode ? 'Exit focus' : 'Focus'}
            aria-label={focusMode ? 'Exit focus' : 'Focus'}
            onClick={() => setFocusMode((v) => !v)}
            aria-pressed={focusMode}
          >
            {focusMode ? <MinimizeLinear /> : <MaximizeLinear />}
          </button>
        </div>
      </div>
      {reference && (
        <details className="sample-info">
          <Summary>Frame and tracking data</Summary>
          <p className="px-5 py-2 text-xs text-muted-foreground break-all">
            {asset.media_properties.width} × {asset.media_properties.height} ·{' '}
            {asset.media_properties.measured_fps
              ? Number(asset.media_properties.measured_fps.toFixed(3)) + ' fps'
              : 'Frame rate unknown'}{' '}
            · SHA-256 {asset.content_hash} · {measuredPtsNote}
          </p>
          {/* Overlay provenance & optional Raw Blendshape Inspector (non-FACS) */}
          {showOverlays && (
            <div className="border-t border-border bg-foreground/[0.02] px-4 py-2 space-y-2 text-xs text-muted-foreground">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5">
                  <EyeLinear className="size-3.5 shrink-0" aria-hidden="true" />
                  {geometryTrack ? (
                    activeSample ? (
                      <span>
                        Synced to local MediaPipe sample @ {formatTimecodeUs(activeSample.timestamp_us)} ·{' '}
                        {activeSample.persons.length} tracked person(s) · blur {activeSample.blur_score}
                      </span>
                    ) : (
                      <span>
                        No analyzed geometry sample at current playhead (stale overlays suppressed).
                      </span>
                    )
                  ) : (
                    <span>
                      Local analysis generates 478 face points and retains 106, plus 33 pose points and 21 per
                      hand.
                    </span>
                  )}
                </span>
                {geometryTrack && (
                  <button
                    type="button"
                    onClick={() => setShowRawBlendshapes((v) => !v)}
                    className="cursor-pointer font-medium text-foreground hover:underline"
                  >
                    {showRawBlendshapes ? 'Hide Raw Blendshapes' : 'Inspect Raw Blendshapes (Non-FACS)'}
                  </button>
                )}
              </div>

              {auRows.length > 0 && (
                <details>
                  <Summary className="cursor-pointer">
                    Action units · {auRows.length} results or failures for visible tracks
                  </Summary>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() =>
                      triggerFileDownload(
                        `au-${Date.now()}.json`,
                        JSON.stringify({
                          source_hash: asset.content_hash,
                          run: geometryTrack?.analysis_run_id,
                          results: auRows,
                        }),
                        'application/json',
                      )
                    }
                  >
                    Export visible AU results
                  </Button>
                  <pre className="whitespace-pre-wrap break-all">
                    {JSON.stringify(
                      auRows.filter((row) => row.timestamp_us === activeSample?.timestamp_us),
                      null,
                      2,
                    )}
                  </pre>
                </details>
              )}
              {showRawBlendshapes && (
                <div className="rounded-lg bg-foreground/[0.04] p-2.5 space-y-1.5">
                  <p className="text-[11px] break-all text-muted-foreground">
                    MediaPipe AR Blendshape V2 · {inspected?.track_id ?? 'No visible track'} · Uncalibrated
                    coefficients
                  </p>
                  {topBlendshapes.length === 0 ? (
                    <p className="font-mono text-[11px] text-muted-foreground">
                      No face blendshape sample available at current timestamp.
                    </p>
                  ) : (
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 font-mono text-[11px] text-foreground tabular-nums">
                      {topBlendshapes.map(([name, val]) => (
                        <div
                          key={name}
                          className="flex items-center justify-between gap-2 rounded bg-background/60 px-2 py-1"
                        >
                          <span className="truncate">{name}</span>
                          <span className="font-semibold">{val.toFixed(2)}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </details>
      )}
    </section>
  );
}
