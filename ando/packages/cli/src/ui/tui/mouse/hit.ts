export type HitBox = { id: string; x: number; y: number; width: number; height: number; offsetY?: number };

/** The innermost (smallest area) box containing the point; ties go to the last registered. `offsetY` is carried for the caller. */
export function hitTest(boxes: HitBox[], x: number, y: number): HitBox | null {
  let best: HitBox | null = null;
  for (const b of boxes) {
    if (x < b.x || x >= b.x + b.width || y < b.y || y >= b.y + b.height) continue;
    if (best === null || b.width * b.height <= best.width * best.height) best = b;
  }
  return best;
}
