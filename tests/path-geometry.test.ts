import { describe, expect, it } from 'vitest';
import { parsePathGeometry, SVGD } from '../src/index.js';

describe('parsePathGeometry', () => {
  it('resolves relative, implicit, horizontal, vertical, and close commands', () => {
    expect(parsePathGeometry('m10 20 5 0h5v10z')).toEqual([
      { type: 'move', end: { x: 10, y: 20 } },
      { type: 'line', start: { x: 10, y: 20 }, end: { x: 15, y: 20 }, close: false },
      { type: 'line', start: { x: 15, y: 20 }, end: { x: 20, y: 20 }, close: false },
      { type: 'line', start: { x: 20, y: 20 }, end: { x: 20, y: 30 }, close: false },
      { type: 'line', start: { x: 20, y: 30 }, end: { x: 10, y: 20 }, close: true }
    ]);
  });

  it('expands smooth cubic and quadratic controls exactly', () => {
    const geometry = parsePathGeometry(
      'M10 10C20 20 40 20 50 10S80 0 90 10Q100 20 110 10T130 10'
    );

    expect(geometry[2]).toMatchObject({
      type: 'cubic',
      start: { x: 50, y: 10 },
      control1: { x: 60, y: 0 },
      control2: { x: 80, y: 0 },
      end: { x: 90, y: 10 }
    });
    expect(geometry[4]).toMatchObject({
      type: 'quadratic',
      start: { x: 110, y: 10 },
      control: { x: 120, y: 0 },
      end: { x: 130, y: 10 }
    });
  });

  it('annotates arcs and resets smooth reflection after them', () => {
    const geometry = parsePathGeometry(
      'M0 0C5 0 10 5 15 5A10 5 0 0 1 35 5S40 10 45 5A0 5 0 0 1 50 5'
    );
    const arc = geometry[2];
    const cubic = geometry[3];
    const degenerate = geometry[4];

    expect(arc).toMatchObject({
      type: 'arc', start: { x: 15, y: 5 }, end: { x: 35, y: 5 }, rx: 10, ry: 5
    });
    if (arc?.type === 'arc') {
      expect(arc.center).toMatchObject({ cx: 25, cy: 5, rx: 10, ry: 5 });
    }
    expect(cubic).toMatchObject({ type: 'cubic', control1: { x: 35, y: 5 } });
    expect(degenerate).toMatchObject({ type: 'arc', center: null });
  });

  it('optionally applies pending fluent transforms', () => {
    const path = new SVGD('M0 0L10 0').translate(5, 3);

    expect(path.toGeometry().at(-1)).toMatchObject({
      start: { x: 5, y: 3 }, end: { x: 15, y: 3 }
    });
    expect(path.toGeometry(false).at(-1)).toMatchObject({
      start: { x: 0, y: 0 }, end: { x: 10, y: 0 }
    });
  });
});