import { useEffect, useRef } from 'react';
import { FaceSignal, BodySignal, HandSignal } from './SignalIcons';
import { paintTracking, type Layers } from './trackingInk';

export const previewLayers = [
  ['face', 'Face', FaceSignal],
  ['body', 'Body', BodySignal],
  ['hands', 'Hands', HandSignal],
] as const;

// The image and canvas share the same intrinsic dimensions and crop. The
// landmarks come from a single offline run, independent of any active session.
export function TrackingStill({
  src,
  alt,
  width,
  height,
  landmarks,
  layers,
}: {
  src: string;
  alt: string;
  width: number;
  height: number;
  landmarks: Parameters<typeof paintTracking>[2][number];
  layers: Layers;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const ctx = canvas.current?.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(2, 0, 0, 2, 0, 0);
    ctx.clearRect(0, 0, width / 2, height / 2);
    paintTracking(
      ctx,
      { left: 0, top: 0, width: width / 2, height: height / 2 },
      [landmarks],
      false,
      true,
      undefined,
      layers,
    );
  }, [width, height, landmarks, layers]);
  return (
    <>
      <img src={src} alt={alt} fetchPriority="high" width={width} height={height} />
      <canvas aria-hidden="true" width={width} height={height} ref={canvas} />
    </>
  );
}

export function TrackingControls({
  className,
  layers,
  onChange,
}: {
  className: string;
  layers: Layers;
  onChange: (next: Layers) => void;
}) {
  return (
    <div className={className} role="group" aria-label="Tracking layers on the sample image">
      {previewLayers.map(([key, label, Icon]) => (
        <button
          key={key}
          type="button"
          aria-pressed={layers[key]}
          title={'Toggle ' + label.toLowerCase() + ' tracking on the sample image'}
          onClick={() => onChange({ ...layers, [key]: !layers[key] })}
        >
          <Icon size={20} />
          {label}
        </button>
      ))}
    </div>
  );
}
