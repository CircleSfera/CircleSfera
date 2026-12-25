import { screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../test/test-utils';
import ProfileTabs from './ProfileTabs';

describe('ProfileTabs', () => {
  it.each([
    [true, ['Posts', 'Frames', 'Saved', 'Tagged']],
    [false, ['Posts', 'Frames', 'Tagged']],
  ])('shows its tabs (one’s own: %s)', (isMe, tabs) => {
    renderWithProviders(
      <ProfileTabs
        activeTab="posts"
        setActiveTab={vi.fn()}
        isMe={isMe}
        canView
      />,
    );
    expect(
      screen
        .getAllByRole('button')
        .map((tab) => tab.getAttribute('aria-label')),
    ).toEqual(tabs);
  });
});
