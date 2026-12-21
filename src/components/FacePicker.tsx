import { useEffect, useRef, useState } from 'react';
import { associateAnatomyToPersons } from '../domain/multiPersonTracker';
import type { NormalizedBox } from '../domain/schema';
import { loadMediaBlobFromIndexedDB } from '../services/localStore';
import { videoWorkerEvents } from '../services/videoWorkerClient';
import { Button, Dialog, DialogPanel, DialogTitle } from './ui';
import { UnreadLinear } from '@emiluzelac/icona';

export function FacePicker({ assetId, changing, onClose, onChoose }: {
  assetId: string;
  changing: boolean;
  onClose: () => void;
  onChoose: (box: NormalizedBox | null) => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [faces, setFaces] = useState<NormalizedBox[]>([]);
  const [selected, setSelected] = useState<NormalizedBox>();
  const [error, setError] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function preview() {
      const blob = await loadMediaBlobFromIndexedDB(assetId);
      if (!blob) throw new Error('Attach the original video to choose a face.');
      // Use the same decoded pixels, rotation and detector as the analysis.
      for await (const event of videoWorkerEvents({ kind: 'start', mode: 'pick-face', blob }, signal)) {
        if (event.kind === 'error') throw new Error(event.error);
        if (event.kind !== 'frame') continue;
        const { bitmap, detection } = event;
        try {
          if (signal.aborted) return;
          const el = canvas.current;
          const ctx = el?.getContext('2d');
          if (!el || !ctx || !bitmap || !detection)
            throw new Error(event.failure_reason ?? 'Could not open the first frame.');
          el.width = bitmap.width;
          el.height = bitmap.height;
          ctx.drawImage(bitmap, 0, 0);
          const boxes = associateAnatomyToPersons(detection).flatMap(person => person.face_box ?? []);
          if (!boxes.length) throw new Error('No face found. Choose a clip that starts with a clear view of the person.');
          setFaces(boxes.sort((a, b) => a.x - b.x));
          return;
        } finally { bitmap?.close(); }
      }
      throw new Error('Could not decode the opening frame.');
    }
    preview().catch(e => { if (!signal.aborted) setError(e.message); });
    return () => controller.abort();
  }, [assetId]);

  return (
    <Dialog open onClose={onClose}>
      <DialogPanel className="max-w-2xl p-4 sm:p-6">
        <div>
          <DialogTitle>Track one person</DialogTitle>
          <p className="mt-1 text-sm text-muted-foreground">
            Choose a face in the opening frame. Only that person’s movements will appear in the new review.
          </p>
        </div>
        <div className="relative overflow-hidden rounded-xl bg-black">
          <canvas ref={canvas} className="block w-full" aria-label="Opening frame" />
          {!faces.length && (
            <p role="status" className="absolute inset-0 grid place-items-center p-3 text-center text-sm text-white">
              {error || 'Finding faces on this device…'}
            </p>
          )}
          {faces.map((face, i) => (
            <button key={i} type="button" className="face-choice"
              aria-label={`Select face ${i + 1}`} aria-pressed={selected === face}
              style={{ left: face.x * 100 + '%', top: face.y * 100 + '%', width: face.w * 100 + '%', height: face.h * 100 + '%' }}
              onClick={() => setSelected(face)}>
              <span>{selected === face ? <UnreadLinear size={16} /> : i + 1}</span>
            </button>
          ))}
        </div>
        <p className="text-sm text-muted-foreground">
          Tracking pauses if the face disappears and ends at a cut, a crossing or a gap over two seconds.
          Audio and transcripts still cover the whole recording.
        </p>
        <div className="flex flex-wrap items-center justify-end gap-2">
          {changing && <Button variant="outline" className="mr-auto" onClick={() => onChoose(null)}>Track everyone</Button>}
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button disabled={!selected} onClick={() => selected && onChoose(selected)}>Analyze selection</Button>
        </div>
      </DialogPanel>
    </Dialog>
  );
}
