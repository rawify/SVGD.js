import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { detectLineArcs, linesToArcs, parsePathData, SVGD, toAbsoluteSegments } from '../src/index.js';
import type { PathSegment } from '../src/index.js';
import { rng } from './reference.js';
import type { Pt } from './reference.js';

const fixture = (name: string): string[] =>
  [...readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8').matchAll(/ d="([^"]+)"/g)].map((m) => m[1]!);

const round3 = (v: number): number => Math.round(v * 1000) / 1000;

/** A polygon of `n` vertices on the circle, rounded like converter output. */
function polygon(cx: number, cy: number, r: number, n: number, a0 = 0): string {
  const pts: string[] = [];
  for (let k = 0; k < n; k++) {
    const a = a0 + (2 * Math.PI * k) / n;
    pts.push(`${round3(cx + r * Math.cos(a))} ${round3(cy + r * Math.sin(a))}`);
  }
  return `M${pts.join(' L')} Z`;
}

type Arc = { cx: number; cy: number; r: number; a0: number; da: number };
type Drawing = { lines: [Pt, Pt][]; arcs: Arc[]; samples: Pt[] };

/** The drawing: its line segments and circular arcs (own SVG arc math), plus dense samples of both. */
function drawing(d: string | PathSegment[]): Drawing {
  const segs = toAbsoluteSegments(typeof d === 'string' ? parsePathData(d) : d, { expandShorthand: true });
  const lines: [Pt, Pt][] = [];
  const arcs: Arc[] = [];
  const samples: Pt[] = [];
  let x = 0;
  let y = 0;
  let sx = 0;
  let sy = 0;
  for (const s of segs) {
    if (s.type === 'M') {
      x = sx = s.x;
      y = sy = s.y;
      continue;
    }
    if (s.type === 'Z') {
      lines.push([{ x, y }, { x: sx, y: sy }]);
      x = sx;
      y = sy;
      continue;
    }
    if (s.type === 'L') {
      lines.push([{ x, y }, { x: s.x, y: s.y }]);
    } else if (s.type === 'A') {
      // SVG implementation notes F.6.5 for a circle without rotation.
      const hx = (x - s.x) / 2;
      const hy = (y - s.y) / 2;
      const h2 = hx * hx + hy * hy;
      const r = Math.max(s.rx, Math.sqrt(h2));
      const f = Math.sqrt(Math.max(0, r * r - h2) / h2) * (s.largeArc === s.sweep ? -1 : 1);
      const cx = f * hy + (x + s.x) / 2;
      const cy = -f * hx + (y + s.y) / 2;
      const a0 = Math.atan2(y - cy, x - cx);
      let da = Math.atan2(s.y - cy, s.x - cx) - a0;
      if (s.sweep && da < 0) da += 2 * Math.PI;
      if (!s.sweep && da > 0) da -= 2 * Math.PI;
      arcs.push({ cx, cy, r, a0, da });
      const n = Math.max(64, Math.ceil((Math.abs(da) * r) / 0.002));
      for (let k = 0; k <= n; k++) {
        samples.push({ x: cx + r * Math.cos(a0 + (da * k) / n), y: cy + r * Math.sin(a0 + (da * k) / n) });
      }
    } else {
      throw new Error(`unexpected ${s.type}`);
    }
    x = (s as { x: number }).x;
    y = (s as { y: number }).y;
  }
  for (const [a, b] of lines) {
    for (let k = 0; k <= 50; k++) {
      samples.push({ x: a.x + ((b.x - a.x) * k) / 50, y: a.y + ((b.y - a.y) * k) / 50 });
    }
  }
  return { lines, arcs, samples };
}

/** Exact distance from p to the drawing. */
function distance(p: Pt, set: Drawing): number {
  let m = Infinity;
  for (const [a, b] of set.lines) {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const l = dx * dx + dy * dy;
    const t = l === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l));
    m = Math.min(m, Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy));
  }
  for (const a of set.arcs) {
    // Inside the angular range the nearest point is radial, outside it is an end point.
    let t = Math.atan2(p.y - a.cy, p.x - a.cx) - a.a0;
    t = Math.sign(a.da) * t;
    t = ((t % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
    if (t <= Math.abs(a.da)) {
      m = Math.min(m, Math.abs(Math.hypot(p.x - a.cx, p.y - a.cy) - a.r));
    }
    for (const e of [a.a0, a.a0 + a.da]) {
      m = Math.min(m, Math.hypot(p.x - a.cx - a.r * Math.cos(e), p.y - a.cy - a.r * Math.sin(e)));
    }
  }
  return m;
}

/** Symmetric Hausdorff distance: exact distances from dense samples of each drawing to the other. */
function hausdorff(a: string | PathSegment[], b: string | PathSegment[]): number {
  const A = drawing(a);
  const B = drawing(b);
  let worst = 0;
  for (const p of A.samples) worst = Math.max(worst, distance(p, B));
  for (const p of B.samples) worst = Math.max(worst, distance(p, A));
  return worst;
}

const count = (segs: PathSegment[], type: string): number => segs.filter((s) => s.type === type).length;

describe('linesToArcs', () => {
  it('turns a polygonized circle into two arcs and reports one circle', () => {
    const d = polygon(30, 10, 1.25, 64);
    const out = linesToArcs(parsePathData(d), 0.005);
    expect(count(out, 'A')).toBe(2);
    expect(count(out, 'L')).toBe(0);
    expect(hausdorff(d, out)).toBeLessThanOrEqual(0.005 + 1e-5);
    const [c, ...rest] = detectLineArcs(parsePathData(d), 0.005);
    expect(rest).toHaveLength(0);
    expect(c!.cx).toBeCloseTo(30, 3);
    expect(c!.cy).toBeCloseTo(10, 3);
    expect(c!.r).toBeCloseTo(1.25, 3);
    expect(Math.abs(c!.sweep)).toBeCloseTo(2 * Math.PI, 12);
  });

  it('keeps the start vertex of a closed polygon', () => {
    // A rounded rectangle starting in the middle of a corner arc.
    const pts: string[] = [];
    const corner = (cx: number, cy: number, a0: number): void => {
      for (let k = 0; k <= 8; k++) {
        const a = a0 + (Math.PI / 2) * (k / 8);
        pts.push(`${round3(cx + 2 * Math.cos(a))} ${round3(cy + 2 * Math.sin(a))}`);
      }
    };
    corner(18, 8, 0);
    corner(2, 8, Math.PI / 2);
    corner(2, 2, Math.PI);
    corner(18, 2, 1.5 * Math.PI);
    const rotated = [...pts.slice(30), ...pts.slice(0, 30)];
    const d = `M${rotated.join(' L')} Z`;
    const out = linesToArcs(parsePathData(d), 0.01);
    expect(out[0]).toMatchObject({ type: 'M', x: Number(rotated[0]!.split(' ')[0]), y: Number(rotated[0]!.split(' ')[1]) });
    expect(out[out.length - 1]!.type).toBe('Z');
    // Four corners, one of them split at the start vertex.
    expect(count(out, 'A')).toBe(5);
    expect(hausdorff(d, out)).toBeLessThanOrEqual(0.01 + 1e-5);
  });

  it('finds arcs inside a path with curves and keeps the curves', () => {
    const arc: string[] = [];
    // 64 pieces: the chords sag 10(1 - cos(π/128)) ≈ 0.003, within the tolerance.
    for (let k = 1; k <= 64; k++) {
      const a = Math.PI - (Math.PI * k) / 64;
      arc.push(`${round3(50 + 10 * Math.cos(a))} ${round3(-10 * Math.sin(a))}`);
    }
    const d = `M0 0 C10 20 30 -20 40 0 L${arc.join(' L')} L80 0 Q90 10 100 0`;
    const out = linesToArcs(parsePathData(d), 0.01);
    expect(out.map((s) => s.type).join('')).toBe('MCALQ');
    expect(out[1]).toMatchObject({ type: 'C', x1: 10, y1: 20, x2: 30, y2: -20, x: 40, y: 0 });
  });

  it('leaves straight polylines, zigzags and coarse polygons alone', () => {
    for (const d of [
      'M0 0 L1 0 L2 0 L3 0 L4 0 L5 0',
      'M0 0 L1 1 L2 0 L3 1 L4 0 L5 1 L6 0',
      'M0 0 L10 0 L10 10 L0 10 Z',
      polygon(0, 0, 10, 6),
      'M0 0 L10 0.001 L20 0.003 L30 0.006 L40 0.01'
    ]) {
      const out = linesToArcs(parsePathData(d), 0.01);
      expect(count(out, 'A')).toBe(0);
      expect(hausdorff(d, out)).toBeLessThan(1e-12);
    }
  });

  it('copes with circumscribed polygons, duplicate vertices and points on chords (KiCad fills)', () => {
    const r = 1.5;
    const n = 40;
    const R = r / Math.cos(Math.PI / n);
    const pts: string[] = [];
    for (let k = 0; k < n; k++) {
      const a = (2 * Math.PI * (k + 0.5)) / n;
      const p = `${round3(10 + R * Math.cos(a))} ${round3(10 + R * Math.sin(a))}`;
      pts.push(p);
      if (k % 7 === 0) pts.push(p, p);
      if (k % 5 === 0) {
        const b = (2 * Math.PI * (k + 1.5)) / n;
        pts.push(`${round3(10 + R * (0.3 * Math.cos(a) + 0.7 * Math.cos(b)))} ${round3(10 + R * (0.3 * Math.sin(a) + 0.7 * Math.sin(b)))}`);
      }
    }
    const d = `M${pts.join(' L')} Z`;
    const out = linesToArcs(parsePathData(d), 0.01);
    expect(count(out, 'L')).toBe(0);
    expect(hausdorff(d, out)).toBeLessThanOrEqual(0.01 + 1e-5);
    const found = detectLineArcs(parsePathData(d), 0.01);
    expect(found).toHaveLength(1);
    expect(Math.hypot(found[0]!.cx - 10, found[0]!.cy - 10)).toBeLessThan(0.002);
    expect(Math.abs(found[0]!.r - r)).toBeLessThan(0.01);
  });

  it('stays within the tolerance on random polylines of arcs, lines and noise', () => {
    const rand = rng(77);
    for (let trial = 0; trial < 25; trial++) {
      const tol = [0.002, 0.01, 0.05][trial % 3]!;
      let x = 0;
      let y = 0;
      let heading = 0;
      const pts = ['0 0'];
      for (let piece = 0; piece < 6; piece++) {
        const kind = rand();
        if (kind < 0.4) {
          // Arc of random radius and turn, polygonized with random steps.
          const r = 0.5 + rand() * 20;
          const turn = (rand() < 0.5 ? -1 : 1) * (0.3 + rand() * 4);
          const steps = 3 + Math.floor(rand() * 40);
          const cx = x - r * Math.sin(heading) * Math.sign(turn);
          const cy = y + r * Math.cos(heading) * Math.sign(turn);
          const a0 = Math.atan2(y - cy, x - cx);
          for (let k = 1; k <= steps; k++) {
            const a = a0 + (turn * k) / steps;
            pts.push(`${round3(cx + r * Math.cos(a))} ${round3(cy + r * Math.sin(a))}`);
          }
          x = cx + r * Math.cos(a0 + turn);
          y = cy + r * Math.sin(a0 + turn);
          heading += turn;
        } else if (kind < 0.7) {
          const l = 1 + rand() * 10;
          x += l * Math.cos(heading);
          y += l * Math.sin(heading);
          pts.push(`${round3(x)} ${round3(y)}`);
        } else {
          for (let k = 0; k < 8; k++) {
            x += rand() - 0.5;
            y += rand() - 0.5;
            pts.push(`${round3(x)} ${round3(y)}`);
          }
          heading = rand() * 2 * Math.PI;
        }
      }
      const d = `M${pts.join(' L')}${trial % 2 ? ' Z' : ''}`;
      const out = linesToArcs(parsePathData(d), tol);
      expect(hausdorff(d, out)).toBeLessThanOrEqual(tol + 1e-5);
    }
  }, 60_000);

  it('reconstructs the circles of a KiCad board converted from Gerber', () => {
    const circles = [
      [57, 3, 3], [57, 37, 3], [3, 37, 3], [3, 3, 3],
      [10, 10, 1], [20, 10, 0.8], [30, 10, 1.25], [40, 10, 0.6], [10, 30, 1.5], [50, 30, 0.9], [25, 30, 1],
      [10, 10, 1.5], [20, 10, 1.3], [30, 10, 1.75], [40, 10, 1.1], [10, 30, 2], [50, 30, 1.4],
      [34, 22, 1], [36, 22, 1], [34, 22, 1.5], [36, 22, 1.5],
      [47, 17.5, 0.5], [47, 18.5, 0.5], [49, 17.5, 0.5], [49, 18.5, 0.5],
      [47, 17.5, 1], [47, 18.5, 1], [49, 17.5, 1], [49, 18.5, 1],
      [40, 20, 7.8], [40, 20, 8.2]
    ];
    const found = [];
    let before = 0;
    let after = 0;
    for (const d of [...fixture('gerber/f-cu.svg'), ...fixture('gerber/edge-cuts.svg')]) {
      const path = new SVGD(d);
      found.push(...path.detectLineArcs(0.01));
      before += path.toString().length;
      after += path.linesToArcs(0.01).toString().length;
    }
    for (const [cx, cy, r] of circles) {
      const hit = found.find((c) => Math.hypot(c.cx - cx!, c.cy - cy!) < 0.02 && Math.abs(c.r - r!) < 0.02);
      expect(hit, `circle ${cx} ${cy} r${r}`).toBeDefined();
    }
    expect(after).toBeLessThan(0.35 * before);
  });

  it('bounds the ground fill polygon by the tolerance', () => {
    const fill = fixture('gerber/f-cu.svg').reduce((a, b) => (a.length > b.length ? a : b));
    const out = linesToArcs(parsePathData(fill), 0.01);
    expect(count(out, 'A')).toBeGreaterThanOrEqual(30);
    expect(hausdorff(fill, out)).toBeLessThanOrEqual(0.01 + 1e-5);
  }, 60_000);

  it('measures the tolerance after pending transforms', () => {
    const d = polygon(0, 0, 1, 64);
    const path = new SVGD(d).scale(10).linesToArcs(0.05);
    expect(path.toString()).not.toMatch(/[Ll]/);
    expect(new SVGD(d).scale(10).detectLineArcs(0.05)[0]!.r).toBeCloseTo(10, 2);
  });

  it('rejects invalid tolerances', () => {
    expect(() => linesToArcs(parsePathData('M0 0 L1 1'), 0)).toThrow(RangeError);
    expect(() => linesToArcs(parsePathData('M0 0 L1 1'), Number.NaN)).toThrow(RangeError);
  });
});
