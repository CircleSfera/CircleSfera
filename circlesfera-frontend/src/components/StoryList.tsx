import { useQuery } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { liveApi, storiesApi } from '../services';
import { useAuthStore } from '../stores/authStore';
import { useStoryStore } from '../stores/storyStore';
import type { Story } from '../types';
import { asList } from '../utils/asList';
import { queryKeys } from '../utils/queryKeys';
import { firstToSee, inPlayOrder } from '../utils/storyOrder';
import UserAvatar from './UserAvatar';
import type { VerificationLevel } from './VerificationBadge';

// Story avatars: md (40px) inside a ring, total visual ~52px
// Compact horizontal scroll strip with gap-3 (12px) between items
// Label uses 11px (--text-badge)
export default function StoryList() {
  const { t } = useTranslation();
  const profile = useAuthStore((state) => state.profile);
  const openStories = useStoryStore((state) => state.openStories);

  const { data: storiesResponse } = useQuery({
    queryKey: queryKeys.stories(),
    queryFn: () => storiesApi.getAll(),
  });

  const { data: liveStreamsResponse } = useQuery({
    queryKey: ['live-streams'],
    queryFn: () => liveApi.getActiveStreams(),
  });

  const groupedStories = useMemo(() => {
    if (!storiesResponse?.data) return [];
    const stories = asList<Story>(storiesResponse.data);
    const grouped: { profile: any; stories: Story[] }[] = Object.values(
      stories.reduce(
        (acc, story) => {
          if (!story.profile) return acc;
          const profileId = story.profileId;
          if (!acc[profileId]) {
            acc[profileId] = {
              profile: story.profile,
              stories: [],
            };
          }
          acc[profileId].stories.push(story);
          return acc;
        },
        {} as Record<string, { profile: any; stories: Story[] }>,
      ),
    );

    // Map into required format for rendering
    return grouped.map((group, index) => ({
      originalIndex: index,
      profile: group.profile,
      stories: inPlayOrder(group.stories),
    }));
  }, [storiesResponse]);

  const allStories = useMemo(
    () => groupedStories.flatMap((group) => group.stories),
    [groupedStories],
  );

  const handleStoryClick = (userIndex: number) => {
    let storyIndex = 0;
    for (let i = 0; i < userIndex; i++) {
      storyIndex += groupedStories[i].stories.length;
    }
    openStories(
      allStories,
      storyIndex + firstToSee(groupedStories[userIndex].stories),
      true,
    );
  };

  return (
    <div className="my-1.5 md:my-3 rounded-xl md:rounded-2xl p-2 md:p-3.5 border border-white/10 bg-white/3 backdrop-blur-xl overflow-hidden">
      <div className="flex items-center gap-2.5 md:gap-3 overflow-x-auto no-scrollbar">
        {/* Active Live Streams */}
        {liveStreamsResponse?.map((stream: any) => (
          <Link
            key={stream.id}
            to={`/live/${stream.id}`}
            className="flex flex-col items-center gap-1 shrink-0 group focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-primary/60 rounded-lg"
            // As wide as the name asks for: who is live is read whole, never
            // cut short.
            style={{ minWidth: 52 }}
          >
            {/* Ring 52px total, avatar 40px (md) inside */}
            <div
              className="w-13 h-13 p-[2.5px] rounded-full flex items-center justify-center animate-pulse"
              style={{ background: '#dc2626', width: 52, height: 52 }}
            >
              <div className="w-full h-full bg-black rounded-full p-0.5 flex items-center justify-center">
                <UserAvatar
                  src={stream.host.profile?.avatar}
                  alt={stream.host.profile?.username}
                  size="md"
                  hasStory={false}
                />
              </div>
            </div>
            <div className="text-center w-full">
              <span
                className="block whitespace-nowrap text-white/80 font-medium"
                style={{ fontSize: 'var(--text-badge, 12px)' }}
              >
                {stream.host.profile?.username}
              </span>
              <span
                className="font-bold text-red-500 block truncate w-full"
                style={{ fontSize: '12px' }}
              >
                {t('live.badge')}
              </span>
            </div>
          </Link>
        ))}

        {/* Your Story / Add Story */}
        {(() => {
          const myStoriesIndex = groupedStories.findIndex(
            (g) => g.profile.id === profile?.id,
          );
          const hasStory = myStoriesIndex !== -1;

          const ringStyle = (
            viewed: boolean,
            closeFriend?: boolean,
          ): React.CSSProperties => ({
            width: 52,
            height: 52,
            padding: '2.5px',
            borderRadius: '9999px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            background: viewed
              ? 'rgba(60,60,70,1)'
              : closeFriend
                ? '#22c55e'
                : 'linear-gradient(135deg, #ff5757, #884cff)',
            border: viewed ? '1px solid rgba(255,255,255,0.12)' : 'none',
          });

          if (hasStory) {
            const myGroup = groupedStories[myStoriesIndex];
            const allViewed = myGroup.stories.every((s) => s.isViewed);
            return (
              <button
                type="button"
                onClick={() => handleStoryClick(myStoriesIndex)}
                aria-label={t('story.yours')}
                className="flex flex-col items-center gap-1 shrink-0 group focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-primary/60 rounded-lg"
                style={{ width: 52 }}
              >
                <div
                  style={ringStyle(allViewed)}
                  className="transition-transform duration-200 group-hover:scale-105"
                >
                  <div className="w-full h-full bg-black rounded-full p-0.5 flex items-center justify-center">
                    <UserAvatar
                      src={profile?.avatar}
                      thumbnailUrl={profile?.thumbnailUrl}
                      standardUrl={profile?.standardUrl}
                      // Its initials stand in for a photo.
                      alt={profile?.username || ''}
                      size="md"
                      hasStory={false}
                      verificationLevel={
                        profile?.verificationLevel as VerificationLevel
                      }
                    />
                  </div>
                </div>
                <span
                  className={`truncate w-full text-center ${allViewed ? 'text-white/60' : 'text-white/80'}`}
                  style={{ fontSize: 'var(--text-badge, 12px)' }}
                >
                  {t('story.you')}
                </span>
              </button>
            );
          }

          return (
            <Link
              to="/create?mode=story"
              className="flex flex-col items-center gap-1 shrink-0 group focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-primary/60 rounded-lg"
              style={{ minWidth: 52 }}
            >
              <div
                className="relative transition-transform duration-200 group-hover:scale-105"
                style={{ width: 52, height: 52 }}
              >
                {profile?.avatar ? (
                  <>
                    <div className="w-full h-full rounded-full overflow-hidden">
                      <UserAvatar
                        src={profile.avatar}
                        thumbnailUrl={profile.thumbnailUrl}
                        standardUrl={profile.standardUrl}
                        alt={profile.username || ''}
                        size="full"
                        hasStory={false}
                      />
                    </div>
                    <div
                      className="absolute bottom-0 right-0 w-4.5 h-4.5 rounded-full flex items-center justify-center z-10"
                      style={{
                        background: '#0095f6', // Live badge accent
                        border: '2px solid #000000', // Cutout effect
                      }}
                    >
                      <Plus
                        size={12}
                        className="text-white"
                        strokeWidth={3.5}
                      />
                    </div>
                  </>
                ) : (
                  <div
                    className="w-full h-full rounded-full flex items-center justify-center group-hover:border-brand-primary transition-colors"
                    style={{
                      border: '1.5px dashed rgba(100,100,120,0.6)',
                      background: 'rgba(30,30,40,0.6)',
                    }}
                  >
                    <Plus
                      size={20}
                      className="text-white/60 group-hover:text-brand-primary-text transition-colors"
                    />
                  </div>
                )}
              </div>
              <span
                className="text-white/60 group-hover:text-white transition-colors text-center whitespace-nowrap"
                style={{ fontSize: 'var(--text-badge, 12px)' }}
              >
                {t('story.yours')}
              </span>
            </Link>
          );
        })()}

        {/* Vertical Divider */}
        <div className="h-8 w-px mx-1 shrink-0 bg-white/10" />

        {/* Other users' stories */}
        {groupedStories
          .filter((group) => group.profile.id !== profile?.id)
          .map((group) => {
            const allViewed = group.stories.every((s) => s.isViewed);
            const hasCloseFriendStory = group.stories.some(
              (s) => s.isCloseFriendsOnly,
            );

            return (
              <button
                type="button"
                key={group.profile.id}
                onClick={() => handleStoryClick(group.originalIndex)}
                aria-label={t('story.view_of', {
                  username: group.profile?.username || '',
                })}
                className="flex flex-col items-center gap-1 shrink-0 group focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-primary/60 rounded-lg"
                style={{ width: 52 }}
              >
                <div
                  style={{
                    width: 52,
                    height: 52,
                    padding: '2.5px',
                    borderRadius: '9999px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    background: allViewed
                      ? 'rgba(60,60,70,1)'
                      : hasCloseFriendStory
                        ? '#22c55e'
                        : 'linear-gradient(135deg, #ff5757, #884cff)',
                    border: allViewed
                      ? '1px solid rgba(255,255,255,0.1)'
                      : 'none',
                    transition: 'transform 0.2s',
                  }}
                  className="group-hover:scale-105"
                >
                  <div className="w-full h-full bg-black rounded-full p-0.5 flex items-center justify-center">
                    <UserAvatar
                      src={group.profile?.avatar}
                      thumbnailUrl={group.profile?.thumbnailUrl}
                      standardUrl={group.profile?.standardUrl}
                      alt={group.profile?.username || ''}
                      size="md"
                      hasStory={false}
                      verificationLevel={
                        group.profile.verificationLevel as VerificationLevel
                      }
                    />
                  </div>
                </div>
                <span
                  className={`truncate w-full text-center ${allViewed ? 'text-white/60' : 'text-white/80'}`}
                  style={{ fontSize: 'var(--text-badge, 12px)' }}
                >
                  {group.profile?.username}
                </span>
              </button>
            );
          })}

        {/* Dim placeholders if no extra stories */}
        {groupedStories.filter((g) => g.profile.id !== profile?.id).length ===
          0 && (
          <div className="flex gap-3 items-center select-none">
            {[
              { id: 'sk-story-1', opacity: 0.22, width: 28 },
              { id: 'sk-story-2', opacity: 0.12, width: 34 },
              { id: 'sk-story-3', opacity: 0.06, width: 40 },
            ].map((item) => (
              <div
                key={item.id}
                className="flex flex-col items-center gap-1 shrink-0"
                style={{ opacity: item.opacity, width: 52 }}
              >
                <div
                  className="rounded-full flex items-center justify-center p-0.5"
                  style={{
                    width: 52,
                    height: 52,
                    border: '1px dashed rgba(255,255,255,0.3)',
                    background: 'rgba(30,30,40,0.4)',
                  }}
                >
                  <div className="w-full h-full rounded-full flex items-center justify-center bg-surface-elevated/50">
                    <div className="w-3 h-3 rounded-full bg-white/20" />
                  </div>
                </div>
                <div
                  className="h-2 rounded-full bg-white/20"
                  style={{ width: item.width }}
                />
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
