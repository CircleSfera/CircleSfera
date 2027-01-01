import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { toast } from 'react-hot-toast';
import { useTranslation } from 'react-i18next';
import { followsApi, type MutedUserEntry } from '../../services';
import type { ProfileWithUser } from '../../types';
import { queryKeys } from '../../utils/queryKeys';
import { refreshSuggestedPosts } from '../../utils/suggestedPosts';
import { EmptyState } from '../ErrorEmptyStates';
import MuteDurationModal from '../modals/MuteDurationModal';
import UserAvatar from '../UserAvatar';
import { Button } from '../ui';
import { BUTTON_PAIR_END } from '../ui/buttonWidth';
import SettingsSection from './SettingsSection';

function formatMuteExpiry(
  expiresAt: string | null,
  locale: string,
  foreverLabel: string,
  untilTemplate: (date: string) => string,
): string {
  if (!expiresAt) return foreverLabel;
  const date = new Date(expiresAt);
  if (Number.isNaN(date.getTime())) return foreverLabel;
  return untilTemplate(
    date.toLocaleString(locale, {
      dateStyle: 'medium',
      timeStyle: 'short',
    }),
  );
}

export default function MutesSettings() {
  const { t, i18n } = useTranslation();
  const [durationUsername, setDurationUsername] = useState<string | null>(null);
  const queryClient = useQueryClient();

  const { data: blockedUsersData, refetch: refetchBlocked } = useQuery({
    queryKey: queryKeys.blockedUsers(),
    queryFn: () => followsApi.getBlocked(),
  });
  const blockedUsers = blockedUsersData?.data || [];

  const { data: mutedUsersData, refetch: refetchMuted } = useQuery({
    queryKey: queryKeys.mutedUsers(),
    queryFn: () => followsApi.getMuted(),
  });
  const mutedEntries = mutedUsersData?.data || [];

  const { data: restrictedData, refetch: refetchRestricted } = useQuery({
    queryKey: queryKeys.restrictedUsers(),
    queryFn: () => followsApi.getRestricted(),
  });
  const restrictedUsers = restrictedData?.data || [];

  const unrestrictMutation = useMutation({
    mutationFn: (targetUsername: string) =>
      followsApi.unrestrict(targetUsername),
    onSuccess: (_res, targetUsername) => {
      void refetchRestricted();
      queryClient.removeQueries({
        queryKey: queryKeys.restriction(targetUsername),
      });
    },
    onError: () => toast.error(t('settings.mutes.unrestrict_error')),
  });

  const unblockMutation = useMutation({
    mutationFn: (targetUsername: string) => followsApi.unblock(targetUsername),
    onSuccess: () => refetchBlocked(),
    onError: () => toast.error(t('settings.mutes.unblock_error')),
  });

  const unmuteMutation = useMutation({
    mutationFn: (targetUsername: string) => followsApi.unmute(targetUsername),
    onSuccess: () => {
      refreshSuggestedPosts(queryClient);
      return refetchMuted();
    },
    onError: () => toast.error(t('settings.mutes.unmute_error')),
  });

  const renderBlockedRow = (user: ProfileWithUser) => (
    <li
      key={user.id}
      className="flex items-center justify-between gap-3 rounded-xl border border-white/5 bg-white/2 p-3"
    >
      <div className="flex items-center gap-3 min-w-0">
        <UserAvatar
          src={user.avatar || undefined}
          thumbnailUrl={user.thumbnailUrl}
          standardUrl={user.standardUrl}
          alt={user.username || ''}
          size="md"
          className="w-10 h-10 rounded-full object-cover shrink-0"
        />
        <div className="min-w-0">
          <p className="text-sm font-semibold text-white truncate">
            {user.username || t('settings.mutes.unknown')}
          </p>
          {user.fullName ? (
            <p className="text-xs text-white/60 truncate">{user.fullName}</p>
          ) : null}
        </div>
      </div>
      <Button
        onClick={() => user.username && unblockMutation.mutate(user.username)}
        variant="outline"
        isLoading={
          unblockMutation.isPending &&
          unblockMutation.variables === user.username
        }
        disabled={unblockMutation.isPending}
        className="shrink-0"
      >
        {t('settings.mutes.unblock')}
      </Button>
    </li>
  );

  const renderRestrictedRow = (user: ProfileWithUser) => (
    <li
      key={user.id}
      className="flex items-center justify-between gap-3 rounded-xl border border-white/5 bg-white/2 p-3"
    >
      <div className="flex items-center gap-3 min-w-0">
        <UserAvatar
          src={user.avatar || undefined}
          thumbnailUrl={user.thumbnailUrl}
          standardUrl={user.standardUrl}
          alt={user.username || ''}
          size="md"
          className="w-10 h-10 rounded-full object-cover shrink-0"
        />
        <div className="min-w-0">
          <p className="text-sm font-semibold text-white truncate">
            {user.username || t('settings.mutes.unknown')}
          </p>
          {user.fullName ? (
            <p className="text-xs text-white/60 truncate">{user.fullName}</p>
          ) : null}
        </div>
      </div>
      <Button
        onClick={() =>
          user.username && unrestrictMutation.mutate(user.username)
        }
        variant="outline"
        isLoading={
          unrestrictMutation.isPending &&
          unrestrictMutation.variables === user.username
        }
        disabled={unrestrictMutation.isPending}
        className="shrink-0"
      >
        {t('settings.mutes.unrestrict')}
      </Button>
    </li>
  );

  const renderMutedRow = (entry: MutedUserEntry) => {
    const user = entry.profile;
    return (
      <li
        key={user.id}
        className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center rounded-xl border border-white/5 bg-white/2 p-3"
      >
        {/* Never narrower than a name: the buttons go under it instead. */}
        <div className="flex min-w-0 items-center gap-3 sm:min-w-56 sm:flex-1">
          <UserAvatar
            src={user.avatar || undefined}
            thumbnailUrl={user.thumbnailUrl}
            standardUrl={user.standardUrl}
            alt={user.username || ''}
            size="md"
            className="w-10 h-10 rounded-full object-cover shrink-0"
          />
          <div className="min-w-0">
            <p className="text-sm font-semibold text-white truncate">
              {user.username || t('settings.mutes.unknown')}
            </p>
            <p className="text-xs text-white/60 truncate">
              {formatMuteExpiry(
                entry.expiresAt,
                i18n.language,
                t('settings.mutes.expires_forever'),
                (date) => t('settings.mutes.expires_on', { date }),
              )}
            </p>
          </div>
        </div>
        <div className={BUTTON_PAIR_END}>
          <Button
            onClick={() => user.username && setDurationUsername(user.username)}
            variant="outline"
          >
            {t('settings.mutes.change_duration')}
          </Button>
          <Button
            onClick={() =>
              user.username && unmuteMutation.mutate(user.username)
            }
            variant="outline"
            isLoading={
              unmuteMutation.isPending &&
              unmuteMutation.variables === user.username
            }
            disabled={unmuteMutation.isPending}
          >
            {t('settings.mutes.unmute')}
          </Button>
        </div>
      </li>
    );
  };

  return (
    <div className="max-w-xl space-y-8">
      <SettingsSection title={t('settings.mutes.blocked_title')} card={false}>
        {blockedUsers.length === 0 ? (
          <EmptyState
            icon="followers"
            title={t('settings.mutes.blocked_empty')}
          />
        ) : (
          <ul className="space-y-2">
            {blockedUsers.map((user: ProfileWithUser) =>
              renderBlockedRow(user),
            )}
          </ul>
        )}
      </SettingsSection>

      <SettingsSection
        title={t('settings.mutes.restricted_title')}
        description={t('settings.mutes.restricted_desc')}
        card={false}
      >
        {restrictedUsers.length === 0 ? (
          <EmptyState
            icon="followers"
            title={t('settings.mutes.restricted_empty')}
          />
        ) : (
          <ul className="space-y-2">
            {restrictedUsers.map(renderRestrictedRow)}
          </ul>
        )}
      </SettingsSection>

      <SettingsSection title={t('settings.mutes.muted_title')} card={false}>
        {mutedEntries.length === 0 ? (
          <EmptyState
            icon="followers"
            title={t('settings.mutes.muted_empty')}
          />
        ) : (
          <ul className="space-y-2">{mutedEntries.map(renderMutedRow)}</ul>
        )}
      </SettingsSection>

      {durationUsername && (
        <MuteDurationModal
          isOpen={!!durationUsername}
          username={durationUsername}
          onClose={() => setDurationUsername(null)}
          onMuted={() => {
            void refetchMuted();
            setDurationUsername(null);
          }}
        />
      )}
    </div>
  );
}
