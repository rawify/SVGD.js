/**
 * Relative threshold below which the leading coefficient of a polynomial counts as zero, measured
 * against the largest coefficient. Degree-elevated quadratics, for example, leave a leading cubic
 * coefficient that is only rounding noise.
 */
const DEGENERATE = 1e-12;

/**
 * Real roots of a·t² + b·t + c, appended to `out` (unsorted, unfiltered).
 *
 * Numerically stable: the root of larger magnitude comes from q = -(b + sign(b)·√disc) / 2 as q / a,
 * the other one as c / q, so neither suffers from cancellation. A leading coefficient that is tiny
 * relative to the others makes the equation linear.
 */
export function quadraticRoots(a: number, b: number, c: number, out: number[]): void {
  const scale = Math.max(Math.abs(a), Math.abs(b), Math.abs(c));
  if (scale === 0 || !Number.isFinite(scale)) return;

  if (Math.abs(a) <= DEGENERATE * scale) {
    if (Math.abs(b) > DEGENERATE * scale) {
      out.push(-c / b);
    }
    return;
  }

  // Scale the coefficients to avoid overflow of b² for huge inputs.
  const A = a / scale;
  const B = b / scale;
  const C = c / scale;
  const disc = B * B - 4 * A * C;
  if (disc < 0) return;

  const q = -0.5 * (B + (B < 0 ? -1 : 1) * Math.sqrt(disc));
  out.push(q / A);
  if (q !== 0) {
    out.push(C / q);
  }
}

/** Parameters t ∈ (0, 1) where a 1D cubic Bézier p0..p3 has a vanishing derivative. */
export function cubicExtremaParameters(p0: number, p1: number, p2: number, p3: number, out: number[]): void {
  quadraticRoots(-p0 + 3 * p1 - 3 * p2 + p3, 2 * (p0 - 2 * p1 + p2), p1 - p0, out);
}

/** Parameter t of the extremum of a 1D quadratic Bézier p0..p2, or NaN if there is none. */
export function quadraticExtremumParameter(p0: number, p1: number, p2: number): number {
  const den = p0 - 2 * p1 + p2;
  return den === 0 ? NaN : (p0 - p1) / den;
}

/**
 * Real roots of a·t³ + b·t² + c·t + d, appended to `out` (unsorted). Falls back to `quadraticRoots` when
 * the leading coefficient is negligible; otherwise the depressed cubic is solved in trigonometric or
 * Cardano form and every root is polished with Newton steps on the original polynomial.
 */
export function cubicRoots(a: number, b: number, c: number, d: number, out: number[]): void {
  const scale = Math.max(Math.abs(a), Math.abs(b), Math.abs(c), Math.abs(d));
  if (scale === 0 || !Number.isFinite(scale)) return;

  if (Math.abs(a) <= DEGENERATE * scale) {
    quadraticRoots(b, c, d, out);
    return;
  }

  const B = b / a;
  const C = c / a;
  const D = d / a;

  // t = s - B/3: s³ + p s + q = 0
  const shift = B / 3;
  const p = C - B * shift;
  const q = 2 * shift * shift * shift - shift * C + D;

  const roots: number[] = [];
  const disc = (q * q) / 4 + (p * p * p) / 27;
  if (p === 0 && q === 0) {
    roots.push(0);
  } else if (disc > 0) {
    const r = Math.sqrt(disc);
    const u = Math.cbrt(-q / 2 + (q < 0 ? r : -r));
    // u·v = -p/3; take the larger-magnitude u for stability.
    roots.push(u === 0 ? Math.cbrt(-q) : u - p / (3 * u));
  } else {
    // Three real roots: trigonometric form. The clamp guards acos against rounding just outside [-1, 1].
    const m = 2 * Math.sqrt(-p / 3);
    const theta = Math.acos(Math.max(-1, Math.min(1, (3 * q) / (p * m)))) / 3;
    for (let k = 0; k < 3; k++) {
      roots.push(m * Math.cos(theta - (2 * Math.PI * k) / 3));
    }
  }

  // Newton polishing: stop as soon as a step no longer reduces the residual.
  for (const s of roots) {
    let t = s - shift;
    for (let k = 0; k < 4; k++) {
      const f = ((a * t + b) * t + c) * t + d;
      const df = (3 * a * t + 2 * b) * t + c;
      if (df === 0) break;
      const next = t - f / df;
      if (
        !Number.isFinite(next)
        || Math.abs(((a * next + b) * next + c) * next + d) >= Math.abs(f)
      ) {
        break;
      }
      t = next;
    }
    out.push(t);
  }
}
