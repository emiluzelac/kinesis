import { sha256 } from '@noble/hashes/sha2.js';
import type { MediaProperties, NormalizedBox } from '../domain/schema';
import { videoWorkerEvents } from './videoWorkerClient';

// Bound the source read even when a browser supplies a disk-backed File.
export async function computeBlobSha256(blob: Blob): Promise<string> {
  const digest = sha256.create();
  const chunk = 2 * 1024 * 1024;
  for (let start = 0; start < blob.size; start += chunk) {
    digest.update(new Uint8Array(await blob.slice(start, start + chunk).arrayBuffer()));
  }
  return Array.from(digest.digest(), b => b.toString(16).padStart(2, '0')).join('');
}

/** Inspect source video packets in a dedicated worker; missing dimensions/duration are errors, never defaults. */
export async function probeVideoBlob(blob: Blob, signal?: AbortSignal): Promise<MediaProperties> {
  let properties: MediaProperties | null = null;
  for await (const event of videoWorkerEvents({ kind: 'start', mode: 'probe', blob }, signal)) {
    if (event.kind === 'metadata') properties = event.properties;
    if (event.kind === 'error') throw new Error(event.error);
  }
  if (!properties) throw new Error('No verified video metadata was returned.');
  return properties;
}

export interface DisplayRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * Computes the exact rendered content rectangle for an object-contain media element
 * inside a container so overlay coordinates match resizing, rotation, and mirroring.
 */
export function computeContainedMediaRect(
  containerWidth: number,
  containerHeight: number,
  mediaWidth: number,
  mediaHeight: number,
  rotationDeg: 0 | 90 | 180 | 270 = 0,
): DisplayRect {
  const effectiveW = rotationDeg === 90 || rotationDeg === 270 ? mediaHeight : mediaWidth;
  const effectiveH = rotationDeg === 90 || rotationDeg === 270 ? mediaWidth : mediaHeight;

  if (effectiveW <= 0 || effectiveH <= 0 || containerWidth <= 0 || containerHeight <= 0) {
    return { left: 0, top: 0, width: containerWidth, height: containerHeight };
  }

  const containerAspect = containerWidth / containerHeight;
  const mediaAspect = effectiveW / effectiveH;

  if (mediaAspect > containerAspect) {
    const width = containerWidth;
    const height = containerWidth / mediaAspect;
    return { left: 0, top: (containerHeight - height) / 2, width, height };
  }
  const height = containerHeight;
  const width = containerHeight * mediaAspect;
  return { left: (containerWidth - width) / 2, top: 0, width, height };
}

/**
 * Maps a normalized [0, 1] bounding box into display pixel coordinates, accounting
 * for mirroring and object-contain letterboxing.
 */
export function mapNormalizedBoxToDisplay(
  box: NormalizedBox,
  mediaRect: DisplayRect,
  mirrored: boolean,
): DisplayRect {
  const xNorm = mirrored ? 1 - (box.x + box.w) : box.x;
  return {
    left: mediaRect.left + xNorm * mediaRect.width,
    top: mediaRect.top + box.y * mediaRect.height,
    width: box.w * mediaRect.width,
    height: box.h * mediaRect.height,
  };
}

/** Demuxing alone does not establish that the browser's player can show a picture. */
export async function verifyPlayback(blob: Blob, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const player = document.createElement('video');
  const url = URL.createObjectURL(blob);
  let cleanup = () => {};
  try {
    player.preload = 'auto';
    player.muted = true;
    player.playsInline = true;
    await new Promise<void>((resolve, reject) => {
      const fail = () => reject(new Error('This browser could not play the video. Export it as an H.264 MP4 or a VP8 or VP9 WebM and try again.'));
      const abort = () => reject(signal?.reason);
      const timeout = setTimeout(fail, 20000);
      player.onerror = fail;
      player.onloadeddata = () => player.videoWidth && player.videoHeight ? resolve() : fail();
      signal?.addEventListener('abort', abort, { once: true });
      cleanup = () => {
        clearTimeout(timeout);
        signal?.removeEventListener('abort', abort);
        player.onloadeddata = player.onerror = null;
      };
      player.src = url;
    });
  } finally {
    cleanup();
    player.removeAttribute('src');
    player.load();
    URL.revokeObjectURL(url);
  }
}
