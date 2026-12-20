import { SVGD, type SVGDOptions } from './svgd.js';

export { SVGD };
export type { SVGDOptions };

/** Shorthand for `new SVGD(path, options)`. */
export function svgd(
  path: string | ConstructorParameters<typeof SVGD>[0] = '',
  options: SVGDOptions = {}
): SVGD {
  return new SVGD(path, options);
}

export default SVGD;

// Parsing and serialization
export { parsePathData, PathDataError } from './parse.js';
export { SVGDStreamParser, type StreamTransform } from './stream.js';
export { encodePathData, formatNumber, minifyNumber } from './format.js';
export { optimizePathData } from './optimize.js';
export { parsePathGeometry } from './path-geometry.js';

// Structure
export {
  toAbsoluteSegments,
  toRelativeSegments,
  applyMatrixToSegments,
  calculateBounds
} from './transform.js';
export { normalizeLineCommands, normalizeToCubic, arcsToCubics, sanitizePathSegments } from './normalize.js';
export { normalizeCoordinateSegments, normalizePathCoordinates } from './coordinates.js';
export { flattenPath } from './flatten.js';
export { linesToArcs, detectLineArcs, type LineArc, type LinesToArcsOptions } from './lines-to-arcs.js';
export { reversePath } from './reverse.js';
export { interpolatePaths, createInterpolator } from './interpolate.js';
export { arcSegmentToCubics, getArcCenterParameters } from './arc.js';
export { fitBoundsToViewBox, parseViewBox } from './viewbox.js';

// Shapes
export { shapeToPathSegments, roundedPolylineToPathSegments } from './shapes.js';
export { detectPathShape } from './shape-detection.js';

// Geometry
export {
  getTotalLength,
  getPointAtLength,
  getPropertiesAtLength,
  getSegmentOfPoint,
  isPointInStroke,
  isPointInPath,
  isPathContainedInPath,
  closestPointOnPath,
  pathIntersections,
  pathArea,
  pointAtParameter,
  tangentAtParameter,
  normalAtParameter,
  curvatureAtParameter,
  parameterAtLength
} from './geometry.js';

export type * from './types.js';
