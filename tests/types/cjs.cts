// Type-checks the published CommonJS declarations (npm run test:types).
import svgd = require('@rawify/svgd');
import document = require('@rawify/svgd/document');

const path = new svgd.SVGD('M0 0H10V10Z');
const length: number = path.getTotalLength();
const segments: svgd.PathSegment[] = svgd.parsePathData('M0 0L10 10');
const simplify: typeof document.simplifySVG = document.simplifySVG;

void length;
void segments;
void simplify;
