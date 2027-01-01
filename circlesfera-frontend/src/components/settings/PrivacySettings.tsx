import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { profileApi, usersApi } from '../../services';
import type { UpdateProfileDto } from '../../types';
import { logger } from '../../utils/logger';
import { keepSavedOwnProfile } from '../../utils/ownProfileCache';
import { queryKeys } from '../../utils/queryKeys';
import { Switch } from '../ui';
import InteractionSettings from './InteractionSettings';
import SettingsRow from './SettingsRow';
import SettingsSection from './SettingsSection';

export default function PrivacySettings() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();

  const { data: profileData } = useQuery({
    queryKey: queryKeys.myProfile(),
    queryFn: () => profileApi.getMyProfile(),
  });
  const profile = profileData?.data;

  const [isPrivate, setIsPrivate] = useState(false);

  useEffect(() => {
    if (profile) {
      setIsPrivate(!!profile.isPrivate);
    }
  }, [profile]);

  const updateProfileMutation = useMutation({
    mutationFn: (data: UpdateProfileDto) => profileApi.updateProfile(data),
    onSuccess: (response) => {
      keepSavedOwnProfile(queryClient, response);
      // Going public accepts the follow requests that were waiting.
      void queryClient.invalidateQueries({
        queryKey: queryKeys.pendingFollowRequests(),
      });
    },
  });

  const handlePrivacyToggle = () => {
    const newPrivateValue = !isPrivate;
    setIsPrivate(newPrivateValue);
    updateProfileMutation.mutate(
      { isPrivate: newPrivateValue },
      {
        onError: () => {
          setIsPrivate(!newPrivateValue);
          logger.error('Failed to update privacy settings');
        },
      },
    );
  };

  return (
    <div className="max-w-xl space-y-5">
      <SettingsSection
        title={t('settings.privacy.title')}
        description={t('settings.privacy.subtitle')}
      >
        <SettingsRow
          label={t('settings.privacy.private_account')}
          description={t('settings.privacy.private_desc')}
          control={
            <Switch
              checked={isPrivate}
              onChange={() => handlePrivacyToggle()}
              aria-label={t('settings.privacy.private_account')}
            />
          }
        />
        <VisibilityRows />
      </SettingsSection>

      <InteractionSettings />

      <p className="text-xs text-white/60 px-1">
        {t('settings.privacy.export_link_hint')}{' '}
        <Link
          to="/accounts/account"
          className="text-brand-primary-text hover:underline font-medium"
        >
          {t('settings.privacy.export_link')}
        </Link>
      </p>
    </div>
  );
}

interface Visibility {
  allowStoryShares: boolean;
  // Present only for a Profile the server lets choose it.
  postsInSearchEngines?: boolean;
}

/**
 * Where the Profile's public posts may go beyond its own pages: others
 * sharing them to their stories (on by default; off stops new shares only)
 * and, for a Profile the server says may choose it, search engines (off
 * takes them out of the sitemaps and marks them noindex at once).
 */
function VisibilityRows() {
  const { t } = useTranslation();
  const [visibility, setVisibility] = useState<Visibility | null>(null);

  useEffect(() => {
    let live = true;
    usersApi
      .getSettings()
      .then((res) => {
        if (!live) return;
        const inSearch = res.data?.postsInSearchEngines;
        setVisibility({
          allowStoryShares: res.data?.allowStoryShares !== false,
          // The server decides who may choose: the row follows the answer,
          // never the account type read here.
          ...(typeof inSearch === 'boolean'
            ? { postsInSearchEngines: inSearch }
            : {}),
        });
      })
      .catch(() => {
        if (live) setVisibility({ allowStoryShares: true });
      });
    return () => {
      live = false;
    };
  }, []);

  // The switches whose change is being saved. A switch waits for its own
  // answer before it can change again, so two refused saves never put it
  // back in the wrong order; the other switch stays free.
  const [saving, setSaving] = useState<Set<keyof Visibility>>(new Set());

  const change = (key: keyof Visibility, next: boolean) => {
    setVisibility((v) => (v ? { ...v, [key]: next } : v));
    setSaving((s) => new Set(s).add(key));
    usersApi
      .updateSettings({ [key]: next })
      .catch(() => {
        // Only this choice goes back; another made meanwhile stays.
        setVisibility((v) => (v ? { ...v, [key]: !next } : v));
        toast.error(t('settings.privacy.save_error'));
      })
      .finally(() =>
        setSaving((s) => {
          const left = new Set(s);
          left.delete(key);
          return left;
        }),
      );
  };

  const inSearch = visibility?.postsInSearchEngines;

  return (
    <>
      <SettingsRow
        label={t('settings.privacy.story_shares')}
        description={t('settings.privacy.story_shares_desc')}
        control={
          <Switch
            checked={visibility?.allowStoryShares ?? true}
            disabled={visibility === null || saving.has('allowStoryShares')}
            onChange={(e) => change('allowStoryShares', e.target.checked)}
            aria-label={t('settings.privacy.story_shares')}
          />
        }
      />
      {inSearch === undefined ? null : (
        <SettingsRow
          label={t('settings.privacy.search_engines')}
          description={t('settings.privacy.search_engines_desc')}
          control={
            <Switch
              checked={inSearch}
              disabled={saving.has('postsInSearchEngines')}
              onChange={(e) => change('postsInSearchEngines', e.target.checked)}
              aria-label={t('settings.privacy.search_engines')}
            />
          }
        />
      )}
    </>
  );
}
