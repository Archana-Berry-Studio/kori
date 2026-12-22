"use kori:typed";

type Point = { x: i32; y: i32; label: str };

export const points = new FixedArray<Point, 4>();
points[0] = { x: 3, y: 4, label: "a" };
points[1] = { x: 10, y: 20, label: "b" };

export function pointSum() {
  return points.x[0] + points.y[0] + points.x[1] + points.y[1];
}

export const firstPoint = points[0];
export const rigid = Object.isSealed(points[0]);
