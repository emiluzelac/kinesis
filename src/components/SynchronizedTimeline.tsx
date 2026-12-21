import { useEffect, useState } from 'react';
import type { Asset, Observation, Shot, Track, TimeIntervalUs } from '../domain/schema';
import { formatIntervalUs, formatTimecodeUs } from '../domain/timecode';
import { getDictionaryEntry } from '../domain/evidenceRules';
import { atTime } from '../domain/coaching';
import { Button, Summary } from './ui';

interface SynchronizedTimelineProps {
  asset: Asset;
  shots: Shot[];
  tracks: Track[];
  observations: Observation[];
  currentTimeUs: number;
  selectedObservationId: string | null;
  onSeekUs: (timeUs: number) => void;
  onSelectObservation: (obs: Observation) => void;
  emptyMessage: string;
}

const pageSize = 6;
const regions = ['face', 'body', 'hands'] as const;
const group = (o: Observation) =>
  o.source_category !== 'automated_measurement' || o.state === 'detected' ? 'Events' : 'Other';
const contains = (i: TimeIntervalUs, time: number) => i.start_us <= time && i.end_us > time;
const nameOf = (o: Observation) => getDictionaryEntry(o.event_definition_id)?.label ?? o.event_definition_id;

export function SynchronizedTimeline({
  asset,
  shots,
  tracks,
  observations,
  currentTimeUs,
  selectedObservationId,
  onSeekUs,
  onSelectObservation,
  emptyMessage,
}: SynchronizedTimelineProps) {
  const duration = asset.media_properties.duration_us;
  const pct = (us: number) => Math.max(0, Math.min(100, (us * 100) / (duration || 1))) + '%';
  const position = (i: TimeIntervalUs) => ({ left: pct(i.start_us), width: pct(i.end_us - i.start_us) });
  const selected = observations.find((o) => o.observation_id === selectedObservationId);
  const events = observations.filter((o) => group(o) === 'Events');
  const other = observations.filter((o) => group(o) === 'Other');
  const [tab, setTab] = useState(selected ? group(selected) : 'Events');
  const [page, setPage] = useState(0);
  const list = tab === 'Events' ? events : other;
  const pages = Math.ceil(list.length / pageSize);
  const currentPage = Math.max(0, Math.min(page, pages - 1));
  useEffect(() => {
    if (selected) {
      const next = group(selected);
      setTab(next);
      setPage(Math.floor((next === 'Events' ? events : other).indexOf(selected) / pageSize));
    } else {
      setTab('Events');
      setPage(0);
    }
  }, [selectedObservationId, observations]);
  const shot = shots.find((s) => contains(s.interval, currentTimeUs));
  const trackNames = new Map(tracks.map((t) => [t.track_id, t.local_label]));
  const markers = list.map((o) => (
    <i
      key={o.observation_id}
      data-state={o.state}
      data-selected={o === selected}
      style={position(o.interval)}
      title={nameOf(o) + ' · ' + formatIntervalUs(o.interval)}
    />
  ));
  const nearest = (us: number) =>
    list.reduce<Observation | undefined>((best, o) => {
      const distance = (i: TimeIntervalUs) => Math.max(i.start_us - us, us - i.end_us + 1, 0);
      return !best || distance(o.interval) < distance(best.interval) ? o : best;
    }, undefined);
  const timeFrom = (e: React.MouseEvent<HTMLElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return Math.round(Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * duration);
  };
  return (
    <section className="review-records frost evidence-browser" aria-label="Synchronized evidence timeline">
      <div className="review-section-title">
        <h2>Evidence timeline</h2>
        <time>
          {atTime(currentTimeUs)} / {atTime(duration)}
        </time>
      </div>
      <p>Choose a mark to inspect the nearest observation. The vertical line follows playback.</p>
      <div className="evidence-scale">
        <input
          type="range"
          aria-label="Timeline scrubber"
          min={0}
          max={duration}
          step={1}
          value={currentTimeUs}
          aria-valuetext={formatTimecodeUs(currentTimeUs)}
          onChange={(e) => onSeekUs(Number(e.target.value))}
          onKeyDown={(e) => {
            if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
            e.preventDefault();
            onSeekUs(
              Math.min(duration, Math.max(0, currentTimeUs + (e.key === 'ArrowRight' ? 500000 : -500000))),
            );
          }}
        />
        <div className="time-rail" aria-hidden="true">
          {[0, 0.25, 0.5, 0.75, 1].map((r) => (
            <span key={r}>{atTime(Math.round(duration * r))}</span>
          ))}
        </div>
        <button
          type="button"
          className="evidence-strip"
          disabled={!list.length}
          aria-label="Inspect nearest observation"
          onClick={(e) => {
            const found = nearest(e.detail ? timeFrom(e) : currentTimeUs);
            if (found) onSelectObservation(found);
          }}
        >
          {markers}
          {shots.slice(1).map((s) => (
            <b key={s.shot_id} style={{ left: pct(s.interval.start_us) }} />
          ))}
          <em style={{ left: pct(currentTimeUs) }} />
        </button>
      </div>
      {shots.length > 1 && (
        <div className="cut-index">
          <span>Dashed lines mark camera cuts</span>
          <select
            aria-label="Jump to shot"
            value={shot?.shot_id ?? ''}
            onChange={(e) => {
              const s = shots.find((s) => s.shot_id === e.target.value);
              if (s) onSeekUs(s.interval.start_us);
            }}
          >
            {shots.map((s) => (
              <option key={s.shot_id} value={s.shot_id}>
                {s.label} · {atTime(s.interval.start_us)}
              </option>
            ))}
          </select>
        </div>
      )}
      {tracks.length > 0 && (
        <details className="coverage-index">
          <Summary>Tracking coverage</Summary>
          <p>
            Green shows measured time, amber shows gaps and blank areas have no recorded coverage. Move the
            playhead to check a specific time.
          </p>
          {tracks.map((t) => (
            <div key={t.track_id}>
              {tracks.length > 1 && <strong>{t.local_label}</strong>}
              {regions.map((region) => {
                const usable = t.usable_intervals?.filter((i) => i.region === region) ?? [];
                const gaps = t.unobservable_intervals.filter((i) => i.region === region);
                const missing = gaps.find((i) => contains(i.interval, currentTimeUs));
                const status = missing
                  ? missing.reason.replaceAll('_', ' ')
                  : usable.some((i) => contains(i.interval, currentTimeUs))
                    ? 'measured'
                    : 'unknown';
                return (
                  <div key={region}>
                    <span className="capitalize">{region}</span> · {status}
                    <button
                      type="button"
                      className="evidence-strip"
                      aria-label={'Seek on ' + t.local_label + ' ' + region + ' coverage'}
                      onClick={(e) => onSeekUs(e.detail ? timeFrom(e) : currentTimeUs)}
                    >
                      {usable.map((u, i) => (
                        <i
                          key={i}
                          data-state="covered"
                          style={position(u.interval)}
                          title={'Measured · ' + formatIntervalUs(u.interval)}
                        />
                      ))}
                      {gaps.map((g, i) => (
                        <i
                          key={i}
                          data-state="unobservable"
                          style={position(g.interval)}
                          title={g.reason.replaceAll('_', ' ') + ' · ' + formatIntervalUs(g.interval)}
                        />
                      ))}
                      <em style={{ left: pct(currentTimeUs) }} />
                    </button>
                  </div>
                );
              })}
            </div>
          ))}
        </details>
      )}
      <section aria-label="Observations table">
        <div className="evidence-tabs">
          <h2>
            <button
              type="button"
              aria-pressed={tab === 'Events'}
              onClick={() => {
                setTab('Events');
                setPage(0);
              }}
            >
              Events <span>{events.length}</span>
            </button>
          </h2>
          {!!other.length && (
            <button
              type="button"
              aria-pressed={tab === 'Other'}
              onClick={() => {
                setTab('Other');
                setPage(0);
              }}
            >
              Other intervals ({other.length})
            </button>
          )}
        </div>
        <p>
          {tab === 'Other'
            ? 'Gaps, uncertain readings and intervals with no detection. These do not count as movements.'
            : !observations.length
              ? emptyMessage
              : !events.length
                ? 'No movements or notes. Check Other intervals for gaps in tracking.'
                : 'Detected movements and notes. Select a row to check the evidence.'}
        </p>
        <div className="interval-list">
          {list.slice(currentPage * pageSize, (currentPage + 1) * pageSize).map((obs) => {
            const name = nameOf(obs),
              interval = formatIntervalUs(obs.interval);
            return (
              <button
                key={obs.observation_id}
                type="button"
                aria-label={'Inspect ' + name + ' at ' + interval}
                aria-pressed={selected === obs}
                onClick={() => onSelectObservation(obs)}
              >
                <span>
                  <strong>{name}</strong>
                  <time>
                    {atTime(obs.interval.start_us)} – {atTime(obs.interval.end_us)}
                  </time>
                </span>
                <span>
                  {obs.review_status}
                  <small>
                    {trackNames.get(obs.track_id)} ·{' '}
                    {obs.source_category === 'automated_measurement'
                      ? obs.state.replaceAll('_', ' ')
                      : obs.source_category === 'participant_statement'
                        ? 'Statement'
                        : 'Note'}
                  </small>
                </span>
              </button>
            );
          })}
        </div>
        {pages > 1 && (
          <div className="review-section-title">
            <Button
              size="sm"
              variant="outline"
              disabled={!currentPage}
              onClick={() => setPage(currentPage - 1)}
            >
              Previous
            </Button>
            <span aria-live="polite">
              {currentPage + 1} / {pages}
            </span>
            <Button
              size="sm"
              variant="outline"
              disabled={currentPage + 1 >= pages}
              onClick={() => setPage(currentPage + 1)}
            >
              Next
            </Button>
          </div>
        )}
      </section>
    </section>
  );
}
