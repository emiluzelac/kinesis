import { alignAnchors } from '../domain/timecode';
import { ComparisonSignal } from './SignalIcons';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  CheckCircleLinear,
  CpuBoltLinear,
  DangerTriangleLinear,
  InfoCircleLinear,
  LinkLinear,
  PauseLinear,
  PlayLinear,
  ScaleLinear,
  UploadLinear,
} from '@emiluzelac/icona';
import {
  OBSERVATION_DICTIONARY,
  computeSubjectPersonalBaseline,
  evaluateHistoricalComparison,
} from '../domain/evidenceRules';
import type { SourceRelationType, WorkspaceState } from '../domain/schema';
import {
  formatDurationCompactUs,
  formatTimecodeUs,
  secondsToUs,
  signedSecondsToUs,
  mapRelationshipTimeUs,
} from '../domain/timecode';
import { latestPairRelationship } from '../domain/sourceLineage';
import { loadMediaBlobFromIndexedDB } from '../services/localStore';
import { computeBlobSha256 } from '../services/mediaDecoder';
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
  Separator,
} from './ui';

const relationshipLabels: Record<SourceRelationType, string> = {
  same_event_view: 'Same event view (multi-camera)',
  excerpt: 'Excerpt of source',
  duplicate: 'Duplicate upload',
  derivative: 'Derivative or transcoded copy',
  uncertain: 'Uncertain relationship',
};

interface ComparisonWorkspaceProps {
  state: WorkspaceState;
  onAddRelationship: (payload: {
    source_asset_id: string;
    target_asset_id: string;
    relation_type: SourceRelationType;
    sync_offset_us: number | null;
    sync_drift_ppm?: number | null;
    sync_uncertainty_us: number | null;
    notes: string;
  }) => Promise<boolean>;
  onDeleteRelationship: (id: string) => void;
  onUpdateRelationshipOffset: (relationshipId: string, nextOffsetUs: number) => void;
  onInspectAsset: (assetId: string) => void;
  onRequestImportVideo: () => void;
  onReanalyzeAsset: (assetId: string) => void;
}

export function ComparisonWorkspace({
  state,
  onAddRelationship,
  onUpdateRelationshipOffset,
  onDeleteRelationship,
  onInspectAsset,
  onRequestImportVideo,
  onReanalyzeAsset,
}: ComparisonWorkspaceProps) {
  const [monitor, setMonitor] = useState<'A'|'B'|'off'>('A');
  // Native video controls may change the audible track too.
  const followVolume = (side:'A'|'B', video:HTMLVideoElement) => {
    if (video.muted || video.volume===0) setMonitor(prev=>prev===side?'off':prev);
    else setMonitor(side);
  };
  const [subjectId, setSubjectId] = useState(state.subjects[0]?.subject_id ?? '');
  const [leftAssetId, setLeftAssetId] = useState(state.assets[0]?.asset_id ?? '');
  const [rightAssetId, setRightAssetId] = useState(state.assets[1]?.asset_id ?? '');
  const [eventDefId, setEventDefId] = useState('head_nod:v1');

  // Keep selections valid as assets/subjects are added
  useEffect(() => {
    if (!subjectId && state.subjects[0]) setSubjectId(state.subjects[0].subject_id);
    if (!leftAssetId && state.assets[0]) setLeftAssetId(state.assets[0].asset_id);
    if (!rightAssetId && state.assets[1]) setRightAssetId(state.assets[1].asset_id);
  }, [state.subjects, state.assets, subjectId, leftAssetId, rightAssetId]);

  // Synchronized Dual-View Video URLs
  const [leftUrl, setLeftUrl] = useState<string | null>(null);
  const [rightUrl, setRightUrl] = useState<string | null>(null);
  const [syncPlaying, setSyncPlaying] = useState(false);
  const starting = useRef(false);
  const syncPlaybackRef = useRef(false);
  const syncGenerationRef = useRef(0);
  const [syncTimeSec, setSyncTimeSec] = useState(0);
  const leftVideoRef = useRef<HTMLVideoElement | null>(null);
  const rightVideoRef = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    let urlA: string | null = null;
    let urlB: string | null = null;
    let cancelled = false;
    syncPlaybackRef.current = false;
    syncGenerationRef.current++;
    leftVideoRef.current?.pause(); rightVideoRef.current?.pause();
    setSyncPlaying(false); setSyncTimeSec(0); setLeftUrl(null); setRightUrl(null);
    (async () => {
      const loadVerified = async (id: string): Promise<Blob | null> => {
        const asset = state.assets.find((item) => item.asset_id === id);
        if (!asset?.replayable || !asset.hash_verified || asset.retention_status !== 'retained') return null;
        const blob = await loadMediaBlobFromIndexedDB(id);
        return blob && await computeBlobSha256(blob) === asset.content_hash ? blob : null;
      };
      const [a, b] = await Promise.all([loadVerified(leftAssetId), loadVerified(rightAssetId)]);
      if (cancelled) return;
      if (a) { urlA = URL.createObjectURL(a); setLeftUrl(urlA); }
      if (b) { urlB = URL.createObjectURL(b); setRightUrl(urlB); }
    })().catch(() => { if (!cancelled) { setLeftUrl(null); setRightUrl(null); } });
    return () => {
      cancelled = true;
      if (urlA) URL.revokeObjectURL(urlA);
      if (urlB) URL.revokeObjectURL(urlB);
    };
  }, [leftAssetId, rightAssetId, state.assets]);

  // New relationship form state
  const [relSourceId, setRelSourceId] = useState(state.assets[0]?.asset_id ?? '');
  const [relTargetId, setRelTargetId] = useState(state.assets[1]?.asset_id ?? '');
  const [relType, setRelType] = useState<SourceRelationType>('same_event_view');
  const [anchors,setAnchors] = useState<string[]>(['','','','']);
  const useAnchors=anchors.some(v=>v!=='');
  useEffect(()=>setAnchors(['','','','']),[relSourceId,relTargetId]);
  const [relOffsetSec, setRelOffsetSec] = useState('');
  const [relUncertMs, setRelUncertMs] = useState('');
  const [relNotes, setRelNotes] = useState('');
  const [relError, setRelError] = useState<string | null>(null);

  useEffect(() => {
    if (!relSourceId && state.assets[0]) setRelSourceId(state.assets[0].asset_id);
    if (!relTargetId && state.assets[1]) setRelTargetId(state.assets[1].asset_id);
  }, [state.assets, relSourceId, relTargetId]);

  if (state.assets.length < 2) {
    return (
      <div className="comparison-page space-y-6">
        <div className="space-y-1">
          <h1 className="text-2xl font-bold tracking-tight text-foreground">
            Compare recordings
          </h1>
          <p className="max-w-3xl text-sm text-muted-foreground">
            Review two camera angles together or compare the same person across recordings.
          </p>
        </div>

        <section className="empty-compare glass-flat text-center space-y-4">
          <ComparisonSignal className="mx-auto size-8 text-muted-foreground" aria-hidden="true" />
          <div className="space-y-1 max-w-md mx-auto">
            <h2 className="text-base font-semibold text-foreground">
              Choose a pair of recordings
            </h2>
            <p className="text-xs text-muted-foreground">
              {state.assets.length===1?'One video is ready. Add another recording to begin.':'Choose two videos of the same conversation or person.'}
            </p>
          </div>
          <Button variant="primary" size="sm" onClick={onRequestImportVideo}>
            <UploadLinear className="size-4" aria-hidden="true" />
            <span>{state.assets.length ? 'Add another video' : 'Choose videos'}</span>
          </Button>
        </section>
      </div>
    );
  }

  const comparison = evaluateHistoricalComparison(
    state,
    subjectId,
    leftAssetId,
    rightAssetId,
    eventDefId,
  );

  const activePairRel = latestPairRelationship(state, leftAssetId, rightAssetId);
  const syncOffsetUs = activePairRel?.sync_offset_us ?? null;
  const mappedRightUs = (leftSeconds: number) => mapRelationshipTimeUs(activePairRel, leftAssetId, rightAssetId, secondsToUs(leftSeconds));
  const origin = (id: string) => (state.assets.find(a => a.asset_id === id)?.media_properties.presentation_origin_us ?? 0) / 1e6;
  const leftStart = origin(leftAssetId), rightStart = origin(rightAssetId);
  const duration = (id: string) => state.assets.find(a => a.asset_id === id)?.media_properties.duration_us ?? 0;
  const fromRight = (us: number) => mapRelationshipTimeUs(activePairRel, rightAssetId, leftAssetId, us);
  const minSliderSec = Math.max(0, fromRight(0) ?? 0) / 1_000_000;
  const maxSliderSec = Math.min(duration(leftAssetId), fromRight(duration(rightAssetId)) ?? 0) / 1_000_000;
  const alignmentKnown = maxSliderSec > minSliderSec;
  const pauseBoth = () => {
    syncPlaybackRef.current = false;
    syncGenerationRef.current++;
    setSyncPlaying(false);
    leftVideoRef.current?.pause(); rightVideoRef.current?.pause();
  };
  const handleNativePause = () => { if (syncPlaybackRef.current) pauseBoth(); };
  const seekBoth = (nextSec: number): boolean => {
    setSyncTimeSec(nextSec);
    const mapped = mappedRightUs(nextSec);
    const a = leftVideoRef.current, b = rightVideoRef.current;
    if (!a || !b || mapped === null || mapped < 0 || (Number.isFinite(b.duration) && mapped / 1_000_000 + rightStart > b.duration)) {
      pauseBoth(); return false;
    }
    if (Math.abs(a.currentTime - (nextSec + leftStart)) > 0.000001) a.currentTime = nextSec + leftStart;
    if (Math.abs(b.currentTime - (mapped / 1_000_000 + rightStart)) > 0.000001) b.currentTime = mapped / 1_000_000 + rightStart;
    return true;
  };
  const toggleSyncPlay = async () => {
    if (syncPlaybackRef.current) { pauseBoth(); return; }
    if (!alignmentKnown || !seekBoth(syncTimeSec >= maxSliderSec ? minSliderSec : Math.max(minSliderSec, syncTimeSec))) return;
    starting.current = true;
    const generation = ++syncGenerationRef.current;
    syncPlaybackRef.current = true;
    setSyncPlaying(true);
    try {
      const pair = [leftVideoRef.current!, rightVideoRef.current!];
      const deadline = performance.now() + 8000;
      while (pair.some(v => v.seeking || v.readyState < 3)) {
        if (generation !== syncGenerationRef.current) return;
        if (performance.now() >= deadline || pair.some(v => v.error)) { pauseBoth(); return; }
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      await Promise.all(pair.map(v => v.play()));
      if (generation === syncGenerationRef.current) starting.current = false;
      if (generation === syncGenerationRef.current && (leftVideoRef.current?.paused || rightVideoRef.current?.paused)) pauseBoth();
    } catch { if (generation === syncGenerationRef.current) pauseBoth(); }
  };

  const maxRate = Math.max(
    1,
    comparison.left?.rate_per_usable_min ?? 0,
    comparison.right?.rate_per_usable_min ?? 0,
  );

  const baseline = subjectId ? computeSubjectPersonalBaseline(state, subjectId) : null;

  const handleSaveRel = async (e: FormEvent) => {
    e.preventDefault();
    if (!relSourceId || !relTargetId || relSourceId === relTargetId) {
      setRelError('Select two distinct source assets.');
      return;
    }
    const offset = relOffsetSec.trim() === '' ? null : Number(relOffsetSec);
    const uncertainty = relUncertMs.trim() === '' ? null : Number(relUncertMs);
    if ((offset !== null && (!Number.isFinite(offset) || !Number.isSafeInteger(Math.round(offset * 1_000_000)))) || (uncertainty !== null && (!Number.isFinite(uncertainty) || uncertainty < 0 || !Number.isSafeInteger(Math.round(uncertainty * 1000))))) {
      setRelError('Enter a finite signed offset and a nonnegative uncertainty, or leave them unknown.'); return;
    }
    let alignment;
    try { if(useAnchors)alignment=alignAnchors(anchors,duration(relSourceId),duration(relTargetId),uncertainty); }
    catch(error){setRelError((error as Error).message);return}
    setRelError(null);
    const saved = await onAddRelationship({
      source_asset_id: relSourceId,
      target_asset_id: relTargetId,
      relation_type: relType,
      sync_offset_us: alignment?.offset ?? (offset === null ? null : signedSecondsToUs(offset)),
      sync_drift_ppm: alignment?.ppm ?? null,
      sync_uncertainty_us:
        uncertainty === null ? null : Math.round(uncertainty * 1000),
      notes: alignment ? 'Matched times in seconds (source, target) ' + anchors.join(', ') + '. ' + relNotes.trim() : relNotes.trim() || 'Recorded manually in comparison workspace.',
    });
    if (!saved) { setRelError('Relationship not saved. Your entries are still here.'); return; }
    setRelNotes('');
    setAnchors(['','','','']);
    setRelOffsetSec('');
    setRelUncertMs('');
  };

  return (
    <div className="comparison-page space-y-6">
      <div className="space-y-1">
        <h1 className="text-2xl font-bold tracking-tight text-foreground">
          Compare recordings
        </h1>
        <p className="max-w-3xl text-sm text-muted-foreground">
          Play each angle on its own, or line up the recordings to watch them together.
        </p>
      </div>

      {/* Selector Bar */}
      <section className="rounded-2xl glass-flat p-5">
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
          <Field>
            <Label htmlFor="cmp-subject">Person to compare</Label>
            <Select
              id="cmp-subject"
              value={subjectId}
              onChange={(e) => setSubjectId(e.target.value)}
            >
              {state.subjects.length === 0 ? (
                <option value="">No subjects created yet</option>
              ) : (
                state.subjects.map((s) => (
                  <option key={s.subject_id} value={s.subject_id}>
                    {s.alias}
                  </option>
                ))
              )}
            </Select>
          </Field>

          <Field>
            <Label htmlFor="cmp-left">Recording A</Label>
            <Select
              id="cmp-left"
              value={leftAssetId}
              onChange={(e) => {
                setSyncPlaying(false);
                setLeftAssetId(e.target.value);
              }}
            >
              {state.assets.map((a) => (
                <option key={a.asset_id} value={a.asset_id}>
                  {a.filename}
                </option>
              ))}
            </Select>
          </Field>

          <Field>
            <Label htmlFor="cmp-right">Recording B</Label>
            <Select
              id="cmp-right"
              value={rightAssetId}
              onChange={(e) => {
                setSyncPlaying(false);
                setRightAssetId(e.target.value);
              }}
            >
              {state.assets.map((a) => (
                <option key={a.asset_id} value={a.asset_id}>
                  {a.filename}
                </option>
              ))}
            </Select>
          </Field>

          <Field>
            <Label htmlFor="cmp-def">Movement</Label>
            <Select
              id="cmp-def"
              value={eventDefId}
              onChange={(e) => setEventDefId(e.target.value)}
            >
              {OBSERVATION_DICTIONARY.filter(
                (d) => d.event_definition_id !== 'participant_statement:v1',
              ).map((d) => (
                <option key={d.event_definition_id} value={d.event_definition_id}>
                  {d.label}
                </option>
              ))}
            </Select>
          </Field>
        </div>
      </section>

      {/* Phase 4 Synchronized Dual-View Side-by-Side Player (Always preserved even when numerical comparison is withheld!) */}
      <section className="rounded-2xl glass-flat p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-foreground">
              Side by side
            </h2>
            <p className="mt-1 text-sm text-muted-foreground tabular-nums">
              {activePairRel
                ? `${relationshipLabels[activePairRel.relation_type]} · Source to target offset ${syncOffsetUs === null ? 'unknown' : `${(syncOffsetUs / 1_000_000).toFixed(3)}s`}${
                    activePairRel.sync_uncertainty_us !== null
                      ? ` ±${Math.round(activePairRel.sync_uncertainty_us / 1000)}ms`
                      : ' (uncertainty unrecorded)'
                  }`
                : 'Add a time offset below to play both videos in sync.'}
            </p>
            <p className="text-xs text-muted-foreground">
              Browser timing is approximate. Playback stops when either video ends.
              {activePairRel && <> Drift {activePairRel.sync_drift_ppm?.toFixed(1) ?? 'unestimated'} ppm, uncertainty {activePairRel?.sync_uncertainty_us === null || !activePairRel ? 'unknown' : `${activePairRel.sync_uncertainty_us / 1000} ms`}.</>}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div role="group" aria-label="Comparison audio" className="compare-audio">
              <span>Audio</span>
              {(['A','B','off'] as const).map(side=>
                <button key={side} type="button" aria-pressed={monitor===side}
                  aria-label={side==='off'?'Mute both':'Listen to recording '+side}
                  onClick={()=>{
                    const v=side==='A'?leftVideoRef.current:side==='B'?rightVideoRef.current:null;
                    if (v && !v.volume) v.volume=1;
                    setMonitor(side);
                  }}>{side==='off'?'Mute':side}</button>
              )}
            </div>
            {activePairRel && syncOffsetUs !== null && (
              <>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() =>
                    onUpdateRelationshipOffset(activePairRel.relationship_id, syncOffsetUs - 100_000)
                  }
                >
                  -100ms
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() =>
                    onUpdateRelationshipOffset(activePairRel.relationship_id, syncOffsetUs + 100_000)
                  }
                >
                  +100ms
                </Button>
              </>
            )}
            <Button
              variant="primary"
              size="sm"
              disabled={!leftUrl || !rightUrl || !alignmentKnown}
              onClick={toggleSyncPlay}
            >
              {syncPlaying ? (
                <PauseLinear className="size-4" aria-hidden="true" />
              ) : (
                <PlayLinear className="size-4" aria-hidden="true" />
              )}
              <span>{syncPlaying ? 'Pause both' : 'Play together'}</span>
            </Button>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="space-y-1.5">
            <p className="text-xs font-medium text-muted-foreground truncate">
              Recording A · {comparison.left?.filename ?? leftAssetId}
            </p>
            <div className="aspect-video overflow-hidden rounded-xl bg-[#121118]">
              {leftUrl ? (
                <video
                  ref={leftVideoRef}
                  src={leftUrl}
                  muted={monitor!=='A'}
                  onVolumeChange={e=>followVolume('A',e.currentTarget)}
                  controls
                  playsInline
                  onTimeUpdate={(e) => {
                    const leftTime = Math.max(0, e.currentTarget.currentTime - leftStart);
                    setSyncTimeSec(leftTime);
                    const expected = mappedRightUs(leftTime);
                    const other = rightVideoRef.current;
                    if (syncPlaying && other && expected !== null) {
                      if (leftTime >= maxSliderSec || expected < 0 || (Number.isFinite(other.duration) && (expected / 1_000_000 + rightStart) > other.duration)) pauseBoth();
                      else if (Math.abs(other.currentTime - (expected / 1_000_000 + rightStart)) > 0.15) other.currentTime = (expected / 1_000_000 + rightStart);
                    }
                  }}
                  onEnded={pauseBoth}
                  onWaiting={e => { if (syncPlaybackRef.current && !starting.current && !e.currentTarget.seeking && e.currentTarget.readyState < 3) pauseBoth(); }}
                  onPause={handleNativePause}
                  className="h-full w-full object-contain"
                />
              ) : (
                <div className="flex h-full items-center justify-center text-xs text-white/60">
                  Source A unavailable or awaiting source-hash verification
                </div>
              )}
            </div>
          </div>

          <div className="space-y-1.5">
            <p className="text-xs font-medium text-muted-foreground truncate">
              Recording B · {comparison.right?.filename ?? rightAssetId}
            </p>
            <div className="aspect-video overflow-hidden rounded-xl bg-[#121118]">
              {rightUrl ? (
                <video
                  ref={rightVideoRef}
                  src={rightUrl}
                  onEnded={pauseBoth}
                  onWaiting={e => { if (syncPlaybackRef.current && !starting.current && !e.currentTarget.seeking && e.currentTarget.readyState < 3) pauseBoth(); }}
                  onPause={handleNativePause}
                  muted={monitor!=='B'}
                  onVolumeChange={e=>followVolume('B',e.currentTarget)}
                  controls
                  playsInline
                  className="h-full w-full object-contain"
                />
              ) : (
                <div className="flex h-full items-center justify-center text-xs text-white/60">
                  Source B unavailable or awaiting source-hash verification
                </div>
              )}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-3">
          <span className="shrink-0 whitespace-nowrap text-xs font-medium text-muted-foreground tabular-nums">
            {formatTimecodeUs(secondsToUs(syncTimeSec))}
          </span>
          <input
            type="range"
            aria-label="Synchronized dual-view scrubber"
            disabled={!alignmentKnown || !leftUrl || !rightUrl}
            min={minSliderSec}
            max={Math.max(minSliderSec, maxSliderSec)}
            step="any"
            value={Math.max(minSliderSec, Math.min(maxSliderSec, syncTimeSec))}
            onChange={e => { pauseBoth(); seekBoth(Number(e.target.value)); }}
            className="min-w-0 flex-1 accent-primary cursor-pointer"
          />
        </div>
      </section>

      {/* Comparability Verdict */}
      <section
        data-testid="comparison-verdict"
        className="rounded-2xl glass-flat p-6 space-y-5"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            {comparison.comparable ? (
              <CheckCircleLinear className="size-5 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
            ) : (
              <DangerTriangleLinear className="size-5 text-amber-600 dark:text-amber-400" aria-hidden="true" />
            )}
            <div>
              <h2 className="text-base font-semibold text-foreground">
                {comparison.comparable
                  ? 'Movement counts can be compared'
                  : 'Movement counts cannot be compared yet'}
              </h2>
              <p className="text-xs text-muted-foreground">
                {comparison.comparable
                  ? 'The recordings come from separate events, use compatible measurement rules and have comparable recording conditions. Both have usable tracking time. Interpret these results as research estimates.'
                  : 'You can still watch the videos together. Check the requirements below before comparing counts.'}
              </p>
            </div>
          </div>

          {comparison.deduplication_notice && (
            <span className="text-xs font-medium text-amber-700 dark:text-amber-300">
              {comparison.deduplication_notice}
            </span>
          )}
        </div>

        <details className="compare-reasons">
          <Summary>{comparison.comparable?'Measurements and limitations':'Requirements and missing information'}</Summary>
        {!comparison.comparable && comparison.disqualifying_reasons.length > 0 && (
          <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 space-y-2 text-sm">
            <p className="font-semibold text-foreground">What to check</p>
            <ul className="list-disc pl-5 space-y-1 text-xs text-foreground/90">
              {comparison.disqualifying_reasons.map((r, idx) => (
                <li key={idx}>{r}</li>
              ))}
            </ul>
            {comparison.incompatible_versions && (
              <div className="flex flex-wrap gap-2 pt-1">
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => onReanalyzeAsset(leftAssetId)}
                >
                  <CpuBoltLinear className="size-3.5" aria-hidden="true" />
                  <span>Analyze recording A</span>
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => onReanalyzeAsset(rightAssetId)}
                >
                  <CpuBoltLinear className="size-3.5" aria-hidden="true" />
                  <span>Analyze recording B</span>
                </Button>
              </div>
            )}
          </div>
        )}

        {comparison.left && comparison.right && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            {[
              { label: 'Recording A', side: comparison.left },
              { label: 'Recording B', side: comparison.right },
            ].map(({ label, side }) => {
              const usablePct =
                side.total_subject_us > 0
                  ? Math.round((side.usable_region_us / side.total_subject_us) * 1000) / 10
                  : 0;
              return (
                <div key={label} className="space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-xs font-medium text-muted-foreground">
                        {label} · {side.event_title}
                      </p>
                      <h3 className="truncate text-sm font-semibold text-foreground">{side.filename}</h3>
                      <p className="text-[11px] text-muted-foreground">
                        Conditions: {side.segment_condition_summary}
                      </p>
                    </div>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => onInspectAsset(side.asset_id)}
                    >
                      Open in Viewer
                    </Button>
                  </div>

                  <dl className="grid grid-cols-2 gap-3 text-xs">
                    <div>
                      <dt className="text-muted-foreground">Flagged intervals</dt>
                      <dd className="font-mono text-lg font-semibold text-foreground tabular-nums">
                        {side.detected_count}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-muted-foreground">Rows per Usable Subject-Min</dt>
                      <dd className="font-mono text-lg font-semibold text-foreground tabular-nums">
                        {comparison.comparable && side.rate_per_usable_min !== null
                          ? `${side.rate_per_usable_min.toFixed(2)} / min`
                          : 'Withheld'}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-muted-foreground">Usable Denominator</dt>
                      <dd className="font-mono text-foreground tabular-nums">
                        {formatDurationCompactUs(side.usable_region_us)} /{' '}
                        {formatDurationCompactUs(side.total_subject_us)} subject-time ({usablePct}%)
                      </dd>
                    </div>
                    <div>
                      <dt className="text-muted-foreground">Run Version</dt>
                      <dd className="font-mono text-foreground truncate">{side.provider_version}</dd>
                    </div>
                  </dl>

                  {comparison.comparable && side.rate_per_usable_min !== null && (
                    <div className="h-2.5 w-full overflow-hidden rounded-full bg-foreground/10">
                      <div
                        className="h-full bg-primary transition-all"
                        style={{
                          width: `${Math.min(100, (side.rate_per_usable_min / maxRate) * 100)}%`,
                        }}
                      />
                    </div>
                  )}

                  <p className="mt-1 text-sm text-muted-foreground tabular-nums">
                    Human references: {side.human_reference_count} (separate) · Confirmed subset: {side.confirmed_detection_count}<br />
                    Excluded intervals: {side.unobservable_count} unobservable · {side.indeterminate_count} indeterminate
                  </p>
                </div>
              );
            })}
          </div>
        )}

        <div className="flex items-start gap-2 rounded-xl bg-foreground/[0.03] p-3 text-xs text-muted-foreground">
          <InfoCircleLinear className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <div className="space-y-1">
            {comparison.comparability_caveats.map((c, i) => (
              <p key={i}>{c}</p>
            ))}
          </div>
        </div>
      </details>
      </section>

      {/* Phase 4 Descriptive Personal Movement Baseline */}
      {baseline && baseline.distinct_recordings > 0 && (
        <section className="space-y-3">
          <div className="space-y-0.5">
            <h2 className="text-base font-semibold text-foreground">
              Movement across {baseline.distinct_recordings} recording group
              {baseline.distinct_recordings === 1 ? '' : 's'}
            </h2>
            <p className="text-xs text-muted-foreground">
              These counts describe this person in comparable recordings. They cannot tell you how this person usually feels or whether they are being truthful. Kinesis excluded {baseline.excluded_duplicate_or_nonreplayable} duplicate or unavailable recordings.
            </p>
          </div>
          <DataList aria-label="Eligible recordings by event" columns="1.4fr 0.7fr 0.8fr 1fr 1fr">
            <DataListHeader>
              <DataListColumn>Movement</DataListColumn>
              <DataListColumn align="right">Recordings</DataListColumn>
              <DataListColumn align="right">Flagged intervals</DataListColumn>
              <DataListColumn align="right">Usable time</DataListColumn>
              <DataListColumn align="right">Range per subject minute</DataListColumn>
            </DataListHeader>
            {baseline.rows.map((row) => (
              <DataListRow key={row.event_definition_id}>
                <DataListCell className="font-medium text-foreground">{row.label}</DataListCell>
                <DataListCell align="right" className="font-mono text-xs tabular-nums">
                  {row.eligible_recordings}
                </DataListCell>
                <DataListCell align="right" className="font-mono text-xs tabular-nums">
                  {row.total_detected}
                </DataListCell>
                <DataListCell align="right" className="font-mono text-xs tabular-nums">
                  {formatDurationCompactUs(row.total_usable_us)}
                </DataListCell>
                <DataListCell align="right" className="font-mono text-xs tabular-nums">
                  {row.mean_rate_per_usable_min !== null
                    ? `${row.mean_rate_per_usable_min.toFixed(2)} / min (${row.min_rate_per_usable_min?.toFixed(1)}–${row.max_rate_per_usable_min?.toFixed(1)})`
                    : row.withheld_reason ?? 'Insufficient usable time'}
                </DataListCell>
              </DataListRow>
            ))}
          </DataList>
        </section>
      )}

      <Separator />

      {/* Source Relationships & Synchronization Lineage */}
      <section className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 space-y-3">
          <div className="flex items-center gap-2">
            <LinkLinear className="size-4 text-muted-foreground" aria-hidden="true" />
            <h2 className="text-base font-semibold text-foreground">
              Linked recordings ({state.relationships.length})
            </h2>
          </div>

          {state.relationships.length === 0 ? (
            <div className="text-sm text-muted-foreground">
              Link recordings of the same event to avoid counting a movement twice.
            </div>
          ) : (
            <DataList aria-label="Source relationships" columns="1.4fr 1.4fr 0.9fr 1fr auto">
              <DataListHeader>
                <DataListColumn>Primary recording</DataListColumn>
                <DataListColumn>Related recording</DataListColumn>
                <DataListColumn>Relationship</DataListColumn>
                <DataListColumn align="right">Time offset and uncertainty</DataListColumn>
                <DataListColumn>Action</DataListColumn>
              </DataListHeader>
              {state.relationships.map((rel) => {
                const src = state.assets.find((a) => a.asset_id === rel.source_asset_id);
                const tgt = state.assets.find((a) => a.asset_id === rel.target_asset_id);
                return (
                  <DataListRow key={rel.relationship_id}>
                    <DataListCell className="truncate font-medium text-foreground">
                      {src?.filename ?? rel.source_asset_id}
                    </DataListCell>
                    <DataListCell className="truncate text-foreground">
                      {tgt?.filename ?? rel.target_asset_id}
                    </DataListCell>
                    <DataListCell className="text-xs text-muted-foreground">
                      {relationshipLabels[rel.relation_type]}
                    </DataListCell>
                    <DataListCell align="right" className="font-mono text-xs text-foreground tabular-nums">
                      {rel.sync_offset_us !== null ? `${(rel.sync_offset_us / 1_000_000).toFixed(2)}s` : 'Unaligned'}
                      {rel.sync_uncertainty_us !== null
                        ? ` ±${Math.round(rel.sync_uncertainty_us / 1000)}ms`
                        : ''}
                    </DataListCell>
                    <DataListCell>
                      <Button size="sm" variant="outline"
                        aria-label={`Unlink ${src?.filename} and ${tgt?.filename}`}
                        onClick={() => { pauseBoth(); onDeleteRelationship(rel.relationship_id); }}>
                        Unlink
                      </Button>
                    </DataListCell>
                  </DataListRow>
                );
              })}
            </DataList>
          )}
        </div>

        <form onSubmit={handleSaveRel} className="rounded-2xl glass-flat p-5 space-y-3">
          <div className="flex items-center gap-2">
            <ScaleLinear className="size-4 text-muted-foreground" aria-hidden="true" />
            <h3 className="text-sm font-semibold text-foreground">Link two recordings</h3>
          </div>
          <p className="text-xs text-muted-foreground">
            Link multi-camera views, excerpts, or duplicates so comparisons never double-count one event.
          </p>

          <Field>
            <Label htmlFor="rel-src">Source A</Label>
            <Select id="rel-src" value={relSourceId} onChange={(e) => setRelSourceId(e.target.value)}>
              {state.assets.map((a) => (
                <option key={a.asset_id} value={a.asset_id}>{a.filename}</option>
              ))}
            </Select>
          </Field>

          <Field>
            <Label htmlFor="rel-tgt">Source B</Label>
            <Select id="rel-tgt" value={relTargetId} onChange={(e) => setRelTargetId(e.target.value)}>
              {state.assets.map((a) => (
                <option key={a.asset_id} value={a.asset_id}>{a.filename}</option>
              ))}
            </Select>
          </Field>

          <Field>
            <Label htmlFor="rel-type">Relationship</Label>
            <Select
              id="rel-type"
              value={relType}
              onChange={(e) => setRelType(e.target.value as SourceRelationType)}
            >
              {Object.entries(relationshipLabels).map(([value, label]) => (
                <option key={value} value={value}>{label}</option>
              ))}
            </Select>
          </Field>

          <div className="grid grid-cols-2 gap-2">
            <Field>
              <Label htmlFor="rel-offset">Offset (s, optional)</Label>
              <Input
                id="rel-offset" disabled={useAnchors}
                type="number"
                step="0.1"
                value={relOffsetSec}
                onChange={(e) => setRelOffsetSec(e.target.value)}
                placeholder="Unknown"
                className="font-mono tabular-nums"
              />
            </Field>
            <Field>
              <Label htmlFor="rel-uncert">Uncertainty (±ms)</Label>
              <Input
                id="rel-uncert"
                type="number"
                step="1"
                value={relUncertMs}
                onChange={(e) => setRelUncertMs(e.target.value)}
                placeholder="e.g. 33"
                className="font-mono tabular-nums"
              />
            </Field>
          </div>

          <div className="coach">
            <details>
              <Summary>Estimate drift with two matching moments</Summary>
              <p>Find a clear event near each end. Enter the same two events on both clocks, in seconds. These replace the offset above. Include uncertainty.</p>
              <div className="coach-grid">{['Source start','Target start','Source end','Target end'].map((label,i)=>
                <Field key={i}><Label>{label} (s)</Label><Input type="number" min={0} step="any" value={anchors[i]} onChange={e=>setAnchors(anchors.map((v,index)=>index===i?e.target.value:v))}/></Field>)}</div>
              {useAnchors&&<Button type="button" variant="outline" size="sm" onClick={()=>setAnchors(['','','',''])}>Clear matching times</Button>}
            </details>
          </div>
          <Field>
            <Label htmlFor="rel-notes">Notes</Label>
            <Input
              id="rel-notes"
              value={relNotes}
              onChange={(e) => setRelNotes(e.target.value)}
              placeholder="Basis for synchronization or lineage"
            />
          </Field>

          {relError && <p role="alert" className="text-xs text-destructive">{relError}</p>}

          <Button type="submit" variant="primary" size="sm" className="w-full">
            Save link
          </Button>
        </form>
      </section>
    </div>
  );
}
