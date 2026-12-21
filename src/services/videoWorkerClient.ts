import type { VideoWorkerCommand, VideoWorkerEvent } from './videoWorkerProtocol';

/** One worker per source, one frame in flight. Aborting terminates decoding and synchronous model work. */
export async function* videoWorkerEvents(
  start: Extract<VideoWorkerCommand, { kind: 'start' }>,
  signal?: AbortSignal,
): AsyncGenerator<VideoWorkerEvent> {
  if (signal?.aborted) throw new DOMException('Video analysis cancelled.', 'AbortError');
  if (typeof Worker === 'undefined') throw new Error('This browser does not support a video analysis worker.');
  const worker = new Worker(new URL('./videoAnalysis.worker.ts', import.meta.url), { type: 'module' });
  const queue: VideoWorkerEvent[] = [];
  let wake: (() => void) | null = null;
  let failure: Error | null = null;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  const resume = () => { const resolve = wake; wake = null; resolve?.(); };
  const resetDeadline = () => {
    clearTimeout(deadline);
    deadline = setTimeout(() => { failure = new Error('Video worker exceeded its 60-second response deadline.'); worker.terminate(); resume(); }, 60_000);
  };
  const abort = () => {
    failure = new DOMException('Video analysis cancelled.', 'AbortError');
    worker.terminate(); resume();
  };
  signal?.addEventListener('abort', abort, { once: true });
  worker.onmessage = ({ data }: MessageEvent<VideoWorkerEvent>) => {
    clearTimeout(deadline);
    queue.push(data);
    if (data.kind === 'audio-progress' || data.kind === 'metadata' || data.kind === 'soundtrack' || data.kind === 'conversion') resetDeadline();
    resume();
  };
  worker.onerror = (event) => { failure = new Error(event.message || 'Video worker failed.'); resume(); };
  worker.onmessageerror = () => { failure = new Error('Video worker message could not be decoded.'); resume(); };
  try {
    resetDeadline();
    worker.postMessage(start);
    while (true) {
      if (failure) throw failure;
      if (queue.length === 0) { await new Promise<void>((resolve) => { wake = resolve; }); continue; }
      const event = queue.shift()!;
      yield event;
      if (event.kind === 'done' || event.kind === 'error') return;
      if (event.kind === 'frame') {
        if (signal?.aborted) throw new DOMException('Video analysis cancelled.', 'AbortError');
        resetDeadline();
        worker.postMessage({ kind: 'next' } satisfies VideoWorkerCommand);
      }
    }
  } finally {
    clearTimeout(deadline); signal?.removeEventListener('abort', abort); worker.terminate();
    for (const event of queue) if (event.kind === 'frame') event.bitmap?.close();
  }
}

/** Reuse the isolated decoder bundle. Cancellation terminates the transcoder. */
export async function makeExcerpt(blob: Blob, start: number, end: number, signal: AbortSignal) {
  for await (const event of videoWorkerEvents({ kind: 'start', mode: 'excerpt', blob, start, end }, signal)) {
    if (event.kind === 'error') throw new Error(event.error);
    if (event.kind === 'done' && event.excerpt) return event.excerpt;
  }
  throw new Error('No excerpt was produced.');
}

export async function makeCameraCopy(blob: Blob, signal: AbortSignal, progress: (percent: number) => void) {
  for await (const event of videoWorkerEvents({ kind: 'start', mode: 'review-copy', blob }, signal)) {
    if (event.kind === 'error') throw new Error(event.error);
    if (event.kind === 'conversion') progress(event.percent);
    if (event.kind === 'done' && event.excerpt) return event.excerpt;
  }
  throw new Error('No review copy was produced.');
}
