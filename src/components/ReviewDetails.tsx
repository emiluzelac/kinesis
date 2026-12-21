import { useEffect, type ReactNode } from 'react';
import {
  AddCircleLinear,
  ArrowLeftLinear,
  CalendarMarkLinear,
  CheckCircleLinear,
  DownloadLinear,
  LinkLinear,
  UploadLinear,
  VideoFramePlayHorizontalLinear,
} from '@emiluzelac/icona';
import type { Asset, Observation, Shot, Track, WorkspaceState } from '../domain/schema';
import { getDictionaryEntry } from '../domain/evidenceRules';
import { formatTimecodeUs } from '../domain/timecode';
import type { Page } from '../routes';
import { ReviewSignal, TrackingSignal } from './SignalIcons';
import { SynchronizedTimeline } from './SynchronizedTimeline';
import { Button, Checkbox, Select } from './ui';
import { PageLink } from './Navigation';

type Navigate = (page: Page, assetId?: string, runId?: string) => void;

export function ReviewNav({
  current,
  canReturn = true,
  navigate,
  assetId,
  runId,
}: {
  canReturn?: boolean;
  current: 'reports' | 'details';
  navigate: Navigate;
  assetId?: string;
  runId?: string;
}) {
  return (
    <nav className="review-nav" aria-label="Session review pages">
      <PageLink page="reports" navigate={navigate} aria-current={current === 'reports' ? 'page' : undefined}>
        <ReviewSignal size={18} /> Overview
      </PageLink>
      <PageLink
        page="details"
        navigate={() => navigate('details', assetId, runId)}
        aria-current={current === 'details' ? 'page' : undefined}
      >
        <TrackingSignal size={18} /> Review details
      </PageLink>
      {assetId && canReturn && (
        <PageLink
          aria-label="Back to recording"
          title="Back to recording"
          page="workspace"
          navigate={() => navigate('workspace', assetId, runId)}
        >
          <ArrowLeftLinear size={16} /> Back to recording
        </PageLink>
      )}
    </nav>
  );
}

export function EmptyReview({ onImport, navigate }: { onImport: () => void; navigate: Navigate }) {
  return (
    <div className="details-page">
      <h1>Review details</h1>
      <ReviewNav navigate={navigate} current="details" />
      <section className="no-session frost">
        <TrackingSignal />
        <h2>Choose a recording to review</h2>
        <p>Import a video to inspect observations, check coverage, and add notes.</p>
        <Button onClick={onImport}>
          <UploadLinear size={18} /> Choose a video
        </Button>
      </section>
    </div>
  );
}

interface Props {
  workspace: WorkspaceState;
  asset: Asset;
  tracks: Track[];
  shots: Shot[];
  observations: Observation[];
  runId?: string | null;
  selectedId?: string;
  currentTimeUs: number;
  filter: string[] | null;
  setFilter: (ids: string[] | null) => void;
  selectAsset: (id: string) => void;
  selectRun: (id: string) => void;
  onInspect: (obs: Observation) => void;
  seek: (time: number) => void;
  editEvent: () => void;
  linkTrack: (track: Track) => void;
  eventTitle: string | null;
  onAddNote: () => void;
  canAnnotate: boolean;
  onAttach: () => void;
  onEraseRecords: () => void;
  onDeleteLiveNote: (id: string) => void;
  onDownload: () => void;
  onCopy: () => void;
  copyProgress: number | null;
  saveStatus: 'loading' | 'saving' | 'saved' | 'error';
  navigate: Navigate;
  referenceOpen: boolean;
  toggleReference: () => void;
  viewer: ReactNode;
  inspector: ReactNode;
}

export function ReviewDetails({
  workspace,
  asset,
  tracks,
  shots,
  observations,
  runId,
  selectedId,
  currentTimeUs,
  filter,
  setFilter,
  selectAsset,
  selectRun,
  onInspect,
  seek,
  editEvent,
  linkTrack,
  eventTitle,
  onAddNote,
  canAnnotate,
  onAttach,
  onEraseRecords,
  onDeleteLiveNote,
  onDownload,
  onCopy,
  copyProgress,
  saveStatus,
  navigate,
  referenceOpen,
  toggleReference,
  viewer,
  inspector,
}: Props) {
  const removed = asset.retention_status === 'deleted_source_unavailable';
  const runs = workspace.analysis_runs.filter((r) => r.asset_id === asset.asset_id);
  const run = runs.find((r) => r.analysis_run_id === runId);
  const visible = tracks.filter((t) => !filter || filter.includes(t.track_id));
  useEffect(() => {
    if (selectedId && !referenceOpen && window.matchMedia('(max-width: 980px)').matches) {
      document.getElementById('review-inspector')?.scrollIntoView({ block: 'start' });
    }
  }, [selectedId, referenceOpen]);
  const inspect = (obs: Observation) => {
    onInspect(obs);
    requestAnimationFrame(() => {
      const panel = document.getElementById('review-inspector');
      panel?.focus({ preventScroll: true });
      if (
        panel &&
        (panel.getBoundingClientRect().top < 65 || panel.getBoundingClientRect().top > innerHeight * 0.6)
      )
        panel.scrollIntoView({ block: 'start' });
    });
  };
  return (
    <div className="details-page">
      <header className="review-lead">
        <div>
          <h1>Review details</h1>
          <p>
            {removed
              ? 'Review the saved records or attach a matching video.'
              : 'Check each observation against the recording and save your decision.'}
          </p>
        </div>
        <div className="file-actions">
          {!removed && (
            <>
              <Button variant="outline" onClick={onAddNote} disabled={!canAnnotate}>
                <AddCircleLinear size={18} /> Add note
              </Button>
              <Button aria-expanded={referenceOpen} onClick={toggleReference}>
                <VideoFramePlayHorizontalLinear size={19} /> {referenceOpen ? 'Hide player' : 'Show player'}
              </Button>
            </>
          )}
        </div>
      </header>
      <ReviewNav navigate={navigate} current="details" assetId={asset.asset_id} canReturn={!removed} />
      {removed && (
        <p role="note">
          This video was removed from this browser. You can still review saved observations and notes. Attach
          the matching original for playback, then analyze again to restore the overlays.
        </p>
      )}
      <div className="source-tools">
        <label>
          Recording
          <Select value={asset.asset_id} onChange={(e) => selectAsset(e.target.value)}>
            {workspace.assets.map((item) => (
              <option key={item.asset_id} value={item.asset_id}>
                {item.filename}
                {item.retention_status === 'deleted_source_unavailable'
                  ? ' · Removed'
                  : !item.replayable
                    ? ' · No replay'
                    : ''}
              </option>
            ))}
          </Select>
        </label>
        <label>
          Analysis run
          <Select value={runId ?? ''} onChange={(e) => selectRun(e.target.value)}>
            {!runs.length && <option value="">No analysis yet</option>}
            {runs.map((r) => (
              <option key={r.analysis_run_id} value={r.analysis_run_id}>
                {r.analysis_run_id === asset.current_analysis_run_id ? 'Current · ' : ''}
                {r.completion_state === 'manual_coding'
                  ? 'Manual'
                  : r.completion_state.replaceAll('_', ' ')}{' '}
                ·{' '}
                {new Date(r.started_at_iso).toLocaleString('en-US', {
                  month: 'short',
                  day: 'numeric',
                  hour: 'numeric',
                  minute: '2-digit',
                })}
              </option>
            ))}
          </Select>
        </label>
        <Button size="sm" variant="outline" onClick={editEvent} title={eventTitle ?? undefined}>
          <CalendarMarkLinear size={18} /> {eventTitle ? 'Edit event' : 'Assign event'}
        </Button>
        {asset.hash_verified && asset.retention_status === 'retained' ? (
          <Button size="sm" variant="outline" onClick={onDownload}>
            <DownloadLinear size={18} />
            Download original
          </Button>
        ) : (
          asset.origin !== 'live_preview' && (
            <Button size="sm" variant="outline" onClick={onAttach}>
              <UploadLinear size={18} />
              Attach matching original
            </Button>
          )
        )}
        {removed && (
          <Button size="sm" variant="destructive" onClick={onEraseRecords}>Delete saved records</Button>
        )}
      </div>
      {asset.download_only &&
        asset.hash_verified &&
        asset.retention_status === 'retained' &&
        asset.media_properties.decode_warnings.some((w) =>
          w.includes('Camera timing needs a review copy') || w.includes('Unsupported video presentation origin'),
        ) && (
          <section className="camera-copy frost">
            <div>
              <h2>Make a copy for playback</h2>
              <p>
                The camera started recording before the first video frame. A separate WebM copy will start at
                that frame and omit any earlier audio. The original file and its notes stay here.
              </p>
            </div>
            <Button onClick={onCopy} size="sm">
              {copyProgress === null ? 'Create review copy' : 'Cancel copy · ' + copyProgress + '%'}
            </Button>
          </section>
        )}
      {run?.legacy_timing && (
        <p role="note">
          Timing and coverage in this archived run are unverified. Analyze the matching original again for
          current measurements.
        </p>
      )}
      <div className="review-grid" data-player={referenceOpen && !removed}>
        <div className="review-queue">
          <section className="review-records frost">
            <div className="review-section-title">
              <h2>
                Tracks <span>{tracks.length}</span>
              </h2>
              {filter && (
                <Button variant="ghost" size="sm" onClick={() => setFilter(null)}>
                  Show all
                </Button>
              )}
            </div>
            {!tracks.length && <p>No tracks in this run. Add a note to create a manual track.</p>}
            {tracks.map((track) => {
              const linked = workspace.subject_links.find(
                (l) => l.track_id === track.track_id && l.status === 'active',
              );
              const subject = workspace.subjects.find((s) => s.subject_id === linked?.subject_id);
              return (
                <div className="track-row" key={track.track_id}>
                  <label>
                    <Checkbox
                      aria-label={'Show ' + track.local_label}
                      checked={visible.includes(track)}
                      onChange={(checked) => {
                        const ids = visible.map((t) => t.track_id);
                        const next = checked
                          ? [...ids, track.track_id]
                          : ids.filter((id) => id !== track.track_id);
                        setFilter(next.length === tracks.length ? null : next);
                      }}
                    />
                    <i style={{ backgroundColor: track.color_hex }} />
                    <span>
                      {track.local_label}
                      <small>
                        {subject ? subject.alias + ' · Revision ' + linked?.revision : 'Unlinked'} ·{' '}
                        {track.association_status.replaceAll('_', ' ')}
                      </small>
                    </span>
                  </label>
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-label={'Edit subject link for ' + track.local_label}
                    onClick={() => linkTrack(track)}
                  >
                    <LinkLinear size={16} />
                    {subject ? 'Re-link' : 'Link'}
                  </Button>
                </div>
              );
            })}
          </section>
          {!!asset.live_markers?.length && (
            <section className="review-records frost" aria-label="Provisional live point notes">
              <h2>
                Live point notes <span>{asset.live_markers.length}</span>
              </h2>
              <p>
                These are single points, excluded from event counts. Unverified camera times cannot support
                exact replay.
              </p>
              {asset.live_markers.map((marker) => (
                <p key={marker.marker_id}>
                  {formatTimecodeUs(marker.at_us)} ·{' '}
                  {getDictionaryEntry(marker.event_definition_id)?.label ?? marker.event_definition_id} ·{' '}
                  {marker.quality_flags.join(', ')} · {marker.track_id ?? 'Unassigned person'} ·{' '}
                  {marker.plain_description} ·{' '}
                  {marker.timestamp_provenance === 'unverified'
                    ? 'Clock alignment unverified'
                    : 'Camera media time'}
                  {marker.source_category === 'human_annotation' && (
                    <Button size="sm" variant="outline" className="mt-2 flex" onClick={() => onDeleteLiveNote(marker.marker_id)}>
                      Delete note
                    </Button>
                  )}
                </p>
              ))}
            </section>
          )}
          <SynchronizedTimeline
            emptyMessage={
              filter
                ? 'No observations on the visible tracks. Choose “Show all” to include the others.'
                : run?.completion_state === 'completed'
                  ? 'No movements met the detection rules in this run. Small or brief movements can be missed.'
                  : removed
                    ? 'No saved observations.'
                    : 'Use “Analyze video” in the player to find movements or “Add note” to describe one.'
            }
            asset={asset}
            shots={shots}
            tracks={visible}
            observations={observations}
            currentTimeUs={currentTimeUs}
            selectedObservationId={selectedId ?? null}
            onSeekUs={seek}
            onSelectObservation={inspect}
          />
          <p className="saved-state" data-testid="storage-save-status">
            {saveStatus === 'saved' && <CheckCircleLinear size={16} />}
            {
              {
                saved: 'Saved on this device',
                saving: 'Saving changes…',
                loading: 'Loading recordings…',
                error: 'Save failed',
              }[saveStatus]
            }
          </p>
        </div>
        <div id="review-inspector" tabIndex={-1}>
          {inspector}
        </div>
        {referenceOpen && !removed && (
          <aside className="review-player" aria-label="Recording reference">
            {viewer}
            <Button variant="outline" onClick={toggleReference}>
              <ArrowLeftLinear size={16} /> Return to details
            </Button>
          </aside>
        )}
      </div>
    </div>
  );
}
