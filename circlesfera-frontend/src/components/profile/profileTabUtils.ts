export type TabType = 'posts' | 'frames' | 'saved' | 'tagged';

export const PROFILE_TABS: TabType[] = ['posts', 'frames', 'saved', 'tagged'];

export function profileTabFromParam(
  tab: string | null,
  isMe: boolean,
): TabType {
  if (tab === 'saved' && !isMe) return 'posts';
  if (tab && PROFILE_TABS.includes(tab as TabType)) {
    return tab as TabType;
  }
  // A link to a tab there is not opens the posts.
  return 'posts';
}
