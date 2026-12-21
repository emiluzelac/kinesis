import type { Asset, Observation, SubjectLink, TimeIntervalUs, Track } from './schema';
import { isValidInterval } from './timecode';

export type VisibleRegion = 'face' | 'body' | 'hands';
export type RegionLookup = (observation: Observation) => VisibleRegion | undefined;

export function mergeIntervals(intervals: TimeIntervalUs[]): TimeIntervalUs[] {
  const sorted = intervals.filter(isValidInterval).map((iv) => ({ ...iv }))
    .sort((a, b) => a.start_us - b.start_us || a.end_us - b.end_us);
  const result: TimeIntervalUs[] = [];
  for (const interval of sorted) {
    const last = result.at(-1);
    if (last && interval.start_us <= last.end_us) last.end_us = Math.max(last.end_us, interval.end_us);
    else result.push(interval);
  }
  return result;
}

export function intersectIntervals(intervals: TimeIntervalUs[], bounds: TimeIntervalUs): TimeIntervalUs[] {
  return mergeIntervals(intervals.map((iv) => ({ start_us: Math.max(iv.start_us, bounds.start_us), end_us: Math.min(iv.end_us, bounds.end_us) })));
}

export function subtractIntervals(positive: TimeIntervalUs[], gaps: TimeIntervalUs[]): TimeIntervalUs[] {
  let result = mergeIntervals(positive);
  for (const gap of mergeIntervals(gaps)) {
    result = result.flatMap((iv) => gap.end_us <= iv.start_us || gap.start_us >= iv.end_us ? [iv] : [
      { start_us: iv.start_us, end_us: Math.min(iv.end_us, gap.start_us) },
      { start_us: Math.max(iv.start_us, gap.end_us), end_us: iv.end_us },
    ].filter(isValidInterval));
  }
  return result;
}

export function intervalTotal(intervals: TimeIntervalUs[]): number {
  return mergeIntervals(intervals).reduce((sum, iv) => sum + iv.end_us - iv.start_us, 0);
}

export interface SubjectRegionCoverage {
  /** Source duration is not a subject-time denominator. */
  total_duration_us: number;
  total_subject_us: number;
  usable_face_us: number;
  usable_body_us: number;
  usable_hand_us: number;
  unobservable_face_us: number;
  unobservable_body_us: number;
  unobservable_hand_us: number;
  unknown_face_us: number;
  unknown_body_us: number;
  unknown_hand_us: number;
  usable_face_pct: number;
  usable_body_pct: number;
  usable_hand_pct: number;
  coverage_status: 'measured' | 'partial' | 'unknown';
}

/**
 * Positive decoded-frame coverage only. Missing measurements never imply visibility.
 * Union within a known subject; sum across distinct subjects/unlinked local tracks.
 */
export function computePositiveCoverage(
  asset: Asset,
  tracks: Track[],
  observations: Observation[],
  regionFor: RegionLookup,
  subjectLinks: SubjectLink[] = [],
  eventDefinitionId?: string,
): SubjectRegionCoverage {
  type Group = { presence: TimeIntervalUs[]; valid: Record<VisibleRegion, TimeIntervalUs[]>; gaps: Record<VisibleRegion, TimeIntervalUs[]> };
  const groups = new Map<string, Group>();
  const regions: VisibleRegion[] = ['face', 'body', 'hands'];
  const sourceBounds = { start_us: 0, end_us: Math.max(0, asset.media_properties.duration_us) };
  // Provisional live / manual containers do not establish a source-aligned person interval.
  const selectedTracks = tracks.filter((track) => track.asset_id === asset.asset_id && track.association_status !== 'unverified');
  for (const track of selectedTracks) {
    const activeSubjects = [...new Set(subjectLinks.filter((link) => link.status === 'active' && link.asset_id === asset.asset_id && link.track_id === track.track_id).map((link) => link.subject_id))];
    const key = activeSubjects.length === 1 ? `subject:${activeSubjects[0]}` : `track:${track.track_id}`;
    const group = groups.get(key) ?? { presence: [], valid: { face: [], body: [], hands: [] }, gaps: { face: [], body: [], hands: [] } };
    const bounds = { start_us: Math.max(sourceBounds.start_us, track.interval.start_us), end_us: Math.min(sourceBounds.end_us, track.interval.end_us) };
    group.presence.push(...intersectIntervals([track.interval], sourceBounds));
    for (const region of regions) {
      const { gaps, positive } = eventCoverage(track, observations, region, regionFor, bounds, eventDefinitionId);
      group.valid[region].push(...subtractIntervals(positive, gaps));
      group.gaps[region].push(...gaps);
    }
    groups.set(key, group);
  }
  let totalSubject = 0;
  const usable = { face: 0, body: 0, hands: 0 };
  const unavailable = { face: 0, body: 0, hands: 0 };
  for (const group of groups.values()) {
    totalSubject += intervalTotal(group.presence);
    for (const region of regions) {
      usable[region] += intervalTotal(group.valid[region]);
      // A second linked track may supply a valid view during another track's gap.
      unavailable[region] += intervalTotal(subtractIntervals(group.gaps[region], group.valid[region]));
    }
  }
  const pct = (value: number) => totalSubject > 0 ? value / totalSubject * 100 : 0;
  const unknown = {
    face: Math.max(0, totalSubject - usable.face - unavailable.face),
    body: Math.max(0, totalSubject - usable.body - unavailable.body),
    hands: Math.max(0, totalSubject - usable.hands - unavailable.hands),
  };
  const hasPositive = regions.some((region) => usable[region] > 0);
  const hasUnknown = regions.some((region) => unknown[region] > 0);
  return {
    total_duration_us: sourceBounds.end_us,
    total_subject_us: totalSubject,
    usable_face_us: usable.face, usable_body_us: usable.body, usable_hand_us: usable.hands,
    unobservable_face_us: unavailable.face, unobservable_body_us: unavailable.body, unobservable_hand_us: unavailable.hands,
    unknown_face_us: unknown.face,
    unknown_body_us: unknown.body,
    unknown_hand_us: unknown.hands,
    usable_face_pct: pct(usable.face), usable_body_pct: pct(usable.body), usable_hand_pct: pct(usable.hands),
    coverage_status: totalSubject === 0 || (!hasPositive && hasUnknown) ? 'unknown' : hasUnknown ? 'partial' : 'measured',
  };
}

export function usableRegionTime(coverage: SubjectRegionCoverage, region: string): number {
  return region === 'face' ? coverage.usable_face_us : region === 'body' ? coverage.usable_body_us : region === 'hands' ? coverage.usable_hand_us : 0;
}

// Use the very same clipped intervals for the rate numerator and denominator.
function eventCoverage(track: Track, observations: Observation[], region: VisibleRegion,
  regionFor: RegionLookup, bounds: TimeIntervalUs, eventDefinitionId?: string) {
  const gaps = intersectIntervals([
    ...track.unobservable_intervals.filter((gap) => gap.region === region).map((gap) => gap.interval),
    ...observations.filter((obs) => eventDefinitionId !== undefined && obs.event_definition_id === eventDefinitionId
      && obs.asset_id === track.asset_id && obs.track_id === track.track_id && obs.review_status !== 'rejected'
      && (obs.state === 'unobservable' || obs.state === 'indeterminate') && regionFor(obs) === region).map((obs) => obs.interval),
  ], bounds);
  const positive = intersectIntervals((track.usable_intervals ?? []).filter((iv) => iv.region === region
    && (eventDefinitionId === undefined || iv.event_definition_ids?.includes(eventDefinitionId))).map((iv) => iv.interval), bounds);
  return { gaps, positive };
}

export function fullyCovered(obs: Observation, tracks: Track[], observations: Observation[], regionFor: RegionLookup): boolean {
  const track = tracks.find(t => t.track_id === obs.track_id && t.asset_id === obs.asset_id);
  const region = regionFor(obs);
  if (!track || !region || track.association_status === 'unverified') return false;
  const { gaps, positive } = eventCoverage(track, observations, region, regionFor, track.interval, obs.event_definition_id);
  return subtractIntervals(positive, gaps).some(iv => iv.start_us <= obs.interval.start_us && iv.end_us >= obs.interval.end_us);
}
