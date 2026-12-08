import { describe, expect, it } from 'vitest';
import {
  SVGD,
  detectPathShape,
  roundedPolylineToPathSegments,
  shapeToPathSegments
} from '../src/index.js';

describe('shape conversion', () => {
  it('converts rect and circle into path segments', () => {
    const rect = shapeToPathSegments({ type: 'rect', x: 0, y: 0, width: 20, height: 10, rx: 2 });
    const circle = shapeToPathSegments({ type: 'circle', cx: 10, cy: 10, r: 4 });

    expect(rect.at(0)?.type).toBe('M');
    expect(rect.some((s) => s.type === 'A')).toBe(true);
    expect(circle.some((s) => s.type === 'A')).toBe(true);
  });

  it('creates path string directly from shape', () => {
    const d = SVGD.fromShape({ type: 'line', x1: 1, y1: 2, x2: 3, y2: 4 }).toPathData();

    expect(d).toBe('M1 2 L3 4');
  });

  it('creates fluent paths from static primitive factories', () => {
    const rect = SVGD.Rect(0, 0, 20, 10).matrix([1, 0, 0, 1, 5, 7]);

    expect(rect.toString()).toBe('m5 7h20v10H5z');

    const circle = SVGD.Circle(10, 10, 4).getSegments();

    expect(circle.filter((segment) => segment.type === 'A')).toHaveLength(2);

    expect(SVGD.Ellipse(10, 20, 5, 3).bbox()).toMatchObject({
      minX: 5,
      minY: 17,
      maxX: 15,
      maxY: 23
    });
    expect(SVGD.Line(1, 2, 3, 4).getSegments()).toHaveLength(2);
    expect(SVGD.Polyline([[0, 0], [5, 5], [10, 0]]).getSegments()).toHaveLength(3);
    expect(SVGD.Polygon([[0, 0], [5, 5], [10, 0]]).getSegments().at(-1)).toEqual({ type: 'Z' });
  });

  it('rounds polyline corners with exact circular arcs', () => {
    const segments = SVGD.Polyline([[0, 0], [10, 0], [10, 10]], 2).getSegments();

    expect(segments).toHaveLength(4);
    expect(segments[0]).toEqual({ type: 'M', relative: false, x: 0, y: 0 });
    expect(segments[1]).toEqual({ type: 'L', relative: false, x: 8, y: 0 });
    expect(segments[2]).toMatchObject({
      type: 'A', relative: false, rx: 2, ry: 2, xAxisRotation: 0,
      largeArc: 0, sweep: 1, x: 10
    });
    expect(segments[2]?.type === 'A' ? segments[2].y : 0).toBeCloseTo(2, 12);
    expect(segments[3]).toEqual({ type: 'L', relative: false, x: 10, y: 10 });
  });

  it('clamps oversized radii and rounds every polygon corner', () => {
    const open = roundedPolylineToPathSegments([[0, 0], [10, 0], [10, 10]], 100);
    const rounded = open.find((segment) => segment.type === 'A');

    expect(rounded?.type === 'A' ? rounded.rx : 0).toBeCloseTo(5, 12);
    expect(rounded?.type === 'A' ? rounded.ry : 0).toBeCloseTo(5, 12);

    const polygon = SVGD.Polygon([[0, 0], [10, 0], [10, 10], [0, 10]], 2).getSegments();

    expect(polygon.filter((segment) => segment.type === 'A')).toHaveLength(4);
    expect(polygon.at(-1)).toEqual({ type: 'Z' });
    expect(() => SVGD.Polyline([[0, 0], [1, 1]], -1)).toThrow(RangeError);
  });

  it('detects line, polyline, polygon, and rect path geometry', () => {
    expect(detectPathShape('M1 2h3')).toEqual({
      type: 'line', x1: 1, y1: 2, x2: 4, y2: 2
    });
    expect(detectPathShape('m0 0 5 2 3-1')).toEqual({
      type: 'polyline', points: [[0, 0], [5, 2], [8, 1]]
    });
    expect(detectPathShape('M0 0L8 1 5 7Z')).toEqual({
      type: 'polygon', points: [[0, 0], [8, 1], [5, 7]]
    });
    expect(detectPathShape('m10 20h30v15h-30z')).toEqual({
      type: 'rect', x: 10, y: 20, width: 30, height: 15
    });
  });

  it('detects circles, ellipses, and rounded rectangles', () => {
    expect(detectPathShape(SVGD.Circle(10, 20, 5).toString())).toEqual({
      type: 'circle', cx: 10, cy: 20, r: 5
    });
    expect(detectPathShape(SVGD.Ellipse(10, 20, 8, 5).toString())).toEqual({
      type: 'ellipse', cx: 10, cy: 20, rx: 8, ry: 5
    });
    expect(detectPathShape(SVGD.Rect(10, 20, 30, 15, 4, 2).toString())).toEqual({
      type: 'rect', x: 10, y: 20, width: 30, height: 15, rx: 4, ry: 2
    });
  });

  it('exposes shape detection on SVGD and rejects non-standard paths', () => {
    expect(new SVGD('M0 0L5 0').translate(10, 20).toShape()).toEqual({
      type: 'line', x1: 10, y1: 20, x2: 15, y2: 20
    });
    expect(new SVGD('M0 0H10V10H0Z').toShape()).toEqual({
      type: 'rect', x: 0, y: 0, width: 10, height: 10
    });
    expect(detectPathShape('M0 0C1 2 3 4 5 6')).toBeNull();
    expect(detectPathShape('M0 0L1 1M2 2L3 3')).toBeNull();
  });
});
