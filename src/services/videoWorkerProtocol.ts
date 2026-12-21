import type { MediaProperties } from '../domain/schema';
import type { RawMediaPipeFrameDetection } from './mediapipeRuntime';

export interface DecodedAnalysisFrame {
  kind: 'frame';
  timestamp_us: number;
  frame_duration_us: number;
  blur_score: number;
  mean_luminance: number;
  cut_delta: number;
  cut_before: boolean;
  detection: RawMediaPipeFrameDetection | null;
  failure_reason?: string;
  /** Opening picture for local face selection, or pixels for an authorized AU crop. */
  bitmap?: ImageBitmap;
}
export type VideoWorkerEvent =
  | { kind: 'audio-progress'; at: number }
  | { kind: 'conversion'; percent: number }
  | { kind: 'metadata'; properties: MediaProperties }
  | { kind: 'soundtrack'; data: import('../domain/voice').Soundtrack }
  | DecodedAnalysisFrame
  | { kind: 'done'; excerpt?: ArrayBuffer; frame_timestamps_us: number[]; decoded_frames: number; skipped_frames: number; duplicate_timestamps: number }
  | { kind: 'error'; error: string; frame_timestamps_us: number[]; decoded_frames: number; skipped_frames: number; duplicate_timestamps: number };
export type VideoWorkerCommand =
  | { kind: 'start'; blob: Blob; mode: 'probe' | 'analyze' | 'pick-face'; sample_fps?: number; manual_cuts_us?: number[]; include_au_bitmap?: boolean }
  | { kind: 'start'; mode: 'review-copy'; blob: Blob }
  | { kind: 'start'; mode: 'excerpt'; blob: Blob; start: number; end: number }
  | { kind: 'next' };
