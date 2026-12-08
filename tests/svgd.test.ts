import { describe, expect, it } from 'vitest';
import {
  optimizePathData,
  parsePathData,
  reversePath,
  sanitizePathSegments,
  SVGD,
  svgd
} from '../src/index.js';

describe('SVGD', () => {
  it('encodes parsed commands back to readable path data', () => {
    expect(new SVGD('M0 0 L10 10 L20 0 Z').toPathData({ applyTransforms: false }))
      .toBe('M0 0 L10 10 L20 0 Z');
    expect(svgd('M0 0h5').toPathData()).toBe('M0 0 H5');
  });

  it('accepts strings, segments and instances', () => {
    const fromSegments = new SVGD([{ type: 'M', relative: false, x: 1, y: 2 }]);
    expect(fromSegments.toArray()).toEqual(['M', 1, 2]);

    const copy = new SVGD(new SVGD('M0 0L1 1').translate(5, 0));
    expect(copy.toArray()).toEqual(['M', 5, 0, 'L', 6, 1]);
  });

  it('stacks transforms lazily', () => {
    const path = new SVGD('M0 0 L10 0').translate(5, 3).scale(2);
    expect(path.toPathData({ precision: 3 })).toBe('M5 3 L25 3');
    expect(path.getSegments()).toEqual([
      { type: 'M', relative: false, x: 0, y: 0 },
      { type: 'L', relative: false, x: 10, y: 0 }
    ]);
  });

  it('composes SVG transform strings and matrices', () => {
    expect(new SVGD('M0 0L10 10 20 10').transform('translate(100,100) scale(2,3)').toArray())
      .toEqual(['M', 100, 100, 'L', 120, 130, 'L', 140, 130]);
    expect(new SVGD('M5 5C20 30 10 15 30 15').matrix([1.5, 0.5, 0.5, 1.5, 10, 15]).toArray())
      .toEqual(['M', 20, 25, 'C', 55, 70, 32.5, 42.5, 62.5, 52.5]);
    expect(new SVGD('M5 5C20 30 10 15 30 15').transform('matrix(1.5,0.5,0.5,1.5 10,15)').toArray())
      .toEqual(['M', 20, 25, 'C', 55, 70, 32.5, 42.5, 62.5, 52.5]);
    expect(new SVGD('M0 0 L10 0')
      .matrix({ a: 1, b: 0, c: 0, d: 1, e: 7, f: 2 })
      .toPathData({ precision: 2 })).toBe('M7 2 L17 2');
  });

  it('transforms around a viewBox origin', () => {
    expect(new SVGD('M0 0 L10 0')
      .transform('rotate(90)', { viewBox: '0 0 10 10' })
      .toPathData({ precision: 3 })).toBe('M10 0 L10 10');
  });

  it('reflects around explicit axes and flips arc sweeps', () => {
    expect(new SVGD('M10 20L30 40').reflectX(50).toPathData({ precision: 3 })).toBe('M90 20 L70 40');
    expect(new SVGD('M10 20L30 40').reflectY(50).toPathData({ precision: 3 })).toBe('M10 80 L30 60');

    const arc = SVGD.parse(new SVGD('M0 0A50 100 -30 1 1 80 80').reflectX().toPathData())[1];
    expect(arc).toMatchObject({ type: 'A', largeArc: 1, sweep: 0, x: -80, y: 80 });
  });

  it('calculates bounds, view boxes and trims to the origin', () => {
    const path = new SVGD('M10 20 L30 40');
    expect(path.bbox(false)).toMatchObject({ minX: 10, minY: 20, width: 20, height: 20 });
    expect(path.getViewBox()).toEqual({ x: 10, y: 20, width: 20, height: 20 });
    expect(path.getViewBoxString()).toBe('10 20 20 20');
    expect(path.trim().bbox()).toMatchObject({ minX: 0, minY: 0 });
  });

  it('ignores arcs between identical points in bounds', () => {
    expect(new SVGD('M0 0A5 5 0 1 1 0 0').bbox()).toMatchObject({ width: 0, height: 0 });
  });

  it('converts between absolute and relative commands across closed subpaths', () => {
    const path = new SVGD('M10 10L20 10ZM30 30L35 40').rel();
    expect(path.toPathData({ absolute: false })).toBe('m10 10 l10 0 Z m20 20 l5 10');
    expect(path.abs().toPathData()).toBe('M10 10 L20 10 Z M30 30 L35 40');
  });

  it('expands shorthands and converts only arcs to cubics', () => {
    expect(new SVGD('M0 0C10 0 20 10 30 10S50 20 60 0T80 0').unshort().getSegments().map((s) => s.type))
      .toEqual(['M', 'C', 'C', 'Q']);

    const converted = new SVGD('M0 0Q5 10 10 0A10 10 0 0 1 30 0').unarc().getSegments();
    expect(converted.map((s) => s.type)).toEqual(['M', 'Q', 'C', 'C']);
    expect(new SVGD('M100 100A20 40 90 0 1 100 100').unarc().toArray(false))
      .toEqual(['M', 100, 100, 'L', 100, 100]);
    expect(new SVGD('M100 100A0 40 0 0 1 110 110').unarc().getSegments().at(-1))
      .toMatchObject({ type: 'C', x: 110, y: 110 });
    expect(new SVGD('M0 0C10 0 20 10 30 10A5 5 0 0 1 30 10S40 20 50 20')
      .unarc()
      .unshort()
      .getSegments()
      .at(-1)).toMatchObject({ type: 'C', x1: 30, y1: 10, x2: 40, y2: 20, x: 50, y: 20 });
  });

  it('keeps output precision separate from coordinates', () => {
    expect(new SVGD('M0.1234 1.9876L2.555 3.444').toFixed(2).toPathData()).toBe('M0.12 1.99 L2.56 3.44');
    expect(() => new SVGD().round(-1)).toThrow(RangeError);
  });

  it('materializes transforms and rounds geometry', () => {
    const path = new SVGD('M1.24 1.26l1.24 1.26').translate(10, 20).round(1);
    expect(path.getSegments()).toEqual([
      { type: 'M', relative: false, x: 11.2, y: 21.3 },
      { type: 'L', relative: false, x: 12.5, y: 22.5 }
    ]);
    expect(path.transformation.matrix).toEqual([1, 0, 0, 1, 0, 0]);
  });

  it('clones segments, options and pending transforms independently', () => {
    const source = new SVGD('M0 0L10 0', { precision: 2 }).translate(5, 3);
    const clone = SVGD.from(source).scale(2);

    expect(source.toPathData()).toBe('M5 3 L15 3');
    expect(clone.toPathData()).toBe('M5 3 L25 3');
    expect(source.clone().getSegments()).not.toBe(source.segments);
  });

  it('fits paths into boxes with aspect-ratio and alignment modes', () => {
    const source = 'M0 0H100V50Z';

    expect(new SVGD(source).fitToBox('0 0 200 200').bbox())
      .toMatchObject({ minX: 0, minY: 50, width: 200, height: 100 });
    expect(new SVGD(source).fitToBox('0 0 200 200', { mode: 'slice' }).bbox())
      .toMatchObject({ minX: -100, minY: 0, width: 400, height: 200 });
    expect(new SVGD(source).fitToBox('0 0 200 200', { mode: 'fit' }).bbox())
      .toMatchObject({ minX: 0, minY: 0, width: 200, height: 200 });
    expect(new SVGD(source).fitToBox('0 0 200 200', { mode: 'move' }).bbox())
      .toMatchObject({ minX: 50, minY: 75, width: 100, height: 50 });
    expect(new SVGD(source).translate(25, 10).fitToBox('0 0 200 200', { alignY: 'min' }).bbox())
      .toMatchObject({ minX: 0, minY: 0 });
    expect(new SVGD('M10 10h10v20').inbox('0 0 100 100 slice xMinYMax').bbox())
      .toMatchObject({ minX: 0, minY: -100, width: 100, height: 200 });
    expect(new SVGD('M10 10h10v20').inbox('0 0 100 100 none').getViewBoxString()).toBe('0 0 100 100');
    expect(new SVGD('M10 10h10v20').inbox(0, 0, 100, 100, { mode: 'move', alignX: 'max' }).getViewBoxString())
      .toBe('90 40 10 20');
  });

  it('iterates with absolute start points and supports mutation, replacement and deletion', () => {
    const starts: Array<[number, number, number]> = [];
    const path = new SVGD('M10 10l5 0Zl0 5').iterate((segment, index, x, y) => {
      starts.push([index, x, y]);
      if (index === 1 && segment.type === 'L') segment.x = 10;
      if (segment.type === 'Z') return [];
    }, true);

    // The deleted Z no longer returns to the start, so the last line starts where the previous one ended.
    expect(starts).toEqual([[0, 0, 0], [1, 10, 10], [2, 20, 10], [3, 20, 10]]);
    expect(path.toArray(false)).toEqual(['M', 10, 10, 'l', 10, 0, 'l', 0, 5]);

    const seen: Array<[number, number]> = [];
    const moved = new SVGD('M0 0L10 0').translate(5, 3).iterate((_s, _i, x, y) => {
      seen.push([x, y]);
    });

    expect(seen).toEqual([[0, 0], [5, 3]]);
    expect(moved.toArray(false)).toEqual(['M', 5, 3, 'L', 15, 3]);
  });

  it('splits subpaths and reverses direction', () => {
    expect(new SVGD('M0 0L10 0ZM20 20L30 20').split().map((part) => part.toPathData()))
      .toEqual(['M0 0 L10 0 Z', 'M20 20 L30 20']);
    expect(new SVGD('M0 0L10 0Zl5 5').split().map((part) => part.toPathData()))
      .toEqual(['M0 0 L10 0 Z', 'M0 0 L5 5']);
    expect(new SVGD('M100 200 L300 400').reverse().toPathData()).toBe('M300 400 L100 200');
  });

  it('interpolates between compatible paths', () => {
    const a = 'M100 100 L200 200';
    const b = 'M200 100 L100 200';

    expect(SVGD.interpolate(a, b, 0.5).toPathData({ precision: 3 }))
      .toBe('M150 100 C150 133.333 150 166.667 150 200');
    expect(() => SVGD.interpolate('M0 0 S50 -10 60 0', 'M0 0 C40 -10 50 10 60 0')).not.toThrow();
    expect(() => SVGD.interpolate('M0 0L1 1', 'M0 0L1 1L2 2')).toThrow('same structure');

    const frames = SVGD.interpolator([a, b], { loop: true });
    expect(frames(0.5).toPathData({ precision: 3 }))
      .toBe(new SVGD(b).normalizeToCubic().toPathData({ precision: 3 }));
    expect(frames(1.25).toPathData()).toBe(frames(0.25).toPathData());
  });

  it('optimizes in place and as string output', () => {
    expect(new SVGD('M0 0 L5 0 L5 5').toString()).toBe('m0 0h5v5');

    const path = new SVGD('M0 0L5 0').translate(10, 20).optimize();
    expect(path.toPathData({ applyTransforms: false })).toBe('M10 20 H15');
    expect(path.transformation.matrix).toEqual([1, 0, 0, 1, 0, 0]);
  });
});

describe('argument checks and scale independence', () => {
  it('validates matrix arguments', () => {
    expect(() => new SVGD('M0 0').matrix([1, 0, 0, 1, 0] as never)).toThrow(TypeError);
    expect(() => new SVGD('M0 0').matrix([1, 0, 0, 1, 0, Number.NaN])).toThrow('six finite numbers');
    expect(() => new SVGD('M0 0').matrix({ a: 1, b: 0, c: 0, d: 1, e: 0 } as never)).toThrow(TypeError);
    expect(() => new SVGD('M0 0').matrix(null as never)).toThrow(TypeError);
    expect(new SVGD('M1 1').matrix({ a: 2, b: 0, c: 0, d: 2, e: 1, f: 0 }).toPathData()).toBe('M3 2');
  });

  it('sanitizes relative to the drawing size, with the same default everywhere', () => {
    // An absolute 1e-9 would erase this whole drawing.
    expect(sanitizePathSegments(parsePathData('M0 0L1e-10 0L2e-10 1e-10')).map((s) => s.type))
      .toEqual(['M', 'L', 'L']);
    expect(new SVGD('M0 0L1e-6 0L1e-6 1e-16L2e-6 0').sanitize().getSegments().map((s) => s.type))
      .toEqual(['M', 'L', 'L']);
    expect(sanitizePathSegments(parsePathData('M0 0L1e6 0L1e6 1e-4L2e6 0')).map((s) => s.type))
      .toEqual(['M', 'L', 'L']);
  });

  it('reverses with an options object or the old positional flags', () => {
    const path = parsePathData('M0 0L10 0M20 0L30 0');
    expect(reversePath(path, { preserveSubpathOrder: false })).toEqual(reversePath(path, false));
    expect(reversePath(path, { preserveShorthand: false })).toEqual(reversePath(path, true, false));
  });

  it('optimizes drawings at tiny and huge scales without emptying them', () => {
    expect(new SVGD('M1e-300 1e-300l2e-300 1e-300l-1e-300 3e-300z').toString())
      .toBe('m1e-300 1e-300 2e-300 1e-300-1e-300 3e-300z');
    expect(new SVGD('M0 0A1e-300 2e-300 0 0 1 1e-300 1e-300').toString())
      .toBe('m0 0a1e-300 2e-300 0 011e-300 1e-300');
    expect(new SVGD('M0 0C1e-300 0 2e-300 1e-300 3e-300 1e-300').toString())
      .toBe('m0 0c1e-300 0 2e-300 1e-300 3e-300 1e-300');
    expect(new SVGD('M1.234567e-300 1e-300h1.1111e-300').toString()).toBe('m12346e-304 1e-300h11111e-304');
  });

  it('always writes a leading moveto', () => {
    expect(optimizePathData([{ type: 'L', relative: false, x: 10, y: 10 }])).toBe('m0 0 10 10');
  });
});

