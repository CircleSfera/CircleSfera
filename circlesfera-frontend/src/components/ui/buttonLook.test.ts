import { describe, expect, it } from 'vitest';
import { buttonLook } from './buttonLook';

describe('buttonLook', () => {
  const variants = [
    'primary',
    'secondary',
    'danger',
    'ghost',
    'outline',
    'success',
    'warning',
    'glass',
  ] as const;

  it('gives every action the same height, corner and text', () => {
    for (const variant of variants) {
      const classes = buttonLook(variant).split(' ');
      expect(classes).toEqual(
        expect.arrayContaining(['h-12', 'px-5', 'rounded-xl', 'text-sm']),
      );
    }
  });

  it('gives a round one with only an icon 44 px', () => {
    const classes = buttonLook('secondary', 'icon').split(' ');
    expect(classes).toEqual(expect.arrayContaining(['h-11', 'w-11']));
    expect(classes).not.toContain('h-12');
  });
});
