export interface SessionToken {
  readonly generation: number;
  readonly signal: AbortSignal;
}

/** Prevents work from a cancelled or replaced session from acquiring resources. */
export class SessionLifecycle {
  private generation = 0;
  private controller: AbortController | null = null;

  begin(): SessionToken {
    this.cancel();
    this.controller = new AbortController();
    return { generation: this.generation, signal: this.controller.signal };
  }

  isCurrent(token: SessionToken): boolean {
    return token.generation === this.generation && !token.signal.aborted;
  }

  cancel(): void {
    this.generation += 1;
    this.controller?.abort();
    this.controller = null;
  }
}

export function stopMediaTracks(stream: Pick<MediaStream, 'getTracks'> | null): void {
  for (const track of stream?.getTracks() ?? []) {
    try {
      track.stop();
    } catch {
      // One failed track must not prevent releasing other camera/microphone tracks.
    }
  }
}

/** getUserMedia is not abortable: release a late permission result immediately. */
export async function acquireMediaForSession(
  request: () => Promise<MediaStream>,
  signal: AbortSignal,
): Promise<MediaStream> {
  if (signal.aborted) throw new DOMException('Capture was cancelled.', 'AbortError');
  const stream = await request();
  if (signal.aborted) {
    stopMediaTracks(stream);
    throw new DOMException('Capture was cancelled.', 'AbortError');
  }
  return stream;
}

/** The deadline includes the final data/stop event, not just MediaRecorder.stop(). */
export function finishRecording(
  recorder: MediaRecorder,
  chunks: Blob[],
  signal: AbortSignal,
  deadlineMs = 5000,
): Promise<Blob> {
  return new Promise((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let settled = false;
    const cleanup = () => {
      if (timer !== undefined) clearTimeout(timer);
      recorder.removeEventListener('stop', onStop);
      recorder.removeEventListener('error', onError);
      signal.removeEventListener('abort', onAbort);
    };
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (error) reject(error);
      else if (!chunks.some((chunk) => chunk.size > 0)) reject(new Error('The recorder produced no media bytes.'));
      else resolve(new Blob(chunks, { type: recorder.mimeType || 'video/webm' }));
    };
    const onStop = () => finish();
    const onError = () => finish(new Error('The browser recorder failed before the recording was finalized.'));
    const onAbort = () => finish(new DOMException('Capture was cancelled.', 'AbortError'));
    if (signal.aborted) { onAbort(); return; }
    recorder.addEventListener('stop', onStop);
    recorder.addEventListener('error', onError);
    signal.addEventListener('abort', onAbort, { once: true });
    timer = setTimeout(() => finish(new Error('The browser did not finalize the recording before the deadline.')), deadlineMs);
    try {
      if (recorder.state === 'inactive') finish();
      else recorder.stop();
    } catch (error) {
      finish(error instanceof Error ? error : new Error('Failed to stop the recorder.'));
    }
  });
}
