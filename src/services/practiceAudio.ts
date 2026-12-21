import { second, type AudioData } from '../domain/practice';
import type { Asset } from '../domain/schema';
import { loadMediaBlobFromIndexedDB } from './localStore';
import { computeBlobSha256 } from './mediaDecoder';
import type { AudioRequest, AudioResult } from './practiceAudio.worker';

export async function original(asset: Asset) {
  const blob =
    asset.replayable &&
    asset.retention_status === 'retained' &&
    (await loadMediaBlobFromIndexedDB(asset.asset_id));
  if (!blob || (await computeBlobSha256(blob)) !== asset.content_hash)
    throw Error('Replay unavailable. Attach the matching original to continue.');
  return blob;
}
export function request<T>(
  worker: Worker,
  data: unknown,
  signal: AbortSignal,
  transfer: Transferable[] = [],
) {
  return new Promise<T>((resolve, reject) => {
    const cancel = () => reject(new DOMException('Canceled', 'AbortError'));
    signal.throwIfAborted();
    signal.addEventListener('abort', cancel, { once: true });
    worker.onmessage = (e) => (e.data.error ? reject(Error(e.data.error)) : resolve(e.data));
    worker.onerror = () =>
      reject(Error('The local worker stopped. Try a shorter recording or mark turns manually.'));
    worker.postMessage(data, transfer);
  }).finally(() => worker.terminate());
}
function audio(data: AudioRequest, signal: AbortSignal) {
  return request<AudioResult>(
    new Worker(new URL('./practiceAudio.worker.ts', import.meta.url), { type: 'module' }),
    data,
    signal,
  );
}
export async function sample(
  asset: Asset,
  start: number,
  seconds: number,
  signal: AbortSignal,
  channel?: 0 | 1,
) {
  const end = Math.min(asset.media_properties.duration_us, start + seconds * second);
  if (end - start < 0.2 * second) throw Error('Move the playhead away from the end of the recording.');
  const result = await audio({ blob: await original(asset), start, end, mode: 'sample', channel }, signal);
  return { pcm: result.pcm!, end, bins: result.mix };
}
export async function measureAudio(
  asset: Asset,
  previous: AudioData | undefined,
  signal: AbortSignal,
  save: (data: AudioData) => Promise<void>,
) {
  const blob = await original(asset);
  const duration = asset.media_properties.duration_us;
  let data: AudioData =
    previous && !previous.complete
      ? previous
      : { id: crypto.randomUUID(), mix: [], source: '', through: 0, complete: false };
  while (data.through < duration) {
    signal.throwIfAborted();
    // 1s pre-roll warms the detector. Retain each source interval only once.
    const start = Math.max(0, data.through - second);
    const end = Math.min(duration, data.through + 60 * second);
    const chunk = await audio({ blob, start, end, mode: 'measure' }, signal);
    const append = (a: AudioData['mix'] = [], b: AudioData['mix']) =>
      a.concat(b.filter((bin) => bin.start_us >= data.through));
    if (data.through > 0 && data.source !== chunk.source)
      throw Error('Audio channels changed. Analyze a shorter clip with consistent timing.');
    data = {
      ...data,
      source: chunk.source,
      mix: append(data.mix, chunk.mix),
      pair: chunk.pair
        ? [append(data.pair?.[0], chunk.pair[0]), append(data.pair?.[1], chunk.pair[1])]
        : undefined,
      through: end,
      complete: end === duration,
    };
    if (data.complete && !data.mix.length)
      throw Error('No measurable audio. You can still mark turns manually.');
    signal.throwIfAborted();
    await save(data);
  }
}
