import { describe, expect, it } from 'vitest';
import { arcsToCubics, flattenPath, parsePathData, SVGD, toAbsoluteSegments } from '../src/index.js';
import type { PathSegment, Point } from '../src/index.js';
import { rng } from './reference.js';

/** Dense points of every drawing segment, computed here from the definitions. */
function sample(d: string): Point[] {
  const pts: Point[] = [];
  let x = 0;
  let y = 0;
  let sx = 0;
  let sy = 0;
  for (const s of toAbsoluteSegments(parsePathData(d), { expandShorthand: true })) {
    if (s.type === 'M') {
      x = sx = s.x;
      y = sy = s.y;
      continue;
    }
    if (s.type === 'Z') {
      pts.push({ x: sx, y: sy });
      x = sx;
      y = sy;
      continue;
    }
    for (let i = 0; i <= 400; i++) {
      const t = i / 400;
      const u = 1 - t;
      if (s.type === 'L') {
        pts.push({ x: u * x + t * s.x, y: u * y + t * s.y });
      } else if (s.type === 'Q') {
        pts.push({ x: u * u * x + 2 * u * t * s.x1 + t * t * s.x, y: u * u * y + 2 * u * t * s.y1 + t * t * s.y });
      } else if (s.type === 'C') {
        pts.push({
          x: u * u * u * x + 3 * u * u * t * s.x1 + 3 * u * t * t * s.x2 + t * t * t * s.x,
          y: u * u * u * y + 3 * u * u * t * s.y1 + 3 * u * t * t * s.y2 + t * t * t * s.y
        });
      }
    }
    // After the expansion every drawing segment here has both coordinates.
    x = (s as { x: number }).x;
    y = (s as { y: number }).y;
  }
  return pts;
}

/** Largest distance from the points to the polyline. */
function distanceToPolyline(points: Point[], polyline: PathSegment[]): number {
  const lines: [Point, Point][] = [];
  let x = 0;
  let y = 0;
  let sx = 0;
  let sy = 0;
  for (const s of polyline) {
    if (s.type === 'M') {
      x = sx = s.x;
      y = sy = s.y;
      continue;
    }
    const end = s.type === 'Z' ? { x: sx, y: sy } : { x: (s as { x: number }).x, y: (s as { y: number }).y };
    lines.push([{ x, y }, end]);
    x = end.x;
    y = end.y;
  }
  let worst = 0;
  for (const p of points) {
    let best = Infinity;
    for (const [a, b] of lines) {
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const l = dx * dx + dy * dy;
      const t = l ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l)) : 0;
      best = Math.min(best, Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy));
    }
    worst = Math.max(worst, best);
  }
  return worst;
}

describe('flattenPath', () => {
  it('keeps lines and returns only M, L and Z', () => {
    expect(flattenPath(parsePathData('M0 0H10V10Z'), 0.1)).toEqual([
      { type: 'M', relative: false, x: 0, y: 0 },
      { type: 'L', relative: false, x: 10, y: 0 },
      { type: 'L', relative: false, x: 10, y: 10 },
      { type: 'Z' }
    ]);
  });

  it('uses the circle sagitta for circular arcs', () => {
    // r(1 - cos(θ/2)) <= 0.01 for r = 10 allows θ = 0.0894…, so a full turn needs 71 chords.
    const out = flattenPath(parsePathData('M0 10A10 10 0 1 1 20 10A10 10 0 1 1 0 10'), 0.01);
    expect(out.filter((s) => s.type === 'L')).toHaveLength(72);
    for (const s of out) {
      if (s.type === 'L') expect(Math.hypot(s.x - 10, s.y - 10)).toBeCloseTo(10, 9);
    }
  });

  it('stays within the tolerance on random curves, cusps and loops', () => {
    const random = rng(11);
    const n = (): string => (random() * 100).toFixed(3);
    const cases = [
      'M0 0C10 10 0 10 10 0',
      'M0 0C100 100 -50 100 50 0',
      'M0 0C0 0 10 10 10 0',
      'M0 0C3 0 7 0 10 0',
      'M0 0C10 0 0 0 10 0',
      'M0 0Q50 100 100 0T200 0'
    ];
    for (let i = 0; i < 40; i++) {
      cases.push(`M${n()} ${n()}C${n()} ${n()} ${n()} ${n()} ${n()} ${n()}Q${n()} ${n()} ${n()} ${n()}`);
    }
    for (const d of cases) {
      for (const tolerance of [0.5, 0.05]) {
        const out = flattenPath(parsePathData(d), tolerance);
        expect(distanceToPolyline(sample(d), out)).toBeLessThanOrEqual(tolerance * (1 + 1e-9));
      }
    }
  });

  it('needs fewer vertices than uniform subdivision where the curvature varies', () => {
    // A parabola with a sharp tip: most vertices belong at the tip.
    const d = 'M0 0Q50 400 100 0';
    const out = flattenPath(parsePathData(d), 0.01);
    // Uniform parameter steps need sqrt(|P0 - 2P1 + P2| / (4·tol)) = sqrt(800 / 0.04), about 142 pieces.
    expect(out.length - 1).toBeLessThan(110);
  });

  it('applies pending transforms first, so the tolerance is in output units', () => {
    const scaled = new SVGD('M0 0A10 10 0 0 1 20 0').scale(3).flatten(0.01).getSegments();
    const direct = flattenPath(parsePathData('M0 0A30 30 0 0 1 60 0'), 0.01);
    expect(scaled).toHaveLength(direct.length);
  });

  it('rejects tolerances that are not finite and positive', () => {
    for (const tolerance of [0, -1, Number.NaN, Infinity]) {
      expect(() => flattenPath(parsePathData('M0 0Q5 5 10 0'), tolerance)).toThrow(RangeError);
    }
  });
});

describe('arcsToCubics with a tolerance', () => {
  /** Largest radial error of the cubics of a circle around (cx, cy). */
  function radialError(segments: PathSegment[], cx: number, cy: number, r: number): number {
    let x = 0;
    let y = 0;
    let worst = 0;
    for (const s of segments) {
      if (s.type === 'C') {
        for (let i = 0; i <= 200; i++) {
          const t = i / 200;
          const u = 1 - t;
          const px = u * u * u * x + 3 * u * u * t * s.x1 + 3 * u * t * t * s.x2 + t * t * t * s.x;
          const py = u * u * u * y + 3 * u * u * t * s.y1 + 3 * u * t * t * s.y2 + t * t * t * s.y;
          worst = Math.max(worst, Math.abs(Math.hypot(px - cx, py - cy) - r));
        }
      }
      if (s.type !== 'Z') {
        x = (s as { x: number }).x;
        y = (s as { y: number }).y;
      }
    }
    return worst;
  }

  const circle = 'M0 100A100 100 0 1 1 200 100A100 100 0 1 1 0 100';

  it('keeps one cubic per quarter turn without a tolerance', () => {
    expect(arcsToCubics(parsePathData(circle)).filter((s) => s.type === 'C')).toHaveLength(4);
  });

  it('uses as few cubics as the tolerance allows and stays within it', () => {
    for (const [tolerance, count] of [[1e-4, 12], [0.01, 6], [0.1, 4], [10, 2]] as const) {
      const out = arcsToCubics(parsePathData(circle), tolerance);
      expect(out.filter((s) => s.type === 'C')).toHaveLength(count);
      expect(radialError(out, 100, 100, 100)).toBeLessThanOrEqual(tolerance);
    }
  });

  it('bounds ellipses by their larger radius', () => {
    const d = 'M0 50A100 50 30 1 1 200 50A100 50 30 1 1 0 50';
    const out = new SVGD(d).unarc(0.01).getSegments();
    const exact = new SVGD(d);
    const approx = new SVGD(out);
    expect(Math.abs(approx.area() - exact.area()) / exact.area()).toBeLessThan(1e-3);
    expect(out.filter((s) => s.type === 'C').length).toBeGreaterThan(4);
  });

  it('rejects invalid tolerances', () => {
    expect(() => arcsToCubics(parsePathData(circle), 0)).toThrow(RangeError);
    expect(() => new SVGD(circle).normalizeToCubic(-1)).toThrow(RangeError);
  });
});
