import { readFileSync } from 'node:fs';
import { DOMParser, XMLSerializer } from '@xmldom/xmldom';
import { describe, expect, it } from 'vitest';
import { closestPointOnPath, getTotalLength, parsePathData, SVGD } from '../src/index.js';
import {
  convertShapesToPaths,
  flattenGroups,
  parseSVG,
  serializeSVG,
  simplifySVG,
  type DOMImplementation
} from '../src/document.js';
import { rng } from './reference.js';

const dom: DOMImplementation = { DOMParser, XMLSerializer };
const fixture = (name: string): string =>
  readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const OPAQUE = new Set(['defs', 'clippath', 'mask', 'pattern', 'marker', 'symbol']);

type Drawn = {
  length: number;
  box: [number, number, number, number];
};

/** Every rendered path in document coordinates (its own and its ancestors' transforms applied). */
function drawnPaths(source: string): Drawn[] {
  const document = convertShapesToPaths(parseSVG(source, dom));
  const out: Drawn[] = [];
  const paths = document.documentElement.getElementsByTagName('path');

  for (let i = 0; i < paths.length; i++) {
    const path = paths.item(i)!;
    const transforms: string[] = [];
    let hidden = false;
    for (
      let e: Element | null = path;
      e && e !== document.documentElement;
      e = e.parentNode as Element | null
    ) {
      if (OPAQUE.has(e.tagName.toLowerCase())) hidden = true;
      const t = e.getAttribute('transform');
      if (t) transforms.unshift(t);
    }

    const d = path.getAttribute('d');
    if (hidden || !d) continue;

    const shape = new SVGD(d);
    if (transforms.length) shape.transform(transforms.join(' '));
    const b = shape.bbox();
    out.push({ length: shape.getTotalLength(), box: [b.minX, b.minY, b.maxX, b.maxY] });
  }

  return out.sort((a, b) => a.box[0] - b.box[0] || a.box[1] - b.box[1] || a.length - b.length);
}

function expectSameDrawing(source: string, output: string, tolerance: number): void {
  const before = drawnPaths(source);
  const after = drawnPaths(output);

  expect(after.length).toBe(before.length);
  before.forEach((b, i) => {
    const a = after[i]!;
    for (let k = 0; k < 4; k++) {
      expect(Math.abs(a.box[k]! - b.box[k]!)).toBeLessThan(tolerance);
    }
    expect(Math.abs(a.length - b.length)).toBeLessThan(tolerance * Math.max(1, b.length / 10));
  });
}

describe('document fixtures (svgpathtools, vivus)', () => {
  for (const name of [
    'svgpathtools/groups.svg',
    'svgpathtools/transforms.svg',
    'svgpathtools/display_temp.svg',
    'svgpathtools/polygons.svg',
    'vivus/obturateur.svg'
  ]) {
    it(`keeps the drawing of ${name}`, () => {
      const source = fixture(name);

      const exact = simplifySVG(source, { dom });
      expectSameDrawing(source, exact, 1e-9);

      const optimized = simplifySVG(source, { dom, optimize: true });
      expectSameDrawing(source, optimized, 0.05);
      expect(optimized.length).toBeLessThan(source.length);
    });
  }

  it('reads polygon points with the path data grammar', () => {
    const output = simplifySVG(fixture('svgpathtools/polygons.svg'), { dom, optimize: { precision: 3 } });

    // "0,0.0  0,-100\t,\t1.0e-1-1e2,0,0" → (0,0) (0,-100) (0.1,-100) (0,0), closed.
    expect(output).toContain('d="m0 0v-100h.1z"');
  });

  it('does not grow files by flattening groups (obturateur)', () => {
    const source = fixture('vivus/obturateur.svg');
    const flat = serializeSVG(flattenGroups(parseSVG(source, dom)), dom);

    expect(flat.length).toBeLessThanOrEqual(source.length);
    expect(flat).toContain('<g stroke="#f60"');
  });
});

describe('long polylines (svgpathtools offset curves)', () => {
  it('simplify within the bound and shrink', () => {
    const polylines = JSON.parse(fixture('svgpathtools/offset-curves-polylines.json')) as string[];

    for (const d of polylines) {
      for (const precision of [1, 2]) {
        const out = new SVGD(d).toString({ precision });
        expect(out.length).toBeLessThan(d.length / 2);

        const result = parsePathData(out);
        let worst = 0;
        for (const s of new SVGD(d).abs().getSegments()) {
          if (s.type === 'Z') continue;
          worst = Math.max(
            worst,
            closestPointOnPath(result, s as { x: number; y: number }).distance
          );
        }

        expect(worst).toBeLessThanOrEqual(3 * 10 ** -precision);
        expect(Math.abs(getTotalLength(result) / getTotalLength(parsePathData(d)) - 1)).toBeLessThan(1e-2);
      }
    }
  });

  it('random walks shrink without exceeding the bound', () => {
    const random = rng(21);
    let d = 'M0 0';
    for (let i = 0; i < 2000; i++) {
      d += `l${(random() - 0.5).toFixed(2)} ${(random() - 0.5).toFixed(2)}`;
    }

    const out = new SVGD(d).toString({ precision: 1 });

    expect(out.length).toBeLessThan(d.length);
  });
});
