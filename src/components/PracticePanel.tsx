import { pauseIntervals, summarizeVoice, type Soundtrack } from '../domain/voice';
import { useEffect, useRef, useState, useMemo } from 'react';
import { LockKeyholeLinear, FlagLinear } from '@emiluzelac/icona';
import { Summary, Button, Field, Label, Select } from './ui';
import { useConfirmation } from './Notifications';
import { PracticeAudio } from './PracticeAudio';
import { TurnForm, SheetForm } from './PracticeForms';
import { SharePractice, ReplayTurn, MomentReview } from './PracticeReview';
import { loadPractice, savePractice, loadGeometryTrackFromIndexedDB } from '../services/localStore';
import type { Asset, WorkspaceState } from '../domain/schema';
import { reviewTime } from '../domain/reading';
import {
  emptySheet,
  blankTurn,
  newPractice,
  readMoments,
  freezeReview,
  type Turn,
  type Practice,
  type Cue,
  type Sheet,
  type AudioData,
  type Moment,
} from '../domain/practice';

interface Props {
  onTimeline?: (v?: { id: string; audio?: Soundtrack }) => void;
  asset: Asset;
  state: WorkspaceState;
  now?: number;
  pause?: () => void;
  seek?: (time: number) => void;
  review?: () => void;
  again?: (s: Sheet) => void;
}
export function PracticePanel({ asset, state, now = 0, pause, seek, review, again, onTimeline }: Props) {
  const [p, set] = useState<Practice>(),
    [loaded, ready] = useState(false),
    [plan, prepare] = useState(false),
    [edit, change] = useState<Turn>(),
    [status, show] = useState(''),
    [failure, fail] = useState(''),
    [busy, block] = useState(false),
    [chosen, select] = useState(''),
    [replay, play] = useState<Moment>(),
    [share, preview] = useState(false),
    [edition, version] = useState(0),
    [motion, visible] = useState(true),
    [filter, filterBy] = useState('All turns'),
    [existing, reuse] = useState<AudioData>(),
    [open, expand] = useState(false);
  const current = useRef<Practice | undefined>(undefined),
    lock = useRef(false);
  const { confirmation, confirmAction } = useConfirmation();
  const available = asset.retention_status === 'retained' && asset.hash_verified && asset.replayable;
  const run = asset.current_analysis_run_id ?? '';
  const reporting = !!again;
  useEffect(() => {
    let active = true;
    loadPractice(asset)
      .then((value) => {
        if (active) {
          current.current = value;
          set(value);
          expand(!!value && (!reporting || !!value.turns.length));
          ready(true);
        }
      })
      .catch(() => {
        if (active) fail('Could not open private practice. Reload before editing.');
      });
    return () => {
      active = false;
    };
  }, [asset.asset_id, asset.content_hash, available]);
  useEffect(() => {
    let active = true;
    reuse(undefined);
    if (p && !p.audio && available && run)
      loadGeometryTrackFromIndexedDB(asset.asset_id, run)
        .then((g) => {
          if (
            active &&
            g?.source_hash === asset.content_hash &&
            g.analysis_run_id === run &&
            g.soundtrack?.bins.length
          )
            reuse({
              id: run,
              mix: g.soundtrack.bins,
              source: 'Recording audio · combined',
              complete: true,
              through: p.duration,
            });
        })
        .catch(() => {
          if (active) fail('Saved audio is unavailable. Analyze the audio again.');
        });
    return () => {
      active = false;
    };
  }, [run, !!p, !!p?.audio, available, asset.asset_id, asset.content_hash]);
  const audio = p?.audio ?? existing;
  const cuts = useMemo(() => [...(asset.manual_cut_timestamps_us ?? []), ...state.shots
    .filter(s => s.asset_id === asset.asset_id && s.analysis_run_id === run)
    .map(s => s.interval.start_us).filter(Boolean)], [asset, run, state.shots]);
  useEffect(() => {
    if (!onTimeline) return;
    const bins = p?.audio?.mix;
    onTimeline(
      p
        ? {
            id: p.assetId,
            audio: bins?.length ? { summary: summarizeVoice(bins, 'measured', p.duration, cuts), bins } : undefined,
          }
        : undefined,
    );
    return () => onTimeline();
  }, [onTimeline, p?.id, p?.audio, cuts]);
  const pauses = useMemo(() => pauseIntervals(audio?.mix ?? [], cuts), [audio, cuts]);
  const currentMoments = useMemo(
    () => (p ? readMoments(p, asset, state, audio) : []),
    [p, asset, state, audio],
  );
  async function write(next?: Practice) {
    if (lock.current) return false;
    lock.current = true;
    fail('');
    show('');
    try {
      await savePractice(asset, current.current, next);
      current.current = next;
      set(next);
      return true;
    } catch (e) {
      fail(e instanceof Error ? e.message : 'Practice could not be saved. Check local storage.');
      return false;
    } finally {
      lock.current = false;
    }
  }
  async function patch(update: Partial<Practice>) {
    const before = current.current ?? p;
    if (!before) return false;
    return write({ ...before, ...update, revision: (current.current?.revision ?? 0) + 1 });
  }
  const savePlan = async (sheet: Sheet) => {
    const ok = p ? await patch({ sheet }) : await write(newPractice(asset, sheet));
    if (ok) {
      expand(true);
      show('Private plan saved on this device.');
    }
    return ok;
  };
  if (!loaded && !failure) return null;
  if (reporting && !p?.turns.length && !failure) return null;
  const sheet = plan && <SheetForm initial={p?.sheet} close={() => prepare(false)} save={savePlan} />;
  if (!p)
    return (
      <div className="coach coach-launch">
        <div>
          <strong>Private notes and transcript</strong>
          <p>{failure || 'Optional tools for checking words, speakers and follow-ups.'}</p>
        </div>
        <Button
          size="sm"
          variant="outline"
          disabled={!loaded}
          onClick={() => {
            pause?.();
            set(newPractice(asset, emptySheet));
            expand(true);
          }}
        >
          Show tools
        </Button>
        {sheet}
      </div>
    );
  const frozen = p.versions.find((e) => e.number === edition);
  const turns = frozen?.moments ?? currentMoments;
  const categories = Array.from(new Set(turns.filter((m) => !m.turn.dismissed).map((m) => m.turn.kind)));
  const list = turns.filter(({ turn: t }) =>
    filter === 'Dismissed'
      ? t.dismissed
      : !t.dismissed &&
        (filter === 'All turns' ||
          (filter === 'Unresolved' && !t.resolved) ||
          (filter === 'Follow-ups' && !!t.action.trim()) ||
          (filter === 'My turns' && t.speaker === 'self') ||
          filter === t.kind),
  );
  const focus = list.find((m) => m.turn.id === chosen) ?? list.find((m) => !m.turn.resolved) ?? list[0];
  const tracks = state.tracks.filter((t) => t.asset_id === asset.asset_id && t.analysis_run_id === run);
  const mark = (cue?: Cue) => {
    pause?.();
    change({
      ...blankTurn,
      id: crypto.randomUUID(),
      start: cue?.start ?? now,
      end: cue?.end ?? now,
      run,
      speaker: cue ? 'unknown' : 'self',
      trackRole: 'unknown',
      draft: cue ?? null,
      quote: cue?.text ?? '',
      pin: p.sheet.pin,
    });
  };
  const markGap = (end: number) => {
    const previous = pauses
      .slice()
      .reverse()
      .find((g) => g.end_us <= end);
    const first = audio?.mix.find(
      (b) => b.speech && b.start_us >= (previous?.end_us ?? 0) && b.start_us < end,
    );
    const start = first?.start_us ?? end;
    pause?.();
    seek?.(end);
    change({
      ...blankTurn,
      id: crypto.randomUUID(),
      speaker: 'unknown',
      start,
      end,
      run,
      kind: 'Question',
      trackRole: 'unknown',
      pin: p.sheet.pin,
    });
  };
  const update = async (t: Turn) => {
    const turns = p.turns.some((r) => r.id === t.id)
      ? p.turns.map((r) => (r.id === t.id ? t : r))
      : [...p.turns, t];
    // Corrections to the working review preserve the previous immutable version.
    const before = p.turns.find((old) => old.id === t.id);
    const next = { ...p, turns };
    const correction =
      p.versions.length > 0 &&
      before &&
      !t.dismissed &&
      (before.start !== t.start ||
        before.end !== t.end ||
        before.speaker !== t.speaker ||
        before.next !== t.next ||
        before.quote !== t.quote ||
        before.track !== t.track ||
        before.trackRole !== t.trackRole);
    const ok = await patch(
      correction
        ? {
            turns,
            versions: [
              ...p.versions,
              freezeReview(next, asset, readMoments(next, asset, state, audio), audio),
            ],
          }
        : { turns },
    );
    if (ok) {
      select(t.id);
      show(
        t.dismissed
          ? 'Turn dismissed. Find it under Dismissed.'
          : correction
            ? 'Correction saved as a new practice version.'
            : 'Turn saved.',
      );
      if (!t.dismissed) filterBy('All turns');
    }
    return ok;
  };
  const remove = async () => {
    if (
      await confirmAction({
        title: 'Delete private practice?',
        message:
          'This erases the plan, transcript, measurements, turns and all private versions for this recording. The video and general reviews stay. Downloaded files cannot be recalled.',
        action: 'Delete practice',
      })
    ) {
      if (await write()) {
        version(0);
        filterBy('All turns');
        select('');
      }
    }
  };
  const saveEdition = async (ids: string[] = [], includeMoments: string[] = []) => {
    const copy = { ...freezeReview(p, asset, currentMoments, audio), share: ids, includeMoments };
    const ok = await patch({ versions: [...p.versions, copy] });
    if (ok) {
      show('Practice version ' + copy.number + ' saved.');
      version(copy.number);
      filterBy('All turns');
    }
    return ok;
  };
  return (
    <section aria-label="Private coaching notes" className="coach coach-panel frost">
      <div className="coach-line">
        <div>
          <h2>{reporting ? 'Your private notes' : 'Private notes and transcript'}</h2>
          <p>
            <LockKeyholeLinear size={15} />
            {frozen ? 'Private version ' + frozen.number : p.sheet.goal}
          </p>
        </div>
        <div className="coach-actions">
          {!reporting && available && (
            <Button
              disabled={busy}
              onClick={() => {
                expand(true);
                mark();
              }}
            >
              <FlagLinear size={17} />
              Mark turn
            </Button>
          )}
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => expand(!open)}
            aria-expanded={open}
          >
            {open ? 'Hide tools' : 'Show tools'}
          </Button>
        </div>
      </div>
      {failure && <p role="alert">{failure}</p>}
      {open && (
        <>
          {status && <p role="status">{status}</p>}
          {!reporting && available && (
            <PracticeAudio
              p={p}
              audio={audio}
              asset={asset}
              now={now}
              save={patch}
              mark={mark}
              seek={(t) => seek?.(t)}
              block={(active) => {
                if (active) pause?.();
                block(active);
              }}
            />
          )}
          <fieldset disabled={busy} className="coach-stack">
            {!reporting && available && !!pauses.length && (
              <details className="coach-gaps">
                <Summary>Review a pause · {pauses.length} found</Summary>
                <p>
                  Replay the speech before a pause. Check the speaker and adjust the suggested turn before
                  saving.
                </p>
                <div className="coach-scroll">
                  {pauses.map((g) => (
                    <div key={g.start_us} className="coach-cue">
                      <button onClick={() => seek?.(Math.max(0, g.start_us - 2000000))}>
                        {reviewTime(g.start_us)}
                      </button>
                      <span>{((g.end_us - g.start_us) / 1e6).toFixed(1)} s gap</span>
                      <Button size="sm" variant="outline" onClick={() => markGap(g.start_us)}>
                        Review turn
                      </Button>
                    </div>
                  ))}
                </div>
              </details>
            )}
            {!frozen && p.sheet.pin && <blockquote>{p.sheet.pin}</blockquote>}
            {!frozen && p.sheet.delivery && <p>Delivery goal · {p.sheet.delivery}</p>}

            {reporting && p.versions.length > 0 && (
              <Field className="coach-version">
                <Label>Practice version</Label>
                <Select
                  value={edition}
                  onChange={(e) => {
                    version(Number(e.target.value));
                    filterBy('All turns');
                    show('');
                  }}
                >
                  <option value={0}>Working review</option>
                  {p.versions
                    .slice()
                    .reverse()
                    .map((v) => (
                      <option key={v.number} value={v.number}>
                        Version {v.number} · {new Date(v.created).toLocaleString()}
                      </option>
                    ))}
                </Select>
              </Field>
            )}
            {frozen && (
              <div className="coach-line">
                <p>
                  {frozen.run !== run ||
                  frozen.audioId !== (audio?.id ?? '') ||
                  frozen.sourceRevision + 1 !== p.revision
                    ? 'This snapshot may differ from the latest turns or measurements.'
                    : 'Saved snapshot. Edit the working review to make a correction.'}
                </p>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    version(0);
                    show('');
                  }}
                >
                  Edit working review
                </Button>
              </div>
            )}
            {!turns.length && (
              <p>
                {reporting
                  ? 'Mark a turn in the recording to see your first coaching moment.'
                  : 'Pause at the end of a question and choose Mark turn. You can adjust the timing before saving.'}
              </p>
            )}
            {!reporting && !!turns.length && (
              <div className="coach-scroll">
                {currentMoments
                  .filter((m) => !m.turn.dismissed)
                  .map(({ turn: t }) => (
                    <div className="coach-cue" key={t.id}>
                      <button onClick={() => seek?.(t.start)}>{reviewTime(t.start)}</button>
                      <strong>{t.kind}</strong>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          pause?.();
                          change({
                            ...t,
                            run,
                            track: t.run === run ? t.track : '',
                            trackRole: t.run === run ? t.trackRole : 'unknown',
                          });
                        }}
                      >
                        Edit turn
                      </Button>
                    </div>
                  ))}
              </div>
            )}
            {reporting && !!turns.length && (
              <>
                <div className="coach-line">
                  <div className="coach-actions">
                    {[
                      'All turns',
                      'My turns',
                      'Unresolved',
                      'Follow-ups',
                      ...(!frozen ? ['Dismissed'] : []),
                    ].map((f) => (
                      <Button
                        size="sm"
                        variant="ghost"
                        key={f}
                        aria-pressed={filter === f}
                        onClick={() => filterBy(f)}
                      >
                        {f}
                      </Button>
                    ))}
                  </div>
                  {categories.length > 1 && (
                    <select
                      className="coach-filter"
                      aria-label="Filter by exercise"
                      value={categories.some((k) => filter === k) ? filter : ''}
                      onChange={(e) => filterBy(e.target.value || 'All turns')}
                    >
                      <option value="">All exercises</option>
                      {categories.map((k) => (
                        <option key={k}>{k}</option>
                      ))}
                    </select>
                  )}
                  {list.some((m) => m.motion.length > 0) && (
                    <label className="coach-check">
                      <input type="checkbox" checked={motion} onChange={() => visible(!motion)} />
                      Movement
                    </label>
                  )}
                </div>
                {!focus ? (
                  <p>No turns in this view.</p>
                ) : (
                  <div className="coach-layout">
                    <div className="coach-list">
                      {list.map(({ turn: t }) => (
                        <button
                          key={t.id}
                          aria-pressed={focus.turn.id === t.id}
                          onClick={() => {
                            select(t.id);
                            seek?.(t.start);
                          }}
                        >
                          <span>{reviewTime(t.start)}</span>
                          <strong>{t.kind}</strong>
                          <small>
                            {t.resolved
                              ? 'Resolved'
                              : t.speaker === 'self'
                                ? 'Me'
                                : t.speaker === 'other'
                                  ? 'Other person'
                                  : t.speaker === 'both'
                                    ? 'Both'
                                    : 'Unsure'}
                          </small>
                        </button>
                      ))}
                    </div>
                    <div className="coach-stack">
                      <MomentReview
                        moment={focus}
                        choose={frozen ? undefined : (next) => void update({ ...focus.turn, next })}
                        play={() => {
                          pause?.();
                          play(focus);
                        }}
                        available={available}
                        showMotion={motion}
                      />
                      {!frozen && (
                        <div className="coach-actions">
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => {
                              pause?.();
                              const t = focus.turn;
                              change({
                                ...t,
                                run,
                                track: t.run === run ? t.track : '',
                                trackRole: t.run === run ? t.trackRole : 'unknown',
                              });
                            }}
                          >
                            Edit turn
                          </Button>
                          {!focus.turn.dismissed && (
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => update({ ...focus.turn, resolved: !focus.turn.resolved })}
                            >
                              {focus.turn.resolved ? 'Reopen' : 'Mark resolved'}
                            </Button>
                          )}
                          {focus.turn.confirmed && focus.turn.speaker === 'self' && (
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() =>
                                patch({
                                  reference: focus.turn.id === p.reference ? undefined : focus.turn.id,
                                })
                              }
                            >
                              {focus.turn.id === p.reference ? 'Clear reference' : 'Use as pace reference'}
                            </Button>
                          )}
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => update({ ...focus.turn, dismissed: !focus.turn.dismissed })}
                          >
                            {focus.turn.dismissed ? 'Restore turn' : 'Dismiss'}
                          </Button>
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </>
            )}
            {reporting && (
              <p>
                These notes stay out of reports and backups.
                {turns.some((m) => !m.turn.dismissed && m.turn.action.trim())
                  ? ' Use Share follow-ups for selected actions.'
                  : ''}
              </p>
            )}
            <div className="coach-footer">
              {!frozen && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    pause?.();
                    prepare(true);
                  }}
                >
                  Edit plan
                </Button>
              )}
              {review && (
                <Button size="sm" onClick={review}>
                  Review my notes
                </Button>
              )}
              {reporting && !frozen && turns.some((m) => !m.turn.dismissed) && (
                <Button size="sm" onClick={() => saveEdition()}>
                  Save practice version
                </Button>
              )}
              {reporting && turns.some((m) => !m.turn.dismissed) && (
                <Button size="sm" variant="outline" onClick={() => preview(true)}>
                  {turns.some((m) => !m.turn.dismissed && m.turn.action.trim())
                    ? 'Share follow-ups'
                    : 'Share practice'}
                </Button>
              )}
              {again && (
                <Button size="sm" variant="outline" onClick={() => again(p.sheet)}>
                  Practice again
                </Button>
              )}
              {current.current && (
                <Button size="sm" variant="ghost" onClick={remove}>
                  Delete practice
                </Button>
              )}
            </div>
          </fieldset>
        </>
      )}
      {confirmation}
      {sheet}
      {edit && (
        <TurnForm
          initial={edit}
          sheet={p.sheet}
          tracks={tracks}
          duration={p.duration}
          close={() => change(undefined)}
          save={update}
        />
      )}
      {replay && <ReplayTurn asset={asset} moment={replay} close={() => play(undefined)} />}
      {share && (
        <SharePractice
          moments={turns}
          initial={frozen?.share ?? []}
          initialMoments={frozen?.includeMoments}
          save={frozen ? undefined : saveEdition}
          close={() => preview(false)}
        />
      )}
    </section>
  );
}
