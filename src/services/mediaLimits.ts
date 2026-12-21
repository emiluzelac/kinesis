// Conservative local guardrails for the in-memory analyzer. These are software
// limits, not a claim that every device can process the largest allowed input.
export const MiB = 1024 * 1024;
export const MAX_SOURCE_BYTES = 512 * MiB;
export const MAX_PACKETS = 180_000;
// Larger runs store replay geometry in independent pages. The remaining cap
// bounds in-memory timeline and signal extraction, even with a single long shot.
export const MAX_ANALYSIS_FRAMES = 54_000;
export const MAX_TRACKED_SAMPLES = 72_000;
export const MAX_TRACKING_US = 1_800_000_000;
// Faster analysis: recordings longer than this are analyzed at this many frames a second unless
// the person asks for every frame. Measured on a 1080p clip, it takes about a third less time.
export const FAST_ABOVE_US = 120_000_000;
export const FAST_FPS = 15;
// An analyzed frame may stand for the time until the next one only up to this long.
export const HOLD_LIMIT_US = 100_000;
/** The rate to analyze at, or undefined for every frame. */
export function analysisRate(durationUs: number, everyFrame: boolean, nativeFps?: number | null): number | undefined {
  if (everyFrame || durationUs <= FAST_ABOVE_US) return undefined;
  // Nothing is gained on a recording already filmed at about this rate.
  return nativeFps && nativeFps <= FAST_FPS * 1.2 ? undefined : FAST_FPS;
}
export function usePages(frames: number) { return frames > 1200; }
export function offerExcerpt(frames: number, duration: number) {
  return frames > 9_000 || duration > 900_000_000;
}

export function validateDimensions(width: number, height: number) {
  if (width * height > 4096 * 2160 || Math.max(width,height) > 4096 || Math.max(width/height, height/width) > 8) {
    throw new Error('This resolution or aspect ratio exceeds the local decoder limits. Use a smaller source.');
  }
}

export function checkFrameBudget(frames: number) {
  if (frames > MAX_ANALYSIS_FRAMES) throw new Error('This recording exceeds the 54,000 frame limit for local analysis. Select a shorter excerpt. Manual coding remains available.');
}

export async function checkStorageHeadroom(bytes: number) {
  const estimate = await navigator.storage?.estimate?.().catch(() => undefined);
  if (estimate?.quota && estimate.usage !== undefined && estimate.quota - estimate.usage < bytes + 4 * MiB) {
    throw new Error('Insufficient local storage for this operation. Back up your work and free space before retrying.');
  }
}
