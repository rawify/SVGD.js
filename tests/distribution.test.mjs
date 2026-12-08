// Tests the built files in dist/ the way consumers load them (run `npm run build` first).
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const dist = new URL('../dist/', import.meta.url);

describe('distribution', () => {
  it('exports the ES module entry points', async () => {
    const svgd = await import('../dist/svgd.js');
    const document = await import('../dist/document.js');

    expect(new svgd.SVGD('M0 0H100V50Z').toString()).toBe('m0 0h100v50z');
    expect(svgd.default).toBe(svgd.SVGD);
    expect(typeof document.simplifySVG).toBe('function');
  });

  it('exports the CommonJS entry points', () => {
    const svgd = require('../dist/svgd.cjs');
    const document = require('../dist/document.cjs');

    expect(new svgd.SVGD('M0 0H100V50Z').toString()).toBe('m0 0h100v50z');
    expect(typeof svgd.parsePathData).toBe('function');
    expect(typeof document.simplifySVG).toBe('function');
  });

  it('resolves the package exports by name', async () => {
    const esm = await import('@rawify/svgd');
    const cjs = require('@rawify/svgd');
    const document = require('@rawify/svgd/document');

    expect(esm.SVGD).toBeTypeOf('function');
    expect(cjs.SVGD).toBeTypeOf('function');
    expect(document.simplifySVG).toBeTypeOf('function');
  });

  it('exposes a browser global in the minified bundle', () => {
    const source = readFileSync(new URL('svgd.min.js', dist), 'utf8');
    const context = vm.createContext({});

    vm.runInContext(source, context);

    expect(new context.SVGD.SVGD('M0 0L10 10').toString()).toBe('m0 0 10 10');
    expect(source.startsWith('/**\n * @license SVGD v')).toBe(true);
  });

  it('carries the license header in every build', () => {
    for (const file of ['svgd.js', 'svgd.cjs', 'document.js', 'document.cjs']) {
      expect(readFileSync(new URL(file, dist), 'utf8')).toContain('@license SVGD v');
    }
  });
});
