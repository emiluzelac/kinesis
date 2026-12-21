import { meshEdges } from './meshEdges';
import { meshPoint } from '../domain/faceMesh';
import type { NormalizedPoint, TrackedPersonFrame } from '../domain/schema';
import type { DisplayRect } from '../services/mediaDecoder';

// Indices in the 106 retained landmarks, in mediapipeRuntime's compact order.
const loop = (start: number, length: number) => [...Array.from({ length }, (_, i) => i + start), start];
const face = [
  loop(0, 36),
  loop(36, 6),
  loop(42, 6),
  [48, 49, 50, 51, 52],
  [53, 54, 55, 56, 57],
  [58, 59, 60, 61, 62, 63, 64, 65],
  loop(66, 20),
  loop(86, 20),
];
// The outline (0-35) runs from mid-forehead down the image-right side of an unmirrored
// face and back up the image-left side. Eyes and brows start on image-left.
const planes = [
  [0, 58, 52, 50, 48, 36, 29],
  [28, 36, 66, 24],
  [30, 48, 33, 50, 0, 55, 3, 57, 6],
  [50, 37, 36],
  [52, 38, 58, 43, 53, 55, 45, 8],
  [58, 53],
  [57, 45, 76, 12],
  [39, 58, 42],
  [36, 41, 40, 39, 64, 42, 47, 46, 45],
  [40, 66, 64, 76, 47],
  [66, 71, 76],
  [71, 18],
  [66, 18, 76],
  [64, 81],
];
const body = [
  [15, 13, 11, 12, 14, 16],
  [11, 23, 24, 12],
  [27, 25, 23],
  [24, 26, 28],
  [27, 29, 31],
  [28, 30, 32],
];
const fingers = [
  [0, 1, 2, 3, 4],
  [0, 5, 6, 7, 8],
  [5, 9, 10, 11, 12],
  [9, 13, 14, 15, 16],
  [13, 17, 18, 19, 20],
  [17, 0],
];
const ice = '#83f7fa',
  sun = '#ffc489';

export const initialLayers = { face: true, body: true, hands: true, frame: true };
export type Layers = typeof initialLayers;
type Drawing = Pick<TrackedPersonFrame, 'face_mesh' | 'pose_landmarks' | 'face_box' | 'face_landmarks' | 'hand_landmarks'> &
  Partial<Pick<TrackedPersonFrame, 'association_status' | 'track_id'>>;

export function paintTracking(
  ctx: CanvasRenderingContext2D,
  rect: DisplayRect,
  persons: Drawing[],
  mirror: boolean,
  details: boolean,
  focus?: string,
  layers: Layers = initialLayers,
) {
  const scale = Math.min(1.3, Math.max(0.65, rect.width / 1070));
  ctx.save();
  ctx.beginPath();
  ctx.rect(rect.left, rect.top, rect.width, rect.height);
  ctx.clip();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  function anatomy(
    points: NormalizedPoint[],
    paths: number[][],
    color: string,
    width: number,
    radius: number,
    nodes?: number[],
  ) {
    const at = (i: number) => {
      const p = points[i];
      if (!p || (p.visibility ?? 1) < 0.55 || p.x < 0 || p.x > 1 || p.y < 0 || p.y > 1) return null;
      return { x: rect.left + (mirror ? 1 - p.x : p.x) * rect.width, y: rect.top + p.y * rect.height };
    };
    const indices = new Set<number>();
    ctx.beginPath();
    for (const path of paths) {
      let started = false;
      for (const i of path) {
        const pt = at(i);
        if (!pt) {
          started = false;
          continue;
        }
        if (started) ctx.lineTo(pt.x, pt.y);
        else ctx.moveTo(pt.x, pt.y);
        indices.add(i);
        started = true;
      }
    }
    if (width >= 2) {
      ctx.lineWidth = width * scale * 4;
      ctx.strokeStyle = color + '38';
      ctx.stroke();
    }
    ctx.lineWidth = Math.max(0.55, scale * width);
    ctx.strokeStyle = color;
    ctx.stroke();
    if (!radius) return;
    for (const index of nodes ?? indices) {
      const p = at(index);
      if (!p) continue;
      const r = radius * scale;
      const tint = color;
      if (r > 1.6) {
        ctx.beginPath();
        ctx.arc(p.x, p.y, r * 1.9, 0, 2 * Math.PI);
        ctx.fillStyle = tint + '36';
        ctx.shadowBlur = 9 * scale;
        ctx.shadowColor = tint;
        ctx.fill();
        ctx.shadowBlur = 0;
      }
      ctx.beginPath();
      ctx.arc(p.x, p.y, Math.max(0.85, r), 0, 2 * Math.PI);
      ctx.fillStyle = tint;
      ctx.fill();
    }
  }
  for (const p of persons) {
    if (p.association_status === 'crossing_unresolved') continue;
    ctx.globalAlpha = focus && p.track_id !== focus ? 0.4 : 0.94;
    if (layers.frame && p.face_box && p.face_landmarks) {
      const { x, y, w, h } = p.face_box;
      const left = rect.left + rect.width * ((mirror ? 1 - x - w : x) - w * 0.17);
      const top = rect.top + (y - h * 0.22) * rect.height;
      const width = w * 1.34 * rect.width,
        height = h * 1.33 * rect.height;
      const d = Math.min(width * 0.145, 19 * scale);
      if (width >= 42) {
        ctx.lineWidth = scale;
        ctx.strokeStyle = ice + '56';
        ctx.strokeRect(left, top, width, height);
        ctx.beginPath();
        for (const dx of [0, 1])
          for (const dy of [0, 1]) {
            const x0 = left + width * dx,
              y0 = top + height * dy;
            ctx.moveTo(x0 + d * (dx ? -1 : 1), y0);
            ctx.lineTo(x0, y0);
            ctx.lineTo(x0, y0 + d * (dy ? -1 : 1));
          }
        ctx.strokeStyle = ice;
        ctx.lineWidth = 2.2 * scale;
        ctx.stroke();
      }
    }
    if (layers.body && p.pose_landmarks) anatomy(p.pose_landmarks, body, ice, 2.1, 5);
    if (layers.hands && p.hand_landmarks)
      for (const hand of p.hand_landmarks) anatomy(hand, fingers, ice, 1.4, 2.4);
    if (layers.face && p.face_landmarks) {
      const faceWidth = (p.face_box?.w ?? 0) * rect.width;
      const big = faceWidth > 88;
      const mesh = details && faceWidth >= 40;
      if (mesh && p.face_mesh?.length === 478 * 3) {
        const points = p.face_mesh;
        const x = (i: number) => rect.left + (mirror ? 1 - points[i * 3] / 10000 : points[i * 3] / 10000) * rect.width;
        const y = (i: number) => rect.top + points[i * 3 + 1] / 10000 * rect.height;
        ctx.beginPath();
        for (let j = 0; j < meshEdges.length; j += 2) {
          const a = meshEdges[j], b = meshEdges[j + 1];
          ctx.moveTo(x(a), y(a));
          ctx.lineTo(x(b), y(b));
        }
        ctx.lineWidth = Math.min(.85 * scale, Math.max(.36, faceWidth / 320));
        ctx.strokeStyle = faceWidth > 155 ? '#c4ffff95' : '#c4ffff68';
        ctx.stroke();
        if (big) anatomy([meshPoint(points,468),meshPoint(points,473)], [], ice, 1, 1.65,[0,1]);
      } else if (mesh) anatomy(p.face_landmarks, planes, big ? '#c4ffff92' : '#c4ffff6e', 0.9, 0);
      anatomy(
        p.face_landmarks,
        mesh ? (big ? face : [face[0], face[1], face[2], face[6]]) : [face[0]],
        ice,
        0.85,
        1.95,
        details && big
          ? [0, 3, 6, 9, 12, 15, 18, 21, 24, 27, 30, 33, 36, 39, 42, 45, 50, 55, 58, 64, 66, 71, 76]
          : mesh
            ? [0, 6, 9, 15, 18, 21, 27, 30, 36, 45, 64, 66, 76]
            : [0, 9, 18, 27],
      );
      if (details && big) anatomy(p.face_landmarks, [], sun, 1, 2.25, [64]);
    }
  }
  ctx.restore();
}
