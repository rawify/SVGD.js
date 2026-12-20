import { checkTolerance, getArcCenterParameters } from './arc.js';
import { toAbsoluteSegments } from './transform.js';
import type { PathSegment, Point } from './types.js';

/*
 * Flattening: curves and arcs become polylines that stay within a tolerance of the original.
 *
 * Every vertex lies on the drawing, and every bound below is a proven bound, not a sample:
 *
 * - Quadratic pieces: B(t) - L(t) = -(B''/2)(t - a)(b - t) for the chord L over [a, b], so the distance
 *   to the chord's line is |cross(B''/2, u)|·(b - a)²/4 for the chord direction u, and the curve stays
 *   over the chord when it moves along u at both ends.
 * - Vertices are placed where they are needed: for a chord over a short interval h the deviation is about
 *   |cross(B'', B')|/|B'|·h²/8, so the number of pieces is the integral of sqrt(|cross(B'', B')|/(8·tol·|B'|)).
 *   For a quadratic cross(B'', B') is constant, |B'| = 2|b|·sqrt(s² + δ²) along s = t - t*, and the
 *   substitution s = δ·sinh(w) turns the integral into δ·sqrt(|b|/(4·tol))·∫sqrt(cosh w) dw with a smooth
 *   integrand. Pieces that still exceed the tolerance are halved.
 * - Cubic pieces: the signed distance to the chord's line is a cubic polynomial with zeros at both ends,
 *   so its extremes are at the roots of a quadratic. The vertices follow the same density, integrated
 *   numerically.
 * - Arcs: a chord of a circle over the angle θ deviates by r(1 - cos(θ/2)); an ellipse is a linear image
 *   of the unit circle with second derivative at most max(rx, ry), so a chord over θ deviates by at most
 *   max(rx, ry)·θ²/8.
 */

type Quad = {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
};

function quadPoint(q: Quad, t: number): Point {
  const u = 1 - t;
  return {
    x: u * u * q.x0 + 2 * u * t * q.x1 + t * t * q.x2,
    y: u * u * q.y0 + 2 * u * t * q.y1 + t * t * q.y2
  };
}

/** Whether the chord of the quadratic over [a, b] is within `tolerance` of the curve. */
function chordFits(q: Quad, a: number, b: number, tolerance: number): boolean {
  const p = quadPoint(q, a);
  const r = quadPoint(q, b);
  const cx = r.x - p.x;
  const cy = r.y - p.y;
  const length = Math.hypot(cx, cy);
  // Half the second derivative.
  const bx = q.x0 - 2 * q.x1 + q.x2;
  const by = q.y0 - 2 * q.y1 + q.y2;
  const h = b - a;

  if (length === 0) {
    // The piece returns to its start: its farthest point is at most |b|·h²/4 away.
    return Math.hypot(bx, by) * h * h / 4 <= tolerance;
  }

  const ux = cx / length;
  const uy = cy / length;
  // Derivative / 2 at both ends; moving forward along u keeps the curve over the chord.
  const da = (q.x1 - q.x0 + a * bx) * ux + (q.y1 - q.y0 + a * by) * uy;
  const db = (q.x1 - q.x0 + b * bx) * ux + (q.y1 - q.y0 + b * by) * uy;
  const slack = -1e-9 * (Math.hypot(q.x1 - q.x0, q.y1 - q.y0) + Math.hypot(bx, by));
  if (da < slack || db < slack) return false;

  return Math.abs(bx * uy - by * ux) * h * h / 4 <= tolerance;
}

/** Parameters 0 < t < 1 of the vertices that flatten the quadratic within `tolerance`. */
function quadParameters(q: Quad, tolerance: number): number[] {
  // B'(t)/2 = a + t·b.
  const ax = q.x1 - q.x0;
  const ay = q.y1 - q.y0;
  const bx = q.x0 - 2 * q.x1 + q.x2;
  const by = q.y0 - 2 * q.y1 + q.y2;
  const bb = bx * bx + by * by;
  const out: number[] = [];

  if (bb === 0) return out;

  const tStar = -(ax * bx + ay * by) / bb;
  const delta = Math.abs(ax * by - ay * bx) / bb;
  const scale = Math.sqrt(Math.sqrt(bb) / (4 * tolerance));

  let guess: number[];
  if (delta * scale < 1e-12 || delta < 1e-12) {
    // Straight: only a reversal of direction needs a vertex.
    guess = tStar > 0 && tStar < 1 ? [tStar] : [];
  } else {
    const w0 = Math.asinh((0 - tStar) / delta);
    const w1 = Math.asinh((1 - tStar) / delta);
    // Cumulative ∫ sqrt(cosh w) dw on a grid (Simpson per cell; the integrand is smooth and convex).
    const cells = 64;
    const step = (w1 - w0) / cells;
    const f = (w: number): number => Math.sqrt(Math.cosh(w));
    const cumulative = new Float64Array(cells + 1);
    for (let i = 0; i < cells; i++) {
      const wa = w0 + i * step;
      cumulative[i + 1] = cumulative[i]! + (step / 6) * (f(wa) + 4 * f(wa + step / 2) + f(wa + step));
    }
    const total = cumulative[cells]!;
    const n = Math.ceil(delta * scale * total - 1e-9);
    guess = [];
    let cell = 0;
    for (let k = 1; k < n; k++) {
      const target = (total * k) / n;
      while (cell < cells - 1 && cumulative[cell + 1]! < target) cell++;
      const span = cumulative[cell + 1]! - cumulative[cell]!;
      const w = w0 + (cell + (span > 0 ? (target - cumulative[cell]!) / span : 0)) * step;
      guess.push(tStar + delta * Math.sinh(w));
    }
  }

  // Check every piece exactly and halve the ones that do not fit.
  const bounds = [0, ...guess.filter((t) => t > 0 && t < 1), 1];
  const refine = (a: number, b: number, depth: number): void => {
    if (depth < 30 && !chordFits(q, a, b, tolerance)) {
      const m = (a + b) / 2;
      refine(a, m, depth + 1);
      out.push(m);
      refine(m, b, depth + 1);
    }
  };
  for (let i = 0; i + 1 < bounds.length; i++) {
    refine(bounds[i]!, bounds[i + 1]!, 0);
    if (i + 2 < bounds.length) out.push(bounds[i + 1]!);
  }
  return out;
}

type Cubic = {
  /** Power basis: B(t) = a·t³ + b·t² + c·t + d. */
  ax: number;
  ay: number;
  bx: number;
  by: number;
  cx: number;
  cy: number;
  dx: number;
  dy: number;
};

function toPower(x0: number, y0: number, x1: number, y1: number, x2: number, y2: number, x3: number, y3: number): Cubic {
  return {
    ax: -x0 + 3 * x1 - 3 * x2 + x3,
    ay: -y0 + 3 * y1 - 3 * y2 + y3,
    bx: 3 * x0 - 6 * x1 + 3 * x2,
    by: 3 * y0 - 6 * y1 + 3 * y2,
    cx: 3 * (x1 - x0),
    cy: 3 * (y1 - y0),
    dx: x0,
    dy: y0
  };
}

function cubicPoint(c: Cubic, t: number): Point {
  return {
    x: ((c.ax * t + c.bx) * t + c.cx) * t + c.dx,
    y: ((c.ay * t + c.by) * t + c.cy) * t + c.dy
  };
}

/** Real roots of p·t² + q·t + r inside (lo, hi). */
function quadraticRootsIn(p: number, q: number, r: number, lo: number, hi: number): number[] {
  const roots: number[] = [];
  const scale = Math.max(Math.abs(p), Math.abs(q), Math.abs(r));
  if (scale === 0) return roots;
  if (Math.abs(p) <= 1e-12 * scale) {
    if (q !== 0) roots.push(-r / q);
  } else {
    const disc = q * q - 4 * p * r;
    if (disc >= 0) {
      // Numerically stable pair.
      const k = -0.5 * (q + Math.sign(q || 1) * Math.sqrt(disc));
      roots.push(k / p);
      if (k !== 0) roots.push(r / k);
    }
  }
  return roots.filter((t) => t > lo && t < hi);
}

/**
 * Whether the chord of the cubic over [a, b] is within `tolerance` of the curve. The signed distance to
 * the chord's line is a cubic polynomial with zeros at a and b, so its extremes are at the roots of a
 * quadratic; the curve stays over the chord when its derivative along the chord is never negative.
 */
function cubicChordFits(c: Cubic, a: number, b: number, tolerance: number): boolean {
  const p = cubicPoint(c, a);
  const r = cubicPoint(c, b);
  const lx = r.x - p.x;
  const ly = r.y - p.y;
  const length = Math.hypot(lx, ly);
  if (length === 0) {
    // A closed piece: its control polygon (from the end derivatives) contains it.
    const h = (b - a) / 3;
    const da = Math.hypot((3 * c.ax * a + 2 * c.bx) * a + c.cx, (3 * c.ay * a + 2 * c.by) * a + c.cy);
    const db = Math.hypot((3 * c.ax * b + 2 * c.bx) * b + c.cx, (3 * c.ay * b + 2 * c.by) * b + c.cy);
    return h * Math.max(da, db) <= tolerance;
  }

  const ux = lx / length;
  const uy = ly / length;
  // B'(t) = 3a·t² + 2b·t + c, projected on u (along) and on the normal (-uy, ux).
  const along = (t: number): number => (3 * c.ax * t * t + 2 * c.bx * t + c.cx) * ux + (3 * c.ay * t * t + 2 * c.by * t + c.cy) * uy;
  const pa = 3 * (c.ax * ux + c.ay * uy);
  const qa = 2 * (c.bx * ux + c.by * uy);
  const vertex = pa !== 0 ? -qa / (2 * pa) : NaN;
  // A control point on its anchor gives a zero derivative there; rounding must not count as reversal.
  const slack = -1e-9 * (3 * Math.hypot(c.ax, c.ay) + 2 * Math.hypot(c.bx, c.by) + Math.hypot(c.cx, c.cy));
  if (along(a) < slack || along(b) < slack || (vertex > a && vertex < b && along(vertex) < slack)) return false;

  const pn = 3 * (c.ay * ux - c.ax * uy);
  const qn = 2 * (c.by * ux - c.bx * uy);
  const rn = c.cy * ux - c.cx * uy;
  for (const t of quadraticRootsIn(pn, qn, rn, a, b)) {
    const q = cubicPoint(c, t);
    if (Math.abs((q.x - p.x) * uy - (q.y - p.y) * ux) > tolerance) return false;
  }
  return true;
}

/** Parameters 0 < t < 1 of the vertices that flatten the cubic within `tolerance`. */
function cubicParameters(c: Cubic, tolerance: number): number[] {
  // Density sqrt(|cross(B', B'')| / (8·tol·|B'|)) on a grid; Simpson per cell.
  const density = (t: number): number => {
    const vx = (3 * c.ax * t + 2 * c.bx) * t + c.cx;
    const vy = (3 * c.ay * t + 2 * c.by) * t + c.cy;
    const wx = 6 * c.ax * t + 2 * c.bx;
    const wy = 6 * c.ay * t + 2 * c.by;
    const speed = Math.hypot(vx, vy);
    return speed > 0 ? Math.sqrt(Math.abs(vx * wy - vy * wx) / speed) : 0;
  };
  const cells = 64;
  const cumulative = new Float64Array(cells + 1);
  for (let i = 0; i < cells; i++) {
    const ta = i / cells;
    const h = 1 / cells;
    cumulative[i + 1] = cumulative[i]! + (h / 6) * (density(ta) + 4 * density(ta + h / 2) + density(ta + h));
  }
  const total = cumulative[cells]!;
  const n = Math.ceil(total / Math.sqrt(8 * tolerance) - 1e-9);
  const guess: number[] = [];
  let cell = 0;
  for (let k = 1; k < n; k++) {
    const target = (total * k) / n;
    while (cell < cells - 1 && cumulative[cell + 1]! < target) cell++;
    const span = cumulative[cell + 1]! - cumulative[cell]!;
    guess.push((cell + (span > 0 ? (target - cumulative[cell]!) / span : 0)) / cells);
  }

  // Cusps (B' = 0) reverse the direction: they must be vertices, no chord across them can fit.
  const size = 3 * Math.hypot(c.ax, c.ay) + 2 * Math.hypot(c.bx, c.by) + Math.hypot(c.cx, c.cy);
  const xMoves = Math.abs(c.ax) + Math.abs(c.bx) + Math.abs(c.cx) > 1e-12 * size;
  const cusps = (xMoves ? quadraticRootsIn(3 * c.ax, 2 * c.bx, c.cx, 0, 1) : quadraticRootsIn(3 * c.ay, 2 * c.by, c.cy, 0, 1))
    .filter((t) => Math.hypot((3 * c.ax * t + 2 * c.bx) * t + c.cx, (3 * c.ay * t + 2 * c.by) * t + c.cy) <= 1e-9 * size);
  for (const t of cusps) guess.push(t);
  guess.sort((p, q) => p - q);

  const out: number[] = [];
  const bounds = [0, ...guess.filter((t) => t > 0 && t < 1), 1];
  const refine = (a: number, b: number, depth: number): void => {
    if (depth < 30 && !cubicChordFits(c, a, b, tolerance)) {
      const m = (a + b) / 2;
      refine(a, m, depth + 1);
      out.push(m);
      refine(m, b, depth + 1);
    }
  };
  for (let i = 0; i + 1 < bounds.length; i++) {
    refine(bounds[i]!, bounds[i + 1]!, 0);
    if (i + 2 < bounds.length) out.push(bounds[i + 1]!);
  }
  return out;
}

/**
 * Replaces every curve and arc by a polyline within `tolerance` of it (a proven bound, not a sample)
 * and returns absolute M, L and Z segments. Lines stay as they are. Vertices are spread by curvature,
 * so flat stretches get few points and tight bends many: the polyline needs about as few vertices as
 * the tolerance allows, which matters for plotters, laser cutters and G-code.
 */
export function flattenPath(segments: readonly PathSegment[], tolerance: number): PathSegment[] {
  checkTolerance(tolerance);
  const abs = toAbsoluteSegments(segments, { expandShorthand: true });
  const out: PathSegment[] = [];
  let x = 0;
  let y = 0;
  let sx = 0;
  let sy = 0;
  const lineTo = (px: number, py: number): void => {
    out.push({ type: 'L', relative: false, x: px, y: py });
  };
  const quad = (q: Quad): void => {
    for (const t of quadParameters(q, tolerance)) {
      const p = quadPoint(q, t);
      lineTo(p.x, p.y);
    }
    lineTo(q.x2, q.y2);
  };

  for (const s of abs) {
    switch (s.type) {
      case 'M':
        out.push({ type: 'M', relative: false, x: s.x, y: s.y });
        sx = s.x;
        sy = s.y;
        break;
      case 'Z':
        out.push({ type: 'Z' });
        x = sx;
        y = sy;
        continue;
      case 'L':
        lineTo(s.x, s.y);
        break;
      case 'Q':
        quad({ x0: x, y0: y, x1: s.x1, y1: s.y1, x2: s.x, y2: s.y });
        break;
      case 'C': {
        const c = toPower(x, y, s.x1, s.y1, s.x2, s.y2, s.x, s.y);
        for (const t of cubicParameters(c, tolerance)) {
          const p = cubicPoint(c, t);
          lineTo(p.x, p.y);
        }
        lineTo(s.x, s.y);
        break;
      }
      case 'A': {
        const center = getArcCenterParameters(s, { x, y });
        if (!center) {
          lineTo(s.x, s.y);
          break;
        }
        const big = Math.max(center.rx, center.ry);
        let maxAngle: number;
        if (center.rx === center.ry) {
          // Circle: sagitta r(1 - cos(θ/2)) <= tol.
          maxAngle = tolerance >= big ? Math.PI : 2 * Math.acos(1 - tolerance / big);
        } else {
          // Ellipse: max(rx, ry)·θ²/8 <= tol.
          maxAngle = Math.sqrt((8 * tolerance) / big);
        }
        const n = Math.max(1, Math.ceil(Math.abs(center.deltaAngle) / maxAngle - 1e-9));
        const cos = Math.cos(center.phi);
        const sin = Math.sin(center.phi);
        for (let i = 1; i < n; i++) {
          const angle = center.startAngle + (center.deltaAngle * i) / n;
          const ex = center.rx * Math.cos(angle);
          const ey = center.ry * Math.sin(angle);
          lineTo(center.cx + cos * ex - sin * ey, center.cy + sin * ex + cos * ey);
        }
        lineTo(s.x, s.y);
        break;
      }
      default:
        // H, V, S and T were expanded above.
        break;
    }
    // After the expansion every remaining segment has an end point.
    x = (s as { x: number }).x;
    y = (s as { y: number }).y;
  }

  return out;
}
