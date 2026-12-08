import { toAbsoluteSegments } from './transform.js';
import type { PathSegment, Point, ReverseOptions } from './types.js';

type DrawSeg = Exclude<PathSegment, { type: 'M' | 'Z' }>;

type DrawRecord = {
  from: Point;
  seg: DrawSeg;
  to: Point;
};

type Subpath = {
  start: Point;
  closed: boolean;
  segments: DrawRecord[];
};

function reverseSegment(seg: DrawSeg, from: Point, preserveShorthand: boolean): DrawSeg {
  switch (seg.type) {
    case 'L':
      if (preserveShorthand && seg.y === from.y) {
        return { type: 'H', relative: false, x: from.x };
      }
      if (preserveShorthand && seg.x === from.x) {
        return { type: 'V', relative: false, y: from.y };
      }
      return { type: 'L', relative: false, x: from.x, y: from.y };
    case 'H':
    case 'V':
      return { type: 'L', relative: false, x: from.x, y: from.y };
    case 'C':
      return {
        type: 'C',
        relative: false,
        x1: seg.x2,
        y1: seg.y2,
        x2: seg.x1,
        y2: seg.y1,
        x: from.x,
        y: from.y
      };
    case 'S':
      throw new Error('Internal reverse error: unexpanded smooth cubic segment');
    case 'Q':
      return { type: 'Q', relative: false, x1: seg.x1, y1: seg.y1, x: from.x, y: from.y };
    case 'T':
      throw new Error('Internal reverse error: unexpanded smooth quadratic segment');
    case 'A':
      return {
        ...seg,
        relative: false,
        x: from.x,
        y: from.y,
        sweep: seg.sweep === 1 ? 0 : 1
      };
  }
}

function splitSubpaths(segments: readonly PathSegment[]): Subpath[] {
  const absolute = toAbsoluteSegments(segments, { expandShorthand: true });
  const subpaths: Subpath[] = [];
  let current: Subpath | null = null;
  let point: Point = { x: 0, y: 0 };

  const finish = (): void => {
    if (current) {
      subpaths.push(current);
    }
    current = null;
  };

  for (const segment of absolute) {
    if (segment.type === 'M') {
      finish();
      point = { x: segment.x, y: segment.y };
      current = { start: { ...point }, closed: false, segments: [] };
      continue;
    }

    // Drawing without a leading moveto starts a subpath at the current point.
    if (!current) {
      current = { start: { ...point }, closed: false, segments: [] };
    }

    if (segment.type === 'Z') {
      current.closed = true;
      point = { ...current.start };
      finish();
      continue;
    }

    const from = { ...point };
    const to = segment.type === 'H'
      ? { x: segment.x, y: point.y }
      : segment.type === 'V'
        ? { x: point.x, y: segment.y }
        : { x: segment.x, y: segment.y };
    current.segments.push({ from, seg: segment, to });
    point = to;
  }

  finish();
  return subpaths;
}

function restoreShorthands(segments: PathSegment[]): PathSegment[] {
  const output: PathSegment[] = [];
  let current: Point = { x: 0, y: 0 };
  let start: Point = { x: 0, y: 0 };
  let previousType: PathSegment['type'] | null = null;
  let cubicControl: Point | null = null;
  let quadraticControl: Point | null = null;

  for (const segment of segments) {
    if (segment.type === 'M') {
      output.push(segment);
      current = start = { x: segment.x, y: segment.y };
      previousType = 'M';
      cubicControl = null;
      quadraticControl = null;
      continue;
    }

    if (segment.type === 'Z') {
      output.push(segment);
      current = { ...start };
      previousType = 'Z';
      cubicControl = null;
      quadraticControl = null;
      continue;
    }

    if (segment.type === 'C') {
      // Only a control that mirrors the previous cubic's second control can become S.
      const reflected: Point | null = cubicControl
        && (previousType === 'C' || previousType === 'S')
        ? { x: 2 * current.x - cubicControl.x, y: 2 * current.y - cubicControl.y }
        : null;
      if (reflected && reflected.x === segment.x1 && reflected.y === segment.y1) {
        output.push({
          type: 'S',
          relative: false,
          x2: segment.x2,
          y2: segment.y2,
          x: segment.x,
          y: segment.y
        });
        previousType = 'S';
      } else {
        output.push(segment);
        previousType = 'C';
      }
      cubicControl = { x: segment.x2, y: segment.y2 };
      quadraticControl = null;
      current = { x: segment.x, y: segment.y };
      continue;
    }

    if (segment.type === 'Q') {
      const reflected: Point | null = quadraticControl
        && (previousType === 'Q' || previousType === 'T')
        ? { x: 2 * current.x - quadraticControl.x, y: 2 * current.y - quadraticControl.y }
        : null;
      if (reflected && reflected.x === segment.x1 && reflected.y === segment.y1) {
        output.push({ type: 'T', relative: false, x: segment.x, y: segment.y });
        previousType = 'T';
      } else {
        output.push(segment);
        previousType = 'Q';
      }
      quadraticControl = { x: segment.x1, y: segment.y1 };
      cubicControl = null;
      current = { x: segment.x, y: segment.y };
      continue;
    }

    output.push(segment);
    current = segment.type === 'H'
      ? { x: segment.x, y: current.y }
      : segment.type === 'V'
        ? { x: current.x, y: segment.y }
        : { x: segment.x, y: segment.y };
    previousType = segment.type;
    cubicControl = null;
    quadraticControl = null;
  }

  return output;
}

/**
 * Reverses the drawing direction of every subpath exactly (curves and arcs included).
 *
 * A closed subpath is traced backwards from the end point of its last segment, so it may start at a
 * different vertex than before; markers and the dash phase follow the new start.
 *
 * Takes options (`{ preserveSubpathOrder, preserveShorthand }`, both default `true`); the older
 * positional form `reversePath(segments, preserveSubpathOrder, preserveShorthand)` still works.
 */
export function reversePath(segments: readonly PathSegment[], options?: ReverseOptions): PathSegment[];
export function reversePath(
  segments: readonly PathSegment[],
  preserveSubpathOrder?: boolean,
  preserveShorthand?: boolean
): PathSegment[];
export function reversePath(
  segments: readonly PathSegment[],
  options: ReverseOptions | boolean = {},
  shorthand = true
): PathSegment[] {
  const preserveSubpathOrder = typeof options === 'boolean'
    ? options
    : options.preserveSubpathOrder ?? true;
  const preserveShorthand = typeof options === 'boolean'
    ? shorthand
    : options.preserveShorthand ?? true;

  const subpaths = splitSubpaths(segments);
  const ordered = preserveSubpathOrder ? subpaths : [...subpaths].reverse();
  const output: PathSegment[] = [];

  for (const subpath of ordered) {
    if (subpath.segments.length === 0) {
      output.push({ type: 'M', relative: false, x: subpath.start.x, y: subpath.start.y });
      if (subpath.closed) {
        output.push({ type: 'Z' });
      }
      continue;
    }

    const end = subpath.segments.at(-1)!.to;
    const reversed: PathSegment[] = [
      { type: 'M', relative: false, x: end.x, y: end.y }
    ];
    for (let index = subpath.segments.length - 1; index >= 0; index -= 1) {
      const record = subpath.segments[index]!;
      reversed.push(reverseSegment(record.seg, record.from, preserveShorthand));
    }
    if (subpath.closed) {
      reversed.push({ type: 'Z' });
    }

    output.push(...(preserveShorthand ? restoreShorthands(reversed) : reversed));
  }

  return output;
}