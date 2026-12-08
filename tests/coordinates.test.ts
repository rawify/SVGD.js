import { describe, expect, it } from 'vitest';
import {
  SVGD,
  normalizeCoordinateSegments,
  normalizePathCoordinates
} from '../src/index.js';

describe('coordinate normalization', () => {
  it('accepts string, tuple, bounds-object and viewBox-style bounds', () => {
    const path = 'M0 0H10V10Z';
    const expected = 'M0 0 L1 0 L1 1 Z';

    expect(normalizePathCoordinates(path, { bounds: '0,0,10,10' })).toBe(expected);
    expect(normalizePathCoordinates(path, { bounds: [0, 0, 10, 10] })).toBe(expected);
    expect(normalizePathCoordinates(path, {
      bounds: { minX: 0, minY: 0, maxX: 10, maxY: 10, width: 10, height: 10 }
    })).toBe(expected);
    expect(normalizePathCoordinates(path, {
      bounds: { x: 0, y: 0, width: 10, height: 10 }
    })).toBe(expected);
  });

  it('normalizes into an arbitrary target interval', () => {
    expect(normalizePathCoordinates('M0.5 0.5L196.5 0.5', {
      bounds: [0, 0, 197, 1], min: 1, max: 2, precision: 4
    })).toBe('M1.0025 1.5 L1.9975 1.5');
  });

  it('infers exact bounds from curves when omitted', () => {
    const segments = normalizeCoordinateSegments('M20 10C0 40 80 100 100 40');
    const points = segments.filter((segment) => segment.type !== 'Z');
    const coordinates = points.flatMap((segment) => {
      if (segment.type === 'M' || segment.type === 'L') {
        return [segment.x, segment.y];
      }
      if (segment.type === 'C') {
        return [segment.x1, segment.y1, segment.x2, segment.y2, segment.x, segment.y];
      }
      return [];
    });

    expect(coordinates.every(Number.isFinite)).toBe(true);

    const bounds = new SVGD('M20 10C0 40 80 100 100 40').normalizeCoordinates().bbox(false);

    expect(bounds.minX).toBeCloseTo(0, 12);
    expect(bounds.minY).toBeCloseTo(0, 12);
    expect(bounds.maxX).toBeCloseTo(1, 12);
    expect(bounds.maxY).toBeCloseTo(1, 12);
  });

  it('preserves valid ellipse geometry under non-uniform normalization', () => {
    const segments = normalizeCoordinateSegments('M10 10A15 15 0 1 0 25 5Z');
    const arc = segments.find((segment) => segment.type === 'A');

    expect(arc?.type).toBe('A');
    if (arc?.type === 'A') {
      expect(arc.rx).toBeGreaterThan(0);
      expect(arc.ry).toBeGreaterThan(0);
      expect(Number.isFinite(arc.xAxisRotation)).toBe(true);
    }
  });

  it('returns rounded structured commands on request', () => {
    expect(normalizePathCoordinates('M0 0C10 20 15 30 20 40', {
      bounds: [0, 0, 40, 40], precision: 3, asList: true
    })).toEqual([
      ['M', 0, 0],
      ['C', 0.25, 0.5, 0.375, 0.75, 0.5, 1]
    ]);
  });

  it('maps degenerate source axes deterministically to min', () => {
    expect(normalizePathCoordinates('M175 200V300', { min: 0, max: 1 })).toBe(
      'M0 0 L0 1'
    );
  });

  it('rejects malformed bounds', () => {
    expect(() => normalizePathCoordinates('M0 0', { bounds: '0 0 10' })).toThrow(
      'bounds must contain four finite numbers'
    );
    expect(() => normalizePathCoordinates('M0 0', { bounds: [10, 0, 0, 10] })).toThrow(
      'bounds maxima must not be smaller than minima'
    );
  });
});
