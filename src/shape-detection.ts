import { getArcCenterParameters } from './arc.js';
import { parsePathData } from './parse.js';
import { calculateBounds, toAbsoluteSegments } from './transform.js';
import type {
  ArcCenterParameters,
  DetectShapeOptions,
  PathSegment,
  Point,
  PointTuple,
  ShapeInput
} from './types.js';

const TAU = Math.PI * 2;

function near(a: number, b: number, tolerance: number): boolean {
  return Math.abs(a - b) <= tolerance;
}

function samePoint(a: Point, b: Point, tolerance: number): boolean {
  return near(a.x, b.x, tolerance) && near(a.y, b.y, tolerance);
}

function axisAlignedRotation(phi: number, tolerance: number): 'normal' | 'swapped' | null {
  // An ellipse is symmetric under a half turn: reduce the angle to [0, π).
  const normalized = ((phi % Math.PI) + Math.PI) % Math.PI;
  const angularTolerance = Math.max(tolerance, 1e-12);

  if (near(normalized, 0, angularTolerance) || near(normalized, Math.PI, angularTolerance)) {
    return 'normal';
  }
  return near(normalized, Math.PI / 2, angularTolerance) ? 'swapped' : null;
}

function detectEllipse(
  segments: PathSegment[],
  tolerance: number
): ShapeInput | null {
  const move = segments[0];
  if (move?.type !== 'M') return null;

  const closed = segments.at(-1)?.type === 'Z';
  const body = closed ? segments.slice(1, -1) : segments.slice(1);
  if (body.length < 2 || body.some((segment) => segment.type !== 'A')) return null;

  let current: Point = { x: move.x, y: move.y };
  let reference: ArcCenterParameters | null = null;
  let direction = 0;
  let totalAngle = 0;

  for (const segment of body) {
    if (segment.type !== 'A') return null;

    const center = getArcCenterParameters(segment, current);
    if (!center) return null;

    // All arcs share the first one's center, radii and direction.
    if (!reference) {
      reference = center;
      direction = Math.sign(center.deltaAngle);
    } else if (
      !near(center.cx, reference.cx, tolerance)
      || !near(center.cy, reference.cy, tolerance)
      || !near(center.rx, reference.rx, tolerance)
      || !near(center.ry, reference.ry, tolerance)
      || Math.sign(center.deltaAngle) !== direction
    ) {
      return null;
    }

    totalAngle += center.deltaAngle;
    current = { x: segment.x, y: segment.y };
  }

  // The arcs must end where they started after exactly one full turn.
  if (!reference || !samePoint(current, move, tolerance)) return null;

  const angularTolerance = Math.max(tolerance / Math.max(reference.rx, reference.ry, 1), 1e-9);

  if (!near(Math.abs(totalAngle), TAU, angularTolerance)) {
    return null;
  }

  if (near(reference.rx, reference.ry, tolerance)) {
    return { type: 'circle', cx: reference.cx, cy: reference.cy, r: (reference.rx + reference.ry) / 2 };
  }

  const orientation = axisAlignedRotation(reference.phi, angularTolerance);

  if (!orientation) {
    return null;
  }

  return {
    type: 'ellipse',
    cx: reference.cx,
    cy: reference.cy,
    rx: orientation === 'normal' ? reference.rx : reference.ry,
    ry: orientation === 'normal' ? reference.ry : reference.rx
  };
}

/**
 * The radii of an arc in drawing axes: an x-axis rotation of 90° swaps them, any rotation of a circular
 * arc is irrelevant, and other rotations are not axis-aligned (null).
 */
function axisRadii(
  segment: Extract<PathSegment, { type: 'A' }>,
  tolerance: number
): [number, number] | null {
  if (near(segment.rx, segment.ry, tolerance)) {
    return [segment.rx, segment.ry];
  }

  const orientation = axisAlignedRotation(segment.xAxisRotation * Math.PI / 180, Math.max(tolerance, 1e-12));

  if (orientation === null) {
    return null;
  }
  return orientation === 'normal' ? [segment.rx, segment.ry] : [segment.ry, segment.rx];
}

/**
 * A rect with rounded corners: four quarter arcs, one in each corner of the bounding box, joined by at
 * most four lines that run along its edges.
 */
function detectRoundedRect(
  segments: PathSegment[],
  tolerance: number
): ShapeInput | null {
  const move = segments[0];
  if (move?.type !== 'M' || segments.at(-1)?.type !== 'Z') return null;

  const body = segments.slice(1, -1);
  const arcs = body.filter((segment) => segment.type === 'A');
  const lines = body.filter((segment) => segment.type === 'L');

  if (arcs.length !== 4 || lines.length > 4 || arcs.length + lines.length !== body.length) {
    return null;
  }

  const firstArc = arcs[0];
  const radii = firstArc?.type === 'A' ? axisRadii(firstArc, tolerance) : null;

  if (!radii) return null;

  const [rx, ry] = radii;

  if (rx <= tolerance || ry <= tolerance) {
    return null;
  }

  const bounds = calculateBounds(segments);
  const onVerticalEdge = (x: number): boolean =>
    near(x, bounds.minX, tolerance) || near(x, bounds.maxX, tolerance);
  const onHorizontalEdge = (y: number): boolean =>
    near(y, bounds.minY, tolerance) || near(y, bounds.maxY, tolerance);

  // Arc centers expected in the four corners of the bounding box.

  const corners: Point[] = [
    { x: bounds.minX + rx, y: bounds.minY + ry },
    { x: bounds.maxX - rx, y: bounds.minY + ry },
    { x: bounds.maxX - rx, y: bounds.maxY - ry },
    { x: bounds.minX + rx, y: bounds.maxY - ry }
  ];
  const usedCorners = new Set<number>();

  let current: Point = { x: move.x, y: move.y };
  let sweep: 0 | 1 | null = null;

  for (const segment of body) {
    if (segment.type === 'L') {
      // Lines run along an edge of the bounding box, never through the inside (no notches).
      const vertical = near(segment.x, current.x, tolerance) && onVerticalEdge(current.x);
      const horizontal = near(segment.y, current.y, tolerance) && onHorizontalEdge(current.y);

      if (!vertical && !horizontal) {
        return null;
      }

      current = { x: segment.x, y: segment.y };
      continue;
    }

    if (segment.type !== 'A' || segment.largeArc !== 0) {
      return null;
    }

    const own = axisRadii(segment, tolerance);

    if (!own || !near(own[0], rx, tolerance) || !near(own[1], ry, tolerance)) {
      return null;
    }

    sweep ??= segment.sweep;

    if (segment.sweep !== sweep) {
      return null;
    }

    const center = getArcCenterParameters(segment, current);

    if (!center || !near(Math.abs(center.deltaAngle), Math.PI / 2, 1e-7)) {
      return null;
    }

    // Every corner takes exactly one arc.
    const centerPoint = { x: center.cx, y: center.cy };
    const corner = corners.findIndex((expected) => samePoint(centerPoint, expected, tolerance));

    if (corner < 0 || usedCorners.has(corner)) {
      return null;
    }

    usedCorners.add(corner);
    current = { x: segment.x, y: segment.y };
  }

  const rect = {
    type: 'rect' as const,
    x: bounds.minX,
    y: bounds.minY,
    width: bounds.width,
    height: bounds.height
  };

  return near(rx, ry, tolerance) ? { ...rect, rx } : { ...rect, rx, ry };
}

function detectLinearShape(segments: PathSegment[], tolerance: number): ShapeInput | null {
  const move = segments[0];
  if (move?.type !== 'M') return null;

  const closed = segments.at(-1)?.type === 'Z';
  const body = closed ? segments.slice(1, -1) : segments.slice(1);
  if (body.length === 0 || body.some((segment) => segment.type !== 'L')) return null;

  const points: PointTuple[] = [[move.x, move.y]];

  for (const segment of body) {
    if (segment.type === 'L') {
      points.push([segment.x, segment.y]);
    }
  }

  // An explicit line back to the start duplicates what Z draws.
  if (
    closed
    && points.length > 1
    && near(points[0]![0], points.at(-1)![0], tolerance)
    && near(points[0]![1], points.at(-1)![1], tolerance)
  ) {
    points.pop();
  }

  if (!closed) {
    if (points.length === 2) {
      return {
        type: 'line',
        x1: points[0]![0],
        y1: points[0]![1],
        x2: points[1]![0],
        y2: points[1]![1]
      };
    }
    return points.length >= 2 ? { type: 'polyline', points } : null;
  }

  if (points.length === 4) {
    const xs = points.map((point) => point[0]);
    const ys = points.map((point) => point[1]);
    const minX = Math.min(...xs);
    const maxX = Math.max(...xs);
    const minY = Math.min(...ys);
    const maxY = Math.max(...ys);

    // The four points are the four distinct corners of the bounding box.
    const cornerIndex = ([x, y]: PointTuple): number => {
      const column = near(x, minX, tolerance) ? 0 : near(x, maxX, tolerance) ? 1 : -1;
      const row = near(y, minY, tolerance) ? 0 : near(y, maxY, tolerance) ? 2 : -1;

      return column < 0 || row < 0 ? -1 : column + row;
    };
    const indices = new Set(points.map(cornerIndex));
    const corners = !indices.has(-1) && indices.size === 4;

    // Consecutive points share an x or a y: the outline runs along the edges, not across.
    const edges = points.every((point, index) => {
      const next = points[(index + 1) % points.length]!;

      return near(point[0], next[0], tolerance) || near(point[1], next[1], tolerance);
    });

    if (corners && edges && maxX - minX > tolerance && maxY - minY > tolerance) {
      return { type: 'rect', x: minX, y: minY, width: maxX - minX, height: maxY - minY };
    }
  }
  return points.length >= 3 ? { type: 'polygon', points } : null;
}

export function detectPathShape(
  path: string | readonly PathSegment[],
  options: DetectShapeOptions = {}
): ShapeInput | null {
  const tolerance = options.tolerance ?? 1e-9;

  if (!Number.isFinite(tolerance) || tolerance < 0) {
    throw new RangeError('Shape detection tolerance must be a finite non-negative number');
  }

  const parsed = typeof path === 'string' ? parsePathData(path) : path;
  const segments = toAbsoluteSegments(parsed, { expandShorthand: true });

  // Shapes are single subpaths.
  if (
    segments.length < 2
    || segments[0]?.type !== 'M'
    || segments.slice(1).some((segment) => segment.type === 'M')
  ) {
    return null;
  }

  return detectEllipse(segments, tolerance)
    ?? detectRoundedRect(segments, tolerance)
    ?? detectLinearShape(segments, tolerance);
}