import type { NormalizedPoint } from './schema';

// Compact subset of MediaPipe 478 face landmark indices (oval, brows, eyes, nose, lips)
// so IndexedDB geometry tracks remain fast while preserving anatomical fidelity.
export const COMPACT_FACE_INDICES = [
  // Face oval
  10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377, 152,
  148, 176, 149, 150, 136, 172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109,
  // Left & right eyes
  33, 160, 158, 133, 153, 144, 362, 385, 387, 263, 373, 380,
  // Brows
  70, 63, 105, 66, 107, 336, 296, 334, 293, 300,
  // Nose bridge & tip
  168, 6, 197, 195, 5, 4, 1, 19,
  // Outer & inner lips
  61, 146, 91, 181, 84, 17, 314, 405, 321, 375, 291, 409, 270, 269, 267, 0, 37, 39, 40, 185,
  78, 95, 88, 178, 87, 14, 317, 402, 318, 324, 308, 415, 310, 311, 312, 13, 82, 81, 80, 191,
];


// 1/10,000 normalized units, the same precision as the compact measurements.
// Keep the signed range so off-screen points never wrap to the opposite side.
export function packMesh(points: NormalizedPoint[]) {
  if (points.length !== 478) return undefined;
  const mesh = new Int16Array(points.length * 3);
  for (const [index, p] of points.entries()) {
    const xyz = [p.x, p.y, p.z ?? 0];
    if (!xyz.every((n) => Number.isFinite(n) && Math.abs(n) <= 3.27)) return undefined;
    for (let j = 0; j < 3; j++) mesh[index * 3 + j] = Math.round(xyz[j] * 10000);
  }
  return mesh;
}

export function meshPoint(mesh: Int16Array, index: number): NormalizedPoint {
  return { x: mesh[index * 3] / 10000, y: mesh[index * 3 + 1] / 10000, z: mesh[index * 3 + 2] / 10000 };
}
