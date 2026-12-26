import type { ShownAd } from '@circlesfera/shared';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createRef } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { chatApi } from '../../services';
import { renderWithProviders } from '../../test/test-utils';
import type { Post } from '../../types';
import AdStrip from './AdStrip';
import PostHeader from './PostHeader';

const navigate = vi.hoisted(() => vi.fn());
vi.mock('react-router-dom', async (original) => ({
  ...(await original<typeof import('react-router-dom')>()),
  useNavigate: () => navigate,
}));

const post = {
  id: 'p1',
  profileId: 'shop',
  createdAt: new Date().toISOString(),
  media: [],
  profile: { id: 'shop', username: 'acme', fullName: 'Acme' },
  isPromoted: true,
} as unknown as Post;
const ad = (change: Partial<ShownAd> = {}): ShownAd => ({
  id: 'ad-1',
  placement: 'FEED',
  objective: 'REACH',
  advertiser: 'Acme SL',
  payer: null,
  destinationUrl: null,
  reasons: { language: null, country: null, interests: [], context: false },
  ...change,
});

describe('AdStrip', () => {
  const onOpen = vi.fn();
  const strip = (change: Partial<ShownAd> = {}) =>
    renderWithProviders(
      <AdStrip post={post} ad={ad(change)} onOpen={onOpen} />,
    );
  beforeEach(() => {
    vi.restoreAllMocks();
    onOpen.mockClear();
    navigate.mockClear();
  });

  it('names who the ad is for, and who pays when it is somebody else', () => {
    const { unmount } = strip();
    expect(screen.getByText('Ad from Acme SL')).toBeInTheDocument();
    expect(screen.queryByText(/Paid for by/)).not.toBeInTheDocument();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    unmount();
    strip({ payer: 'Acme Group' });
    expect(screen.getByText('Paid for by Acme Group')).toBeInTheDocument();
  });

  it('leads to the page of the advertiser, in a new tab, and says which', () => {
    strip({
      objective: 'LINK_CLICKS',
      destinationUrl: 'https://www.acme.es/spring?a=1',
    });
    expect(screen.getByText('acme.es')).toBeInTheDocument();
    const link = screen.getByRole('link', { name: 'Visit website' });
    expect(link).toHaveAttribute('href', 'https://www.acme.es/spring?a=1');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link.getAttribute('rel')).toContain('noopener');
  });

  it('leads to the Profile', () => {
    strip({ objective: 'PROFILE_VISITS' });
    expect(screen.getByRole('link', { name: 'View profile' })).toHaveAttribute(
      'href',
      '/acme',
    );
  });

  it('opens the conversation with the advertiser, and tells it was opened', async () => {
    const start = vi
      .spyOn(chatApi, 'createGroup')
      .mockResolvedValue({ data: { id: 'chat-1' } } as never);
    strip({ objective: 'MESSAGES' });
    await userEvent.click(
      screen.getByRole('button', { name: 'Send a message' }),
    );
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(start).toHaveBeenCalledWith({ participantIds: ['shop'] });
    await waitFor(() =>
      expect(navigate).toHaveBeenCalledWith('/direct/inbox/t/chat-1'),
    );
  });
});

describe('the label of an ad', () => {
  const why = async (change: Partial<ShownAd> = {}) => {
    renderWithProviders(
      <PostHeader
        post={{ ...post, ad: ad(change) }}
        menuButtonRef={createRef<HTMLButtonElement>()}
        onMenuToggle={vi.fn()}
      />,
    );
    const label = screen.getByRole('button', {
      name: 'Ad. Why am I seeing this ad?',
    });
    expect(label).toHaveTextContent('Ad');
    expect(screen.queryByText('Promoted')).not.toBeInTheDocument();
    await userEvent.click(label);
    return screen.getByRole('dialog');
  };

  it('says no reason of what is watched when an API that went back sends a list', async () => {
    const dialog = await why({
      reasons: {
        language: 'en',
        country: null,
        interests: [],
        context: [] as never,
      },
    });
    expect(dialog).toHaveTextContent(/use the app in English/);
    expect(dialog).not.toHaveTextContent(
      /what you are (seeing|looking|watching)/i,
    );
    expect(dialog.querySelectorAll('li')).toHaveLength(1);
  });

  it('says what is watched counted when an API that went back names it', async () => {
    const dialog = await why({
      reasons: {
        language: null,
        country: null,
        interests: [],
        context: ['travel'] as never,
      },
    });
    expect(dialog.querySelectorAll('li')).toHaveLength(1);
    expect(dialog).toHaveTextContent(/topic of what you are looking at now/);
    expect(dialog).not.toHaveTextContent(/chosen by nothing else/);
  });

  it('opens every reason it is shown for, and where to change it', async () => {
    const dialog = await why({
      payer: 'Acme Group',
      reasons: {
        language: 'en',
        country: 'ES',
        interests: ['travel'],
        context: false,
      },
    });
    for (const text of [
      'Ad from Acme SL. Paid for by Acme Group.',
      /aimed at people who use the app in English/,
      /aimed at people in Spain/,
      /in your interests: Travel\./,
    ]) {
      expect(dialog).toHaveTextContent(text);
    }
    expect(
      screen.getByRole('link', { name: 'Change how your ads are chosen' }),
    ).toHaveAttribute('href', '/accounts/ads');
  });

  it('says that it goes with what they are looking at, and not with which topic', async () => {
    const dialog = await why({
      reasons: { language: null, country: null, interests: [], context: true },
    });
    expect(dialog).toHaveTextContent(/topic of what you are looking at now\./);
  });

  it('gives no reason that is not true: one for everyone says so', async () => {
    const dialog = await why();
    expect(dialog).toHaveTextContent('Ad from Acme SL. Paid for by Acme SL.');
    expect(dialog).toHaveTextContent('people aged 18 or older');
    expect(dialog).not.toHaveTextContent(
      /your interests|what you are looking at|use the app in/,
    );
  });
});
