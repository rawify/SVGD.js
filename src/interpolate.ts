import { arcSegmentToCubics, getArcCenterParameters } from './arc.js';
import { toAbsoluteSegments } from './transform.js';
import type { CubicTo, PathSegment } from './types.js';

type Canonical = Array<Extract<PathSegment, { type: 'M' | 'C' | 'Z' }>>;

/** Exact at both ends: t = 0 gives a, t = 1 gives b. */
const lerp = (a: number, b: number, t: number): number => a * (1 - t) + b * t;

/** Every arc becomes this many cubics, whatever its sweep, so arcs of any angle interpolate. */
const ARC_PIECES = 4;

const cubic = (x1: number, y1: number, x2: number, y2: number, x: number, y: number): CubicTo =>
  ({ type: 'C', relative: false, x1, y1, x2, y2, x, y });

/** A line as a cubic with controls at one and two thirds of the way. */
const straight = (x0: number, y0: number, x: number, y: number): CubicTo => cubic(
  x0 + (x - x0) / 3,
  y0 + (y - y0) / 3,
  x0 + 2 * (x - x0) / 3,
  y0 + 2 * (y - y0) / 3,
  x,
  y
);

/** Arc pieces of equal angle; degenerate arcs are padded with points, so the count is always the same. */
function arcPieces(arc: Extract<PathSegment, { type: 'A' }>, x: number, y: number): CubicTo[] {
  const center = arc.x === x && arc.y === y ? null : getArcCenterParameters(arc, { x, y });
  const pieces = center
    ? arcSegmentToCubics(arc, { x, y }, Math.abs(center.deltaAngle) / ARC_PIECES)
    : [straight(x, y, arc.x, arc.y)];

  while (pieces.length < ARC_PIECES) {
    pieces.push(cubic(arc.x, arc.y, arc.x, arc.y, arc.x, arc.y));
  }

  return pieces.slice(0, ARC_PIECES);
}

/**
 * The path as M/C/Z with a count that depends only on its structure: every closepath gets a closing
 * cubic (zero-length if the subpath is already closed) and every arc the same number of pieces.
 */
function canonical(path: readonly PathSegment[]): Canonical {
  const out: Canonical = [];

  let x = 0;
  let y = 0;
  let startX = 0;
  let startY = 0;

  for (const s of toAbsoluteSegments(path, { expandShorthand: true })) {
    switch (s.type) {
      case 'M':
        out.push(s as Extract<PathSegment, { type: 'M' }>);
        startX = s.x;
        startY = s.y;
        break;
      case 'Z':
        out.push(straight(x, y, startX, startY), { type: 'Z' });
        x = startX;
        y = startY;
        continue;
      case 'L':
        out.push(straight(x, y, s.x, s.y));
        break;
      case 'Q':
        // Exact degree elevation of the quadratic.
        out.push(cubic(
          x + 2 / 3 * (s.x1 - x),
          y + 2 / 3 * (s.y1 - y),
          s.x + 2 / 3 * (s.x1 - s.x),
          s.y + 2 / 3 * (s.y1 - s.y),
          s.x,
          s.y
        ));
        break;
      case 'C':
        out.push(s);
        break;
      case 'A':
        out.push(...arcPieces(s, x, y));
        break;
      default:
        throw new Error(`Unexpected ${s.type} after shorthand expansion`);
    }

    x = s.x;
    y = s.y;
  }

  return out;
}

function assertCompatible(a: Canonical, b: Canonical): void {
  if (a.length !== b.length || a.some((s, i) => s.type !== b[i]!.type)) {
    throw new Error('Paths must have the same structure (subpaths and drawing commands)');
  }
}

function mix(a: Canonical, b: Canonical, t: number): PathSegment[] {
  return a.map((s, i): PathSegment => {
    const o = b[i]!;
    if (s.type === 'Z' || o.type === 'Z') return { type: 'Z' };
    if (s.type === 'M' || o.type === 'M') {
      return { type: 'M', relative: false, x: lerp(s.x, o.x, t), y: lerp(s.y, o.y, t) };
    }

    return {
      type: 'C',
      relative: false,
      x1: lerp(s.x1, o.x1, t),
      y1: lerp(s.y1, o.y1, t),
      x2: lerp(s.x2, o.x2, t),
      y2: lerp(s.y2, o.y2, t),
      x: lerp(s.x, o.x, t),
      y: lerp(s.y, o.y, t)
    };
  });
}

/**
 * Interpolates between two paths of the same structure. Both are normalized to cubics first, so lines,
 * curves and arcs of any angle can be mixed as long as the commands correspond one to one.
 * `t` is clamped to [0, 1]; the ends return the inputs exactly.
 */
export function interpolatePaths(
  a: readonly PathSegment[],
  b: readonly PathSegment[],
  t = 0.5
): PathSegment[] {
  const ca = canonical(a);
  const cb = canonical(b);
  assertCompatible(ca, cb);

  return mix(ca, cb, Math.min(1, Math.max(0, t)));
}

/**
 * Returns a function that interpolates along a sequence of paths for `t` in [0, 1]
 * (with `loop`, back to the first path; `t` then wraps around).
 */
export function createInterpolator(
  paths: ReadonlyArray<readonly PathSegment[]>,
  options: { loop?: boolean } = {}
): (t: number) => PathSegment[] {
  if (paths.length < 2) throw new Error('At least two paths are required');

  const list = paths.map(canonical);
  for (const c of list) {
    assertCompatible(list[0]!, c);
  }
  if (options.loop) {
    list.push(list[0]!);
  }
  const sections = list.length - 1;

  return (value: number): PathSegment[] => {
    // ((v % 1) + 1) % 1 wraps negative values into [0, 1) as well.
    const t = options.loop ? ((value % 1) + 1) % 1 : Math.min(1, Math.max(0, value));
    // The last section also takes t = 1, so index + 1 never runs past the list.
    const index = Math.min(sections - 1, Math.floor(t * sections));
    return mix(list[index]!, list[index + 1]!, t * sections - index);
  };
}
