import { commandLetter, encodePathData, roundTo, segmentValues } from './format.js';
import { parsePathData } from './parse.js';
import { applyMatrixToSegments, calculateBounds } from './transform.js';
import type {
  CoordinateBoundsInput,
  NormalizeCoordinatesOptions,
  NormalizedPathCommand,
  PathBounds,
  PathSegment
} from './types.js';

function boundsFromInput(input: CoordinateBoundsInput): PathBounds {
  let values: number[];
  if (typeof input === 'string') {
    values = input.trim().split(/[\s,]+/).map(Number);
  } else if ('minX' in input) {
    values = [input.minX, input.minY, input.maxX, input.maxY];
  } else if ('width' in input) {
    values = [input.x, input.y, input.x + input.width, input.y + input.height];
  } else {
    values = [...input];
  }

  const [minX = NaN, minY = NaN, maxX = NaN, maxY = NaN] = values;
  if (values.length !== 4 || ![minX, minY, maxX, maxY].every(Number.isFinite)) {
    throw new TypeError('bounds must contain four finite numbers: minX minY maxX maxY');
  }
  if (maxX < minX || maxY < minY) {
    throw new RangeError('bounds maxima must not be smaller than minima');
  }

  return { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY };
}

/**
 * Maps the path from `bounds` (default: its exact bounding box) onto `[min, max]` on both axes,
 * per axis independently. Returns absolute segments.
 */
export function normalizeCoordinateSegments(
  path: string | readonly PathSegment[],
  options: NormalizeCoordinatesOptions = {}
): PathSegment[] {
  const source = typeof path === 'string' ? parsePathData(path) : path;
  const box = options.bounds ? boundsFromInput(options.bounds) : calculateBounds(source);
  const min = options.min ?? 0;
  const max = options.max ?? 1;
  if (!Number.isFinite(min) || !Number.isFinite(max)) {
    throw new TypeError('min and max must be finite numbers');
  }

  // A degenerate axis (zero extent) collapses onto `min` instead of dividing by zero.
  const sx = box.width === 0 ? 0 : (max - min) / box.width;
  const sy = box.height === 0 ? 0 : (max - min) / box.height;

  return applyMatrixToSegments(source, [sx, 0, 0, sy, min - box.minX * sx, min - box.minY * sy]);
}

/**
 * Like `normalizeCoordinateSegments`, serialized with `precision` decimals (default 4) or as a command
 * list.
 */
export function normalizePathCoordinates(
  path: string | readonly PathSegment[],
  options: NormalizeCoordinatesOptions & { asList: true }
): NormalizedPathCommand[];
export function normalizePathCoordinates(
  path: string | readonly PathSegment[],
  options?: NormalizeCoordinatesOptions & { asList?: false }
): string;
export function normalizePathCoordinates(
  path: string | readonly PathSegment[],
  options: NormalizeCoordinatesOptions & { asList?: boolean } = {}
): string | NormalizedPathCommand[] {
  const precision = Math.max(0, Math.floor(options.precision ?? 4));
  const segments = normalizeCoordinateSegments(path, options);
  if (!options.asList) return encodePathData(segments, precision);

  return segments.map((s) => [
    commandLetter(s),
    ...segmentValues(s).map((v) => roundTo(v, precision))
  ]);
}
