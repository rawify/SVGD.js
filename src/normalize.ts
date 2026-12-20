import { arcSegmentToCubics, arcSegmentToCubicsWithin, checkTolerance } from './arc.js';
import { calculateBounds, toAbsoluteSegments } from './transform.js';
import type { CubicTo, NormalizeLineCommandsOptions, PathSegment, Point } from './types.js';

const line = (x: number, y: number): PathSegment => ({ type: 'L', relative: false, x, y });

/** Converts selected H, V, Z and zero-radius arc commands to absolute L segments. */
export function normalizeLineCommands(
  segments: readonly PathSegment[],
  options: NormalizeLineCommandsOptions = {}
): PathSegment[] {
  const { horizontal = true, vertical = true, close = true, zeroRadiusArcs = true } = options;
  const out: PathSegment[] = [];
  let x = 0;
  let y = 0;
  let sx = 0;
  let sy = 0;

  for (const s of toAbsoluteSegments(segments)) {
    switch (s.type) {
      case 'M':
        out.push(s);
        x = sx = s.x;
        y = sy = s.y;
        continue;
      case 'H':
        x = s.x;
        out.push(horizontal ? line(x, y) : s);
        continue;
      case 'V':
        y = s.y;
        out.push(vertical ? line(x, y) : s);
        continue;
      case 'Z':
        out.push(close ? line(sx, sy) : s);
        x = sx;
        y = sy;
        continue;
      case 'A':
        out.push(zeroRadiusArcs && (s.rx === 0 || s.ry === 0) ? line(s.x, s.y) : s);
        break;
      default:
        out.push(s);
    }
    x = s.x;
    y = s.y;
  }

  return out;
}

const cubic = (x1: number, y1: number, x2: number, y2: number, x: number, y: number): CubicTo =>
  ({ type: 'C', relative: false, x1, y1, x2, y2, x, y });

/**
 * Rewrites every drawing segment as an absolute cubic: lines and quadratics exactly, arcs with one cubic
 * per quarter turn, or with as few cubics as stay within `tolerance` of the arc. A closing line becomes
 * a cubic followed by Z.
 */
export function normalizeToCubic(segments: readonly PathSegment[], tolerance?: number): PathSegment[] {
  if (tolerance !== undefined) checkTolerance(tolerance);
  const out: PathSegment[] = [];
  let x = 0;
  let y = 0;
  let sx = 0;
  let sy = 0;
  // A straight line as a cubic: controls at one and two thirds of the way.
  const lineTo = (tx: number, ty: number): CubicTo => cubic(
    x + (tx - x) / 3,
    y + (ty - y) / 3,
    x + (2 * (tx - x)) / 3,
    y + (2 * (ty - y)) / 3,
    tx,
    ty
  );

  for (const s of toAbsoluteSegments(segments, { expandShorthand: true })) {
    switch (s.type) {
      case 'M':
        out.push(s);
        x = sx = s.x;
        y = sy = s.y;
        continue;
      case 'Z':
        if (x !== sx || y !== sy) {
          out.push(lineTo(sx, sy));
        }
        out.push(s);
        x = sx;
        y = sy;
        continue;
      case 'L':
        out.push(lineTo(s.x, s.y));
        break;
      case 'Q':
        // Exact degree elevation: each cubic control lies 2/3 of the way from an end point to the
        // quadratic control.
        out.push(cubic(
          x + (2 / 3) * (s.x1 - x),
          y + (2 / 3) * (s.y1 - y),
          s.x + (2 / 3) * (s.x1 - s.x),
          s.y + (2 / 3) * (s.y1 - s.y),
          s.x,
          s.y
        ));
        break;
      case 'A':
        out.push(...(tolerance === undefined
          ? arcSegmentToCubics(s, { x, y })
          : arcSegmentToCubicsWithin(s, { x, y }, tolerance)));
        break;
      case 'C':
        out.push(s);
        break;
    }
    x = (s as { x: number }).x;
    y = (s as { y: number }).y;
  }

  return out;
}

/**
 * Replaces arcs by cubics and keeps all other segments: one cubic per quarter turn (radial error about
 * 2.7e-4 of the radius), or with `tolerance` as few cubics as stay within that distance of the arc
 * (up to one per half turn).
 */
export function arcsToCubics(segments: readonly PathSegment[], tolerance?: number): PathSegment[] {
  if (tolerance !== undefined) checkTolerance(tolerance);
  const out: PathSegment[] = [];
  let x = 0;
  let y = 0;
  let sx = 0;
  let sy = 0;
  let previous: PathSegment['type'] | null = null;

  for (const s of toAbsoluteSegments(segments)) {
    if (s.type === 'A') {
      const cubics = tolerance === undefined
        ? arcSegmentToCubics(s, { x, y })
        : arcSegmentToCubicsWithin(s, { x, y }, tolerance);
      out.push(...(cubics.length ? cubics : [line(s.x, s.y)]));
    } else if (previous === 'A' && s.type === 'S') {
      // After an arc a shorthand starts at the current point; after a cubic it would reflect its control.
      out.push({
        type: 'C',
        relative: false,
        x1: x,
        y1: y,
        x2: s.x2,
        y2: s.y2,
        x: s.x,
        y: s.y
      });
    } else if (previous === 'A' && s.type === 'T') {
      out.push({ type: 'Q', relative: false, x1: x, y1: y, x: s.x, y: s.y });
    } else {
      out.push(s);
    }

    previous = s.type;

    if (s.type === 'Z') {
      x = sx;
      y = sy;
    } else {
      if (s.type !== 'V') {
        x = s.x;
      }
      if (s.type !== 'H') {
        y = s.y;
      }
      if (s.type === 'M') {
        sx = x;
        sy = y;
      }
    }
  }

  return out;
}

/**
 * Removes lines and curves whose end and control points all lie within `epsilon` × the larger side of
 * the bounding box of their start (default `1e-9`, as `SVGD.sanitize`).
 * Shorthands are expanded first, so reflected controls stay correct. The result is absolute.
 */
export function sanitizePathSegments(segments: readonly PathSegment[], epsilon = 1e-9): PathSegment[] {
  if (!Number.isFinite(epsilon) || epsilon < 0) {
    throw new RangeError('Sanitize epsilon must be a finite non-negative number');
  }

  // Relative to the drawing, so the same epsilon works for tiny and huge paths.
  const bounds = calculateBounds(segments);
  const limit = epsilon * Math.max(bounds.width, bounds.height);
  const near = (a: number, b: number): boolean => Math.abs(a - b) <= limit;

  const out: PathSegment[] = [];
  let x = 0;
  let y = 0;
  let sx = 0;
  let sy = 0;

  for (const s of toAbsoluteSegments(segments, { expandShorthand: true })) {
    if (s.type === 'M' || s.type === 'Z') {
      out.push(s);
      if (s.type === 'M') {
        sx = s.x;
        sy = s.y;
      }
      x = sx;
      y = sy;
      continue;
    }

    const p = s as Point;
    // An arc between (nearly) coincident end points is only empty when it is small: a large arc there
    // is an almost full ellipse. Identical end points draw nothing, as the SVG spec says.
    const emptyArc = s.type !== 'A'
      || (p.x === x && p.y === y)
      || s.largeArc === 0
      || Math.max(Math.abs(s.rx), Math.abs(s.ry)) <= limit;
    const collapsed = near(p.x, x)
      && near(p.y, y)
      && emptyArc
      && (s.type !== 'C' || (near(s.x1, x) && near(s.y1, y) && near(s.x2, x) && near(s.y2, y)))
      && (s.type !== 'Q' || (near(s.x1, x) && near(s.y1, y)));
    if (collapsed) continue;

    out.push(s);
    x = p.x;
    y = p.y;
  }

  return out;
}
