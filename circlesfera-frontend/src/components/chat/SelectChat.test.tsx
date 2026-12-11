import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { renderWithProviders } from '../../test/test-utils';
import SelectChat from './SelectChat';

describe('SelectChat', () => {
  it('asks to choose a chat on the flat page, with no glow of the brand behind it', () => {
    const { container } = renderWithProviders(<SelectChat />);

    expect(screen.getByText('Your Messages')).toBeInTheDocument();
    expect(container.querySelector('[class*="blur-["]')).toBeNull();
    expect(container.querySelector('.mix-blend-screen')).toBeNull();
  });
});
