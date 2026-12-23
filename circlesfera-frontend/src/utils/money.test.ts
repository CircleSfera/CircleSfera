import { describe, expect, it } from 'vitest';
import { formatCents, formatWholeEuros, parseCents } from './money';

describe('formatCents', () => {
  it('formats cents in euros by default, in the app language', () => {
    expect(formatCents(123456, 'en')).toBe('€1,234.56');
    expect(formatCents(12345678, 'es')).toMatch(/^123\.456,78\s€$/);
  });

  it('uses the given currency whatever its case', () => {
    expect(formatCents(500, 'en', 'usd')).toBe('$5.00');
  });
});

describe('formatWholeEuros', () => {
  it('writes a whole amount with no decimals, in the app language', () => {
    expect(formatWholeEuros(2, 'en')).toBe('€2');
    expect(formatWholeEuros(50, 'es')).toMatch(/^50\s€$/);
  });
});

describe('parseCents', () => {
  it.each([
    ['24,20', 2420],
    ['24.2', 2420],
    [' 24 ', 2400],
    ['0,07', 7],
    ['1.10', 110],
  ])('reads %s', (typed, cents) => {
    expect(parseCents(typed)).toBe(cents);
  });

  it.each(['', 'ten', '1.234,50', '2,345', '-3', '4,'])(
    'does not guess at %s',
    (typed) => {
      expect(parseCents(typed)).toBeNull();
    },
  );
});
