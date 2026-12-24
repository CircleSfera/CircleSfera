import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { BrandName } from './BrandName';

const SOURCES = import.meta.glob<string>('../../**/*.tsx', {
  eager: true,
  import: 'default',
  query: '?raw',
});

describe('BrandName', () => {
  it('writes the name beside the logo', () => {
    render(<BrandName />);
    expect(screen.getByText('CircleSfera')).toHaveClass('brand-wordmark');
  });

  it('is the only place that writes the name as the brand', () => {
    const files = Object.entries(SOURCES);
    expect(files.length).toBeGreaterThan(100);
    const others = files
      .filter(([path]) => !/BrandName(\.test)?\.tsx$/.test(path))
      .filter(([, source]) => source.includes('brand-wordmark'))
      .map(([path]) => path);
    expect(others).toEqual([]);
  });
});
