import type { QueryClient } from '@tanstack/react-query';

/** What the staff panel keeps, by section. */
type AdminSection =
  | 'ad-retention'
  | 'appeals'
  | 'audio'
  | 'audit-logs'
  | 'broadcast'
  | 'comments'
  | 'company-verifications'
  | 'creatives'
  | 'disputes'
  | 'experiments'
  | 'feature-flags'
  | 'firewall'
  | 'firewall-rules'
  | 'hashtags'
  | 'illegal-notices'
  | 'link-domains'
  | 'linked-accounts'
  | 'livestreams'
  | 'moderation'
  | 'monetization'
  | 'open-sessions'
  | 'operations'
  | 'operator-roles'
  | 'operators'
  | 'overview'
  | 'passkeys'
  | 'plans'
  | 'posts'
  | 'promotions'
  | 'refunds'
  | 'reports'
  | 'review'
  | 'risk-cases'
  | 'search'
  | 'settings'
  | 'sign-ins'
  | 'staff-notes'
  | 'stats'
  | 'stories'
  | 'subscriptions'
  | 'support-account'
  | 'support-agents'
  | 'support-articles'
  | 'support-figures'
  | 'support-saved-replies'
  | 'support-ticket'
  | 'support-tickets'
  | 'transactions'
  | 'trust-queue'
  | 'trust-score'
  | 'user-detail'
  | 'users'
  | 'users-autocomplete'
  | 'verification'
  | 'waitlist'
  | 'webhooks';

/**
 * The names under which what several screens share is kept. Every screen that
 * reads one of them, and every change that refreshes it, takes it from here: a
 * name written by hand in one place and otherwise in another refreshes
 * nothing, and says nothing about it.
 *
 * Without arguments a name stands for all of its kind: refreshing
 * `userPosts()` refreshes those of every Profile.
 */
export const queryKeys = {
  // Lists of posts.
  feed: (...of: [tab?: string]) => ['feed', ...of] as const,
  posts: (...of: [list?: 'explore' | 'tag', which?: string]) =>
    ['posts', ...of] as const,
  frames: () => ['frames'] as const,
  userPosts: (...of: [username?: string]) => ['userPosts', ...of] as const,
  userFrames: (...of: [username?: string]) => ['userFrames', ...of] as const,
  userTagged: (...of: [username?: string]) => ['userTagged', ...of] as const,
  archive: (...of: [kind?: string, profileId?: string]) =>
    ['archive', ...of] as const,
  recentlyDeleted: (...of: [profileId?: string]) =>
    ['recentlyDeleted', ...of] as const,
  // Those of one collection, or the `latest` of all.
  savedPosts: (...of: [collectionId?: string]) =>
    ['savedPosts', ...of] as const,
  collections: () => ['collections'] as const,

  // One post, and what the Profile of the session did with it.
  post: (...of: [postId?: string]) => ['post', ...of] as const,
  like: (postId: string) => ['like', postId] as const,
  bookmark: (postId: string) => ['bookmark', postId] as const,

  // Stories. The archive is that of the Profile of the session.
  stories: () => ['stories'] as const,
  userStories: (...of: [username?: string]) => ['userStories', ...of] as const,
  myArchive: () => ['my-archive'] as const,
  highlight: (...of: [highlightId?: string]) => ['highlight', ...of] as const,
  userHighlights: (...of: [profileId?: string]) =>
    ['userHighlights', ...of] as const,

  // Profiles, and what they are to that of the session.
  profile: (...of: [username?: string]) => ['profile', ...of] as const,
  follow: (username?: string) => ['follow', username] as const,
  follows: (
    ...of: [username?: string, list?: 'followers' | 'following' | null]
  ) => ['follows', ...of] as const,
  restriction: (username: string) => ['restriction', username] as const,
  blockedUsers: () => ['blockedUsers'] as const,
  mutedUsers: () => ['mutedUsers'] as const,
  restrictedUsers: () => ['restrictedUsers'] as const,

  // Chats: the whole list one shares to, or the pages of one folder.
  conversations: (...of: [list?: 'pages', folder?: string]) =>
    ['conversations', ...of] as const,
  unreadMessages: () => ['unreadMessages'] as const,
  // Who a new chat can be started with.
  chatPeople: (search: string) => ['chatPeople', search] as const,
  chatFollowing: (username?: string) => ['chatFollowing', username] as const,
  gifs: (words: string) => ['gifs', words] as const,
  gifsStatus: () => ['gifsStatus'] as const,

  // What the Profile of the session is told.
  notifications: (kind: string) => ['notifications', kind] as const,
  unreadNotifications: () => ['unreadNotifications'] as const,
  pendingFollowRequests: () => ['pendingFollowRequests'] as const,

  // The Profile of the session with what only it may see, its plan and what it
  // can buy.
  myProfile: () => ['myProfile'] as const,
  billingStatus: () => ['billingStatus'] as const,
  platformPlans: () => ['platformPlans'] as const,
  studioPro: () => ['studioPro'] as const,
  // What the Professional Dashboard shows, by part.
  creator: (
    part:
      | 'stats'
      | 'activity-chart'
      | 'posts'
      | 'stories'
      | 'promotions'
      | 'campaigns',
    ...of: unknown[]
  ) => ['creator', part, ...of] as const,
  feedPreferences: (...list: [list?: string]) =>
    ['feedPreferences', ...list] as const,
  // The favorites, or who can be made one.
  favorites: (...of: [list?: 'following', username?: string]) =>
    ['favorites', ...of] as const,
  studioTemplates: (
    ...of: [which?: 'mine' | 'of-post', postId?: string | null]
  ) => ['studioTemplates', ...of] as const,

  // Posts from elsewhere: their comments, and the songs and places they name.
  comments: (postId: string | undefined, ...only: [only?: 'hidden']) =>
    ['comments', postId, ...only] as const,
  audio: (...of: [songOrList?: string, part?: string]) =>
    ['audio', ...of] as const,
  places: (...of: [placeOrMap?: string | null, part?: unknown]) =>
    ['places', ...of] as const,
  liveRecording: (streamId: string | null | undefined) =>
    ['liveRecording', streamId] as const,
  liveRecordings: (...of: [list?: 'mine', profileId?: string]) =>
    ['liveRecordings', ...of] as const,

  admin: (section: AdminSection, ...of: unknown[]) =>
    ['admin', section, ...of] as const,

  // Who a story can mention.
  mentionPeople: (search: string) => ['mentionPeople', search] as const,
};

const refresh = (client: QueryClient, keys: (readonly unknown[])[]): void => {
  for (const queryKey of keys) void client.invalidateQueries({ queryKey });
};

/**
 * Counts again once the server has changed what is counted. A count asked for
 * before that and still on its way is dropped: the first one would otherwise
 * be taken for the new one.
 */
export async function countAgain(
  client: QueryClient,
  queryKey: readonly unknown[],
): Promise<void> {
  await client.cancelQueries({ queryKey });
  await client.invalidateQueries({ queryKey });
}

/**
 * After a post or a Frame appears in the lists or leaves them. Its Profile
 * counts one more or one less.
 */
export function refreshPostLists(client: QueryClient): void {
  refresh(client, [
    queryKeys.feed(),
    queryKeys.posts(),
    queryKeys.frames(),
    queryKeys.userPosts(),
    queryKeys.userFrames(),
    queryKeys.userTagged(),
    queryKeys.profile(),
  ]);
}

/** After a story is published, deleted, brought back or seen. */
export function refreshStories(client: QueryClient): void {
  refresh(client, [
    queryKeys.stories(),
    queryKeys.userStories(),
    queryKeys.myArchive(),
  ]);
}

/** After a highlight is made, changed or deleted. */
export function refreshHighlights(client: QueryClient): void {
  refresh(client, [queryKeys.userHighlights(), queryKeys.highlight()]);
}
