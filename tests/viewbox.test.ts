import { describe, expect, it } from 'vitest';
import { parseViewBox } from '../src/viewbox.js';

describe('parseViewBox', () => {
  it.each(['0 nope 0 10 20', '0 0 10 20 Infinity'])(
    'rejects invalid coordinates instead of dropping them: %s',
    (input) => {
      expect(() => parseViewBox(input)).toThrow('Invalid viewBox string');
    }
  );

  it('preserves finite coordinates separated by commas and whitespace', () => {
    expect(parseViewBox(' -2, 3 1e2, 50 ')).toEqual({ x: -2, y: 3, width: 100, height: 50 });
  });
});
