import { createScanState, PathDataError, scanPathData } from './parse.js';
import { transformArcShape } from './transform.js';
import type { ParseOptions, PathSegment } from './types.js';

export type StreamTransform = (segment: PathSegment) => PathSegment | PathSegment[];

/** Converts relative segments to absolute ones while they stream through. */
function absolutize(): StreamTransform {
  // Current point and start of the current subpath.
  let x = 0;
  let y = 0;
  let sx = 0;
  let sy = 0;

  return (segment) => {
    if (segment.type === 'Z') {
      x = sx;
      y = sy;
      return segment;
    }

    const s = { ...segment };
    if (s.relative) {
      if (s.type === 'C' || s.type === 'Q') {
        s.x1 += x;
        s.y1 += y;
      }
      if (s.type === 'C' || s.type === 'S') {
        s.x2 += x;
        s.y2 += y;
      }
      if (s.type !== 'V') s.x += x;
      if (s.type !== 'H') s.y += y;
      s.relative = false;
    }

    if (s.type !== 'V') x = s.x;
    if (s.type !== 'H') y = s.y;
    if (s.type === 'M') {
      sx = x;
      sy = y;
    }
    return s;
  };
}

/** Scales coordinates; arcs get the radii and rotation of their scaled ellipse (as applyMatrixToSegments). */
function scaling(sx: number, sy: number): StreamTransform {
  const matrix = [sx, 0, 0, sy, 0, 0];

  return (segment) => {
    if (segment.type === 'Z') {
      return segment;
    }

    const s = { ...segment } as Record<string, number | boolean | string>;

    for (const key of ['x', 'x1', 'x2'] as const) {
      if (key in s) {
        (s[key] as number) *= sx;
      }
    }

    for (const key of ['y', 'y1', 'y2'] as const) {
      if (key in s) {
        (s[key] as number) *= sy;
      }
    }

    if (segment.type === 'A') {
      const shape = transformArcShape(segment, matrix);

      // A singular scale flattens the arc into a line between the scaled end points.
      return shape === null
        ? { type: 'L', relative: segment.relative, x: s.x as number, y: s.y as number }
        : { ...(s as typeof segment), ...shape };
    }
    return s as PathSegment;
  };
}

/**
 * Incremental path data parser. `write()` returns the segments completed by a chunk; a number at the
 * very end of a chunk is held back because the next chunk may continue it. `finish()` flushes the rest.
 *
 * ```ts
 * const parser = new SVGDStreamParser().toAbs();
 * for await (const chunk of stream) handle(parser.write(chunk));
 * handle(parser.finish());
 * ```
 */
export class SVGDStreamParser {
  private buffer = '';
  /** Characters of the stream before `buffer` (for error positions). */
  private offset = 0;
  /** An error was recovered from; the rest of the stream is ignored. */
  private failed = false;
  private readonly state = createScanState();
  private readonly transforms: StreamTransform[] = [];

  constructor(private readonly options: ParseOptions = {}) {}

  /** Adds a per-segment transform; transforms run in the order they were added. */
  transform(fn: StreamTransform): this {
    this.transforms.push(fn);
    return this;
  }

  toAbs(): this {
    return this.transform(absolutize());
  }

  scale(sx: number, sy = sx): this {
    return this.transform(scaling(sx, sy));
  }

  write(chunk: string): PathSegment[] {
    if (this.failed) return [];
    return this.run(this.buffer + chunk, false);
  }

  /**
   * Parses what is left. An unfinished command throws a `PathDataError` positioned at the end of the
   * stream; with `recover: true` it goes to `onError` instead, as does any earlier error (after which
   * further input is ignored, as browsers stop rendering at the first error).
   */
  finish(): PathSegment[] {
    if (this.failed) return [];

    const out = this.run(this.buffer, true);
    if (this.state.pending && !this.failed) {
      const command = String.fromCharCode(this.state.command);
      this.handle(new PathDataError(`Unexpected end of path data after ${command}`, this.offset));
    }
    return out;
  }

  private handle(error: PathDataError): void {
    if (!this.options.recover) throw error;
    this.failed = true;
    this.options.onError?.(error);
  }

  private run(input: string, final: boolean): PathSegment[] {
    const parsed: PathSegment[] = [];
    let rest = 0;

    try {
      rest = scanPathData(input, 0, final, this.state, parsed, this.options.strict, this.offset);
    } catch (error) {
      if (!(error instanceof PathDataError)) throw error;
      this.buffer = '';
      this.handle(error);
      rest = input.length;
    }

    // Keep the unparsed tail for the next chunk.
    if (!this.failed) {
      this.buffer = final ? '' : input.slice(rest);
      this.offset += final ? input.length : rest;
    }

    if (this.transforms.length === 0) return parsed;

    let out = parsed;
    for (const fn of this.transforms) {
      const next: PathSegment[] = [];
      for (const segment of out) {
        const result = fn(segment);
        if (Array.isArray(result)) {
          next.push(...result);
        } else {
          next.push(result);
        }
      }
      out = next;
    }
    return out;
  }
}
