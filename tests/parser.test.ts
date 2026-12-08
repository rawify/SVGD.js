import { describe, expect, it } from 'vitest';
import { parsePathData, PathDataError } from '../src/parse.js';
import { SVGD } from '../src/svgd.js';
import { SVGDStreamParser } from '../src/stream.js';

describe('parsePathData', () => {
  it('parses mixed absolute and relative commands with implicit line-tos', () => {
    expect(parsePathData('M10 20 30 40 l5 -5 h10 v20 z')).toEqual([
      { type: 'M', relative: false, x: 10, y: 20 },
      { type: 'L', relative: false, x: 30, y: 40 },
      { type: 'L', relative: true, x: 5, y: -5 },
      { type: 'H', relative: true, x: 10 },
      { type: 'V', relative: true, y: 20 },
      { type: 'Z' }
    ]);
  });

  it('reads compact numbers: signs, consecutive decimals and exponents', () => {
    expect(parsePathData('M.5.5-1-2e1L1e-3-.0E+2')).toEqual([
      { type: 'M', relative: false, x: 0.5, y: 0.5 },
      { type: 'L', relative: false, x: -1, y: -20 },
      { type: 'L', relative: false, x: 0.001, y: -0 }
    ]);
  });

  it('accepts commas and any whitespace as separators', () => {
    expect(parsePathData('M1,2\tL3,\n4')).toEqual([
      { type: 'M', relative: false, x: 1, y: 2 },
      { type: 'L', relative: false, x: 3, y: 4 }
    ]);
  });

  it('splits compact adjacent arc flags from following coordinates', () => {
    expect(parsePathData('M13 5a1 1 0 00.42-.46')[1]).toEqual({
      type: 'A', relative: true, rx: 1, ry: 1, xAxisRotation: 0, largeArc: 0, sweep: 0, x: 0.42, y: -0.46
    });
    expect(parsePathData('M0 0a1 1 0 0110 10')[1]).toMatchObject({ largeArc: 0, sweep: 1, x: 10, y: 10 });
  });

  it('parses arc flags and scientific notation', () => {
    expect(parsePathData('M0 0 A1e2 5e1 45 0 1 120 80')[1]).toEqual({
      type: 'A', relative: false, rx: 100, ry: 50, xAxisRotation: 45, largeArc: 0, sweep: 1, x: 120, y: 80
    });
  });

  it('normalizes negative arc radii permissively and rejects them in strict mode', () => {
    expect(parsePathData('M0 0A-30 -50 0 0 1 10 10')[1]).toMatchObject({ rx: 30, ry: 50 });
    expect(() => parsePathData('M0 0A-30 50 0 0 1 10 10', { strict: true }))
      .toThrow('Arc radius must be non-negative: -30');
    expect(() => parsePathData('M0 0A30 50 0 5 1 10 10')).toThrow('Expected arc flag but got "5"');
  });

  it('reports the position of malformed input', () => {
    expect(() => parsePathData('M 10,')).toThrow(/Unexpected end of path data after M at position 5/);
    expect(() => parsePathData('M0 0 L1 x')).toThrow(/Unexpected character "x" at position 8/);
    expect(() => parsePathData('M0 0 L Z')).toThrow(/Expected 2 numbers after L/);
    expect(() => parsePathData('M0 0 Z 1 2')).toThrow('Implicit command without previous command');
    expect(() => parsePathData('M1e')).toThrow();
  });

  it('accepts SVG number forms', () => {
    expect(parsePathData('M1.e2 0')).toEqual([{ type: 'M', relative: false, x: 100, y: 0 }]);
    expect(parsePathData('M 01 02')).toEqual([{ type: 'M', relative: false, x: 1, y: 2 }]);
    expect(() => parsePathData('M 1e400 0')).toThrow('Invalid number 1e400 at position 2');
  });

  it('allows at most one comma between arguments and none before the first or after the last', () => {
    expect(parsePathData('M1 2 , 3 4')).toHaveLength(2);
    expect(parsePathData('M0 0a1,1,0,0,1,1,1')).toHaveLength(2);
    expect(() => parsePathData('M1,,2')).toThrow('Unexpected comma at position 3');
    expect(() => parsePathData('M,1 2')).toThrow('Unexpected comma at position 1');
    expect(() => parsePathData('M1 2,')).toThrow('Unexpected comma at position 4');
    expect(() => parsePathData('M1 2,L3 4')).toThrow('Unexpected comma at position 4');
    expect(() => parsePathData('M0 0Z,')).toThrow('Unexpected comma at position 5');
  });

  it('names invisible characters by their code point', () => {
    expect(() => parsePathData('M1\u000b2')).toThrow('Unexpected character U+000B at position 2');
    expect(() => parsePathData('M1\u200b2')).toThrow('Unexpected character U+200B at position 2');
  });

  it('throws PathDataError with the position', () => {
    try {
      parsePathData('M0 0 L1 x');
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(PathDataError);
      expect(error).toBeInstanceOf(SyntaxError);
      expect((error as PathDataError).position).toBe(8);
    }
  });

  it('recovers the valid prefix like browsers when asked', () => {
    const errors: PathDataError[] = [];
    const onError = (error: PathDataError): void => {
      errors.push(error);
    };

    expect(parsePathData('M0 0 L10 10 L20 x', { recover: true, onError })).toEqual([
      { type: 'M', relative: false, x: 0, y: 0 },
      { type: 'L', relative: false, x: 10, y: 10 }
    ]);
    expect(errors[0]).toMatchObject({ position: 16, message: 'Unexpected character "x" at position 16' });

    // An incomplete implicit repetition is dropped, the complete segments stay.
    expect(parsePathData('M0 0 L10 10 20', { recover: true })).toHaveLength(2);
    expect(parsePathData('L10 10', { recover: true, strict: true })).toEqual([]);
    expect(parsePathData('M0 0 L1 1', { recover: true, onError })).toHaveLength(2);
    expect(errors).toHaveLength(1);

    // The class stays strict by default.
    expect(() => new SVGD('M0 0 L1')).toThrow(PathDataError);
    expect(new SVGD('M0 0 L1 1 L', { recover: true }).getSegments()).toHaveLength(2);
  });

  it('requires a leading moveto, as the SVG grammar does', () => {
    expect(() => parsePathData('L10 20')).toThrow('Path data must start with M or m at position 0');
    expect(() => parsePathData('  10 20')).toThrow('Path data must start with M or m at position 2');
    expect(parsePathData('L10 20', { recover: true })).toEqual([]);
    expect(() => parsePathData('L10 20', { strict: true })).toThrow('Path data must start with M or m');
    expect(parsePathData('m10 20', { strict: true })[0]).toMatchObject({ type: 'M', relative: true });
  });

  it('returns an empty list for blank input', () => {
    expect(parsePathData('')).toEqual([]);
    expect(parsePathData(' \n\t')).toEqual([]);
  });
});

describe('SVGDStreamParser', () => {
  it('holds back numbers at chunk ends until the next chunk decides', () => {
    const parser = new SVGDStreamParser();

    expect(parser.write('   ')).toEqual([]);
    expect(parser.write('M 10')).toEqual([]);
    expect(parser.write(' 1')).toEqual([]);
    expect(parser.write('0 H')).toEqual([{ type: 'M', relative: false, x: 10, y: 10 }]);
    expect(parser.write(' 6')).toEqual([]);
    expect(parser.write('0 V60 L 10 60 \n  Z')).toEqual([
      { type: 'H', relative: false, x: 60 },
      { type: 'V', relative: false, y: 60 },
      { type: 'L', relative: false, x: 10, y: 60 },
      { type: 'Z' }
    ]);
    expect(parser.finish()).toEqual([]);
  });

  it('gives the same result for every chunking of the input', () => {
    const source = 'M10-20.5e1a5 5 0 1012.5.5c1 2 3 4 5 6s1 1 2 2zm1 1';
    const expected = parsePathData(source);

    for (let size = 1; size <= 7; size++) {
      const parser = new SVGDStreamParser();
      const out = [];
      for (let i = 0; i < source.length; i += size) {
        out.push(...parser.write(source.slice(i, i + size)));
      }
      out.push(...parser.finish());

      expect(out).toEqual(expected);
    }
  });

  it('applies the comma grammar across chunks', () => {
    const parser = new SVGDStreamParser();
    expect(parser.write('M1 2,')).toEqual([{ type: 'M', relative: false, x: 1, y: 2 }]);
    expect([...parser.write('3 4'), ...parser.finish()])
      .toEqual([{ type: 'L', relative: false, x: 3, y: 4 }]);

    const comma = new SVGDStreamParser();
    comma.write('M');
    expect(() => comma.write(',1 2')).toThrow('Unexpected comma');

    const trailing = new SVGDStreamParser();
    trailing.write('M1 2,');
    expect(() => trailing.finish()).toThrow('Unexpected comma');
  });

  it('joins numbers and arc flags split across chunks', () => {
    const run = (...chunks: string[]): unknown[] => {
      const parser = new SVGDStreamParser();
      return [...chunks.flatMap((c) => parser.write(c)), ...parser.finish()];
    };

    expect(run('M 1', '0 10')).toEqual([{ type: 'M', relative: false, x: 10, y: 10 }]);
    expect(run('M 10', ' 10')).toEqual([{ type: 'M', relative: false, x: 10, y: 10 }]);
    expect(run('M1e', '5 2')).toEqual([{ type: 'M', relative: false, x: 1e5, y: 2 }]);
    expect(run('M1e', '-5 2')).toEqual([{ type: 'M', relative: false, x: 1e-5, y: 2 }]);
    expect(run('M1e+', '2 3')).toEqual([{ type: 'M', relative: false, x: 100, y: 3 }]);
    expect(run('M1', '.', '5 2')).toEqual([{ type: 'M', relative: false, x: 1.5, y: 2 }]);
    expect(run('M.', '5.5')).toEqual([{ type: 'M', relative: false, x: 0.5, y: 0.5 }]);
    expect(run('M1-', '2')).toEqual([{ type: 'M', relative: false, x: 1, y: -2 }]);

    const arc = {
      type: 'A',
      relative: true,
      rx: 1,
      ry: 1,
      xAxisRotation: 0,
      largeArc: 0,
      sweep: 1,
      x: 10,
      y: 10
    };
    expect(run('M0 0a1 1 0 0', '110 10')[1]).toEqual(arc);
    expect(run('M0 0a1 1 0 01', '10 10')[1]).toEqual(arc);
  });

  it('reports stream-absolute positions and recovers like parsePathData', () => {
    const fails = (...chunks: string[]): string => {
      const parser = new SVGDStreamParser();
      try {
        chunks.forEach((c) => parser.write(c));
        parser.finish();
      } catch (error) {
        expect(error).toBeInstanceOf(PathDataError);
        return (error as Error).message;
      }
      return '';
    };

    expect(fails('M 10')).toBe('Unexpected end of path data after M at position 4');
    expect(fails('M0 0 L')).toBe('Unexpected end of path data after L at position 6');
    expect(fails('M0 0 L1 2 ', 'L3 x')).toBe('Unexpected character "x" at position 13');
    expect(fails('M0 0 L1 2,', ',3 4')).toBe('Unexpected comma at position 10');

    const errors: PathDataError[] = [];
    const parser = new SVGDStreamParser({ recover: true, onError: (e) => errors.push(e) });
    const out = [
      ...parser.write('M0 0 L1 2 '),
      ...parser.write('L3 x 5'),
      ...parser.write('L7 7'),
      ...parser.finish()
    ];
    expect(out).toEqual([
      { type: 'M', relative: false, x: 0, y: 0 },
      { type: 'L', relative: false, x: 1, y: 2 }
    ]);
    expect(errors.map((e) => e.position)).toEqual([13]);

    const open = new SVGDStreamParser({ recover: true, onError: (e) => errors.push(e) });
    expect([...open.write('M0 0 L1'), ...open.finish()])
      .toEqual([{ type: 'M', relative: false, x: 0, y: 0 }]);
    expect(errors.at(-1)!.position).toBe(7);
  });

  it('flushes the last segment on finish and rejects unterminated commands', () => {
    const parser = new SVGDStreamParser();
    expect(parser.write('M1 2L3 4')).toEqual([{ type: 'M', relative: false, x: 1, y: 2 }]);
    expect(parser.finish()).toEqual([{ type: 'L', relative: false, x: 3, y: 4 }]);

    const open = new SVGDStreamParser();
    open.write('M1 2 L');
    expect(() => open.finish()).toThrow();
  });

  it('applies built-in and custom transforms in order', () => {
    const parser = new SVGDStreamParser().toAbs().scale(2);

    expect([...parser.write('m 1 1 l 2 3 '), ...parser.finish()]).toEqual([
      { type: 'M', relative: false, x: 2, y: 2 },
      { type: 'L', relative: false, x: 6, y: 8 }
    ]);

    const custom = new SVGDStreamParser().transform((s) => (s.type === 'M' ? { ...s, x: 25 } : s));
    expect([...custom.write('M 10 20 '), ...custom.finish()])
      .toEqual([{ type: 'M', relative: false, x: 25, y: 20 }]);
  });
});
