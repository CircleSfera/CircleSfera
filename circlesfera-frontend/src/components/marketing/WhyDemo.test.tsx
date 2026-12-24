import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { renderWithProviders } from '../../test/test-utils';
import { WhyDemo } from './WhyDemo';

describe('WhyDemo', () => {
  it('goes through one feed, the promoted post among the rest', async () => {
    const user = userEvent.setup();
    const { i18n } = renderWithProviders(<WhyDemo />);
    const next = screen.getByRole('button', {
      name: i18n!.t('landing.why.next'),
    });
    const promoted = i18n!.t('post.header.promoted');
    // Only the post on screen is read out.
    const post = () =>
      within(screen.getAllByRole('list')[0]).getByRole('listitem');
    const answer = () => screen.getAllByRole('list')[1].textContent;

    // No tab for what is paid for: moving on is all there is to press.
    expect(screen.getAllByRole('button')).toEqual([next]);
    expect(post()).toHaveTextContent('@marta');
    expect(post()).not.toHaveTextContent(promoted);
    const first = answer();

    await user.click(next);
    expect(post()).toHaveTextContent('@cafe.norte');
    expect(post()).toHaveTextContent(promoted);
    expect(answer()).toContain('cafe.norte');
    expect(answer()).not.toBe(first);

    await user.click(next);
    expect(post()).toHaveTextContent('@sara');
    expect(post()).not.toHaveTextContent(promoted);

    await user.click(next);
    expect(post()).toHaveTextContent('@marta');
    expect(answer()).toBe(first);
  });
});
