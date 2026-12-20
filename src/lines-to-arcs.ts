import { checkTolerance } from './arc.js';
import { toAbsoluteSegments } from './transform.js';
import type { ArcTo, PathSegment, Point } from './types.js';

/*
 * Arc reconstruction: runs of short line segments that follow a circle (polygonized circles from Gerber,
 * DXF or CAD exports) become circular arcs again.
 *
 * Guarantee: an arc with center c and radius r replaces the vertices v_a … v_b only if every original
 * chord [v_k, v_k+1] stays radially within the tolerance, that is |v_k - c| - r ≤ tol at both ends and
 * r - dist(c, chord) ≤ tol, and if the chords turn monotonically around c (no chord turns backwards, the
 * angles add up to the sweep). Then every point of the polyline and the point of the arc on the same
 * ray from c are at most tol apart, so the Hausdorff distance between old and new drawing is at most tol.
 *
 * Search: duplicate points and points within tol/8 of the line through their neighbours are only skipped
 * for the search ("key" vertices); the check above always runs on the original vertices. From every key
 * vertex the longest arc that passes is taken (at least `minSegments` key segments, consistent turning,
 * a sagitta above the tolerance so that nearly straight runs stay lines). Arcs start and end at original
 * vertices, because an SVG arc is fixed by its end points: the center is searched on the perpendicular
 * bisector of the end points, starting from an algebraic circle fit (Kåsa), by minimizing the largest
 * radial deviation.
 */

/** Options of `linesToArcs` and `detectLineArcs`. */
export type LinesToArcsOptions = {
  /** Minimum number of (non-degenerate) line segments an arc must replace. Default 3. */
  minSegments?: number;
};

/** A circle or circular arc found in the line segments of a path. */
export type LineArc = {
  /** Center and radius from a free least-squares fit of the replaced vertices. */
  cx: number;
  cy: number;
  r: number;
  /** First and last vertex of the arc (equal for a full circle). */
  start: Point;
  end: Point;
  /** Signed sweep in radians around the fitted center; ±2π for a full circle. */
  sweep: number;
};

type Step =
  | { kind: 'L'; from: number; to: number }
  | { kind: 'A'; from: number; to: number; cx: number; cy: number; r: number; sweep: number };

type Found = { cx: number; cy: number; r: number; sweep: number; from: number; to: number };

const GOLDEN = (Math.sqrt(5) - 1) / 2;
/** Upper bound for the vertices between two key vertices, which keeps the key search linear. */
const KEY_WINDOW = 256;

function cross(ax: number, ay: number, bx: number, by: number): number {
  return ax * by - ay * bx;
}

function segmentDistance(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const l = dx * dx + dy * dy;
  const t = l === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l));
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
}

class Polyline {
  readonly v: Point[];
  readonly n: number;
  readonly cyclic: boolean;

  constructor(v: Point[], cyclic: boolean) {
    this.v = v;
    this.n = v.length;
    this.cyclic = cyclic;
  }

  at(k: number): Point {
    return this.v[this.cyclic ? k % this.n : k]!;
  }

  /** Largest radial deviation of the chords k = a … b-1 from the circle (cx, cy, r). */
  deviation(a: number, b: number, cx: number, cy: number, r: number): number {
    const c = { x: cx, y: cy };
    let worst = 0;
    for (let k = a; k < b; k++) {
      const p = this.at(k);
      const q = this.at(k + 1);
      worst = Math.max(worst, Math.abs(Math.hypot(p.x - cx, p.y - cy) - r), r - segmentDistance(c, p, q));
    }
    return worst;
  }

  /** Signed sweep of the chords a … b around (cx, cy), or NaN if one of them turns backwards. */
  sweep(a: number, b: number, cx: number, cy: number): number {
    let sum = 0;
    let sign = 0;
    for (let k = a; k < b; k++) {
      const p = this.at(k);
      const q = this.at(k + 1);
      const ux = p.x - cx;
      const uy = p.y - cy;
      const wx = q.x - cx;
      const wy = q.y - cy;
      const angle = Math.atan2(cross(ux, uy, wx, wy), ux * wx + uy * wy);
      if (angle !== 0) {
        const s = Math.sign(angle);
        if (sign !== 0 && s !== sign) {
          return NaN;
        }
        sign = s;
      }
      sum += angle;
    }
    return sum;
  }

  /** Vertices that matter for the search: no duplicates, no points within `eps` of a straight piece. */
  keys(from: number, to: number, eps: number): number[] {
    const out = [from];
    let anchor = from;
    while (anchor < to) {
      let next = anchor + 1;
      const a = this.at(anchor);
      for (let b = anchor + 2; b <= to && b - anchor <= KEY_WINDOW; b++) {
        const q = this.at(b);
        let fits = true;
        for (let k = anchor + 1; k < b; k++) {
          if (segmentDistance(this.at(k), a, q) > eps) {
            fits = false;
            break;
          }
        }
        if (!fits) {
          break;
        }
        next = b;
      }
      // Skip trailing duplicates of the anchor so that every key segment has a length.
      while (next < to && this.at(next).x === a.x && this.at(next).y === a.y) {
        next++;
      }
      out.push(next);
      anchor = next;
    }
    return out;
  }
}

/** Algebraic circle fit (Kåsa) of the given vertices, or null if they are collinear. */
function kasa(line: Polyline, idx: readonly number[]): Point | null {
  const o = line.at(idx[0]!);
  let sx = 0;
  let sy = 0;
  let sxx = 0;
  let syy = 0;
  let sxy = 0;
  let sxz = 0;
  let syz = 0;
  let sz = 0;
  for (const k of idx) {
    const p = line.at(k);
    const x = p.x - o.x;
    const y = p.y - o.y;
    const z = x * x + y * y;
    sx += x;
    sy += y;
    sxx += x * x;
    syy += y * y;
    sxy += x * y;
    sxz += x * z;
    syz += y * z;
    sz += z;
  }
  // x² + y² = A·x + B·y + C in least squares; the center is (A/2, B/2).
  const m = idx.length;
  const M = [
    [sxx, sxy, sx, sxz],
    [sxy, syy, sy, syz],
    [sx, sy, m, sz]
  ];
  for (let c = 0; c < 3; c++) {
    let pivot = c;
    for (let r = c + 1; r < 3; r++) {
      if (Math.abs(M[r]![c]!) > Math.abs(M[pivot]![c]!)) {
        pivot = r;
      }
    }
    const tmp = M[c]!;
    M[c] = M[pivot]!;
    M[pivot] = tmp;
    const v = M[c]![c]!;
    if (Math.abs(v) <= 1e-12 * Math.max(1, Math.abs(sxx + syy))) {
      return null;
    }
    for (let r = 0; r < 3; r++) {
      if (r !== c) {
        const f = M[r]![c]! / v;
        for (let k = c; k < 4; k++) {
          M[r]![k]! -= f * M[c]![k]!;
        }
      }
    }
  }
  const x = M[0]![3]! / M[0]![0]! / 2;
  const y = M[1]![3]! / M[1]![1]! / 2;
  return Number.isFinite(x) && Number.isFinite(y) ? { x: o.x + x, y: o.y + y } : null;
}

/** Geometric least-squares circle through the vertices a … b (fixed-point iteration), for reporting. */
function freeFit(line: Polyline, a: number, b: number, cx: number, cy: number): { cx: number; cy: number; r: number } {
  const pts: Point[] = [];
  for (let k = a; k <= b; k++) {
    const p = line.at(k);
    const last = pts[pts.length - 1];
    if (!last || last.x !== p.x || last.y !== p.y) {
      pts.push(p);
    }
  }
  if (line.cyclic && b - a === line.n && pts.length > 1) {
    pts.pop();
  }
  let r = 0;
  for (let it = 0; it < 100; it++) {
    let sd = 0;
    let ux = 0;
    let uy = 0;
    let mx = 0;
    let my = 0;
    for (const p of pts) {
      const d = Math.hypot(p.x - cx, p.y - cy);
      sd += d;
      if (d > 0) {
        ux += (cx - p.x) / d;
        uy += (cy - p.y) / d;
      }
      mx += p.x;
      my += p.y;
    }
    const m = pts.length;
    r = sd / m;
    const nx = mx / m + r * ux / m;
    const ny = my / m + r * uy / m;
    const moved = Math.hypot(nx - cx, ny - cy);
    cx = nx;
    cy = ny;
    if (moved <= 1e-12 * Math.max(1, r)) {
      break;
    }
  }
  return { cx, cy, r };
}

/** The arc through the vertices a and b that fits a … b; 'flat' if it fits but stays within the tolerance of its chord. */
function fitArc(line: Polyline, keyIdx: readonly number[], tolerance: number): Found | 'flat' | null {
  const a = keyIdx[0]!;
  const b = keyIdx[keyIdx.length - 1]!;
  const p = line.at(a);
  const q = line.at(b);
  const length = Math.hypot(q.x - p.x, q.y - p.y);
  if (length === 0) {
    return null;
  }

  // Consistent turning of the key vertices.
  let sign = 0;
  for (let i = 1; i + 1 < keyIdx.length; i++) {
    const u = line.at(keyIdx[i - 1]!);
    const v = line.at(keyIdx[i]!);
    const w = line.at(keyIdx[i + 1]!);
    const s = Math.sign(cross(v.x - u.x, v.y - u.y, w.x - v.x, w.y - v.y));
    if (s !== 0) {
      if (sign !== 0 && s !== sign) {
        return null;
      }
      sign = s;
    }
  }
  if (sign === 0) {
    return null;
  }

  const guess = kasa(line, keyIdx);
  if (!guess) {
    return null;
  }
  const mx = (p.x + q.x) / 2;
  const my = (p.y + q.y) / 2;
  const nx = -(q.y - p.y) / length;
  const ny = (q.x - p.x) / length;
  const t0 = (guess.x - mx) * nx + (guess.y - my) * ny;
  const span = Math.max(length, 0.05 * Math.abs(t0));
  const center = (t: number): Point => ({ x: mx + t * nx, y: my + t * ny });
  // First the circle through the vertices (converters put them on the circle), then, if the chords do not
  // fit that one, the circle with the smallest largest deviation of the whole polyline.
  const vertexCost = (t: number): number => {
    const c = center(t);
    const r = Math.hypot(p.x - c.x, p.y - c.y);
    let worst = 0;
    for (let k = a + 1; k < b; k++) {
      const v = line.at(k);
      worst = Math.max(worst, Math.abs(Math.hypot(v.x - c.x, v.y - c.y) - r));
    }
    return worst;
  };
  const fullCost = (t: number): number => {
    const c = center(t);
    return line.deviation(a, b, c.x, c.y, Math.hypot(p.x - c.x, p.y - c.y));
  };
  let c = center(goldenMin(vertexCost, t0 - span, t0 + span, t0));
  let r = Math.hypot(p.x - c.x, p.y - c.y);
  if (line.deviation(a, b, c.x, c.y, r) > tolerance) {
    c = center(goldenMin(fullCost, t0 - span, t0 + span, t0));
    r = Math.hypot(p.x - c.x, p.y - c.y);
    if (line.deviation(a, b, c.x, c.y, r) > tolerance) {
      return null;
    }
  }
  const cx = c.x;
  const cy = c.y;
  const sweep = line.sweep(a, b, cx, cy);
  if (Number.isNaN(sweep) || Math.sign(sweep) !== sign || Math.abs(sweep) >= 2 * Math.PI) {
    return null;
  }
  // Nearly straight runs stay lines: the arc must bulge out of its chord by more than the tolerance.
  const bulge = Math.abs(sweep) >= Math.PI ? r : r * (1 - Math.cos(sweep / 2));
  if (bulge <= tolerance) {
    return 'flat';
  }
  return { cx, cy, r, sweep, from: a, to: b };
}

/** Golden-section search for the minimum of a unimodal function on [lo, hi]. */
function goldenMin(f: (t: number) => number, lo: number, hi: number, scale: number): number {
  let t1 = hi - GOLDEN * (hi - lo);
  let t2 = lo + GOLDEN * (hi - lo);
  let f1 = f(t1);
  let f2 = f(t2);
  for (let it = 0; it < 64 && hi - lo > 1e-12 * Math.max(1, Math.abs(scale)); it++) {
    if (f1 < f2) {
      hi = t2;
      t2 = t1;
      f2 = f1;
      t1 = hi - GOLDEN * (hi - lo);
      f1 = f(t1);
    } else {
      lo = t1;
      t1 = t2;
      f1 = f2;
      t2 = lo + GOLDEN * (hi - lo);
      f2 = f(t2);
    }
  }
  return f1 < f2 ? t1 : t2;
}

/** Covers the vertices from … to of `line` with arcs and lines. */
function cover(line: Polyline, from: number, to: number, tolerance: number, minSegments: number): Step[] {
  const keys = line.keys(from, to, tolerance / 8);
  const steps: Step[] = [];
  let i = 0;
  while (i < keys.length - 1) {
    let best: Found | null = null;
    let bestEnd = i;
    let misses = 0;
    for (let j = i + minSegments; j < keys.length; j++) {
      const found = fitArc(line, keys.slice(i, j + 1), tolerance);
      if (found === 'flat') {
        // Too straight so far; a longer run may bend enough.
        continue;
      }
      if (found) {
        best = found;
        bestEnd = j;
        misses = 0;
      } else if (best ? ++misses > 2 : j > i + minSegments + 2) {
        break;
      }
    }
    if (best) {
      steps.push({ kind: 'A', from: best.from, to: best.to, cx: best.cx, cy: best.cy, r: best.r, sweep: best.sweep });
      i = bestEnd;
    } else {
      // The original vertices up to the next key vertex stay as they are.
      for (let k = keys[i]!; k < keys[i + 1]!; k++) {
        steps.push({ kind: 'L', from: k, to: k + 1 });
      }
      i++;
    }
  }
  return steps;
}

/** A closed polygon whose vertices all lie on one circle, as two arcs. */
function fullCircle(line: Polyline, tolerance: number, minSegments: number): Step[] | null {
  const keys = line.keys(0, line.n, tolerance / 8);
  const segments = keys.length - 1;
  if (segments < 2 * minSegments) {
    return null;
  }
  const h = Math.floor(segments / 2);
  const first = fitArc(line, keys.slice(0, h + 1), tolerance);
  if (!first || first === 'flat') {
    return null;
  }
  const second = fitArc(line, keys.slice(h), tolerance);
  if (!second || second === 'flat' || Math.sign(first.sweep) !== Math.sign(second.sweep)) {
    return null;
  }
  // Each half passed on its own; balancing the sagitta may move each center by up to the tolerance.
  if (Math.hypot(first.cx - second.cx, first.cy - second.cy) > 2 * tolerance || Math.abs(first.r - second.r) > 2 * tolerance) {
    return null;
  }
  return [
    { kind: 'A', from: first.from, to: first.to, cx: first.cx, cy: first.cy, r: first.r, sweep: first.sweep },
    { kind: 'A', from: second.from, to: second.to, cx: second.cx, cy: second.cy, r: second.r, sweep: second.sweep }
  ];
}

/** Closed polygon: start the search at the longest edge, then rotate the result back to vertex 0. */
function coverCyclic(line: Polyline, tolerance: number, minSegments: number): Step[] {
  const keys = line.keys(0, line.n, tolerance / 8);
  keys.pop();
  // Start at the longest edge: arcs consist of short edges, so the seam rarely cuts one.
  let start = 0;
  let longest = -1;
  for (let i = 0; i < keys.length; i++) {
    const u = line.at(keys[i]!);
    const v = line.at(i + 1 < keys.length ? keys[i + 1]! : line.n);
    const d = Math.hypot(v.x - u.x, v.y - u.y);
    if (d > longest) {
      longest = d;
      start = keys[i]!;
    }
  }
  const steps = cover(line, start, start + line.n, tolerance, minSegments);
  if (start === 0) {
    return steps;
  }

  // Split the step that passes vertex 0 (index n in the unwrapped numbering) and rotate.
  const seam = line.n;
  const out: Step[] = [];
  const tail: Step[] = [];
  for (const s of steps) {
    if (s.to <= seam) {
      tail.push(s);
    } else if (s.from >= seam) {
      out.push(s);
    } else {
      // Vertex 0 need not lie on the circle: each part gets its own arc through its own end points.
      tail.push(...refit(line, s.from, seam, tolerance));
      out.push(...refit(line, seam, s.to, tolerance));
    }
  }
  return [...out, ...tail];
}

/** One arc through the vertices from … to, or the original lines if none fits. */
function refit(line: Polyline, from: number, to: number, tolerance: number): Step[] {
  const found = fitArc(line, line.keys(from, to, tolerance / 8), tolerance);
  if (found && found !== 'flat') {
    return [{ kind: 'A', from, to, cx: found.cx, cy: found.cy, r: found.r, sweep: found.sweep }];
  }
  const steps: Step[] = [];
  for (let k = from; k < to; k++) {
    steps.push({ kind: 'L', from: k, to: k + 1 });
  }
  return steps;
}

function arcSegment(line: Polyline, s: Step & { kind: 'A' }): ArcTo {
  const p = line.at(s.to);
  return {
    type: 'A',
    relative: false,
    rx: s.r,
    ry: s.r,
    xAxisRotation: 0,
    largeArc: Math.abs(s.sweep) > Math.PI ? 1 : 0,
    sweep: s.sweep > 0 ? 1 : 0,
    x: p.x,
    y: p.y
  };
}

function emit(line: Polyline, steps: readonly Step[], out: PathSegment[]): void {
  for (const s of steps) {
    if (s.kind === 'A') {
      out.push(arcSegment(line, s));
    } else {
      const p = line.at(s.to);
      out.push({ type: 'L', relative: false, x: p.x, y: p.y });
    }
  }
}

function report(line: Polyline, steps: readonly Step[], full: boolean, arcs: LineArc[]): void {
  if (full) {
    const s = steps[0] as Step & { kind: 'A' };
    const fit = freeFit(line, 0, line.n, s.cx, s.cy);
    const p = line.at(0);
    const sweep = Math.sign(s.sweep) * 2 * Math.PI;
    arcs.push({ ...fit, start: { x: p.x, y: p.y }, end: { x: p.x, y: p.y }, sweep });
    return;
  }
  for (const s of steps) {
    if (s.kind === 'A') {
      const fit = freeFit(line, s.from, s.to, s.cx, s.cy);
      const p = line.at(s.from);
      const q = line.at(s.to);
      arcs.push({ ...fit, start: { x: p.x, y: p.y }, end: { x: q.x, y: q.y }, sweep: line.sweep(s.from, s.to, fit.cx, fit.cy) });
    }
  }
}

function run(segments: readonly PathSegment[], tolerance: number, options: LinesToArcsOptions, arcs: LineArc[] | null): PathSegment[] {
  checkTolerance(tolerance);
  const minSegments = Math.max(2, Math.floor(options.minSegments ?? 3));
  const abs = toAbsoluteSegments(segments, { expandShorthand: true });
  const out: PathSegment[] = [];
  let i = 0;
  let sx = 0;
  let sy = 0;
  let x = 0;
  let y = 0;
  while (i < abs.length) {
    const s = abs[i]!;
    if (s.type === 'M') {
      out.push(s);
      sx = s.x;
      sy = s.y;
      x = s.x;
      y = s.y;
      i++;
      continue;
    }
    if (s.type === 'Z') {
      out.push(s);
      x = sx;
      y = sy;
      i++;
      continue;
    }
    if (s.type !== 'L') {
      // After the shorthand expansion every other drawing segment is C, Q or A with an end point.
      const end = s as { x: number; y: number };
      out.push(s);
      x = end.x;
      y = end.y;
      i++;
      continue;
    }

    // A run of lines; it may close the subpath.
    const v: Point[] = [{ x, y }];
    let j = i;
    while (j < abs.length && abs[j]!.type === 'L') {
      const l = abs[j] as { x: number; y: number };
      v.push({ x: l.x, y: l.y });
      j++;
    }
    const closes = j < abs.length && abs[j]!.type === 'Z';
    const wholeSubpath = closes && (i === 0 || abs[i - 1]!.type === 'M' || abs[i - 1]!.type === 'Z') && x === sx && y === sy;

    if (wholeSubpath) {
      // Closed polygon: drop a repeated start vertex, search cyclically, end on the start again.
      const last = v[v.length - 1]!;
      if (v.length > 1 && last.x === sx && last.y === sy) {
        v.pop();
      }
      const line = new Polyline(v, true);
      const circle = v.length > 2 ? fullCircle(line, tolerance, minSegments) : null;
      const steps = circle ?? (v.length > 2 ? coverCyclic(line, tolerance, minSegments) : null);
      if (steps) {
        emit(line, steps, out);
        if (arcs) {
          report(line, steps, circle !== null, arcs);
        }
      } else {
        for (let k = 1; k < v.length; k++) {
          out.push({ type: 'L', relative: false, x: v[k]!.x, y: v[k]!.y });
        }
      }
    } else {
      if (closes) {
        // The closing edge belongs to the run; Z then closes with zero length.
        const last = v[v.length - 1]!;
        if (last.x !== sx || last.y !== sy) {
          v.push({ x: sx, y: sy });
        }
      }
      const line = new Polyline(v, false);
      const steps = cover(line, 0, v.length - 1, tolerance, minSegments);
      emit(line, steps, out);
      if (arcs) {
        report(line, steps, false, arcs);
      }
    }
    const end = v[v.length - 1]!;
    x = end.x;
    y = end.y;
    i = j;
  }
  return out;
}

/**
 * Replaces runs of line segments that follow a circle by circular arcs, within `tolerance` (a proven
 * Hausdorff bound) of the original drawing. Curves, arcs and all other segments are kept. A closed
 * polygon keeps its start vertex. Returns absolute segments.
 */
export function linesToArcs(segments: readonly PathSegment[], tolerance: number, options: LinesToArcsOptions = {}): PathSegment[] {
  return run(segments, tolerance, options, null);
}

/**
 * The circles and arcs `linesToArcs` would create, with center and radius from a least-squares fit of
 * the replaced vertices (more precise than the end-point arc when the polygon is circumscribed).
 */
export function detectLineArcs(segments: readonly PathSegment[], tolerance: number, options: LinesToArcsOptions = {}): LineArc[] {
  const arcs: LineArc[] = [];
  run(segments, tolerance, options, arcs);
  return arcs;
}
