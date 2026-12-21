import { useEffect, useRef, useState } from 'react';
import type { AssetGeometryTrack, FrameGeometrySample, FramePage } from '../domain/schema';
import { pageContaining, readFramePage } from '../services/framePages';

// A seek can finish out of order. Only supply data for the exact page requested
// by the currently presented frame. Warm the next page for uninterrupted play.
export function useFramePage(track: AssetGeometryTrack | undefined | null, us: number | null) {
  const pages = track?.pages;
  const page = pages && us !== null ? pageContaining(pages, us) : undefined;
  const next = page && pages ? pages[pages.indexOf(page) + 1] : undefined;
  const cache = useRef(
    new Map<FramePage, { data?: FrameGeometrySample[]; pending: Promise<void>; failed?: boolean }>(),
  );
  const [, refresh] = useState(0);
  useEffect(() => {
    let current = true;
    const entries = cache.current;
    for (const key of entries.keys()) if (key !== page && key !== next) entries.delete(key);
    for (const key of [page, next]) {
      if (!key) continue;
      let entry = entries.get(key);
      if (!entry) {
        const value: { data?: FrameGeometrySample[]; pending: Promise<void>; failed?: boolean } = {
          pending: readFramePage(key).then(
            (data) => {
              value.data = data;
            },
            () => {
              value.failed = true;
            },
          ),
        };
        entries.set(key, value);
        entry = value;
      }
      if (key === page && !entry.data)
        void entry.pending.then(() => {
          if (current) refresh((i) => i + 1);
        });
    }
    return () => {
      current = false;
    };
  }, [page, next]);
  const entry = page && cache.current.get(page);
  return {
    frames: page && track ? { ...track, samples: entry?.data ?? [] } : (track ?? null),
    pending: !!page && !entry?.data && !entry?.failed,
    failed: entry?.failed,
  };
}
