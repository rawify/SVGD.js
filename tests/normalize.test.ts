import { describe, expect, it } from 'vitest';
import { normalizeLineCommands, normalizeToCubic, parsePathData } from '../src/index.js';

describe('normalizeToCubic', () => {
  it('converts lines and quadratic segments to cubic segments', () => {
    const parsed = parsePathData('M0 0 L10 0 Q20 10 30 0 Z');
    const cubic = normalizeToCubic(parsed);

    expect(cubic[0]).toEqual({ type: 'M', relative: false, x: 0, y: 0 });
    expect(cubic.map((s) => s.type)).toEqual(['M', 'C', 'C', 'C', 'Z']);
  });

  it('converts arc to one or more cubic segments', () => {
    const parsed = parsePathData('M10 0 A10 10 0 0 1 0 10');
    const cubic = normalizeToCubic(parsed);

    const onlyC = cubic.filter((s) => s.type === 'C');
    expect(onlyC.length).toBeGreaterThan(0);

    const end = onlyC.at(-1);
    expect(end?.x).toBeCloseTo(0, 8);
    expect(end?.y).toBeCloseTo(10, 8);
  });
});

describe('normalizeLineCommands', () => {
  it('normalizes H, V, Z and zero-radius arcs across subpaths', () => {
    const segments = normalizeLineCommands(parsePathData(
      'm10 10h5v5z m20 20a0 5 0 0 1 5 5z'
    ));

    expect(segments).toEqual([
      { type: 'M', relative: false, x: 10, y: 10 },
      { type: 'L', relative: false, x: 15, y: 10 },
      { type: 'L', relative: false, x: 15, y: 15 },
      { type: 'L', relative: false, x: 10, y: 10 },
      { type: 'M', relative: false, x: 30, y: 30 },
      { type: 'L', relative: false, x: 35, y: 35 },
      { type: 'L', relative: false, x: 30, y: 30 }
    ]);
  });

  it('allows each normalization independently', () => {
    const segments = normalizeLineCommands(parsePathData('M0 0H10V20Z'), {
      vertical: false,
      close: false,
      zeroRadiusArcs: false
    });

    expect(segments.map((segment) => segment.type)).toEqual(['M', 'L', 'V', 'Z']);
  });
});
