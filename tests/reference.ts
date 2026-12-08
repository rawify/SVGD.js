/**
 * Independent reference geometry for property tests: no code from `src/`. Lengths come from fixed
 * high-order Gauss–Legendre quadrature on many subintervals, bounds and containment from dense sampling.
 */

export type Pt = {
  x: number;
  y: number;
};

/** Deterministic PRNG (mulberry32). */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 16-point Gauss–Legendre nodes and weights on [-1, 1]. */
const GL16 = (() => {
  const n = 16;
  const x: number[] = [];
  const w: number[] = [];
  for (let i = 1; i <= n; i++) {
    let z = Math.cos((Math.PI * (i - 0.25)) / (n + 0.5));
    let pp = 1;
    for (let k = 0; k < 100; k++) {
      let p1 = 1;
      let p2 = 0;
      for (let j = 1; j <= n; j++) {
        const p3 = p2;
        p2 = p1;
        p1 = ((2 * j - 1) * z * p2 - (j - 1) * p3) / j;
      }
      pp = (n * (z * p1 - p2)) / (z * z - 1);
      const z1 = z;
      z = z1 - p1 / pp;
      if (Math.abs(z - z1) < 1e-16) break;
    }
    x.push(z);
    w.push(2 / ((1 - z * z) * pp * pp));
  }
  return { x, w };
})();

/** Composite 16-point Gauss–Legendre on `parts` equal subintervals. */
export function integrate(f: (t: number) => number, a: number, b: number, parts = 400): number {
  let sum = 0;
  const h = (b - a) / parts;
  for (let k = 0; k < parts; k++) {
    const m = a + (k + 0.5) * h;
    for (let i = 0; i < 16; i++) {
      sum += GL16.w[i]! * f(m + (GL16.x[i]! * h) / 2);
    }
  }
  return (sum * h) / 2;
}

/** Point on a cubic (8 numbers: x0 y0 x1 y1 x2 y2 x3 y3) in Bernstein form. */
export function cubicAt(P: readonly number[], t: number): Pt {
  const u = 1 - t;
  const a = u * u * u;
  const b = 3 * u * u * t;
  const c = 3 * u * t * t;
  const d = t * t * t;
  return {
    x: a * P[0]! + b * P[2]! + c * P[4]! + d * P[6]!,
    y: a * P[1]! + b * P[3]! + c * P[5]! + d * P[7]!
  };
}

export function cubicSpeed(P: readonly number[], t: number): number {
  const u = 1 - t;
  const dx = 3 * (u * u * (P[2]! - P[0]!) + 2 * u * t * (P[4]! - P[2]!) + t * t * (P[6]! - P[4]!));
  const dy = 3 * (u * u * (P[3]! - P[1]!) + 2 * u * t * (P[5]! - P[3]!) + t * t * (P[7]! - P[5]!));
  return Math.hypot(dx, dy);
}

/** Point on a quadratic (6 numbers) in Bernstein form. */
export function quadAt(P: readonly number[], t: number): Pt {
  const u = 1 - t;
  return {
    x: u * u * P[0]! + 2 * u * t * P[2]! + t * t * P[4]!,
    y: u * u * P[1]! + 2 * u * t * P[3]! + t * t * P[5]!
  };
}

export function quadSpeed(P: readonly number[], t: number): number {
  const u = 1 - t;
  return 2 * Math.hypot(
    u * (P[2]! - P[0]!) + t * (P[4]! - P[2]!),
    u * (P[3]! - P[1]!) + t * (P[5]! - P[3]!)
  );
}

export type RefArc = {
  cx: number;
  cy: number;
  rx: number;
  ry: number;
  c: number;
  s: number;
  t1: number;
  dt: number;
};

/** Endpoint to center parameterization (SVG implementation notes F.6.5, radii scaled up if needed). */
export function arcCenter(
  x1: number,
  y1: number,
  rx: number,
  ry: number,
  phiDeg: number,
  fa: number,
  fs: number,
  x2: number,
  y2: number
): RefArc {
  rx = Math.abs(rx);
  ry = Math.abs(ry);
  const phi = (phiDeg * Math.PI) / 180;
  const c = Math.cos(phi);
  const s = Math.sin(phi);
  const dx = (x1 - x2) / 2;
  const dy = (y1 - y2) / 2;
  const xp = c * dx + s * dy;
  const yp = -s * dx + c * dy;
  const L = (xp * xp) / (rx * rx) + (yp * yp) / (ry * ry);
  let k = 0;
  if (L >= 1) {
    rx *= Math.sqrt(L);
    ry *= Math.sqrt(L);
  } else {
    const num = rx * rx * ry * ry - rx * rx * yp * yp - ry * ry * xp * xp;
    k = (fa === fs ? -1 : 1) * Math.sqrt(Math.max(0, num) / (rx * rx * yp * yp + ry * ry * xp * xp));
  }
  const cxp = (k * rx * yp) / ry;
  const cyp = (-k * ry * xp) / rx;
  const angle = (ux: number, uy: number, vx: number, vy: number): number =>
    Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
  const t1 = angle(1, 0, (xp - cxp) / rx, (yp - cyp) / ry);
  let dt = angle((xp - cxp) / rx, (yp - cyp) / ry, (-xp - cxp) / rx, (-yp - cyp) / ry);
  if (!fs && dt > 0) dt -= 2 * Math.PI;
  if (fs && dt < 0) dt += 2 * Math.PI;
  return {
    cx: c * cxp - s * cyp + (x1 + x2) / 2,
    cy: s * cxp + c * cyp + (y1 + y2) / 2,
    rx,
    ry,
    c,
    s,
    t1,
    dt
  };
}

export function arcAt(A: RefArc, u: number): Pt {
  const th = A.t1 + u * A.dt;
  const ex = A.rx * Math.cos(th);
  const ey = A.ry * Math.sin(th);
  return { x: A.cx + A.c * ex - A.s * ey, y: A.cy + A.s * ex + A.c * ey };
}

export function arcSpeed(A: RefArc, u: number): number {
  const th = A.t1 + u * A.dt;
  return Math.abs(A.dt) * Math.hypot(A.rx * Math.sin(th), A.ry * Math.cos(th));
}

/** Bounding box of `n + 1` samples: an inner bound of the exact box. */
export function sampledBounds(at: (t: number) => Pt, n: number): [number, number, number, number] {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i <= n; i++) {
    const p = at(i / n);
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  return [minX, minY, maxX, maxY];
}

/** Even-odd test against a closed polygon. */
export function insidePolygon(poly: readonly Pt[], p: Pt): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i]!;
    const b = poly[j]!;
    if ((a.y > p.y) !== (b.y > p.y) && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) {
      inside = !inside;
    }
  }
  return inside;
}

/** Distance from `p` to a closed polygon's edges. */
export function polygonDistance(poly: readonly Pt[], p: Pt): number {
  let best = Infinity;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[j]!;
    const b = poly[i]!;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len2 = dx * dx + dy * dy;
    const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
    best = Math.min(best, Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy));
  }
  return best;
}

/** A drawn segment of the reference model: a point function on [0, 1]. */
export type RefSegment = {
  kind: 'L' | 'Q' | 'C' | 'A';
  at: (t: number) => Pt;
};
export type RefSubpath = {
  start: Pt;
  segments: RefSegment[];
  closed: boolean;
};

/**
 * Independent path model for references: walks parsed segments (the parser only tokenizes) with its own
 * absolute/relative, shorthand and arc handling.
 */
export function referencePath(
  segments: ReadonlyArray<Record<string, unknown> & { type: string }>
): RefSubpath[] {
  let x = 0;
  let y = 0;
  let sx = 0;
  let sy = 0;
  let cubicControl: Pt | null = null;
  let quadControl: Pt | null = null;
  const out: RefSubpath[] = [];
  let current: RefSubpath | null = null;
  const add = (segment: RefSegment): void => {
    if (!current) {
      current = { start: { x, y }, segments: [], closed: false };
      out.push(current);
    }
    current.segments.push(segment);
  };
  const lineSeg = (a: Pt, b: Pt): RefSegment => ({
    kind: 'L',
    at: (t) => ({ x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) })
  });
  for (const g of segments) {
    const n = (k: string): number => g[k] as number;
    const ox = g.relative ? x : 0;
    const oy = g.relative ? y : 0;
    let nextCubic: Pt | null = null;
    let nextQuad: Pt | null = null;
    switch (g.type) {
      case 'M':
        x = sx = ox + n('x');
        y = sy = oy + n('y');
        current = { start: { x, y }, segments: [], closed: false };
        out.push(current);
        break;
      case 'Z':
        add(lineSeg({ x, y }, { x: sx, y: sy }));
        current!.closed = true;
        current = null;
        x = sx;
        y = sy;
        break;
      case 'L':
      case 'H':
      case 'V': {
        const e = { x: g.type === 'V' ? x : ox + n('x'), y: g.type === 'H' ? y : oy + n('y') };
        add(lineSeg({ x, y }, e));
        x = e.x;
        y = e.y;
        break;
      }
      case 'C':
      case 'S': {
        const c1: Pt = g.type === 'C'
          ? { x: ox + n('x1'), y: oy + n('y1') }
          : cubicControl
            ? { x: 2 * x - cubicControl.x, y: 2 * y - cubicControl.y }
            : { x, y };
        const c2 = { x: ox + n('x2'), y: oy + n('y2') };
        const P = [x, y, c1.x, c1.y, c2.x, c2.y, ox + n('x'), oy + n('y')];
        add({ kind: 'C', at: (t) => cubicAt(P, t) });
        nextCubic = c2;
        x = P[6]!;
        y = P[7]!;
        break;
      }
      case 'Q':
      case 'T': {
        const c: Pt = g.type === 'Q'
          ? { x: ox + n('x1'), y: oy + n('y1') }
          : quadControl
            ? { x: 2 * x - quadControl.x, y: 2 * y - quadControl.y }
            : { x, y };
        const P = [x, y, c.x, c.y, ox + n('x'), oy + n('y')];
        add({ kind: 'Q', at: (t) => quadAt(P, t) });
        nextQuad = c;
        x = P[4]!;
        y = P[5]!;
        break;
      }
      case 'A': {
        const e = { x: ox + n('x'), y: oy + n('y') };
        if (e.x === x && e.y === y) break;
        if (n('rx') === 0 || n('ry') === 0) {
          add(lineSeg({ x, y }, e));
        } else {
          const A = arcCenter(
            x,
            y,
            n('rx'),
            n('ry'),
            n('xAxisRotation'),
            n('largeArc'),
            n('sweep'),
            e.x,
            e.y
          );
          add({ kind: 'A', at: (u) => arcAt(A, u) });
        }
        x = e.x;
        y = e.y;
        break;
      }
    }
    cubicControl = nextCubic;
    quadControl = nextQuad;
  }
  return out;
}

/** Bounds of a reference path (moveto points included): refined dense sampling of every segment. */
export function referencePathBounds(subpaths: RefSubpath[]): [number, number, number, number] {
  const b: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
  const add = (p: Pt): void => {
    b[0] = Math.min(b[0], p.x);
    b[1] = Math.min(b[1], p.y);
    b[2] = Math.max(b[2], p.x);
    b[3] = Math.max(b[3], p.y);
  };
  for (const sp of subpaths) {
    add(sp.start);
    for (const s of sp.segments) {
      add(s.at(1));
      for (let k = 0; k < 4; k++) {
        const f = (t: number): number => {
          const p = s.at(t);
          return [p.x, p.y, -p.x, -p.y][k]!;
        };
        const n = 1024;
        let best = 0;
        for (let i = 1; i <= n; i++) if (f(i / n) < f(best / n)) best = i;
        let lo = Math.max(0, (best - 1) / n);
        let hi = Math.min(1, (best + 1) / n);
        const g = (Math.sqrt(5) - 1) / 2;
        for (let i = 0; i < 100; i++) {
          const a = hi - g * (hi - lo);
          const c = lo + g * (hi - lo);
          if (f(a) <= f(c)) hi = c;
          else lo = a;
        }
        add(s.at((lo + hi) / 2));
      }
    }
  }
  return b;
}

/** Length of a reference path: composite Gauss–Legendre on a central-difference speed. */
export function referencePathLength(subpaths: RefSubpath[], parts = 400): number {
  let sum = 0;
  for (const sp of subpaths) {
    for (const s of sp.segments) {
      const e = 1e-7;
      sum += integrate((t) => {
        const lo = Math.max(0, t - e);
        const hi = Math.min(1, t + e);
        const a = s.at(lo);
        const b = s.at(hi);
        return Math.hypot(b.x - a.x, b.y - a.y) / (hi - lo);
      }, 0, 1, parts);
    }
  }
  return sum;
}
