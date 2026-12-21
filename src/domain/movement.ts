import type { FrameGeometrySample, NormalizedPoint, TrackedPersonFrame } from './schema';

// Display choices. They set how tall a bar looks and are not movement detections.
const COMPARE_US = 150_000;
const MAX_GAP_US = 600_000;
const STILL = 0.25; // head widths per second, below which landmark jitter dominates
const FULL = 3;

type Frame = { at: number; shot: string; person: TrackedPersonFrame };
type Shape = { width: number; height: number };

// The pose model guesses cropped joints near the edge, often with high visibility. Those wobble.
const EDGE = 0.04;
const usable = (p?: NormalizedPoint) =>
  !!p &&
  (p.visibility ?? 1) >= 0.55 &&
  Math.min(p.x, 1 - p.x, p.y, 1 - p.y) >= EDGE;

/** Mean distance between matching points, in source pixels. */
function drift(a: NormalizedPoint[] | null, b: NormalizedPoint[] | null, shape: Shape, indices?: number[]) {
  if (!a || !b) return null;
  let sum = 0,
    count = 0;
  for (const i of indices ?? a.keys()) {
    if (!usable(a[i]) || !usable(b[i])) continue;
    sum += Math.hypot((a[i].x - b[i].x) * shape.width, (a[i].y - b[i].y) * shape.height);
    count++;
  }
  return count ? sum / count : null;
}

/** Head widths per second for the busiest of the face, shoulders and hands. null means nothing was comparable. */
function speed(before: Frame, now: Frame, shape: Shape): number | null {
  const a = before.person,
    b = now.person;
  const shoulders = b.pose_landmarks?.slice(11, 13) ?? [];
  const head = b.face_box
    ? b.face_box.w * shape.width
    : shoulders.length === 2 && shoulders.every(usable)
      ? Math.hypot(
          (shoulders[0].x - shoulders[1].x) * shape.width,
          (shoulders[0].y - shoulders[1].y) * shape.height,
        ) / 2.5
      : 0;
  if (head < 1) return null;
  const moves = [
    drift(a.face_landmarks, b.face_landmarks, shape),
    drift(a.pose_landmarks, b.pose_landmarks, shape, [11, 12]),
    // Hand points are steadier than pose wrists, so wrists only stand in for undetected hands.
    ...(b.hand_landmarks?.length
      ? []
      : [15, 16].map((i) => drift(a.pose_landmarks, b.pose_landmarks, shape, [i]))),
    // Detection order can swap between frames, so compare each hand with the nearest earlier one.
    ...(b.hand_landmarks ?? []).map((hand) => {
      const distances = (a.hand_landmarks ?? [])
        .map((old) => drift(old, hand, shape))
        .filter((d): d is number => d !== null);
      return distances.length ? Math.min(...distances) : null;
    }),
  ].filter((d): d is number => d !== null);
  return moves.length ? Math.max(...moves) / head / ((now.at - before.at) / 1e6) : null;
}

/**
 * Relative movement per slice of the recording, from 0 (still) to 1.
 * null means it was not measured: nobody tracked, a failed frame, an unresolved crossing or a cut.
 * Landmarks are image positions, so a moving camera also counts as movement.
 */
export function movementActivity(
  samples: readonly FrameGeometrySample[],
  durationUs: number,
  shape: Shape,
  trackIds: string[] | null = null,
  slices = Math.max(1, Math.min(240, Math.ceil(durationUs / 100_000))),
  record?: (track: string, slice: number, level: number) => void,
): (number | null)[] {
  const result = new Array<number | null>(slices).fill(null);
  if (durationUs <= 0) return result;
  const history = new Map<string, Frame[]>();
  for (const sample of samples) {
    if (sample.sample_status && sample.sample_status !== 'processed') continue;
    const at = sample.timestamp_us;
    for (const person of sample.persons) {
      if (person.association_status === 'crossing_unresolved') continue;
      if (trackIds && !trackIds.includes(person.track_id)) continue;
      const now: Frame = { at, shot: sample.shot_id, person };
      const past = (history.get(person.track_id) ?? []).filter(
        (f) => f.shot === now.shot && at - f.at <= MAX_GAP_US,
      );
      // The latest frame far enough back to rise above jitter.
      const before = past.filter((f) => at - f.at >= COMPARE_US).at(-1);
      const from = past.at(-1)?.at;
      history.set(person.track_id, [...past, now]);
      if (!before || from === undefined) continue;
      const rate = speed(before, now, shape);
      if (rate === null) continue;
      const level = rate < STILL ? 0 : Math.min(1, Math.sqrt(rate / FULL));
      // Slices are filled by the time between frames, so slow frame rates leave no false gaps.
      const first = Math.floor((from / durationUs) * slices);
      const last = Math.min(slices - 1, Math.ceil((at / durationUs) * slices) - 1);
      for (let i = first; i <= last; i++) {
        result[i] = Math.max(result[i] ?? 0, level);
        record?.(person.track_id, i, level);
      }
    }
  }
  return result;
}
