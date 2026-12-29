import { act, fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../test/test-utils';
import type { Message } from '../../types';
import SharedStory from './SharedStory';

const openStories = vi.hoisted(() => vi.fn());
vi.mock('../../stores/storyStore', () => ({
  useStoryStore: (selector: (state: object) => unknown) =>
    selector({ openStories }),
}));

const NOW = new Date('2026-01-01T10:00:00Z').getTime();
const HOUR = 60 * 60 * 1000;
const CLOSED = 'This story is no longer available.';

const storyOf = (over: object = {}) =>
  ({
    id: 'story-1',
    profileId: 'author',
    url: 'https://cdn.example.com/story.jpg',
    mediaType: 'image',
    expiresAt: new Date(NOW + HOUR).toISOString(),
    ...over,
  }) as unknown as Message['story'];

const renderCard = (
  story: Message['story'],
  currentUserId = 'reader',
  lng: 'en' | 'es' = 'en',
) =>
  renderWithProviders(
    <SharedStory story={story} isMe={false} currentUserId={currentUserId} />,
    { lng },
  );

const pass = (ms: number) =>
  act(() => {
    vi.advanceTimersByTime(ms);
  });

const expectClosed = (text = CLOSED) => {
  expect(screen.getByText(text)).toBeInTheDocument();
  expect(screen.queryByRole('button')).not.toBeInTheDocument();
  expect(screen.queryByRole('img')).not.toBeInTheDocument();
};

describe('SharedStory', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: NOW });
    openStories.mockClear();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('opens the story while it runs', () => {
    const story = storyOf();
    renderCard(story);

    fireEvent.click(screen.getByRole('button'));

    expect(openStories).toHaveBeenCalledWith([story], 0);
    expect(screen.getByAltText('Story')).toBeInTheDocument();
    expect(screen.queryByText(CLOSED)).not.toBeInTheDocument();
  });

  it.each([
    ['en', CLOSED],
    ['es', 'Esta historia ya no está disponible.'],
  ] as const)(
    'says in %s that a story it was not given is no longer available',
    (lng, text) => {
      renderCard(null, 'reader', lng);
      expectClosed(text);
    },
  );

  it('closes on its own when the story ends in an open conversation', () => {
    renderCard(storyOf());

    pass(HOUR - 1);
    expect(screen.getByRole('button')).toBeInTheDocument();
    pass(1);
    expectClosed();
  });

  it('waits for the end of a story further away than a timer takes', () => {
    const wait = 30 * 24 * HOUR;
    renderCard(storyOf({ expiresAt: new Date(NOW + wait).toISOString() }));

    pass(wait - 1);
    expect(screen.getByRole('button')).toBeInTheDocument();
    pass(1);
    expectClosed();
  });

  it('stays open past its end for its author, and when a highlight keeps it', () => {
    const { unmount } = renderCard(storyOf(), 'author');
    pass(2 * HOUR);
    expect(screen.getByRole('button')).toBeInTheDocument();
    unmount();

    renderCard(storyOf({ openAfterEnd: true }));
    pass(2 * HOUR);
    expect(screen.getByRole('button')).toBeInTheDocument();
  });
});
