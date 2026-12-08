// Type-checks the published ES module declarations (npm run test:types).
import SVGD, { optimizePathData, parsePathData, svgd, type PathBounds, type PathSegment } from '@rawify/svgd';
import { simplifySVG } from '@rawify/svgd/document';

const path: SVGD = new SVGD('M0 0H10V10Z');
const segments: PathSegment[] = parsePathData('M0 0L10 10');
const box: PathBounds = path.bbox();
const minified: string = optimizePathData(segments, { precision: 2 });
const chained: string = svgd('M0 0L1 1').translate(1, 2).toString();
const simplify: typeof simplifySVG = simplifySVG;

void box;
void minified;
void chained;
void simplify;
