![SVGD.js](https://github.com/rawify/SVGD.js/blob/main/res/logo.svg?raw=true "SVG path data: parse, transform, measure and minify")

[![npm package](https://img.shields.io/npm/v/@rawify/svgd.svg?style=flat)](https://www.npmjs.com/package/@rawify/svgd)
[![MIT license](https://img.shields.io/badge/license-MIT-brightgreen.svg)](https://opensource.org/licenses/MIT)

# SVGD

**Parse, transform, measure and minify SVG path data – with exact curve and arc geometry.**

```ts
import { SVGD } from '@rawify/svgd';

new SVGD('M 12.000 2.000 C 6.477 2.000 2.000 6.477 2.000 12.000 C 2.000 17.523 …').toString();
// 'm12 2C6.477 2 2 6.477 2 12s4.477 10 10 10 10-4.477 10-10S17.523 2 12 2zm-1 5h2v6h-2zm0 8h2v2h-2z'
```

## Why

The `d` attribute is where most of an SVG lives: icons, logos, charts, plotter and laser files are
almost entirely path data. Working with it usually means compromises:

- **Minifiers treat path data as text.** They round coordinates without tracking the error that
  rounding adds up to along relative commands, or they apply fixed tolerances that are invisible on a
  1000-unit poster and destroy a 1-unit icon.
- **Geometry code approximates.** Bounding boxes from control points, lengths from sampling, arcs
  converted to Béziers before any transform – each step drifts a little further from the drawing.
- **Every task is another package with another data model:** one to parse, one for bounds, one to
  reverse, one to transform, one to interpolate.

SVGD is one typed model of SVG path data with one rule: **geometry stays exact unless you ask for a
tolerance, and then the deviation is bounded.**

- Arcs stay arcs under every affine transform (exact ellipse-axis decomposition).
- Bounds solve Bézier and arc extrema analytically (numerically stable roots); areas are computed
  exactly (Green's theorem, closed forms for Béziers and elliptical arcs); arcs are measured as arcs.
- The optimizer chooses for every segment the shortest encoding and keeps the result within
  about three units of the last kept decimal of the original – by default with as many decimals as the
  size of the drawing needs; `strict: true` allows only exact rewrites.
- One dependency ([UnifiedTransform](https://github.com/rawify/UnifiedTransform.js) for transform strings), ESM and CommonJS,
  full TypeScript types, tree-shakeable functions alongside a fluent class.

## Install

```bash
npm install @rawify/svgd
```

```html
<script src="https://unpkg.com/@rawify/svgd"></script>
<script>const path = new SVGD.SVGD('M0 0L10 10');</script>
```

## Quick start

```ts
import { SVGD } from '@rawify/svgd';

const path = new SVGD('M0 0 H100 V50 Z');

path.bbox();                         // { minX: 0, minY: 0, maxX: 100, maxY: 50, width: 100, height: 50 }
path.getTotalLength();               // 261.80…
path.clone().scale(0.24).toString(); // 'm0 0h24v12z'
path.fitToBox('0 0 24 24').toString(); // 'm0 6h24v12z'
```

`SVGD` collects transforms lazily in one matrix; every method that reads geometry (`bbox`,
`getTotalLength`, `toString`, …) sees the transformed path. Mutating methods return `this` – call
`clone()` before branching.

## Minify path data

```ts
const d = 'M 12.000 2.000 C 6.477 2.000 2.000 6.477 2.000 12.000 …';

new SVGD(d).toString();                    // precision 'auto' (default): 3 decimals for a 24-unit icon
new SVGD(d).toString({ precision: 1 });    // 'm12 2a10 10 0 1010 10A10 10 0 0012 2zm-1 5h2v6h-2zm0 8h2v2h-2z'
new SVGD(d).toString({ strict: true });    // exact rewrites only, exact decimal arithmetic
optimizePathData(segments, options);       // the same as a function
```

What the optimizer does, in this order:

1. **Simplify geometry** on exact values: drop segments without geometry (a subpath made only of such
   segments stays as a dot, `m10 10z`, because round and square caps draw it), turn flat curves and arcs into
   lines, replace a cubic by a quadratic or a circular arc when that is shorter and within tolerance (two
   quadratic candidates: through the intersection of both end tangents and with the averaged control;
   the deviation is bounded by subdividing the difference curve, not sampled), merge
   runs of cubics on one circle into one arc, simplify runs of lines (vertices within
   `curveTolerance` of the kept chord are dropped – every original vertex stays within that distance,
   spikes and reversals are kept; in strict mode only exactly collinear vertices go).
2. **Round** absolute coordinates to `precision`, so relative values never accumulate rounding error.
   Halves round away from zero, so mirrored drawings stay mirrored; arc rotations keep two more digits.
   The default `precision: 'auto'` keeps a fixed number of significant digits relative to the larger side
   of the bounding box: a 24-unit icon gets 3 decimals, a drawing ten times smaller one more, ten times
   larger one fewer – the deviation bound scales with the drawing instead of being a fixed absolute value.
   Arc radii get exactly as many digits as the shape needs (often fewer than the coordinates); half
   circles get the radius `1`, because renderers scale too-small radii up. Every rounded arc is checked
   against the original and split if rounding would move it.
   Smooth joins stay smooth: no rewrite may turn a tangent at a segment end by more than half a degree,
   and control points on short handles keep extra digits where rounding would turn them – otherwise
   corners appear at strong magnification.
3. **Encode** each segment in its shortest form: `H`/`V`, `S`/`T` where controls reflect, absolute or
   relative per segment, chosen by dynamic programming over the exact output length including omitted
   command letters, separators (`.5.5`, `1-2`) and compact arc flags (`a1 1 0 0110 10`). Numbers drop
   leading zeros and use exponents where shorter (`1e3`, `5e-5`).

| Option | Default | |
| --- | --- | --- |
| `precision` | `'auto'` | Decimal places of the output; `'auto'` derives them from the drawing size (24 units ⇒ 3). |
| `strict` | `false` | Only exact rewrites: no rounding, no tolerances. Absolute/relative conversions are done in exact decimal arithmetic (`.1 + .2` is `.3`), and the output is never longer than the input written as it is. |
| `curveTolerance` | `10^-precision` | Largest deviation for curve → line, cubic → quadratic and flat-arc conversions. |
| `makeArcs` | `{ threshold: 2.5, tolerance: 0.5 }` | Cubic → arc; radial error ≤ min(threshold × rounding error, tolerance % of the radius). `false` disables. |
| `toRelative` / `utilizeAbsolute` | `true` / `true` | Relative commands, and absolute ones where shorter. |
| `collapseRepeated` | `true` | Simplify runs of lines within `curveTolerance` (set `false` if `marker-mid` must stay on every vertex). |
| `convertToZ` | `true` | A final line back to the start becomes `z`. |
| `lineToHV`, `collapseShorthand`, `straightCurves`, `convertToQ`, `smartArcRounding`, `removeZeroLength` | `true` | Individual rewrites. |
| `leadingZero`, `noSpaceAfterFlags`, `minify` | `true` | Output syntax. `minify: false` writes one command per segment. |

`toPathData()` is the readable counterpart: one command letter per segment, fixed precision
(`'M0 0 L5 5'`).

## Transform and fit

```ts
new SVGD(d)
  .translate(10, 5)
  .rotate(45, 12, 12)       // degrees, around (12, 12)
  .scale(2)
  .skewX(10)
  .matrix([1, 0, 0, 1, 0, 0])
  .transform('translate(5 5) rotate(90)')            // any SVG/CSS transform string
  .transform('rotate(90)', { viewBox: '0 0 24 24' }) // around the viewBox center
  .reflectX(12);                                     // mirror at x = 12

path.fitToBox('0 0 24 24', { mode: 'meet', alignX: 'mid', alignY: 'min' }); // meet | slice | fit | move
path.inbox('0 0 24 24 meet xMidYMin');  // preserveAspectRatio notation
path.trim();                            // move the bounding box to the origin
path.applyTransforms();                 // bake the matrix into the segments
path.round(2);                          // bake and round coordinates
```

Arcs remain arcs under scaling, rotation and skew; reflections flip the sweep flag and singular
matrices degrade arcs to lines.

## Measure

```ts
const circle = SVGD.Circle(50, 50, 40);

circle.bbox();                          // exact: Bézier and arc extrema are solved, not sampled
circle.getTotalLength();                // 251.327…
circle.getPointAtLength(10);            // { x: 88.75…, y: 59.89… }
circle.getPropertiesAtLength(10);       // point, unit tangent and segment index
circle.area();                          // 5026.548… = π·40² (signed, exact, arcs included)
circle.isPointInFill({ x: 50, y: 50 }); // true; 'nonzero' or 'evenodd'
circle.isPointInStroke({ x: 90, y: 50 }, 2); // round caps and joins, no dashes
circle.closestPoint({ x: 0, y: 0 });    // { point, distance: 30.71…, segmentIndex, t, T }
circle.intersections('M0 50 H100');     // two hits: lines against curves and arcs are solved exactly
circle.contains('M45 45 h10 v10 h-10z'); // every subpath inside, no crossings, no hole in between
circle.pointAt(0.25);                   // uniform parameter T ∈ [0, 1]; also tangentAt, normalAt, curvatureAt
```

Closest points are solved, not sampled: the stationary points of the squared distance are the roots of a
degree-five polynomial on a Bézier piece and of a quartic on an arc piece (half-angle substitution), isolated
through the roots of their derivatives, so no minimum next to a sharp turn is missed; pieces whose control
box is farther away than the best hit are skipped.
Intersections sweep the segments' bounding boxes and subdivide curve pairs, so large paths stay fast;
overlapping stretches report their two ends. Zero-length subpaths (`M5 5 Z`) count as dots for
`closestPoint` and `isPointInStroke`, and tangents at degenerate handles take the direction the curve
leaves in, as renderers do for markers.

Lines and circular arcs are measured exactly; Béziers and elliptical arcs by adaptive Gauss–Legendre
integration with a tolerance relative to each segment's size (`{ tolerance: 1e-10 }` by default), so a
drawing at scale 10⁻⁶ is measured as accurately as one at scale 10⁶. Arcs are never approximated by
Béziers for measuring: lengths, points at a length, closest points, containment and areas use the exact
ellipse.

## Edit structure

```ts
path.abs();                  // absolute commands
path.rel();                  // relative commands
path.unshort();              // H/V/S/T → L/C/Q
path.unarc();                // arcs → cubics, one per quarter turn
path.unarc(0.01);            // as few cubics as stay within 0.01 of the arc (up to one per half turn)
path.normalizeToCubic();     // everything → M/C/Z (also takes a tolerance for the arcs)
path.flatten(0.05);          // curves and arcs → lines within 0.05 (proven bound), for plotters and G-code
path.linesToArcs(0.01);      // polygonized circles (Gerber, DXF, CAD exports) → arcs within 0.01 (proven bound)
path.detectLineArcs(0.01);   // the circles and arcs found: least-squares center, radius, sweep
path.normalizeLines();       // H/V/Z/zero-radius arcs → L
path.sanitize();             // drop segments without geometry (within 1e-9 of the drawing size)
path.reverse();              // exact reversal of curves and arcs, shorthands restored
                             // (a closed subpath may then start at another vertex: markers, dash phase)
path.split();                // one SVGD per subpath
path.iterate((segment, index, x, y) => { /* mutate, replace or return [] to delete */ });
path.normalizeCoordinates({ min: 0, max: 1 }); // map the bounds onto [0, 1]

SVGD.interpolate('M0 0 L100 0', 'M0 0 Q50 50 100 0', 0.5).toString(); // 'm0 0q50 25 100 0'
// Paths interpolate when their commands correspond one to one; arcs of any angle mix with each other.
const frame = SVGD.interpolator([a, b, c], { loop: true });            // t ∈ [0, 1] → SVGD
```

`flatten(tolerance)` places the vertices by curvature: for a chord over a short parameter step `h` the
deviation is about `|B' × B''| / |B'| · h² / 8`, so the vertex density follows the square root of that
term (for quadratics in closed form, for cubics integrated numerically). Every chord is then checked
exactly – for a cubic the distance to the chord is a cubic polynomial whose extremes are the roots of a
quadratic – and halved if it does not fit; cusps become vertices, circular arcs use the sagitta
`r(1 − cos(θ/2))`. Every vertex lies on the drawing. On icon sets this needs 3 to 19 % fewer vertices than
uniform subdivision with the same guarantee. Flattening is never part of `toString()`/`optimize()`, so
`strict: true` stays exact.

`linesToArcs(tolerance)` is the inverse for line output: Gerber viewers and CAD exports write circles as
polygons of short segments, and the method turns every run of at least three segments that follows a
circle into one arc – full circles into two – also in the middle of a path with corners and curves. An
arc through the vertices `v_a … v_b` with center `c` and radius `r` is only taken if every original chord
stays radially within the tolerance (`||v − c| − r| ≤ tol` at its ends and `r − dist(c, chord) ≤ tol`) and
the chords turn monotonically around `c`; then the old and the new drawing are at most `tol` apart. Arcs
start and end at existing vertices, closed polygons keep their start vertex, nearly straight runs stay
lines, and duplicate vertices or vertices on a chord (as in KiCad fills) do not break an arc. The tolerance
must be larger than the error the polygon was made with; twice that error is a good choice. On a KiCad
board exported to Gerber and converted to SVG within 0.005 mm, a tolerance of 0.01 mm finds every pad,
clearance and outline circle and shrinks the path data by 72 to 87 %. `detectLineArcs` reports the circles
with a least-squares fit of the replaced vertices, which is closer to the true circle than the arc through
the end points when the polygon was circumscribed. Like flattening it is never part of `toString()`.


## Shapes

```ts
SVGD.Rect(0, 0, 40, 30, 6);
SVGD.Circle(cx, cy, r);
SVGD.Ellipse(cx, cy, rx, ry);
SVGD.Line(x1, y1, x2, y2);
SVGD.Polygon([[0, 0], [40, 0], [40, 30], [0, 30]], 6).toString();
// 'm6 0h28a6 6 0 016 6v18a6 6 0 01-6 6H6a6 6 0 01-6-6V6a6 6 0 016-6z' – corners rounded with exact arcs

new SVGD('m10 20h30v15h-30z').toShape(); // { type: 'rect', x: 10, y: 20, width: 30, height: 15 }
```

`toShape()` (or `detectPathShape()`) recognizes circles, ellipses, rects (also rounded, also rotated by
quarter turns), lines, polylines and polygons, independent of command style and direction.

Shapes follow the SVG rendering rules: a zero or negative width, height or radius draws nothing (no
segments), a negative or missing corner radius takes the other one, and radii are clamped to half the size.

## Functions

Everything is also available as plain functions on segment arrays, so bundlers keep only what you use:

```ts
import { parsePathData, calculateBounds, optimizePathData } from '@rawify/svgd';

const segments = parsePathData('M0 0L10 10');
calculateBounds(segments);
optimizePathData(segments, { precision: 2 });
```

| Area | Functions |
| --- | --- |
| Parse & write | `parsePathData`, `PathDataError`, `SVGDStreamParser`, `encodePathData`, `optimizePathData`, `formatNumber`, `minifyNumber` |
| Structure | `toAbsoluteSegments`, `toRelativeSegments`, `applyMatrixToSegments`, `normalizeToCubic`, `normalizeLineCommands`, `arcsToCubics`, `sanitizePathSegments`, `reversePath`, `interpolatePaths`, `createInterpolator`, `normalizeCoordinateSegments`, `normalizePathCoordinates`, `flattenPath`, `linesToArcs`, `detectLineArcs` |
| Geometry | `calculateBounds`, `getTotalLength`, `getPointAtLength`, `getPropertiesAtLength`, `closestPointOnPath`, `getSegmentOfPoint`, `isPointInStroke`, `isPointInPath`, `isPathContainedInPath`, `pathIntersections`, `pathArea`, `pointAtParameter`, `tangentAtParameter`, `normalAtParameter`, `curvatureAtParameter`, `parameterAtLength` |
| Arcs & views | `getArcCenterParameters`, `arcSegmentToCubics`, `parsePathGeometry`, `fitBoundsToViewBox`, `parseViewBox` |
| Shapes | `shapeToPathSegments`, `roundedPolylineToPathSegments`, `detectPathShape` |

Segments are plain objects such as `{ type: 'C', relative: false, x1, y1, x2, y2, x, y }`;
`parsePathGeometry()` resolves them into drawing geometry with explicit start points, controls and arc
centers for renderers and tessellators.

## Parsing

The parser reads the full SVG grammar in one pass: implicit command repetition, compact numbers
(`.5.5`, `1e-3`, `-1-2`, `1.e2`) and compact arc flags (`a1 1 0 0110 10`). Arguments are separated by
whitespace and at most one comma, never before the first argument or after the last (`M1,,2`, `M,1 2` and
`M1 2,` are errors). Errors are `PathDataError`s (a `SyntaxError`) with the `position` of the first
invalid character; invisible characters are named by code point (`Unexpected character U+000B`).
As the SVG grammar demands, path data must start with a moveto (`L10 10` is an error at position 0);
`none` is the empty path.
`{ strict: true }` additionally rejects negative arc radii instead of taking their absolute value.

Browsers render invalid path data up to the last complete segment. `{ recover: true }` does the same:

```ts
parsePathData('M0 0 L10 10 L20 x', { recover: true, onError: (e) => console.warn(e.message, e.position) });
// [M 0 0, L 10 10] – 'Unexpected character "x" at position 16'
```

`new SVGD(d)` throws by default; `new SVGD(d, { recover: true })` keeps the valid prefix.

For data that arrives in chunks, `SVGDStreamParser` returns segments as soon as they are complete:

```ts
const parser = new SVGDStreamParser().toAbs();
parser.write('M10 10 l5 5 '); // [M 10 10]  – the line may still continue
parser.write('h10');          // [L 15 15]
parser.finish();              // [H 25]
```

Numbers, exponents and arc flags may be split anywhere between chunks. Error positions count from the
start of the stream; `finish()` throws a `PathDataError` for an unfinished command, or, with
`{ recover: true }`, reports it to `onError` and keeps what was complete (input after an error is ignored).

## SVG documents

`@rawify/svgd/document` simplifies whole SVG files: inline `<use>`, convert shapes to paths, dissolve groups,
bake transforms, fit a new viewBox and optimize every path.

```ts
import { simplifySVG } from '@rawify/svgd/document';
import { DOMParser, XMLSerializer } from '@xmldom/xmldom'; // only in Node.js

const output = simplifySVG(source, {
  viewBox: 24,          // fit into 0 0 24 24
  optimize: true,       // or OptimizeOptions
  dom: { DOMParser, XMLSerializer }
});
```

Every step keeps the rendering:

- **Transforms** are baked into path data only where that is invisible: unstroked paths take any affine
  transform; stroked ones only similarity transforms (uniform scale, rotation, reflection, translation),
  with `stroke-width`, `stroke-dasharray` and `stroke-dashoffset` scaled (attribute, style, px, inherited
  or the default 1). Paint servers (`url(…)` fills and strokes), clip paths, masks, filters, markers and
  `vector-effect: non-scaling-stroke` keep the transform as an attribute; the path data is still
  optimized. Groups keep a transform that not all of their children can absorb instead of copying it to
  each of them, nested `<svg>` viewports are wrapped, and baked data keeps full precision.
- **Groups** are dissolved only when that cannot grow the file: a single child, or nothing but a transform.
  Groups with opacity, filters, masks, clip paths, classes, styles or ids stay.
- **`<use>`** is inlined; a symbol becomes a nested `<svg>` viewport with its viewBox,
  preserveAspectRatio and presentation attributes and the use's width and height, ids in copies get a
  unique suffix (references inside the copy follow), and the original leaves `<defs>` only when nothing
  refers to it any more.
- **Shapes** become paths; `points` are read with the path data grammar (`1e1-1e1`, `.5.5`; an odd count
  drops the last number, an error keeps the points before it). Shapes with units or percentages
  (`cx="50%"`, `x="1em"`) stay as they are.
- **Broken path data** does not abort the document: the path keeps its valid prefix (as browsers draw it)
  and the error is reported through `onPathError(error, element)`; `recover: false` throws instead.
  Everything left unchanged for safety is reported through `onWarning({ code, message, element })`.
- **References** stay intact: an element that a `<use>`, `textPath` or `url()` refers to never takes
  over its ancestors' transforms or presentation attributes, because it is drawn elsewhere without them.
  A `transform-origin` in user units is folded into the transform; other origins keep the transform as it is.
- **Optimization** uses one precision for the whole document, derived from its viewBox (else
  width/height) like `'auto'`, and converted into each path's own units where a transform remains
  (with the largest stretch of that transform). Clip paths, masks and patterns in `objectBoundingBox`
  units get their own `'auto'` precision.
  Zero-length subpaths stay (they draw dots with round or square caps); paths that draw nothing are removed.

Documents with a `<style>` element keep their structure – no `<use>` expansion, shape conversion,
group flattening or transform baking, since CSS selectors depend on it – and only their path data is
optimized (one `stylesheet` warning). Fitting a viewBox leaves clip paths, masks, markers and other
non-rendered elements where they are, and works from width and height when there is no viewBox. CSS,
external resources and layout are out of scope. The steps are exported individually:
`parseSVG`, `serializeSVG`, `expandUseElements`, `convertShapesToPaths`, `flattenGroups`,
`applyDocumentTransforms`, `fitDocumentViewBox`, `optimizeDocumentPaths`, `getPathAttributes`,
`simplifySVGDocument`.

## Development

```bash
npm install
npm run check   # lint, typecheck, tests
npm run build   # dist/: ESM, CommonJS, types and a minified browser bundle
```

## License

MIT 

© [Robert Eisele](https://raw.org/)
