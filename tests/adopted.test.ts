/**
 * Cases adopted from other projects (see tests/fixtures/README.md for origins and licenses). Expected
 * values come from the original projects where they are exact, otherwise from the independent
 * reference in tests/reference.ts.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  applyMatrixToSegments,
  calculateBounds,
  closestPointOnPath,
  getPointAtLength,
  getTotalLength,
  isPointInPath,
  parsePathData,
  PathDataError,
  pathArea,
  pathIntersections,
  pointAtParameter,
  toAbsoluteSegments
} from '../src/index.js';
import type { PathSegment } from '../src/index.js';
import { referencePath, referencePathBounds, referencePathLength } from './reference.js';

const p = parsePathData;
const fixture = (name: string): string =>
  readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const ref = (d: string) => referencePath(p(d) as never);

/** Largest difference of the numeric values of two segment lists (same commands). */
function segmentDistance(a: PathSegment[], b: PathSegment[]): number {
  expect(a.map((s) => s.type)).toEqual(b.map((s) => s.type));

  let worst = 0;
  a.forEach((s, i) => {
    const t = b[i] as Record<string, unknown>;
    for (const [k, v] of Object.entries(s)) {
      if (typeof v === 'number') worst = Math.max(worst, Math.abs(v - (t[k] as number)));
    }
  });
  return worst;
}

describe('svg-path-bbox cases', () => {
  it('match the reference bounds to 1e-9 relative', () => {
    const paths = JSON.parse(fixture('svg-path-bbox/paths.json')) as string[];
    for (const d of paths) {
      const b = calculateBounds(p(d));
      const r = referencePathBounds(ref(d));
      const scale = Math.max(1, ...r.map(Math.abs));
      const actual = [b.minX, b.minY, b.maxX, b.maxY];
      for (let k = 0; k < 4; k++) {
        expect(Math.abs(actual[k]! - r[k]!) / scale, `${d} [${k}]`).toBeLessThan(1e-9);
      }
    }
  });
});

describe('svg-pathdata cases', () => {
  it('rejects malformed path data with positioned errors', () => {
    for (const d of [
      'b80,20',
      'H0',
      'A 30 50',
      'H1ee2',
      'M0 0A30,50,0,15,1,162.55,162.45',
      'M0 0A30,50,0,0,15,162.55,162.45',
      'M0 0A,30,50,0,0,1,162.55,162.45',
      'M1e 2',
      'M1e+ 2',
      'M. 1',
      'M1.2.3.4',
      'M0 0 1e309 0'
    ]) {
      expect(() => p(d), d).toThrow(PathDataError);
    }
  });

  it('reads compact numbers and arc flags', () => {
    expect(p('m0 0 L 100 0 L 1.0e2.1e3 L 200.0e-1.1e3 z').slice(1, 4)).toEqual([
      { type: 'L', relative: false, x: 100, y: 0 },
      { type: 'L', relative: false, x: 100, y: 100 },
      { type: 'L', relative: false, x: 20, y: 100 }
    ]);
    expect(p('m 0 0 a 5.5 5.5 0 01100-11 z')[1]).toMatchObject({
      rx: 5.5,
      ry: 5.5,
      largeArc: 0,
      sweep: 1,
      x: 100,
      y: -11
    });
    expect(p('M+.5-.5e+1')).toEqual([{ type: 'M', relative: false, x: 0.5, y: -5 }]);
    expect(p('M-123.456e-125-1234.456e-125')[0]).toMatchObject({ x: -1.23456e-123, y: -1.234456e-122 });
  });

  it('transforms arcs like Inkscape', () => {
    const d =
      'M 170.19275,911.55263 A 61.42857,154.28572 21.033507 0 1 57.481868,1033.5109 61.42857,154.28572 '
      + '21.033507 0 1 55.521508,867.4575 61.42857,154.28572 21.033507 0 1 168.2324,745.4993 A '
      + '61.42857,154.28572 21.033507 0 1 170.19275,911.55263 z';
    const expected =
      'M 123.63314,875.5771 A 135.65735,17.465974 30.334289 0 1 229.77839,958.26036 135.65735,17.465974 '
      + '30.334289 0 1 102.08104,903.43307 135.65735,17.465974 30.334289 0 1 -4.0641555,820.74983 '
      + '135.65735,17.465974 30.334289 0 1 123.63314,875.5771 z';

    const out = applyMatrixToSegments(p(d), [
      -0.10825745,
      -0.37157241,
      0.77029181,
      0.3345653,
      -560.10375,
      633.84215
    ]);

    expect(segmentDistance(out, toAbsoluteSegments(p(expected)))).toBeLessThan(1e-4);

    // A reflection flips the sweep flag (compared as drawn geometry: rx/ry may swap with rotation ± 90°).
    const mirrored = applyMatrixToSegments(p('M 0,0 A 50,100 -30 1 1 80,80 Z'), [-1, 0, 0, 1, 0, 0]);
    const expectedMirror = p('M 0,0 A 50,100 30 1 0 -80,80 Z');
    for (let i = 0; i <= 20; i++) {
      const a = pointAtParameter(mirrored, i / 20);
      const b = pointAtParameter(expectedMirror, i / 20);
      expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeLessThan(1e-9);
    }
  });

  it('mirrors real-world paths', () => {
    const sapegin =
      'M77.225 66.837l-18.895-18.895c2.85-4.681 4.49-10.177 4.49-16.058 '
      + '0-17.081-14.802-31.884-31.888-31.884-17.082 0-30.932 13.85-30.932 30.934s14.803 31.885 31.885 '
      + '31.885c5.68 0 11-1.538 15.575-4.21l18.996 18.997c1.859 1.859 4.873 1.859 6.73 '
      + '0l4.713-4.711c1.859-1.86 1.185-4.2-.674-6.058m-67.705-35.903c0-11.828 9.588-21.416 21.412-21.416 '
      + '11.83 0 22.369 10.539 22.369 22.367s-9.588 21.416-21.417 21.416c-11.825 '
      + '0-22.364-10.539-22.364-22.367';
    const expected =
      'M77.225 12.162999999999997L58.33 31.057999999999993C61.18 35.73899999999999 62.82 '
      + '41.23499999999999 62.82 47.11599999999999C62.82 64.19699999999999 48.018 79 30.932 '
      + '79C13.849999999999998 79 0 65.14999999999999 0 48.06599999999999S14.803 16.18099999999999 31.885 '
      + '16.18099999999999C37.565 16.18099999999999 42.885000000000005 17.718999999999987 47.46 '
      + '20.39099999999999L66.456 1.3939999999999912C68.315 -0.4650000000000034 71.32900000000001 '
      + '-0.4650000000000034 73.186 1.3939999999999912L77.899 6.10499999999999C79.758 7.964999999999989 '
      + '79.084 10.304999999999993 77.225 12.162999999999982M9.519999999999996 '
      + '48.06599999999998C9.519999999999996 59.89399999999998 19.107999999999997 69.48199999999999 '
      + '30.931999999999995 69.48199999999999C42.76199999999999 69.48199999999999 53.300999999999995 '
      + '58.942999999999984 53.300999999999995 47.11499999999998S43.712999999999994 25.698999999999984 '
      + '31.883999999999993 25.698999999999984C20.058999999999994 25.698999999999984 9.519999999999992 '
      + '36.237999999999985 9.519999999999992 48.06599999999999';
    const mirrored = applyMatrixToSegments(p(sapegin), [1, 0, 0, -1, 0, 79]);
    expect(segmentDistance(mirrored, applyMatrixToSegments(p(expected), [1, 0, 0, 1, 0, 0])))
      .toBeLessThan(1e-12);

    const tremby =
      'M0,250 l20,0 a40,20 0 0,0 40,20 l80,-20 a40,20 0 0,1 40,20 l80,-20 a40,20 0 1,0 40,20 l80,-20 '
      + 'a40,20 0 1,1 40,20 l80,-20 l0,-120 H0 Z';
    const flipped = applyMatrixToSegments(p(tremby), [1, 0, 0, -1, 0, 0]);
    const flippedExpected =
      'M0 -250l20 0a40 20 0 0 1 40 -20l80 20a40 20 0 0 0 40 -20l80 20a40 20 0 1 1 40 -20l80 20a40 20 0 1 '
      + '0 40 -20l80 20l0 120H0z';
    expect(segmentDistance(flipped, applyMatrixToSegments(p(flippedExpected), [1, 0, 0, 1, 0, 0])))
      .toBeLessThan(1e-9);
  });
});

describe('svgpathtools tables', () => {
  // [path, [[t, length at t]…]] – lengths from svgpathtools' test_ilength_*.
  const tables: Array<[string, Array<[number, number]>]> = [
    ['M200 300Q400 50 600 300', [
      [0.01, 6.364183310105577],
      [0.1, 60.23857499635088],
      [0.5, 243.8855469477619],
      [0.9, 427.53251889917294],
      [0.99, 481.40691058541813]
    ]],
    ['M200 300Q400 50 500 200', [
      [0.01, 6.365673533661836],
      [0.1, 60.31675895732397],
      [0.5, 233.24592830045907],
      [0.9, 346.42891253298706],
      [0.99, 376.32659156736844]
    ]],
    ['M6 2Q5 -1 6 2', [
      [0.01, 0.06261309767133393],
      [0.1, 0.5692099788303084],
      [0.5, 1.5811388300841898],
      [0.9, 2.5930676813380713],
      [0.99, 3.0996645624970456]
    ]],
    ['M1 3Q2 5 -9 -17', [
      [0.01, 0.04203807797699605],
      [0.1, 0.19379255804998186],
      [0.5, 4.844813951249544],
      [0.9, 18.0823363780483],
      [0.99, 22.24410609777091]
    ]],
    ['M200 300C400 50 600 100 -200 0', [
      [0.01, 9.53434737943073],
      [0.1, 88.89941848775852],
      [0.5, 278.5750942713189],
      [0.9, 651.4957786584646],
      [0.99, 840.2010603832538]
    ]],
    ['M1 -2C10 -1 10 1 1 2', [
      [0.01, 0.2690118556702902],
      [0.1, 2.45230693868727],
      [0.5, 7.256147083644424],
      [0.9, 12.059987228602886],
      [0.99, 14.243282311619401]
    ]],
    ['M1 -2C10 -1 10 1 1 -2', [
      [0.01, 0.26901140075538765],
      [0.1, 2.451722765460998],
      [0.5, 6.974058969750422],
      [0.9, 11.41781741489913],
      [0.99, 13.681324783697782]
    ]],
    ['M0 0A100 50 0 0 0 100 50', [
      [0.01, 0.785495042476231],
      [0.1, 7.949362877455911],
      [0.5, 48.28318721111137],
      [0.9, 105.44598206942156],
      [0.99, 119.53485487631241]
    ]],
    ['M0 0A100 50 0 1 0 100 50', [
      [0.01, 4.71108115728524],
      [0.1, 45.84152747676626],
      [0.5, 169.38878996795734],
      [0.9, 337.44707303579696],
      [0.99, 360.95800139278765]
    ]],
    ['M0 0A100 50 0 0 1 100 50', [
      [0.01, 1.5707478805335624],
      [0.1, 15.659620687424416],
      [0.5, 72.82241554573457],
      [0.9, 113.15623987939003],
      [0.99, 120.3201077143697]
    ]],
    ['M0 0A100 50 0 1 1 100 50', [
      [0.01, 2.3588068777503897],
      [0.1, 25.869735234740887],
      [0.5, 193.9280183025816],
      [0.9, 317.4752807937718],
      [0.99, 358.6057271132536]
    ]],
    ['M0 0A100 100 0 0 0 200 0', [
      [0.01, 3.141592653589793],
      [0.5, 157.07963267948966],
      [0.99, 311.01767270538954]
    ]]
  ];

  it('find the points at given lengths (inverse arc length)', () => {
    for (const [d, rows] of tables) {
      const segment = ref(d)[0]!.segments[0]!;
      for (const [t, s] of rows) {
        const q = getPointAtLength(p(d), s);
        const r = segment.at(t);
        expect(Math.hypot(q.x - r.x, q.y - r.y), `${d} t=${t}`).toBeLessThan(1e-8);
      }
    }
  });

  it('measure lengths and the bumpy path of the SVG specification', () => {
    expect(getTotalLength(p('M200 300Q400 50 600 300'))).toBeCloseTo(487.77109389525975, 9);
    expect(getTotalLength(p('M1 3Q2 5 -9 -17'))).toBeCloseTo(22.73335777124786, 10);

    const bumpy =
      'M600,350 l 50,-25 a25,25 -30 0,1 50,-25 l 50,-25 a25,50 -30 0,1 50,-25 l 50,-25 a25,75 -30 0,1 '
      + '50,-25 l 50,-25 a25,100 -30 0,1 50,-25 l 50,-25';
    // svgpathtools' own regression value, 928.3886394, is off in the 8th digit.
    expect(getTotalLength(p(bumpy))).toBeCloseTo(928.38864357, 7);
    expect(Math.abs(getTotalLength(p(bumpy)) / referencePathLength(ref(bumpy)) - 1)).toBeLessThan(1e-9);
  });

  it('place arc points by angle', () => {
    const arcs: Array<[string, Array<[number, number, number]>]> = [
    ['M0 0A100 50 0 0 0 100 50', [
      [0.1, 1.23116594049, 7.82172325201],
      [0.5, 29.2893218813, 35.3553390593],
      [0.9, 84.3565534960, 49.3844170298]
    ]],
    ['M0 0A100 50 0 1 0 100 50', [
      [0.1, -45.399049974, 5.44967379058],
      [0.5, -70.7106781187, 85.3553390593],
      [0.9, 89.1006524188, 72.699524987]
    ]],
    ['M0 0A100 50 0 0 1 100 50', [
      [0.1, 15.643446504, 0.615582970243],
      [0.5, 70.7106781187, 14.6446609407],
      [0.9, 98.7688340595, 42.178276748]
    ]],
    ['M0 0A100 50 0 1 1 100 50', [
      [0.1, 10.8993475812, -22.699524987],
      [0.5, 170.710678119, -35.3553390593],
      [0.9, 145.399049974, 44.5503262094]
    ]],
      [
        'M725.307482225571 -915.5548199281527'
        + 'A202.79421639137703 148.77294617167183 225.6910319606926 1 1 -624.6375539637027 896.5483089399895',
        [
          [0.0909090909091, 1023.47397369, -597.730444283],
          [0.454545454545, 1290.01156757, 849.231748376],
          [0.909090909091, -271.788803303, 1140.96977533]
        ]
      ]
    ];

    for (const [d, rows] of arcs) {
      for (const [t, x, y] of rows) {
        const q = pointAtParameter(p(d), t);
        expect(Math.hypot(q.x - x, q.y - y), `${d} t=${t}`).toBeLessThan(1e-7);
      }
    }
  });

  it('find closest points, areas and containment', () => {
    const bezier = 'M0 0L100 100Q150 150 300 200C350 400 400 425 650 325';
    const closest = closestPointOnPath(p(bezier), { x: 300, y: 300 });
    expect(closest.distance).toBeCloseTo(29.382522853493143, 10);
    expect(closest.segmentIndex).toBe(3);
    expect(closest.t).toBeCloseTo(0.17477067969145446, 8);
    expect(closestPointOnPath(p('M1 -2C10 -1 10 1 1 2'), { x: 3, y: 0 }).distance)
      .toBeCloseTo(1.7191878932122302, 12);

    expect(Math.abs(pathArea(p('M0 0L0 100A50 50 0 0 0 0 0')))).toBeCloseTo(3926.9908169872415, 10);

    const closed = p(`${bezier}L650 10L0 0`);
    expect(isPointInPath(closed, { x: 200, y: 20 })).toBe(true);
    expect(isPointInPath(closed, { x: 1000, y: 1000 })).toBe(false);
  });

  it('intersect lines with arcs exactly', () => {
    const L = (a: number[], b: number[]): string => `M${a[0]} ${a[1]}L${b[0]} ${b[1]}`;
    const A = (s: number[], r: number[], large: number, sweep: number, e: number[]): string =>
      `M${s[0]} ${s[1]}A${r[0]} ${r[1]} 0 ${large} ${sweep} ${e[0]} ${e[1]}`;
    const cases: Array<[string, string, number]> = [
      [L([-20, 1], [20, 1]), A([-10, 0], [10, 10], 1, 0, [10, 0]), 2],
      [L([-20, -1], [20, -1]), A([-10, 0], [10, 10], 1, 0, [10, 0]), 0],
      [L([-20, 0], [20, 0]), A([-10, 0], [10, 10], 1, 1, [10, 0]), 2],
      [L([-20, 10], [20, 10]), A([-10, 0], [10, 10], 1, 0, [10, 0]), 1],
      [
        L([229.226097475, -282.403591377], [751.681212592, 188.907748894]),
        A([-1, -750], [750, 750], 1, 0, [1, -750]),
        1
      ],
      [
        L([40.234, -32.613], [12.7, -32.613]),
        A([100.834, 27.987], [60.6, 60.6], 0, 0, [40.234, -32.613]),
        1
      ],
      [L([1, -100], [1, 100]), A([0.1, -10], [10, 10], 1, 1, [-0.1, -10]), 2],
      [L([15.4, 100], [15.4, 90.475]), A([25.4, 90], [10, 10], 0, 1, [15.4, 100]), 1],
      [
        L([128.57143, 380.93364], [300.00001, 389.505069]),
        A([214.28572, 598.07649], [85.714287, 108.57143], 0, 1, [128.57143, 489.50507]),
        0
      ],
      [
        L([125.314540561, 144.192926144], [125.798713132, 144.510685287]),
        A([128.26640649, 146.908463323], [2, 2], 0, 1, [128.26640606, 146.90846449]),
        0
      ],
      [
        L([25.389999999999997, 99.99], [25.389999999999997, 90.485]),
        L([25.39, 84.115], [25.389999999999997, 74.60420213743032]),
        0
      ],
      [
        L([-124.705378549, 327.696674827], [12.4926214511, 121.261674827]),
        L([-12.4926214511, 121.261674827], [124.705378549, 327.696674827]),
        1
      ]
    ];

    for (const [a, b, count] of cases) {
      expect(pathIntersections(p(a), p(b)), `${a} × ${b}`).toHaveLength(count);
      expect(pathIntersections(p(b), p(a)), `${b} × ${a}`).toHaveLength(count);
      for (const hit of pathIntersections(p(a), p(b))) {
        expect(closestPointOnPath(p(a), hit.point).distance).toBeLessThan(1e-9);
        expect(closestPointOnPath(p(b), hit.point).distance).toBeLessThan(1e-9);
      }
    }
  });
});
