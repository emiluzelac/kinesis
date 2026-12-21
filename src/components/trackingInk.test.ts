import test from 'node:test';
import assert from 'node:assert/strict';
import illustration from './illustration.json' with { type: 'json' };
import { FaceLandmarker } from '@mediapipe/tasks-vision';
import { meshEdges } from './meshEdges';
import { meshPoint, packMesh } from '../domain/faceMesh';
import { paintTracking } from './trackingInk';

// Record straight line segments, grouped by the color used to stroke them.
function drawnSegments(face_mesh?: Int16Array) {
  const strokes: { color: string; segments: number[][] }[] = [];
  let segments: number[][] = [];
  let at = [0, 0];
  const pen: Record<string, unknown> = {
    beginPath: () => { segments = []; },
    moveTo: (x: number, y: number) => { at = [x, y]; },
    lineTo: (x: number, y: number) => { segments.push([...at, x, y]); at = [x, y]; },
    stroke: () => { strokes.push({ color: String(pen.strokeStyle), segments }); },
  };
  for (const name of ['save', 'restore', 'rect', 'clip', 'arc', 'fill', 'strokeRect']) pen[name] = () => {};
  paintTracking(pen as unknown as CanvasRenderingContext2D, { left: 0, top: 0, width: 1672, height: 941 },
    [{ ...illustration, face_mesh }] as unknown as Parameters<typeof paintTracking>[2], false, true, undefined,
    { face: true, body: false, hands: false, frame: false });
  return strokes;
}

test('face mesh lines stay on their own side and never cross each other', () => {
  const mesh = drawnSegments().find((s) => s.color.startsWith('#c4ffff'));
  assert.ok(mesh && mesh.segments.length > 20);
  const side = (a: number[], b: number[], c: number[]) =>
    Math.sign((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));
  const crossings = mesh.segments.flatMap((s, i) => mesh.segments.slice(i + 1).filter((t) => {
    const [a, b, c, d] = [s.slice(0, 2), s.slice(2), t.slice(0, 2), t.slice(2)];
    return side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0;
  }));
  assert.equal(crossings.length, 0);
});


test('the full mesh paints each MediaPipe triangle edge and iris edge once', () => {
  const edges = new Set<string>();
  for (const edge of [
    ...FaceLandmarker.FACE_LANDMARKS_TESSELATION,
    ...FaceLandmarker.FACE_LANDMARKS_LEFT_IRIS,
    ...FaceLandmarker.FACE_LANDMARKS_RIGHT_IRIS,
  ]) edges.add([edge.start, edge.end].sort((a, b) => a - b).join('-'));
  for (let i = 0; i < meshEdges.length; i += 2) {
    assert.ok(edges.delete(meshEdges[i] + '-' + meshEdges[i + 1]));
  }
  assert.equal(edges.size, 0);
  const points = Array.from({ length: 478 }, (_, i) => ({ x: i / 1000, y: .1, z: -.2 }));
  points[0].x = -.07;
  const mesh = packMesh(points)!;
  assert.deepEqual(meshPoint(mesh, 0), points[0]);
  assert.deepEqual(meshPoint(mesh, 477), points[477]);
  const ink = drawnSegments(mesh).find(s => s.color.startsWith('#c4ffff'));
  assert.equal(ink?.segments.length, meshEdges.length / 2);
  assert.ok(ink.segments.flat().every(Number.isFinite));
  assert.equal(packMesh(points.slice(1)), undefined);
  points[0].x = Infinity;
  assert.equal(packMesh(points), undefined);
});
