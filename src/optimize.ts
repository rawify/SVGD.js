import { arcSegmentToCubics, getArcCenterParameters } from './arc.js';
import { commandLetter, formatNumber, minifyNumber, roundTo, segmentValues } from './format.js';
import { calculateBounds, toAbsoluteSegments } from './transform.js';
import type { ArcTo, OptimizeOptions, PathSegment, Point } from './types.js';

/**
 * Path data optimizer.
 *
 * 1. Canonical form: absolute M/L/C/Q/A/Z with every control point explicit.
 * 2. Geometry (on exact values): drop no-ops, straighten flat curves and arcs, cubics to arcs or
 *    quadratics, merge arcs of one circle, optionally merge collinear lines.
 * 3. Rounding (skipped in strict mode): absolute coordinates are rounded, so relative values derived from
 *    them never accumulate error; arc radii keep extra digits where the arc would visibly move.
 * 4. Cleanup on the final values: segments that rounded to nothing, closing lines, redundant movetos.
 * 5. Encoding: H/V/S/T where the final values allow them, and per segment the absolute or relative form,
 *    chosen by dynamic programming over the exact output length including omitted command letters
 *    and separators.
 */

type Canon =
  | { type: 'M' | 'L'; x: number; y: number }
  | {
      type: 'C';
      x1: number;
      y1: number;
      x2: number;
      y2: number;
      x: number;
      y: number;
      /** Decimals of the first control point where they exceed the precision (see `controlDigits`). */
      d1?: number;
      /** Decimals of the second control point where they exceed the precision. */
      d2?: number;
    }
  | { type: 'Q'; x1: number; y1: number; x: number; y: number; d1?: number }
  | {
      type: 'A';
      rx: number;
      ry: number;
      rot: number;
      large: 0 | 1;
      sweep: 0 | 1;
      x: number;
      y: number;
      /** Radius as written, where it was rounded to other than the requested precision. */
      rxText?: string;
      ryText?: string;
    }
  | { type: 'Z' };

type Drawn = Exclude<Canon, { type: 'Z' }>;
type Arc = Extract<Canon, { type: 'A' }>;
type Cubic = Extract<Canon, { type: 'C' }>;

type Circle = {
  x: number;
  y: number;
  r: number;
};

const EPS = 1e-9;
const near = (a: number, b: number, tolerance = EPS): boolean => Math.abs(a - b) <= tolerance;

/**
 * Largest change of a tangent direction that a rewrite may cause at a segment end (half a degree).
 * Shape tolerances alone would allow visible corners at smooth joins under strong magnification.
 */
const MAX_TURN = Math.PI / 360;

type Vector = [number, number] | null;

/** First non-degenerate direction among the candidates. */
function direction(...candidates: Array<[number, number]>): Vector {
  for (const v of candidates) {
    if (Math.abs(v[0]) + Math.abs(v[1]) > 1e-12) return v;
  }
  return null;
}

/** Whether two directions differ by at most `limit` radians (undefined directions always agree). */
function sameDirection(a: Vector, b: Vector, limit = MAX_TURN): boolean {
  if (!a || !b) return true;

  // Angle between the vectors: atan2(cross, dot).
  return Math.abs(Math.atan2(a[0] * b[1] - a[1] * b[0], a[0] * b[0] + a[1] * b[1])) <= limit;
}

/**
 * Decimal places of the shortest round-trip form of `v` (`0.25` → 2, `1.5e-7` → 8, `1e21` → 0).
 * Parsed input numbers carry exactly the digits that were written.
 */
function decimals(v: number): number {
  const text = String(Math.abs(v));
  const e = text.indexOf('e');
  const mantissa = e < 0 ? text : text.slice(0, e);
  const dot = mantissa.indexOf('.');
  const fraction = dot < 0 ? 0 : mantissa.length - dot - 1;
  const exponent = e < 0 ? 0 : Number(text.slice(e + 1));
  return Math.max(0, fraction - exponent);
}

/**
 * Exact decimal arithmetic for strict mode: the sum of numbers with at most k decimals has at most k
 * decimals, so rounding the floating-point result to k places yields the exact decimal result
 * (`0.1 + 0.2` → `0.3`). Falls back to plain floating point where the digits do not fit a double.
 */
function decimalSum(a: number, b: number, factor = 1): number {
  const value = a + factor * b;
  const digits = Math.max(decimals(a), decimals(b));
  // 10^22 is the largest exactly representable power of ten (see `roundTo`).
  return digits > 22 ? value : roundTo(value, digits);
}

const decimalDifference = (a: number, b: number): number => decimalSum(a, b, -1);

/** 2·c − prev, the reflection of a control point, in exact decimal arithmetic. */
const decimalReflect = (c: number, prev: number): number => decimalSum(c, decimalDifference(c, prev));

/** Absolute segments with expanded shorthands, as `toAbsoluteSegments`, but in exact decimal arithmetic. */
function toAbsoluteDecimal(segments: readonly PathSegment[]): PathSegment[] {
  const out: PathSegment[] = [];
  let x = 0;
  let y = 0;
  let sx = 0;
  let sy = 0;
  // Last control points, for reflecting into S/T (NaN after anything else).
  let cubicX = NaN;
  let cubicY = NaN;
  let quadX = NaN;
  let quadY = NaN;

  for (const s of segments) {
    if (s.type === 'Z') {
      out.push(s);
      x = sx;
      y = sy;
      cubicX = cubicY = quadX = quadY = NaN;
      continue;
    }

    const ax = (v: number): number => (s.relative ? decimalSum(x, v) : v);
    const ay = (v: number): number => (s.relative ? decimalSum(y, v) : v);
    let nextCubicX = NaN;
    let nextCubicY = NaN;
    let nextQuadX = NaN;
    let nextQuadY = NaN;
    let ex: number;
    let ey: number;

    switch (s.type) {
      case 'M':
      case 'L':
        ex = ax(s.x);
        ey = ay(s.y);
        out.push({ type: s.type, relative: false, x: ex, y: ey });
        if (s.type === 'M') {
          sx = ex;
          sy = ey;
        }
        break;
      case 'H':
        ex = ax(s.x);
        ey = y;
        out.push({ type: 'L', relative: false, x: ex, y: ey });
        break;
      case 'V':
        ex = x;
        ey = ay(s.y);
        out.push({ type: 'L', relative: false, x: ex, y: ey });
        break;
      case 'C':
      case 'S': {
        const x1 = s.type === 'C'
          ? ax(s.x1)
          : Number.isNaN(cubicX) ? x : decimalReflect(x, cubicX);
        const y1 = s.type === 'C'
          ? ay(s.y1)
          : Number.isNaN(cubicY) ? y : decimalReflect(y, cubicY);
        nextCubicX = ax(s.x2);
        nextCubicY = ay(s.y2);
        ex = ax(s.x);
        ey = ay(s.y);
        out.push({ type: 'C', relative: false, x1, y1, x2: nextCubicX, y2: nextCubicY, x: ex, y: ey });
        break;
      }
      case 'Q':
      case 'T':
        nextQuadX = s.type === 'Q'
          ? ax(s.x1)
          : Number.isNaN(quadX) ? x : decimalReflect(x, quadX);
        nextQuadY = s.type === 'Q'
          ? ay(s.y1)
          : Number.isNaN(quadY) ? y : decimalReflect(y, quadY);
        ex = ax(s.x);
        ey = ay(s.y);
        out.push({ type: 'Q', relative: false, x1: nextQuadX, y1: nextQuadY, x: ex, y: ey });
        break;
      case 'A':
        ex = ax(s.x);
        ey = ay(s.y);
        out.push({ ...s, relative: false, x: ex, y: ey });
        break;
    }

    x = ex;
    y = ey;
    cubicX = nextCubicX;
    cubicY = nextCubicY;
    quadX = nextQuadX;
    quadY = nextQuadY;
  }
  return out;
}

function canonicalize(segments: readonly PathSegment[], strict = false): Canon[] {
  const out: Canon[] = [];
  const absolute = strict
    ? toAbsoluteDecimal(segments)
    : toAbsoluteSegments(segments, { expandShorthand: true });

  for (const s of absolute) {
    switch (s.type) {
      case 'M':
      case 'L':
        out.push({ type: s.type, x: s.x, y: s.y });
        break;
      case 'C':
        out.push({ type: 'C', x1: s.x1, y1: s.y1, x2: s.x2, y2: s.y2, x: s.x, y: s.y });
        break;
      case 'Q':
        out.push({ type: 'Q', x1: s.x1, y1: s.y1, x: s.x, y: s.y });
        break;
      case 'A':
        out.push({
          type: 'A',
          rx: Math.abs(s.rx),
          ry: Math.abs(s.ry),
          rot: s.xAxisRotation,
          large: s.largeArc,
          sweep: s.sweep,
          x: s.x,
          y: s.y
        });
        break;
      case 'Z':
        out.push({ type: 'Z' });
        break;
    }
  }
  return out;
}

const toArc = (a: Arc): ArcTo => ({
  type: 'A',
  relative: false,
  rx: a.rx,
  ry: a.ry,
  xAxisRotation: a.rot,
  largeArc: a.large,
  sweep: a.sweep,
  x: a.x,
  y: a.y
});

function cubicPoint(x0: number, y0: number, c: Cubic, t: number): Point {
  // Bernstein weights of the cubic Bézier.
  const u = 1 - t;
  const w0 = u * u * u;
  const w1 = 3 * u * u * t;
  const w2 = 3 * u * t * t;
  const w3 = t * t * t;
  return {
    x: w0 * x0 + w1 * c.x1 + w2 * c.x2 + w3 * c.x,
    y: w0 * y0 + w1 * c.y1 + w2 * c.y2 + w3 * c.y
  };
}

function arcPoint(a: Arc, x0: number, y0: number, t: number): Point | null {
  const c = getArcCenterParameters(toArc(a), { x: x0, y: y0 });
  if (!c) return null;

  const angle = c.startAngle + c.deltaAngle * t;
  const cos = Math.cos(c.phi);
  const sin = Math.sin(c.phi);
  const ca = Math.cos(angle);
  const sa = Math.sin(angle);
  return {
    x: c.cx + c.rx * ca * cos - c.ry * sa * sin,
    y: c.cy + c.rx * ca * sin + c.ry * sa * cos
  };
}

/** Projection parameter of P on segment AB if P lies within `tolerance` of it, else null. */
function onChord(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  tolerance: number
): number | null {
  // Unit direction first: products of raw coordinates underflow at tiny scales.
  const len = Math.hypot(bx - ax, by - ay);
  if (len === 0) return null;

  const ux = (bx - ax) / len;
  const uy = (by - ay) / len;
  // The cross product with the unit direction is the distance from the line.
  if (Math.abs((px - ax) * uy - (py - ay) * ux) > tolerance) return null;

  const t = ((px - ax) * ux + (py - ay) * uy) / len;
  return t >= -EPS && t <= 1 + EPS ? t : null;
}

function circumcircle(a: Point, b: Point, c: Point): Circle | null {
  // Zero determinant: the three points are collinear.
  const det = 2 * (a.x * (b.y - c.y) + b.x * (c.y - a.y) + c.x * (a.y - b.y));
  if (Math.abs(det) <= EPS) return null;

  const aa = a.x * a.x + a.y * a.y;
  const bb = b.x * b.x + b.y * b.y;
  const cc = c.x * c.x + c.y * c.y;
  const x = (aa * (b.y - c.y) + bb * (c.y - a.y) + cc * (a.y - b.y)) / det;
  const y = (aa * (c.x - b.x) + bb * (a.x - c.x) + cc * (b.x - a.x)) / det;
  return { x, y, r: Math.hypot(a.x - x, a.y - y) };
}

/**
 * Renderers recompute an arc's center from its end points and radius; near a half turn that is
 * ill-conditioned, so an arc is only accepted if the recomputed center matches the intended one.
 */
function centerMatches(
  arc: Arc,
  x0: number,
  y0: number,
  cx: number,
  cy: number,
  tolerance: number
): boolean {
  const c = getArcCenterParameters(toArc(arc), { x: x0, y: y0 });
  return c !== null
    && Math.hypot(c.cx - cx, c.cy - cy) <= tolerance
    && Math.abs(c.rx - arc.rx) <= tolerance;
}

/** Tangent directions at the start and the end of a segment drawn from (x0, y0). */
function tangents(s: Drawn, x0: number, y0: number): [Vector, Vector] {
  switch (s.type) {
    // A control point that coincides with its anchor falls back to the next one, then to the chord.
    case 'C':
      return [
        direction([s.x1 - x0, s.y1 - y0], [s.x2 - x0, s.y2 - y0], [s.x - x0, s.y - y0]),
        direction([s.x - s.x2, s.y - s.y2], [s.x - s.x1, s.y - s.y1], [s.x - x0, s.y - y0])
      ];
    case 'Q':
      return [
        direction([s.x1 - x0, s.y1 - y0], [s.x - x0, s.y - y0]),
        direction([s.x - s.x1, s.y - s.y1], [s.x - x0, s.y - y0])
      ];
    case 'A': {
      const c = getArcCenterParameters(toArc(s), { x: x0, y: y0 });
      if (!c) return [direction([s.x - x0, s.y - y0]), direction([s.x - x0, s.y - y0])];

      const cos = Math.cos(c.phi);
      const sin = Math.sin(c.phi);
      // Sweep direction: the derivative points along the travel of the arc.
      const sign = c.deltaAngle >= 0 ? 1 : -1;
      const at = (angle: number): Vector => {
        const ca = Math.cos(angle);
        const sa = Math.sin(angle);
        return direction([
          sign * (-c.rx * sa * cos - c.ry * ca * sin),
          sign * (-c.rx * sa * sin + c.ry * ca * cos)
        ]);
      };
      return [at(c.startAngle), at(c.startAngle + c.deltaAngle)];
    }
    default:
      return [direction([s.x - x0, s.y - y0]), direction([s.x - x0, s.y - y0])];
  }
}

/** Whether `replacement` leaves and enters its end points in the same directions as `original`. */
function keepsTangents(original: Drawn, replacement: Drawn, x0: number, y0: number): boolean {
  const [a0, a1] = tangents(original, x0, y0);
  const [b0, b1] = tangents(replacement, x0, y0);
  return sameDirection(a0, b0) && sameDirection(a1, b1);
}

type Settings = {
  strict: boolean;
  precision: number;
  /** Maximum deviation of tolerance-based rewrites (0 in strict mode). */
  error: number;
  straightCurves: boolean;
  convertToQ: boolean;
  makeArcs: false | {
    threshold: number;
    tolerance: number;
  };
  collapseRepeated: boolean;
  removeZeroLength: boolean;
};

/** Step 2: geometric simplification on exact coordinates. */
function simplify(input: Canon[], o: Settings): Canon[] {
  const out: Canon[] = [];
  let x = 0;
  let y = 0;
  let sx = 0;
  let sy = 0;
  // Start of the last emitted drawing segment (for arc merging and collinear lines).
  let px = 0;
  let py = 0;
  // Only what rounding would erase anyway (an absolute 1e-9 would empty drawings at tiny scales).
  const zero = o.removeZeroLength ? (o.strict ? 0 : Math.min(EPS, 0.1 * o.error)) : -1;
  // A subpath whose segments all have zero length still renders a dot with round or square caps: it
  // stays as `M x y Z`.
  let dot = false;
  const endSubpath = (): void => {
    if (dot && out.at(-1)?.type === 'M') out.push({ type: 'Z' });
    dot = false;
  };

  for (let i = 0; i < input.length; i++) {
    let s = input[i]!;

    if (s.type === 'M') {
      endSubpath();
      if (out.at(-1)?.type === 'M') out.pop();
      out.push(s);
      x = sx = s.x;
      y = sy = s.y;
      continue;
    }

    if (s.type === 'Z') {
      const last = out.at(-1);
      dot = false;
      if (last?.type === 'M') {
        out.push(s); // `M x y Z` is a dot
      } else if (last && last.type !== 'Z') {
        // An end point within tolerance of the start would become a visible step after rounding.
        // Not for arcs: moving their end point can move a near half turn far more than the step.
        if (
          !o.strict
          && last.type !== 'A'
          && (last.x !== sx || last.y !== sy)
          && near(last.x, sx, o.error)
          && near(last.y, sy, o.error)
        ) {
          const dx = sx - last.x;
          const dy = sy - last.y;
          if (last.type === 'C') {
            last.x2 += dx;
            last.y2 += dy;
          }
          last.x = sx;
          last.y = sy;
        }
        out.push(s);
      }
      x = sx;
      y = sy;
      continue;
    }

    if (zero >= 0 && near(s.x, x, zero) && near(s.y, y, zero)) {
      // Zero chord: an arc draws nothing, a line or curve only if its controls leave the point.
      if (
        s.type === 'A'
        || s.type === 'L'
        || (s.type === 'Q' && near(s.x1, x, zero) && near(s.y1, y, zero))
        || (
          s.type === 'C'
          && near(s.x1, x, zero)
          && near(s.y1, y, zero)
          && near(s.x2, x, zero)
          && near(s.y2, y, zero)
        )
      ) {
        // An arc between identical end points is omitted (SVG F.6.2): it draws no dot either.
        if (s.type === 'A') continue;

        if (out.at(-1)?.type === 'Z') {
          // After a closepath this starts a new subpath at the start point: a dot needs its moveto.
          out.push({ type: 'M', x: sx, y: sy });
        }
        if (out.at(-1)?.type === 'M') dot = true;
        continue;
      }
    }

    if (s.type === 'A') {
      if (s.rx === 0 || s.ry === 0) {
        // SVG: an arc with a zero radius is a straight line.
        s = { type: 'L', x: s.x, y: s.y };
      } else if (!o.strict) {
        // An arc whose midpoint lies within tolerance of the chord is drawn as a line.
        const mid = arcPoint(s, x, y, 0.5);
        const chord = Math.hypot(s.x - x, s.y - y);
        if (
          mid
          && chord > 0
          && Math.abs((mid.x - x) * ((s.y - y) / chord) - (mid.y - y) * ((s.x - x) / chord)) <= o.error
        ) {
          s = { type: 'L', x: s.x, y: s.y };
        }
      }
    }

    const last = out.at(-1);
    // A run of cubics on one circle becomes a single arc if that is shorter than the run.
    const run = s.type === 'C' && o.makeArcs ? arcRun(input, i, x, y, o, last) : null;
    if (run) {
      out.push(run.arc);
      i = run.end;
      px = x;
      py = y;
      x = run.arc.x;
      y = run.arc.y;
      continue;
    }

    if (o.straightCurves && (s.type === 'Q' || s.type === 'C') && isStraight(s, x, y, o.error)) {
      const line: Canon = { type: 'L', x: s.x, y: s.y };
      if (o.strict || keepsTangents(s, line, x, y)) s = line;
    }

    if (s.type === 'C' && !o.strict) {
      // Otherwise keep the shortest of cubic, quadratic and single arc. Replacing a cubic costs the
      // S shorthand of a following cubic that continues it smoothly.
      const next = input[i + 1];
      const half = 0.5 * 10 ** -o.precision;
      const smoothNext = next?.type === 'C'
        && near(next.x1, 2 * s.x - s.x2, half)
        && near(next.y1, 2 * s.y - s.y2, half)
        ? minifyNumber(next.x1 - s.x, o.precision).length
          + minifyNumber(next.y1 - s.y, o.precision).length
          + 2
        : 0;

      let best: Canon = s;
      let bestLength = estimate(s, x, y, o.precision, last) - smoothNext;
      const quads = o.convertToQ ? cubicToQuads(s, x, y, o.error) : [];
      const arc = o.makeArcs ? fitArc(s, x, y, o)?.arc ?? null : null;
      for (const c of [...quads, arc]) {
        if (!c) continue;
        // After an arc, the letter and its separator are implicit (about four characters saved).
        const length = estimate(c, x, y, o.precision, last) - (c.type === 'A' && last?.type === 'A' ? 4 : 0);
        if (length < bestLength) {
          best = c;
          bestLength = length;
        }
      }
      s = best;
    }

    if (s.type === 'A' && last?.type === 'A' && !o.strict) {
      const merged = mergeArcs(last, px, py, s, x, y, o);
      if (merged) {
        out[out.length - 1] = merged;
        x = s.x;
        y = s.y;
        continue;
      }
    }

    out.push(s);
    px = x;
    py = y;
    x = (s as Drawn).x;
    y = (s as Drawn).y;
  }

  endSubpath();
  return o.collapseRepeated ? simplifyLineRuns(out, o.strict ? 0 : o.error) : out;
}

/**
 * Bounded polyline simplification: every maximal run of consecutive lines (never across M, Z, curves or
 * arcs) keeps its first and last vertex, and an inner vertex is dropped only if it lies within
 * `tolerance` of the kept chord *segment* and the dropped vertices advance monotonically along it.
 * Points beyond a chord end (spikes) and vertices where the path turns back stay, so every original vertex
 * lies within `tolerance` of the result. With `tolerance = 0` only exactly collinear, monotone vertices go.
 */
function simplifyLineRuns(input: Canon[], tolerance: number): Canon[] {
  const out: Canon[] = [];
  let x = 0;
  let y = 0;
  let sx = 0;
  let sy = 0;

  for (let i = 0; i < input.length;) {
    const s = input[i]!;
    if (s.type !== 'L' || input[i + 1]?.type !== 'L') {
      out.push(s);
      if (s.type === 'Z') {
        x = sx;
        y = sy;
      } else {
        x = s.x;
        y = s.y;
        if (s.type === 'M') {
          sx = x;
          sy = y;
        }
      }
      i++;
      continue;
    }

    let end = i;
    while (input[end + 1]?.type === 'L') end++;

    // Vertices of the run: the current point, then every line end point.
    const n = end - i + 2;
    const xs = new Float64Array(n);
    const ys = new Float64Array(n);
    xs[0] = x;
    ys[0] = y;
    for (let k = i; k <= end; k++) {
      const l = input[k] as Point;
      xs[k - i + 1] = l.x;
      ys[k - i + 1] = l.y;
    }

    // Vertex k > 0 is the end point of line i + k - 1; vertex 0 is the current point, already emitted.
    for (const k of keptVertices(xs, ys, tolerance)) {
      if (k > 0) out.push(input[i + k - 1]!);
    }
    x = xs[n - 1]!;
    y = ys[n - 1]!;
    i = end + 1;
  }
  return out;
}

/** Indices of the vertices a Douglas–Peucker style simplification keeps (iterative, explicit stack). */
function keptVertices(xs: Float64Array, ys: Float64Array, tolerance: number): number[] {
  const n = xs.length;
  const keep = new Uint8Array(n);
  keep[0] = 1;
  keep[n - 1] = 1;
  // Pairs (a, b) of kept vertices whose inner vertices are still undecided.
  const stack: number[] = [0, n - 1];

  while (stack.length) {
    const b = stack.pop()!;
    const a = stack.pop()!;
    if (b - a < 2) continue;

    const ax = xs[a]!;
    const ay = ys[a]!;
    const dx = xs[b]! - ax;
    const dy = ys[b]! - ay;
    const len2 = dx * dx + dy * dy;
    const len = Math.sqrt(len2);

    let split = -1;
    let worst = -1;
    let turn = -1; // first vertex after which the run moves backwards along the chord
    let previous = -Infinity;
    for (let k = a + 1; k < b; k++) {
      const px = xs[k]! - ax;
      const py = ys[k]! - ay;
      // Distance to the chord segment (to its nearer end beyond either end).
      const t = len2 === 0 ? 0 : (px * dx + py * dy) / len2;
      const c = t < 0 ? 0 : t > 1 ? 1 : t;
      const distance = Math.hypot(px - c * dx, py - c * dy);
      if (distance > worst) {
        worst = distance;
        split = k;
      }
      // Position along the chord; dropped vertices must advance (slack only within the tolerance).
      const along = t * len;
      if (turn < 0 && along < previous - tolerance) turn = k - 1;
      if (along > previous) previous = along;
    }

    if (worst <= tolerance && turn < 0) continue;

    // Keep the farthest vertex, or else the turning point, and split the run there.
    const at = worst > tolerance ? split : turn;
    keep[at] = 1;
    stack.push(a, at, at, b);
  }

  const out: number[] = [];
  for (let k = 0; k < n; k++) {
    if (keep[k]) out.push(k);
  }
  return out;
}

/** Controls on the chord, in order (no overshoot that would draw back over the line). */
function isStraight(
  s: Extract<Canon, { type: 'C' | 'Q' }>,
  x0: number,
  y0: number,
  tolerance: number
): boolean {
  const t1 = onChord(s.x1, s.y1, x0, y0, s.x, s.y, tolerance);
  if (t1 === null) return false;
  if (s.type === 'Q') return true;

  const t2 = onChord(s.x2, s.y2, x0, y0, s.x, s.y, tolerance);
  return t2 !== null && t1 <= t2 + EPS;
}

type CircleFit = {
  arc: Arc;
  cx: number;
  cy: number;
  r: number;
  delta: number;
  tolerance: number;
};

/** Whether cubic `c` from (x0, y0) lies on the given circle; returns its signed turn angle. */
function onCircle(
  c: Cubic,
  x0: number,
  y0: number,
  cx: number,
  cy: number,
  r: number,
  tolerance: number
): number | null {
  // Sample seven inner points and the end point (the start is on the circle by construction).
  for (let i = 1; i < 8; i++) {
    const p = cubicPoint(x0, y0, c, i / 8);
    if (Math.abs(Math.hypot(p.x - cx, p.y - cy) - r) > tolerance) return null;
  }
  if (Math.abs(Math.hypot(c.x - cx, c.y - cy) - r) > tolerance) return null;

  // Direction from the start tangent; the angle must agree with the curve's midpoint.
  const a0 = Math.atan2(y0 - cy, x0 - cx);
  const ccw = (x0 - cx) * (c.y1 - y0) - (y0 - cy) * (c.x1 - x0) >= 0;
  let delta = Math.atan2(c.y - cy, c.x - cx) - a0;
  if (ccw && delta < 0) delta += 2 * Math.PI;
  if (!ccw && delta > 0) delta -= 2 * Math.PI;

  // atan2(sin, cos) normalizes the angle difference to (-π, π].
  const mid = cubicPoint(x0, y0, c, 0.5);
  const m = Math.atan2(mid.y - cy, mid.x - cx) - a0 - delta / 2;
  return Math.abs(Math.atan2(Math.sin(m), Math.cos(m))) <= 0.1 ? delta : null;
}

function arcTolerance(r: number, o: Settings): number {
  // `makeArcs.tolerance` is a percentage of the radius.
  return o.makeArcs
    ? Math.min(o.makeArcs.threshold * o.error, (o.makeArcs.tolerance * r) / 100)
    : o.error;
}

function makeArc(r: number, delta: number, x: number, y: number): Arc {
  return {
    type: 'A',
    rx: r,
    ry: r,
    rot: 0,
    large: Math.abs(delta) > Math.PI ? 1 : 0,
    sweep: delta > 0 ? 1 : 0,
    x,
    y
  };
}

/** A circular arc replacing cubic `c`, if the cubic lies on a circle within the arc tolerance. */
function fitArc(c: Cubic, x0: number, y0: number, o: Settings): CircleFit | null {
  const circle = circumcircle({ x: x0, y: y0 }, cubicPoint(x0, y0, c, 0.5), { x: c.x, y: c.y });
  if (!circle || !(circle.r > EPS) || !Number.isFinite(circle.r)) return null;

  const tolerance = arcTolerance(circle.r, o);
  const delta = onCircle(c, x0, y0, circle.x, circle.y, circle.r, tolerance);
  if (delta === null) return null;

  const arc = makeArc(circle.r, delta, c.x, c.y);
  return centerMatches(arc, x0, y0, circle.x, circle.y, tolerance) && keepsTangents(c, arc, x0, y0)
    ? { arc, cx: circle.x, cy: circle.y, r: circle.r, delta, tolerance }
    : null;
}

type RunPiece = {
  c: Cubic;
  /** Start point of the piece. */
  x: number;
  y: number;
};

/** Total turning angle of the pieces on a circle, or null if one leaves it or turns the other way. */
function turnOnCircle(
  pieces: readonly RunPiece[],
  circle: Circle,
  tolerance: number,
  from = 0
): number | null {
  let total = from;

  for (const piece of pieces) {
    const delta = onCircle(piece.c, piece.x, piece.y, circle.x, circle.y, circle.r, tolerance);

    if (delta === null || (total !== 0 && Math.sign(delta) !== Math.sign(total))) {
      return null;
    }
    total += delta;
  }
  return total;
}

/**
 * The longest run of cubics from `input[i]` that lie on one circle (less than a full turn), as one arc.
 * The circle is fitted through the start, the middle and the end of the run, so small offsets between
 * the pieces' own circles (rounded input) do not break the run.
 *
 * Every piece is checked against the refitted circle at growing checkpoints only (every 25 % of growth),
 * and the new piece in between, so long runs of tessellated circles cost O(n log n) instead of O(n²).
 * A result accepted between checkpoints is checked in full before it is returned.
 */
function arcRun(
  input: Canon[],
  i: number,
  x0: number,
  y0: number,
  o: Settings,
  last: Canon | undefined
): { arc: Arc; end: number } | null {
  const run: RunPiece[] = [];

  type Candidate = {
    arc: Arc;
    /** Index of the last cubic of the run. */
    end: number;
    /** Estimated length of the cubics written separately. */
    separate: number;
    /** Number of pieces in the run. */
    length: number;
    circle: Circle;
    tolerance: number;
  };

  let best: Candidate | null = null;
  let verified: Candidate | null = null;
  let x = x0;
  let y = y0;
  let separate = 0;
  let prev = last;
  let total = 0;
  let nextFullCheck = 0;

  for (let k = i; k < input.length; k++) {
    const c = input[k]!;
    if (c.type !== 'C') break;
    run.push({ c, x, y });
    separate += estimate(c, x, y, o.precision, prev);
    prev = c;
    x = c.x;
    y = c.y;
    if (run.length < 2) continue;

    // `>> 1` halves the length rounding down: the piece starting nearest the run's middle.
    const middle = run[run.length >> 1]!;
    const circle = circumcircle({ x: x0, y: y0 }, { x: middle.x, y: middle.y }, { x, y });
    if (!circle || !(circle.r > EPS) || !Number.isFinite(circle.r)) break;

    const tolerance = arcTolerance(circle.r, o);

    const full = run.length <= 8 || run.length >= nextFullCheck;
    const turned = full
      ? turnOnCircle(run, circle, tolerance)
      : turnOnCircle(run.slice(-1), circle, tolerance, total);

    if (full) {
      nextFullCheck = Math.ceil(run.length * 1.25);
    }

    // Beyond three quarters of a turn the end points get too close to define the arc robustly.
    if (turned === null || Math.abs(turned) > 1.5 * Math.PI + 1e-9) break;
    total = turned;

    const arc = makeArc(circle.r, total, x, y);
    if (!centerMatches(arc, x0, y0, circle.x, circle.y, tolerance)) break;

    // The start tangent cannot recover once lost; the end tangent may match again with more pieces.
    const [arcStart, arcEnd] = tangents(arc, x0, y0);
    const lastPiece = run.at(-1)!;
    if (!sameDirection(arcStart, tangents(run[0]!.c, x0, y0)[0])) break;
    if (!sameDirection(arcEnd, tangents(lastPiece.c, lastPiece.x, lastPiece.y)[1])) continue;

    best = { arc, end: k, separate, length: run.length, circle, tolerance };

    if (full) {
      verified = best;
    }
  }

  // A run accepted between checkpoints must hold for every piece.
  if (best && best !== verified) {
    const turned = turnOnCircle(run.slice(0, best.length), best.circle, best.tolerance);
    const arc = turned === null ? null : makeArc(best.circle.r, turned, best.arc.x, best.arc.y);

    best = arc
      && Math.abs(turned!) <= 1.5 * Math.PI + 1e-9
      && centerMatches(arc, x0, y0, best.circle.x, best.circle.y, best.tolerance)
      ? { ...best, arc }
      : verified;
  }

  return best && estimate(best.arc, x0, y0, o.precision, last) < best.separate ? best : null;
}

/**
 * Approximate output length of a segment in relative form (numbers plus one separator each),
 * counting the S/T shorthand where the previous segment's control reflects onto this one.
 */
function estimate(s: Canon, x0: number, y0: number, precision: number, prev?: Canon): number {
  const len = (v: number): number => minifyNumber(v, precision).length + 1;
  const half = 0.5 * 10 ** -precision;

  switch (s.type) {
    case 'C': {
      // S reflects the previous cubic's control (within rounding); after anything else its control is
      // exactly the current point.
      const after = prev?.type === 'C';
      const rx = after ? 2 * x0 - prev.x2 : x0;
      const ry = after ? 2 * y0 - prev.y2 : y0;
      const smooth = near(s.x1, rx, after ? half : 0) && near(s.y1, ry, after ? half : 0);
      return (smooth ? 0 : len(s.x1 - x0) + len(s.y1 - y0))
        + len(s.x2 - x0)
        + len(s.y2 - y0)
        + len(s.x - x0)
        + len(s.y - y0);
    }
    case 'Q': {
      const after = prev?.type === 'Q';
      const rx = after ? 2 * x0 - prev.x1 : x0;
      const ry = after ? 2 * y0 - prev.y1 : y0;
      const smooth = near(s.x1, rx, after ? half : 0) && near(s.y1, ry, after ? half : 0);
      return (smooth ? 0 : len(s.x1 - x0) + len(s.y1 - y0)) + len(s.x - x0) + len(s.y - y0);
    }
    case 'A': {
      // Radii are later rounded to the fewest digits that keep the shape; estimate with two.
      const r = Math.min(len(s.rx), minifyNumber(s.rx, 2).length + 1);
      // Two radii, then rotation and both flags (about four characters).
      return 2 * r + 4 + len(s.x - x0) + len(s.y - y0);
    }
    default:
      return Infinity;
  }
}

/**
 * Whether the cubic with control points (a, b, c, d) stays within `tolerance` of the origin. The
 * control polygon contains the curve; it is halved until it lies in the disk (inside), an end point
 * leaves it (outside) or the depth runs out (treated as outside).
 */
function withinDisk(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  dx: number,
  dy: number,
  tolerance: number,
  depth = 0
): boolean {
  if (Math.hypot(ax, ay) > tolerance || Math.hypot(dx, dy) > tolerance) return false;
  if (Math.hypot(bx, by) <= tolerance && Math.hypot(cx, cy) <= tolerance) return true;
  if (depth >= 12) return false;

  const abx = (ax + bx) / 2;
  const aby = (ay + by) / 2;
  const bcx = (bx + cx) / 2;
  const bcy = (by + cy) / 2;
  const cdx = (cx + dx) / 2;
  const cdy = (cy + dy) / 2;
  const lx = (abx + bcx) / 2;
  const ly = (aby + bcy) / 2;
  const rx = (bcx + cdx) / 2;
  const ry = (bcy + cdy) / 2;
  const mx = (lx + rx) / 2;
  const my = (ly + ry) / 2;
  return withinDisk(ax, ay, abx, aby, lx, ly, mx, my, tolerance, depth + 1)
    && withinDisk(mx, my, rx, ry, cdx, cdy, dx, dy, tolerance, depth + 1);
}

/**
 * Whether the quadratic with control (qx, qy) stays within `tolerance` of the cubic. Both are written
 * as cubics; their difference has zero end points and the control points below, so the check is a
 * bound, not a sample.
 */
function quadFits(c: Cubic, x0: number, y0: number, qx: number, qy: number, tolerance: number): boolean {
  const ex = c.x1 - (x0 + 2 / 3 * (qx - x0));
  const ey = c.y1 - (y0 + 2 / 3 * (qy - y0));
  const fx = c.x2 - (c.x + 2 / 3 * (qx - c.x));
  const fy = c.y2 - (c.y + 2 / 3 * (qy - c.y));
  return withinDisk(0, 0, ex, ey, fx, fy, 0, 0, tolerance);
}

/**
 * Quadratics that replace the cubic within `tolerance`: the one through the intersection of both end
 * tangents (it keeps the tangents exactly) and the one with the averaged control of both ends.
 */
function cubicToQuads(c: Cubic, x0: number, y0: number, tolerance: number): Canon[] {
  const out: Canon[] = [];

  // Intersection of the start tangent x0 + s·a and the end tangent x + r·b, both pointing inwards.
  const ax = c.x1 - x0;
  const ay = c.y1 - y0;
  const bx = c.x2 - c.x;
  const by = c.y2 - c.y;
  const den = ax * by - ay * bx;
  if (den !== 0) {
    const s = ((c.x - x0) * by - (c.y - y0) * bx) / den;
    const r = (ay * (c.x - x0) - ax * (c.y - y0)) / den;
    const qx = x0 + s * ax;
    const qy = y0 + s * ay;
    if (s > 0 && r > 0 && quadFits(c, x0, y0, qx, qy, tolerance)) {
      out.push({ type: 'Q', x1: qx, y1: qy, x: c.x, y: c.y });
    }
  }

  // The quadratic control implied by both ends, averaged.
  const qx = (3 * (c.x1 + c.x2) - x0 - c.x) / 4;
  const qy = (3 * (c.y1 + c.y2) - y0 - c.y) / 4;
  if (quadFits(c, x0, y0, qx, qy, tolerance)) {
    const quad: Canon = { type: 'Q', x1: qx, y1: qy, x: c.x, y: c.y };
    if (keepsTangents(c, quad, x0, y0)) out.push(quad);
  }

  return out;
}

function mergeArcs(
  a: Arc,
  ax: number,
  ay: number,
  b: Arc,
  bx: number,
  by: number,
  o: Settings
): Canon | null {
  // Only circular arcs (rx = ry) turning the same way can merge.
  if (a.sweep !== b.sweep || !near(a.rx, a.ry, EPS * a.rx) || !near(b.rx, b.ry, EPS * b.rx)) return null;

  const first = getArcCenterParameters(toArc(a), { x: ax, y: ay });
  const second = getArcCenterParameters(toArc(b), { x: bx, y: by });
  if (!first || !second) return null;

  const tolerance = Math.max(arcTolerance(first.rx, o), EPS * first.rx);
  const total = Math.abs(first.deltaAngle + second.deltaAngle);
  // Same circle, at most three quarters of a turn, and end points that still define the arc.
  if (
    Math.hypot(first.cx - second.cx, first.cy - second.cy) > tolerance
    || Math.abs(first.rx - second.rx) > tolerance
    || total > 1.5 * Math.PI + 1e-9
    || Math.hypot(b.x - ax, b.y - ay) <= tolerance
  ) {
    return null;
  }

  const merged = { ...a, large: total > Math.PI ? 1 : 0 as 0 | 1, x: b.x, y: b.y };
  return centerMatches(merged, ax, ay, first.cx, first.cy, tolerance) ? merged : null;
}

/** Step 3: compensated rounding of absolute coordinates. */
function round(input: Canon[], precision: number, smartArcs: boolean, allowed: number): Canon[] {
  const r = (v: number): number => roundTo(v, precision);
  const out: Canon[] = [];
  // Current and subpath start point, exact (x, y, sx, sy) and as rounded (rx0, ry0, rsx, rsy).
  let x = 0;
  let y = 0;
  let rx0 = 0;
  let ry0 = 0;
  let sx = 0;
  let sy = 0;
  let rsx = 0;
  let rsy = 0;

  for (const s of input) {
    switch (s.type) {
      case 'Z':
        out.push(s);
        x = sx;
        y = sy;
        rx0 = rsx;
        ry0 = rsy;
        continue;
      case 'M':
      case 'L':
        out.push({ type: s.type, x: r(s.x), y: r(s.y) });
        break;
      case 'C': {
        const ex = r(s.x);
        const ey = r(s.y);
        const d1 = controlDigits(s.x1, s.y1, x, y, rx0, ry0, precision);
        const d2 = controlDigits(s.x2, s.y2, s.x, s.y, ex, ey, precision);
        out.push({
          type: 'C',
          x1: roundTo(s.x1, d1),
          y1: roundTo(s.y1, d1),
          x2: roundTo(s.x2, d2),
          y2: roundTo(s.y2, d2),
          x: ex,
          y: ey,
          ...(d1 > precision ? { d1 } : {}),
          ...(d2 > precision ? { d2 } : {})
        });
        break;
      }
      case 'Q': {
        const ex = r(s.x);
        const ey = r(s.y);
        // The single control shapes both ends: it needs the digits of the more demanding one.
        const d1 = Math.max(
          controlDigits(s.x1, s.y1, x, y, rx0, ry0, precision),
          controlDigits(s.x1, s.y1, s.x, s.y, ex, ey, precision)
        );
        out.push({
          type: 'Q',
          x1: roundTo(s.x1, d1),
          y1: roundTo(s.y1, d1),
          x: ex,
          y: ey,
          ...(d1 > precision ? { d1 } : {})
        });
        break;
      }
      case 'A':
        out.push(...roundArcSplit(s, x, y, rx0, ry0, precision, allowed, smartArcs));
        break;
    }

    const last = out.at(-1) as Drawn;
    x = s.x;
    y = s.y;
    rx0 = last.x;
    ry0 = last.y;
    if (s.type === 'M') {
      sx = x;
      sy = y;
      rsx = rx0;
      rsy = ry0;
    }
  }
  return out;
}

/**
 * Digits for a control point so that its direction from the (rounded) anchor stays within MAX_TURN of
 * the original: short handles need more digits than the coordinates, or a smooth join gets a corner.
 */
function controlDigits(
  cx: number,
  cy: number,
  ax: number,
  ay: number,
  rax: number,
  ray: number,
  precision: number
): number {
  const original: Vector = [cx - ax, cy - ay];
  if (Math.abs(original[0]) + Math.abs(original[1]) <= 1e-12) return precision;

  // At most four extra digits; half of MAX_TURN leaves room for the other end of the join.
  for (let digits = precision; digits < precision + 4; digits++) {
    const rounded: Vector = [roundTo(cx, digits) - rax, roundTo(cy, digits) - ray];
    if (Math.abs(rounded[0]) + Math.abs(rounded[1]) > 0 && sameDirection(original, rounded, MAX_TURN / 2)) {
      return digits;
    }
  }
  return precision + 4;
}

/**
 * Rounds an arc. Rounding its end points can move an arc far more than half a unit (renderers recompute
 * the center), so every candidate is compared with the original at three points; `null` if none fits.
 */
function roundArc(
  s: Arc,
  x0: number,
  y0: number,
  rx0: number,
  ry0: number,
  precision: number,
  allowed: number,
  smart: boolean
): Arc | null {
  const x = roundTo(s.x, precision);
  const y = roundTo(s.y, precision);
  // The rotation gets two extra digits: an elongated arc is sensitive to it.
  const base = { ...s, x, y, rot: roundTo(s.rot, precision + 2) };

  const targets = [0.25, 0.5, 0.75].map((t) => arcPoint(s, x0, y0, t));
  if (targets.some((p) => p === null)) {
    return { ...base, rx: roundTo(s.rx, precision), ry: roundTo(s.ry, precision) };
  }

  const [t0, t1] = tangents(s, x0, y0);
  const fits = (a: Arc): boolean => {
    const [a0, a1] = tangents(a, rx0, ry0);
    return sameDirection(t0, a0)
      && sameDirection(t1, a1)
      && [0.25, 0.5, 0.75].every((t, i) => {
        const p = arcPoint(a, rx0, ry0, t);
        return p !== null && Math.hypot(p.x - targets[i]!.x, p.y - targets[i]!.y) <= allowed;
      });
  };

  // A circular half turn is drawn the same with any radius up to half the chord (renderers scale
  // too-small radii up), so the shortest such radius replaces the original one.
  if (near(s.rx, s.ry, EPS * Math.max(1, s.rx))) {
    const half = Math.hypot(x - rx0, y - ry0) / 2;
    if (half > 0) {
      // A radius of 1, or the largest power of ten not above half the chord: a single digit.
      const tiny = half >= 1 ? 1 : 10 ** Math.floor(Math.log10(half));
      const text = minifyNumber(tiny, null);
      const semicircle = { ...base, rx: tiny, ry: tiny, rot: 0, rxText: text, ryText: text };
      if (fits(semicircle)) return semicircle;
    }
  }

  // Radii get as few digits as keep the shape; an arc is often far less sensitive to its radius
  // than to its end points.
  for (let digits = smart ? 0 : precision; digits <= (smart ? precision + 6 : precision); digits++) {
    const candidate = { ...base, rx: roundTo(s.rx, digits), ry: roundTo(s.ry, digits) };
    if (candidate.rx === 0 || candidate.ry === 0 || !fits(candidate)) continue;
    if (digits !== precision) {
      candidate.rxText = minifyNumber(candidate.rx, digits);
      candidate.ryText = minifyNumber(candidate.ry, digits);
    }
    return candidate;
  }

  return null;
}

/**
 * Rounds an arc that cannot be rounded as one piece: first as two to four sub-arcs (each better
 * conditioned), else as cubics fine enough to stay within `allowed`.
 */
function roundArcSplit(
  s: Arc,
  x0: number,
  y0: number,
  rx0: number,
  ry0: number,
  precision: number,
  allowed: number,
  smart: boolean
): Canon[] {
  const single = roundArc(s, x0, y0, rx0, ry0, precision, allowed, smart);
  if (single) return [single];

  const c = getArcCenterParameters(toArc(s), { x: x0, y: y0 });
  if (c) {
    for (let parts = 2; parts <= 4; parts++) {
      const out: Canon[] = [];
      let sx = x0;
      let sy = y0;
      let rsx = rx0;
      let rsy = ry0;

      for (let k = 1; k <= parts; k++) {
        // The last piece ends exactly at the original end point.
        const end = k === parts ? { x: s.x, y: s.y } : arcPoint(s, x0, y0, k / parts)!;
        const piece: Arc = {
          type: 'A',
          rx: c.rx,
          ry: c.ry,
          rot: s.rot,
          large: Math.abs(c.deltaAngle / parts) > Math.PI ? 1 : 0,
          sweep: s.sweep,
          x: end.x,
          y: end.y
        };
        const rounded = roundArc(piece, sx, sy, rsx, rsy, precision, allowed, smart);
        if (!rounded) break;

        out.push(rounded);
        sx = end.x;
        sy = end.y;
        rsx = rounded.x;
        rsy = rounded.y;
      }
      if (out.length === parts) return out;
    }
  }

  // Radial error of one cubic per quarter turn is about 2.7e-4 of the radius and falls with the sixth
  // power of the angle.
  const radius = Math.max(c?.rx ?? s.rx, c?.ry ?? s.ry);
  const maxAngle = (Math.PI / 2) * Math.min(1, (allowed / (2.7e-4 * radius)) ** (1 / 6));

  const out: Canon[] = [];
  let ax = x0;
  let ay = y0;
  let rax = rx0;
  let ray = ry0;

  for (const cubic of arcSegmentToCubics(toArc(s), { x: x0, y: y0 }, maxAngle)) {
    const ex = roundTo(cubic.x, precision);
    const ey = roundTo(cubic.y, precision);
    const d1 = controlDigits(cubic.x1, cubic.y1, ax, ay, rax, ray, precision);
    const d2 = controlDigits(cubic.x2, cubic.y2, cubic.x, cubic.y, ex, ey, precision);
    out.push({
      type: 'C',
      x1: roundTo(cubic.x1, d1),
      y1: roundTo(cubic.y1, d1),
      x2: roundTo(cubic.x2, d2),
      y2: roundTo(cubic.y2, d2),
      x: ex,
      y: ey,
      ...(d1 > precision ? { d1 } : {}),
      ...(d2 > precision ? { d2 } : {})
    });
    ax = cubic.x;
    ay = cubic.y;
    rax = ex;
    ray = ey;
  }
  return out;
}

/** Step 4: cleanup on final values (exact comparisons; values are already rounded unless strict). */
function cleanup(input: Canon[], convertToZ: boolean, removeZeroLength: boolean): Canon[] {
  // Strict values are exact decimals (see `decimalSum`), so exact comparison is right there too.
  const same = (a: number, b: number): boolean => a === b;
  const out: Canon[] = [];
  let x = 0;
  let y = 0;
  let sx = 0;
  let sy = 0;
  let closed = false; // the previous segment was Z
  let dot = false; // a zero-length segment was dropped from a subpath that draws nothing else
  // A moveto to the start point right after Z is implicit, unless its subpath turns out to be a dot.
  let pendingMove: Canon | null = null;

  const endSubpath = (): void => {
    if (dot && pendingMove) {
      out.push(pendingMove, { type: 'Z' });
    } else if (dot && out.at(-1)?.type === 'M') {
      out.push({ type: 'Z' });
    }
    dot = false;
    pendingMove = null;

    // A final line back to the start becomes Z (not right after M: `M x y Z` would turn it into a dot).
    const last = out.at(-1);
    if (
      convertToZ
      && last?.type === 'L'
      && same(last.x, sx)
      && same(last.y, sy)
      && out.at(-2)?.type !== 'M'
    ) {
      out[out.length - 1] = { type: 'Z' };
    }
  };

  for (const s of input) {
    if (s.type === 'M') {
      endSubpath();
      // After Z the next subpath starts at the same point implicitly.
      const redundant = closed && same(s.x, sx) && same(s.y, sy);
      if (out.at(-1)?.type === 'M') out.pop();
      if (redundant) {
        pendingMove = s;
      } else {
        out.push(s);
      }
      x = sx = s.x;
      y = sy = s.y;
      closed = false;
      continue;
    }

    if (s.type === 'Z') {
      if (pendingMove) {
        // `M x y Z` at the start point of the closed subpath before: a dot.
        out.push(pendingMove);
        pendingMove = null;
      }
      const last = out.at(-1);
      if (last?.type === 'L' && same(last.x, sx) && same(last.y, sy)) out.pop();
      const prev = out.at(-1);
      // After a moveto, Z draws a dot (zero-length subpath); after Z it adds nothing.
      if (prev && prev.type !== 'Z') out.push(s);
      dot = false;
      x = sx;
      y = sy;
      closed = true;
      continue;
    }

    if (
      removeZeroLength
      && same(s.x, x)
      && same(s.y, y)
      && (
        s.type === 'L'
        || s.type === 'A'
        || (s.type === 'Q' && same(s.x1, x) && same(s.y1, y))
        || (s.type === 'C' && same(s.x1, x) && same(s.y1, y) && same(s.x2, x) && same(s.y2, y))
      )
    ) {
      // An arc between identical end points is omitted (SVG F.6.2): it draws no dot either.
      if (s.type === 'A') continue;

      if (closed && !pendingMove && out.at(-1)?.type === 'Z') {
        pendingMove = { type: 'M', x: sx, y: sy };
      }
      if (out.at(-1)?.type === 'M' || pendingMove) dot = true;
      continue;
    }

    // The subpath draws: its start point after Z needs no moveto.
    pendingMove = null;
    out.push(s);
    x = s.x;
    y = s.y;
    closed = false;
  }

  endSubpath();
  // A trailing moveto draws nothing.
  while (out.at(-1)?.type === 'M') out.pop();
  return out;
}

/** One way to write a segment: its command letter and its numbers as text. */
type Form = {
  letter: string;
  values: string[];
  arc: boolean;
};

type EncodeOptions = Required<Pick<
  OptimizeOptions,
  | 'toRelative'
  | 'utilizeAbsolute'
  | 'lineToHV'
  | 'collapseShorthand'
  | 'leadingZero'
  | 'noSpaceAfterFlags'
  | 'minify'
>> & {
  precision: number | null;
  strict: boolean;
};

/** Step 5: encoding. */
function encode(input: Canon[], options: EncodeOptions): string {
  const p = options.precision;
  const num = (v: number, digits: number | null = p): string =>
    (options.minify ? minifyNumber(v, digits, options.leadingZero) : formatNumber(v, digits));
  // Rounded and strict (exact decimal) values compare exactly; only unrounded non-strict values need slack.
  const same = !options.strict && p === null
    ? (a: number, b: number) => near(a, b)
    : (a: number, b: number) => a === b;
  // Reflected control points are rounded like the values they are compared with.
  const reflect = (c: number, prev: number, digits: number | null): number =>
    options.strict
      ? decimalReflect(c, prev)
      : digits === null ? 2 * c - prev : roundTo(2 * c - prev, digits);
  // Relative values: exact decimal differences in strict mode.
  const sub = options.strict ? decimalDifference : (a: number, b: number): number => a - b;
  const allowAbs = !options.toRelative || options.utilizeAbsolute;
  const allowRel = options.toRelative;

  // Candidate forms per segment: [absolute, relative] (null where not allowed).
  const forms: Array<[Form | null, Form | null]> = [];
  let x = 0;
  let y = 0;
  let sx = 0;
  let sy = 0;
  let cubicX = NaN;
  let cubicY = NaN;
  let quadX = NaN;
  let quadY = NaN;
  let cubicDigits: number | null = p;
  let quadDigits: number | null = p;

  for (const s of input) {
    if (s.type === 'Z') {
      const z: Form = { letter: options.toRelative ? 'z' : 'Z', values: [], arc: false };
      forms.push([z, z]);
      x = sx;
      y = sy;
      cubicX = cubicY = quadX = quadY = NaN;
      continue;
    }

    let upper: string;
    let abs: number[];
    let rel: number[];
    let arc = false;
    let text: [string, string] | null = null;
    let digits: Array<number | null> = [];
    let nextCubicX = NaN;
    let nextCubicY = NaN;
    let nextQuadX = NaN;
    let nextQuadY = NaN;

    switch (s.type) {
      case 'M':
        upper = 'M';
        abs = [s.x, s.y];
        rel = [sub(s.x, x), sub(s.y, y)];
        break;
      case 'L':
        if (options.lineToHV && same(s.y, y)) {
          upper = 'H';
          abs = [s.x];
          rel = [sub(s.x, x)];
        } else if (options.lineToHV && same(s.x, x)) {
          upper = 'V';
          abs = [s.y];
          rel = [sub(s.y, y)];
        } else {
          upper = 'L';
          abs = [s.x, s.y];
          rel = [sub(s.x, x), sub(s.y, y)];
        }
        break;
      case 'C': {
        nextCubicX = s.x2;
        nextCubicY = s.y2;
        const d1 = p === null ? null : s.d1 ?? p;
        const d2 = p === null ? null : s.d2 ?? p;
        const rx = Number.isNaN(cubicX) ? x : reflect(x, cubicX, cubicDigits);
        const ry = Number.isNaN(cubicY) ? y : reflect(y, cubicY, cubicDigits);
        if (options.collapseShorthand && same(s.x1, rx) && same(s.y1, ry)) {
          upper = 'S';
          abs = [s.x2, s.y2, s.x, s.y];
          rel = [sub(s.x2, x), sub(s.y2, y), sub(s.x, x), sub(s.y, y)];
          digits = [d2, d2, p, p];
        } else {
          upper = 'C';
          abs = [s.x1, s.y1, s.x2, s.y2, s.x, s.y];
          rel = [sub(s.x1, x), sub(s.y1, y), sub(s.x2, x), sub(s.y2, y), sub(s.x, x), sub(s.y, y)];
          digits = [d1, d1, d2, d2, p, p];
        }
        cubicDigits = d2;
        break;
      }
      case 'Q': {
        nextQuadX = s.x1;
        nextQuadY = s.y1;
        const d1 = p === null ? null : s.d1 ?? p;
        if (
          options.collapseShorthand
          && !Number.isNaN(quadX)
          && same(s.x1, reflect(x, quadX, quadDigits))
          && same(s.y1, reflect(y, quadY, quadDigits))
        ) {
          upper = 'T';
          abs = [s.x, s.y];
          rel = [sub(s.x, x), sub(s.y, y)];
        } else {
          upper = 'Q';
          abs = [s.x1, s.y1, s.x, s.y];
          rel = [sub(s.x1, x), sub(s.y1, y), sub(s.x, x), sub(s.y, y)];
          digits = [d1, d1, p, p];
        }
        quadDigits = d1;
        break;
      }
      case 'A': {
        upper = 'A';
        arc = true;
        const rot = same(s.rx, s.ry) ? 0 : s.rot;
        abs = [s.rx, s.ry, rot, s.large, s.sweep, s.x, s.y];
        rel = [s.rx, s.ry, rot, s.large, s.sweep, sub(s.x, x), sub(s.y, y)];
        // The rotation keeps the two extra digits it was rounded to (and checked with).
        digits = [p, p, p === null ? null : p + 2];
        if (s.rxText !== undefined && s.ryText !== undefined) text = [s.rxText, s.ryText];
        break;
      }
    }

    const build = (values: number[], letter: string): Form => {
      // Arc flags stay as written; other values use their own digits where given.
      const strings = values.map((v, i) => (
        arc && (i === 3 || i === 4) ? String(v) : num(v, i < digits.length ? digits[i]! : p)
      ));
      if (text) {
        strings[0] = text[0];
        strings[1] = text[1];
      }
      return { letter, values: strings, arc };
    };

    // The first moveto may always be absolute: from the origin, both forms read the same.
    forms.push([
      allowAbs || s.type === 'M' && forms.length === 0 ? build(abs, upper) : null,
      allowRel ? build(rel, upper.toLowerCase()) : null
    ]);

    x = s.x;
    y = s.y;
    if (s.type === 'M') {
      sx = x;
      sy = y;
    }
    cubicX = nextCubicX;
    cubicY = nextCubicY;
    quadX = nextQuadX;
    quadY = nextQuadY;
  }

  if (!options.minify) {
    return forms
      .map(([a, r]) => {
        const f = (allowRel ? r : a) ?? a ?? r!;
        return f.letter + f.values.join(' ');
      })
      .join(' ');
  }

  // Dynamic programming over the choice of the previous segment (absolute or relative).
  // Index k (and j for the predecessor) is 0 for the absolute form, 1 for the relative one.
  const n = forms.length;
  const cost = [new Float64Array(n), new Float64Array(n)];
  const from = [new Int8Array(n), new Int8Array(n)];
  const pieces: string[][] = [new Array<string>(n), new Array<string>(n)];

  for (let i = 0; i < n; i++) {
    for (let k = 0; k < 2; k++) {
      const form = forms[i]![k];
      cost[k]![i] = Infinity;
      if (!form) continue;

      for (let j = 0; j < (i === 0 ? 1 : 2); j++) {
        const prev = i === 0 ? null : forms[i - 1]![j as 0 | 1];
        if (i > 0 && (!prev || cost[j]![i - 1] === Infinity)) continue;

        const piece = join(prev, form, options.noSpaceAfterFlags);
        const total = (i === 0 ? 0 : cost[j]![i - 1]!) + piece.length;
        // Ties prefer relative output, then the relative predecessor.
        if (total < cost[k]![i]! || (total === cost[k]![i]! && j === 1)) {
          cost[k]![i] = total;
          from[k]![i] = j;
          pieces[k]![i] = piece;
        }
      }
    }
  }

  // Walk back from the cheaper final form.
  let k = cost[1]![n - 1]! <= cost[0]![n - 1]! ? 1 : 0;
  const parts: string[] = new Array(n);
  for (let i = n - 1; i >= 0; i--) {
    parts[i] = pieces[k]![i]!;
    k = from[k]![i]!;
  }
  return parts.join('');
}

/** Text that `form` adds after `prev`: command letter if needed, then its numbers with minimal separators. */
function join(prev: Form | null, form: Form, compactFlags: boolean): string {
  // A repeated letter can be omitted; after a moveto, implicit pairs are linetos.
  const implicit = prev !== null
    && form.letter !== 'M'
    && form.letter !== 'm'
    && form.values.length > 0
    && (prev.letter === form.letter
      || (prev.letter === 'M' && form.letter === 'L')
      || (prev.letter === 'm' && form.letter === 'l'));
  let out = implicit ? '' : form.letter;
  let last = implicit && prev ? prev.values[prev.values.length - 1]! : '';
  let lastIsFlag = false; // a segment always ends with a coordinate

  for (let i = 0; i < form.values.length; i++) {
    const v = form.values[i]!;
    const flag = form.arc && (i === 3 || i === 4);
    if (last !== '') {
      // Flags are single characters, a minus always starts a number, a dot after a decimal does too.
      // 45 = '-', 46 = '.'
      const c = v.charCodeAt(0);
      const needsSpace = !(compactFlags && lastIsFlag)
        && c !== 45
        && !(c === 46 && last.includes('.') && !last.includes('e'));
      if (needsSpace) out += ' ';
    }
    out += v;
    last = v;
    lastIsFlag = flag;
  }
  return out;
}

/**
 * Size of the drawing for which `precision: 'auto'` gives `AUTO_DECIMALS` decimal places (a 24-unit icon).
 */
const AUTO_REFERENCE = 24;
const AUTO_DECIMALS = 3;

/**
 * Decimal places for `precision: 'auto'`: a fixed number of significant digits relative to the larger
 * side of the bounding box. A 24-unit icon (anything from about 7.6 to 76 units) gets 3 decimals, every
 * factor of ten smaller one more, every factor of ten larger one fewer (at least 0; tiny drawings get as
 * many as they need).
 */
export function autoPrecision(segments: readonly PathSegment[]): number {
  const bounds = calculateBounds(segments);
  return precisionForSize(Math.max(bounds.width, bounds.height));
}

/** Decimal places `precision: 'auto'` gives a drawing of the given size. */
export function precisionForSize(size: number): number {
  if (!(size > 0) || !Number.isFinite(size)) return AUTO_DECIMALS;

  // One more decimal per factor of ten below the reference size, one fewer per factor above.
  return Math.max(0, AUTO_DECIMALS + Math.round(Math.log10(AUTO_REFERENCE / size)));
}

/**
 * Optimizes path data and returns the shortest path string this module can produce for it.
 * Default mode rounds to `precision` decimals (by default chosen from the size of the drawing, see
 * `autoPrecision`) and may change geometry within `curveTolerance`;
 * `strict: true` restricts it to exact rewrites.
 */
export function optimizePathData(segments: readonly PathSegment[], options: OptimizeOptions = {}): string {
  const strict = options.strict ?? false;
  const requested = options.precision ?? 'auto';
  const precision = requested === 'auto' ? autoPrecision(segments) : Math.max(0, Math.floor(requested));
  const error = options.curveTolerance ?? 10 ** -precision;
  if (!Number.isFinite(error) || error < 0) {
    throw new RangeError('Curve tolerance must be a finite non-negative number');
  }

  const makeArcs = options.makeArcs ?? true;
  const settings: Settings = {
    strict,
    precision,
    error: strict ? 0 : error,
    straightCurves: options.straightCurves ?? true,
    convertToQ: options.convertToQ ?? true,
    makeArcs: makeArcs === false || strict ? false : {
      threshold: (typeof makeArcs === 'object' ? makeArcs.threshold : undefined) ?? 2.5,
      tolerance: (typeof makeArcs === 'object' ? makeArcs.tolerance : undefined) ?? 0.5
    },
    collapseRepeated: options.collapseRepeated ?? true,
    removeZeroLength: options.removeZeroLength ?? true
  };

  const canonical = canonicalize(segments, strict);
  // Path data must start with a moveto; segments without one start at the origin.
  if (canonical.length && canonical[0]!.type !== 'M') canonical.unshift({ type: 'M', x: 0, y: 0 });

  let work = simplify(canonical, settings);
  if (!strict) {
    // Rounding itself moves points by up to half a unit of the last decimal.
    const allowed = Math.max(error, 0.5 * 10 ** -precision);
    work = round(work, precision, options.smartArcRounding ?? true, allowed);
  }
  work = cleanup(work, (options.convertToZ ?? true) && !strict, settings.removeZeroLength);
  if (work.length === 0) return '';

  const encoded = encode(work, {
    precision: strict ? null : precision,
    strict,
    toRelative: options.toRelative ?? true,
    utilizeAbsolute: options.utilizeAbsolute ?? true,
    lineToHV: options.lineToHV ?? true,
    collapseShorthand: options.collapseShorthand ?? true,
    leadingZero: options.leadingZero ?? true,
    noSpaceAfterFlags: options.noSpaceAfterFlags ?? true,
    minify: options.minify ?? true
  });

  if (!strict || !(options.minify ?? true)) return encoded;

  // Exact rewrites must never lose against writing the input as it is.
  const plain = verbatim(segments, options);
  return plain !== null && plain.length < encoded.length ? plain : encoded;
}

/**
 * The input re-serialized as it is (its own commands, numbers in shortest round-trip form, minimal
 * separators), or null if it uses forms the options exclude.
 */
function verbatim(segments: readonly PathSegment[], options: OptimizeOptions): string | null {
  if (segments[0]?.type !== 'M') return null;
  const toRelative = options.toRelative ?? true;
  const allowAbsolute = !toRelative || (options.utilizeAbsolute ?? true);
  const leadingZero = options.leadingZero ?? true;

  let out = '';
  let prev: Form | null = null;
  for (let i = 0; i < segments.length; i++) {
    const s = segments[i]!;
    if (s.type !== 'Z') {
      if (s.relative ? !toRelative : !allowAbsolute && i > 0) return null;
      if ((s.type === 'H' || s.type === 'V') && !(options.lineToHV ?? true)) return null;
      if ((s.type === 'S' || s.type === 'T') && !(options.collapseShorthand ?? true)) return null;
    }

    const arc = s.type === 'A';
    const values = segmentValues(s).map((v, k) => (
      arc && (k === 3 || k === 4) ? String(v) : minifyNumber(v, null, leadingZero)
    ));
    const form: Form = { letter: commandLetter(s), values, arc };
    out += join(prev, form, options.noSpaceAfterFlags ?? true);
    prev = form;
  }
  return out;
}

