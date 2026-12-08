import { getArcCenterParameters } from './arc.js';
import { parsePathData } from './parse.js';
import { toAbsoluteSegments } from './transform.js';
import type { PathGeometrySegment, PathSegment, Point } from './types.js';

export function parsePathGeometry(
  path: string | readonly PathSegment[]
): PathGeometrySegment[] {
  const source = typeof path === 'string' ? parsePathData(path, { strict: true }) : path;
  const absolute = toAbsoluteSegments(source, { expandShorthand: true });

  const output: PathGeometrySegment[] = [];
  let current: Point = { x: 0, y: 0 };
  let subpathStart: Point = { x: 0, y: 0 };

  for (const segment of absolute) {
    const start = { ...current };
    switch (segment.type) {
      case 'M':
        current = { x: segment.x, y: segment.y };
        subpathStart = { ...current };
        output.push({ type: 'move', end: { ...current } });
        break;
      case 'L':
        current = { x: segment.x, y: segment.y };
        output.push({ type: 'line', start, end: { ...current }, close: false });
        break;
      case 'C':
        current = { x: segment.x, y: segment.y };
        output.push({
          type: 'cubic',
          start,
          control1: { x: segment.x1, y: segment.y1 },
          control2: { x: segment.x2, y: segment.y2 },
          end: { ...current }
        });
        break;
      case 'Q':
        current = { x: segment.x, y: segment.y };
        output.push({
          type: 'quadratic',
          start,
          control: { x: segment.x1, y: segment.y1 },
          end: { ...current }
        });
        break;
      case 'A':
        current = { x: segment.x, y: segment.y };
        output.push({
          type: 'arc',
          start,
          end: { ...current },
          rx: segment.rx,
          ry: segment.ry,
          xAxisRotation: segment.xAxisRotation,
          largeArc: segment.largeArc,
          sweep: segment.sweep,
          center: getArcCenterParameters(segment, start)
        });
        break;
      case 'Z':
        current = { ...subpathStart };
        output.push({ type: 'line', start, end: { ...current }, close: true });
        break;
      default:
        break;
    }
  }

  return output;
}
