import { describe, expect, it } from 'vitest';
import { parsePathData } from '../src/parse.js';
import { applyMatrixToSegments, calculateBounds, toAbsoluteSegments } from '../src/transform.js';

describe('transform helpers', () => {
  it('converts relative commands to absolute coordinates', () => {
    const abs = toAbsoluteSegments([
      { type: 'M', relative: false, x: 10, y: 10 },
      { type: 'L', relative: true, x: 5, y: 7 },
      { type: 'H', relative: true, x: 10 },
      { type: 'V', relative: true, y: -2 }
    ], { expandShorthand: true });

    expect(abs).toEqual([
      { type: 'M', relative: false, x: 10, y: 10 },
      { type: 'L', relative: false, x: 15, y: 17 },
      { type: 'L', relative: false, x: 25, y: 17 },
      { type: 'L', relative: false, x: 25, y: 15 }
    ]);
  });

  it('applies affine matrix to point-based commands', () => {
    const transformed = applyMatrixToSegments(
      [
        { type: 'M', relative: false, x: 1, y: 2 },
        { type: 'L', relative: false, x: 3, y: 4 }
      ],
      [1, 0, 0, 1, 5, -1]
    );

    expect(transformed).toEqual([
      { type: 'M', relative: false, x: 6, y: 1 },
      { type: 'L', relative: false, x: 8, y: 3 }
    ]);
  });
});

describe('affine arc transformations', () => {
  it('rotates ellipse axes and endpoints without converting arcs', () => {
    const angle = Math.PI / 6;
    const transformed = applyMatrixToSegments(
      parsePathData('M0 0 A100 50 0 0 1 100 50'),
      [Math.cos(angle), Math.sin(angle), -Math.sin(angle), Math.cos(angle), 0, 0]
    );
    const arc = transformed[1];

    expect(arc).toMatchObject({ type: 'A', sweep: 1 });
    if (arc?.type === 'A') {
      expect(arc.rx).toBeCloseTo(100, 10);
      expect(arc.ry).toBeCloseTo(50, 10);
      expect(arc.xAxisRotation).toBeCloseTo(30, 10);
      expect(arc.x).toBeCloseTo(61.6025403784, 10);
      expect(arc.y).toBeCloseTo(93.3012701892, 10);
    }
  });

  it('derives new ellipse axes under skew', () => {
    const transformed = applyMatrixToSegments(
      parsePathData('M0 0 A50 100 0 0 1 50 100'),
      [1, 0, -1, 1, 0, 0]
    );
    const arc = transformed[1];

    expect(arc?.type).toBe('A');
    if (arc?.type === 'A') {
      expect(arc.rx).toBeCloseTo(146.04, 2);
      expect(arc.ry).toBeCloseTo(34.24, 2);
      expect(arc.xAxisRotation).toBeCloseTo(-41.44, 2);
      expect(arc.x).toBeCloseTo(-50, 10);
      expect(arc.y).toBeCloseTo(100, 10);
    }
  });

  it('flips sweep for reflections and degrades singular arcs to lines', () => {
    const reflected = applyMatrixToSegments(
      parsePathData('M0 0 A50 100 -30 1 1 80 80'),
      [-1, 0, 0, 1, 0, 0]
    );

    expect(reflected[1]).toMatchObject({
      type: 'A', largeArc: 1, sweep: 0, x: -80, y: 80
    });

    const singular = applyMatrixToSegments(
      parsePathData('M0 0 A80 80 0 0 1 50 100'),
      [0.8, 2, 0.5, 1.25, 0, 0]
    );

    expect(singular[1]).toMatchObject({ type: 'L', x: 90, y: 225 });
  });
});

describe('analytic path bounds', () => {
  it('finds cubic extrema without sampling error', () => {
    const bounds = calculateBounds(parsePathData('M20 10 C0 40 80 100 100 40'));

    expect(bounds.minX).toBeCloseTo(16.8170027278, 9);
    expect(bounds.minY).toBeCloseTo(10, 9);
    expect(bounds.maxX).toBeCloseTo(100, 9);
    expect(bounds.maxY).toBeCloseTo(65.6726522961, 9);
  });

  it('keeps extrema stable for nearly quadratic cubic curves', () => {
    const bounds = calculateBounds(parsePathData(
      'M0 0C0.6666666666666666 0.6666666666666666 0.6666666666676666 0.6666666666676666 0 0'
    ));
    expect(bounds.maxX).toBeCloseTo(0.500000000000375, 12);
    expect(bounds.maxY).toBeCloseTo(0.500000000000375, 12);
  });

  it('includes extrema inside rotated elliptical arcs', () => {
    const bounds = calculateBounds(parsePathData('M80 80 A45 60 20 1 0 125 125'));

    expect(bounds.minX).toBeCloseTo(31.0257891105, 8);
    expect(bounds.minY).toBeCloseTo(80, 8);
    expect(bounds.maxX).toBeCloseTo(125.030895377, 8);
    expect(bounds.maxY).toBeCloseTo(196.28938858, 8);
  });

  it('reflects T after a non-quadratic segment onto the current point', () => {
    const abs = toAbsoluteSegments(parsePathData('M10 10 L20 10 T30 30'), { expandShorthand: true });

    expect(abs[2]).toEqual({ type: 'Q', relative: false, x1: 20, y1: 10, x: 30, y: 30 });
    expect(calculateBounds(parsePathData('M10 10 L20 10 T30 30')))
      .toMatchObject({ minX: 10, minY: 10, maxX: 30, maxY: 30 });
  });

  it('solves quadratic extrema directly (near-degenerate cubic form)', () => {
    expect(calculateBounds(parsePathData('M7901.85 360.96Q3963.755 9746.687 3899.985 304.457')).maxY)
      .toBeCloseTo(5039.740141597, 6);
  });
});
