import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'react-hot-toast';
import { useTranslation } from 'react-i18next';
import { api } from '../services';
import type { Post } from '../types';
import { queryKeys } from '../utils/queryKeys';
import { refreshSuggestedPosts } from '../utils/suggestedPosts';

/**
 * Says no to a post, to whoever wrote it or to a word: it is told to the
 * server, and the lists that suggest posts are read again without it. Each
 * answers whether it was done, and tells the person either way.
 */
export function useSetAside(post: Pick<Post, 'id' | 'profileId' | 'profile'>) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();

  const setAside = async (
    path: string,
    said: { done: string; failed: string },
    body?: object,
  ): Promise<boolean> => {
    try {
      await (body ? api.post(path, body) : api.post(path));
    } catch {
      toast.error(said.failed);
      return false;
    }
    toast.success(said.done);
    refreshSuggestedPosts(queryClient);
    void queryClient.invalidateQueries({
      queryKey: queryKeys.feedPreferences(),
    });
    return true;
  };

  return {
    hidePost: () =>
      setAside(`/feed/preferences/hide-post/${post.id}`, {
        done: t('feedPrefs.post_hidden'),
        failed: t('feedPrefs.post_hide_error'),
      }),
    hideAuthor: async () => {
      const authorId = post.profileId || post.profile?.id;
      if (!authorId) return false;
      return setAside(`/feed/preferences/hide-author/${authorId}`, {
        done: t('feedPrefs.author_hidden'),
        failed: t('feedPrefs.author_hide_error'),
      });
    },
    muteWord: (keyword: string) =>
      setAside(
        '/feed/preferences/mute-keyword',
        {
          done: t('feedPrefs.keyword_muted'),
          failed: t('feedPrefs.error'),
        },
        { keyword },
      ),
  };
}
