// Regression tests for bugs found in the pre-release review, one per finding.
import { DOMParser, XMLSerializer } from '@xmldom/xmldom';
import { describe, expect, it } from 'vitest';
import {
  applyMatrixToSegments,
  arcsToCubics,
  closestPointOnPath,
  curvatureAtParameter,
  detectPathShape,
  formatNumber,
  getPropertiesAtLength,
  getTotalLength,
  interpolatePaths,
  isPathContainedInPath,
  isPointInStroke,
  optimizePathData,
  parsePathData,
  pathIntersections,
  sanitizePathSegments,
  SVGD,
  SVGDStreamParser,
  tangentAtParameter
} from '../src/index.js';
import { simplifySVG, type DOMImplementation } from '../src/document.js';
import type { PathSegment } from '../src/types.js';

const dom: DOMImplementation = { DOMParser, XMLSerializer };
const P = (d: string): PathSegment[] => parsePathData(d);
const svg = (body: string, attributes = 'viewBox="0 0 100 100"'): string =>
  `<svg xmlns="http://www.w3.org/2000/svg" ${attributes}>${body}</svg>`;

function simplify(
  source: string,
  options: Parameters<typeof simplifySVG>[1] = {}
): { output: string; warnings: string[] } {
  const warnings: string[] = [];
  const output = simplifySVG(source, {
    dom,
    onWarning: (warning) => warnings.push(warning.code),
    ...options
  });

  return { output, warnings };
}

describe('SVGD class', () => {
  it('trims with pending transforms', () => {
    expect(new SVGD('M10 10L20 20').scale(2).trim().bbox())
      .toMatchObject({ minX: 0, minY: 0, maxX: 20, maxY: 20 });

    const rotated = new SVGD('M10 10L20 20').rotate(90).trim().bbox();

    expect(rotated.minX).toBeCloseTo(0, 12);
    expect(rotated.minY).toBeCloseTo(0, 12);
  });

  it('reports start points of what iterate emits, not of what it replaced', () => {
    const starts: Array<[number, number]> = [];

    new SVGD('M0 0L10 0l5 5').iterate((segment, index, x, y) => {
      starts.push([x, y]);

      if (index === 1) {
        return [
          { type: 'L', relative: false, x: 3, y: 3 },
          { type: 'L', relative: false, x: 50, y: 50 }
        ];
      }

      return undefined;
    });

    expect(starts).toEqual([[0, 0], [0, 0], [50, 50]]);
  });
});

describe('shapes', () => {
  it('detects rotated rounded rects with different radii', () => {
    const shape = SVGD.Rect(0, 0, 40, 30, 6, 3).rotate(90).toShape();

    expect(shape).toMatchObject({ type: 'rect', rx: 3, ry: 6 });
  });

  it('does not detect notched or degenerate outlines as rects', () => {
    expect(detectPathShape(
      'M6 0H15V5H20V0H34A6 6 0 0 1 40 6V24A6 6 0 0 1 34 30H6A6 6 0 0 1 0 24V6A6 6 0 0 1 6 0Z'
    )).toBeNull();
    expect(detectPathShape('M0 0H10V10V0Z')?.type).not.toBe('rect');
    expect(detectPathShape('M0 0L10 0L0 0L0 10Z')?.type).not.toBe('rect');
  });

  it('draws nothing for zero or negative sizes and reads negative radii as unset', () => {
    expect(SVGD.Rect(0, 0, -10, 20).toString()).toBe('');
    expect(SVGD.Rect(0, 0, 0, 20).toString()).toBe('');
    expect(SVGD.Circle(0, 0, -5).toString()).toBe('');
    expect(SVGD.Ellipse(0, 0, 10, 0).toString()).toBe('');
    expect(SVGD.Rect(0, 0, 10, 10, -5, 2).toShape()).toMatchObject({ type: 'rect', rx: 2 });
  });
});

describe('document', () => {
  it('leaves the structure of documents with a stylesheet alone', () => {
    const { output, warnings } = simplify(
      svg('<style>rect{fill:red}</style><g><rect width="10" height="10"/></g>')
    );

    expect(output).toContain('<g><rect width="10" height="10"/></g>');
    expect(warnings).toEqual(['stylesheet']);
  });

  it('does not move clip paths when fitting a viewBox', () => {
    const { output } = simplify(
      svg(
        '<clipPath id="c"><rect width="50" height="50"/></clipPath>'
        + '<path clip-path="url(#c)" d="M0 0H100V100H0z"/>'
      ),
      { viewBox: 24 }
    );

    expect(output).toMatch(/<clipPath id="c"><path d="M0 0 L50 0 L50 50 L0 50 Z"\/><\/clipPath>/);
  });

  it('keeps dashes measured in pathLength units', () => {
    const { output } = simplify(svg(
      '<path d="M0 0H10" pathLength="10" stroke="black" stroke-dasharray="1" transform="scale(2)"/>'
    ));

    expect(output).toContain('stroke-dasharray="1"');
    expect(output).toContain('stroke-width="2"');
  });

  it('optimizes objectBoundingBox content with its own precision', () => {
    const { output } = simplify(
      svg(
        '<clipPath id="c" clipPathUnits="objectBoundingBox">'
          + '<path d="M0.05 0.05L0.95 0.05L0.5 0.93Z"/></clipPath>'
          + '<path clip-path="url(#c)" d="M0 0H1000V1000H0z"/>',
        'viewBox="0 0 1000 1000"'
      ),
      { optimize: true }
    );

    expect(output).toContain('d="m.05.05h.9L.5.93z"');
  });

  it('keeps the id of an expanded use for later references', () => {
    const { output, warnings } = simplify(svg(
      '<defs><path id="p" d="M0 0H10"/></defs><use id="u1" href="#p" stroke="red"/><use href="#u1" y="10"/>'
    ));

    expect(warnings).toEqual([]);
    expect(output).toContain('id="u1"');
    expect(output).toContain('M0 10 L10 10');
  });

  it('reports circular references instead of throwing', () => {
    const { warnings } = simplify(svg('<use id="u" href="#u"/><path d="M0 0H5"/>'));

    expect(warnings).toContain('unresolved-use');
  });

  it('renames whole ids only', () => {
    const { output } = simplify(svg(
      '<defs><symbol id="s"><linearGradient id="a"/><linearGradient id="ab"/>'
      + '<path style="fill:url(#a);stroke:url(#ab)" d="M0 0H5"/></symbol></defs><use href="#s"/>'
    ));

    expect(output).toContain(
      'fill:url(#a-1);stroke:url(#ab-2)'
    );
  });

  it('resolves inherit when a group is dissolved', () => {
    expect(simplify(svg('<g fill="red"><path fill="inherit" d="M0 0H5V5Z"/></g>')).output)
      .toContain('fill="red"');
  });

  it('bakes transforms around their transform-origin', () => {
    const { output } = simplify(
      svg('<path transform="rotate(90)" transform-origin="50 50" d="M0 0H10V10z"/>')
    );

    expect(output).toContain('d="M100 0 L100 10 L90 10 Z"');
    expect(output).not.toContain('transform-origin');
  });

  it('does not bake ancestor transforms into referenced elements', () => {
    const { output } = simplify(
      svg('<g transform="translate(50 0)"><path id="p" d="M0 0H5"/></g><use href="#p" x="1em"/>')
    );

    expect(output).toContain('<g transform="translate(50 0)"><path id="p" d="M0 0H5"/></g>');
  });

  it('keeps a lone moveto with markers', () => {
    expect(simplify(svg('<path d="M5 5" marker-start="url(#m)"/>'), { optimize: true }).output)
      .toContain('d="M5 5"');
  });

  it('fits documents without a viewBox from their width and height', () => {
    const { output } = simplify(svg('<path d="M0 0H50V50Z"/>', 'width="100" height="100"'), { viewBox: 24 });

    expect(output).toContain('viewBox="0 0 24 24"');
    expect(output).toContain('d="M0 0 L12 0 L12 12 Z"');
  });
});

describe('geometry', () => {
  it('keeps arc rotations and radii at every scale and eccentricity', () => {
    const k = 1e-9;
    const tiny = applyMatrixToSegments(
      P('M0 0 A20 8 25 1 0 20 20'),
      [0.6 * k, 0.8 * k, -0.8 * k, 0.6 * k, 0, 0]
    )[1]!;
    const thin = applyMatrixToSegments(
      P('M0 0 A10000 0.0001 30 0 1 100 0'),
      [1.0000001, 0, 0, 1.0000001, 0, 0]
    )[1]!;

    expect(tiny.type === 'A' && tiny.xAxisRotation).toBeCloseTo(78.13, 2);
    expect(thin.type === 'A' && thin.ry).toBeCloseTo(1.0000001e-4, 12);
  });

  it('checks containment for every subpath and for holes', () => {
    const square = P('M0 0h10v10h-10z');

    expect(isPathContainedInPath(P('M1 1h2v2h-2z'), square)).toBe(true);
    expect(isPathContainedInPath(P('M1 1h2v2h-2z M50 50h2v2h-2z'), square)).toBe(false);
    expect(isPathContainedInPath(
      P('M1 1h8v8h-8z'),
      P('M0 0h10v10h-10z M4 4h2v2h-2z'),
      { fillRule: 'evenodd' }
    )).toBe(false);
  });

  it('starts shorthands after converted arcs at the current point', () => {
    const path = P('M0 0 A10 10 0 0 1 20 0 S30 10 40 0');

    expect(getTotalLength(arcsToCubics(path))).toBeCloseTo(getTotalLength(path), 2);
  });

  it('reports segment parameters for closest points on arcs', () => {
    expect(closestPointOnPath(P('M100 0 A100 100 0 1 1 -100 0'), { x: 80, y: 80 }).t)
      .toBeCloseTo(0.25, 9);
  });

  it('interpolates by structure, exactly at the ends', () => {
    expect(() => interpolatePaths(P('M0 0 L10 0 L0 0 Z'), P('M0 0 L10 0 L5 5 Z'))).not.toThrow();
    expect(() => interpolatePaths(P('M0 0 A10 10 0 0 1 20 0'), P('M0 0 A10 10 0 0 1 10 10'))).not.toThrow();

    const end = interpolatePaths(P('M.1 .2 L.3 .7'), P('M.7 .9 L.11 1.3'), 1);

    expect(end[0]).toMatchObject({ x: 0.7, y: 0.9 });
    expect(end.at(-1)).toMatchObject({ x: 0.11, y: 1.3 });
  });

  it('keeps near-full arcs when sanitizing', () => {
    expect(sanitizePathSegments(P('M0 0 A10 10 0 1 1 1e-10 0'))).toHaveLength(2);
  });

  it('reports only the ends of overlapping arcs', () => {
    expect(pathIntersections(P('M-10 0 A10 10 0 0 1 10 0'), P('M0 -10 A10 10 0 0 1 0 10')))
      .toHaveLength(2);
  });

  it('uses the limit tangent at degenerate handles and relative curvature thresholds', () => {
    expect(getPropertiesAtLength(P('M0 0 C0 0 10 0 10 10'), 0).tangent).toEqual({ x: 1, y: 0 });

    const end = tangentAtParameter(P('M0 0 C10 0 10 10 10 10'), 1);

    expect(end.x).toBeCloseTo(0, 12);
    expect(end.y).toBeCloseTo(1, 12);
    expect(curvatureAtParameter(P('M0 0 C1e-13 0 2e-13 1e-13 3e-13 3e-13'), 0.5))
      .toBeGreaterThan(1e12);
  });

  it('treats zero-length subpaths as dots', () => {
    expect(isPointInStroke(P('M5 5 Z'), { x: 5.2, y: 5 }, 1)).toBe(true);
    expect(closestPointOnPath(P('M0 0 M5 5 Z'), { x: 6, y: 5 }).distance).toBe(1);
  });
});

describe('parser and optimizer', () => {
  it('writes arc rotations with the digits they were checked with', () => {
    expect(optimizePathData(P('M0 0A1 858 12.5 0 1 635 954'))).toContain(' 12.5 ');
  });

  it('scales rotated arcs in the stream parser like applyMatrixToSegments', () => {
    const parser = new SVGDStreamParser().toAbs().scale(-1, 1);
    const arc = [...parser.write('M10 10 a20 10 30 0 1 30 5'), ...parser.finish()].at(-1)!;

    expect(arc.type === 'A' && arc.xAxisRotation).toBeCloseTo(-30, 9);
  });

  it('rounds halves away from zero', () => {
    expect(formatNumber(-2.5, 0)).toBe('-3');
    expect(formatNumber(2.5, 0)).toBe('3');
    expect(optimizePathData(P('M-1.5 -1.5 L1.5 1.5'), { precision: 0 })).toBe('m-2-2 4 4');
  });

  it('positions errors at a dangling exponent', () => {
    expect(() => parsePathData('M1e')).toThrow(/position 2/);
  });

  it('keeps dots after a closepath', () => {
    expect(optimizePathData(P('M0 0L10 0L10 10Z l0 0'))).toBe('m0 0h10v10zm0 0z');
    expect(optimizePathData(P('M0 0h10v10z m0 0z'), { strict: true })).toBe('m0 0h10v10zm0 0z');
  });

  it('omits arcs between identical end points without leaving a dot', () => {
    expect(optimizePathData(P('M0 -1 a0 0 0 0 1 0 0 m-1 1 T0 1'))).toBe('m-1 0 1 1');
    expect(closestPointOnPath(P('M0 -1 A5 5 0 0 1 0 -1'), { x: 0, y: 0 }).segmentIndex).toBe(-1);
  });

  it('is idempotent where shorthands are free', () => {
    const once = optimizePathData(
      P('M-0.008 0.003 s-0.006 -0.004 -0.005 -0.008 M-0.006 0.003'),
      { precision: 2 }
    );

    expect(optimizePathData(P(once), { precision: 2 })).toBe(once);
  });

  it('validates precisions and accepts none', () => {
    expect(() => formatNumber(1.23, -1)).toThrow(RangeError);
    expect(() => formatNumber(1.23, 2.7)).toThrow(RangeError);
    expect(parsePathData('none')).toEqual([]);
  });

  it('merges long runs of tessellated circles in near-linear time', () => {
    let d = 'M50 0';
    const pieces = 4000;

    for (let i = 1; i <= pieces; i++) {
      const a0 = ((i - 1) / pieces) * 2 * Math.PI;
      const a1 = (i / pieces) * 2 * Math.PI;
      const k = (4 / 3) * Math.tan((a1 - a0) / 4);
      const [x0, y0, x1, y1] = [
        50 * Math.cos(a0),
        50 * Math.sin(a0),
        50 * Math.cos(a1),
        50 * Math.sin(a1)
      ];

      d += ` C${x0 - k * y0} ${y0 + k * x0} ${x1 + k * y1} ${y1 - k * x1} ${x1} ${y1}`;
    }

    const start = performance.now();
    const output = optimizePathData(P(d));

    expect(output.length).toBeLessThan(80);
    expect(performance.now() - start).toBeLessThan(1000);
  });
});
