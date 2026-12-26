import { fireEvent, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { FrameFollow } from '../../hooks/useFrameFollow';
import { renderWithProviders } from '../../test/test-utils';
import type { Post } from '../../types';
import FrameOverlayInfo from './FrameOverlayInfo';

const frame = (over: Partial<Post> = {}) =>
  ({
    id: 'frame-1',
    profileId: 'author',
    caption: '',
    profile: { id: 'author', username: 'maker' },
    audio: null,
    audioId: null,
    studioTemplate: null,
    madeWithTemplate: null,
    ...over,
  }) as unknown as Post;
const show = (
  post: Post,
  follow: FrameFollow = {
    button: 'follow',
    follow: vi.fn(),
    isFollowing: false,
  },
) =>
  renderWithProviders(
    <FrameOverlayInfo
      post={post}
      follow={follow}
      isCaptionExpanded={false}
      onCaptionExpandedChange={vi.fn()}
      onWhy={onWhy}
      onAdOpen={vi.fn()}
    />,
  );
const onWhy = vi.fn();

describe('an ad among Frames', () => {
  it('says it is one, who it is for and who pays, and why it is shown', () => {
    show(
      frame({
        isPromoted: true,
        ad: {
          id: 'ad-1',
          placement: 'FRAMES',
          objective: 'LINK_CLICKS',
          advertiser: 'Acme SL',
          payer: 'Acme Group',
          destinationUrl: 'https://www.acme.test/sale',
          reasons: {
            language: null,
            country: null,
            interests: [],
            context: false,
          },
        },
      }),
    );
    expect(screen.getByText('Ad from Acme SL')).toBeInTheDocument();
    expect(screen.getByText('Paid for by Acme Group')).toBeInTheDocument();
    expect(screen.getByText('acme.test')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Visit website' })).toHaveAttribute(
      'href',
      'https://www.acme.test/sale',
    );
    fireEvent.click(screen.getByRole('button', { name: /^Ad\./ }));
    expect(onWhy).toHaveBeenCalledTimes(1);
  });

  it('says nothing of the sort on any other Frame', () => {
    show(frame());
    expect(screen.queryByText(/^Ad/)).toBeNull();
  });
});

describe('following from a Frame', () => {
  it('offers to follow', () => {
    const follow = vi.fn();
    show(frame(), { button: 'follow', follow, isFollowing: false });
    fireEvent.click(screen.getByRole('button', { name: 'Follow' }));
    expect(follow).toHaveBeenCalledTimes(1);
  });

  it('says a request was sent, with nothing to tap', () => {
    show(frame(), { button: 'requested', follow: vi.fn(), isFollowing: false });
    expect(screen.getByRole('button', { name: 'Requested' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Follow' })).toBeNull();
  });

  it('shows no button when there is nothing to offer', () => {
    show(frame(), { button: null, follow: vi.fn(), isFollowing: false });
    expect(screen.queryByRole('button')).toBeNull();
  });
});

describe('a Frame’s template', () => {
  it('can be used from the Frame, with how many have used it', () => {
    show(frame({ studioTemplate: { id: 't', uses: 12 } }));
    expect(
      screen.getByRole('link', { name: 'Use template · 12 uses' }),
    ).toHaveAttribute('href', '/edits?template=frame-1');
  });

  it('says one use in the singular', () => {
    show(frame({ studioTemplate: { id: 't', uses: 1 } }));
    expect(screen.getByText('Use template · 1 use')).toBeInTheDocument();
  });

  it('credits the template a Frame was made with, linking to its Frame', () => {
    show(
      frame({ madeWithTemplate: { postId: 'source', username: 'creator' } }),
    );
    expect(
      screen.getByRole('link', { name: 'Template by @creator' }),
    ).toHaveAttribute('href', '/p/source');
  });

  it('shows neither for a Frame without a template', () => {
    show(frame());
    expect(screen.queryByText(/template/i)).not.toBeInTheDocument();
  });
});
