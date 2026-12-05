/** Presentation-only camera helpers. Distances and easing never affect graph semantics. */
export const easeOutCubic = (progress: number): number => 1 - (1 - Math.min(1, Math.max(0, progress))) ** 3;

export function perspectiveFitDistance(width: number, height: number, depth: number, fov: number, aspect: number): number {
  const vertical = fov * Math.PI / 360;
  const horizontal = Math.atan(Math.tan(vertical) * Math.max(0.01, aspect));
  const radius = Math.hypot(width, height, depth) / 2;
  return radius / Math.sin(Math.min(vertical, horizontal)) * 1.05;
}
