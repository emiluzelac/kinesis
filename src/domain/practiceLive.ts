export type LiveOutcome = 'waiting' | 'target' | 'self' | 'other' | 'overlap' | 'unavailable' | 'stopped';
export interface LiveMark {
  at: number;
  elapsed: number;
  outcome: LiveOutcome;
  checked?: boolean;
}
export function pauseState(
  elapsed: number,
  target: number,
  healthy: boolean,
  voices?: [boolean, boolean],
): LiveOutcome {
  if (!healthy) return 'unavailable';
  if (voices?.[0] && voices?.[1]) return 'overlap';
  if (voices?.[1]) return 'other';
  if (voices?.[0]) return 'self';
  return target > 0 && elapsed >= target ? 'target' : 'waiting';
}
export const liveMessages: Record<LiveOutcome, string> = {
  waiting: 'Leave room for an answer.',
  target: 'Practice time reached.',
  self: 'Your input became active. Review the timing later.',
  other: 'The other input became active. Listen for their answer.',
  overlap: 'Both inputs were active. Check the handoff later.',
  unavailable: 'Timing interrupted. Start a new pause when ready.',
  stopped: 'Timer stopped.',
};
