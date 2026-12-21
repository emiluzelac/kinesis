import { MAX_LIVE_OVERLAY_STALE_MS, videoStamp } from '../services/trackingPolicy';
import { LivePractice } from './LivePractice';
import type { LiveMark } from '../domain/practiceLive';
import { emptySheet, type Sheet } from '../domain/practice';
import { LayerStrip } from './Console';
import { paintTracking, initialLayers } from './trackingInk';
import { triggerFileDownload } from '../services/exporter';
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { useConfirmation } from './Notifications';
import {
  CpuBoltLinear,
  DangerTriangleLinear,
  FlagLinear,
  RecordCircleLinear,
  StopLinear,
  VideocameraLinear,
} from '@emiluzelac/icona';
import {
  CutAwareMultiPersonTracker,
  associateAnatomyToPersons,
} from '../domain/multiPersonTracker';
import type { FrameGeometrySample, ReasonCode, TrackedPersonFrame } from '../domain/schema';
import { computeFramePixelStats } from '../domain/signalProcessing';
import { formatTimecodeUs } from '../domain/timecode';
import { disposeMediaPipeWorkers, runMediaPipeOnSource } from '../services/mediapipeEngine';
import { computeContainedMediaRect } from '../services/mediaDecoder';
import { acquireMediaForSession, finishRecording, SessionLifecycle, stopMediaTracks, type SessionToken } from '../services/sessionLifecycle';
import { Summary, Button, Field, Label, Select, Switch } from './ui';

export type LiveCaptureMode = 'recorded_default' | 'unrecorded_preview';

export interface ProvisionalLiveMarker {
  marker_id: string;
  event_definition_id: string;
  start_us: number;
  end_us: number;
  note: string;
  source: 'manual_live' | 'automated_provisional';
  track_id: string | null;
  shot_id: string;
  frame_timestamps_us: number[];
  quality_flags: ReasonCode[];
  timestamp_provenance: 'live_media_time' | 'unverified';
}

export interface CompletedLiveSession {
  capture_session_id: string;
  shot_id: string;
  mode: LiveCaptureMode;
  blob: Blob | null;
  duration_us: number;
  started_wall_iso: string;
  stopped_wall_iso: string;
  measured_fps: number | null;
  nominal_fps: number | null;
  width: number;
  height: number;
  decoded_frames: number | null;
  presented_frames: number;
  model_failures: number;
  unavailable_frames: number;
  media_time_origin_us: number | null;
  recording_time_offset_us: null;
  analyzed_fps: number | null;
  dropped_frames: number;
  skipped_inference_frames: number;
  p50_lag_ms: number | null;
  markers: ProvisionalLiveMarker[];
  liveSamples: FrameGeometrySample[];
  practice?: {sheet:Sheet;marks:LiveMark[]};
  runAuthoritativeAfterSave: boolean;
}

interface LiveCaptureDialogProps {
  autoAnalyze?: boolean;
  sheet?: Sheet;
  mediaIssue?: string;
  open: boolean;
  onClose: (saved?: boolean) => void;
  leaveGuard?: RefObject<(() => boolean | Promise<boolean>) | null>;
  onCompleteSession: (session: CompletedLiveSession) => boolean | Promise<boolean>;
}


export function LiveCaptureDialog({ mediaIssue, sheet, autoAnalyze = true,
  open,
  onClose,
  leaveGuard,
  onCompleteSession,
}: LiveCaptureDialogProps) {
  const [coach, enableCoach] = useState(!!sheet);
  const [stereo, setStereo] = useState(false);
  const pauses = useRef<LiveMark[]>([]);
  const [layers,setLayers]=useState(initialLayers);
  const layersRef=useRef(initialLayers);
  const [micLevel,setMicLevel]=useState<number|null>(null);
  const [mode, setMode] = useState<LiveCaptureMode>('recorded_default');
  const [enableLiveAnalysis, setEnableLiveAnalysis] = useState(false);
  const [autoReanalyzeAfterStop, setAutoReanalyzeAfterStop] = useState(autoAnalyze);
  const [status, setStatus] = useState<'idle' | 'starting' | 'active' | 'stopping' | 'save_failed'>('idle');
  const [error, setError] = useState<string | null>(null);
  const [elapsedUs, setElapsedUs] = useState(0);
  const [measuredFps, setMeasuredFps] = useState<number | null>(null);
  const [analyzedFps, setAnalyzedFps] = useState<number | null>(null);
  const [inferenceLagMs, setInferenceLagMs] = useState<number | null>(null);
  const [overlayStaleSuppressed, setOverlayStaleSuppressed] = useState(false);
  const [droppedFrames, setDroppedFrames] = useState(0);
  const [skippedInferenceFrames, setSkippedInferenceFrames] = useState(0);
  const [trackedCount, setTrackedCount] = useState(0);
  const [markers, setMarkers] = useState<ProvisionalLiveMarker[]>([]);
  const [markerType, setMarkerType] = useState('head_nod:v1');
  const [markerTrackId, setMarkerTrackId] = useState('unresolved');
  const [visibleTracks, setVisibleTracks] = useState<TrackedPersonFrame[]>([]);
  const [nominalFps, setNominalFps] = useState<number | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const overlayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const recorderStopRequestedRef = useRef(false);
  const chunksRef = useRef<Blob[]>([]);
  const monotonicStartRef = useRef<number>(0);
  const wallStartIsoRef = useRef<string>('');
  const timerRef = useRef<number | null>(null);
  const animationRef = useRef<number | null>(null);
  const trackingEpoch = useRef(0);
  const lifecycleRef = useRef(new SessionLifecycle());
  const sessionRef = useRef<SessionToken | null>(null);
  const captureSessionIdRef = useRef('');
  const liveShotIdRef = useRef('');
  const markersRef = useRef<ProvisionalLiveMarker[]>([]);
  const captureSizeRef = useRef({ width: 0, height: 0 });
  const nominalFpsRef = useRef<number | null>(null);
  const measuredFpsRef = useRef<number | null>(null);
  const droppedFramesRef = useRef(0);
  const modelFailuresRef = useRef(0);
  const unavailableFramesRef = useRef(0);
  const frameCallbackRef = useRef<number | null>(null);
  const frameCallbackVideoRef = useRef<HTMLVideoElement | null>(null);
  const frameInfoRef = useRef<{ at_us: number; mediaTime: number; seenAt: number; firstMediaTime: number; count: number } | null>(null);
  const mediaTimeOriginRef = useRef(0);
  const lastAnalyzedTimeRef = useRef<number | null>(null);
  const pendingSessionRef = useRef<CompletedLiveSession | null>(null);

  // Bounded live analysis queue refs (single in-flight slot; never queues unbounded frames)
  const inferenceBusyRef = useRef(false);
  const inferenceActiveRef = useRef(false);
  const liveTrackerRef = useRef<CutAwareMultiPersonTracker | null>(null);
  const liveSamplesRef = useRef<FrameGeometrySample[]>([]);
  const latenciesRef = useRef<number[]>([]);
  const lastOverlayTimestampMsRef = useRef<number>(0);
  const lastPersonsRef = useRef<TrackedPersonFrame[]>([]);
  const skippedInferenceRef = useRef(0);
  const analyzedCountRef = useRef(0);

  const stopInferenceTimer = () => {
    inferenceActiveRef.current = false;
    trackingEpoch.current++;
    if (animationRef.current !== null) {
      cancelAnimationFrame(animationRef.current);
      animationRef.current = null;
    }
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (frameCallbackRef.current !== null) {
      frameCallbackVideoRef.current?.cancelVideoFrameCallback?.(frameCallbackRef.current);
      frameCallbackRef.current = null;
    }
    frameCallbackVideoRef.current = null;
  };

  const releaseTracks = (cancelSession = true) => {
    if (cancelSession) lifecycleRef.current.cancel();
    stopInferenceTimer();
    disposeMediaPipeWorkers();
    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      try { recorderRef.current.stop(); } catch { /* still release every device */ }
    }
    recorderRef.current = null;
    stopMediaTracks(streamRef.current);
    streamRef.current = null;
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    const canvas = overlayCanvasRef.current;
    if (canvas) {
      canvas.getContext('2d')?.clearRect(0, 0, canvas.width, canvas.height);
    }
  };

  useEffect(() => {
    if (!open) {
      releaseTracks();
      setStatus('idle');
      setElapsedUs(0);
      setMarkers([]);
      markersRef.current = [];
      setError(null);
      setAnalyzedFps(null);
      setInferenceLagMs(null);
      setTrackedCount(0);
      setOverlayStaleSuppressed(false);
      setVisibleTracks([]);
      setMarkerTrackId('unresolved');
    }
    return () => {
      releaseTracks();
    };
  }, [open]);

  useEffect(()=>{
    const stream=streamRef.current;
    if(status!=='active' || !stream?.getAudioTracks().length || typeof AudioContext==='undefined') return;
    let audio:AudioContext|undefined;
    let timer:number|undefined;
    try {
      const context=new AudioContext();
      audio=context;
      const analyzer=context.createAnalyser();
      analyzer.fftSize=2048;
      const input=context.createMediaStreamSource(stream);
      input.connect(analyzer);
      const pcm=new Float32Array(analyzer.fftSize);
      void context.resume().catch(()=>undefined);
      timer=window.setInterval(()=>{
        if(context.state!=='running') return;
        analyzer.getFloatTimeDomainData(pcm);
        const power=pcm.reduce((sum,v)=>sum+v*v,0)/pcm.length;
        setMicLevel(Math.min(100,Math.max(0,Math.round(100+100/60*10*Math.log10(power+1e-9)))));
      },100);
    } catch { /* A meter is optional. Recording still owns the stream. */ }
    return ()=>{clearInterval(timer);void audio?.close().catch(()=>undefined);setMicLevel(null);};
  },[status]);

  const drawLiveOverlay = (persons: TrackedPersonFrame[], stale: boolean) => {
    const canvas = overlayCanvasRef.current;
    const video = videoRef.current;
    if (!canvas || !video) return;
    const w = video.clientWidth || 640;
    const h = video.clientHeight || 360;
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, w, h);

    // Strictly suppress stale overlays rather than painting old detections over new frames!
    if (stale) return;

    const rect = computeContainedMediaRect(w, h, video.videoWidth, video.videoHeight);

    paintTracking(ctx,rect,persons,false,true,undefined,layersRef.current);
  };

  const appendMarker = (marker: ProvisionalLiveMarker) => {
    markersRef.current = [...markersRef.current, marker];
    setMarkers(markersRef.current);
  };

  const handleStart = async () => {
    if (!open || status !== 'idle') return;
    const token = lifecycleRef.current.begin();
    sessionRef.current = token;
    const captureId = `live-${crypto.randomUUID()}`;
    const shotId = `shot-${captureId}-1`;
    captureSessionIdRef.current = captureId;
    liveShotIdRef.current = shotId;
    setError(null);
    pauses.current = [];
    setStatus('starting');
    chunksRef.current = [];
    liveSamplesRef.current = [];
    latenciesRef.current = [];
    skippedInferenceRef.current = 0;
    analyzedCountRef.current = 0;
    lastPersonsRef.current = [];
    frameInfoRef.current = null;
    lastAnalyzedTimeRef.current = null;
    measuredFpsRef.current = null;
    modelFailuresRef.current = 0;
    unavailableFramesRef.current = 0;
    droppedFramesRef.current = 0;
    inferenceBusyRef.current = false;
    pendingSessionRef.current = null;
    recorderStopRequestedRef.current = false;
    markersRef.current = [];
    setMarkers([]);
    setVisibleTracks([]);
    setMarkerTrackId('unresolved');
    setDroppedFrames(0);
    setSkippedInferenceFrames(0);
    setInferenceLagMs(null);
    setOverlayStaleSuppressed(false);
    lastOverlayTimestampMsRef.current = 0;

    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error('Browser camera capture API (getUserMedia) is unavailable in this context.');
      }

      const stream = await acquireMediaForSession(() => navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: mode === 'recorded_default' && coach && stereo
          ? {channelCount: {ideal: 2}, echoCancellation: false, noiseSuppression: false, autoGainControl: false}
          : mode === 'recorded_default',
      }), token.signal);
      if (!lifecycleRef.current.isCurrent(token)) { stopMediaTracks(stream); return; }
      streamRef.current = stream;

      const videoTrack = stream.getVideoTracks()[0];
      const settings = videoTrack?.getSettings?.();
      nominalFpsRef.current = settings?.frameRate && Number.isFinite(settings.frameRate) ? settings.frameRate : null;
      setNominalFps(nominalFpsRef.current);
      setMeasuredFps(null);

      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }
      if (!lifecycleRef.current.isCurrent(token)) { stopMediaTracks(stream); return; }

      monotonicStartRef.current = performance.now();
      wallStartIsoRef.current = new Date().toISOString();
      mediaTimeOriginRef.current = videoRef.current?.currentTime ?? 0;
      captureSizeRef.current = { width: videoRef.current?.videoWidth || settings?.width || 0, height: videoRef.current?.videoHeight || settings?.height || 0 };
      liveTrackerRef.current = new CutAwareMultiPersonTracker(captureId);
      inferenceActiveRef.current = enableLiveAnalysis;
      const failCapture = (message: string) => {
        if (!lifecycleRef.current.isCurrent(token)) return;
        releaseTracks();
        setStatus('idle');
        setError(message);
      };
      for (const track of stream.getTracks()) track.addEventListener('ended', () => failCapture('The camera or microphone disconnected. Capture was released; no completed recording was saved.'), { once: true });

      if (mode === 'recorded_default') {
        if (typeof MediaRecorder === 'undefined') {
          throw new Error('MediaRecorder is unavailable; cannot record replayable evidence stream.');
        }
        const preferredMime = MediaRecorder.isTypeSupported('video/webm;codecs=vp9')
          ? 'video/webm;codecs=vp9'
          : MediaRecorder.isTypeSupported('video/webm')
            ? 'video/webm'
            : '';
        const recorder = new MediaRecorder(
          stream,
          preferredMime ? { mimeType: preferredMime } : undefined,
        );
        recorder.ondataavailable = (ev) => {
          if (lifecycleRef.current.isCurrent(token) && ev.data && ev.data.size > 0) {
            chunksRef.current.push(ev.data);
          }
        };
        recorder.onerror = () => failCapture('The browser recorder failed. Camera and microphone were released; no completed recording was saved.');
        recorder.onstop = () => {
          if (!recorderStopRequestedRef.current) failCapture('The browser recorder stopped unexpectedly. Devices were released; no completed recording was saved.');
        };
        recorder.start(500);
        recorderRef.current = recorder;
      }

      // Small scratch canvas for live pixel luminance/blur stats
      const statCanvas = document.createElement('canvas');
      statCanvas.width = 160;
      statCanvas.height = 90;
      const statCtx = statCanvas.getContext('2d', { willReadFrequently: true });
      if (!statCtx) throw new Error('The browser cannot prepare the live frame canvas.');

      const lastProvisionalYawTriggerUs = new Map<string, number>();

      // Reuse a bounded copy. Statistics and inference refer to the same displayed frame.
      const work = document.createElement('canvas');
      const view = work.getContext('2d', { alpha: false });
      if (!view) throw new Error('Camera frame processing is unavailable.');
      let previousGraphMs = -1;
      let retainedPeople = 0;
      const analyzeFrame = async () => {
        if (!lifecycleRef.current.isCurrent(token)) return;
        const nowPerf = performance.now();
        const dtMs = nowPerf - monotonicStartRef.current;
        const vid = videoRef.current;
        const epoch = trackingEpoch.current;
        if (!inferenceActiveRef.current) return;
        if (!vid || vid.readyState < 2) { unavailableFramesRef.current += 1; return; }
        const frameInfo = frameInfoRef.current;
        const currentUs = frameInfo?.at_us ?? Math.max(0, Math.round((vid.currentTime - mediaTimeOriginRef.current) * 1_000_000));
        if (currentUs === lastAnalyzedTimeRef.current) return;
        lastAnalyzedTimeRef.current = currentUs;
        const timing = mode === 'unrecorded_preview' && frameInfo ? 'live_media_time' as const : 'unverified' as const;

        // Bounded queue: drop new frame cleanly if worker/inference slot is busy
        if (inferenceBusyRef.current) {
          skippedInferenceRef.current += 1;
          setSkippedInferenceFrames(skippedInferenceRef.current);
          return;
        }

        inferenceBusyRef.current = true;
        try {
          const frameStartPerf = performance.now();
          const scale = Math.min(1, 640 / Math.max(1, vid.videoWidth, vid.videoHeight));
          const w = Math.max(1, Math.round(vid.videoWidth * scale)), h = Math.max(1, Math.round(vid.videoHeight * scale));
          if (work.width !== w || work.height !== h) { work.width = w; work.height = h; }
          view.drawImage(vid, 0, 0, w, h);
          statCtx.drawImage(work, 0, 0, 160, 90);
          const stats = computeFramePixelStats(statCtx.getImageData(0, 0, 160, 90).data, 160, 90);

          previousGraphMs = videoStamp(currentUs, previousGraphMs);
          const detection = await runMediaPipeOnSource(work, 'VIDEO', previousGraphMs, { signal: token.signal });
          if (!lifecycleRef.current.isCurrent(token) || !inferenceActiveRef.current || epoch !== trackingEpoch.current) return;
          const lagMs = Math.round((performance.now() - frameStartPerf) * 10) / 10;
          latenciesRef.current.push(lagMs);
          analyzedCountRef.current += 1;

          const candidates = associateAnatomyToPersons({
            faces: detection.faces,
            poses: detection.poses,
            hands: detection.hands,
          });
          const persons = liveTrackerRef.current!.update(
            currentUs,
            shotId,
            candidates,
            stats.blur_score,
            stats.mean_luminance,
          );

          lastPersonsRef.current = persons;
          lastOverlayTimestampMsRef.current = frameInfo?.seenAt ?? frameStartPerf;
          setTrackedCount(persons.length);

          setInferenceLagMs(lagMs);
          setAnalyzedFps(
            dtMs > 400 ? Math.round((analyzedCountRef.current / (dtMs / 1000)) * 10) / 10 : null,
          );

          const isStale = performance.now() - lastOverlayTimestampMsRef.current > MAX_LIVE_OVERLAY_STALE_MS;
          setVisibleTracks(isStale ? [] : persons);
          setOverlayStaleSuppressed(isStale);
          drawLiveOverlay(persons, isStale);

          // Camera notes are provisional. Store compact snapshots at most every
          // 150 ms while drawing each fresh result, including the full mesh.
          if (liveSamplesRef.current.length < 12000 && retainedPeople + persons.length <= 12000 &&
              currentUs - (liveSamplesRef.current.at(-1)?.timestamp_us ?? -150000) >= 150000) {
            retainedPeople += persons.length;
            liveSamplesRef.current.push({
              timestamp_us: currentUs,
              shot_id: shotId,
              blur_score: stats.blur_score,
              mean_luminance: stats.mean_luminance,
              cut_delta: 0,
              persons: persons.map(({face_mesh: _display, ...person}) => person),
              sample_status: 'processed',
              timestamp_provenance: timing,
            });
          }

          // A point note describes this observed orientation, never a temporal turn.
          for (const person of persons) {
            const blocked = person.quality_flags.some((flag) => ['face_not_detected', 'face_occluded', 'face_too_small', 'motion_blur', 'unsupported_camera_angle', 'crossing_unresolved', 'low_illumination'].includes(flag));
            if (isStale || blocked || person.association_status === 'crossing_unresolved' || !person.head_pose_deg || Math.abs(person.head_pose_deg.yaw) < 20) continue;
            if (currentUs - (lastProvisionalYawTriggerUs.get(person.track_id) ?? -2_000_001) <= 2_000_000) continue;
            lastProvisionalYawTriggerUs.set(person.track_id, currentUs);
            const dir = person.head_pose_deg.yaw < 0 ? 'toward image-left' : 'toward image-right';
            appendMarker({
                marker_id: `${captureId}-auto-${markersRef.current.length + 1}`,
                event_definition_id: 'head_turn:v1',
                start_us: currentUs,
                end_us: currentUs,
                note: `Provisional orientation sample: head yaw ${person.head_pose_deg.yaw} degrees ${dir}. A single sample does not establish a turn or its duration.`,
                source: 'automated_provisional',
                track_id: person.track_id,
                shot_id: shotId,
                frame_timestamps_us: frameInfo ? [currentUs] : [],
                quality_flags: [...person.quality_flags, 'uncalibrated_raw_output', ...(timing === 'unverified' ? ['timing_uncertain' as const] : [])],
                timestamp_provenance: timing,
            });
          }
        } catch (err) {
          if (!lifecycleRef.current.isCurrent(token) || !inferenceActiveRef.current || epoch !== trackingEpoch.current) return;
          modelFailuresRef.current += 1;
          if (liveSamplesRef.current.length < 12000) liveSamplesRef.current.push({ timestamp_us: currentUs, shot_id: shotId, blur_score: 0, mean_luminance: 0, cut_delta: 0, persons: [], sample_status: 'model_failure', timestamp_provenance: timing, failure_reason: err instanceof Error ? err.message : 'Live inference failed.' });
        } finally {
          if (lifecycleRef.current.isCurrent(token)) inferenceBusyRef.current = false;
        }
      };
      const preview = videoRef.current;
      if (preview?.requestVideoFrameCallback) {
        frameCallbackVideoRef.current = preview;
        const onFrame = (_now: number, metadata: VideoFrameCallbackMetadata) => {
          if (!lifecycleRef.current.isCurrent(token)) return;
          const previous = frameInfoRef.current;
          const atUs = Math.max(0, Math.round((metadata.mediaTime - mediaTimeOriginRef.current) * 1_000_000));
          const firstMediaTime = previous?.firstMediaTime ?? metadata.mediaTime;
          const count = (previous?.count ?? 0) + 1;
          frameInfoRef.current = { at_us: atUs, mediaTime: metadata.mediaTime, seenAt: performance.now(), firstMediaTime, count };
          const elapsed = metadata.mediaTime - firstMediaTime;
          measuredFpsRef.current = elapsed > 0 ? Math.round(((count - 1) / elapsed) * 10) / 10 : null;
          void analyzeFrame();
          frameCallbackRef.current = preview.requestVideoFrameCallback(onFrame);
        };
        frameCallbackRef.current = preview.requestVideoFrameCallback(onFrame);
      } else {
        const onPaint = () => {
          if (!lifecycleRef.current.isCurrent(token)) return;
          void analyzeFrame();
          animationRef.current = requestAnimationFrame(onPaint);
        };
        animationRef.current = requestAnimationFrame(onPaint);
      }

      // Expire a stale overlay even if the camera stops producing frames.
      timerRef.current = window.setInterval(() => {
        if (!lifecycleRef.current.isCurrent(token)) return;
        setMeasuredFps(measuredFpsRef.current);
        const nowPerf = performance.now();
        const dtMs = nowPerf - monotonicStartRef.current;
        const wallElapsedUs = Math.max(0, Math.round(dtMs * 1000));
        setElapsedUs(wallElapsedUs);

        const vid = videoRef.current;
        const q = vid?.getVideoPlaybackQuality?.();
        if (q) {
          droppedFramesRef.current = q.droppedVideoFrames ?? 0;
          setDroppedFrames(droppedFramesRef.current);
        }

        // Check overlay staleness every tick
        const overlayAgeMs = nowPerf - lastOverlayTimestampMsRef.current;
        if (lastOverlayTimestampMsRef.current > 0 && overlayAgeMs > MAX_LIVE_OVERLAY_STALE_MS) {
          lastOverlayTimestampMsRef.current = 0;
          setOverlayStaleSuppressed(true);
          setVisibleTracks([]);
          drawLiveOverlay([], true);
        }

      }, 100);

      setStatus('active');
    } catch (err) {
      if (!lifecycleRef.current.isCurrent(token)) return;
      releaseTracks();
      setStatus('idle');
      setError(
        err instanceof Error
          ? err.message
          : 'Camera permission was denied or no capture device was found.',
      );
    }
  };

  const handleAddProvisionalMarker = () => {
    const token = sessionRef.current;
    if (!token || !lifecycleRef.current.isCurrent(token) || status !== 'active') return;
    const frame = frameInfoRef.current;
    const recent = Boolean(frame && performance.now() - frame.seenAt <= MAX_LIVE_OVERLAY_STALE_MS);
    const nowUs = recent ? frame!.at_us : Math.max(0, Math.round((performance.now() - monotonicStartRef.current) * 1000));
    const associationRecent = recent && lastOverlayTimestampMsRef.current > 0 && performance.now() - lastOverlayTimestampMsRef.current <= MAX_LIVE_OVERLAY_STALE_MS;
    const person = associationRecent ? lastPersonsRef.current.find((p) => p.track_id === markerTrackId && p.association_status !== 'crossing_unresolved') : null;
    const timing = recent && mode === 'unrecorded_preview' ? 'live_media_time' as const : 'unverified' as const;
    appendMarker({
        marker_id: `${captureSessionIdRef.current}-manual-${markersRef.current.length + 1}`,
        event_definition_id: markerType,
        start_us: nowUs,
        end_us: nowUs,
        note: 'Manual live point note. Its person, source timing, and any event interval require review before it can become a duration observation.',
        source: 'manual_live',
        track_id: person?.track_id ?? null,
        shot_id: liveShotIdRef.current,
        frame_timestamps_us: recent ? [frame!.at_us] : [],
        quality_flags: [...(person?.quality_flags ?? []), ...(timing === 'unverified' ? ['timing_uncertain' as const] : []), ...(markerTrackId !== 'unresolved' && !associationRecent ? ['stale_live_overlay_suppressed' as const] : [])],
        timestamp_provenance: timing,
    });
  };

  const handleStopAndSave = async () => {
    const token = sessionRef.current;
    if (!token || !lifecycleRef.current.isCurrent(token) || !['active', 'save_failed'].includes(status)) return;
    setStatus('stopping');
    setError(null);
    stopInferenceTimer();
    try {
      if (!pendingSessionRef.current) {
        const finalDurationUs = Math.max(1, Math.round((performance.now() - monotonicStartRef.current) * 1000), markersRef.current.reduce((end, m) => Math.max(end, m.end_us), 0), liveSamplesRef.current.reduce((end, sample) => Math.max(end, sample.timestamp_us), 0));
        const stoppedWallIso = new Date().toISOString();
        let recordedBlob: Blob | null = null;
        const recorder = recorderRef.current;
        if (mode === 'recorded_default' && !recorder) throw new Error('The recording is unavailable and cannot be saved as replayable evidence.');
        recorderStopRequestedRef.current = true;
        const finalized = recorder ? finishRecording(recorder, chunksRef.current, token.signal) : Promise.resolve(null);
        // Stop the device immediately, even if the browser delays its final data event.
        releaseTracks(false);
        recordedBlob = await finalized;
        if (!lifecycleRef.current.isCurrent(token)) return;
        const sortedLat = [...latenciesRef.current].sort((a, b) => a - b);
        pendingSessionRef.current = {
          practice: coach ? {sheet: sheet ?? emptySheet, marks: pauses.current} : undefined,
          capture_session_id: captureSessionIdRef.current,
          shot_id: liveShotIdRef.current,
          mode,
          blob: recordedBlob,
          duration_us: finalDurationUs,
          started_wall_iso: wallStartIsoRef.current || stoppedWallIso,
          stopped_wall_iso: stoppedWallIso,
          measured_fps: measuredFpsRef.current,
          nominal_fps: nominalFpsRef.current,
          width: captureSizeRef.current.width,
          height: captureSizeRef.current.height,
          decoded_frames: null,
          presented_frames: frameInfoRef.current?.count ?? 0,
          model_failures: modelFailuresRef.current,
          unavailable_frames: unavailableFramesRef.current,
          media_time_origin_us: frameInfoRef.current ? Math.round(mediaTimeOriginRef.current * 1_000_000) : null,
          recording_time_offset_us: null,
          analyzed_fps: finalDurationUs > 0 ? Math.round((analyzedCountRef.current / (finalDurationUs / 1_000_000)) * 10) / 10 : null,
          dropped_frames: droppedFramesRef.current,
          skipped_inference_frames: skippedInferenceRef.current,
          p50_lag_ms: sortedLat.length ? sortedLat[Math.floor(sortedLat.length * 0.5)] : null,
          markers: [...markersRef.current],
          liveSamples: [...liveSamplesRef.current],
          runAuthoritativeAfterSave: mode === 'recorded_default' && autoReanalyzeAfterStop,
        };
      }
      const saved = await onCompleteSession(pendingSessionRef.current);
      if (!lifecycleRef.current.isCurrent(token)) return;
      if (!saved) {
        setStatus('save_failed');
        setError('The session could not be saved. Your camera and microphone are off. You can retry without recording again.');
        return;
      }
      pendingSessionRef.current = null;
      chunksRef.current = [];
      releaseTracks();
      setStatus('idle');
      onClose(true);
    } catch (err) {
      if (!lifecycleRef.current.isCurrent(token)) return;
      releaseTracks(false);
      setStatus(pendingSessionRef.current ? 'save_failed' : 'idle');
      setError(err instanceof Error ? err.message : 'Could not finalize and save this session.');
    }
  };

  // Finalize through the normal recovery path before long captures exhaust local memory.
  useEffect(() => {
    if (status !== 'active') return;
    const timer = window.setInterval(() => {
      if (performance.now() - monotonicStartRef.current >= 300_000 ||
          chunksRef.current.reduce((total, chunk) => total + chunk.size, 0) >= 256 * 1024 * 1024) {
        void handleStopAndSave();
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [status, mode, autoReanalyzeAfterStop]);

  const { confirmAction, confirmation } = useConfirmation();
  const discard = () => {
    releaseTracks();
    pendingSessionRef.current = null;
    chunksRef.current = [];
    setStatus('idle');
    return true;
  };
  const canLeave = () => {
    if (status === 'stopping') return false;
    if (!pendingSessionRef.current && (status !== 'active' || (mode !== 'recorded_default' && !markers.length))) return discard();
    return confirmAction({
      title: 'Discard this session?',
      message: 'The unsaved recording and point notes will be lost. Your camera and microphone will turn off.',
      action: 'Discard session',
      cancel: 'Keep session',
    }).then((confirmed) => confirmed && discard());
  };
  useLayoutEffect(() => {
    if (!leaveGuard) return;
    leaveGuard.current = canLeave;
    return () => { leaveGuard.current = null; };
  });
  const handleCancel = async () => { if (await canLeave()) onClose(); };

  if (!open) return null;
  return (
    <section className={'camera-console' + (status === 'active' ? ' capturing' : '')}>
        {confirmation}
        <div className="space-y-1">
          <h1>Live camera</h1>
          <p className="text-xs text-muted-foreground">
            {mode==='recorded_default' ? 'Recording stops at five minutes or 256 MiB. Your camera and microphone turn off when you stop.' : 'Preview the camera on this device. Tracking is optional and the microphone stays off.'}
          </p>
        </div>

        {/* Mode selector (locked while active) */}
        <div className="camera-modes grid grid-cols-1 sm:grid-cols-2 gap-3">
          <button
            type="button"
            disabled={status !== 'idle'}
            aria-pressed={mode==='recorded_default'} onClick={() => setMode('recorded_default')}
            className={`cursor-pointer rounded-xl p-3 text-left transition glass-flat ${
              mode === 'recorded_default' ? 'inset-ring-2 inset-ring-primary' : 'opacity-75 hover:opacity-100'
            }`}
          >
            <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
              <RecordCircleLinear className="size-4" aria-hidden="true" />
              <span>Record video and audio</span>
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              Save a local copy and review the conversation after recording.
            </p>
          </button>

          <button
            type="button"
            disabled={status !== 'idle'}
            aria-pressed={mode==='unrecorded_preview'} onClick={() => setMode('unrecorded_preview')}
            className={`cursor-pointer rounded-xl p-3 text-left transition glass-flat ${
              mode === 'unrecorded_preview' ? 'inset-ring-2 inset-ring-primary' : 'opacity-75 hover:opacity-100'
            }`}
          >
            <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
              <VideocameraLinear className="size-4" aria-hidden="true" />
              <span>Preview only</span>
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              No recording or microphone. You can save a summary without replay.
            </p>
          </button>
        </div>

        {/* Phase 3 Live Analysis Switches */}
        <div className="camera-settings flex flex-wrap items-center justify-between gap-3 rounded-xl bg-foreground/[0.04] px-3.5 py-2.5 text-xs">
          <label className="flex items-center gap-2 text-foreground cursor-pointer">
            <CpuBoltLinear className="size-4 text-muted-foreground" aria-hidden="true" />
            <span>Track movement live</span>
            <Switch
              checked={enableLiveAnalysis}
              onChange={(v) => {
                setEnableLiveAnalysis(v);
                if (!v) {
                  trackingEpoch.current++;
                  disposeMediaPipeWorkers();
                  drawLiveOverlay([], true);
                  lastOverlayTimestampMsRef.current = 0;
                  lastPersonsRef.current = [];
                  setTrackedCount(0);
                  setVisibleTracks([]);
                  setOverlayStaleSuppressed(false);
                }
                inferenceActiveRef.current = v && status === 'active';
              }}
              disabled={status === 'starting' || status === 'stopping'}
              aria-label="Track movement live"
            />
          </label>
          {mode === 'recorded_default' && (
            <label className="flex items-center gap-2 text-muted-foreground cursor-pointer">
              <span>Prepare report after recording</span>
              <Switch
                checked={autoReanalyzeAfterStop}
                onChange={setAutoReanalyzeAfterStop}
                disabled={status === 'stopping'}
                aria-label="Analyze after recording"
              />
            </label>
          )}
          {status === 'idle' && (
            <label className="flex items-center gap-2 text-foreground cursor-pointer">
              <span>Show live pause timer</span>
              <Switch aria-label="Pause coach" checked={coach} onChange={enableCoach} />
            </label>
          )}
        </div>
        {status === 'idle' && coach && mode === 'recorded_default' && (
          <div className="coach coach-line coach-setup">
            <label className="coach-check">
              <input type="checkbox" checked={stereo} onChange={e=>setStereo(e.target.checked)} />
              I have two isolated inputs on a stereo device and permission to use them.
            </label>
          </div>
        )}
        {/* Camera viewport with live canvas overlay */}
        <div className="camera-preview relative w-full overflow-hidden rounded-xl">
          <video
            ref={videoRef}
            muted
            playsInline
            className="h-full w-full object-contain"
          />
          <canvas
            ref={overlayCanvasRef}
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 h-full w-full"
          />
          {status==='active' && enableLiveAnalysis && <LayerStrip layers={layers} change={next=>{layersRef.current=next;setLayers(next);drawLiveOverlay([],true)}}/>}
          {status === 'idle' && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 p-6 text-center text-white/75">
              <VideocameraLinear className="size-8 text-white/50" aria-hidden="true" />
              <p className="text-sm font-medium">Camera is off</p>
              <p className="text-xs text-white/55 max-w-sm">
                {mode==='recorded_default'?'Start a session to allow camera and microphone access.':'Start a preview to allow camera access.'}
              </p>
            </div>
          )}
          {status==='active' && mode==='recorded_default' && micLevel!==null &&
            <div className="mic-readout absolute bottom-3 left-3 frost flex items-center gap-3 rounded-xl text-white px-3 py-2 text-xs">
              Microphone
              <meter aria-label="Microphone level" className="w-24" min={0} max={100} value={micLevel}/>
            </div>}
          {status === 'active' && (
            <div className="camera-clock frost absolute top-3 left-3 flex flex-wrap items-center gap-2 px-3 py-2 text-xs text-white tabular-nums">
              <span
                className={`size-2 rounded-full ${
                  mode === 'recorded_default' ? 'bg-red-500' : 'bg-amber-400'
                }`}
                aria-hidden="true"
              />
              <span>
                {mode === 'recorded_default' ? 'Recording' : 'Preview only'} ·{' '}
                {formatTimecodeUs(elapsedUs)}
              </span>
              {overlayStaleSuppressed && (
                <span className="text-amber-300">· Tracking is catching up</span>
              )}
            </div>
          )}
        </div>

        {status === 'active' && coach && <LivePractice stream={streamRef.current} sheet={sheet ?? emptySheet}
          stereo={stereo && mode === 'recorded_default'} onMark={m=>pauses.current.push({...m,at:Math.round((m.at-monotonicStartRef.current)*1000)})}/>}
        {/* Live capture coverage & provisional markers */}
        {status === 'active' && (
          <div className="camera-notes space-y-3 rounded-xl bg-foreground/[0.04] p-3">
            {enableLiveAnalysis && <details><Summary className="cursor-pointer text-xs text-muted-foreground">Tracking details</Summary>
            <div className="mt-2 grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs text-muted-foreground font-mono tabular-nums">
              <span>Preview: {measuredFps ? `${measuredFps} fps observed` : nominalFps ? `${nominalFps} fps setting` : 'Unknown rate'}</span>
              <span>Analysis: {analyzedFps ? `${analyzedFps} fps` : '—'}</span>
              <span>Lag: {inferenceLagMs !== null ? `${inferenceLagMs} ms` : '—'}</span>
              <span>Tracks: {trackedCount} · Skipped: {skippedInferenceFrames + droppedFrames}</span>
            </div></details>}

            <p className="text-muted-foreground">Markers use approximate times. Check each one against the recording when available.</p>
            <div className="flex flex-wrap items-end gap-2">
              <Field className="flex-1 min-w-44">
                <Label htmlFor="live-marker-type">Movement ({markers.length} marked)</Label>
                <Select
                  id="live-marker-type"
                  value={markerType}
                  onChange={(e) => setMarkerType(e.target.value)}
                >
                  <option value="head_nod:v1">Nod</option>
                  <option value="head_turn:v1">Head turn</option>
                  <option value="hand_raising:v1">Raised hand</option>
                  <option value="mouth_opening:v1">Mouth opening</option>
                </Select>
              </Field>
              {enableLiveAnalysis && <Field className="flex-1 min-w-44">
                <Label htmlFor="live-marker-track">Who is this about?</Label>
                <Select id="live-marker-track" value={markerTrackId} onChange={(event) => setMarkerTrackId(event.target.value)}>
                  <option value="unresolved">Person unresolved</option>
                  {visibleTracks.map((person) => (
                    <option key={person.track_id} value={person.track_id} disabled={person.association_status === 'crossing_unresolved'}>
                      {person.track_id.split('-').at(-1)?.toUpperCase() ?? person.track_id}{person.association_status === 'crossing_unresolved' ? ' (crossing unresolved)' : ''}
                    </option>
                  ))}
                </Select>
              </Field>}
              <Button variant="secondary" size="default" onClick={handleAddProvisionalMarker}>
                <FlagLinear className="size-4" aria-hidden="true" />
                <span>Mark moment</span>
              </Button>
            </div>
          </div>
        )}

        {mediaIssue && <p role="alert" className="text-xs text-destructive">{mediaIssue} You can still use unrecorded preview.</p>}
        {error && (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-xs text-foreground"
          >
            <DangerTriangleLinear className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden="true" />
            <span>{error}</span>
          </div>
        )}

        <div className="camera-actions flex flex-wrap items-center justify-between gap-3 pt-1">
          <Button variant="ghost" disabled={status === 'stopping'} onClick={handleCancel}>
            Close camera
          </Button>
          <div className="flex flex-wrap items-center gap-2">
            {status === 'save_failed' && pendingSessionRef.current?.blob && (
              <Button variant="outline" onClick={() => {
                const blob = pendingSessionRef.current?.blob;
                if (blob) triggerFileDownload(`recording-${Date.now()}.${blob.type.includes('mp4') ? 'mp4' : 'webm'}`, blob);
              }}>Download original</Button>
            )}
            {status === 'idle' && (
              <Button variant="primary" disabled={!!mediaIssue && mode === 'recorded_default'} onClick={handleStart}>
                <RecordCircleLinear className="size-4" aria-hidden="true" />
                <span>
                  {mode === 'recorded_default' ? 'Start recording' : 'Start preview'}
                </span>
              </Button>
            )}
            {status === 'active' && (
              <Button variant="destructive" onClick={handleStopAndSave}>
                <StopLinear className="size-4" aria-hidden="true" />
                <span>Stop and save</span>
              </Button>
            )}
            {status === 'save_failed' && (
              <Button variant="primary" onClick={handleStopAndSave}>Retry save</Button>
            )}
          </div>
        </div>
    </section>
  );
}
