import { coverageRows } from './trackingLabels';
import { reviewVoice } from './voice';
import { passage } from './reportTranscript';
import { draftCoaching, atTime, type Coaching } from './coaching';
import { readPerson } from './read';
import { MIN_FACE_BINS } from './delivery';
import type { Asset, Observation, ReportRevision, Track } from './schema';
import { activeAnalysisRun, isReportedDetection } from './measurementPolicy';
import { contexts, movementContext, studies, type Context } from './conversation';
import { computeAssetUsableCoverage, getDictionaryEntry } from './evidenceRules';
import { formatDurationCompactUs, intervalDurationUs } from './timecode';

const seconds = (us: number) => (Math.round(us / 100000) / 10).toFixed(1);
export const reviewTime = atTime;
const clock = reviewTime;
export interface ReplayCue {
  assetId: string;
  runId: string;
  timeUs: number;
  trackId?: string;
}

export interface Reading {
  heading: string;
  text: string;
  notice?: 'version' | 'playback' | 'selection';
  observation?: Observation;
  context?: Context;
  replay?: ReplayCue;
  badge?: string;
  subject?: string;
  findings?: string[];
  coverage?: { label: string; duration: string; fraction: number }[];
  coverageCaption?: string;
  activity?: (number | null)[];
  kind: 'movement' | 'voice' | 'note' | 'warning';
}

const names: Record<string, string> = {
  'head_nod:v1': 'Nodding',
  'head_turn:v1': 'Head turn',
  'hand_raising:v1': 'Raised hand',
  'visible_eye_closure:v1': 'Eyes closed',
  'mouth_opening:v1': 'Jaw position',
  'arm_cross_position:v1': 'Arms crossed',
  'body_orientation:v1': 'Angled shoulders',
};
export function movement(o: Observation): string {
  // Older adapters may store a score rather than an angle. A correction can change the interval.
  const change =
    o.raw_score !== null && o.raw_score_semantics?.includes('degrees') && o.review_status !== 'corrected'
      ? ' about ' + Math.round(Math.abs(o.raw_score)) + '°'
      : '';
  switch (o.event_definition_id) {
    case 'head_nod:v1':
      if (Number(o.value) > 1)
        return 'The head tipped and returned toward its starting angle ' + o.value + ' times.';
      return 'The head tilted' + change + ' and moved back toward its starting position.';
    case 'head_turn:v1':
      return o.value === 'toward image-left' || o.value === 'toward image-right'
        ? 'The head turned' +
            change +
            ' toward the ' +
            (o.value === 'toward image-left' ? 'left' : 'right') +
            ' of the image.'
        : 'The head changed direction.';
    case 'hand_raising:v1':
      return o.value === 'both wrists above shoulders'
        ? 'Both wrists appeared above shoulder level.'
        : o.value === 'left wrist above shoulder' || o.value === 'right wrist above shoulder'
          ? 'The ' + String(o.value).split(' ')[0] + ' wrist appeared above shoulder level.'
          : 'A wrist appeared above shoulder level.';
    case 'mouth_opening:v1':
      return 'The tracker marked the jaw as open.';
    case 'visible_eye_closure:v1':
      return 'The tracker marked both eyes as closed.';
    case 'arm_cross_position:v1':
      return 'The tracker placed each wrist across the center of the torso.';
    case 'body_orientation:v1':
      return 'The tracker measured a difference in shoulder height or depth.';
    default:
      return o.plain_description;
  }
}

const duration = (us: number) => (us > 0 && us < 50000 ? 'under 0.1 s' : seconds(us) + ' s');
const span = (track: Track) => intervalDurationUs(track.interval);
const fmt = new Intl.ListFormat('en-US');

function headDirection(track: Track) {
  const times = track.head_direction_us;
  if (!times) return '';
  const { left, forward, right } = times;
  const directions = [
    { time: left, label: 'toward the left side of the image' },
    { time: forward, label: 'roughly forward' },
    { time: right, label: 'toward the right side of the image' },
  ]
    .filter((d) => d.time > 0)
    .sort((a, b) => b.time - a.time);
  if (directions.length === 1) {
    return (
      'The head pointed ' +
      directions[0].label +
      ' throughout the ' +
      duration(directions[0].time) +
      ' we could measure.'
    );
  }
  return 'The head pointed ' + fmt.format(directions.map((d) => d.label + ' for ' + duration(d.time))) + '.';
}

function wristPosition(track: Track) {
  if (!track.wrist_position_us) return '';
  const { either_above, both_below } = track.wrist_position_us;
  const statements = [];
  if (both_below) statements.push('Both wrists were below shoulder level for ' + duration(both_below) + '.');
  if (either_above)
    statements.push(
      'At least one wrist was above shoulder level for ' + duration(either_above) + ' in total.',
    );
  return statements.join(' ');
}

const checks: Record<string, string> = {
  'head_nod:v1': 'nods',
  'head_turn:v1': 'head turns',
  'hand_raising:v1': 'raised hands',
  'visible_eye_closure:v1': 'eye closures',
  'mouth_opening:v1': 'mouth openings',
  'arm_cross_position:v1': 'crossed arms',
  'body_orientation:v1': 'angled shoulders',
};
function describeNote(o: Observation) {
  const name = names[o.event_definition_id];
  if (!name) return o.plain_description;
  const result = {
    detected:
      o.event_definition_id === 'head_nod:v1' && o.value
        ? o.value + (Number(o.value) === 1 ? ' nod' : ' nods')
        : ['head_turn:v1', 'hand_raising:v1'].includes(o.event_definition_id) && o.value
          ? String(o.value)
          : 'observed',
    not_detected: 'not observed',
    unobservable: 'could not be observed',
    indeterminate: 'uncertain',
  }[o.state];
  return name + ' (' + result + '). ' + o.plain_description;
}

// Summarize intervals per track and movement. Overlapping positions are never added to get a total time.
function trackSummary(source: Asset, track: Track, events: Observation[], heading: string): Reading {
  const usable = computeAssetUsableCoverage(source, [], [track]);
  const coverage = coverageRows(usable, [track], duration);
  const groups = new Map<string, Observation[]>();
  for (const event of events) {
    const key = event.event_definition_id;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(event);
  }
  const findings = [...groups].map(([id, group]) => {
    const longest = group.reduce((a, b) =>
      intervalDurationUs(a.interval) >= intervalDurationUs(b.interval) ? a : b,
    );
    const count = group.length;
    const when = clock(longest.interval.start_us);
    if (
      count === 1 &&
      id === 'body_orientation:v1' &&
      longest.interval.start_us === track.interval.start_us &&
      longest.interval.end_us === track.interval.end_us
    )
      return (
        'The shoulders appeared angled throughout this ' +
        duration(span(track)) +
        ' track. This was a sustained position. The camera angle can affect how it appears.'
      );
    if (count === 1)
      return when + ' · ' + duration(intervalDurationUs(longest.interval)) + ' · ' + movement(longest);
    const left = group.filter((o) => o.value === 'toward image-left').length;
    const right = group.filter((o) => o.value === 'toward image-right').length;
    const split =
      id === 'head_turn:v1' && left + right === count ? ' (' + left + ' left, ' + right + ' right)' : '';
    return (
      (names[id] ?? 'Movement') +
      ' · ' +
      count +
      ' intervals' +
      split +
      '. The longest began at ' +
      when +
      ' and lasted ' +
      duration(intervalDurationUs(longest.interval)) +
      '.'
    );
  });
  const reviewed = events.filter(
    (o) => o.review_status === 'confirmed' || o.review_status === 'corrected',
  ).length;
  const checked = [...new Set(track.usable_intervals?.flatMap((i) => i.event_definition_ids ?? []))]
    .map((id) => checks[id])
    .filter(Boolean);
  const summary = events.length
    ? 'Kinesis flagged ' +
      events.length +
      (events.length === 1 ? ' interval.' : ' intervals.') +
      (reviewed
        ? ' A reviewer confirmed or corrected ' + reviewed + ' of ' + events.length + '.'
        : ' Check the timing and movement against the video.')
    : coverage.some((c) => c.fraction)
      ? (checked.length ? 'Kinesis checked for ' + fmt.format(checked) + '. ' : '') +
        'No intervals were flagged for review. Brief or partly hidden movements can be missed.'
      : 'The view was too limited to measure movement reliably.';
  const position = headDirection(track);
  const wrists =
    wristPosition(track) ||
    (usable.usable_hand_us === 0 && (usable.usable_body_us || usable.usable_face_us)
      ? 'Wrist position could not be measured, so hand movements may have been missed.'
      : '');
  return {
    kind: 'movement',
    heading,
    text: [position, wrists, summary].filter(Boolean).join(' '),
    findings,
    coverage,
    badge: clock(track.interval.start_us) + ' – ' + clock(track.interval.end_us),
    coverageCaption:
      'Time measured within this ' + duration(span(track)) + ' track. ' +
      (track.tracking && (track.tracking.hand_us || usable.usable_hand_us)
        ? 'Hand tracking counts time with at least one tracked hand. Wrist height is measured separately.'
        : 'Gaps in tracking can hide movement.'),
  };
}

// A shared time window provides a replay lead. The microphone may capture another person.
function duringChange(events: Observation[], start: number, end: number): string {
  const labels = new Map([
    ['head_nod:v1', 'a nod'],
    ['head_turn:v1', 'a head turn'],
    ['hand_raising:v1', 'a raised hand'],
    ['visible_eye_closure:v1', 'closed eyes'],
    ['mouth_opening:v1', 'an open mouth'],
    ['arm_cross_position:v1', 'crossed arms'],
    ['body_orientation:v1', 'angled shoulders'],
  ]);
  const matches = new Set<string>();
  for (const event of events) {
    const label = labels.get(event.event_definition_id);
    // A posture held across the entire audio window provides no timed change to replay.
    if (event.interval.start_us < start && event.interval.end_us > end) continue;
    if (label && event.interval.start_us < end && event.interval.end_us > start) matches.add(label);
  }
  if (!matches.size) return '';
  const together = new Intl.ListFormat('en-US').format([...matches]);
  return ' Kinesis also marked ' + together + ' during this second.';
}

/** Only snapshot data may reach the reader, including the downloadable formats. */
export function readReport(report: ReportRevision) {
  const snap = report.dependency_snapshot;
  const items: Reading[] = [];
  const coaching: Coaching[] = [];
  const sources = snap?.assets ?? [];
  const reportTracks: Track[] = [];
  const totals = { tracks: 0, movements: 0, notes: 0, reviewed: 0, analyzed: 0 };
  const aliases = new Map(snap?.subjects.map((s) => [s.subject_id, s.alias]));
  const links = new Map(
    snap?.subject_links.filter((l) => l.status === 'active').map((l) => [l.track_id, l.subject_id]),
  );
  const inScope = (id: string) => report.scope !== 'subject' || links.get(id) === report.scope_id;
  const trackNames = new Map(
    snap?.tracks
      .filter((t) => inScope(t.track_id))
      .map((t) => {
        const alias = aliases.get(links.get(t.track_id) ?? '');
        return [t.track_id, alias ? alias + ' · ' + t.local_label : t.local_label];
      }),
  );
  const title = report.scope === 'asset' && sources.length ? sources[0].filename : report.title;
  const subtitle = `${new Date(report.created_at_iso).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' })}  ·  ${seconds(report.total_duration_us)} seconds of video${report.source_asset_ids.length > 1 ? ' across ' + report.source_asset_ids.length + ' recordings' : ''}`;
  if (report.invalidated_by_change)
    items.push({
      kind: 'warning',
      notice: 'version',
      heading: 'Earlier version',
      text: snap
        ? 'The recording or notes have changed since this review was saved.'
        : 'Update the review to check the current evidence.',
    });
  if (!report.replay_available && report.source_asset_ids.length)
    items.push({
      kind: 'warning',
      notice: 'playback',
      heading: 'Playback limited',
      text: 'One or more original videos were missing or unverified when this review was saved.',
    });
  if (!snap)
    items.push({
      kind: 'warning',
      heading: 'Archived review',
      text: 'This older version has no saved measurements. Download the HTML file to read the original notes.',
    });
  if (snap && !sources.length)
    items.push({
      kind: 'warning',
      heading: 'No linked recordings',
      text: 'Link a track to this person or assign a recording to this event to include it here.',
    });
  for (const source of sources) {
    const run = activeAnalysisRun({ analysis_runs: snap!.analysis_runs }, source);
    const label = (name: string) => (sources.length > 1 ? source.filename + ' / ' + name : name);
    const matches = snap!.observations.filter((o) => o.asset_id === source.asset_id && inScope(o.track_id));
    const uncertain = new Set(
      snap!.tracks
        .filter(
          (t) =>
            t.asset_id === source.asset_id &&
            (t.association_status === 'unverified' || t.association_status === 'crossing_unresolved'),
        )
        .map((t) => t.track_id),
    );
    const eligible = matches.filter(
      (o) =>
        o.finality === 'final' &&
        o.review_status !== 'rejected' &&
        o.review_status !== 'unresolved' &&
        (o.source_category !== 'automated_measurement' ||
          (isReportedDetection(o) &&
            !uncertain.has(o.track_id) &&
            run?.completion_state === 'completed' &&
            o.analysis_run_id === run.analysis_run_id)),
    );
    const events = eligible.filter((o) => o.source_category === 'automated_measurement');
    totals.notes += eligible.length - events.length;
    totals.movements += events.length;
    totals.reviewed += events.filter(
      (o) => o.review_status === 'confirmed' || o.review_status === 'corrected',
    ).length;
    if (run?.completion_state === 'completed') totals.analyzed++;
    const partial =
      report.limitations.some(
        (t) =>
          /^(incomplete|cancelled|failed) attempt/i.test(t) &&
          (sources.length === 1 || t.includes(source.asset_id)),
      ) ||
      (run &&
        run.provider_id !== 'live-capture-provisional' &&
        ['failed', 'incomplete', 'cancelled'].includes(run.completion_state));
    if (partial)
      items.push({
        heading: label('Interrupted analysis'),
        kind: 'warning',
        text: 'An attempt did not finish. Only completed runs contribute automatic observations.',
      });
    const single = source.report_transcript?.speakers === 'one';
    const audioOnly = run?.provider_id === 'kinesis-audio';
    const cuts = [...(source.manual_cut_timestamps_us ?? []), ...snap!.shots
        .filter(s => s.asset_id === source.asset_id && s.analysis_run_id === run?.analysis_run_id)
        .map(s => s.interval.start_us).filter(Boolean)];
    const spoken = run?.completion_state === 'completed' && run.voice ? reviewVoice(run.voice,cuts) : undefined;
    const wording=(range:{start_us:number;end_us:number})=>{
      const p=passage(source.report_transcript?.cues??[],range,cuts);
      return p ? ' Transcript · '+p.text : '';
    };
    const replay = (timeUs: number) =>
      run ? { assetId: source.asset_id, runId: run.analysis_run_id, timeUs } : undefined;
    const moments: Reading[] = [];
    const tracks =
      run?.completion_state === 'completed'
        ? snap!.tracks.filter(
            (t) =>
              t.asset_id === source.asset_id &&
              t.analysis_run_id === run.analysis_run_id &&
              t.association_status !== 'unverified' &&
              inScope(t.track_id),
          )
        : [];
    const measured = tracks
      .filter((t) => t.association_status !== 'crossing_unresolved')
      .sort((a, b) => {
        const index = (t: Track) => Number(/\bT(\d+)$/.exec(t.local_label)?.[1] ?? Infinity);
        return index(a) - index(b) || span(b) - span(a);
      });
    if (!audioOnly) reportTracks.push(...measured);
    // A track of under a second with nothing flagged is a glimpse, usually of someone in the background. It is counted, not listed.
    const flagged = new Set(events.map((o) => o.track_id));
    const listed = measured.filter((t) => span(t) >= 1e6 || flagged.has(t.track_id));
    const trusted = new Set(tracks.filter((t) => !t.local_label.startsWith('Unresolved segment')).map((t) => t.track_id));
    if (run?.completion_state === 'completed') {
      const draft = draftCoaching(source, run.analysis_run_id, spoken, events, eligible, movement, cuts, audioOnly, trackNames, listed.length);
      if (!audioOnly && measured.length && !measured.some(t => t.usable_intervals?.some(i => i.region === 'face'))) {
        const small = measured.some(t => t.unobservable_intervals.some(i => i.region === 'face' && i.reason === 'face_too_small'));
        const reason = small ? 'Face too small to track reliably.' :
          'No usable face measurements.';
        draft.opening = reason + ' Head direction and facial movements could not be assessed. Try a closer view. ' + draft.opening;
      }
      // A read joined from several stretches of tracking belongs to all of them.
      const shown = (run.delivery ?? []).filter((d) => [d.track_id, ...(d.track_ids ?? [])].some((id) => trusted.has(id)));
      const several = shown.length > 1;
      draft.reads = shown
        .map((d) => readPerson(d, several ? trackNames.get(d.track_id) ?? 'This person' : 'This person',
          (range) => passage(source.report_transcript?.cues ?? [], range, cuts)?.text, source.report_transcript?.cues));
      if (run.delivery && !draft.reads.length && !audioOnly && measured.length)
        draft.opening = 'There was too little clear face video for a read. It needs at least ' + MIN_FACE_BINS + ' seconds of one person’s face, sharp and well lit, in a single shot. ' + draft.opening;
      if (!run.delivery && !audioOnly && measured.some((t) => t.usable_intervals?.some((i) => i.region === 'face')))
        draft.opening = 'This version was analyzed before Kinesis could read delivery. Analyze the recording again to add the read. ' + draft.opening;
      coaching.push(draft);
    }
    totals.tracks += listed.length;
    if (run?.selected_face) {
      const end = Math.max(0, ...tracks.map(t => t.interval.end_us));
      items.push({
        heading: label('Selected person only'),
        kind: 'movement',
        notice: 'selection',
        text: 'Movement covers the person chosen in the opening frame. Audio and transcripts cover the whole recording.' +
          (tracks.length > 1 ? ' Gaps in visibility split the tracking into separate stretches.' : '') +
          (end && end + 250_000 < source.media_properties.duration_us ? ` Visual tracking ended at ${clock(end)}.` : ''),
      });
    } else if (tracks.length > 1 || tracks.length > measured.length)
      items.push({
        heading: label(tracks.length > 1 ? 'Several tracks' : 'Uncertain track'),
        kind: 'warning',
        text: 'Each track follows one visible person for part of a recording. A cut or a gap can start a new track for the same person. Uncertain crossings are excluded. On replay, look for the brighter outline.' +
          (measured.length > listed.length ? ` ${measured.length - listed.length} brief ${measured.length - listed.length === 1 ? 'glimpse' : 'glimpses'} of under a second, mostly people in the background, ${measured.length - listed.length === 1 ? 'is' : 'are'} not listed.` : ''),
      });
    if (run?.completion_state !== 'completed') {
      items.push({
        heading: label('Manual review'),
        kind: 'movement',
        text:
          source.replayable && source.retention_status === 'retained'
            ? 'This version contains no completed analysis. You can review notes now or analyze the video in the workspace to add movement and audio findings.'
            : 'This version contains no completed analysis. Measuring movement and audio requires a playable recording.',
      });
    } else if (!audioOnly && !measured.length && !events.length) {
      items.push({
        heading: label('Movement unavailable'),
        kind: 'movement',
        text:
          report.scope === 'subject'
            ? 'No current, measured track is linked to this person. Check the links in Review details.'
            : 'There was no clear track to measure. Try a closer view with even lighting and the upper body in frame.',
      });
    }
    const byTrack = new Map<string, Observation[]>();
    for (const o of events) {
      if (!byTrack.has(o.track_id)) byTrack.set(o.track_id, []);
      byTrack.get(o.track_id)!.push(o);
    }
    for (const track of listed) {
      const subject = trackNames.get(track.track_id)!;
      items.push(trackSummary(source, track, byTrack.get(track.track_id) ?? [], label(subject)));
      const head = track.head_sample;
      if (!head) continue;
      const angle =
        Math.abs(head.yaw_deg) < 10
          ? 'roughly forward'
          : 'about ' + Math.abs(head.yaw_deg) + '° to the ' + (head.yaw_deg < 0 ? 'left' : 'right');
      items.push({
        heading: label('Head position'),
        subject,
        kind: 'movement',
        replay: {
          assetId: source.asset_id,
          runId: run!.analysis_run_id,
          timeUs: head.at_us,
          trackId: track.track_id,
        },
        text:
          'At ' +
          clock(head.at_us) +
          ', the head faced ' +
          angle +
          (head.speech ? '. Kinesis detected speech at the same time.' : '.') + wording({start_us:head.at_us,end_us:head.at_us+1}),
        context: contexts.position,
      });
    }
    const pause = spoken?.longest_pause;
    const message = !spoken
      ? 'No voice measurements were saved for this version. Analyze the recording again to check the audio.'
      : spoken.status === 'missing'
        ? 'The recording has no audio track.'
        : spoken.status === 'unavailable'
          ? 'The audio could not be read. We cannot tell when anyone spoke.'
          : `Kinesis marked ${seconds(spoken.speech_us)} seconds as speech in ${seconds(spoken.measured_us)} seconds of audio. ` +
            (pause
              ? `We found ${spoken.pause_count} break${spoken.pause_count === 1 ? '' : 's'} of at least half a second. The longest lasted ${seconds(pause.end_us - pause.start_us)} seconds, starting at ${clock(pause.start_us)}.`
              : spoken.speech_us
                ? cuts.length ? 'No pause of at least half a second was confirmed away from edits.' : 'No pause between speech segments lasted half a second or more.'
                : 'Quiet voices and noisy recordings can make speech hard to detect.');
    if (run?.completion_state === 'completed')
      items.push({
        heading: label('Speech and pauses'),
        kind: 'voice',
        text:
          message +
          (spoken?.speech_us
            ? single ? ' The reviewer indicated one voice. A match to the visible person has not been verified.' : ' These measurements combine all voices in the audio. They cannot identify the speaker.'
            : ''),
        activity: spoken?.activity,
        context: pause ? single ? {...contexts.pause,check:'Does this pause separate ideas or split a phrase into two parts?'} : contexts.pause : undefined,
        replay: pause ? replay(pause.start_us) : undefined,
      });
    for (const cue of [spoken?.level_change, spoken?.pitch_change]) {
      if (!cue) continue;
      const higher = cue.after > cue.before,
        pitch = cue.measure === 'pitch';
      const name = pitch
        ? higher
          ? 'Pitch rose'
          : 'Pitch fell'
        : higher
          ? 'The audio got louder'
          : 'The audio got softer';
      const diff = pitch
        ? Math.round(Math.abs(cue.after / cue.before - 1) * 100) + '%'
        : Math.abs(cue.after - cue.before) + ' dB';
      moments.push({
        heading: label(name),
        kind: 'voice',
        replay: replay(cue.start_us),
        text:
          `From ${clock(cue.start_us)} to ${clock(cue.end_us)}, ${pitch ? 'pitch' : 'volume'} ${higher ? 'rose' : 'fell'} by about ${diff} in audio marked as speech. This compares the two halves of that second.` +
          duringChange(events, cue.start_us, cue.end_us) + wording(cue),
        context: contexts[cue.measure],
      });
    }
    const explained = new Set<string>();
    for (const o of eligible) {
      const automatic = o.source_category === 'automated_measurement';
      const name = automatic
        ? (names[o.event_definition_id] ?? 'Movement')
        : o.source_category === 'participant_statement'
          ? 'Quoted statement'
          : 'Reviewer note';
      const desc = o.transcript_source
        ? `${o.transcript_source.speaker_label} — “${o.transcript_source.verbatim_quote}” (${o.transcript_source.transcript_ref})`
        : automatic
          ? movement(o)
          : describeNote(o);
      const overlap =
        o.speech_overlap_us && o.speech_overlap_us >= 100000
          ? ` Kinesis detected speech during ${seconds(o.speech_overlap_us)} seconds of this movement.`
          : '';
      const context =
        automatic && !explained.has(o.event_definition_id)
          ? movementContext[o.event_definition_id]
          : undefined;
      if (context) explained.add(o.event_definition_id);
      moments.push({
        kind: 'note',
        heading: label(name),
        subject: trackNames.get(o.track_id),
        text: `${clock(o.interval.start_us)} – ${clock(o.interval.end_us)} · ${duration(intervalDurationUs(o.interval))} · ${desc}${overlap}` + (automatic ? wording(o.interval):''),
        observation: o,
        badge: automatic
          ? o.review_status === 'confirmed'
            ? 'Confirmed'
            : o.review_status === 'corrected'
              ? 'Corrected'
              : 'Automatic estimate'
          : 'Manual entry',
        context,
        replay: {
          assetId: source.asset_id,
          runId: o.analysis_run_id,
          timeUs: o.interval.start_us,
          trackId: o.track_id,
        },
      });
    }
    items.push(...moments.sort((a, b) => a.replay!.timeUs - b.replay!.timeUs));
    for (const m of source.live_markers ?? []) {
      if (report.scope === 'subject' && (!m.track_id || !inScope(m.track_id))) continue;
      if (m.source_category === 'human_annotation') totals.notes++;
      items.push({
        subject: m.track_id ? trackNames.get(m.track_id) : undefined,
        badge: m.source_category === 'human_annotation' ? 'Manual entry' : 'Live estimate',
        kind: 'note',
        heading: label('Camera note at ' + clock(m.at_us)),
        text:
          (getDictionaryEntry(m.event_definition_id)?.label ?? 'Live note') +
          '. ' +
          m.plain_description +
          ' Camera timing is approximate.',
      });
    }
  }
  if (sources.length > 1 && report.limitations.some((t) => /^(incomplete|cancelled|failed) attempt/i.test(t)))
    items.unshift({
      kind: 'warning',
      heading: 'Incomplete attempts',
      text: 'Interrupted analyses are excluded from the automatic results.',
    });
  const guide =
    'A track follows one visible person until tracking stops or restarts. Head directions follow the original image. Speech may come from anyone in the recording. The read compares each person with their own normal in this recording and gives the likeliest explanation for a change. It is a likelihood to test with a question. It cannot show that a statement is true or false.';
  const references = [
    ...new Set([
      ...items.flatMap((i) => (i.context ? [i.context.study] : [])),
      'face',
      'honesty',
    ] as (keyof typeof studies)[]),
  ].map((key) => studies[key]);
  const overview = totals.analyzed && (totals.tracks || totals.movements || totals.notes)
    ? [
        { label: 'Tracks', count: totals.tracks },
        { label: 'Flagged intervals', count: totals.movements },
        { label: 'Reviewed flags', count: totals.reviewed },
        { label: 'Notes', count: totals.notes },
      ]
    : [];
  const coverage = reportTracks.length ? coverageRows({
    usable_face_us: report.usable_face_us, usable_body_us: report.usable_body_us,
    usable_hand_us: report.usable_hand_us ?? 0, total_subject_us: report.total_subject_us ?? 0,
  }, reportTracks, formatDurationCompactUs) : [];
  return { title, subtitle, items, guide, references, totals, overview, coaching, coverage };
}
