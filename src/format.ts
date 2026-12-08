import type { PathSegment } from './types.js';

const POW10 = Array.from({ length: 23 }, (_, i) => 10 ** i);

/** Rounds to `precision` decimals; exact for every result that fits into a double's integer range. */
export function roundTo(value: number, precision: number): number {
  const factor = POW10[precision];

  if (factor === undefined) {
    // Beyond 10^22 the factor is inexact: round to the equivalent number of significant digits.
    if (value === 0 || !Number.isFinite(value) || !(precision > 0)) return value;

    const digits = precision + Math.floor(Math.log10(Math.abs(value))) + 1;
    // A double carries at most 17 significant digits; there is nothing left to round.
    if (digits >= 17) return value;
    if (digits < 1) {
      // The value lies below the last kept decimal: it rounds to one unit of it or to zero.
      return Math.abs(value) >= 0.5 * 10 ** -precision
        ? Math.sign(value) * 10 ** -precision
        : 0;
    }
    return Number(value.toPrecision(digits));
  }

  const scaled = value * factor;
  // From 2^52 on, every double is an integer: the value has no decimals to round.
  if (Math.abs(scaled) >= 2 ** 52) return value;

  // Halves round away from zero, so mirrored drawings stay mirrored (Math.round rounds -2.5 to -2).
  // k / 10^p is the double nearest to the decimal, so String() prints exactly that decimal.
  const result = Math.sign(scaled) * Math.round(Math.abs(scaled)) / factor;
  // Normalizes -0 to 0.
  return result === 0 ? 0 : result;
}

/** Plain decimal notation: rounded to `precision` decimals, or the shortest round-trip form for `null`. */
export function formatNumber(value: number, precision: number | null): string {
  if (!Number.isFinite(value)) {
    throw new RangeError(`Cannot serialize non-finite value: ${value}`);
  }

  if (precision !== null && !(Number.isInteger(precision) && precision >= 0)) {
    throw new RangeError(`Precision must be a non-negative integer or null: ${precision}`);
  }

  const v = precision === null ? value : roundTo(value, precision);
  return v === 0 ? '0' : String(v);
}

/**
 * Shortest valid SVG number for a value: drops the leading zero (`.5`, `-.5`) and uses an exponent
 * where that is shorter (`1e3`, `5e-5`).
 */
export function minifyNumber(value: number, precision: number | null, dropLeadingZero = true): string {
  const plain = formatNumber(value, precision);

  // Fast path: no exponent and fewer than three zeros that an exponent could absorb.
  if (!plain.includes('e') && !plain.endsWith('000') && !plain.includes('.000')) {
    if (!dropLeadingZero) return plain;
    if (plain.startsWith('0.')) return plain.slice(1);
    if (plain.startsWith('-0.')) return '-' + plain.slice(2);
    return plain;
  }

  // 45 = '-'
  const negative = plain.charCodeAt(0) === 45;
  const sign = negative ? '-' : '';
  const body = negative ? plain.slice(1) : plain;

  // Decompose into significant digits and a decimal exponent: value = digits * 10^exp.
  let digits: string;
  let exp: number;
  const e = body.indexOf('e');
  const mantissa = e < 0 ? body : body.slice(0, e);
  const baseExp = e < 0 ? 0 : Number(body.slice(e + 1));
  const dot = mantissa.indexOf('.');

  if (dot < 0) {
    digits = mantissa;
    exp = baseExp;
  } else {
    digits = mantissa.slice(0, dot) + mantissa.slice(dot + 1);
    exp = baseExp - (mantissa.length - dot - 1);
  }

  // Strip leading zeros, then move trailing zeros into the exponent (48 = '0').
  let lead = 0;
  while (lead < digits.length - 1 && digits.charCodeAt(lead) === 48) lead++;
  digits = digits.slice(lead);

  let trail = digits.length;
  while (trail > 1 && digits.charCodeAt(trail - 1) === 48) trail--;
  exp += digits.length - trail;
  digits = digits.slice(0, trail);

  if (digits === '0') return '0';

  // Positional notation.
  let positional: string;
  if (exp >= 0) {
    positional = digits + '0'.repeat(exp);
  } else if (-exp < digits.length) {
    positional = `${digits.slice(0, digits.length + exp)}.${digits.slice(digits.length + exp)}`;
  } else {
    positional = `${dropLeadingZero ? '' : '0'}.${'0'.repeat(-exp - digits.length)}${digits}`;
  }

  const scientific = `${digits}e${exp}`;
  return sign + (exp !== 0 && scientific.length < positional.length ? scientific : positional);
}

const LETTERS: Record<PathSegment['type'], [string, string]> = {
  M: ['M', 'm'],
  L: ['L', 'l'],
  H: ['H', 'h'],
  V: ['V', 'v'],
  C: ['C', 'c'],
  S: ['S', 's'],
  Q: ['Q', 'q'],
  T: ['T', 't'],
  A: ['A', 'a'],
  Z: ['Z', 'z']
};

/** Command letter of a segment, lower case when relative. */
export function commandLetter(segment: PathSegment): string {
  return segment.type === 'Z' ? 'Z' : LETTERS[segment.type][segment.relative ? 1 : 0];
}

/** Numeric arguments of a segment in SVG order (arc flags as 0/1). */
export function segmentValues(segment: PathSegment): number[] {
  switch (segment.type) {
    case 'M':
    case 'L':
    case 'T':
      return [segment.x, segment.y];
    case 'H':
      return [segment.x];
    case 'V':
      return [segment.y];
    case 'C':
      return [segment.x1, segment.y1, segment.x2, segment.y2, segment.x, segment.y];
    case 'S':
      return [segment.x2, segment.y2, segment.x, segment.y];
    case 'Q':
      return [segment.x1, segment.y1, segment.x, segment.y];
    case 'A':
      return [
        segment.rx,
        segment.ry,
        segment.xAxisRotation,
        segment.largeArc,
        segment.sweep,
        segment.x,
        segment.y
      ];
    case 'Z':
      return [];
  }
}

/**
 * Serializes segments as readable path data (`M0 0 L10 10 Z`): one letter per segment, numbers rounded
 * to `precision` decimals (`null` keeps full precision). Use `optimizePathData` for compact output.
 */
export function encodePathData(segments: readonly PathSegment[], precision: number | null = 6): string {
  const p = precision === null ? null : Math.max(0, Math.floor(precision));
  let out = '';

  for (const segment of segments) {
    if (out) out += ' ';
    out += commandLetter(segment);

    const values = segmentValues(segment);
    for (let i = 0; i < values.length; i++) {
      if (i) out += ' ';
      // Arc flags (indices 3 and 4) are printed as-is, never rounded.
      out += segment.type === 'A' && (i === 3 || i === 4)
        ? String(values[i])
        : formatNumber(values[i]!, p);
    }
  }
  return out;
}
