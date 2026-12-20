import type { PathDataError } from './parse.js';

/** Upper-case SVG path command letter. */
export type PathCommandType = 'M' | 'L' | 'H' | 'V' | 'C' | 'S' | 'Q' | 'T' | 'A' | 'Z';

export type MoveTo = {
  type: 'M';
  relative: boolean;
  x: number;
  y: number;
};

export type LineTo = {
  type: 'L';
  relative: boolean;
  x: number;
  y: number;
};

export type HorizTo = {
  type: 'H';
  relative: boolean;
  x: number;
};

export type VertTo = {
  type: 'V';
  relative: boolean;
  y: number;
};

export type CubicTo = {
  type: 'C';
  relative: boolean;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  x: number;
  y: number;
};

export type SmoothCubicTo = {
  type: 'S';
  relative: boolean;
  x2: number;
  y2: number;
  x: number;
  y: number;
};

export type QuadTo = {
  type: 'Q';
  relative: boolean;
  x1: number;
  y1: number;
  x: number;
  y: number;
};

export type SmoothQuadTo = {
  type: 'T';
  relative: boolean;
  x: number;
  y: number;
};

export type ArcTo = {
  type: 'A';
  relative: boolean;
  rx: number;
  ry: number;
  /** Rotation of the ellipse's x-axis in degrees. */
  xAxisRotation: number;
  largeArc: 0 | 1;
  sweep: 0 | 1;
  x: number;
  y: number;
};

export type ClosePath = { type: 'Z' };

/** One command of SVG path data, in the form the parser returns it. */
export type PathSegment =
  | MoveTo
  | LineTo
  | HorizTo
  | VertTo
  | CubicTo
  | SmoothCubicTo
  | QuadTo
  | SmoothQuadTo
  | ArcTo
  | ClosePath;

export type Point = {
  x: number;
  y: number;
};

export type PointTuple = [number, number];

/** Affine matrix `[a, b, c, d, e, f]`, as in SVG `matrix(a b c d e f)`. */
export type Matrix = [number, number, number, number, number, number];

/** Center parameterization of an elliptical arc (SVG implementation notes, F.6.5). */
export type ArcCenterParameters = {
  cx: number;
  cy: number;
  /** Radii after out-of-range correction. */
  rx: number;
  ry: number;
  /** x-axis rotation in radians. */
  phi: number;
  startAngle: number;
  deltaAngle: number;
};

export type PathGeometrySegment =
  | {
      type: 'move';
      end: Point;
    }
  | {
      type: 'line';
      start: Point;
      end: Point;
      close: boolean;
    }
  | {
      type: 'cubic';
      start: Point;
      control1: Point;
      control2: Point;
      end: Point;
    }
  | {
      type: 'quadratic';
      start: Point;
      control: Point;
      end: Point;
    }
  | {
      type: 'arc';
      start: Point;
      end: Point;
      rx: number;
      ry: number;
      xAxisRotation: number;
      largeArc: 0 | 1;
      sweep: 0 | 1;
      center: ArcCenterParameters | null;
    };

export type PathBounds = {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  width: number;
  height: number;
};

export type ViewBox = {
  x: number;
  y: number;
  width: number;
  height: number;
};

/** A viewBox object or a `"x y width height"` string. */
export type ViewBoxInput = ViewBox | string;

export type ParseOptions = {
  /**
   * Reject negative arc radii instead of taking their absolute value. (A leading moveto is always
   * required, as the SVG grammar demands.)
   */
  strict?: boolean;
  /**
   * Error recovery as in browsers: instead of throwing, return the segments completed before the first
   * error (default `false`). The error is passed to `onError`.
   */
  recover?: boolean;
  /** Receives the syntax error that `recover: true` skipped. */
  onError?: (error: PathDataError) => void;
};

export type ToPathOptions = {
  /** Apply pending transforms (default `true`). */
  applyTransforms?: boolean;
  /** Write absolute commands (default `true`). */
  absolute?: boolean;
  /** Decimal places (default: instance precision, else 6). */
  precision?: number;
};

export type OptimizeOptions = {
  /**
   * Allow only exact rewrites: no rounding, no tolerance-based curve or arc conversion.
   * Numbers are written in their shortest round-trip form.
   */
  strict?: boolean;
  /**
   * Decimal places of the output, or `'auto'` (default): a fixed number of significant digits relative to
   * the larger side of the bounding box, so the rounding error is relative to the drawing size. A 24-unit
   * icon gets 3 decimals, a drawing ten times smaller one more, ten times larger one fewer.
   * Ignored in strict mode.
   */
  precision?: number | 'auto';
  /** Apply pending transforms before optimizing (`SVGD` instances only, default `true`). */
  applyTransforms?: boolean;
  /** Allow relative commands (default `true`). `false` writes absolute commands only. */
  toRelative?: boolean;
  /** Pick absolute or relative per segment, whichever is shorter (default `true`). */
  utilizeAbsolute?: boolean;
  /**
   * Largest deviation, in user units, that curve-to-line, cubic-to-quadratic and flat-arc
   * conversions may introduce (default `10^-precision`, with the decimals `'auto'` resolves to).
   */
  curveTolerance?: number;
  /** Turn curves whose controls lie on the chord into lines (default `true`). */
  straightCurves?: boolean;
  /** Replace cubics by shorter quadratics within `curveTolerance` (default `true`). */
  convertToQ?: boolean;
  /**
   * Replace circular cubics by arcs and merge adjacent arcs of the same circle (default `true`).
   * `threshold` multiplies the rounding error, `tolerance` is a percentage of the radius;
   * the smaller of both limits the radial error.
   */
  makeArcs?: boolean | {
    threshold?: number;
    tolerance?: number;
  };
  /** Give arc radii extra digits where rounding them would visibly move the arc (default `true`). */
  smartArcRounding?: boolean;
  /** Write axis-aligned lines as H/V (default `true`). */
  lineToHV?: boolean;
  /** Close a subpath with Z when its last line returns to the start (default `true`). */
  convertToZ?: boolean;
  /**
   * Merge consecutive collinear lines that run in the same direction (default `false`; changes
   * `marker-mid`).
   */
  collapseRepeated?: boolean;
  /** Write reflected controls as S/T (default `true`). */
  collapseShorthand?: boolean;
  /** Drop segments without geometry (default `true`). */
  removeZeroLength?: boolean;
  /** Write `.5` instead of `0.5` (default `true`). */
  leadingZero?: boolean;
  /** Write arc flags without separators, as in `a1 1 0 0110 10` (default `true`). */
  noSpaceAfterFlags?: boolean;
  /** Omit repeated command letters and separators (default `true`). */
  minify?: boolean;
};

export type NormalizeLineCommandsOptions = {
  horizontal?: boolean;
  vertical?: boolean;
  close?: boolean;
  zeroRadiusArcs?: boolean;
};

export type NormalizeCoordinatesOptions = {
  /** Source area; inferred from the exact path bounds when omitted. */
  bounds?: CoordinateBoundsInput;
  min?: number;
  max?: number;
  precision?: number;
};

export type CoordinateBoundsInput =
  | string
  | readonly [number, number, number, number]
  | PathBounds
  | ViewBox;

export type NormalizedPathCommand = [command: string, ...values: number[]];

export type ReverseOptions = {
  /** Keep the order of subpaths (default `true`); `false` reverses it too. */
  preserveSubpathOrder?: boolean;
  /** Restore H/V/S/T where the reversed geometry allows it (default `true`). */
  preserveShorthand?: boolean;
};

export type FitMode = 'meet' | 'slice' | 'fit' | 'none' | 'move';
export type FitAlignment = 'min' | 'mid' | 'max';
export type FitToBoxOptions = {
  mode?: FitMode;
  alignX?: FitAlignment;
  alignY?: FitAlignment;
};

export type TransformOrigin = 'center' | Point;
export type TransformStringOptions = {
  /** Apply the transform around `origin` of this viewBox. */
  viewBox?: ViewBoxInput;
  origin?: TransformOrigin;
};

export type GeometryOptions = {
  /**
   * Relative integration tolerance for curve and elliptical-arc lengths, measured against each segment's
   * control-polygon length (default `1e-10`), so tiny and huge drawings get the same relative accuracy.
   */
  tolerance?: number;
};

export type PathLengthProperties = {
  length: number;
  point: Point;
  /** Unit tangent. */
  tangent: Point;
  segmentIndex: number;
};

export type SamplingOptions = {
  /**
   * Samples per piece for curve–curve intersections (lines are solved exactly), 32 by default. Closest
   * points are solved exactly and ignore it.
   */
  samplesPerSegment?: number;
  /** Distance under which intersections are merged (default `1e-9` of the larger path's size). */
  tolerance?: number;
};

export type PathParameter = {
  segmentIndex: number;
  t: number;
};

export type PathIntersection = {
  point: Point;
  segmentIndexA: number;
  segmentIndexB: number;
  tA: number;
  tB: number;
};

export type PathClosestPoint = {
  point: Point;
  T: number;
  segmentIndex: number;
  t: number;
  distance: number;
};

export type CircleShape = {
  type: 'circle';
  cx: number;
  cy: number;
  r: number;
};

export type EllipseShape = {
  type: 'ellipse';
  cx: number;
  cy: number;
  rx: number;
  ry: number;
};

export type RectShape = {
  type: 'rect';
  x: number;
  y: number;
  width: number;
  height: number;
  rx?: number;
  ry?: number;
};

export type LineShape = {
  type: 'line';
  x1: number;
  y1: number;
  x2: number;
  y2: number;
};

/** `radius` rounds the corners with circular arcs. */
export type PolylineShape = {
  type: 'polyline';
  points: readonly PointTuple[];
  radius?: number;
};

export type PolygonShape = {
  type: 'polygon';
  points: readonly PointTuple[];
  radius?: number;
};

export type ShapeInput = CircleShape | EllipseShape | RectShape | LineShape | PolylineShape | PolygonShape;

export type DetectShapeOptions = {
  /** Absolute comparison tolerance (default `1e-9`). */
  tolerance?: number;
  /** Detect on the transformed path (`SVGD#toShape` only, default `true`). */
  applyTransforms?: boolean;
};

/**
 * Callback of `SVGD#iterate`. `x`/`y` are the absolute coordinates where the segment starts.
 * Mutate the segment, return replacements, or return `[]` to delete it.
 */
export type SegmentCallback = (
  segment: PathSegment,
  index: number,
  x: number,
  y: number
) => PathSegment | PathSegment[] | void;

export type InterpolateOptions = {
  /** Interpolate back from the last to the first path (default `false`). */
  loop?: boolean;
};

/** Something the document pipeline left as it was instead of aborting. */
export type SVGDocumentWarning = {
  /**
   * - `unsupported-value`: a shape attribute with units other than px or a percentage; the shape stays.
   * - `invalid-points`: malformed `points`; the valid prefix of the list is used (as browsers do).
   * - `unresolved-use`: a `<use>` that cannot be expanded (missing target, unsupported x/y); it stays.
   * - `stylesheet`: the document has a `<style>` element, so effective styles are unknown and no
   *   transform is baked into path data (transforms stay as attributes).
   */
  code: 'unsupported-value' | 'invalid-points' | 'unresolved-use' | 'stylesheet';
  message: string;
  element: Element;
  /** The syntax error behind an `invalid-points` warning. */
  error?: PathDataError;
};

/** Error handling and warnings of the document functions. */
export type SVGPathErrorOptions = {
  /**
   * Keep the valid prefix of a broken `d` attribute (what browsers render) instead of aborting the whole
   * document (default `true`). `false` throws the `PathDataError`.
   */
  recover?: boolean;
  /** Called for every broken `d` attribute with the error and the `<path>` element. */
  onPathError?: (error: PathDataError, element: Element) => void;
  /** Called for every element the pipeline leaves unchanged because it cannot process it safely. */
  onWarning?: (warning: SVGDocumentWarning) => void;
};

export type SVGDocumentTransformOptions = SVGPathErrorOptions & {
  /** Decimal places of rewritten path data and stroke widths (default: full precision). */
  precision?: number;
  /**
   * Scale stroke widths and dash arrays with the geometry (default `true`). Stroked elements are only
   * baked under similarity transforms then; with `false` strokes keep their width under any transform.
   */
  scaleStrokeWidth?: boolean;
};

export type SVGViewBoxFitOptions = SVGDocumentTransformOptions & {
  target: ViewBoxInput | number;
  align?: FitAlignment;
};

export type SVGSimplifyOptions = SVGDocumentTransformOptions & {
  expandUse?: boolean;
  convertShapes?: boolean;
  flattenGroups?: boolean;
  applyTransforms?: boolean;
  viewBox?: ViewBoxInput | number;
  viewBoxAlign?: FitAlignment;
  /**
   * Optimize every `d` attribute; `true` uses the default optimizer options. Precision `'auto'` (the
   * default) is derived from the document size (viewBox, else width/height), the same for every path,
   * converted into each path's own coordinate system where a transform remains.
   */
  optimize?: boolean | OptimizeOptions;
};

export type SVGPathAttributes = Record<string, string> & { d: string };
