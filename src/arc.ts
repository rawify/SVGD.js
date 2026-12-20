import type { ArcCenterParameters, ArcTo, CubicTo, Point } from './types.js';

const TAU = Math.PI * 2;

/** Signed angle from u to v; atan2 stays accurate near 0 and ±π, where acos loses half the digits. */
function vectorAngle(ux: number, uy: number, vx: number, vy: number): number {
  return Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
}

/**
 * Center parameterization of an arc (SVG 1.1 implementation notes F.6.5, with out-of-range radii scaled
 * up as renderers do). `null` for arcs that are drawn as a line (a zero radius) or not at all
 * (identical end points).
 */
export function getArcCenterParameters(arc: ArcTo, from: Point): ArcCenterParameters | null {
  if (arc.x === from.x && arc.y === from.y) return null;

  let rx = Math.abs(arc.rx);
  let ry = Math.abs(arc.ry);
  const phi = (arc.xAxisRotation * Math.PI) / 180;
  const cosPhi = Math.cos(phi);
  const sinPhi = Math.sin(phi);

  const dx2 = (from.x - arc.x) / 2;
  const dy2 = (from.y - arc.y) / 2;
  const x1p = cosPhi * dx2 + sinPhi * dy2;
  const y1p = -sinPhi * dx2 + cosPhi * dy2;

  if (rx === 0 || ry === 0) {
    return null;
  }

  // Work in the unit-circle space of the ellipse (a, b = half chord / radius): scale-free, so neither
  // tiny nor huge coordinates under- or overflow.
  let a = x1p / rx;
  let b = y1p / ry;
  const lambda = Math.hypot(a, b);
  if (lambda > 1) {
    rx *= lambda;
    ry *= lambda;
    a /= lambda;
    b /= lambda;
  }

  const sign = arc.largeArc === arc.sweep ? -1 : 1;
  // Scaled-up radii put the center exactly on the chord midpoint; computing it would only give the
  // square root of rounding noise there (a center error of ~1e-8 of the radius).
  const coef = lambda >= 1 ? 0 : (sign * Math.sqrt(Math.max(0, 1 - lambda * lambda))) / lambda;

  const cxp = coef * rx * b;
  const cyp = -coef * ry * a;

  const cx = cosPhi * cxp - sinPhi * cyp + (from.x + arc.x) / 2;
  const cy = sinPhi * cxp + cosPhi * cyp + (from.y + arc.y) / 2;

  const ux = a - coef * b;
  const uy = b + coef * a;
  const vx = -a - coef * b;
  const vy = -b + coef * a;

  const startAngle = vectorAngle(1, 0, ux, uy);
  let deltaAngle = vectorAngle(ux, uy, vx, vy);

  if (arc.sweep === 0 && deltaAngle > 0) {
    deltaAngle -= TAU;
  }
  if (arc.sweep === 1 && deltaAngle < 0) {
    deltaAngle += TAU;
  }

  return { cx, cy, rx, ry, phi, startAngle, deltaAngle };
}

function cubicForUnitArc(start: number, delta: number) {
  // Standard control-handle length for a circular arc of angle delta: exact at both ends and the midpoint.
  const alpha = (4 / 3) * Math.tan(delta / 4);
  const x1 = Math.cos(start);
  const y1 = Math.sin(start);
  const x2 = Math.cos(start + delta);
  const y2 = Math.sin(start + delta);

  return {
    p1: { x: x1 - y1 * alpha, y: y1 + x1 * alpha },
    p2: { x: x2 + y2 * alpha, y: y2 - x2 * alpha },
    p: { x: x2, y: y2 }
  };
}

function mapToEllipse(x: number, y: number, center: Point, rx: number, ry: number, phi: number): Point {
  const cosPhi = Math.cos(phi);
  const sinPhi = Math.sin(phi);
  return {
    x: center.x + rx * x * cosPhi - ry * y * sinPhi,
    y: center.y + rx * x * sinPhi + ry * y * cosPhi
  };
}

/**
 * Approximates an arc by cubics, one per `maxAngle` (default a quarter turn; radial error about
 * 2.7e-4 of the radius per quarter, 4.2e-6 per eighth).
 */
export function arcSegmentToCubics(arc: ArcTo, from: Point, maxAngle = Math.PI / 2): CubicTo[] {
  if (arc.x === from.x && arc.y === from.y) {
    return [];
  }

  const center = getArcCenterParameters(arc, from);
  if (!center) {
    return [
      {
        type: 'C',
        relative: false,
        x1: from.x,
        y1: from.y,
        x2: arc.x,
        y2: arc.y,
        x: arc.x,
        y: arc.y
      }
    ];
  }

  // The 1e-9 slack keeps exactly-divisible angles (e.g. a half turn) from gaining an extra segment.
  const segs = Math.max(1, Math.ceil(Math.abs(center.deltaAngle) / maxAngle - 1e-9));
  const step = center.deltaAngle / segs;

  const out: CubicTo[] = [];
  for (let i = 0; i < segs; i++) {
    const a0 = center.startAngle + i * step;
    const piece = cubicForUnitArc(a0, step);

    const centerPoint = { x: center.cx, y: center.cy };
    const cp1 = mapToEllipse(piece.p1.x, piece.p1.y, centerPoint, center.rx, center.ry, center.phi);
    const cp2 = mapToEllipse(piece.p2.x, piece.p2.y, centerPoint, center.rx, center.ry, center.phi);
    const p = mapToEllipse(piece.p.x, piece.p.y, centerPoint, center.rx, center.ry, center.phi);

    out.push({
      type: 'C',
      relative: false,
      x1: cp1.x,
      y1: cp1.y,
      x2: cp2.x,
      y2: cp2.y,
      x: p.x,
      y: p.y
    });
  }

  const tail = out.at(-1);
  if (tail) {
    tail.x = arc.x;
    tail.y = arc.y;
  }

  return out;
}

/** Largest radial deviation of the standard cubic from a unit circle arc of the given angle. */
function unitArcError(delta: number): number {
  const piece = cubicForUnitArc(0, delta);
  const k = (4 / 3) * Math.tan(delta / 4);
  // Controls of the piece from (1, 0): (1, k), p1 and p2 mirror each other about the bisector.
  const radius = (t: number): number => {
    const u = 1 - t;
    const x = u * u * u + 3 * u * u * t + 3 * u * t * t * piece.p2.x + t * t * t * piece.p.x;
    const y = 3 * u * u * t * k + 3 * u * t * t * piece.p2.y + t * t * t * piece.p.y;
    return Math.abs(Math.hypot(x, y) - 1);
  };

  // The deviation is symmetric about t = 1/2 and has one maximum on each half: sample, then refine.
  let best = 0;
  let bestT = 0;
  for (let i = 1; i < 32; i++) {
    const e = radius(i / 64);
    if (e > best) {
      best = e;
      bestT = i / 64;
    }
  }
  let lo = Math.max(0, bestT - 1 / 64);
  let hi = Math.min(0.5, bestT + 1 / 64);
  for (let i = 0; i < 40; i++) {
    const m1 = lo + (hi - lo) / 3;
    const m2 = hi - (hi - lo) / 3;
    if (radius(m1) < radius(m2)) {
      lo = m1;
    } else {
      hi = m2;
    }
  }
  return Math.max(best, radius((lo + hi) / 2));
}

/**
 * Largest arc angle (at most a half turn) whose cubic stays within `tolerance` of an ellipse with the
 * larger radius `radius`. The ellipse is a linear image of the unit circle that stretches no distance
 * by more than `radius`, so the circle's radial error times `radius` bounds the distance.
 */
export function arcAngleForTolerance(tolerance: number, radius: number): number {
  if (!(radius > 0) || unitArcError(Math.PI) * radius <= tolerance) return Math.PI;

  let lo = 0;
  let hi = Math.PI;
  for (let i = 0; i < 50; i++) {
    const mid = (lo + hi) / 2;
    if (unitArcError(mid) * radius <= tolerance) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  return lo;
}

/** Throws unless `tolerance` is a finite positive number. */
export function checkTolerance(tolerance: number): void {
  if (!Number.isFinite(tolerance) || tolerance <= 0) {
    throw new RangeError('Tolerance must be a finite positive number');
  }
}

/** `arcSegmentToCubics` with as few pieces as keep the cubics within `tolerance` of the arc. */
export function arcSegmentToCubicsWithin(arc: ArcTo, from: Point, tolerance: number): CubicTo[] {
  checkTolerance(tolerance);
  const center = getArcCenterParameters(arc, from);
  const maxAngle = center ? arcAngleForTolerance(tolerance, Math.max(center.rx, center.ry)) : Math.PI / 2;
  return arcSegmentToCubics(arc, from, maxAngle);
}
