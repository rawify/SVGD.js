import type { ParseOptions, PathSegment } from './types.js';

/** Syntax error in path data, with the index of the first invalid character. */
export class PathDataError extends SyntaxError {
  /** Index of the first invalid character (the input length for unexpected ends). */
  readonly position: number;

  constructor(message: string, position: number) {
    super(`${message} at position ${position}`);
    this.name = 'PathDataError';
    this.position = position;
  }
}

// Argument count per command letter (upper case); 0 = Z, -1 = not a command.
const ARITY = new Int8Array(128).fill(-1);
const ARITIES = [
  ['M', 2],
  ['L', 2],
  ['H', 1],
  ['V', 1],
  ['C', 6],
  ['S', 4],
  ['Q', 4],
  ['T', 2],
  ['A', 7],
  ['Z', 0]
] as const;
for (const [letter, count] of ARITIES) {
  ARITY[letter.charCodeAt(0)] = count;
  ARITY[letter.toLowerCase().charCodeAt(0)] = count;
}

/** SVG `wsp`: space, tab, line feed, form feed, carriage return. */
const isSpace = (c: number): boolean => c === 32 || c === 9 || c === 10 || c === 13 || c === 12;
const COMMA = 44;

/** A character for an error message: quoted if visible, otherwise as its code point (`U+000B`). */
function describeCharacter(s: string, i: number): string {
  const code = s.codePointAt(i) ?? 0;
  const char = String.fromCodePoint(code);
  return /^[\p{L}\p{M}\p{N}\p{P}\p{S}]$/u.test(char)
    ? `"${char}"`
    : `U+${code.toString(16).toUpperCase().padStart(4, '0')}`;
}

const isDigit = (c: number): boolean => c >= 48 && c <= 57;

/** Scanner state that survives between chunks of a stream. */
export type ScanState = {
  /** Char code of the active command letter, 0 before the first one. */
  command: number;
  /** A command letter was read but its first argument group is still missing. */
  pending: boolean;
  /** Nothing has been emitted yet. */
  first: boolean;
};

export const createScanState = (): ScanState => ({ command: 0, pending: false, first: true });

class Incomplete {}
const INCOMPLETE = new Incomplete();

/** End index of the number starting at `i`, or -1 if there is none. */
function numberEnd(s: string, i: number, n: number, final: boolean): number {
  let j = i;
  let c = s.charCodeAt(j);

  // Optional sign (43 = '+', 45 = '-').
  if (c === 43 || c === 45) c = s.charCodeAt(++j);

  // Integer part, then an optional fraction (46 = '.'); at least one digit is required.
  let digits = false;
  while (isDigit(c)) {
    digits = true;
    c = s.charCodeAt(++j);
  }
  if (c === 46) {
    c = s.charCodeAt(++j);
    while (isDigit(c)) {
      digits = true;
      c = s.charCodeAt(++j);
    }
  }
  if (!digits) return -1;

  // Exponent (101 = 'e', 69 = 'E'): only consumed when digits follow, otherwise the 'e' is not ours.
  if (c === 101 || c === 69) {
    let k = j + 1;
    let e = s.charCodeAt(k);
    if (e === 43 || e === 45) e = s.charCodeAt(++k);

    if (isDigit(e)) {
      while (isDigit(s.charCodeAt(k))) k++;
      j = k;
    } else if (k >= n && !final) {
      return n; // exponent may continue in the next chunk
    }
  }
  return j;
}

/**
 * Parses as many complete segments of `s` (from `start`) as possible and returns the index where it stopped.
 * With `final === false`, a segment whose last number touches the end of `s` is left for the next chunk.
 */
export function scanPathData(
  s: string,
  start: number,
  final: boolean,
  state: ScanState,
  out: PathSegment[],
  strict = false,
  /** Added to reported error positions (characters of a stream consumed before `s`). */
  offset = 0
): number {
  const n = s.length;
  const args = [0, 0, 0, 0, 0, 0, 0];
  let i = start;

  const fail = (message: string, at: number): never => {
    throw new PathDataError(message, at + offset);
  };

  // Reads one argument group of the active command into `args`; throws INCOMPLETE if the input runs out.
  // Arguments are separated by comma-wsp (at most one comma); before the first one only wsp is allowed.
  const readGroup = (count: number, arc: boolean): void => {
    for (let k = 0; k < count; k++) {
      while (i < n && isSpace(s.charCodeAt(i))) i++;
      if (k > 0 && i < n && s.charCodeAt(i) === COMMA) {
        i++;
        while (i < n && isSpace(s.charCodeAt(i))) i++;
      }
      if (i >= n) throw INCOMPLETE;
      if (s.charCodeAt(i) === COMMA) fail('Unexpected comma', i);

      // Arc flags are single characters '0' or '1' (48/49), so `01.5` reads as flag 0, flag 1, number .5.
      if (arc && (k === 3 || k === 4)) {
        const c = s.charCodeAt(i);
        if (c !== 48 && c !== 49) fail(`Expected arc flag but got ${describeCharacter(s, i)}`, i);
        args[k] = c - 48;
        i++;
        continue;
      }

      const end = numberEnd(s, i, n, final);
      // A lone sign or dot at the chunk end may still become a number.
      if (end < 0 && !final && /^[+-]?\.?$/.test(s.slice(i))) throw INCOMPLETE;
      if (end < 0) {
        if (ARITY[s.charCodeAt(i)]! >= 0 || i >= n) {
          fail(`Expected ${count} numbers after ${String.fromCharCode(state.command)}`, i);
        }
        fail(`Unexpected character ${describeCharacter(s, i)}`, i);
      }
      if (end >= n && !final) throw INCOMPLETE;

      const value = +s.slice(i, end);
      if (!Number.isFinite(value)) fail(`Invalid number ${s.slice(i, end)}`, i);

      // Negative radii are taken as their absolute value (SVG error handling), unless strict.
      if (arc && k < 2 && value < 0) {
        if (strict) fail(`Arc radius must be non-negative: ${value}`, i);
        args[k] = -value;
      } else {
        args[k] = value;
      }
      i = end;
    }
  };

  for (;;) {
    while (i < n && isSpace(s.charCodeAt(i))) i++;
    if (i >= n) return i;

    let c = s.charCodeAt(i);
    if (c === COMMA) {
      // One comma may separate repeated argument groups of the same command, nothing else.
      const comma = i;
      if (state.command === 0 || state.pending) fail('Unexpected comma', comma);
      i++;
      while (i < n && isSpace(s.charCodeAt(i))) i++;
      if (i >= n) {
        if (final) fail('Unexpected comma', comma);
        return comma; // the next chunk decides
      }
      c = s.charCodeAt(i);
      if (c === COMMA) fail('Unexpected comma', i);
      if (c < 128 && ARITY[c]! >= 0) fail('Unexpected comma', comma);
    }

    const arity = c < 128 ? ARITY[c]! : -1;
    if (arity >= 0) {
      if (state.pending) fail(`Expected numbers after ${String.fromCharCode(state.command)}`, i);
      // SVG: path data must begin with a moveto.
      if (state.first && c !== 77 && c !== 109) fail('Path data must start with M or m', i);
      i++;
      if (arity === 0) {
        out.push({ type: 'Z' });
        state.command = 0;
        state.first = false;
        continue;
      }
      state.command = c;
      state.pending = true;
    } else if (state.command === 0) {
      fail(state.first ? 'Path data must start with M or m' : 'Implicit command without previous command', i);
    }

    const command = state.command;
    const groupStart = i;
    // Clearing bit 5 (32) maps an ASCII letter to upper case; 65 = 'A'.
    const upper = command & ~32;
    try {
      readGroup(ARITY[command]!, upper === 65);
    } catch (error) {
      if (error !== INCOMPLETE) throw error;
      if (final) fail(`Unexpected end of path data after ${String.fromCharCode(command)}`, n);
      return groupStart;
    }

    // Lower-case letters (> 96) are relative commands.
    const relative = command > 96;
    switch (upper) {
      case 77: // M
        out.push({ type: 'M', relative, x: args[0]!, y: args[1]! });
        state.command = relative ? 108 : 76; // further pairs are implicit linetos
        break;
      case 76: // L
        out.push({ type: 'L', relative, x: args[0]!, y: args[1]! });
        break;
      case 72: // H
        out.push({ type: 'H', relative, x: args[0]! });
        break;
      case 86: // V
        out.push({ type: 'V', relative, y: args[0]! });
        break;
      case 67: // C
        out.push({
          type: 'C',
          relative,
          x1: args[0]!,
          y1: args[1]!,
          x2: args[2]!,
          y2: args[3]!,
          x: args[4]!,
          y: args[5]!
        });
        break;
      case 83: // S
        out.push({ type: 'S', relative, x2: args[0]!, y2: args[1]!, x: args[2]!, y: args[3]! });
        break;
      case 81: // Q
        out.push({ type: 'Q', relative, x1: args[0]!, y1: args[1]!, x: args[2]!, y: args[3]! });
        break;
      case 84: // T
        out.push({ type: 'T', relative, x: args[0]!, y: args[1]! });
        break;
      default: // A
        out.push({
          type: 'A',
          relative,
          rx: args[0]!,
          ry: args[1]!,
          xAxisRotation: args[2]!,
          largeArc: args[3] as 0 | 1,
          sweep: args[4] as 0 | 1,
          x: args[5]!,
          y: args[6]!
        });
    }
    state.pending = false;
    state.first = false;
  }
}

/**
 * Parses SVG path data into segments following the SVG grammar: arguments are separated by whitespace
 * and at most one comma (none before the first argument of a command or after the last one), implicit
 * command repetition and compact arc flags (`a1 1 0 01.5.5`) are supported.
 *
 * With `recover: true`, invalid data does not throw: the segments completed before the first error are
 * returned (as browsers render path data up to the last complete segment) and the error goes to `onError`.
 * @throws PathDataError (a SyntaxError) with the position of the first invalid character.
 */
export function parsePathData(input: string, options: ParseOptions = {}): PathSegment[] {
  const out: PathSegment[] = [];

  // `none` is the CSS keyword for no path (SVG 2).
  if (input.trim() === 'none') {
    return out;
  }

  try {
    scanPathData(input, 0, true, createScanState(), out, options.strict);
  } catch (error) {
    if (!options.recover || !(error instanceof PathDataError)) throw error;
    options.onError?.(error);
  }

  return out;
}
