# Test fixtures

Files and cases adopted from other projects, with their origin and license. Everything else in the test
suite is written for SVGD.

| Fixture | Origin | License |
| --- | --- | --- |
| `svgpathtools/polygons.svg`, `groups.svg`, `transforms.svg`, `display_temp.svg` | [svgpathtools](https://github.com/mathandy/svgpathtools) `test/` | MIT |
| `svgpathtools/offset-curves-polylines.json` | three 1000-vertex polylines extracted from svgpathtools `test/offset_curves.svg` | MIT |
| `vivus/obturateur.svg` | [vivus](https://github.com/maxwellito/vivus) `test/manual/obturateur.svg` | MIT |
| `svg-path-bbox/paths.json` | input paths of [svg-path-bbox](https://github.com/mondeja/svg-path-bbox) `tests/cases/bbox.ts` (expected values are computed by `tests/reference.ts`, the originals are off by up to 1.5e-7 relative) | BSD-3-Clause |

Cases inlined in `tests/adopted.test.ts`:

- svgpathtools `test/test_path.py` (MIT): inverse arc length tables (`test_ilength_*`), arc point tables
  (`test_points`), line/arc intersection cases (`test_intersect_arc_line_*` and regressions), the closest
  point case (29.38252285349309), areas and the SVG specification's bumpy path (its length is
  928.38864357; svgpathtools' own regression value 928.3886394 is off in the 8th digit).
- svg-pathdata `tests/*.mocha.js` (MIT): malformed path data, compact number and arc flag inputs, the
  Inkscape arc transform case, the sweep reflection case and real-world paths (sapegin, tremby).

`gerber/f-cu.svg` and `gerber/edge-cuts.svg` are our own: a synthetic test board (round, oblong and rounded
rectangle pads, tracks, an arc track, a ground fill with thermal reliefs, a board outline with rounded corners)
exported to Gerber by KiCad 10 and converted to polygonal SVG by a small script that approximates arcs within
0.005 mm and rounds to three decimals, like common Gerber viewers. The ground fill is KiCad's own polygon.

The reverse-path cases are our own minimal inputs (the svg-path-reverse test file has no clear license).
