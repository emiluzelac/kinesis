import type { Track, TimeIntervalUs } from './schema';
import { REASON_CODE_LABELS } from './evidenceRules';

type Gap = Track['unobservable_intervals'][number];
const regions = { face: 'Face', body: 'Shoulders', hands: 'Wrists' };

function explanation({ region, reason }: Gap) {
  if (region === 'face' && reason === 'face_not_detected')
    return 'The tracker lost the face points. The face can still be visible in the video.';
  if (region === 'body' && reason === 'insufficient_visible_duration')
    return 'The tracker needs both shoulders to measure their angle. It could not confirm the angle here.';
  if (region === 'hands' && reason === 'hand_inputs_unavailable')
    return 'To measure wrist height, the tracker needs both shoulders and at least one wrist.';
  return REASON_CODE_LABELS[reason];
}

// Keep the individual frame bounds for replay. Sum the union within each
// track and reason so overlapping records never inflate the missing time.
export function measurementGaps(tracks: Track[]) {
  return tracks.flatMap((track) => {
    const groups = new Map<
      string,
      { name: string; detail: string; times: TimeIntervalUs[]; total: number }
    >();
    for (const gap of track.unobservable_intervals) {
      const key = gap.region + '/' + gap.reason;
      if (!groups.has(key))
        groups.set(key, {
          name: regions[gap.region] +
            (gap.region === 'body' && track.tracking?.shoulder_pair === false ? ' · Not tracked' : '') +
            (tracks.length > 1 ? ' · ' + track.local_label : ''),
          detail: explanation(gap),
          times: [],
          total: 0,
        });
      groups.get(key)!.times.push(gap.interval);
    }
    for (const group of groups.values()) {
      let end = 0;
      for (const t of group.times.sort((a, b) => a.start_us - b.start_us)) {
        group.total += Math.max(0, t.end_us - Math.max(t.start_us, end));
        end = Math.max(end, t.end_us);
      }
    }
    return [...groups.values()];
  });
}

export function gapDuration(us: number) {
  if (us < 1000) return 'under 1 ms';
  if (us < 1e6) return Math.round(us / 1000) + ' ms';
  return Number((us / 1e6).toFixed(2)) + ' s';
}
