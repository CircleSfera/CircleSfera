import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { renderWithProviders } from '../../test/test-utils';
import { WhyDemo } from './WhyDemo';

describe('WhyDemo', () => {
  it('answers with the reasons the app gives, for the example picked', async () => {
    const user = userEvent.setup();
    const { i18n } = renderWithProviders(<WhyDemo />);

    const picked = (key: string) =>
      screen.getByRole('button', {
        name: i18n!.t(`landing.why.examples.${key}`),
      });
    expect(picked('friend')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('@marta')).toBeInTheDocument();
    const before = screen.getAllByRole('listitem').map((r) => r.textContent);

    await user.click(picked('promotion'));

    expect(picked('promotion')).toHaveAttribute('aria-pressed', 'true');
    expect(picked('friend')).toHaveAttribute('aria-pressed', 'false');
    const after = screen.getAllByRole('listitem').map((r) => r.textContent);
    expect(after).not.toEqual(before);
    expect(after.join(' ')).toContain('cafe.norte');
  });
});
