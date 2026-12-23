import { QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { toast } from 'react-hot-toast';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from '../i18n';
import { followsApi } from '../services';
import { createTestQueryClient } from '../test/test-utils';
import type { Post } from '../types';
import { followKey, learnFollows, useFrameFollow } from './useFrameFollow';

vi.mock('../services', () => ({
  followsApi: { check: vi.fn(), follow: vi.fn(), toggle: vi.fn() },
}));
vi.mock('react-hot-toast', () => ({ toast: { error: vi.fn() } }));

type Status = 'NONE' | 'PENDING' | 'ACCEPTED' | 'BLOCKED';
const answer = (status: Status) =>
  ({ data: { following: status === 'ACCEPTED', status } }) as never;

const frame = (followStatus?: Post['followStatus']) =>
  ({
    id: 'f1',
    profileId: 'author',
    profile: { id: 'author', username: 'ana' },
    followStatus,
  }) as unknown as Post;

function open(post: Post, { isOwner = false, kept = '' as Status | '' } = {}) {
  const client = createTestQueryClient();
  if (kept) client.setQueryData(['follow', 'ana'], answer(kept));
  const view = renderHook(() => useFrameFollow(post, isOwner), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
  return { client, button: () => view.result.current.button, ...view };
}

describe('useFrameFollow', () => {
  beforeEach(() => vi.resetAllMocks());

  it.each([
    ['NONE', 'follow'],
    [undefined, 'follow'],
    ['PENDING', 'requested'],
    ['ACCEPTED', null],
  ] as const)(
    'reads whether the author is followed from the Frame (%s), asking nothing',
    (status, button) => {
      expect(open(frame(status)).button()).toBe(button);
      expect(followsApi.check).not.toHaveBeenCalled();
    },
  );

  it('offers nothing on one’s own Frame', () => {
    expect(open(frame(), { isOwner: true }).button()).toBeNull();
  });

  it('offers nothing towards a Profile that is blocked', () => {
    expect(open(frame('NONE'), { kept: 'BLOCKED' }).button()).toBeNull();
  });

  it('agrees with a change made on another screen, both ways', async () => {
    const { client, button } = open(frame('NONE'));

    act(() => {
      client.setQueryData(['follow', 'ana'], answer('ACCEPTED'));
    });
    await waitFor(() => expect(button()).toBeNull());

    act(() => {
      client.setQueryData(['follow', 'ana'], answer('NONE'));
    });
    await waitFor(() => expect(button()).toBe('follow'));
  });

  describe('when the server answers the Frames again', () => {
    const minuteAgo = () => Date.now() - 60_000;

    it.each([
      ['NONE', 'follow'],
      ['PENDING', 'requested'],
    ] as const)(
      'takes what it says now (%s) over an older follow kept here',
      async (status, button) => {
        const view = open(frame('ACCEPTED'));
        view.client.setQueryData(['follow', 'ana'], answer('ACCEPTED'), {
          updatedAt: minuteAgo(),
        });
        await waitFor(() => expect(view.button()).toBeNull());

        // Unfollowed on another device meanwhile.
        act(() => learnFollows(view.client, [frame(status)], Date.now()));
        await waitFor(() => expect(view.button()).toBe(button));
      },
    );

    it('keeps a tap made after the Frames were asked for', async () => {
      vi.mocked(followsApi.follow).mockResolvedValue(answer('ACCEPTED'));
      const view = open(frame('NONE'));
      const askedAt = minuteAgo();
      act(() => view.result.current.follow());
      await waitFor(() => expect(view.button()).toBeNull());

      act(() => learnFollows(view.client, [frame('NONE')], askedAt));
      expect(view.client.getQueryData(['follow', 'ana'])).toEqual(
        answer('ACCEPTED'),
      );
      expect(view.button()).toBeNull();
    });

    it('keeps what a tap expects while the server has not answered it', async () => {
      const { client } = open(frame('NONE'), { kept: 'ACCEPTED' });
      let done: (() => void) | undefined;
      const tap = client
        .getMutationCache()
        .build(client, {
          mutationKey: followKey('ana'),
          mutationFn: () =>
            new Promise<void>((resolve) => {
              done = resolve;
            }),
        })
        .execute(undefined);

      const later = Date.now() + 1_000;
      act(() => learnFollows(client, [frame('NONE')], later));
      expect(client.getQueryData(['follow', 'ana'])).toEqual(
        answer('ACCEPTED'),
      );

      await vi.waitFor(() => expect(done).toBeDefined());
      done?.();
      await tap;
      act(() => learnFollows(client, [frame('NONE')], later));
      expect(client.getQueryData(['follow', 'ana'])).toEqual(answer('NONE'));
    });

    it('keeps nothing for an author nobody asked about, nor from a Frame that does not say', () => {
      const { client } = open(frame('NONE'));
      learnFollows(client, [frame('ACCEPTED'), frame()], Date.now());
      expect(client.getQueryData(['follow', 'ana'])).toBeUndefined();
    });
  });

  // The server never unfollows from here: with a follow already there that the
  // screen did not know of, it answers the same.
  it.each([
    ['ACCEPTED', null],
    ['PENDING', 'requested'],
  ] as const)(
    'only asks to follow, shows what there is after it (%s) and tells the other screens',
    async (status, button) => {
      vi.mocked(followsApi.follow).mockResolvedValue(answer(status));
      const view = open(frame('NONE'));

      act(() => view.result.current.follow());

      await waitFor(() => expect(view.button()).toBe(button));
      expect(followsApi.follow).toHaveBeenCalledExactlyOnceWith('ana');
      expect(followsApi.toggle).not.toHaveBeenCalled();
      expect(followsApi.check).not.toHaveBeenCalled();
      expect(view.client.getQueryData(['follow', 'ana'])).toEqual(
        answer(status),
      );
    },
  );

  it('says why when it cannot, and still offers to follow', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(followsApi.follow).mockRejectedValue({ isNetworkError: true });
    const view = open(frame('NONE'));

    act(() => view.result.current.follow());

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        i18n.t('errors.generic.network'),
      ),
    );
    expect(view.button()).toBe('follow');
  });

  it('does nothing when there is nothing to follow', () => {
    const view = open(frame('PENDING'));
    act(() => view.result.current.follow());
    expect(followsApi.follow).not.toHaveBeenCalled();
  });
});
