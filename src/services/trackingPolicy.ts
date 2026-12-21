import type { NormalizedBox, NormalizedPoint } from '../domain/schema';
import { computeBoxIoU } from '../domain/multiPersonTracker';

export const SCAN_PERIOD_MS = 500;
export const SOLO_AFTER = 5;
export const MAX_LIVE_OVERLAY_STALE_MS = 350;

// A busy camera worker intentionally skips frames. Separate worker time from
// actual camera inactivity, or slow model startup can trigger endless resets.
export class LiveCadence {
  private busyMs = 0;
  keepGroup = false;
  interrupted(deltaMs: number) {
    return deltaMs - this.busyMs > MAX_LIVE_OVERLAY_STALE_MS;
  }
  completed(latency: number, reconfigured: boolean) {
    this.busyMs = latency;
    // On slow devices, keep tracking everyone rather than repeatedly rebuilding
    // a graph which takes longer to switch than a fresh result can be shown.
    if (reconfigured && latency >= MAX_LIVE_OVERLAY_STALE_MS) this.keepGroup = true;
  }
}

// Each worker serves just one source. Never use a single-person graph to count people.
export class SceneMode {
  private consecutive = 0;
  private lastScan = -Infinity;
  reset() {
    this.consecutive = 0;
    this.lastScan = -Infinity;
  }
  get solo() {
    return this.consecutive >= SOLO_AFTER;
  }
  scan(ms: number) {
    return !this.solo || ms - this.lastScan >= SCAN_PERIOD_MS;
  }
  observe(ms: number, people: number) {
    this.lastScan = ms;
    this.consecutive = people === 1 ? this.consecutive + 1 : 0;
  }
}

// Only the graph clock is quantized. Evidence and display always use the original PTS.
export function videoStamp(timestampUs: number, previousMs: number) {
  return Math.max(previousMs + 1, Math.round(timestampUs / 1000));
}

interface FaceWindow {
  width: number;
  height: number;
  left: number;
  top: number;
  size: number;
}
export function faceWindow(pose: NormalizedPoint[], width: number, height: number): FaceWindow | null {
  const nose = pose[0];
  if (!nose || !(nose.x >= 0 && nose.x <= 1 && nose.y >= 0 && nose.y <= 1 && (nose.visibility ?? 0) >= 0.55))
    return null;
  const size = Math.round(Math.min(width, height, Math.max(96, Math.max(width, height) * 0.3125)));
  if (size < 64) return null;
  const start = (at: number, length: number) =>
    Math.max(0, Math.min(length - size, Math.round(at * length - size / 2)));
  return { width, height, size, left: start(nose.x, width), top: start(nose.y, height) };
}

export function placeFace(p: NormalizedPoint, window: FaceWindow): NormalizedPoint {
  const { width, height, size, left, top } = window;
  return { x: (left + p.x * size) / width, y: (top + p.y * size) / height, z: ((p.z ?? 0) * size) / width };
}

export function nearFace(box: NormalizedBox, nose: NormalizedPoint) {
  return (
    Math.abs(box.x + box.w / 2 - nose.x) < box.w * 0.68 && Math.abs(box.y + box.h / 2 - nose.y) < box.h * 0.68
  );
}

export function acceptFace(
  box: NormalizedBox,
  nose: NormalizedPoint,
  noses: NormalizedPoint[],
  known: NormalizedBox[],
) {
  return (
    nearFace(box, nose) &&
    noses.filter((n) => nearFace(box, n)).length === 1 &&
    !known.some((b) => computeBoxIoU(b, box) > 0.25 || nearFace(b, nose))
  );
}
