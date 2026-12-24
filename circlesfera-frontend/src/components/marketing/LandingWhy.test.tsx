import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { renderWithProviders } from '../../test/test-utils';
import { LandingWhy } from './LandingWhy';

describe('LandingWhy', () => {
  it('goes through one feed, the promoted post among the rest', async () => {
    const user = userEvent.setup();
    const { container } = renderWithProviders(<LandingWhy />);

    // One list of posts and no tab to pick a kind of post.
    expect(screen.queryAllByRole('radio')).toHaveLength(0);
    expect(screen.queryAllByRole('tab')).toHaveLength(0);
    const posts = [...container.querySelectorAll<HTMLElement>('ol > li')];
    expect(
      posts.map((post) => [
        within(post).getByText(/^@/).textContent,
        /Promoted/.test(post.textContent ?? ''),
      ]),
    ).toEqual([
      ['@marta', false],
      ['@norte', true],
      ['@sara', false],
    ]);

    // The drawing of the phone is left out of what is read aloud: whose post
    // it is comes with the answer.
    const answer = () => screen.getByRole('list').textContent;
    const pick = (name: RegExp) => screen.getByRole('button', { name });
    expect(pick(/Marta/)).toHaveAttribute('aria-pressed', 'true');
    expect(answer()).toContain('You follow @marta.');
    await user.click(pick(/Norte/));
    expect(answer()).toContain('@norte');
    expect(pick(/Norte/)).toHaveAttribute('aria-pressed', 'true');
    expect(pick(/Marta/)).toHaveAttribute('aria-pressed', 'false');
    await user.click(pick(/Sara/));
    expect(answer()).toContain('mountain');
    expect(screen.getByText('Post by @sara')).toBeInTheDocument();
    await user.click(pick(/Marta/));
    expect(answer()).toContain('You follow @marta.');
  });
});
