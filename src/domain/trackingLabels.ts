import type { SubjectRegionCoverage } from './coverage';
import type { Track, TrackedPersonFrame } from './schema';

export function hasShoulderPair(person?: TrackedPersonFrame) {
  const pose = person?.pose_landmarks;
  return !!pose?.[11] && !!pose[12];
}

export function shoulderLabel(pair: boolean, degrees: number | null) {
  if (!pair) return 'Not tracked';
  if (degrees === null) return 'Unclear';
  return Math.round(degrees) < 6 ? 'Nearly level' : 'Tilted';
}

export function handLabel(count: number, clear: boolean) {
  if (!count) return 'None tracked';
  if (!clear) return 'Unclear';
  return count === 1 ? 'One tracked' : 'Two tracked';
}

type Coverage = Pick<SubjectRegionCoverage, 'usable_face_us' | 'usable_body_us' | 'usable_hand_us' | 'total_subject_us'>;

// Wrist elevation uses pose points. Only the separate hand detector can
// establish time with a tracked hand. Older snapshots have only wrist time.
export function coverageRows(coverage: Coverage, tracks: Track[], format: (us: number) => string) {
  const total = coverage.total_subject_us;
  const row = (label: string, us: number, missing: string) => ({
    label, duration: us ? format(us) : missing, fraction: us / Math.max(1, total),
  });
  const measured = tracks.filter(t => t.association_status !== 'unverified' && t.association_status !== 'crossing_unresolved');
  const pair = measured.some(t => t.tracking?.shoulder_pair);
  const rows = [
    row('Face', coverage.usable_face_us, 'No data'),
    row('Shoulders', coverage.usable_body_us, measured.length ? shoulderLabel(pair, null) : 'No data'),
  ];
  // Linked views can overlap. Never add per-track hand times across a
  // shorter, deduplicated subject interval.
  const handTime = measured.reduce((n, t) => n + (t.tracking?.hand_us ?? 0), 0);
  const span = measured.reduce((n, t) => n + t.interval.end_us - t.interval.start_us, 0);
  const known = measured.length > 0 && measured.every(t => t.tracking) && (handTime === 0 || span === total);
  if (known) rows.push(row('Hands', handTime, handLabel(0, true)));
  if (!known || handTime > 0 || coverage.usable_hand_us > 0)
    rows.push(row('Wrists', coverage.usable_hand_us, 'No data'));
  return rows;
}
