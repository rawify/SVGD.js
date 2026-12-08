import { describe, expect, it } from 'vitest';
import { DOMParser, XMLSerializer } from '@xmldom/xmldom';
import { PathDataError } from '../src/index.js';
import {
  applyDocumentTransforms,
  convertShapesToPaths,
  expandUseElements,
  fitDocumentViewBox,
  flattenGroups,
  getPathAttributes,
  optimizeDocumentPaths,
  parseSVG as parse,
  serializeSVG as serialize,
  simplifySVG as simplify,
  type DOMImplementation
} from '../src/document.js';

const dom: DOMImplementation = { DOMParser, XMLSerializer };
const parseSVG = (source: string) => parse(source, dom);
const serializeSVG = (document: Document) => serialize(document, dom);
const simplifySVG = (source: string, options = {}) => simplify(source, { ...options, dom });

describe('SVG document pipeline', () => {
  it('parses and serializes SVG documents in Node', () => {
    const document = parseSVG(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><path d="M0 0L1 1"/></svg>'
    );
    const output = serializeSVG(document);

    expect(document.documentElement.tagName).toBe('svg');
    expect(output).toContain('viewBox="0 0 10 10"');
    expect(output).toContain('<path');
  });

  it('converts all basic SVG shapes to paths while preserving presentation attributes', () => {
    const document = parseSVG(`
      <svg xmlns="http://www.w3.org/2000/svg">
        <rect x="1" y="2" width="10" height="20" ry="3" fill="red"/>
        <circle cx="5" cy="5" r="2"/>
        <ellipse cx="8" cy="7" rx="3" ry="2"/>
        <line x1="0" y1="1" x2="2" y2="3"/>
        <polyline points="0,0 2,2 4,0"/>
        <polygon points="0,0 2,0 1,2"/>
      </svg>
    `);

    convertShapesToPaths(document, 3);
    const paths = getPathAttributes(document);

    expect(paths).toHaveLength(6);
    expect(paths[0]?.fill).toBe('red');
    expect(paths[0]?.d).toContain('A3 3');
    expect(serializeSVG(document)).not.toMatch(/<(rect|circle|ellipse|line|polyline|polygon)\b/);
  });

  it('expands use elements and removes expanded definitions', () => {
    const document = parseSVG(`
      <svg xmlns="http://www.w3.org/2000/svg">
        <defs><path id="dot" d="M0 0h2v2H0z"/><symbol id="mark"><circle cx="1" cy="1" r="1"/></symbol></defs>
        <use href="#dot" x="10" y="20" fill="blue"/>
        <use href="#mark" x="5" y="5"/>
      </svg>
    `);

    expandUseElements(document);
    convertShapesToPaths(document);
    flattenGroups(document);
    applyDocumentTransforms(document, { precision: 2 });

    const paths = getPathAttributes(document);
    expect(paths).toHaveLength(2);
    expect(paths[0]).toMatchObject({ fill: 'blue', d: 'M10 20 L12 20 L12 22 L10 22 Z' });

    const output = serializeSVG(document);
    expect(output).not.toContain('<use');
    expect(output).not.toContain('<symbol');
    // A symbol becomes a nested viewport (it clips like the symbol instance would).
    expect(output).toContain('<g transform="translate(5 5)"><svg>');
  });

  it('flattens inherited groups and bakes transforms into path data', () => {
    const document = parseSVG(`
      <svg xmlns="http://www.w3.org/2000/svg">
        <g transform="translate(10 5)" fill="green">
          <g transform="scale(2)"><path d="M0 0L5 5" stroke="red" stroke-width="2"/></g>
        </g>
      </svg>
    `);

    flattenGroups(document);
    applyDocumentTransforms(document, { precision: 2 });

    const path = getPathAttributes(document)[0];
    expect(path?.fill).toBe('green');
    expect(path?.['stroke-width']).toBe('4');
    expect(path?.d).toBe('M10 5 L20 15');
    expect(serializeSVG(document)).not.toContain('<g');
    expect(serializeSVG(document)).not.toContain('transform=');
  });

  it('fits documents into a target viewBox with aspect-ratio preserving centering', () => {
    const document = parseSVG(`
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 50">
        <path d="M0 0L100 50" stroke="red" stroke-width="2"/>
      </svg>
    `);

    fitDocumentViewBox(document, { target: 200, precision: 2 });

    const path = getPathAttributes(document)[0];
    expect(document.documentElement.getAttribute('viewBox')).toBe('0 0 200 200');
    expect(path?.d).toBe('M0 50 L200 150');
    expect(path?.['stroke-width']).toBe('4');
  });

  it('runs the complete simplification pipeline from a string', () => {
    const output = simplifySVG(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10">`
        + `<g transform="translate(1 2)"><rect x="0" y="0" width="2" height="3"/></g></svg>`,
      { viewBox: 100, precision: 2 }
    );

    expect(output).toContain('viewBox="0 0 100 100"');
    expect(output).toContain('<path');
    expect(output).not.toContain('<rect');
    expect(output).not.toContain('<g');
    expect(output).not.toContain('transform=');
  });

  it('keeps transforms on elements that cannot absorb them', () => {
    const document = parseSVG(`
      <svg xmlns="http://www.w3.org/2000/svg">
        <g transform="translate(10 5)"><text transform="scale(2)">A</text><path d="M0 0H1"/></g>
      </svg>
    `);

    flattenGroups(document);
    applyDocumentTransforms(document);
    const output = serializeSVG(document);

    // The text cannot absorb the group's transform, so it stays on the group instead of being copied.
    expect(output).toContain(
      '<g transform="translate(10 5)"><text transform="scale(2)">A</text><path d="M0 0H1"/></g>'
    );
  });

  it('keeps groups whose effects apply to the group as a whole', () => {
    const document = parseSVG(`
      <svg xmlns="http://www.w3.org/2000/svg">
        <g opacity=".5"><path d="M0 0H1"/><path d="M0 0V1"/></g>
        <g fill="red"><path d="M0 0H2"/></g>
      </svg>
    `);

    flattenGroups(document);
    const output = serializeSVG(document);

    expect(output).toContain('<g opacity=".5">');
    expect(output).toContain('<path d="M0 0H2" fill="red"/>');
  });

  it('optimizes path data as the last pipeline step', () => {
    const output = simplifySVG(
      '<svg xmlns="http://www.w3.org/2000/svg"><rect x="0" y="0" width="10" height="10"/></svg>',
      { optimize: true }
    );

    expect(output).toContain('d="m0 0h10v10H0z"');
  });

  it('keeps the valid prefix of broken path data and reports the error', () => {
    const source = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">'
      + '<path id="a" d="M0 0L10 10L20 x"/><path d="M1 1h5"/>'
      + '<g transform="translate(1 1)"><path id="b" d="M2 2,"/></g></svg>';
    const errors: Array<{
      id: string | null;
      position: number;
    }> = [];

    const output = simplifySVG(source, {
      optimize: true,
      onPathError: (error: PathDataError, element: Element) =>
        errors.push({ id: element.getAttribute('id'), position: error.position })
    });

    expect(errors).toEqual([{ id: 'a', position: 14 }, { id: 'b', position: 4 }]);
    expect(output).toContain('d="m0 0 10 10"');
    expect(output).toContain('d="m1 1h5"');
    expect(output).not.toContain('id="b"'); // a lone moveto draws nothing: the element goes

    expect(() => simplifySVG(source, { recover: false })).toThrow(PathDataError);

    const document = parseSVG(source);
    expect(() => optimizeDocumentPaths(document, { recover: false }))
      .toThrow('Unexpected character "x" at position 14');

    optimizeDocumentPaths(document);
    expect(getPathAttributes(document)[0]!.d).toBe('m0 0 10 10');
  });
});

describe('transform baking keeps the rendering', () => {
  const W = (body: string, defs = ''): string =>
    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"`
    + ` width="200" height="200" viewBox="0 0 200 200">${defs}${body}</svg>`;
  const body = (svg: string): string => svg.replace(/^<svg[^>]*>/, '').replace(/<\/svg>$/, '');
  const run = (source: string, options = {}): string =>
    body(simplifySVG(source, { optimize: true, ...options }));

  it('scales stroke widths under similarity transforms', () => {
    expect(run(W(
      '<g stroke="black" stroke-width="4" fill="none" transform="scale(3)"><path d="M10 10h40"/></g>'
    ))).toBe('<path d="m30 30h120" stroke="black" stroke-width="12" fill="none"/>');
    expect(run(W('<path d="M10 10h40v40z" fill="none" stroke="black" transform="scale(3)"/>')))
      .toBe('<path d="m30 30h120v120z" fill="none" stroke="black" stroke-width="3"/>');
    expect(run(W('<path d="M10 10h40" style="stroke:black;stroke-width:2" transform="scale(3)"/>')))
      .toBe(
        '<path d="m30 30h120" style="stroke:black;stroke-width:6"/>'
      );
    expect(run(W('<path d="M10 10h40" stroke="black" stroke-width="2px" transform="rotate(90) scale(3)"/>')))
      .toBe('<path d="m-30 30v120" stroke="black" stroke-width="6"/>');
    expect(run(W(
      '<path d="M10 10h50" stroke="black" stroke-width="2" stroke-dasharray="5 5" stroke-dashoffset="1"'
      + ' transform="scale(3)"/>'
    ))).toBe(
      '<path d="m30 30h150" stroke="black" stroke-width="6" stroke-dasharray="15 15" stroke-dashoffset="3"/>'
    );
  });

  it('keeps transforms that would change strokes, paint servers, clips, markers or non-scaling strokes',
    () => {
      expect(run(W(
        '<path d="M20 20v40h40" fill="none" stroke="black" stroke-width="4" transform="scale(3 1)"/>'
      ))).toContain('transform="scale(3 1)"');
      expect(run(W('<path d="M10 10h40" stroke="black" stroke-width="1em" transform="scale(3)"/>')))
        .toContain('transform="scale(3)"');

      const gradient = '<defs>'
        + '<linearGradient id="g" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="50" y2="0">'
        + '<stop offset="0" stop-color="red"/><stop offset="1" stop-color="blue"/></linearGradient></defs>';
      expect(run(W(
        '<path d="M0 0h50v50h-50z" fill="url(#g)" transform="translate(50 50) scale(2)"/>',
        gradient
      ))).toContain('<path d="m0 0h50v50H0z" fill="url(#g)" transform="translate(50 50) scale(2)"/>');

      const clip = '<defs><clipPath id="c"><rect x="0" y="0" width="25" height="50"/></clipPath></defs>';
      expect(run(W(
        '<path d="M0 0h50v50h-50z" fill="red" clip-path="url(#c)" transform="translate(50 50)"/>',
        clip
      ))).toContain('clip-path="url(#c)" transform="translate(50 50)"');
      expect(run(W(
        '<g clip-path="url(#c)" transform="translate(5 5)"><path d="M0 0h50v50h-50z"/></g>',
        clip
      ))).toContain(
        '<g clip-path="url(#c)" transform="translate(5 5)"><path d="m0 0h50v50H0z"/></g>'
      );

      const marker = '<defs><marker id="m" markerWidth="4" markerHeight="4" refX="2" refY="2">'
        + '<circle cx="2" cy="2" r="2"/></marker></defs>';
      expect(run(W(
        '<path d="M10 10h30" stroke="black" marker-end="url(#m)" transform="scale(3)"/>',
        marker
      ))).toContain('marker-end="url(#m)" transform="scale(3)"');
      expect(run(W(
        '<path d="M10 10h40" stroke="black" stroke-width="2" vector-effect="non-scaling-stroke"'
        + ' transform="scale(3)"/>'
      ))).toContain('transform="scale(3)"');

      // Unstroked shapes take any affine transform.
      expect(run(W('<path d="M10 10h40v40z" transform="scale(3 1) skewX(10)"/>'))).not.toContain('transform');
    });

  it('leaves documents with style sheets alone and says why', () => {
    const warnings: string[] = [];

    const out = run(W(
      '<style>path{stroke-width:2}</style><path d="M10 10h40" stroke="black" transform="scale(3)"/>'
    ), {
      onWarning: (w: { code: string }) => warnings.push(w.code)
    });

    expect(out).toContain('transform="scale(3)"');
    expect(warnings).toEqual(['stylesheet']);
  });

  it('wraps nested viewports instead of baking into them', () => {
    expect(run(W(
      '<g transform="translate(5 5)"><svg x="50" y="50" width="50" height="50" viewBox="0 0 10 10">'
      + '<path d="M0 0h10v10z"/></svg></g>'
    ))).toBe(
      '<g transform="translate(5 5)"><svg x="50" y="50" width="50" height="50" viewBox="0 0 10 10">'
      + '<path d="m0 0h10v10z"/></svg></g>'
    );
  });

  it('keeps shapes with units or percentages and reports them', () => {
    const warnings: Array<{
      code: string;
      message: string;
    }> = [];

    const out = run(W(
      '<circle cx="50%" cy="50%" r="20%" fill="red"/><rect x="1em" y="10" width="20" height="20"/>'
      + '<circle cx="5" cy="5" r="5"/>'
    ), {
      onWarning: (w: { code: string; message: string }) => warnings.push(w)
    });

    expect(out).toContain('<circle cx="50%" cy="50%" r="20%" fill="red"/>');
    expect(out).toContain('<rect x="1em"');
    expect(out).toContain('<path d="m10 5A');
    expect(warnings.map((w) => w.code)).toEqual(['unsupported-value', 'unsupported-value']);
  });

  it('reads points like browsers: compact numbers, odd counts, errors keep the prefix', () => {
    const warnings: Array<{
      code: string;
      error?: PathDataError;
    }> = [];

    const out = run(W(
      '<polyline points="1e1-1e1 .5.5 7"/><polygon points="0,0 10,0 10,10 x 5"/>'
      + '<polyline points="0,0,,1,1"/>'
    ), {
      onWarning: (w: { code: string; error?: PathDataError }) => warnings.push(w)
    });

    expect(out).toBe('<path d="m10-10L.5.5"/><path d="m0 0h10v10z"/>'); // "0,0" alone draws nothing
    expect(warnings.map((w) => w.code)).toEqual(['invalid-points', 'invalid-points', 'invalid-points']);
    expect(warnings[1]!.error!.position).toBe(15);
  });

  it('expands symbols as viewports with fresh ids and keeps referenced definitions', () => {
    const source = W(
      '<use xlink:href="#s" x="10" y="20" width="40" height="20"/><use href="#s" width="40" height="40"/>'
        + '<path d="M0 0h1" fill="url(#grad)"/>',
      '<defs><symbol id="s" viewBox="0 0 10 10" preserveAspectRatio="xMinYMid meet" fill="red">'
        + '<linearGradient id="grad"><stop offset="0"/></linearGradient>'
        + '<rect id="r" width="10" height="10" fill="url(#grad)"/></symbol></defs>'
    );

    const out = body(simplifySVG(source, { flattenGroups: false, applyTransforms: false }));

    expect(out).toContain(
      '<g transform="translate(10 20)">'
      + '<svg fill="red" viewBox="0 0 10 10" preserveAspectRatio="xMinYMid meet" width="40" height="20">'
    );
    expect(out).toContain('<linearGradient id="grad-1">');
    expect(out).toContain('id="r-2" fill="url(#grad-1)"');
    expect(out).toContain('<linearGradient id="grad-3">');
    // #grad inside the symbol is still referenced from outside: the symbol stays.
    expect(out).toContain('<symbol id="s"');
    expect(new Set(out.match(/id="[^"]+"/g)).size).toBe(out.match(/id="[^"]+"/g)!.length);
  });

  it('keeps dots of zero-length subpaths and removes paths that draw nothing', () => {
    expect(run(W(
      '<path d="M50 50z M100 100l0 0" stroke="black" stroke-width="20" stroke-linecap="round"/>'
      + '<path d="M5 5"/>'
    ))).toBe('<path d="m50 50zm50 50z" stroke="black" stroke-width="20" stroke-linecap="round"/>');
  });

  it('derives the precision from the document and honours an explicit one', () => {
    const source = W(
      '<path d="M10.123456 10.123456h40.654321"/>'
      + '<path d="M1012.3456 1012.3456h4065.4321" stroke="red" transform="scale(0.01 0.011)"/>'
    );

    // viewBox 200 → 2 decimals in document units; the path that keeps its transform gets the same
    // resolution in its own units (100 times larger: 0 decimals).
    expect(run(source)).toBe(
      '<path d="m10.12 10.12h40.66"/>'
      + '<path d="m1012 1012h4066" stroke="red" transform="scale(0.01 0.011)"/>'
    );
    expect(run(source, { precision: 4 })).toContain('<path d="m10.1235 10.1235h40.6543"/>');
  });
});
