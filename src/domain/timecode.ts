import type { SourceRelationship, TimeIntervalUs } from './schema';

export const US_PER_MS = 1_000;
export const US_PER_SEC = 1_000_000;
export const US_PER_MIN = 60_000_000;

/**
 * Validates a half-open interval [start_us, end_us) with integer microsecond bounds.
 */
export function isValidInterval(interval: TimeIntervalUs): boolean {
  return (
    Number.isInteger(interval.start_us) &&
    Number.isInteger(interval.end_us) &&
    interval.start_us >= 0 &&
    interval.end_us > interval.start_us
  );
}

export function intervalDurationUs(interval: TimeIntervalUs): number {
  if (!isValidInterval(interval)) return 0;
  return interval.end_us - interval.start_us;
}

export function secondsToUs(sec: number): number {
  if (!Number.isFinite(sec) || sec < 0) return 0;
  return Math.round(sec * US_PER_SEC);
}

export function usToSeconds(us: number): number {
  if (!Number.isFinite(us) || us < 0) return 0;
  return us / US_PER_SEC;
}

/** Offsets are signed durations, unlike nonnegative source timestamps. */
export function signedSecondsToUs(seconds: number): number {
  if (!Number.isFinite(seconds) || !Number.isSafeInteger(Math.round(seconds * US_PER_SEC))) throw new Error('Offset must be a finite number of seconds within the supported range.');
  return Math.round(seconds * US_PER_SEC);
}

export function signedUsToSeconds(microseconds: number): number {
  if (!Number.isSafeInteger(microseconds)) throw new Error('Offset must be an integer number of microseconds.');
  return microseconds / US_PER_SEC;
}

/** Stored mapping: target = source * (1 + drift_ppm / 1e6) + offset_us. */
export function mapRelationshipTimeUs(relationship: SourceRelationship | undefined, fromAssetId: string, toAssetId: string, timeUs: number): number | null {
  if (!relationship || relationship.sync_offset_us === null || !Number.isFinite(timeUs)) return null;
  const offset = relationship.sync_offset_us;
  const scale = 1 + (relationship.sync_drift_ppm ?? 0) / 1_000_000;
  if (!Number.isSafeInteger(offset) || !Number.isFinite(scale) || scale <= 0) return null;
  if (relationship.source_asset_id === fromAssetId && relationship.target_asset_id === toAssetId) return Math.round(timeUs * scale + offset);
  if (relationship.target_asset_id === fromAssetId && relationship.source_asset_id === toAssetId) return Math.round((timeUs - offset) / scale);
  return null;
}

/**
 * Formats integer microseconds as HH:MM:SS.mmm (tabular timecode).
 */
export function formatTimecodeUs(us: number): string {
  const safe = Math.max(0, Math.round(us));
  const totalMs = Math.floor(safe / US_PER_MS);
  const ms = totalMs % 1000;
  const totalSec = Math.floor(totalMs / 1000);
  const sec = totalSec % 60;
  const totalMin = Math.floor(totalSec / 60);
  const min = totalMin % 60;
  const hrs = Math.floor(totalMin / 60);

  const hh = String(hrs).padStart(2, '0');
  const mm = String(min).padStart(2, '0');
  const ss = String(sec).padStart(2, '0');
  const mmm = String(ms).padStart(3, '0');
  return `${hh}:${mm}:${ss}.${mmm}`;
}

export function formatIntervalUs(interval: TimeIntervalUs): string {
  return `[${formatTimecodeUs(interval.start_us)}, ${formatTimecodeUs(interval.end_us)})`;
}

export function formatDurationCompactUs(us: number): string {
  const sec = us / US_PER_SEC;
  if (sec < 60) {
    return `${sec.toFixed(2)} s`;
  }
  const mins = Math.floor(sec / 60);
  const rem = sec - mins * 60;
  return `${mins}m ${rem.toFixed(1)}s`;
}

/**
 * Computes the union duration (in integer microseconds) of a set of half-open intervals.
 * Prevents double-counting overlapping unobservable or usable intervals.
 */
export function unionDurationUs(intervals: TimeIntervalUs[], clampMaxUs?: number): number {
  const valid = intervals
    .map((iv) => ({
      start_us: Math.max(0, Math.round(iv.start_us)),
      end_us:
        clampMaxUs !== undefined
          ? Math.min(Math.round(clampMaxUs), Math.round(iv.end_us))
          : Math.round(iv.end_us),
    }))
    .filter((iv) => iv.end_us > iv.start_us)
    .sort((a, b) => a.start_us - b.start_us);

  if (valid.length === 0) return 0;

  let mergedStart = valid[0].start_us;
  let mergedEnd = valid[0].end_us;
  let total = 0;

  for (let i = 1; i < valid.length; i++) {
    const cur = valid[i];
    if (cur.start_us <= mergedEnd) {
      mergedEnd = Math.max(mergedEnd, cur.end_us);
    } else {
      total += mergedEnd - mergedStart;
      mergedStart = cur.start_us;
      mergedEnd = cur.end_us;
    }
  }
  total += mergedEnd - mergedStart;
  return total;
}

/**
 * Checks whether a half-open interval crosses any shot boundary cut.
 * Events must never be interpolated across camera cuts.
 */
export function crossesShotBoundary(
  interval: TimeIntervalUs,
  shotBoundaryTimestampsUs: number[],
): boolean {
  return shotBoundaryTimestampsUs.some(
    (cutUs) => cutUs > interval.start_us && cutUs < interval.end_us,
  );
}

/**
 * Returns whether two half-open intervals [a.start, a.end) and [b.start, b.end) overlap.
 */
export function intervalsOverlap(a: TimeIntervalUs, b: TimeIntervalUs): boolean {
  return a.start_us < b.end_us && b.start_us < a.end_us;
}

/** Convert two pairs of matching source and target times to the existing affine clock. */
export function alignAnchors(anchors:string[],sourceUs:number,targetUs:number,uncertaintyMs:number|null){
 if(anchors.length!==4||anchors.some(x=>!x.trim())||uncertaintyMs===null||!Number.isFinite(uncertaintyMs)||uncertaintyMs<0)
 throw Error('Enter all four matching times and your uncertainty estimate.');
 const [a,b,c,d]=anchors.map(v=>signedSecondsToUs(Number(v)));
 if(Math.min(a,b)<0||c>sourceUs||d>targetUs||c-a<=uncertaintyMs*2000||d-b<=uncertaintyMs*2000)
 throw Error('Use two distinct moments in order and within both recordings. Separate them by more than twice the uncertainty.');
 const scale=(d-b)/(c-a);
 const offset=Math.round(b-a*scale);
 if(!Number.isSafeInteger(offset))throw Error('These times cannot be aligned.');
 return {offset,ppm:(scale-1)*1e6}
}
