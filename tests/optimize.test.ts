import { describe, expect, it } from 'vitest';
import {
  closestPointOnPath,
  minifyNumber,
  optimizePathData,
  parsePathData,
  sanitizePathSegments,
  SVGD,
  toAbsoluteSegments
} from '../src/index.js';
import { rng } from './reference.js';
import { autoPrecision } from '../src/optimize.js';

const opt = (d: string, options = {}): string => optimizePathData(parsePathData(d), options);

/** Largest distance from points of `a` to path `b` and vice versa (sampled). */
function deviation(a: string, b: string): number {
  const pa = parsePathData(a);
  const pb = parsePathData(b);
  const sample = (path: ReturnType<typeof parsePathData>) => {
    const s = new SVGD(path);
    const length = s.getTotalLength();
    return Array.from({ length: 65 }, (_, i) => s.getPointAtLength((length * i) / 64));
  };

  let max = 0;
  for (const p of sample(pa)) max = Math.max(max, closestPointOnPath(pb, p).distance);
  for (const p of sample(pb)) max = Math.max(max, closestPointOnPath(pa, p).distance);
  return max;
}

describe('minifyNumber', () => {
  it('writes the shortest valid SVG number', () => {
    expect(minifyNumber(0.5, 3)).toBe('.5');
    expect(minifyNumber(-0.25, 3)).toBe('-.25');
    expect(minifyNumber(1000, 3)).toBe('1e3');
    expect(minifyNumber(120, 3)).toBe('120');
    expect(minifyNumber(0.00005, 5)).toBe('5e-5');
    expect(minifyNumber(-0.0004, 3)).toBe('0');
    expect(minifyNumber(1.23456, 2)).toBe('1.23');
    expect(minifyNumber(0.1 + 0.2, null)).toBe('.30000000000000004');
    expect(minifyNumber(0.5, 3, false)).toBe('0.5');
  });
});

describe('optimizePathData', () => {
  it('uses h/v, implicit commands and z', () => {
    expect(opt('M0 0 L10 0 L10 10 L0 0 Z')).toBe('m0 0h10v10z');
    expect(opt('M0 0 L5 0 L5 5')).toBe('m0 0h5v5');
    expect(opt('M0.3 0.4L0.5 0.6L0.7 0.9', { toRelative: false })).toBe('M.3.4.5.6.7.9');
  });

  it('collapses reflected controls to s and t', () => {
    expect(opt('M0 0 C10 0 20 10 30 10 C40 10 40 20 50 20')).toBe('m0 0c10 0 20 10 30 10s10 10 20 10');
    expect(opt('M0 0Q10 10 20 0Q30-10 40 0')).toBe('m0 0q10 10 20 0t20 0');
  });

  it('picks absolute or relative per segment, whichever is shorter', () => {
    expect(opt('M1000 1000L1001 1001L0 0')).toBe('m1e3 1e3 1 1L0 0');
    expect(opt('M1000 1000L1001 1001L0 0', { utilizeAbsolute: false })).toBe('m1e3 1e3 1 1-1001-1001');
    expect(opt('M0 0L10 10', { toRelative: false })).toBe('M0 0 10 10');
  });

  it('compensates rounding error in relative output', () => {
    const optimized = opt('M1.2 1.4L2.4 2.8L3.6 4.2', { precision: 0, collapseRepeated: false });

    expect(optimized).toBe('m1 1 1 2 2 1');
    expect(new SVGD(optimized).abs().getSegments().at(-1)).toMatchObject({ x: 4, y: 4 });
  });

  it('minifies numbers, separators and arc flags', () => {
    const path = 'M0.5 -0.25A20 60 45 0 1 30 20';

    expect(opt(path, { toRelative: false })).toBe('M.5-.25A20 60 45 0130 20');
    expect(opt(path, { toRelative: false, noSpaceAfterFlags: false })).toBe('M.5-.25A20 60 45 0 1 30 20');
    expect(opt(path, { toRelative: false, leadingZero: false })).toBe('M0.5-0.25A20 60 45 0130 20');
  });

  it('separates consecutive implicit arcs correctly', () => {
    const out = opt('M0 0A10 20 30 0 1 20 0A10 20 30 0 1 40 0');

    expect(parsePathData(out)).toHaveLength(3);
    expect(deviation('M0 0A10 20 30 0 1 20 0A10 20 30 0 1 40 0', out)).toBeLessThan(2e-3);
  });

  it('writes half circles with the shortest radius', () => {
    expect(opt('M0 0A10 10 0 0 1 20 0')).toBe('m0 0a1 1 0 0120 0');
    expect(opt('M0 0A.25 .25 0 0 1 .5 0')).toBe('m0 0a.1.1 0 01.5 0');
    expect(deviation('M0 0A10 10 0 0 1 20 0', 'm0 0a1 1 0 0120 0')).toBeLessThan(1e-9);
  });

  it('drops the rotation of circular arcs and gives radii only the digits they need', () => {
    expect(opt('M0 0A5 5 33 0 1 3 4')).toBe('m0 0a5 5 0 013 4');
    // the radius needs no decimals here although the coordinates keep three
    expect(opt('M0 0A40.0004 40.0004 0 0 1 30 10')).toBe('m0 0a40 40 0 0130 10');
  });

  it('straightens flat curves within the curve tolerance only', () => {
    expect(opt('M0 0C2 2 8 8 10 10')).toBe('m0 0 10 10');
    expect(opt('M0 0Q5 5 10 10')).toBe('m0 0 10 10');
    expect(opt('M0 0C12 12 -2 -2 10 10')).toContain('c12 12-2-2 10 10');
    expect(opt('M0 0C2 2.1 8 7.9 10 10')).toContain('c');
    expect(opt('M0 0C2 2.01 8 7.99 10 10', { curveTolerance: 0.1 })).toBe('m0 0 10 10');
    // within the shape tolerance, but the end tangents would turn by 1.4°: kept as a curve
    expect(opt('M0 0C2 2.1 8 7.9 10 10', { curveTolerance: 0.1 })).toContain('c');
    expect(opt('M0 0A10000 10000 0 0 1 10 0', { precision: 2 })).toBe('m0 0h10');
    expect(opt('M0 0A10000 10000 0 0 1 10 0')).toContain('a');
  });

  it('does not add corners at smooth joins', () => {
    // Short handles: rounding them to three decimals alone would turn the tangent by about 9°.
    const d = 'M0 0C.0010 .0020 .0031 .0024 .0050 .0030C.0069 .0036 .0090 .0020 .0100 0';

    const abs = new SVGD(opt(d)).abs(true).getSegments();
    const [a, b] = [abs[1], abs[2]];
    if (a?.type !== 'C' || b?.type !== 'C') throw new Error('expected two cubics');

    const turn = Math.atan2(a.y - a.y2, a.x - a.x2) - Math.atan2(b.y1 - a.y, b.x1 - a.x);
    expect(Math.abs(turn)).toBeLessThan(Math.PI / 180);
  });

  it('keeps curves that return to their start point', () => {
    expect(opt('M0 0C20 30 -20 30 0 0')).toContain('c20 30-20 30 0 0');
    expect(opt('M0 0C0 0 0 0 0 0L10 0')).toBe('m0 0h10');
  });

  it('replaces cubics by shorter quadratics and circular arcs', () => {
    expect(opt('M0 0C3.333333 6.666667 6.666667 6.666667 10 0')).toBe('m0 0q5 10 10 0');
    expect(opt('M10 0C10 5.522847 5.522847 10 0 10', { precision: 2 })).toMatch(/a/i);
    expect(opt('M10 0C10 5.522847 5.522847 10 0 10', { strict: true })).toContain('c');
  });

  it('merges a run of cubics on one circle into one arc, at most three quarters of a turn', () => {
    const k = 0.5522847498;
    const quarter = (a: number): string => {
      const c = Math.cos(a), s = Math.sin(a), c2 = Math.cos(a + Math.PI / 2), s2 = Math.sin(a + Math.PI / 2);
      return `C${10 * (c - k * s)} ${10 * (s + k * c)} `
        + `${10 * (c2 + k * s2)} ${10 * (s2 - k * c2)} ${10 * c2} ${10 * s2}`;
    };
    const half = `M10 0${quarter(0)}${quarter(Math.PI / 2)}`;
    const full = `${half}${quarter(Math.PI)}${quarter(1.5 * Math.PI)}Z`;

    // a quarter-cubic circle deviates 2.7e-4·r from the true circle: arcs from precision 2 on at r = 10
    expect(opt(half, { precision: 2 })).toBe('m10 0a1 1 0 01-20 0');
    expect(opt(half)).toContain('c');

    const arcs = parsePathData(opt(full, { precision: 2 })).filter((s) => s.type === 'A');
    expect(arcs).toHaveLength(2);
    expect(deviation(full, opt(full, { precision: 2 }))).toBeLessThan(3e-2);
  });

  it('merges collinear lines in the same direction only', () => {
    expect(opt('M0 0H10H20V10V30')).toBe('m0 0h20v30');
    expect(opt('M0 0H20H10')).toBe('m0 0h20-10');
    expect(opt('M0 0L1 1L2 2L3 3')).toBe('m0 0 3 3');
    expect(opt('M0 0H10H20', { collapseRepeated: false })).toBe('m0 0h10 10');
  });

  it('drops redundant movetos, empty segments and empty subpaths', () => {
    expect(opt('M0 0M1 1A-5 -7 0 0 1 6 1A2 2 0 0 0 6 1ZZ', { strict: true, toRelative: false }))
      .toBe('M1 1A5 7 0 016 1Z');
    expect(opt('M0 0h10v10h-10zM0 0l5 5')).toBe('m0 0h10v10H0zl5 5');
    expect(opt('M0 0L10 10M5 5')).toBe('m0 0 10 10');
    // A segment that rounds to zero length still draws a dot with round or square caps.
    expect(opt('M0 0L.0001 0', { precision: 3 })).toBe('m0 0z');
    expect(opt('M10 10')).toBe('');
    // The size-relative default keeps a drawing that is tiny as a whole.
    expect(opt('M0 0L.0001 0')).toBe('m0 0h1e-4');
  });

  it('closes a returning subpath approximately, but not in strict mode', () => {
    expect(opt('M0 0L10 0L0 0')).toBe('m0 0h10z');
    expect(opt('M0 0L10 0L0 0', { strict: true })).toBe('m0 0h10H0');
  });

  it('keeps exact coordinates in strict mode', () => {
    const precise = 'M0.123456789 0C2 3 8 7 10 10';

    expect(opt(precise)).toContain('.123');
    expect(opt(precise, { strict: true, toRelative: false })).toBe('M.123456789 0C2 3 8 7 10 10');
  });

  it('writes readable output without minification', () => {
    expect(opt('M0 0L10 0L10 10', { minify: false })).toBe('m0 0 h10 v10');
  });

  it('stays within a few rounding units of random input geometry', () => {
    let seed = 7;
    const random = (): number => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    const n = (): string => (random() * 200 - 100).toFixed(4);

    for (let i = 0; i < 25; i++) {
      let d = `M${n()} ${n()}`;
      for (let k = 0; k < 6; k++) {
        const r = random();
        d += r < 0.25
          ? `L${n()} ${n()}`
          : r < 0.5
            ? `C${n()} ${n()} ${n()} ${n()} ${n()} ${n()}`
            : r < 0.75
              ? `Q${n()} ${n()} ${n()} ${n()}`
              : `A${(random() * 50 + 1).toFixed(3)} ${(random() * 50 + 1).toFixed(3)} ${n()} `
                + `${random() < 0.5 ? 0 : 1} ${random() < 0.5 ? 0 : 1} ${n()} ${n()}`;
      }

      expect(deviation(d, opt(d, { precision: 3 }))).toBeLessThan(3e-3);
      expect(deviation(d, opt(d))).toBeLessThan(3 * 10 ** -autoPrecision(parsePathData(d)));
      expect(deviation(d, opt(d, { strict: true }))).toBeLessThan(1e-6);
    }
  });
});

describe('cubic to quadratic', () => {
  it('keeps both end tangents with the control at their intersection', () => {
    // Both controls lie on the tangents of q50 100, a little off the degree-elevated positions.
    expect(opt('M0 0C33.4 66.8 66.6 66.8 100 0', { precision: 3, curveTolerance: 0.2 })).toBe('m0 0q50 100 100 0');
  });

  it('never leaves the curve tolerance', () => {
    // Compared at equal parameters, an upper bound of the geometric deviation.
    const random = rng(7);
    let converted = 0;
    for (let i = 0; i < 300; i++) {
      const qx = random() * 100;
      const qy = random() * 100;
      const ex = random() * 100;
      const ey = random() * 100;
      const jitter = (): number => (random() - 0.5) * 0.04;
      const c1x = (2 * qx) / 3 + jitter();
      const c1y = (2 * qy) / 3 + jitter();
      const c2x = ex + (2 * (qx - ex)) / 3 + jitter();
      const c2y = ey + (2 * (qy - ey)) / 3 + jitter();
      const out = toAbsoluteSegments(parsePathData(opt(`M0 0C${c1x} ${c1y} ${c2x} ${c2y} ${ex} ${ey}`, {
        precision: 8,
        curveTolerance: 0.01,
        makeArcs: false
      })));
      const quad = out[1];
      if (quad?.type !== 'Q') continue;
      converted++;
      let max = 0;
      for (let k = 0; k <= 1000; k++) {
        const t = k / 1000;
        const u = 1 - t;
        const cx = 3 * u * u * t * c1x + 3 * u * t * t * c2x + t * t * t * ex;
        const cy = 3 * u * u * t * c1y + 3 * u * t * t * c2y + t * t * t * ey;
        const px = 2 * u * t * quad.x1 + t * t * quad.x;
        const py = 2 * u * t * quad.y1 + t * t * quad.y;
        max = Math.max(max, Math.hypot(cx - px, cy - py));
      }
      expect(max).toBeLessThanOrEqual(0.01 + 1e-7);
    }
    expect(converted).toBeGreaterThan(50);
  });
});

describe('polyline simplification', () => {
  type V = [number, number];
  /** Independent reference: distance from a point to a polyline. */
  const toPolyline = (q: V, poly: V[]): number => {
    let best = Infinity;
    for (let i = 1; i < poly.length; i++) {
      const [ax, ay] = poly[i - 1]!;
      const [bx, by] = poly[i]!;
      const dx = bx - ax;
      const dy = by - ay;
      const l2 = dx * dx + dy * dy;
      const t = l2 ? Math.max(0, Math.min(1, ((q[0] - ax) * dx + (q[1] - ay) * dy) / l2)) : 0;
      best = Math.min(best, Math.hypot(q[0] - ax - t * dx, q[1] - ay - t * dy));
    }
    return best;
  };
  /** Vertices of the output (lines only), absolute. */
  const vertices = (d: string): V[] =>
    toAbsoluteSegments(parsePathData(d), { expandShorthand: true })
      .map((s) => [(s as { x: number }).x, (s as { y: number }).y]);
  const polyline = (pts: V[]): string => pts.map((p, i) => `${i ? 'L' : 'M'}${p[0]} ${p[1]}`).join('');
  /** Hausdorff distance between input and output vertex polylines (vertices against the other polyline). */
  const worst = (pts: V[], out: string): number => {
    const res = vertices(out);
    if (res.length === 1) res.push(res[0]!);
    let w = 0;
    for (const p of pts) w = Math.max(w, toPolyline(p, res));
    for (const p of res) w = Math.max(w, toPolyline(p, pts));
    return w;
  };

  it('stays within the stated bound on slowly curving polylines (no greedy drift)', () => {
    for (const R of [1e3, 1e5]) {
      for (const precision of [1, 2, 3]) {
        const pts: V[] = [];
        for (let i = 0; i <= 2000; i++) {
          const a = -0.01 + (0.02 * i) / 2000;
          pts.push([Number((R * Math.sin(a)).toFixed(3)), Number((R * Math.cos(a) - R).toFixed(3))]);
        }

        const out = opt(polyline(pts), { precision });
        expect(worst(pts, out), `R=${R} precision=${precision}`).toBeLessThanOrEqual(3 * 10 ** -precision);
      }
    }
  });

  it('keeps noise above the tolerance and removes noise below it', () => {
    const random = rng(11);

    for (const noise of [2e-4, 5e-3]) {
      const pts: V[] = Array.from({ length: 400 }, (_, i) => [
        i / 10,
        Number(((random() - 0.5) * 2 * noise).toFixed(6))
      ]);
      const out = opt(polyline(pts), { precision: 3 });

      expect(worst(pts, out)).toBeLessThanOrEqual(3e-3);
      if (noise < 1e-3) expect(out).toBe('m0 0h39.9');
      else expect(vertices(out).length).toBeGreaterThan(100);
    }
  });

  it('keeps spikes, backtracking vertices and corners', () => {
    expect(opt('M0 0L10 0L15 0L12 0L20 0', { precision: 3 })).toBe('m0 0h15-3 8');
    expect(opt('M0 0L10 0L10 .0001L10 0L20 0', { precision: 3 })).toBe('m0 0h20');
    expect(opt('M0 0L10 0L11 0', { precision: 3 })).toBe('m0 0h11');
    expect(opt('M0 0L10 0L9 0', { precision: 3 })).toBe('m0 0h10-1');
    expect(opt('M0 0L10 0L10 10L0 10Z', { precision: 3 })).toBe('m0 0h10v10H0z');
    expect(opt('M0 0L5 0L10 0Z', { precision: 3 })).toBe('m0 0h10z');
  });

  it('removes only exactly collinear, monotone vertices in strict mode', () => {
    expect(opt('M0 0L1 1L2 2L3 3', { strict: true })).toBe('m0 0 3 3');
    expect(opt('M0 0L1 1L2 2.000001L3 3', { strict: true })).toBe('m0 0 1 1 1 1.000001L3 3');
    expect(opt('M0 0L2 0L1 0L3 0', { strict: true })).toBe('m0 0h2-1 2');
  });

  it('simplifies 100k-vertex polylines fast', () => {
    const random = rng(12);
    let x = 0;
    let y = 0;
    const pts: V[] = [];
    for (let i = 0; i < 1e5; i++) {
      x += random() - 0.5;
      y += random() - 0.5;
      pts.push([Number(x.toFixed(2)), Number(y.toFixed(2))]);
    }
    const d = polyline(pts);

    const start = performance.now();
    const out = opt(d, { precision: 2 });

    expect(performance.now() - start).toBeLessThan(1000);
    expect(out.length).toBeLessThan(d.length);
  });
});

describe('precision: auto', () => {
  const icon = 'M 12.000 2.000 C 6.477 2.000 2.000 6.477 2.000 12.000 '
    + 'C 2.000 17.523 6.477 22.000 12.000 22.000 '
    + 'C 17.523 22.000 22.000 17.523 22.000 12.000 '
    + 'C 22.000 6.477 17.523 2.000 12.000 2.000 Z '
    + 'M 11.000 7.000 h 2 v 6 h -2 z';

  it('keeps 24-unit icons as with 3 decimals and scales the digits with the drawing', () => {
    expect(opt(icon)).toBe(opt(icon, { precision: 3 }));
    expect(new SVGD(icon).toString()).toBe(new SVGD(icon).toString({ precision: 3 }));
    expect(autoPrecision(parsePathData(icon))).toBe(3);
    expect(autoPrecision(parsePathData('M0 0H.2V.2'))).toBe(5);
    expect(autoPrecision(parsePathData('M0 0H1e5V1e5'))).toBe(0);
    expect(autoPrecision(parsePathData('M3 3'))).toBe(3);
  });

  it('bounds the error relative to the drawing size', () => {
    const arc = 'M2 12A9.87654321 7.654321 0 0 1 11.87654321 4.345679';
    const radius = (d: string): number => (parsePathData(d)[1] as { rx: number }).rx;
    const original = new SVGD(arc);
    const relative = (factor: number, options = {}): number => {
      const scaled = new SVGD(arc).scale(factor);
      return Math.abs(
        radius(scaled.toString(options)) / (radius(original.toString({ strict: true })) * factor) - 1
      );
    };

    const reference = relative(1);
    expect(reference).toBeLessThan(1e-4);
    expect(relative(0.01)).toBeLessThan(1e-4);
    expect(relative(1000)).toBeLessThan(1e-4);
    // A fixed number of decimals cannot do that.
    expect(relative(0.01, { precision: 3 })).toBeGreaterThan(1e-3);
    expect(deviation(
      new SVGD(arc).scale(0.01).toString({ strict: true }),
      new SVGD(arc).scale(0.01).toString()
    )).toBeLessThan(3e-5);
  });
});

describe('sanitizePathSegments', () => {
  it('removes only geometry collapsed within the requested tolerance', () => {
    const path = parsePathData('M0 0L.0005 0L1 0C1 0 1 0 1 0C2 2 0 2 1 0');

    expect(sanitizePathSegments(path, 0).map((s) => s.type)).toEqual(['M', 'L', 'L', 'C']);
    expect(sanitizePathSegments(path, 0.001).map((s) => s.type)).toEqual(['M', 'L', 'C']);
    expect(() => sanitizePathSegments(path, -1))
      .toThrow('Sanitize epsilon must be a finite non-negative number');
    expect(sanitizePathSegments(parsePathData('M0 0Q10 10 20 0T20 0'), 0).map((s) => s.type))
      .toEqual(['M', 'Q', 'Q']);
  });
});
