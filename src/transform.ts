import { getArcCenterParameters } from './arc.js';
import { cubicExtremaParameters, quadraticExtremumParameter } from './roots.js';
import type { ArcTo, Matrix, PathBounds, PathSegment } from './types.js';

export const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

export function isIdentity(m: readonly number[]): boolean {
  return m[0] === 1 && m[1] === 0 && m[2] === 0 && m[3] === 1 && m[4] === 0 && m[5] === 0;
}

/**
 * Converts segments to absolute coordinates. With `expandShorthand`, H/V become L, S becomes C and
 * T becomes Q with explicit control points, so every segment carries its full geometry.
 */
export function toAbsoluteSegments(
  segments: readonly PathSegment[],
  options: { expandShorthand?: boolean } = {}
): PathSegment[] {
  const expand = options.expandShorthand ?? false;
  const out: PathSegment[] = new Array(segments.length);
  let x = 0;
  let y = 0;
  let sx = 0;
  let sy = 0;
  // Last control point of a C/S or Q/T, used to resolve smooth shorthands.
  let cubicX = NaN;
  let cubicY = NaN;
  let quadX = NaN;
  let quadY = NaN;

  for (let i = 0; i < segments.length; i++) {
    const s = segments[i]!;
    const dx = s.type !== 'Z' && s.relative ? x : 0;
    const dy = s.type !== 'Z' && s.relative ? y : 0;
    let nextCubicX = NaN;
    let nextCubicY = NaN;
    let nextQuadX = NaN;
    let nextQuadY = NaN;

    switch (s.type) {
      case 'M':
        x = sx = s.x + dx;
        y = sy = s.y + dy;
        out[i] = { type: 'M', relative: false, x, y };
        break;
      case 'L':
        x = s.x + dx;
        y = s.y + dy;
        out[i] = { type: 'L', relative: false, x, y };
        break;
      case 'H':
        x = s.x + dx;
        out[i] = expand ? { type: 'L', relative: false, x, y } : { type: 'H', relative: false, x };
        break;
      case 'V':
        y = s.y + dy;
        out[i] = expand ? { type: 'L', relative: false, x, y } : { type: 'V', relative: false, y };
        break;
      case 'C':
        nextCubicX = s.x2 + dx;
        nextCubicY = s.y2 + dy;
        x = s.x + dx;
        y = s.y + dy;
        out[i] = {
          type: 'C',
          relative: false,
          x1: s.x1 + dx,
          y1: s.y1 + dy,
          x2: nextCubicX,
          y2: nextCubicY,
          x,
          y
        };
        break;
      case 'S': {
        const x1 = Number.isNaN(cubicX) ? x : 2 * x - cubicX;
        const y1 = Number.isNaN(cubicY) ? y : 2 * y - cubicY;
        nextCubicX = s.x2 + dx;
        nextCubicY = s.y2 + dy;
        x = s.x + dx;
        y = s.y + dy;
        out[i] = expand
          ? { type: 'C', relative: false, x1, y1, x2: nextCubicX, y2: nextCubicY, x, y }
          : { type: 'S', relative: false, x2: nextCubicX, y2: nextCubicY, x, y };
        break;
      }
      case 'Q':
        nextQuadX = s.x1 + dx;
        nextQuadY = s.y1 + dy;
        x = s.x + dx;
        y = s.y + dy;
        out[i] = { type: 'Q', relative: false, x1: nextQuadX, y1: nextQuadY, x, y };
        break;
      case 'T':
        nextQuadX = Number.isNaN(quadX) ? x : 2 * x - quadX;
        nextQuadY = Number.isNaN(quadY) ? y : 2 * y - quadY;
        x = s.x + dx;
        y = s.y + dy;
        out[i] = expand
          ? { type: 'Q', relative: false, x1: nextQuadX, y1: nextQuadY, x, y }
          : { type: 'T', relative: false, x, y };
        break;
      case 'A':
        x = s.x + dx;
        y = s.y + dy;
        out[i] = { ...s, relative: false, x, y };
        break;
      case 'Z':
        x = sx;
        y = sy;
        out[i] = { type: 'Z' };
        break;
    }

    // Controls of any other segment type reset to NaN, so a following S/T reflects nothing.
    cubicX = nextCubicX;
    cubicY = nextCubicY;
    quadX = nextQuadX;
    quadY = nextQuadY;
  }

  return out;
}

/** Converts segments to relative coordinates (the first moveto is relative to the origin). */
export function toRelativeSegments(segments: readonly PathSegment[]): PathSegment[] {
  const absolute = toAbsoluteSegments(segments);
  const out: PathSegment[] = new Array(absolute.length);
  let x = 0;
  let y = 0;
  let sx = 0;
  let sy = 0;

  for (let i = 0; i < absolute.length; i++) {
    const s = absolute[i]!;
    switch (s.type) {
      case 'Z':
        out[i] = s;
        x = sx;
        y = sy;
        continue;
      case 'H':
        out[i] = { type: 'H', relative: true, x: s.x - x };
        x = s.x;
        continue;
      case 'V':
        out[i] = { type: 'V', relative: true, y: s.y - y };
        y = s.y;
        continue;
      case 'C':
        out[i] = {
          ...s,
          relative: true,
          x1: s.x1 - x,
          y1: s.y1 - y,
          x2: s.x2 - x,
          y2: s.y2 - y,
          x: s.x - x,
          y: s.y - y
        };
        break;
      case 'S':
        out[i] = { ...s, relative: true, x2: s.x2 - x, y2: s.y2 - y, x: s.x - x, y: s.y - y };
        break;
      case 'Q':
        out[i] = { ...s, relative: true, x1: s.x1 - x, y1: s.y1 - y, x: s.x - x, y: s.y - y };
        break;
      default:
        out[i] = { ...s, relative: true, x: s.x - x, y: s.y - y };
    }

    x = s.x;
    y = s.y;
    if (s.type === 'M') {
      sx = x;
      sy = y;
    }
  }

  return out;
}

function transformArc(s: ArcTo, m: readonly number[]): PathSegment {
  const [a, b, c, d, e, f] = m as Matrix;
  const x = a * s.x + c * s.y + e;
  const y = b * s.x + d * s.y + f;
  const shape = transformArcShape(s, m);

  return shape === null
    ? { type: 'L', relative: false, x, y }
    : { ...s, ...shape, relative: false, x, y };
}

/**
 * Radii, rotation and sweep of an arc's ellipse under the linear part of a matrix; null where the matrix
 * (or the arc) is singular and the arc degrades to a line.
 */
export function transformArcShape(
  s: Pick<ArcTo, 'rx' | 'ry' | 'xAxisRotation' | 'sweep'>,
  m: readonly number[]
): Pick<ArcTo, 'rx' | 'ry' | 'xAxisRotation' | 'sweep'> | null {
  const [a, b, c, d] = m as Matrix;
  const det = a * d - b * c;
  // Singular relative to the matrix's own size (an absolute threshold would flatten arcs under tiny
  // scales).
  if (
    Math.abs(det) <= Number.EPSILON * Math.hypot(a, b) * Math.hypot(c, d)
    || s.rx === 0
    || s.ry === 0
  ) {
    return null;
  }

  // Image of the ellipse axes; the new radii are the singular values of the mapped axis matrix.
  const phi = (s.xAxisRotation * Math.PI) / 180;
  const cos = Math.cos(phi);
  const sin = Math.sin(phi);
  const ux = s.rx * (a * cos + c * sin);
  const uy = s.rx * (b * cos + d * sin);
  const vx = s.ry * (c * cos - a * sin);
  const vy = s.ry * (d * cos - b * sin);

  // Entries of the symmetric Gram matrix [u v]·[u v]ᵀ; its larger eigenvalue is the squared major radius.
  const xx = ux * ux + vx * vx;
  const xy = ux * uy + vx * vy;
  const yy = uy * uy + vy * vy;
  const root = Math.hypot(xx - yy, 2 * xy);
  const major = (xx + yy + root) / 2;

  // The product of both radii is |det| · rx · ry. Dividing it by the major radius avoids the
  // cancellation of (xx + yy - root) / 2 for eccentric ellipses.
  const majorRadius = Math.sqrt(major);
  const minorRadius = Math.abs(det * s.rx * s.ry) / majorRadius;

  // Direction of the major axis, scale-free (a circle has none and gets 0).
  const angle = Math.atan2(2 * xy, xx - yy) / 2;

  return {
    rx: majorRadius,
    ry: minorRadius,
    xAxisRotation: (angle * 180) / Math.PI,
    sweep: det < 0 ? (s.sweep ? 0 : 1) : s.sweep
  };
}

/**
 * Applies an affine matrix. Arcs stay arcs (exact ellipse-axis decomposition; reflections flip the
 * sweep, singular matrices degrade them to lines). The result is absolute with expanded shorthands.
 */
export function applyMatrixToSegments(
  segments: readonly PathSegment[],
  matrix: readonly number[]
): PathSegment[] {
  const abs = toAbsoluteSegments(segments, { expandShorthand: true });
  if (isIdentity(matrix)) return abs;

  const [a, b, c, d, e, f] = matrix as Matrix;

  for (let i = 0; i < abs.length; i++) {
    const s = abs[i]!;
    switch (s.type) {
      case 'C': {
        const { x1, y1, x2, y2 } = s;
        s.x1 = a * x1 + c * y1 + e;
        s.y1 = b * x1 + d * y1 + f;
        s.x2 = a * x2 + c * y2 + e;
        s.y2 = b * x2 + d * y2 + f;
        break;
      }
      case 'Q': {
        const { x1, y1 } = s;
        s.x1 = a * x1 + c * y1 + e;
        s.y1 = b * x1 + d * y1 + f;
        break;
      }
      case 'A':
        abs[i] = transformArc(s, matrix);
        continue;
      case 'Z':
        continue;
    }

    // The end point (controls were handled above; abs is a fresh copy, so mutating it is safe).
    if (s.type === 'M' || s.type === 'L' || s.type === 'C' || s.type === 'Q') {
      const { x, y } = s;
      s.x = a * x + c * y + e;
      s.y = b * x + d * y + f;
    }
  }

  return abs;
}

/** Exact bounding box: Bézier and arc extrema are solved analytically, not sampled. */
export function calculateBounds(segments: readonly PathSegment[]): PathBounds {
  const abs = toAbsoluteSegments(segments, { expandShorthand: true });
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const add = (px: number, py: number): void => {
    if (px < minX) {
      minX = px;
    }
    if (px > maxX) {
      maxX = px;
    }
    if (py < minY) {
      minY = py;
    }
    if (py > maxY) {
      maxY = py;
    }
  };
  const ts: number[] = [];
  let x = 0;
  let y = 0;
  let sx = 0;
  let sy = 0;

  for (const s of abs) {
    switch (s.type) {
      case 'M':
        x = sx = s.x;
        y = sy = s.y;
        add(x, y);
        continue;
      case 'Z':
        x = sx;
        y = sy;
        continue;
      case 'Q':
        // Solved directly: a degree-elevated cubic would leave a near-zero leading coefficient.
        addQuadraticExtrema(x, y, s.x1, s.y1, s.x, s.y);
        break;
      case 'C':
        addCubicExtrema(x, y, s.x1, s.y1, s.x2, s.y2, s.x, s.y);
        break;
      case 'A': {
        const center = getArcCenterParameters(s, { x, y });
        if (center) {
          addArcExtrema(center);
        }
        break;
      }
    }
    // Shorthands are expanded, so every remaining segment has an explicit end point.
    x = (s as { x: number }).x;
    y = (s as { y: number }).y;
    add(x, y);
  }

  function addCubicExtrema(
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    x3: number,
    y3: number
  ): void {
    ts.length = 0;
    cubicExtremaParameters(x0, x1, x2, x3, ts);
    cubicExtremaParameters(y0, y1, y2, y3, ts);

    for (const t of ts) {
      // Also rejects NaN; the end points are added by the caller.
      if (!(t > 0 && t < 1)) continue;

      // Bernstein weights of the cubic at t.
      const u = 1 - t;
      const w0 = u * u * u;
      const w1 = 3 * u * u * t;
      const w2 = 3 * u * t * t;
      const w3 = t * t * t;
      add(
        w0 * x0 + w1 * x1 + w2 * x2 + w3 * x3,
        w0 * y0 + w1 * y1 + w2 * y2 + w3 * y3
      );
    }
  }

  function addQuadraticExtrema(
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    x2: number,
    y2: number
  ): void {
    const candidates = [quadraticExtremumParameter(x0, x1, x2), quadraticExtremumParameter(y0, y1, y2)];
    for (const t of candidates) {
      if (!(t > 0 && t < 1)) continue;

      const u = 1 - t;
      const w0 = u * u;
      const w1 = 2 * u * t;
      const w2 = t * t;
      add(w0 * x0 + w1 * x1 + w2 * x2, w0 * y0 + w1 * y1 + w2 * y2);
    }
  }

  function addArcExtrema(c: NonNullable<ReturnType<typeof getArcCenterParameters>>): void {
    const cos = Math.cos(c.phi);
    const sin = Math.sin(c.phi);
    // Parameter angles where dx/dθ and dy/dθ of the rotated ellipse vanish (each also at +π).
    const ax = Math.atan2(-c.ry * sin, c.rx * cos);
    const ay = Math.atan2(c.ry * cos, c.rx * sin);

    for (const angle of [ax, ax + Math.PI, ay, ay + Math.PI]) {
      if (!angleOnArc(angle, c.startAngle, c.deltaAngle)) continue;

      const ca = Math.cos(angle);
      const sa = Math.sin(angle);
      add(
        c.cx + c.rx * ca * cos - c.ry * sa * sin,
        c.cy + c.rx * ca * sin + c.ry * sa * cos
      );
    }
  }

  if (minX === Infinity) {
    return { minX: 0, minY: 0, maxX: 0, maxY: 0, width: 0, height: 0 };
  }

  return { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY };
}

const TAU = Math.PI * 2;

/** Whether `angle` lies within the sweep; the 1e-12 tolerance keeps extrema exactly at an end point. */
function angleOnArc(angle: number, start: number, delta: number): boolean {
  if (Math.abs(delta) >= TAU - 1e-12) return true;

  const offset = delta >= 0 ? angle - start : start - angle;
  // Double modulo maps negative offsets into [0, TAU) as well.
  return ((offset % TAU) + TAU) % TAU <= Math.abs(delta) + 1e-12;
}
