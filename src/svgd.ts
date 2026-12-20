import UnifiedTransform from 'unifiedtransform';
import { encodePathData, commandLetter, roundTo, segmentValues } from './format.js';
import {
  closestPointOnPath,
  curvatureAtParameter,
  getPointAtLength,
  getPropertiesAtLength,
  getSegmentOfPoint,
  getTotalLength,
  isPathContainedInPath,
  isPointInPath,
  isPointInStroke,
  normalAtParameter,
  parameterAtLength,
  pathArea,
  pathIntersections,
  pointAtParameter,
  tangentAtParameter
} from './geometry.js';
import { createInterpolator, interpolatePaths } from './interpolate.js';
import { arcsToCubics, normalizeLineCommands, normalizeToCubic, sanitizePathSegments } from './normalize.js';
import { flattenPath } from './flatten.js';
import { detectLineArcs, linesToArcs } from './lines-to-arcs.js';
import type { LineArc, LinesToArcsOptions } from './lines-to-arcs.js';
import { optimizePathData } from './optimize.js';
import { parsePathData } from './parse.js';
import { parsePathGeometry } from './path-geometry.js';
import { reversePath } from './reverse.js';
import { detectPathShape } from './shape-detection.js';
import { shapeToPathSegments } from './shapes.js';
import {
  applyMatrixToSegments,
  calculateBounds,
  isIdentity,
  toAbsoluteSegments,
  toRelativeSegments
} from './transform.js';
import { fitBoundsToViewBox, parseViewBox, resolveOrigin } from './viewbox.js';
import { normalizeCoordinateSegments } from './coordinates.js';
import type {
  DetectShapeOptions,
  FitToBoxOptions,
  GeometryOptions,
  InterpolateOptions,
  NormalizeCoordinatesOptions,
  NormalizeLineCommandsOptions,
  OptimizeOptions,
  ParseOptions,
  PathBounds,
  PathClosestPoint,
  PathGeometrySegment,
  PathIntersection,
  PathLengthProperties,
  PathSegment,
  Point,
  PointTuple,
  ReverseOptions,
  SamplingOptions,
  SegmentCallback,
  ShapeInput,
  ToPathOptions,
  TransformStringOptions,
  ViewBox,
  ViewBoxInput
} from './types.js';

export type SVGDOptions = ParseOptions & {
  /** Decimal places for `toPathData`, `toString` and `toArray` (`toString` defaults to `'auto'`). */
  precision?: number;
};

type PathSource = string | readonly PathSegment[] | SVGD;

/** The six matrix entries of a DOMMatrix (or any object with them). */
type DOMMatrixLike = {
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
};

const DEFAULT_PRECISION = 6;

function checkPrecision(precision: number): void {
  if (!Number.isInteger(precision) || precision < 0 || precision > 20) {
    throw new RangeError('Precision must be an integer between 0 and 20');
  }
}

function roundSegment(segment: PathSegment, precision: number): PathSegment {
  if (segment.type === 'Z') return segment;

  const out = { ...segment } as Record<string, unknown>;

  for (const key in out) {
    const value = out[key];

    // Arc flags stay 0/1; the rotation angle keeps two extra digits (its error grows with the radius).
    if (typeof value === 'number' && key !== 'largeArc' && key !== 'sweep') {
      out[key] = roundTo(value, key === 'xAxisRotation' ? precision + 2 : precision);
    }
  }
  return out as PathSegment;
}

/**
 * A path with a lazy transform stack. Transforms (`translate`, `rotate`, …) accumulate in one matrix
 * and are applied when geometry is read or written; structural methods (`abs`, `reverse`, …) change
 * the segments directly. Every mutating method returns `this`.
 */
export class SVGD {
  segments: PathSegment[];
  opts: SVGDOptions;
  /**
   * The pending transforms. Typed through the constructor's instance type, which the dependency's
   * ES module and CommonJS declarations both provide (its CommonJS default export is no type).
   */
  transformation: InstanceType<typeof UnifiedTransform> = new UnifiedTransform();

  constructor(path: PathSource = '', opts: SVGDOptions = {}) {
    this.opts = { ...opts };

    if (path instanceof SVGD) {
      this.segments = path.getSegments();
      this.transformation.applyMatrix([...path.transformation.matrix]);
      this.opts = { ...path.opts, ...opts };
    } else {
      this.segments = typeof path === 'string'
        ? parsePathData(path, opts)
        : path.map((s) => ({ ...s }));
    }
  }

  // ------------------------------------------------------------------ construction

  static parse(path: string, options: ParseOptions = {}): PathSegment[] {
    return parsePathData(path, options);
  }

  /** A copy of an instance, or a new instance from path data. */
  static from(source: PathSource): SVGD {
    return new SVGD(source);
  }

  static fromShape(shape: ShapeInput): SVGD {
    return new SVGD(shapeToPathSegments(shape));
  }

  static Rect(x: number, y: number, width: number, height: number, rx?: number, ry?: number): SVGD {
    return SVGD.fromShape({
      type: 'rect',
      x,
      y,
      width,
      height,
      ...(rx === undefined ? {} : { rx }),
      ...(ry === undefined ? {} : { ry })
    });
  }

  static Circle(cx: number, cy: number, r: number): SVGD {
    return SVGD.fromShape({ type: 'circle', cx, cy, r });
  }

  static Ellipse(cx: number, cy: number, rx: number, ry: number): SVGD {
    return SVGD.fromShape({ type: 'ellipse', cx, cy, rx, ry });
  }

  static Line(x1: number, y1: number, x2: number, y2: number): SVGD {
    return SVGD.fromShape({ type: 'line', x1, y1, x2, y2 });
  }

  /** Polyline; `radius` rounds the inner corners with circular arcs. */
  static Polyline(points: readonly PointTuple[], radius?: number): SVGD {
    return SVGD.fromShape({ type: 'polyline', points, ...(radius === undefined ? {} : { radius }) });
  }

  /** Closed polygon; `radius` rounds every corner with circular arcs. */
  static Polygon(points: readonly PointTuple[], radius?: number): SVGD {
    return SVGD.fromShape({ type: 'polygon', points, ...(radius === undefined ? {} : { radius }) });
  }

  /** Interpolates between two paths of the same structure (transforms applied). */
  static interpolate(a: PathSource, b: PathSource, t = 0.5): SVGD {
    return new SVGD(interpolatePaths(SVGD.from(a).resolve(), SVGD.from(b).resolve(), t));
  }

  /** Interpolation along a sequence of paths, e.g. for animation frames. */
  static interpolator(paths: readonly PathSource[], options: InterpolateOptions = {}): (t: number) => SVGD {
    const at = createInterpolator(paths.map((p) => SVGD.from(p).resolve()), options);

    return (t) => new SVGD(at(t));
  }

  // ------------------------------------------------------------------ access

  parse(path: string): this {
    this.segments = parsePathData(path, this.opts);
    return this;
  }

  /** A copy of the (untransformed) segments. */
  getSegments(): PathSegment[] {
    return this.segments.map((s) => ({ ...s }));
  }

  clone(): SVGD {
    return new SVGD(this);
  }

  /** Absolute segments with pending transforms applied (shorthands expanded when transformed). */
  private resolve(applyTransforms = true, expandShorthand = false): PathSegment[] {
    const m = this.transformation.matrix;

    if (!applyTransforms || isIdentity(m)) {
      return toAbsoluteSegments(this.segments, { expandShorthand });
    }
    return applyMatrixToSegments(this.segments, m);
  }

  // ------------------------------------------------------------------ structure

  abs(expandShorthand = false): this {
    this.segments = toAbsoluteSegments(this.segments, { expandShorthand });
    return this;
  }

  rel(expandShorthand = false): this {
    this.segments = toRelativeSegments(toAbsoluteSegments(this.segments, { expandShorthand }));
    return this;
  }

  /** Expands H/V/S/T into L/C/Q (absolute). */
  unshort(): this {
    return this.abs(true);
  }

  /**
   * Replaces arcs by cubics: one per quarter turn, or with `tolerance` as few as stay within that
   * distance of the arc (in path units, before pending transforms).
   */
  unarc(tolerance?: number): this {
    this.segments = arcsToCubics(this.segments, tolerance);
    return this;
  }

  /**
   * Replaces curves and arcs by line segments within `tolerance` (a proven bound) of the drawing.
   * Pending transforms are applied first, so the tolerance is measured in output units.
   */
  flatten(tolerance: number): this {
    this.segments = flattenPath(this.resolve(), tolerance);
    return this.resetTransform();
  }

  /**
   * Turns runs of line segments that follow a circle (polygonized circles from Gerber, DXF or CAD exports)
   * back into circular arcs, within `tolerance` (a proven bound) of the drawing. Pending transforms are
   * applied first, so the tolerance is measured in output units. Never part of `toString()`/`optimize()`.
   */
  linesToArcs(tolerance: number, options: LinesToArcsOptions = {}): this {
    this.segments = linesToArcs(this.resolve(), tolerance, options);
    return this.resetTransform();
  }

  /** The circles and arcs `linesToArcs` would create, with least-squares centers and radii (output units). */
  detectLineArcs(tolerance: number, options: LinesToArcsOptions = {}): LineArc[] {
    return detectLineArcs(this.resolve(), tolerance, options);
  }

  /** Everything to M/C/Z; `tolerance` as for `unarc`. */
  normalizeToCubic(tolerance?: number): this {
    this.segments = normalizeToCubic(this.segments, tolerance);
    return this;
  }

  normalizeLines(options: NormalizeLineCommandsOptions = {}): this {
    this.segments = normalizeLineCommands(this.segments, options);
    return this;
  }

  /** Removes segments without geometry (within `epsilon` of the drawing size, see `sanitizePathSegments`). */
  sanitize(epsilon = 1e-9): this {
    this.segments = sanitizePathSegments(this.segments, epsilon);
    return this;
  }

  /** Maps the path onto `[min, max]` per axis; see `normalizeCoordinateSegments`. */
  normalizeCoordinates(options: NormalizeCoordinatesOptions = {}): this {
    this.segments = normalizeCoordinateSegments(this.resolve(), options);
    return this.resetTransform();
  }

  reverse(options: ReverseOptions = {}): this {
    this.segments = reversePath(this.segments, options);
    return this;
  }

  /**
   * Calls `fn` for every segment with its absolute start point. The callback may mutate the segment,
   * return replacements, or return `[]` to delete it. Pending transforms are applied first unless
   * `keepTransformsLazy` is set.
   */
  iterate(fn: SegmentCallback, keepTransformsLazy = false): this {
    if (!keepTransformsLazy && !isIdentity(this.transformation.matrix)) {
      this.applyTransforms();
    }

    const out: PathSegment[] = [];

    // Current point and subpath start, advanced over what the callback emits
    let x = 0;
    let y = 0;
    let startX = 0;
    let startY = 0;

    this.segments.forEach((original, index) => {
      const segment = { ...original };
      const result = fn(segment, index, x, y);
      const emitted = Array.isArray(result) ? result : [result ?? segment];

      for (const s of emitted) {
        out.push(s);

        if (s.type === 'Z') {
          x = startX;
          y = startY;
          continue;
        }

        if (s.type !== 'V') {
          x = s.relative ? x + s.x : s.x;
        }

        if (s.type !== 'H') {
          y = s.relative ? y + s.y : s.y;
        }

        if (s.type === 'M') {
          startX = x;
          startY = y;
        }
      }
    });

    this.segments = out;
    return this;
  }

  /** Splits into one instance per subpath (transforms are kept). */
  split(): SVGD[] {
    const parts: PathSegment[][] = [];
    let x = 0;
    let y = 0;

    for (const s of toAbsoluteSegments(this.segments)) {
      // A new part starts at a moveto, or after a closepath (then at the subpath start it returned to).
      if (s.type === 'M' || parts.length === 0 || parts.at(-1)!.at(-1)?.type === 'Z') {
        parts.push(s.type === 'M' ? [] : [{ type: 'M', relative: false, x, y }]);
      }
      parts.at(-1)!.push(s);

      if (s.type === 'M') {
        x = s.x;
        y = s.y;
      }
    }

    return parts.map((segments) => {
      const part = new SVGD(segments, this.opts);

      part.transformation.applyMatrix([...this.transformation.matrix]);
      return part;
    });
  }

  // ------------------------------------------------------------------ transforms (lazy)

  translate(x: number, y = 0): this {
    this.transformation.translate(x, y);
    return this;
  }

  scale(sx: number, sy = sx): this {
    this.transformation.scale(sx, sy);
    return this;
  }

  /** Rotates by `angle` degrees around the origin or `(x, y)`. */
  rotate(angle: number, x?: number, y?: number): this {
    this.transformation.rotate(angle, x, y);
    return this;
  }

  skewX(degrees: number): this {
    this.transformation.skewX(degrees);
    return this;
  }

  skewY(degrees: number): this {
    this.transformation.skewY(degrees);
    return this;
  }

  /** Multiplies the transform by `[a, b, c, d, e, f]` or a DOMMatrix-like object. */
  matrix(m: readonly number[] | DOMMatrixLike): this {
    const values: unknown[] = Array.isArray(m)
      ? [...m]
      : m !== null && typeof m === 'object'
        ? (['a', 'b', 'c', 'd', 'e', 'f'] as const).map((k) => (m as Record<string, unknown>)[k])
        : [];

    if (values.length !== 6 || !values.every((v) => typeof v === 'number' && Number.isFinite(v))) {
      throw new TypeError(
        'matrix() expects six finite numbers [a, b, c, d, e, f] or an object with finite a–f'
      );
    }

    this.transformation.applyMatrix(values as number[]);
    return this;
  }

  /** Mirrors at the vertical line x = axisX. */
  reflectX(axisX = 0): this {
    return this.matrix([-1, 0, 0, 1, 2 * axisX, 0]);
  }

  /** Mirrors at the horizontal line y = axisY. */
  reflectY(axisY = 0): this {
    return this.matrix([1, 0, 0, -1, 0, 2 * axisY]);
  }

  /** Applies an SVG/CSS transform string such as `"rotate(45) translate(10 0)"`. */
  transform(spec: string, options: TransformStringOptions = {}): this {
    if (!options.viewBox) {
      this.transformation.transform(spec);
      return this;
    }

    // Transform around the origin given relative to the viewBox: move it to 0,0 and back.
    const o = resolveOrigin(parseViewBox(options.viewBox), options.origin);

    this.transformation.translate(o.x, o.y);
    this.transformation.transform(spec);
    this.transformation.translate(-o.x, -o.y);
    return this;
  }

  resetTransform(): this {
    this.transformation = new UnifiedTransform();
    return this;
  }

  /** Bakes pending transforms into the segments. */
  applyTransforms(): this {
    if (!isIdentity(this.transformation.matrix)) {
      this.segments = this.resolve(true, true);
    }
    return this.resetTransform();
  }

  /** Scales and moves the path into a box; see `FitToBoxOptions`. Applies pending transforms. */
  fitToBox(target: ViewBoxInput, options: FitToBoxOptions = {}): this {
    const resolved = this.resolve(true, true);
    const fit = fitBoundsToViewBox(calculateBounds(resolved), target, options);

    this.segments = applyMatrixToSegments(resolved, fit);
    return this.resetTransform();
  }

  /**
   * `fitToBox` with compact arguments: a box and options, four numbers and options, or a
   * `preserveAspectRatio`-style string such as `"0 0 24 24 meet xMidYMid"`.
   */
  inbox(target: ViewBoxInput, options?: FitToBoxOptions): this;
  inbox(x: number, y: number, width: number, height: number, options?: FitToBoxOptions): this;
  inbox(
    target: ViewBoxInput | number,
    a?: FitToBoxOptions | number,
    width?: number,
    height?: number,
    options?: FitToBoxOptions
  ): this {
    // `a` is the options in the box form and y in the four-number form.
    if (typeof target !== 'number') {
      return this.fitToBox(target, (a as FitToBoxOptions | undefined) ?? {});
    }

    if (typeof a !== 'number' || width === undefined || height === undefined) {
      throw new TypeError('inbox(x, y, width, height) requires four numbers');
    }
    return this.fitToBox({ x: target, y: a, width, height }, options ?? {});
  }

  /** Moves the path so its (transformed) bounding box starts at the origin. */
  trim(): this {
    const box = this.bbox();
    const [a, b, c, d, e, f] = this.transformation.matrix as [number, number, number, number, number, number];

    // The shift happens after the pending transforms, so it is added to the translation part.
    this.transformation = new UnifiedTransform();
    this.transformation.applyMatrix([a, b, c, d, e - box.minX, f - box.minY]);

    return this;
  }

  // ------------------------------------------------------------------ measurement

  /** Exact bounding box. */
  bbox(applyTransforms = true): PathBounds {
    return calculateBounds(this.resolve(applyTransforms, true));
  }

  getViewBox(applyTransforms = true): ViewBox {
    const b = this.bbox(applyTransforms);

    return { x: b.minX, y: b.minY, width: b.width, height: b.height };
  }

  /** `"x y width height"` of the bounding box, rounded to `precision` decimals. */
  getViewBoxString(
    precision = this.opts.precision ?? DEFAULT_PRECISION,
    applyTransforms = true
  ): string {
    const v = this.getViewBox(applyTransforms);

    return [v.x, v.y, v.width, v.height].map((n) => String(roundTo(n, precision))).join(' ');
  }

  getTotalLength(options: GeometryOptions = {}): number {
    return getTotalLength(this.resolve(), options);
  }

  getPointAtLength(length: number, options: GeometryOptions = {}): Point {
    return getPointAtLength(this.resolve(), length, options);
  }

  getPropertiesAtLength(length: number, options: GeometryOptions = {}): PathLengthProperties {
    return getPropertiesAtLength(this.resolve(), length, options);
  }

  /** Index of the segment within `tolerance` of the point, or -1. */
  getSegmentOfPoint(point: Point, tolerance = 2): number {
    return getSegmentOfPoint(this.resolve(), point, tolerance);
  }

  isPointInStroke(point: Point, strokeWidth = 1): boolean {
    return isPointInStroke(this.resolve(), point, strokeWidth);
  }

  isPointInFill(point: Point, fillRule: 'nonzero' | 'evenodd' = 'nonzero'): boolean {
    return isPointInPath(this.resolve(), point, { fillRule });
  }

  closestPoint(point: Point, options: SamplingOptions = {}): PathClosestPoint {
    return closestPointOnPath(this.resolve(), point, options);
  }

  /** Signed enclosed area (exact; open subpaths are closed with a line). */
  area(): number {
    return pathArea(this.resolve());
  }

  intersections(other: PathSource, options: SamplingOptions = {}): PathIntersection[] {
    return pathIntersections(this.resolve(), SVGD.from(other).resolve(), options);
  }

  /** Whether `other` lies completely inside this path's fill. */
  contains(
    other: PathSource,
    options: SamplingOptions & { fillRule?: 'nonzero' | 'evenodd' } = {}
  ): boolean {
    return isPathContainedInPath(SVGD.from(other).resolve(), this.resolve(), options);
  }

  /** Point at the uniform parameter T in [0, 1] (each cubic piece spans an equal share). */
  pointAt(T: number): Point {
    return pointAtParameter(this.resolve(), T);
  }

  tangentAt(T: number): Point {
    return tangentAtParameter(this.resolve(), T);
  }

  normalAt(T: number): Point {
    return normalAtParameter(this.resolve(), T);
  }

  curvatureAt(T: number): number {
    return curvatureAtParameter(this.resolve(), T);
  }

  /** Uniform parameter T at the given arc length. */
  parameterAtLength(length: number, options: GeometryOptions = {}): number {
    return parameterAtLength(this.resolve(), length, options);
  }

  /** Recognizes a circle, ellipse, rect, line, polyline or polygon; `null` otherwise. */
  toShape(options: DetectShapeOptions = {}): ShapeInput | null {
    return detectPathShape(this.resolve(options.applyTransforms ?? true), options);
  }

  /** Resolved drawing geometry with explicit start points, controls and arc centers. */
  toGeometry(applyTransforms = true): PathGeometrySegment[] {
    return parsePathGeometry(this.resolve(applyTransforms));
  }

  // ------------------------------------------------------------------ output

  /** Sets the output precision without touching coordinates. */
  toFixed(precision = 0): this {
    checkPrecision(precision);
    this.opts.precision = precision;
    return this;
  }

  /** Applies pending transforms and rounds the coordinates (arc rotations keep two extra digits). */
  round(precision = 0): this {
    checkPrecision(precision);
    this.applyTransforms();
    this.opts.precision = precision;
    this.segments = this.segments.map((s) => roundSegment(s, precision));
    return this;
  }

  /** Readable path data, one command letter per segment. For compact output use `toString()`. */
  toPathData(options: ToPathOptions = {}): string {
    const {
      applyTransforms = true,
      absolute = true,
      precision = this.opts.precision ?? DEFAULT_PRECISION
    } = options;

    // Relative output keeps the segments as written unless transforms have to be applied.
    const segments = absolute
      ? this.resolve(applyTransforms)
      : applyTransforms && !isIdentity(this.transformation.matrix)
        ? toRelativeSegments(this.resolve(true))
        : this.segments;

    return encodePathData(segments, precision);
  }

  /** Optimized, minified path data (see `OptimizeOptions`). */
  toString(options: OptimizeOptions = {}): string {
    // Untransformed segments go in as written, so strict mode can do exact decimal arithmetic on them.
    const apply = (options.applyTransforms ?? true) && !isIdentity(this.transformation.matrix);

    return optimizePathData(apply ? this.resolve(true) : this.segments, {
      ...options,
      precision: options.precision ?? this.opts.precision ?? 'auto'
    });
  }

  /** Optimizes in place; pending transforms are applied unless `applyTransforms: false`. */
  optimize(options: OptimizeOptions = {}): this {
    const apply = options.applyTransforms ?? true;

    this.segments = parsePathData(this.toString(options));

    if (apply) {
      this.resetTransform();
    }
    return this;
  }

  /** Flat command/number array, e.g. `['M', 0, 0, 'L', 10, 10]`. */
  toArray(applyTransforms = true, precision = this.opts.precision): Array<string | number> {
    const segments = applyTransforms && !isIdentity(this.transformation.matrix)
      ? this.resolve(true)
      : this.segments;
    const out: Array<string | number> = [];

    for (const s of segments) {
      out.push(commandLetter(s));

      for (const v of segmentValues(precision === undefined ? s : roundSegment(s, precision))) {
        out.push(v);
      }
    }
    return out;
  }
}
