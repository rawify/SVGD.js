import type { PathSegment, ShapeInput } from './types.js';

function move(x: number, y: number): PathSegment {
  return { type: 'M', relative: false, x, y };
}

function line(x: number, y: number): PathSegment {
  return { type: 'L', relative: false, x, y };
}

function arc(rx: number, ry: number, x: number, y: number, sweep: 0 | 1 = 1): PathSegment {
  return {
    type: 'A',
    relative: false,
    rx,
    ry,
    xAxisRotation: 0,
    largeArc: 0,
    sweep,
    x,
    y
  };
}

type RoundedCorner = {
  entry: [number, number];
  exit: [number, number];
  radius: number;
  sweep: 0 | 1;
};

function samePoint(a: readonly [number, number], b: readonly [number, number]): boolean {
  return a[0] === b[0] && a[1] === b[1];
}

function roundedCorner(
  previous: readonly [number, number],
  corner: readonly [number, number],
  next: readonly [number, number],
  requestedRadius: number
): RoundedCorner {
  const toPreviousX = previous[0] - corner[0];
  const toPreviousY = previous[1] - corner[1];
  const toNextX = next[0] - corner[0];
  const toNextY = next[1] - corner[1];
  const previousLength = Math.hypot(toPreviousX, toPreviousY);
  const nextLength = Math.hypot(toNextX, toNextY);

  if (requestedRadius === 0 || previousLength === 0 || nextLength === 0) {
    return { entry: [...corner], exit: [...corner], radius: 0, sweep: 1 };
  }

  const previousUnitX = toPreviousX / previousLength;
  const previousUnitY = toPreviousY / previousLength;
  const nextUnitX = toNextX / nextLength;
  const nextUnitY = toNextY / nextLength;
  const dot = Math.max(-1, Math.min(1, previousUnitX * nextUnitX + previousUnitY * nextUnitY));
  const halfAngleTangent = Math.tan(Math.acos(dot) / 2);

  if (!Number.isFinite(halfAngleTangent) || halfAngleTangent <= Number.EPSILON) {
    return { entry: [...corner], exit: [...corner], radius: 0, sweep: 1 };
  }

  // Tangent construction: https://raw.org/math/geometry/rounded-corners-on-path-segment
  const tangentDistance = Math.min(
    requestedRadius / halfAngleTangent,
    previousLength / 2,
    nextLength / 2
  );
  const radius = tangentDistance * halfAngleTangent;
  const incomingX = -previousUnitX;
  const incomingY = -previousUnitY;
  const cross = incomingX * nextUnitY - incomingY * nextUnitX;

  if (radius <= Number.EPSILON || Math.abs(cross) <= Number.EPSILON) {
    return { entry: [...corner], exit: [...corner], radius: 0, sweep: 1 };
  }

  return {
    entry: [corner[0] + previousUnitX * tangentDistance, corner[1] + previousUnitY * tangentDistance],
    exit: [corner[0] + nextUnitX * tangentDistance, corner[1] + nextUnitY * tangentDistance],
    radius,
    sweep: cross > 0 ? 1 : 0
  };
}

export function roundedPolylineToPathSegments(
  points: readonly (readonly [number, number])[],
  radius: number,
  closed = false
): PathSegment[] {
  if (!Number.isFinite(radius) || radius < 0) {
    throw new RangeError('Corner radius must be a finite non-negative number');
  }

  // Repeated points would make zero-length legs; a closing point equal to the first is implied by Z.
  const clean = points.filter((point, index) => index === 0 || !samePoint(point, points[index - 1]!));

  if (closed && clean.length > 1 && samePoint(clean[0]!, clean.at(-1)!)) {
    clean.pop();
  }

  // Nothing to round: plain lines (an open polyline needs three points for an inner corner).
  if (clean.length < 2 || radius === 0 || (!closed && clean.length < 3)) {
    if (clean.length < 2) return [];

    return [
      move(clean[0]![0], clean[0]![1]),
      ...clean.slice(1).map((point) => line(point[0], point[1])),
      ...(closed ? [{ type: 'Z' as const }] : [])
    ];
  }

  const firstCorner = closed ? 0 : 1;
  const lastCorner = closed ? clean.length - 1 : clean.length - 2;
  const corners = new Map<number, RoundedCorner>();

  for (let index = firstCorner; index <= lastCorner; index += 1) {
    const previous = clean[(index - 1 + clean.length) % clean.length]!;
    const corner = clean[index]!;
    const next = clean[(index + 1) % clean.length]!;

    corners.set(index, roundedCorner(previous, corner, next, radius));
  }

  if (!closed) {
    const output: PathSegment[] = [move(clean[0]![0], clean[0]![1])];

    for (let index = 1; index < clean.length - 1; index += 1) {
      const corner = corners.get(index)!;

      output.push(line(corner.entry[0], corner.entry[1]));

      if (corner.radius > 0) {
        output.push(arc(corner.radius, corner.radius, corner.exit[0], corner.exit[1], corner.sweep));
      }
    }

    output.push(line(clean.at(-1)![0], clean.at(-1)![1]));
    return output;
  }

  // A closed path starts after the first corner's arc and ends with that arc.
  const first = corners.get(0)!;
  const output: PathSegment[] = [move(first.exit[0], first.exit[1])];

  for (let index = 1; index < clean.length; index += 1) {
    const corner = corners.get(index)!;

    output.push(line(corner.entry[0], corner.entry[1]));

    if (corner.radius > 0) {
      output.push(arc(corner.radius, corner.radius, corner.exit[0], corner.exit[1], corner.sweep));
    }
  }

  output.push(line(first.entry[0], first.entry[1]));

  if (first.radius > 0) {
    output.push(arc(first.radius, first.radius, first.exit[0], first.exit[1], first.sweep));
  }

  output.push({ type: 'Z' });
  return output;
}

/** A positive, finite size; SVG does not render shapes with zero, negative or missing sizes. */
const isRenderedSize = (value: number): boolean => value > 0 && Number.isFinite(value);

/** A corner radius as SVG reads it: negative or invalid values count as unset (`auto`). */
const validRadius = (value: number | undefined): number | undefined =>
  value !== undefined && value >= 0 && Number.isFinite(value) ? value : undefined;

/**
 * The path of a shape, following the SVG rendering rules: shapes with a zero or negative size draw
 * nothing (no segments), an unset or negative corner radius takes the other one, and radii are clamped
 * to half the size.
 */
export function shapeToPathSegments(shape: ShapeInput): PathSegment[] {
  switch (shape.type) {
    case 'circle': {
      const { cx, cy, r } = shape;

      if (!isRenderedSize(r)) {
        return [];
      }

      return [
        move(cx + r, cy),
        arc(r, r, cx - r, cy),
        arc(r, r, cx + r, cy),
        { type: 'Z' }
      ];
    }
    case 'ellipse': {
      const { cx, cy, rx, ry } = shape;

      if (!isRenderedSize(rx) || !isRenderedSize(ry)) {
        return [];
      }

      return [
        move(cx + rx, cy),
        arc(rx, ry, cx - rx, cy),
        arc(rx, ry, cx + rx, cy),
        { type: 'Z' }
      ];
    }
    case 'line': {
      return [move(shape.x1, shape.y1), line(shape.x2, shape.y2)];
    }
    case 'polyline': {
      const pts = shape.points;

      if (shape.radius !== undefined) {
        return roundedPolylineToPathSegments(pts, shape.radius);
      }

      if (pts.length < 2) {
        return [];
      }

      const [first, ...rest] = pts;

      if (!first) {
        return [];
      }

      return [move(first[0], first[1]), ...rest.map((p) => line(p[0], p[1]))];
    }
    case 'polygon': {
      const pts = shape.points;

      if (shape.radius !== undefined) {
        return roundedPolylineToPathSegments(pts, shape.radius, true);
      }

      if (pts.length < 2) {
        return [];
      }

      const [first, ...rest] = pts;

      if (!first) {
        return [];
      }

      return [move(first[0], first[1]), ...rest.map((p) => line(p[0], p[1])), { type: 'Z' }];
    }
    case 'rect': {
      const { x, y, width, height } = shape;

      if (!isRenderedSize(width) || !isRenderedSize(height)) {
        return [];
      }

      const requestedRx = validRadius(shape.rx) ?? validRadius(shape.ry) ?? 0;
      const requestedRy = validRadius(shape.ry) ?? validRadius(shape.rx) ?? 0;
      const rx = Math.min(requestedRx, width / 2);
      const ry = Math.min(requestedRy, height / 2);

      if (rx === 0 || ry === 0) {
        return [
          move(x, y),
          line(x + width, y),
          line(x + width, y + height),
          line(x, y + height),
          { type: 'Z' }
        ];
      }

      return [
        move(x + rx, y),
        line(x + width - rx, y),
        arc(rx, ry, x + width, y + ry),
        line(x + width, y + height - ry),
        arc(rx, ry, x + width - rx, y + height),
        line(x + rx, y + height),
        arc(rx, ry, x, y + height - ry),
        line(x, y + ry),
        arc(rx, ry, x + rx, y),
        { type: 'Z' }
      ];
    }
  }
}
