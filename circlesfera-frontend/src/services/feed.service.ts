import type { PaginatedResponse, Post, PromotedStory } from '../types';
import { apiClient } from './api';

const STORIES_WATCHED_MAX = 100;
const STORY_ID =
  /^[\da-f]{8}-[\da-f]{4}-[1-8][\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i;

export const feedApi = {
  // asOf: pass back the asOf from page 1's response on
  // subsequent pages so the "for you" ranking snapshot stays frozen for
  // the scroll session instead of recomputing against a moving NOW().
  getForYou: (page = 1, limit = 10, asOf?: string) =>
    apiClient.get<PaginatedResponse<Post>>('feed/foryou', {
      params: { page, limit, asOf },
    }),

  getFollowing: (page = 1, limit = 10) =>
    apiClient.get<PaginatedResponse<Post>>('feed/following', {
      params: { page, limit },
    }),

  // The ads and the promoted stories to show between the stories of one person
  // and the next. `watching` are the ids of those stories: none of them is
  // given as a promoted one. The server refuses a longer list, and what is not
  // the id of a story.
  getBetweenStories: (places: number, watching: string[]) => {
    const ids = watching
      .filter((id) => STORY_ID.test(id))
      .slice(0, STORIES_WATCHED_MAX);
    return apiClient
      .get<{ data: (Post | PromotedStory)[] }>('feed/between-stories', {
        params: {
          places,
          ...(ids.length > 0 ? { watching: ids.join(',') } : {}),
        },
      })
      .then((response) => response.data.data);
  },

  // Posts of the Profiles one keeps as Favorites, newest first.
  getFavorites: (page = 1, limit = 10) =>
    apiClient.get<PaginatedResponse<Post>>('feed/favorites', {
      params: { page, limit },
    }),
};
