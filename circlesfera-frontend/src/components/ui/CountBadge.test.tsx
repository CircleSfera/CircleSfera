import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { CountBadge } from './CountBadge';

describe('CountBadge', () => {
  it('draws nothing when nothing waits', () => {
    const { container } = render(<CountBadge count={0} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('says how many wait, and stops counting at 99', () => {
    const { rerender } = render(<CountBadge count={7} />);
    expect(screen.getByText('7')).toBeInTheDocument();
    rerender(<CountBadge count={140} />);
    expect(screen.getByText('99+')).toBeInTheDocument();
  });
});
