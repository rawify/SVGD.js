import { describe, expect, it } from 'vitest';
import {
  applyMatrixToSegments,
  closestPointOnPath,
  curvatureAtParameter,
  getPointAtLength,
  getPropertiesAtLength,
  getSegmentOfPoint,
  getTotalLength,
  isPathContainedInPath,
  isPointInPath,
  isPointInStroke,
  normalAtParameter,
  parameterAtLength,
  parsePathData,
  pathArea,
  pathIntersections,
  pointAtParameter,
  SVGD,
  tangentAtParameter
} from '../src/index.js';

const p = parsePathData;

describe('length and points along the path', () => {
  it('measures lines exactly and curves accurately', () => {
    expect(getTotalLength(p('M0 0 L100 0'))).toBe(100);
    expect(getTotalLength(p('M0 0 A10 10 0 0 1 10 10'))).toBeCloseTo((Math.PI * 10) / 2, 4);
    expect(getTotalLength(p('M10 0A10 10 0 1 1 -10 0A10 10 0 1 1 10 0'))).toBeCloseTo(Math.PI * 20, 3);
  });

  it('finds points, tangents and source segments by length', () => {
    const path = p('M0 0 L100 0 L100 100');

    expect(getPointAtLength(path, 50)).toEqual({ x: 50, y: 0 });
    expect(getPropertiesAtLength(path, 150)).toMatchObject({
      length: 150,
      point: { x: 100, y: 50 },
      tangent: { x: 0, y: 1 },
      segmentIndex: 2
    });
    expect(getPropertiesAtLength(path, 999).point).toEqual({ x: 100, y: 100 });

    const arc = p('M0 0 A10 10 0 0 1 10 10');
    const mid = getPointAtLength(arc, (Math.PI * 10) / 4);

    expect(mid.x).toBeCloseTo(10 * Math.SQRT1_2, 4);
    expect(mid.y).toBeCloseTo(10 - 10 * Math.SQRT1_2, 4);
  });

  it('reports the start point for paths without drawing segments', () => {
    expect(getPropertiesAtLength(p('M3 4'), 10)).toMatchObject({ point: { x: 3, y: 4 }, segmentIndex: -1 });
  });
});

describe('uniform parameter T', () => {
  it('maps T across pieces and back from length', () => {
    const path = p('M0 0 L10 0 L10 10');

    expect(pointAtParameter(path, 0.75)).toEqual({ x: 10, y: 5 });
    expect(parameterAtLength(path, 15)).toBeCloseTo(0.75, 9);
  });

  it('computes tangent, normal and signed curvature', () => {
    const line = p('M0 0 L10 0');

    expect(tangentAtParameter(line, 0.5)).toEqual({ x: 1, y: 0 });
    expect(normalAtParameter(line, 0.5)).toEqual({ x: -0, y: 1 });
    expect(curvatureAtParameter(line, 0.5)).toBe(0);
    expect(Math.abs(curvatureAtParameter(p('M10 0A10 10 0 0 1 -10 0'), 0.5))).toBeCloseTo(0.1, 3);
  });
});

describe('proximity', () => {
  it('finds the closest point exactly on lines and curves', () => {
    const closest = closestPointOnPath(p('M0 0 L10 0'), { x: 4, y: 3 });

    expect(closest.point.x).toBeCloseTo(4, 12);
    expect(closest.distance).toBeCloseTo(3, 12);

    const circle = closestPointOnPath(p('M10 0A10 10 0 1 1 -10 0A10 10 0 1 1 10 0'), { x: 3, y: 4 });

    expect(circle.distance).toBeCloseTo(5, 12);
  });

  it('finds the global minimum next to a sharp turn', () => {
    // The curve folds back near (11, 55); a sampled search stopped in the wrong branch at 0.103.
    const curve = 'M0 0C9.924148817301417 50.05228792958893 11.956892787972466 61.42120670305875 6.077752029523253 34.053863026201725';
    const t = 0.5855;
    const u = 1 - t;
    const target = {
      x: 3 * u * u * t * 9.924148817301417 + 3 * u * t * t * 11.956892787972466 + t * t * t * 6.077752029523253,
      y: 3 * u * u * t * 50.05228792958893 + 3 * u * t * t * 61.42120670305875 + t * t * t * 34.053863026201725
    };
    expect(closestPointOnPath(p(curve), target).distance).toBeLessThan(1e-9);
  });

  it('matches a dense brute force on random curves and eccentric arcs', () => {
    let seed = 3;
    const random = (): number => {
      seed = (seed * 1664525 + 1013904223) % 4294967296;
      return seed / 4294967296;
    };
    const n = (): string => (random() * 100 - 50).toFixed(3);
    for (let i = 0; i < 60; i++) {
      const d = i % 2
        ? `M${n()} ${n()}C${n()} ${n()} ${n()} ${n()} ${n()} ${n()}`
        : `M${n()} ${n()}A${(random() * 80 + 1).toFixed(2)} ${(random() * 3 + 0.2).toFixed(2)} ${n()} 1 1 ${n()} ${n()}`;
      const path = p(d);
      const points = Array.from({ length: 20001 }, (_, k) => pointAtParameter(path, k / 20000));
      // The brute force is only as fine as half its largest gap.
      let gap = 0;
      for (let k = 1; k < points.length; k++) {
        gap = Math.max(gap, Math.hypot(points[k]!.x - points[k - 1]!.x, points[k]!.y - points[k - 1]!.y));
      }
      for (let j = 0; j < 5; j++) {
        const target = { x: Number(n()), y: Number(n()) };
        let brute = Infinity;
        for (const q of points) brute = Math.min(brute, Math.hypot(q.x - target.x, q.y - target.y));
        const exact = closestPointOnPath(path, target).distance;
        expect(exact).toBeLessThanOrEqual(brute + 1e-9);
        expect(brute - exact).toBeLessThanOrEqual(gap / 2 + 1e-9);
      }
    }
  });

  it('hit-tests segments and strokes', () => {
    const path = p('M0 0 L100 0 L100 100');

    expect(getSegmentOfPoint(path, { x: 100, y: 40 }, 4)).toBe(2);
    expect(getSegmentOfPoint(path, { x: 50, y: 50 }, 4)).toBe(-1);
    expect(isPointInStroke(path, { x: 3, y: 1 }, 4)).toBe(true);
    expect(isPointInStroke(path, { x: 3, y: 3 }, 4)).toBe(false);
  });
});

describe('intersections', () => {
  it('refines crossings to full precision', () => {
    const hits = pathIntersections(p('M0 0 L10 10'), p('M0 10 L10 0'));

    expect(hits).toHaveLength(1);
    expect(hits[0]!.point.x).toBeCloseTo(5, 12);

    const curve = pathIntersections(p('M0 0C0 10 10 10 10 0'), p('M0 5H10'));

    expect(curve).toHaveLength(2);
    for (const hit of curve) {
      expect(hit.point.y).toBeCloseTo(5, 10);
    }
  });
});

describe('area and containment', () => {
  it('computes exact signed areas', () => {
    expect(pathArea(p('M0 0 L10 0 L10 10 L0 10 Z'))).toBe(100);
    expect(pathArea(p('M0 0 L0 10 L10 10 L10 0 Z'))).toBe(-100);
    expect(pathArea(p('M0 0 L10 0 L10 10 L0 10'))).toBe(100);
    expect(Math.abs(pathArea(p('M10 0A10 10 0 1 1 -10 0A10 10 0 1 1 10 0Z')))).toBeCloseTo(Math.PI * 100, 2);
    expect(pathArea(p('M0 0C0 10 10 10 10 0Z'))).toBeCloseTo(-60, 12);
  });

  it('tests points with the nonzero and evenodd fill rules', () => {
    const square = p('M0 0 L10 0 L10 10 L0 10 Z');

    expect(isPointInPath(square, { x: 5, y: 5 })).toBe(true);
    expect(isPointInPath(square, { x: 15, y: 5 })).toBe(false);
    expect(isPointInPath(square, { x: 5, y: 0 })).toBe(true);

    const twice = p('M0 0H10V10H0ZM2 2H8V8H2Z');

    expect(isPointInPath(twice, { x: 5, y: 5 })).toBe(true);
    expect(isPointInPath(twice, { x: 5, y: 5 }, { fillRule: 'evenodd' })).toBe(false);
    expect(isPointInPath(p('M10 0A10 10 0 1 1 -10 0A10 10 0 1 1 10 0'), { x: 0, y: 9.9 })).toBe(true);
  });

  it('checks whether one path lies inside another', () => {
    const outer = p('M0 0 L10 0 L10 10 L0 10 Z');

    expect(isPathContainedInPath(p('M2 2 L4 2 L4 4 L2 4 Z'), outer)).toBe(true);
    expect(isPathContainedInPath(p('M20 20 L22 20'), outer)).toBe(false);
    expect(isPathContainedInPath(p('M5 5 L15 5'), outer)).toBe(false);
  });
});

describe('SVGD geometry methods', () => {
  it('read the transformed geometry', () => {
    // CSS order: rotate first, then translate
    const path = new SVGD('M0 0 L10 0').translate(2, 3).rotate(90);

    expect(path.pointAt(0)).toEqual({ x: 2, y: 3 });
    expect(path.pointAt(1).x).toBeCloseTo(2, 12);
    expect(path.pointAt(1).y).toBeCloseTo(13, 12);
    expect(path.getTotalLength()).toBeCloseTo(10, 12);
    expect(path.parameterAtLength(5)).toBeCloseTo(0.5, 9);
    expect(path.closestPoint({ x: 0, y: 0 }).distance).toBeCloseTo(Math.hypot(3, 2), 9);
    expect(new SVGD('M0 0H10V10H0Z').scale(2).area()).toBe(400);
    expect(new SVGD('M0 0H10V10H0Z').contains('M1 1H2V2Z')).toBe(true);
    expect(new SVGD('M0 0H10V10H0Z').isPointInFill({ x: 1, y: 1 })).toBe(true);
    expect(new SVGD('M0 0L10 10').intersections('M0 10L10 0')).toHaveLength(1);
  });
});

describe('robustness at cusps, scales and overlaps', () => {
  it('inverts arc length across cusps', () => {
    expect(getPointAtLength(p('M6 2Q5 -1 6 2'), 1.5811388300841898)).toEqual({ x: 5.5, y: 0.5 });

    const back = p('M0 0Q10 0 0 0');
    const L = getTotalLength(back);
    for (const f of [0.49999999, 0.5, 0.50000001, 0.7]) {
      const s = f * L;
      expect(Math.abs(getPointAtLength(back, s).x - (s <= 5 ? s : 10 - s))).toBeLessThan(1e-9 * L);
    }
  });

  it('intersects the same geometry at every scale from 1e-8 to 1e8', () => {
    for (const k of [1e-8, 1e-4, 1, 1e4, 1e8]) {
      const scaled = (d: string): ReturnType<typeof p> => applyMatrixToSegments(p(d), [k, 0, 0, k, 0, 0]);
      const line = scaled('M-20 1L20 1');
      const arc = pathIntersections(line, scaled('M-10 0A10 10 0 1 0 10 0'));
      expect(arc.map((h) => h.point.x / k).sort((a, b) => a - b)).toEqual([
        expect.closeTo(-Math.sqrt(99), 9),
        expect.closeTo(Math.sqrt(99), 9)
      ]);
      expect(pathIntersections(line, scaled('M-10 0C-10 20 10 20 10 0'))).toHaveLength(2);

      const curves = pathIntersections(
        scaled('M0 0C100 300 200 -200 300 100'),
        scaled('M0 100C100 -200 200 300 300 0')
      );
      expect(curves.map((h) => h.point.x / k).sort((a, b) => a - b)).toEqual([
        expect.closeTo(20.096189432334, 8),
        expect.closeTo(150, 8),
        expect.closeTo(279.903810567666, 8)
      ]);
    }
  });

  it('reports overlaps by their end points', () => {
    const ends = (a: string, b: string): number[][] =>
      pathIntersections(p(a), p(b)).map((h) => [h.point.x, h.point.y]).sort((u, v) => u[0]! - v[0]!);

    expect(ends('M0 0L10 10', 'M0 0L10 10')).toEqual([[0, 0], [10, 10]]);
    expect(ends('M0 0L10 0', 'M5 0L15 0')).toEqual([[5, 0], [10, 0]]);
    expect(ends('M0 0C0 10 10 10 10 0', 'M0 0C0 10 10 10 10 0')).toEqual([[0, 0], [10, 0]]);
    expect(ends('M0 0L10 0', 'M10 0L20 0')).toEqual([[10, 0]]);
  });

  it('gives segment parameters for arc intersections', () => {
    const [hit] = pathIntersections(p('M0 -20V20'), p('M-10 0A10 10 0 0 0 10 0'));
    expect(hit!.point.y).toBeCloseTo(10, 12);
    expect(hit!.tB).toBeCloseTo(0.5, 12);
    expect(hit!.tA).toBeCloseTo(0.75, 12);
  });

  it('computes areas of far-away and huge paths without overflow', () => {
    // (1e160 + 1e150 is itself only exact to ~1e-6 of the side length.)
    expect(pathArea(p('M1e160 1e160h1e150v1e150h-1e150z')) / 1e300).toBeCloseTo(1, 4);
    expect(pathArea(p('M0 0A1e120 1e120 0 0 1 2e120 0A1e120 1e120 0 0 1 0 0z')) / (Math.PI * 1e240))
      .toBeCloseTo(1, 12);
    expect(pathArea(p('M0 0h1e-150v1e-150h-1e-150z')) / 1e-300).toBeCloseTo(1, 12);
  });
});

