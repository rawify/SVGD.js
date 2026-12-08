import { describe, expect, it } from 'vitest';
import {
  calculateBounds,
  closestPointOnPath,
  encodePathData,
  getPointAtLength,
  getTotalLength,
  isPointInPath,
  isPointInStroke,
  optimizePathData,
  parsePathData,
  pathArea,
  toAbsoluteSegments
} from '../src/index.js';
import type { PathSegment } from '../src/index.js';
import {
  arcAt,
  arcCenter,
  arcSpeed,
  cubicAt,
  cubicSpeed,
  insidePolygon,
  integrate,
  polygonDistance,
  quadAt,
  quadSpeed,
  rng,
  type Pt
} from './reference.js';

const p = parsePathData;
const SCALES = [1e-6, 1e-3, 1, 1e3, 1e6];

/** Exact extremes of a sampled curve: dense sampling, then golden-section refinement around each extreme. */
function referenceBounds(at: (t: number) => Pt): [number, number, number, number] {
  const n = 512;
  const out: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
  const pick = [(q: Pt) => q.x, (q: Pt) => q.y, (q: Pt) => -q.x, (q: Pt) => -q.y];

  for (let k = 0; k < 4; k++) {
    const f = (t: number): number => pick[k]!(at(t));
    let best = 0;
    for (let i = 1; i <= n; i++) if (f(i / n) < f(best / n)) best = i;
    let lo = Math.max(0, (best - 1) / n);
    let hi = Math.min(1, (best + 1) / n);
    const g = (Math.sqrt(5) - 1) / 2;
    for (let i = 0; i < 80; i++) {
      const a = hi - g * (hi - lo);
      const b = lo + g * (hi - lo);
      if (f(a) <= f(b)) hi = b;
      else lo = a;
    }

    const value = Math.min(f((lo + hi) / 2), f(best / n));
    out[k] = k < 2 ? value : -value;
  }

  return out;
}

function expectBounds(d: string, at: (t: number) => Pt, scale: number): void {
  const b = calculateBounds(p(d));
  const ref = referenceBounds(at);
  const actual = [b.minX, b.minY, b.maxX, b.maxY];

  for (let k = 0; k < 4; k++) {
    expect(Math.abs(actual[k]! - ref[k]!), `${d} [${k}]`).toBeLessThanOrEqual(1e-9 * scale);
  }
}

/** Random value in [-scale, scale] with a few decimals relative to the scale. */
const coordinate = (random: () => number, scale: number): number =>
  Number(((random() * 2 - 1) * scale).toPrecision(7));

describe('bounding boxes against dense sampling', () => {
  it('fixes near-degenerate quadratics (fixtures)', () => {
    const b = calculateBounds(p('M7901.85 360.96Q3963.755 9746.687 3899.985 304.457'));
    expect(b.maxY).toBeCloseTo(5039.7401, 4);

    const q = [0.1, 0.7, 123456.789, 98765.4321, 7.3, 0.2];
    expectBounds('M0.1 0.7Q123456.789 98765.4321 7.3 0.2', (t) => quadAt(q, t), 123456.789);
    // The same quadratic, degree-elevated to a cubic.
    const c = [
      q[0]!,
      q[1]!,
      q[0]! + (2 / 3) * (q[2]! - q[0]!),
      q[1]! + (2 / 3) * (q[3]! - q[1]!),
      q[4]! + (2 / 3) * (q[2]! - q[4]!),
      q[5]! + (2 / 3) * (q[3]! - q[5]!),
      q[4]!,
      q[5]!
    ];
    expectBounds(`M${c[0]} ${c[1]}C${c.slice(2).join(' ')}`, (t) => cubicAt(c, t), 123456.789);
  });

  it('matches quadratics, cubics and arcs at scales 1e-6 to 1e6', () => {
    const random = rng(1);
    for (const scale of SCALES) {
      for (let i = 0; i < 25; i++) {
        const q = Array.from({ length: 6 }, () => coordinate(random, scale));
        expectBounds(`M${q[0]} ${q[1]}Q${q.slice(2).join(' ')}`, (t) => quadAt(q, t), scale);

        const c = Array.from({ length: 8 }, () => coordinate(random, scale));
        expectBounds(`M${c[0]} ${c[1]}C${c.slice(2).join(' ')}`, (t) => cubicAt(c, t), scale);

        const [x1, y1, x2, y2] = Array.from({ length: 4 }, () => coordinate(random, scale));
        const rx = Math.abs(coordinate(random, scale)) + scale / 100;
        const ry = Math.abs(coordinate(random, scale)) + scale / 100;
        const rot = Math.round(random() * 360 - 180);
        const fa = random() < 0.5 ? 0 : 1;
        const fs = random() < 0.5 ? 0 : 1;
        const A = arcCenter(x1!, y1!, rx, ry, rot, fa, fs, x2!, y2!);
        expectBounds(`M${x1} ${y1}A${rx} ${ry} ${rot} ${fa} ${fs} ${x2} ${y2}`, (u) => arcAt(A, u), scale);
      }
    }
  });
});

describe('lengths against high-order Gauss–Legendre', () => {
  it('reaches ~1e-10 relative accuracy at every scale', () => {
    const random = rng(2);
    for (const scale of SCALES) {
      for (let i = 0; i < 15; i++) {
        const q = Array.from({ length: 6 }, () => coordinate(random, scale));
        const lq = getTotalLength(p(`M${q[0]} ${q[1]}Q${q.slice(2).join(' ')}`));
        expect(Math.abs(lq / integrate((t) => quadSpeed(q, t), 0, 1) - 1)).toBeLessThan(1e-10);

        const c = Array.from({ length: 8 }, () => coordinate(random, scale));
        const lc = getTotalLength(p(`M${c[0]} ${c[1]}C${c.slice(2).join(' ')}`));
        expect(Math.abs(lc / integrate((t) => cubicSpeed(c, t), 0, 1) - 1)).toBeLessThan(1e-10);

        const [x1, y1, x2, y2] = Array.from({ length: 4 }, () => coordinate(random, scale));
        const rx = Math.abs(coordinate(random, scale)) + scale / 100;
        const ry = Math.abs(coordinate(random, scale)) + scale / 100;
        const rot = Math.round(random() * 360 - 180);
        const A = arcCenter(x1!, y1!, rx, ry, rot, 1, 0, x2!, y2!);
        const la = getTotalLength(p(`M${x1} ${y1}A${rx} ${ry} ${rot} 1 0 ${x2} ${y2}`));
        expect(
          Math.abs(la / integrate((u) => arcSpeed(A, u), 0, 1) - 1),
          `M${x1} ${y1}A${rx} ${ry} ${rot} 1 0 ${x2} ${y2}`
        ).toBeLessThan(1e-10);
      }
    }
  });
});

describe('exact arcs', () => {
  it('measures circles and ellipses exactly', () => {
    const circle = p('M0 0A100 100 0 0 1 200 0A100 100 0 0 1 0 0Z');

    expect(Math.abs(getTotalLength(circle) / (200 * Math.PI) - 1)).toBeLessThan(1e-12);
    expect(Math.abs(Math.abs(pathArea(circle)) / (1e4 * Math.PI) - 1)).toBeLessThan(1e-10);

    const ellipse = p('M30 40A70 20 25 1 1 30 40.0001Z');
    const { rx, ry } = arcCenter(30, 40, 70, 20, 25, 1, 1, 30, 40.0001);
    const A = arcCenter(30, 40, 70, 20, 25, 1, 1, 30, 40.0001);
    const twice = integrate((u) => {
      const q = arcAt(A, u);
      const th = A.t1 + u * A.dt;
      const dx = A.dt * (-A.rx * Math.sin(th) * A.c - A.ry * Math.cos(th) * A.s);
      const dy = A.dt * (-A.rx * Math.sin(th) * A.s + A.ry * Math.cos(th) * A.c);
      return q.x * dy - q.y * dx;
    }, 0, 1) + (30 * 40 - 30 * 40.0001);

    expect(Math.abs(pathArea(ellipse) / (twice / 2) - 1)).toBeLessThan(1e-10);
    expect(Math.abs(Math.abs(pathArea(ellipse)) / (Math.PI * rx * ry) - 1)).toBeLessThan(1e-5);

    // Point at length on a half circle: the angle is s / r.
    const half = p('M0 0A100 100 0 0 1 200 0');
    for (const s of [50, 157.0796326794897, 300]) {
      const q = getPointAtLength(half, s);
      const angle = Math.PI - s / 100; // from (0, 0) through negative y (sweep 1 in SVG's y-down system)
      expect(Math.hypot(q.x - (100 + 100 * Math.cos(angle)), q.y + 100 * Math.sin(angle))).toBeLessThan(1e-9);
    }
  });

  it('keeps a circle of radius 1e6 exact for proximity and containment', () => {
    const big = p('M0 0A1000000 1000000 0 0 1 2000000 0A1000000 1000000 0 0 1 0 0Z');

    expect(Math.abs(getTotalLength(big) / (2e6 * Math.PI) - 1)).toBeLessThan(1e-12);
    for (let i = 0; i <= 40; i++) {
      const a = Math.PI + (i / 40) * Math.PI * 0.75;
      const on = { x: 1e6 + 1e6 * Math.cos(a), y: 1e6 * Math.sin(a) };
      expect(closestPointOnPath(big, on).distance).toBeLessThan(1e-6);
      expect(isPointInStroke(big, on, 1)).toBe(true);
      expect(isPointInPath(big, { x: 1e6 + (1e6 + 1) * Math.cos(a), y: (1e6 + 1) * Math.sin(a) }))
        .toBe(false);
      expect(isPointInPath(big, { x: 1e6 + (1e6 - 1) * Math.cos(a), y: (1e6 - 1) * Math.sin(a) }))
        .toBe(true);
    }
  });
});

describe('isPointInPath against a dense polygon', () => {
  it('agrees for points at least one unit from the edge at scale 1e4', () => {
    const random = rng(3);
    const scale = 1e4;
    let checked = 0;

    for (let shape = 0; shape < 60; shape++) {
      // A closed path of three random segments (Q, C or A).
      let x = coordinate(random, scale);
      let y = coordinate(random, scale);
      let d = `M${x} ${y}`;
      const poly: Pt[] = [];
      const steps = 3000;
      for (let k = 0; k < 3; k++) {
        const kind = Math.floor(random() * 3);
        const end = [coordinate(random, scale), coordinate(random, scale)] as const;
        let at: (t: number) => Pt;
        if (kind === 0) {
          const q = [x, y, coordinate(random, scale), coordinate(random, scale), end[0], end[1]];
          d += `Q${q.slice(2).join(' ')}`;
          at = (t) => quadAt(q, t);
        } else if (kind === 1) {
          const c = [x, y, ...Array.from({ length: 4 }, () => coordinate(random, scale)), end[0], end[1]];
          d += `C${c.slice(2).join(' ')}`;
          at = (t) => cubicAt(c, t);
        } else {
          const rx = Math.abs(coordinate(random, scale)) + 100;
          const ry = Math.abs(coordinate(random, scale)) + 100;
          const rot = Math.round(random() * 180);
          const fa = random() < 0.5 ? 0 : 1;
          const A = arcCenter(x, y, rx, ry, rot, fa, 1, end[0], end[1]);
          d += `A${rx} ${ry} ${rot} ${fa} 1 ${end[0]} ${end[1]}`;
          at = (u) => arcAt(A, u);
        }
        for (let i = 0; i < steps; i++) poly.push(at(i / steps));
        x = end[0];
        y = end[1];
      }
      d += 'Z';

      const path = p(d);
      for (let j = 0; j < 12; j++) {
        const q = { x: coordinate(random, scale), y: coordinate(random, scale) };
        if (polygonDistance(poly, q) < 1) continue;
        checked++;
        expect(isPointInPath(path, q, { fillRule: 'evenodd' }), `${d} at ${q.x},${q.y}`)
          .toBe(insidePolygon(poly, q));
      }
    }

    expect(checked).toBeGreaterThan(500);
  });
});

describe('strict optimization in exact decimals', () => {
  /** Absolute coordinates in integer units of 10^-k, from the parsed segments (exact for k-decimal data). */
  function integerGeometry(segments: PathSegment[], k: number): string[] {
    const f = 10 ** k;
    const out: string[] = [];
    for (const s of toAbsoluteSegments(segments, { expandShorthand: true })) {
      // A subpath without segments draws nothing; the optimizer drops it.
      if (s.type === 'Z' && (out.at(-1)?.startsWith('M') || out.at(-1) === 'Z')) continue;
      if (s.type === 'Z') {
        out.push('Z');
        continue;
      }
      const values = s.type === 'C'
        ? [s.x1, s.y1, s.x2, s.y2, s.x, s.y]
        : s.type === 'Q'
          ? [s.x1, s.y1, s.x, s.y]
          : [(s as { x: number }).x, (s as { y: number }).y];
      out.push(
        `${s.type === 'M' ? 'M' : s.type === 'C' ? 'C' : s.type === 'Q' ? 'Q' : 'L'} `
        + `${values.map((v) => Math.round(v * f)).join(' ')}`
      );
    }

    return out;
  }

  it('writes no floating-point noise and never more than the plain input', () => {
    expect(optimizePathData(p('m0.1 0.2l0.3 0.4l.7.1l.2.2'), { strict: true })).toBe('m.1.2.3.4.7.1.2.2');

    const random = rng(4);

    for (let i = 0; i < 200; i++) {
      const k = 1 + Math.floor(random() * 4);
      const n = (): string => ((Math.floor(random() * 2e4) - 1e4) / 10 ** k).toFixed(k);
      let d = `${random() < 0.5 ? 'm' : 'M'}${n()} ${n()}`;
      for (let j = 0; j < 8; j++) {
        const r = random();
        const letter = (l: string): string => (random() < 0.6 ? l.toLowerCase() : l);
        d += r < 0.3 ? `${letter('L')}${n()} ${n()}`
          : r < 0.45 ? `${letter('H')}${n()}`
          : r < 0.55 ? `${letter('V')}${n()}`
          : r < 0.8 ? `${letter('C')}${n()} ${n()} ${n()} ${n()} ${n()} ${n()}`
          : r < 0.95 ? `${letter('Q')}${n()} ${n()} ${n()} ${n()}`
          : 'z';
      }

      const input = p(d);
      const out = optimizePathData(input, { strict: true, collapseRepeated: false });

      // Every number has at most k decimals.
      for (const token of out.match(/-?\d*\.?\d+(?:e-?\d+)?/g) ?? []) {
        const [mantissa, exponent] = token.split('e');
        const decimals = (mantissa!.split('.')[1]?.length ?? 0) - Number(exponent ?? 0);
        expect(decimals, `${d} -> ${out}`).toBeLessThanOrEqual(k);
      }
      expect(integerGeometry(p(out), k), `${d} -> ${out}`).toEqual(integerGeometry(input, k));
      expect(out.length).toBeLessThanOrEqual(encodePathData(input, null).length);
    }
  });
});
