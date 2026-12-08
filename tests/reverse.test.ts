import { describe, expect, it } from 'vitest';
import {
  encodePathData,
  getTotalLength,
  pathArea,
  reversePath,
  parsePathData,
  toAbsoluteSegments
} from '../src/index.js';

describe('reversePath', () => {
  it('reverses line path and keeps close path semantics', () => {
    const parsed = parsePathData('M0 0 L10 0 L10 10 Z');
    const rev = reversePath(parsed, true, true);

    expect(rev[0]).toEqual({ type: 'M', relative: false, x: 10, y: 10 });
    expect(rev.at(-1)).toEqual({ type: 'Z' });
  });

  it('reverses arc by toggling sweep and swapping endpoints', () => {
    const parsed = parsePathData('M0 0 A10 10 0 0 1 10 0');
    const rev = reversePath(parsed);
    const arc = rev.find((s) => s.type === 'A');

    expect(arc && arc.type === 'A' ? arc.sweep : -1).toBe(0);
    expect(arc && arc.type === 'A' ? arc.x : -1).toBe(0);
    expect(arc && arc.type === 'A' ? arc.y : -1).toBe(0);
  });

  it('reverses C/S and Q/T geometry while reconstructing valid shorthands', () => {
    const source = parsePathData(
      'M0 0C10 0 20 10 30 10S50 20 60 10Q70 0 80 10T100 10A8 5 20 0 1 120 20'
    );
    const reversed = reversePath(source, true, true);

    expect(reversed.map((segment) => segment.type)).toEqual(['M', 'A', 'Q', 'T', 'C', 'S']);
    expect(toAbsoluteSegments(reversePath(reversed, true, false), { expandShorthand: true })).toEqual(
      toAbsoluteSegments(source, { expandShorthand: true })
    );
  });

  it('expands curve and line shorthands without changing geometry when requested', () => {
    const source = parsePathData('M0 0H10V20S30 30 40 20T60 20');
    const reversed = reversePath(source, true, false);

    expect(reversed.map((segment) => segment.type)).toEqual(['M', 'Q', 'C', 'L', 'L']);
    expect(toAbsoluteSegments(reversePath(reversed, true, false), { expandShorthand: true })).toEqual(
      toAbsoluteSegments(source, { expandShorthand: true })
    );
  });

  it('preserves empty closed subpaths and optionally reverses subpath order', () => {
    const source = parsePathData('M1 2ZM10 10L20 20');

    expect(reversePath(source, true, true).slice(0, 2)).toEqual([
      { type: 'M', relative: false, x: 1, y: 2 },
      { type: 'Z' }
    ]);
    expect(reversePath(source, false, true)[0]).toEqual({
      type: 'M', relative: false, x: 20, y: 20
    });
  });

  it('round-trips closed mixed curves without replacing the close edge', () => {
    const source = parsePathData(
      'M0 0C10 0 20 10 30 10S50 20 60 10Q70 0 80 10T100 10A8 5 20 0 1 120 20Z'
    );
    const reversed = reversePath(source, true, true);
    const roundTrip = reversePath(reversed, true, false);

    expect(reversed.at(-1)).toEqual({ type: 'Z' });
    expect(reversed.filter((segment) => segment.type !== 'M' && segment.type !== 'Z')).toHaveLength(5);
    expect(toAbsoluteSegments(roundTrip, { expandShorthand: true })).toEqual(
      toAbsoluteSegments(source, { expandShorthand: true })
    );
  });

  it('round-trips a subpath that continues after z', () => {
    const path = parsePathData('m0 0 l10 0 l0 10 z l-5 -5 l-5 5');
    const reversed = reversePath(path);

    expect(toAbsoluteSegments(reversed, { expandShorthand: true }).filter((s) => s.type === 'M')).toEqual([
      { type: 'M', relative: false, x: 10, y: 10 },
      { type: 'M', relative: false, x: -10, y: 0 }
    ]);
    expect(pathArea(reversed)).toBe(-pathArea(path));
    expect(getTotalLength(reversed)).toBeCloseTo(getTotalLength(path), 12);
    // Reversing twice restores the geometry; the second subpath now starts with an explicit moveto.
    expect(encodePathData(toAbsoluteSegments(reversePath(reversed), { expandShorthand: true })))
      .toBe('M0 0 L10 0 L10 10 Z M0 0 L-5 -5 L-10 0');
  });
});
