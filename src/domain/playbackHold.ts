export interface PlaybackHoldInput {
  /** Whether playback is already held. Releasing needs a longer lead than holding. */
  holding: boolean;
  positionUs: number;
  /** End of the last tracked frame. */
  readyUs: number;
  durationUs: number;
  /** Duration of the last tracked frame. */
  frameUs: number;
  rate: number;
}

/**
 * Tracking can run slower than playback. Hold the video just before it passes the last tracked
 * frame, then wait for about two seconds of tracked video so it does not stop on every frame.
 */
export function holdForTracking({ holding, positionUs, readyUs, durationUs, frameUs, rate }: PlaybackHoldInput): boolean {
  if (readyUs >= durationUs - Math.max(frameUs, 1)) return false;
  const lead = readyUs - positionUs;
  return lead < (holding ? 2_000_000 : Math.max(150_000, 2 * frameUs)) * rate;
}
