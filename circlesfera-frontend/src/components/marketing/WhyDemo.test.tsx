import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { renderWithProviders } from '../../test/test-utils';
import { WhyDemo } from './WhyDemo';

describe('WhyDemo', () => {
  it('goes through one feed, the promoted post among the rest', async () => {
    const user = userEvent.setup();
    const { container } = renderWithProviders(<WhyDemo />);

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
      ['@cafe.norte', true],
      ['@sara', false],
      ['@marta', false],
    ]);

    // The drawing of the phone is left out of what is read aloud: the answer
    // names who each post is of.
    const answer = () => screen.getByRole('list').textContent;
    const next = screen.getByRole('button', { name: 'Next post' });
    expect(answer()).toContain('You follow @marta.');
    await user.click(next);
    expect(answer()).toContain('@cafe.norte');
    await user.click(next);
    expect(answer()).toContain('mountain');
    await user.click(next);
    expect(answer()).toContain('You follow @marta.');
  });
});
