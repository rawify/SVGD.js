import { getArcCenterParameters } from './arc.js';
import { cubicRoots, quadraticRoots } from './roots.js';
import { applyMatrixToSegments, toAbsoluteSegments } from './transform.js';
import type {
  GeometryOptions,
  PathClosestPoint,
  PathIntersection,
  PathLengthProperties,
  PathSegment,
  Point,
  SamplingOptions
} from './types.js';

/**
 * Every drawing segment becomes one or more pieces, tagged with the index of the segment it came from:
 *
 * - `curve`: lines, quadratics and cubics in power basis (x(t) = ((ax t + bx) t + cx) t + dx). Lines keep
 *   a flag so their length is computed exactly.
 * - `arc`: an exact elliptical arc, θ(t) = t0 + t·dt with |dt| ≤ π/4 (arcs are split into eighth turns
 *   so that the uniform parameter T and the proximity sampling see a similar resolution as for
 *   curves).
 *
 * `scale` is the length of the control polygon (curves) or |dt|·max(rx, ry) (arcs); tolerances are
 * relative to it.
 */
type CurvePiece = {
  kind: 'curve';
  ax: number;
  bx: number;
  cx: number;
  dx: number;
  ay: number;
  by: number;
  cy: number;
  dy: number;
  source: number;
  line: boolean;
  scale: number;
};

type ArcPiece = {
  kind: 'arc';
  cx: number;
  cy: number;
  rx: number;
  ry: number;
  /** cos/sin of the x-axis rotation. */
  cos: number;
  sin: number;
  t0: number;
  dt: number;
  /** Index of this piece among the `parts` pieces of its arc segment. */
  part: number;
  parts: number;
  /** Exact end points, so consecutive pieces and segments join without gaps. */
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  source: number;
  line: false;
  scale: number;
};

type Piece = CurvePiece | ArcPiece;

type Subpath = {
  start: Point;
  end: Point;
  closed: boolean;
  first: number;
  count: number;
};

/** A zero-length subpath (`M5 5 Z`, `M5 5 L5 5`): drawn as a dot by round and square caps. */
type Dot = Point & { source: number };

type Compiled = {
  pieces: Piece[];
  subpaths: Subpath[];
  dots: Dot[];
};

/** A piece and a parameter on it, with the piece's index in the compiled list. */
type Located = {
  piece: Piece;
  t: number;
  index: number;
};

/** Closest point found on a piece list: piece index, piece parameter and distance. */
type ClosestHit = {
  index: number;
  t: number;
  distance: number;
};

function cubic(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  x3: number,
  y3: number,
  source: number,
  line: boolean
): CurvePiece {
  // Bernstein to power basis: P(t) = A t³ + B t² + C t + D.
  return {
    kind: 'curve',
    ax: -x0 + 3 * x1 - 3 * x2 + x3,
    bx: 3 * x0 - 6 * x1 + 3 * x2,
    cx: 3 * (x1 - x0),
    dx: x0,
    ay: -y0 + 3 * y1 - 3 * y2 + y3,
    by: 3 * y0 - 6 * y1 + 3 * y2,
    cy: 3 * (y1 - y0),
    dy: y0,
    source,
    line,
    scale: Math.hypot(x1 - x0, y1 - y0) + Math.hypot(x2 - x1, y2 - y1) + Math.hypot(x3 - x2, y3 - y2)
  };
}

function lineTo(x0: number, y0: number, x1: number, y1: number, source: number): CurvePiece {
  return {
    kind: 'curve',
    ax: 0,
    bx: 0,
    cx: x1 - x0,
    dx: x0,
    ay: 0,
    by: 0,
    cy: y1 - y0,
    dy: y0,
    source,
    line: true,
    scale: Math.hypot(x1 - x0, y1 - y0)
  };
}

/** Quadratic in power basis directly: no degree elevation, so the cubic coefficients are exactly zero. */
function quadratic(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  source: number
): CurvePiece {
  return {
    kind: 'curve',
    ax: 0,
    bx: x0 - 2 * x1 + x2,
    cx: 2 * (x1 - x0),
    dx: x0,
    ay: 0,
    by: y0 - 2 * y1 + y2,
    cy: 2 * (y1 - y0),
    dy: y0,
    source,
    line: false,
    scale: Math.hypot(x1 - x0, y1 - y0) + Math.hypot(x2 - x1, y2 - y1)
  };
}

const ARC_STEP = Math.PI / 4;

function arcPieces(
  s: Extract<PathSegment, { type: 'A' }>,
  x: number,
  y: number,
  source: number,
  out: Piece[]
): void {
  const c = getArcCenterParameters(s, { x, y });
  if (!c) {
    // Zero radius: drawn as a line (identical end points draw nothing).
    if (s.x !== x || s.y !== y) {
      out.push(lineTo(x, y, s.x, s.y, source));
    }
    return;
  }

  const cos = Math.cos(c.phi);
  const sin = Math.sin(c.phi);
  // The 1e-9 slack keeps exact multiples of ARC_STEP from gaining an extra piece.
  const n = Math.max(1, Math.ceil(Math.abs(c.deltaAngle) / ARC_STEP - 1e-9));
  const step = c.deltaAngle / n;
  let px = x;
  let py = y;

  for (let k = 0; k < n; k++) {
    const t0 = c.startAngle + k * step;
    // The last piece ends exactly on the segment's end point, not on a recomputed one.
    let qx = s.x;
    let qy = s.y;
    if (k < n - 1) {
      const ex = c.rx * Math.cos(t0 + step);
      const ey = c.ry * Math.sin(t0 + step);
      qx = c.cx + cos * ex - sin * ey;
      qy = c.cy + sin * ex + cos * ey;
    }
    out.push({
      kind: 'arc',
      cx: c.cx,
      cy: c.cy,
      rx: c.rx,
      ry: c.ry,
      cos,
      sin,
      t0,
      dt: step,
      part: k,
      parts: n,
      x0: px,
      y0: py,
      x1: qx,
      y1: qy,
      source,
      line: false,
      scale: Math.abs(step) * Math.max(c.rx, c.ry)
    });
    px = qx;
    py = qy;
  }
}

function compile(path: readonly PathSegment[]): Compiled {
  const pieces: Piece[] = [];
  const subpaths: Subpath[] = [];
  const dots: Dot[] = [];
  const abs = toAbsoluteSegments(path, { expandShorthand: true });
  let x = 0;
  let y = 0;
  let sx = 0;
  let sy = 0;
  let open = false;

  const addLine = (tx: number, ty: number, source: number): void => {
    if (tx === x && ty === y) return;
    pieces.push(lineTo(x, y, tx, ty, source));
  };
  const begin = (px: number, py: number): void => {
    if (!open) {
      subpaths.push({
        start: { x: px, y: py },
        end: { x: px, y: py },
        closed: false,
        first: pieces.length,
        count: 0
      });
      open = true;
    }
  };

  // A subpath with drawing commands but no pieces has zero length.
  const finish = (source: number): void => {
    const subpath = subpaths.at(-1);

    if (open && subpath) {
      subpath.count = pieces.length - subpath.first;

      if (subpath.count === 0) {
        dots.push({ x: subpath.start.x, y: subpath.start.y, source });
      }
    }
  };

  for (let i = 0; i < abs.length; i++) {
    const s = abs[i]!;
    if (s.type === 'M') {
      finish(i - 1);
      open = false;
      x = sx = s.x;
      y = sy = s.y;
      continue;
    }

    // An arc to its own start point is omitted entirely (SVG F.6.2): it opens no subpath, so no dot.
    if (s.type === 'A' && s.x === x && s.y === y) continue;

    begin(x, y);
    switch (s.type) {
      case 'Z':
        addLine(sx, sy, i);
        subpaths.at(-1)!.closed = true;
        finish(i);
        open = false;
        x = sx;
        y = sy;
        continue;
      case 'L':
        addLine(s.x, s.y, i);
        break;
      case 'Q':
        pieces.push(quadratic(x, y, s.x1, s.y1, s.x, s.y, i));
        break;
      case 'C':
        pieces.push(cubic(x, y, s.x1, s.y1, s.x2, s.y2, s.x, s.y, i, false));
        break;
      case 'A':
        arcPieces(s, x, y, i, pieces);
        break;
    }

    // Shorthands are expanded, so every remaining segment has an explicit end point.
    x = (s as { x: number }).x;
    y = (s as { y: number }).y;
    subpaths.at(-1)!.end = { x, y };
  }

  finish(abs.length - 1);
  return { pieces, subpaths, dots };
}

function point(p: Piece, t: number): Point {
  if (p.kind === 'curve') {
    return {
      x: ((p.ax * t + p.bx) * t + p.cx) * t + p.dx,
      y: ((p.ay * t + p.by) * t + p.cy) * t + p.dy
    };
  }
  // Arc ends are returned exactly, so pieces join without rounding gaps.
  if (t === 0) return { x: p.x0, y: p.y0 };
  if (t === 1) return { x: p.x1, y: p.y1 };

  const theta = p.t0 + t * p.dt;
  const ex = p.rx * Math.cos(theta);
  const ey = p.ry * Math.sin(theta);
  return { x: p.cx + p.cos * ex - p.sin * ey, y: p.cy + p.sin * ex + p.cos * ey };
}

function derivative(p: Piece, t: number): Point {
  if (p.kind === 'curve') {
    return {
      x: (3 * p.ax * t + 2 * p.bx) * t + p.cx,
      y: (3 * p.ay * t + 2 * p.by) * t + p.cy
    };
  }
  const theta = p.t0 + t * p.dt;
  const ex = -p.rx * Math.sin(theta) * p.dt;
  const ey = p.ry * Math.cos(theta) * p.dt;
  return { x: p.cos * ex - p.sin * ey, y: p.sin * ex + p.cos * ey };
}

function second(p: Piece, t: number): Point {
  if (p.kind === 'curve') return { x: 6 * p.ax * t + 2 * p.bx, y: 6 * p.ay * t + 2 * p.by };

  const theta = p.t0 + t * p.dt;
  const k = p.dt * p.dt;
  const ex = -p.rx * Math.cos(theta) * k;
  const ey = -p.ry * Math.sin(theta) * k;
  return { x: p.cos * ex - p.sin * ey, y: p.sin * ex + p.cos * ey };
}

const speed = (p: Piece, t: number): number => {
  if (p.kind === 'arc') {
    const theta = p.t0 + t * p.dt;
    return Math.abs(p.dt) * Math.hypot(p.rx * Math.sin(theta), p.ry * Math.cos(theta));
  }
  const d = derivative(p, t);
  return Math.hypot(d.x, d.y);
};

const clamp01 = (t: number): number => (t < 0 ? 0 : t > 1 ? 1 : t);
const unit = (v: Point): Point => {
  const length = Math.hypot(v.x, v.y);
  return length === 0 || !Number.isFinite(length)
    ? { x: 0, y: 0 }
    : { x: v.x / length, y: v.y / length };
};

/**
 * Unit tangent. Where the derivative vanishes (a control point on its end point), the direction the
 * derivative approaches is used, as renderers do for markers and caps.
 */
function tangentOf(p: Piece, t: number): Point {
  const tiny = 1e-12 * p.scale;
  const d = derivative(p, t);

  if (p.kind === 'arc' || Math.hypot(d.x, d.y) > tiny) {
    return unit(d);
  }

  // Near t the derivative is about P''(t)·(u - t): seen from inside the piece it points along ±P''.
  const sign = t < 1 ? 1 : -1;
  const dd = second(p, t);

  if (Math.hypot(dd.x, dd.y) > tiny) {
    return unit({ x: sign * dd.x, y: sign * dd.y });
  }

  // Both handles on the end point: the cubic term 6A decides.
  return unit({ x: p.ax, y: p.ay });
}

/** Whether the piece runs on a circle with constant speed (length proportional to t). */
const isCircular = (p: Piece): boolean => p.kind === 'arc' && p.rx === p.ry;

// ----------------------------------------------------------------------------- arc length

/** Default relative integration tolerance (relative to the control polygon length of each piece). */
const DEFAULT_TOLERANCE = 1e-10;

/** 10-point Gauss–Legendre nodes and weights on [-1, 1]. */
const GAUSS = (() => {
  const n = 10;
  const nodes: number[] = [];
  const weights: number[] = [];

  // Newton iteration on the Legendre polynomial P_n, starting from the usual cosine estimate of root i.
  for (let i = 1; i <= n; i++) {
    let z = Math.cos((Math.PI * (i - 0.25)) / (n + 0.5));
    let dp = 1;
    for (let k = 0; k < 100; k++) {
      let p1 = 1;
      let p2 = 0;
      for (let j = 1; j <= n; j++) {
        const p3 = p2;
        p2 = p1;
        p1 = ((2 * j - 1) * z * p2 - (j - 1) * p3) / j;
      }
      dp = (n * (z * p1 - p2)) / (z * z - 1);
      const previous = z;
      z = previous - p1 / dp;
      if (Math.abs(z - previous) < 1e-16) break;
    }
    nodes.push(z);
    weights.push(2 / ((1 - z * z) * dp * dp));
  }

  return { nodes, weights };
})();

function gauss(f: (u: number) => number, a: number, b: number): number {
  const h = (b - a) / 2;
  const m = (a + b) / 2;
  let sum = 0;
  for (let i = 0; i < GAUSS.nodes.length; i++) {
    sum += GAUSS.weights[i]! * f(m + h * GAUSS.nodes[i]!);
  }

  return sum * h;
}

/** Adaptive Gauss–Legendre quadrature: an interval is split until both halves agree with the whole. */
function integrate(f: (u: number) => number, a: number, b: number, eps: number): number {
  const step = (lo: number, hi: number, whole: number, tolerance: number, depth: number): number => {
    const mid = (lo + hi) / 2;
    const left = gauss(f, lo, mid);
    const right = gauss(f, mid, hi);
    if (depth <= 0 || Math.abs(left + right - whole) <= tolerance) return left + right;

    // Each half gets half the error budget.
    return step(lo, mid, left, tolerance / 2, depth - 1)
      + step(mid, hi, right, tolerance / 2, depth - 1);
  };

  return step(a, b, gauss(f, a, b), eps, 40);
}

/** Absolute tolerance for a piece from the relative one (with a floor for degenerate pieces). */
const absoluteTolerance = (p: Piece, tolerance: number): number =>
  Math.max(tolerance * p.scale, Number.MIN_VALUE);

/**
 * Arc length of a piece on [0, t]: exact for lines and circular arcs, adaptive Gauss–Legendre on the
 * speed otherwise (`eps` is absolute).
 */
function lengthTo(p: Piece, t: number, eps: number): number {
  if (t <= 0) return 0;
  if (p.line) return speed(p, 0) * t;
  if (isCircular(p)) return (p as ArcPiece).rx * Math.abs((p as ArcPiece).dt) * t;

  const f = (u: number): number => speed(p, u);
  if (p.kind === 'arc') return integrate(f, 0, t, eps);

  // Integrate between the minima of the speed: a cusp (speed 0) is a kink that defeats the error estimate.
  let sum = 0;
  let from = 0;
  for (const b of speedMinima(p)) {
    if (b >= t) break;
    sum += integrate(f, from, b, eps);
    from = b;
  }

  return sum + integrate(f, from, t, eps);
}

const minimaCache = new WeakMap<CurvePiece, number[]>();

/** Parameters in (0, 1) where d/dt |P'(t)|² vanishes (local extrema of the speed), sorted. */
function speedMinima(p: CurvePiece): number[] {
  let cached = minimaCache.get(p);
  if (cached) return cached;

  // P' = 3A t² + 2B t + C, P'' = 6A t + 2B; P'·P'' is a cubic.
  const aa = p.ax * p.ax + p.ay * p.ay;
  const ab = p.ax * p.bx + p.ay * p.by;
  const ac = p.ax * p.cx + p.ay * p.cy;
  const bb = p.bx * p.bx + p.by * p.by;
  const bc = p.bx * p.cx + p.by * p.cy;

  const roots: number[] = [];
  cubicRoots(18 * aa, 18 * ab, 4 * bb + 6 * ac, 2 * bc, roots);
  cached = roots.filter((t) => t > 0 && t < 1).sort((u, v) => u - v);
  minimaCache.set(p, cached);
  return cached;
}

/** Parameter t of a piece at which the arc length from 0 reaches `target` (Newton, bisection fallback). */
function parameterAt(p: Piece, target: number, total: number, eps: number): number {
  if (total <= 0) return 0;
  if (p.line || isCircular(p)) return clamp01(target / total);

  // Start from the proportional guess; [lo, hi] always brackets the solution.
  let lo = 0;
  let hi = 1;
  let t = clamp01(target / total);

  for (let i = 0; i < 60; i++) {
    const error = lengthTo(p, t, eps / 10) - target;
    if (error === 0) return t;

    if (error < 0) {
      lo = t;
    } else {
      hi = t;
    }

    const v = speed(p, t);
    const next = v > 0 ? t - error / v : NaN;
    // Converged: one last Newton step squares the remaining error – but only inside the bracket and
    // where the speed is about constant over the step; near a cusp (speed → 0) it can jump arbitrarily
    // far.
    if (Math.abs(error) <= eps) {
      if (!(next >= lo && next <= hi)) return t;
      const w = speed(p, next);
      return w <= 2 * v && w >= v / 2 ? next : t;
    }

    t = next > lo && next < hi ? next : (lo + hi) / 2;
    if (hi - lo <= 1e-16) break;
  }

  return t;
}

/**
 * Total length: exact for lines and circular arcs, adaptive Gauss–Legendre quadrature for curves and
 * elliptical arcs (relative tolerance per segment, default 1e-10).
 */
export function getTotalLength(path: readonly PathSegment[], options: GeometryOptions = {}): number {
  const tolerance = options.tolerance ?? DEFAULT_TOLERANCE;
  let sum = 0;
  for (const p of compile(path).pieces) {
    sum += lengthTo(p, 1, absoluteTolerance(p, tolerance));
  }

  return sum;
}

export function getPropertiesAtLength(
  path: readonly PathSegment[],
  length: number,
  options: GeometryOptions = {}
): PathLengthProperties {
  const tolerance = options.tolerance ?? DEFAULT_TOLERANCE;
  const { pieces } = compile(path);
  if (pieces.length === 0) {
    const start = toAbsoluteSegments(path).find((s) => s.type === 'M') as Point | undefined;
    return {
      length: 0,
      point: { x: start?.x ?? 0, y: start?.y ?? 0 },
      tangent: { x: 0, y: 0 },
      segmentIndex: -1
    };
  }

  const target = Math.max(0, length);
  let travelled = 0;

  for (let i = 0; i < pieces.length; i++) {
    const p = pieces[i]!;
    const eps = absoluteTolerance(p, tolerance);
    const own = lengthTo(p, 1, eps);
    // The last piece also takes lengths beyond the total, which clamp to its end.
    if (travelled + own >= target || i === pieces.length - 1) {
      const t = travelled + own >= target ? parameterAt(p, target - travelled, own, eps) : 1;
      return {
        length: Math.min(target, travelled + own),
        point: point(p, t),
        tangent: tangentOf(p, t),
        segmentIndex: p.source
      };
    }
    travelled += own;
  }

  throw new Error('unreachable');
}

export function getPointAtLength(
  path: readonly PathSegment[],
  length: number,
  options: GeometryOptions = {}
): Point {
  return getPropertiesAtLength(path, length, options).point;
}

// ----------------------------------------------------------------------------- uniform parameter T

/** Maps T in [0, 1] uniformly onto the cubic pieces of the path. */
function locate(pieces: Piece[], T: number): Located | null {
  if (pieces.length === 0) return null;

  const scaled = clamp01(T) * pieces.length;
  const index = Math.min(pieces.length - 1, Math.floor(scaled));
  return { piece: pieces[index]!, t: scaled - index, index };
}

/** Point at the uniform path parameter T (each cubic piece spans an equal share of [0, 1]). */
export function pointAtParameter(path: readonly PathSegment[], T: number): Point {
  const at = locate(compile(path).pieces, T);
  return at ? point(at.piece, at.t) : { x: 0, y: 0 };
}

export function tangentAtParameter(path: readonly PathSegment[], T: number): Point {
  const at = locate(compile(path).pieces, T);
  return at ? tangentOf(at.piece, at.t) : { x: 0, y: 0 };
}

export function normalAtParameter(path: readonly PathSegment[], T: number): Point {
  const t = tangentAtParameter(path, T);
  return { x: -t.y, y: t.x };
}

/** Signed curvature at T (positive turns counter-clockwise in a y-up system). */
export function curvatureAtParameter(path: readonly PathSegment[], T: number): number {
  const at = locate(compile(path).pieces, T);
  if (!at) return 0;

  const d = derivative(at.piece, at.t);
  const dd = second(at.piece, at.t);
  const v = Math.hypot(d.x, d.y);

  // Relative to the piece, so tiny drawings keep their curvature.
  return v <= 1e-12 * at.piece.scale ? 0 : (d.x * dd.y - d.y * dd.x) / (v * v * v);
}

/** Uniform parameter T at which the arc length reaches `length`. */
export function parameterAtLength(
  path: readonly PathSegment[],
  length: number,
  options: GeometryOptions = {}
): number {
  const tolerance = options.tolerance ?? DEFAULT_TOLERANCE;
  const { pieces } = compile(path);
  let travelled = 0;

  for (let i = 0; i < pieces.length; i++) {
    const eps = absoluteTolerance(pieces[i]!, tolerance);
    const own = lengthTo(pieces[i]!, 1, eps);
    if (travelled + own >= length) {
      return (i + parameterAt(pieces[i]!, Math.max(0, length - travelled), own, eps)) / pieces.length;
    }
    travelled += own;
  }

  return pieces.length ? 1 : 0;
}

// ----------------------------------------------------------------------------- proximity

/** Value of the polynomial with ascending coefficients at t (Horner). */
function evaluate(c: readonly number[], t: number): number {
  let v = 0;
  for (let i = c.length - 1; i >= 0; i--) v = v * t + c[i]!;
  return v;
}

/**
 * Real roots in [lo, hi] of the polynomial with ascending coefficients, by isolation: the roots of the
 * derivative split the interval into monotone stretches, and each stretch with a sign change holds
 * exactly one root, found by bisection. The derivative's roots are returned as well (`critical`), so a
 * touching root without sign change still becomes a candidate.
 */
function polynomialRoots(c: readonly number[], lo: number, hi: number, critical: number[] = []): number[] {
  let degree = c.length - 1;
  while (degree > 0 && c[degree] === 0) degree--;
  if (degree === 0) return [];
  if (degree === 1) {
    const t = -c[0]! / c[1]!;
    return t >= lo && t <= hi ? [t] : [];
  }

  const d: number[] = [];
  for (let i = 1; i <= degree; i++) d.push(i * c[i]!);
  const turns = polynomialRoots(d, lo, hi);
  critical.push(...turns);

  const roots: number[] = [];
  const bounds = [lo, ...turns, hi];
  for (let i = 0; i + 1 < bounds.length; i++) {
    let a = bounds[i]!;
    let b = bounds[i + 1]!;
    let fa = evaluate(c, a);
    const fb = evaluate(c, b);
    if (fa === 0) {
      roots.push(a);
      continue;
    }
    if (fa * fb > 0) continue;
    // Bisection to the last representable digit (at most 64 halvings of a unit interval).
    for (let k = 0; k < 64 && b - a > 0; k++) {
      const m = (a + b) / 2;
      if (m === a || m === b) break;
      const fm = evaluate(c, m);
      if (fm === 0) {
        a = b = m;
        break;
      }
      if (fa * fm < 0) {
        b = m;
      } else {
        a = m;
        fa = fm;
      }
    }
    roots.push((a + b) / 2);
  }
  if (evaluate(c, hi) === 0) roots.push(hi);
  return roots;
}

/**
 * Parameters where the distance from `target` to the piece can be smallest: both ends and every
 * stationary point of the squared distance. For a curve that is a root of (P(t) − X)·P'(t), a polynomial
 * of degree five; for an arc piece the stationary angles are the roots of a quartic after the
 * half-angle substitution around the piece's middle. Solved, not sampled, so no minimum is missed.
 */
function closestCandidates(p: Piece, target: Point): number[] {
  const out = [0, 1];

  if (p.kind === 'curve') {
    // P(t) − X with ascending coefficients, and P'(t).
    const px = [p.dx - target.x, p.cx, p.bx, p.ax];
    const py = [p.dy - target.y, p.cy, p.by, p.ay];
    const vx = [p.cx, 2 * p.bx, 3 * p.ax];
    const vy = [p.cy, 2 * p.by, 3 * p.ay];
    const g = [0, 0, 0, 0, 0, 0];
    for (let i = 0; i < 4; i++) {
      for (let j = 0; j < 3; j++) g[i + j] = g[i + j]! + px[i]! * vx[j]! + py[i]! * vy[j]!;
    }
    const critical: number[] = [];
    out.push(...polynomialRoots(g, 0, 1, critical), ...critical);
    return out;
  }

  // Target in the ellipse frame: E(θ) = (rx cos θ, ry sin θ).
  const qx = target.x - p.cx;
  const qy = target.y - p.cy;
  const x = p.cos * qx + p.sin * qy;
  const y = -p.sin * qx + p.cos * qy;

  // (E − X)·E' = k/2·sin 2θ + rx·x·sin θ − ry·y·cos θ with k = ry² − rx². With θ = m + φ:
  // α sin 2φ + β cos 2φ + γ sin φ + δ cos φ.
  const m = p.t0 + p.dt / 2;
  const k = p.ry * p.ry - p.rx * p.rx;
  const alpha = (k / 2) * Math.cos(2 * m);
  const beta = (k / 2) * Math.sin(2 * m);
  const gamma = p.rx * x * Math.cos(m) + p.ry * y * Math.sin(m);
  const delta = p.rx * x * Math.sin(m) - p.ry * y * Math.cos(m);

  // u = tan(φ/2), multiplied by (1 + u²)²; |φ| <= ARC_STEP / 2 keeps u small.
  const quartic = [beta + delta, 4 * alpha + 2 * gamma, -6 * beta, -4 * alpha + 2 * gamma, beta - delta];
  const limit = Math.tan(Math.abs(p.dt) / 4);
  const critical: number[] = [];
  for (const u of [...polynomialRoots(quartic, -limit, limit, critical), ...critical]) {
    const t = (2 * Math.atan(u) + p.dt / 2) / p.dt;
    if (t > 0 && t < 1) out.push(t);
  }
  return out;
}

/** A lower bound of the distance from `target` to the piece (control hull box, or the ellipse's circle). */
function distanceBound(p: Piece, target: Point): number {
  if (p.kind === 'arc') {
    return Math.max(0, Math.hypot(target.x - p.cx, target.y - p.cy) - Math.max(p.rx, p.ry));
  }
  // Bernstein control points from the power basis.
  const x1 = p.dx + p.cx / 3;
  const y1 = p.dy + p.cy / 3;
  const x2 = p.dx + (2 * p.cx + p.bx) / 3;
  const y2 = p.dy + (2 * p.cy + p.by) / 3;
  const x3 = p.ax + p.bx + p.cx + p.dx;
  const y3 = p.ay + p.by + p.cy + p.dy;
  const dx = Math.max(Math.min(p.dx, x1, x2, x3) - target.x, 0, target.x - Math.max(p.dx, x1, x2, x3));
  const dy = Math.max(Math.min(p.dy, y1, y2, y3) - target.y, 0, target.y - Math.max(p.dy, y1, y2, y3));
  return Math.hypot(dx, dy);
}

/** Closest point over all pieces, from the exact stationary points of every piece. */
function closest(pieces: Piece[], target: Point): ClosestHit | null {
  let best: {
    index: number;
    t: number;
    d2: number;
  } | null = null;

  for (let index = 0; index < pieces.length; index++) {
    const p = pieces[index]!;
    if (best && distanceBound(p, target) ** 2 > best.d2) continue;

    for (const t of closestCandidates(p, target)) {
      const q = point(p, t);
      const d2 = (q.x - target.x) ** 2 + (q.y - target.y) ** 2;
      if (!best || d2 < best.d2) {
        best = { index, t, d2 };
      }
    }
  }

  return best ? { index: best.index, t: best.t, distance: Math.sqrt(best.d2) } : null;
}

/** The nearest zero-length subpath, if any. */
function closestDot(dots: Dot[], target: Point): {
  dot: Dot;
  distance: number;
} | null {
  let best: {
    dot: Dot;
    distance: number;
  } | null = null;

  for (const dot of dots) {
    const distance = Math.hypot(dot.x - target.x, dot.y - target.y);

    if (!best || distance < best.distance) {
      best = { dot, distance };
    }
  }

  return best;
}

/**
 * The closest point of the path, with its segment, segment parameter `t` and uniform parameter `T`.
 * Zero-length subpaths count as points; a path without any drawing has no closest point (segment -1).
 */
export function closestPointOnPath(
  path: readonly PathSegment[],
  target: Point,
  _options: SamplingOptions = {}
): PathClosestPoint {
  const { pieces, dots } = compile(path);
  const hit = closest(pieces, target);
  const dot = closestDot(dots, target);

  if (dot && (!hit || dot.distance < hit.distance)) {
    return {
      point: { x: dot.dot.x, y: dot.dot.y },
      T: 0,
      segmentIndex: dot.dot.source,
      t: 0,
      distance: dot.distance
    };
  }

  if (!hit) {
    return { point: { x: 0, y: 0 }, T: 0, segmentIndex: -1, t: 0, distance: Infinity };
  }

  const p = pieces[hit.index]!;

  return {
    point: point(p, hit.t),
    T: (hit.index + hit.t) / pieces.length,
    segmentIndex: p.source,
    t: segmentParameter(p, hit.t),
    distance: hit.distance
  };
}

/** Index of the segment passing within `tolerance` of the point, or -1. */
export function getSegmentOfPoint(path: readonly PathSegment[], target: Point, tolerance = 2): number {
  const hit = closestPointOnPath(path, target);

  return hit.distance <= tolerance ? hit.segmentIndex : -1;
}

/**
 * Whether the point lies on the stroke of the given width: within `strokeWidth / 2` of the path, which
 * corresponds to round caps and round joins (no dashes, no miter or butt geometry). Zero-length
 * subpaths draw round dots.
 */
export function isPointInStroke(path: readonly PathSegment[], target: Point, strokeWidth = 1): boolean {
  return closestPointOnPath(path, target).distance <= strokeWidth / 2;
}

// ----------------------------------------------------------------------------- intersections

/**
 * Intersections of two paths. Line–line, line–curve and line–arc crossings are solved exactly (roots of
 * the signed distance polynomial, or a quadratic in the arc's unit-circle space); curve–curve crossings
 * are found by recursive subdivision and refined by Newton iteration. Thresholds are relative to the size
 * of the pieces, so results do not depend on the drawing scale.
 *
 * Where two pieces overlap (identical or collinear stretches), the end points of the overlapping part
 * are reported instead of a cloud of crossings. `tA`/`tB` are segment parameters in [0, 1].
 */
export function pathIntersections(
  a: readonly PathSegment[],
  b: readonly PathSegment[],
  options: SamplingOptions = {}
): PathIntersection[] {
  return intersect(compile(a).pieces, compile(b).pieces, options, Infinity);
}

type Box = [minX: number, minY: number, maxX: number, maxY: number];

/** Intersections of two piece lists, stopping after `limit` of them. */
function intersect(pa: Piece[], pb: Piece[], options: SamplingOptions, limit: number): PathIntersection[] {
  const boxesA = pa.map((p) => pieceBox(p));
  const boxesB = pb.map((p) => pieceBox(p));

  let size = 0;

  for (const box of [...boxesA, ...boxesB]) {
    size = Math.max(size, box[2] - box[0], box[3] - box[1]);
  }

  const merge = options.tolerance ?? 1e-9 * size;
  const out: PathIntersection[] = [];
  const seen = new PointSet(merge);

  // Segment pairs that run along each other: only the ends of their overlap are intersections.
  const overlapping = new Set<string>();
  const pairKey = (A: Piece, B: Piece): string => `${A.source} ${B.source}`;

  const add = (A: Piece, B: Piece, ta: number, tb: number, at: Point): void => {
    if (!seen.add(at)) {
      return;
    }

    out.push({
      point: at,
      segmentIndexA: A.source,
      segmentIndexB: B.source,
      tA: segmentParameter(A, ta),
      tB: segmentParameter(B, tb)
    });
  };

  // Sort and sweep along x: only pairs whose x ranges overlap are tested.
  const events = [
    ...boxesA.map((box, index) => ({ box, index, fromA: true })),
    ...boxesB.map((box, index) => ({ box, index, fromA: false }))
  ].sort((u, v) => u.box[0] - v.box[0]);

  const activeA: number[] = [];
  const activeB: number[] = [];

  for (const event of events) {
    const own = event.fromA ? activeA : activeB;
    const other = event.fromA ? activeB : activeA;
    const otherBoxes = event.fromA ? boxesB : boxesA;
    const piece = event.fromA ? pa[event.index]! : pb[event.index]!;

    // Drop boxes that end left of this one (slack is relative to the pieces involved).
    for (let k = other.length - 1; k >= 0; k--) {
      const otherIndex = other[k]!;
      const otherPiece = event.fromA ? pb[otherIndex]! : pa[otherIndex]!;
      const slack = 1e-9 * Math.max(piece.scale, otherPiece.scale);

      if (otherBoxes[otherIndex]![2] + slack < event.box[0]) {
        other.splice(k, 1);
      }
    }

    for (const otherIndex of other) {
      const A = event.fromA ? piece : pa[otherIndex]!;
      const B = event.fromA ? pb[otherIndex]! : piece;
      const boxA = event.fromA ? event.box : boxesA[otherIndex]!;
      const boxB = event.fromA ? boxesB[otherIndex]! : event.box;

      if (!boxesMeet(boxA, boxB, 1e-9 * Math.max(A.scale, B.scale))) {
        continue;
      }

      const { hits, overlap } = intersectPieces(A, B);

      if (overlap) {
        overlapping.add(pairKey(A, B));
      }

      for (const [ta, tb, at] of hits) {
        add(A, B, ta, tb, at);

        if (out.length >= limit) {
          return out;
        }
      }
    }

    own.push(event.index);
  }

  if (overlapping.size === 0) {
    return out;
  }

  // Pieces touching inside an overlap (joins of split arcs) are not ends of it: segment ends are.
  const isEnd = (t: number): boolean => t === 0 || t === 1;

  return out.filter((hit) => !overlapping.has(`${hit.segmentIndexA} ${hit.segmentIndexB}`)
    || isEnd(hit.tA)
    || isEnd(hit.tB));
}

const boxesMeet = (a: Box, b: Box, slack: number): boolean => a[0] <= b[2] + slack
  && b[0] <= a[2] + slack
  && a[1] <= b[3] + slack
  && b[1] <= a[3] + slack;

/** Points merged within a distance, found through a grid instead of comparing with every point. */
class PointSet {
  private readonly cells = new Map<string, Point[]>();

  constructor(private readonly radius: number) {}

  /** Adds the point unless one within the radius is known; returns whether it was added. */
  add(p: Point): boolean {
    const size = this.radius > 0 ? this.radius : 1;
    const cx = Math.floor(p.x / size);
    const cy = Math.floor(p.y / size);

    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (const q of this.cells.get(`${cx + dx},${cy + dy}`) ?? []) {
          if (Math.hypot(q.x - p.x, q.y - p.y) <= this.radius) {
            return false;
          }
        }
      }
    }

    const key = `${cx},${cy}`;
    const cell = this.cells.get(key);

    if (cell) {
      cell.push(p);
    } else {
      this.cells.set(key, [p]);
    }

    return true;
  }
}

type Hit = [ta: number, tb: number, point: Point];

/** Intersections of two pieces, and whether they overlap along a stretch. */
type PieceHits = {
  hits: Hit[];
  overlap: boolean;
};

/** A converged intersection point with its parameters on both pieces. */
type Crossing = {
  point: Point;
  ta: number;
  tb: number;
};

/** Segment parameter of a piece parameter (arcs are split into several pieces). */
const segmentParameter = (p: Piece, t: number): number =>
  (p.kind === 'arc' ? (p.part + t) / p.parts : t);

/** Whether a piece parameter is an end of its segment (not a join between pieces of one arc). */
const isSegmentEnd = (p: Piece, t: number): boolean =>
  p.kind === 'curve' || (t === 0 ? p.part === 0 : p.part === p.parts - 1);

/**
 * Bounding box of a piece on [t0, t1]: the control polygon for curves, the chord box plus sagitta for
 * arcs.
 */
function pieceBox(p: Piece, t0 = 0, t1 = 1): Box {
  const box: Box = [Infinity, Infinity, -Infinity, -Infinity];
  const add = (q: Point): void => {
    box[0] = Math.min(box[0], q.x);
    box[1] = Math.min(box[1], q.y);
    box[2] = Math.max(box[2], q.x);
    box[3] = Math.max(box[3], q.y);
  };

  const start = point(p, t0);
  const end = point(p, t1);

  add(start);
  add(end);

  if (p.kind === 'curve') {
    // Bézier control points of the sub-curve from its end derivatives.
    const h = (t1 - t0) / 3;
    const d0 = derivative(p, t0);
    const d1 = derivative(p, t1);

    add({ x: start.x + h * d0.x, y: start.y + h * d0.y });
    add({ x: end.x - h * d1.x, y: end.y - h * d1.y });
  } else {
    // An arc of at most π/4 lies within its chord's box grown by the sagitta bound.
    add(point(p, (t0 + t1) / 2));

    // Sagitta r·(1 - cos(θ/2)) with the larger radius, plus 1% margin against rounding.
    const grow = Math.max(p.rx, p.ry) * (1 - Math.cos(Math.abs(p.dt) * (t1 - t0) / 2)) * 1.01;

    box[0] -= grow;
    box[1] -= grow;
    box[2] += grow;
    box[3] += grow;
  }

  return box;
}

/** Intersections of two pieces, and whether they overlap along a stretch. */
function intersectPieces(A: Piece, B: Piece): PieceHits {
  if (A.line && B.line) return lineLine(A as CurvePiece, B as CurvePiece);
  if (A.line) return lineCurve(A as CurvePiece, B);

  if (B.line) {
    const { hits, overlap } = lineCurve(B as CurvePiece, A);

    return { hits: hits.map(([tb, ta, at]): Hit => [ta, tb, at]), overlap };
  }

  return curveCurve(A, B);
}

/** Slack on [0, 1] so that crossings exactly at piece ends survive rounding. */
const EDGE = 1e-12;
const NO_HITS: PieceHits = { hits: [], overlap: false };
const inUnit = (t: number): boolean => t >= -EDGE && t <= 1 + EDGE;

function lineLine(A: CurvePiece, B: CurvePiece): PieceHits {
  const rx = A.cx;
  const ry = A.cy;
  const sx = B.cx;
  const sy = B.cy;
  const qx = B.dx - A.dx;
  const qy = B.dy - A.dy;
  const lr = Math.hypot(rx, ry);
  const ls = Math.hypot(sx, sy);
  const den = rx * sy - ry * sx;

  // Cross products are compared relative to the line lengths, so the tests are scale-free.
  if (Math.abs(den) <= 1e-12 * lr * ls) {
    // Parallel: only collinear lines meet, along their overlap.
    if (Math.abs(qx * ry - qy * rx) > 1e-12 * lr * Math.max(lr, ls, Math.hypot(qx, qy))) return NO_HITS;

    const hits = collinearOverlap(A, B);
    return { hits, overlap: hits.length > 1 };
  }

  const ua = (qx * sy - qy * sx) / den;
  const ub = (qx * ry - qy * rx) / den;
  if (!inUnit(ua) || !inUnit(ub)) return NO_HITS;

  const ta = clamp01(ua);
  return { hits: [[ta, clamp01(ub), point(A, ta)]], overlap: false };
}

/** End points of the overlap of two collinear lines. */
function collinearOverlap(A: CurvePiece, B: CurvePiece): Hit[] {
  const l2 = A.cx * A.cx + A.cy * A.cy;
  // Parameter of the projection of q onto A.
  const along = (q: Point): number => ((q.x - A.dx) * A.cx + (q.y - A.dy) * A.cy) / l2;
  const b0 = along(point(B, 0));
  const b1 = along(point(B, 1));
  const lo = Math.max(0, Math.min(b0, b1));
  const hi = Math.min(1, Math.max(b0, b1));
  if (lo > hi + EDGE) return [];

  const toB = (ta: number): number => (b1 === b0 ? 0 : clamp01((ta - b0) / (b1 - b0)));
  const hits: Hit[] = [[lo, toB(lo), point(A, lo)]];
  if (hi - lo > EDGE) {
    hits.push([hi, toB(hi), point(A, hi)]);
  }

  return hits;
}

/** A line against a curve or an arc, solved exactly. */
function lineCurve(L: CurvePiece, C: Piece): PieceHits {
  const lx = L.cx;
  const ly = L.cy;
  const l2 = lx * lx + ly * ly;
  if (l2 === 0) return NO_HITS;

  const along = (q: Point): number => ((q.x - L.dx) * lx + (q.y - L.dy) * ly) / l2;
  const hits: Hit[] = [];
  const accept = (tc: number): void => {
    if (!inUnit(tc)) return;

    const t = clamp01(tc);
    const at = point(C, t);
    const u = along(at);
    if (inUnit(u)) {
      hits.push([clamp01(u), t, at]);
    }
  };

  if (C.kind === 'curve') {
    // Signed distance (times |L|) of C(t) from the line: a cubic in t.
    const a = lx * C.ay - ly * C.ax;
    const b = lx * C.by - ly * C.bx;
    const c = lx * C.cy - ly * C.cx;
    const d = lx * (C.dy - L.dy) - ly * (C.dx - L.dx);
    const size = Math.sqrt(l2) * Math.max(C.scale, Math.hypot(C.dx - L.dx, C.dy - L.dy));

    // All coefficients negligible relative to the geometry: the distance is zero everywhere.
    if (Math.max(Math.abs(a), Math.abs(b), Math.abs(c), Math.abs(d)) <= 1e-12 * size) {
      // The curve runs along the line.
      const overlap = overlapEnds(L, C);
      return overlap ? { hits: overlap, overlap: true } : NO_HITS;
    }

    const roots: number[] = [];
    cubicRoots(a, b, c, d, roots);
    for (const t of roots) {
      accept(polishLine(C, lx, ly, L, t));
    }

    return { hits, overlap: false };
  }

  // Arc: in its unit-circle space the line is U0 + s·V, and |U|² = 1 is a quadratic in s.
  const map = (q: Point): Point => {
    const x = q.x - C.cx;
    const y = q.y - C.cy;
    return { x: (C.cos * x + C.sin * y) / C.rx, y: (-C.sin * x + C.cos * y) / C.ry };
  };

  const u0 = map({ x: L.dx, y: L.dy });
  const u1 = map({ x: L.dx + lx, y: L.dy + ly });
  const vx = u1.x - u0.x;
  const vy = u1.y - u0.y;
  const qa = vx * vx + vy * vy;
  const qb = 2 * (u0.x * vx + u0.y * vy);
  const qc = u0.x * u0.x + u0.y * u0.y - 1;
  let disc = qb * qb - 4 * qa * qc;
  // A tangent line has a double root; rounding may push the discriminant just below zero.
  if (disc < 0 && disc >= -1e-12 * (qb * qb + 4 * qa * (qc + 2))) {
    disc = 0;
  }
  if (disc < 0) return NO_HITS;

  // Stable quadratic roots (see `quadraticRoots`); a double root is taken directly.
  const q = -0.5 * (qb + (qb < 0 ? -1 : 1) * Math.sqrt(disc));
  const ss = q === 0 ? [0] : [q / qa, qc / q];
  for (const s of disc === 0 ? [-qb / (2 * qa)] : ss) {
    if (!inUnit(s)) continue;

    // Angle offset from the piece start, wrapped into (-π, π] by atan2 of sin/cos.
    const theta = Math.atan2(u0.y + s * vy, u0.x + s * vx);
    const offset = Math.atan2(Math.sin(theta - C.t0), Math.cos(theta - C.t0));
    const t = offset / C.dt;
    if (!inUnit(t)) continue;

    const sa = clamp01(s);
    hits.push([sa, clamp01(t), point(L, sa)]);
  }

  return { hits, overlap: false };
}

/**
 * Two Newton steps on the signed distance of C(t) from the line (cubic roots lose digits near double
 * roots).
 */
function polishLine(C: CurvePiece, lx: number, ly: number, L: CurvePiece, t: number): number {
  for (let k = 0; k < 2; k++) {
    const q = point(C, t);
    const d = derivative(C, t);
    const f = lx * (q.y - L.dy) - ly * (q.x - L.dx);
    const df = lx * d.y - ly * d.x;
    if (df === 0) break;

    const next = t - f / df;
    // A large step means Newton left the root's basin: keep the solver's value.
    if (!Number.isFinite(next) || Math.abs(next - t) > 1e-6) break;

    t = next;
  }

  return t;
}

/**
 * If B runs along A (its interior samples lie on A), the end points of the shared stretch:
 * B's end points that lie on A and A's end points that lie on B. Null if they do not overlap.
 */
function overlapEnds(A: Piece, B: Piece): Hit[] | null {
  const tolerance = 1e-9 * Math.max(A.scale, B.scale);
  const on = (P: Piece, q: Point): Omit<ClosestHit, 'index'> | null => {
    const hit = closest([P], q);
    return hit && hit.distance <= tolerance ? { t: hit.t, distance: hit.distance } : null;
  };

  // At least two of three interior samples on the other piece count as running along it.
  const inner = [0.25, 0.5, 0.75].filter((t) => on(A, point(B, t))).length;
  const innerA = [0.25, 0.5, 0.75].filter((t) => on(B, point(A, t))).length;
  if (inner < 2 && innerA < 2) return null;

  // Joins between the pieces of one arc are not ends of the overlap.
  const hits: Hit[] = [];
  for (const tb of [0, 1]) {
    const hit = isSegmentEnd(B, tb) ? on(A, point(B, tb)) : null;
    if (hit) {
      hits.push([hit.t, tb, point(B, tb)]);
    }
  }
  for (const ta of [0, 1]) {
    const hit = isSegmentEnd(A, ta) ? on(B, point(A, ta)) : null;
    if (hit) {
      hits.push([ta, hit.t, point(A, ta)]);
    }
  }

  return hits;
}

/**
 * Leaves of the subdivision per pair before an overlap is suspected (genuine crossings are at most 9).
 */
const LEAF_BUDGET = 64;

/**
 * Curve against curve by recursive subdivision: parameter intervals whose boxes meet are halved until
 * they are small, then refined by Newton iteration. Many leaves mean the curves run along each other;
 * then the end points of the overlap are reported.
 */
function curveCurve(A: Piece, B: Piece): PieceHits {
  // Boxes below `flat` are handed to Newton; `slack` keeps touching boxes from being missed.
  const flat = 1e-3 * Math.max(A.scale, B.scale);
  const slack = 1e-9 * Math.max(A.scale, B.scale);
  const hits: Hit[] = [];

  let leaves = 0;

  const visit = (a0: number, a1: number, b0: number, b1: number, depth: number): void => {
    if (leaves > LEAF_BUDGET) return;

    const boxA = pieceBox(A, a0, a1);
    const boxB = pieceBox(B, b0, b1);

    if (!boxesMeet(boxA, boxB, slack)) return;

    const sizeA = Math.max(boxA[2] - boxA[0], boxA[3] - boxA[1]);
    const sizeB = Math.max(boxB[2] - boxB[0], boxB[3] - boxB[1]);

    if (depth >= 48 || (sizeA <= flat && sizeB <= flat)) {
      leaves += 1;

      const hit = refine(A, B, (a0 + a1) / 2, (b0 + b1) / 2);

      if (hit) {
        hits.push([hit.ta, hit.tb, hit.point]);
      }
      return;
    }

    // Halve the larger interval.
    if (sizeA >= sizeB) {
      const mid = (a0 + a1) / 2;

      visit(a0, mid, b0, b1, depth + 1);
      visit(mid, a1, b0, b1, depth + 1);
    } else {
      const mid = (b0 + b1) / 2;

      visit(a0, a1, b0, mid, depth + 1);
      visit(a0, a1, mid, b1, depth + 1);
    }
  };

  visit(0, 1, 0, 1, 0);

  if (leaves > LEAF_BUDGET) {
    const overlap = overlapEnds(A, B);

    if (overlap) {
      return { hits: overlap, overlap: true };
    }
  }

  return { hits, overlap: false };
}

/** Newton iteration on A(ta) = B(tb); null if it does not converge onto both pieces. */
function refine(A: Piece, B: Piece, ta: number, tb: number): Crossing | null {
  const tolerance = 1e-12 * Math.max(A.scale, B.scale);

  for (let k = 0; k < 30; k++) {
    const pa = point(A, ta);
    const pb = point(B, tb);
    const fx = pa.x - pb.x;
    const fy = pa.y - pb.y;
    if (Math.hypot(fx, fy) <= tolerance) return { point: pa, ta, tb };

    // Jacobian of A(ta) - B(tb) is [A' | -B']; stop where the tangents are (nearly) parallel.
    const da = derivative(A, ta);
    const db = derivative(B, tb);
    const det = -da.x * db.y + da.y * db.x;
    if (Math.abs(det) <= 1e-14 * Math.hypot(da.x, da.y) * Math.hypot(db.x, db.y)) break;

    ta = clamp01(ta - (-db.y * fx + db.x * fy) / det);
    tb = clamp01(tb - (-da.y * fx + da.x * fy) / det);
  }

  // Not converged to full precision: accept the result if it is still close enough.
  const pa = point(A, ta);
  const pb = point(B, tb);
  return Math.hypot(pa.x - pb.x, pa.y - pb.y) <= 1e-9 * Math.max(A.scale, B.scale)
    ? { point: pa, ta, tb }
    : null;
}

// ----------------------------------------------------------------------------- area and containment

/**
 * Signed area enclosed by the path (positive for counter-clockwise in a y-up system), computed exactly
 * with Green's theorem (closed forms for lines, Béziers and elliptical arcs). Open subpaths are closed
 * with a straight line, as for fills.
 */
export function pathArea(path: readonly PathSegment[]): number {
  // Products of coordinates overflow beyond ~1e154 (and underflow below ~1e-154): translate to the
  // first point (every subpath is closed, so the area does not change) and scale by a power of two
  // (exact).
  const abs = toAbsoluteSegments(path, { expandShorthand: true });
  let magnitude = 0;
  for (const s of abs) {
    for (const v of Object.values(s)) {
      if (typeof v === 'number') {
        magnitude = Math.max(magnitude, Math.abs(v));
      }
    }
  }

  if (magnitude > 1e100 || (magnitude > 0 && magnitude < 1e-100)) {
    const first = abs.find((s) => s.type === 'M') as Point | undefined;
    const k = 2 ** -Math.round(Math.log2(magnitude));
    const shifted = applyMatrixToSegments(abs, [1, 0, 0, 1, -(first?.x ?? 0), -(first?.y ?? 0)]);
    return area(applyMatrixToSegments(shifted, [k, 0, 0, k, 0, 0])) / k / k;
  }

  return area(abs);
}

function area(path: readonly PathSegment[]): number {
  const { pieces, subpaths } = compile(path);
  let twice = 0;

  for (const p of pieces) {
    if (p.kind === 'arc') {
      // Closed form for P(θ) = C + U cos θ + V sin θ: ∫ P × P' dθ = C × (P1 - P0) + |U × V| Δθ.
      twice += p.cx * (p.y1 - p.y0) - p.cy * (p.x1 - p.x0) + p.rx * p.ry * p.dt;
    } else {
      // ∫ x y' - y x' dt over [0, 1] for the power-basis cubic.
      twice += integrateCross(p.ax, p.bx, p.cx, p.dx, p.ay, p.by, p.cy, p.dy);
    }
  }

  // Implicit closing line of open subpaths.
  for (const s of subpaths) {
    if (!s.closed) {
      twice += s.end.x * s.start.y - s.start.x * s.end.y;
    }
  }

  return twice / 2;
}

function integrateCross(
  ax: number,
  bx: number,
  cx: number,
  dx: number,
  ay: number,
  by: number,
  cy: number,
  dy: number
): number {
  // x = [dx, cx, bx, ax] (ascending powers), y' = [cy, 2by, 3ay]; integrate x·y' - y·x'.
  const x = [dx, cx, bx, ax];
  const y = [dy, cy, by, ay];
  let sum = 0;

  for (let i = 0; i < 4; i++) {
    for (let j = 1; j < 4; j++) {
      // x_i t^i · j y_j t^(j-1)  -  y_i t^i · j x_j t^(j-1), integrated: / (i + j)
      sum += (j * (x[i]! * y[j]! - y[i]! * x[j]!)) / (i + j);
    }
  }

  return sum;
}

/** Winding contribution of a piece for a ray from `target` towards +x. */
function winding(p: Piece, target: Point): number {
  // Split into y-monotone parts where y'(t) vanishes.
  const ts = [0];
  const roots: number[] = [];
  if (p.kind === 'curve') {
    quadraticRoots(3 * p.ay, 2 * p.by, p.cy, roots);
  } else {
    // y'(θ) ∝ cos φ · ry · cos θ - sin φ · rx · sin θ vanishes at θ* + kπ.
    const base = Math.atan2(p.cos * p.ry, p.sin * p.rx);
    const k0 = Math.floor((p.t0 - base) / Math.PI);
    // A piece spans at most π/4, so these four candidates cover every θ* + kπ near it.
    for (let k = k0 - 1; k <= k0 + 2; k++) {
      roots.push((base + k * Math.PI - p.t0) / p.dt);
    }
  }
  for (const t of roots.sort((u, v) => u - v)) {
    if (t > 0 && t < 1 && t !== ts.at(-1)) {
      ts.push(t);
    }
  }
  ts.push(1);

  let w = 0;
  for (let k = 0; k + 1 < ts.length; k++) {
    let lo = ts[k]!;
    let hi = ts[k + 1]!;
    const y0 = point(p, lo).y;
    const y1 = point(p, hi).y;
    const up = y1 > y0;
    // Half-open rule: count crossings with y0 <= y < y1 (upwards) or y1 <= y < y0 (downwards).
    if (up ? !(y0 <= target.y && target.y < y1) : !(y1 <= target.y && target.y < y0)) continue;

    // Bisection for the crossing height on the monotone part; 60 halvings reach double precision.
    for (let i = 0; i < 60; i++) {
      const mid = (lo + hi) / 2;
      if ((point(p, mid).y < target.y) === up) {
        lo = mid;
      } else {
        hi = mid;
      }
    }

    if (point(p, (lo + hi) / 2).x > target.x) {
      w += up ? 1 : -1;
    }
  }

  return w;
}

/** Whether the point lies inside the filled path; open subpaths are closed implicitly. */
export function isPointInPath(
  path: readonly PathSegment[],
  target: Point,
  options: { fillRule?: 'nonzero' | 'evenodd' } = {}
): boolean {
  const { pieces, subpaths } = compile(path);
  let w = 0;
  for (const p of pieces) {
    w += winding(p, target);
  }

  // Open subpaths are closed implicitly, as for fills.
  for (const s of subpaths) {
    if (s.closed) continue;

    const { start, end } = s;
    if (end.x !== start.x || end.y !== start.y) {
      w += winding(lineTo(end.x, end.y, start.x, start.y, -1), target);
    }
  }

  return options.fillRule === 'evenodd' ? (w & 1) === 1 : w !== 0;
}

/**
 * Whether `inner` lies completely inside the fill of `outer`: no boundaries cross, every subpath of
 * `inner` lies inside `outer`, and no boundary of `outer` inside `inner` changes the fill (a hole).
 */
export function isPathContainedInPath(
  inner: readonly PathSegment[],
  outer: readonly PathSegment[],
  options: SamplingOptions & { fillRule?: 'nonzero' | 'evenodd' } = {}
): boolean {
  const innerPaths = compile(inner);
  const outerPaths = compile(outer);

  if (innerPaths.pieces.length === 0) return false;

  // One crossing decides.
  if (intersect(innerPaths.pieces, outerPaths.pieces, options, 1).length > 0) return false;

  const inside = (path: readonly PathSegment[], q: Point): boolean => isPointInPath(path, q, options);

  for (const subpath of innerPaths.subpaths) {
    const piece = innerPaths.pieces[subpath.first];

    if (subpath.count > 0 && piece && !inside(outer, point(piece, 0.5))) {
      return false;
    }
  }

  for (const subpath of outerPaths.subpaths) {
    const piece = outerPaths.pieces[subpath.first];

    if (subpath.count === 0 || !piece) continue;

    const q = point(piece, 0.5);

    if (!inside(inner, q)) continue;

    // A boundary of `outer` inside `inner`: the fill on both sides must be inside `outer`.
    const n = tangentOf(piece, 0.5);
    const step = 1e-6 * Math.max(piece.scale, Number.MIN_VALUE);

    if (!inside(outer, { x: q.x - n.y * step, y: q.y + n.x * step })
      || !inside(outer, { x: q.x + n.y * step, y: q.y - n.x * step })) {
      return false;
    }
  }

  return true;
}
