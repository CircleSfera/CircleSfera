import { motion } from 'framer-motion';
import {
  Ban,
  Bot,
  Building2,
  ExternalLink,
  Flag,
  Heart,
  Info,
  Link as LinkIcon,
  Lock,
  MapPin,
  MoreHorizontal,
  Plus,
  Settings,
  ShieldCheck,
  ShieldMinus,
  Sparkles,
  Star,
  VolumeX,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { useCloseFriendsList } from '../../hooks/useCloseFriendsList';
import { useFavorites } from '../../hooks/useFavorites';
import { useRestriction } from '../../hooks/useRestriction';
import {
  type BusinessStatKind,
  businessStatsApi,
  recordBusinessVisit,
} from '../../services/businessStats.service';
import type { ProfileWithUser } from '../../types';
import { hasCreatorTools } from '../../utils/creatorTools';
import FollowButton from '../FollowButton';
import MuteDurationModal from '../modals/MuteDurationModal';
import ProfileSwitcher from '../profiles/ProfileSwitcher';
import UserAvatar from '../UserAvatar';
import VerificationBadge, {
  type VerificationLevel,
} from '../VerificationBadge';
import AboutAccountDialog from './AboutAccountDialog';
import BusinessDetails from './BusinessDetails';

function AnimatedCounter({ value, label }: { value: number; label: string }) {
  const [count, setCount] = useState(0);

  useEffect(() => {
    let startTime: number;
    const duration = 1500;
    let animationFrameId: number;

    const animate = (currentTime: number) => {
      if (!startTime) startTime = currentTime;
      const progress = Math.min((currentTime - startTime) / duration, 1);
      const easeOutQuart = 1 - (1 - progress) ** 4;

      setCount(Math.floor(value * easeOutQuart));

      if (progress < 1) {
        animationFrameId = requestAnimationFrame(animate);
      }
    };

    animationFrameId = requestAnimationFrame(animate);
    return () => cancelAnimationFrame(animationFrameId);
  }, [value]);

  return (
    <div className="text-center md:text-left group shrink-0">
      <span className="block text-white font-black text-base md:text-xl leading-none transition-all duration-300 origin-center md:origin-left group-hover:scale-110 group-hover:text-transparent group-hover:bg-clip-text group-hover:bg-linear-to-r group-hover:from-[#ff5757] group-hover:to-[#884cff]">
        {count}
      </span>
      <span className="text-zinc-400 text-xs font-medium mt-1 block transition-colors duration-300 group-hover:text-brand-primary-text/80">
        {label}
      </span>
    </div>
  );
}

interface ProfileOtherUserMenuProps {
  username: string;
  isOpen: boolean;
  onToggle: () => void;
  onClose: () => void;
  onAbout: () => void;
  onReport: () => void;
  onBlock: () => void;
  onMute: () => void;
  // Only for a Profile one follows: keep it as a Favorite, or stop.
  onToggleFavorite?: () => void;
  isFavorite?: boolean;
  align?: 'left' | 'right';
  buttonClassName?: string;
}

function ProfileOtherUserMenu({
  username,
  isOpen,
  onToggle,
  onClose,
  onAbout,
  onReport,
  onBlock,
  onMute,
  onToggleFavorite,
  isFavorite = false,
  align = 'right',
  buttonClassName = 'p-2 h-11 w-11 bg-white/5 hover:bg-white/10 text-white rounded-full border border-white/5 transition-all duration-300 hover:scale-105 active:scale-95 flex items-center justify-center',
}: ProfileOtherUserMenuProps) {
  const { t } = useTranslation();
  // Asked only once the menu is open.
  const restriction = useRestriction(username, isOpen);

  return (
    <div className="relative shrink-0">
      <button
        type="button"
        onClick={onToggle}
        aria-label={t('profile.actions.more_options')}
        aria-expanded={isOpen}
        className={buttonClassName}
      >
        <MoreHorizontal size={18} aria-hidden="true" />
      </button>

      {isOpen && (
        <div
          className={`absolute top-full mt-2 ${align === 'right' ? 'right-0' : 'left-0'} bg-surface-raised border border-white/10 rounded-xl shadow-2xl overflow-hidden min-w-45 z-60 backdrop-blur-xl animate-in fade-in zoom-in-95`}
        >
          <button
            type="button"
            onClick={() => {
              onClose();
              onAbout();
            }}
            className="w-full text-left min-h-11 px-4 text-gray-200 hover:bg-white/5 flex items-center justify-between font-medium text-sm"
          >
            {t('profile.about.title')}
            <Info size={14} aria-hidden="true" />
          </button>
          {onToggleFavorite && (
            <button
              type="button"
              onClick={() => {
                onClose();
                onToggleFavorite();
              }}
              className="w-full text-left min-h-11 px-4 text-gray-200 hover:bg-white/5 flex items-center justify-between font-medium text-sm border-t border-white/5"
            >
              {isFavorite ? t('favorites.remove') : t('favorites.add')}
              <Heart
                size={14}
                aria-hidden="true"
                className={isFavorite ? 'fill-current' : ''}
              />
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              onClose();
              onMute();
            }}
            className="w-full text-left min-h-11 px-4 text-gray-200 hover:bg-white/5 flex items-center justify-between font-medium text-sm border-t border-white/5"
          >
            {t('profile.actions.mute')}
            <VolumeX size={14} aria-hidden="true" />
          </button>
          <button
            type="button"
            disabled={!restriction.isKnown || restriction.isPending}
            onClick={() => {
              onClose();
              restriction.toggle();
            }}
            className="w-full text-left min-h-11 px-4 text-gray-200 hover:bg-white/5 flex items-center justify-between font-medium text-sm border-t border-white/5 disabled:opacity-50"
          >
            {restriction.restricted
              ? t('restrict.unrestrict')
              : t('restrict.restrict')}
            <ShieldMinus size={14} aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => {
              onClose();
              onReport();
            }}
            className="w-full text-left min-h-11 px-4 text-brand-secondary hover:bg-white/5 flex items-center justify-between font-medium text-sm border-t border-white/5"
          >
            {t('profile.actions.report_profile')}
            <Flag size={14} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="w-full text-left min-h-11 px-4 text-brand-secondary hover:bg-white/5 flex items-center justify-between font-medium text-sm border-t border-white/5"
            onClick={() => {
              onClose();
              onBlock();
            }}
          >
            {t('profile.actions.block_user')}
            <Ban size={14} aria-hidden="true" />
          </button>
        </div>
      )}
    </div>
  );
}

interface ProfileHeaderProps {
  profile: { data: ProfileWithUser };
  isMe: boolean;
  hasActiveStories: boolean;
  isCreatorModeActive: boolean;
  setCreatorMode: (active: boolean) => void;
  openCreateMenu: () => void;

  isCreatingChat: boolean;
  handleMessageClick: () => void;
  setShowFollowsModal: (modal: 'followers' | 'following' | null) => void;
  setShowReportModal: (show: boolean) => void;
  setShowBlockModal: (show: boolean) => void;
  onOpenCloseFriends?: () => void;
  // Whether the viewer follows this Profile (accepted): it may be a Favorite.
  isFollowing?: boolean;

  onOpenStories: () => void;
  showMenu: boolean;
  setShowMenu: (show: boolean) => void;
}

export default function ProfileHeader({
  profile,
  isMe,
  hasActiveStories,
  isCreatorModeActive,
  setCreatorMode,
  openCreateMenu,

  isCreatingChat,
  handleMessageClick,
  setShowFollowsModal,
  setShowReportModal,
  setShowBlockModal,
  onOpenCloseFriends,
  isFollowing = false,
  onOpenStories,
  showMenu,
  setShowMenu,
}: ProfileHeaderProps) {
  const { t } = useTranslation();
  const [showAbout, setShowAbout] = useState(false);
  const [showMuteModal, setShowMuteModal] = useState(false);
  const { closeFriendsCount } = useCloseFriendsList(isMe);
  // A visit to a Business Profile, and the taps on its buttons, count for
  // its statistics; the owner's own never do.
  const isBusiness = profile.data.accountType === 'BUSINESS';
  const countsVisits = isBusiness && !isMe;
  useEffect(() => {
    if (countsVisits) recordBusinessVisit(profile.data.id);
  }, [countsVisits, profile.data.id]);
  const businessTap = (kind: BusinessStatKind) => {
    if (countsVisits) void businessStatsApi.record(profile.data.id, kind);
  };
  const canFavorite = !isMe && isFollowing;
  const favorites = useFavorites(canFavorite);
  const favoriteProps = canFavorite
    ? {
        onToggleFavorite: () => favorites.toggle(profile.data.id),
        isFavorite: favorites.isFavorite(profile.data.id),
      }
    : {};
  const data = profile.data as ProfileWithUser & {
    identityVerified?: boolean;
    emailConfirmed?: boolean;
    joinedAt?: string;
    signupCountry?: string | null;
    strikeCount?: number;
    botLabeled?: boolean;
    lastActiveBucket?: 'today' | 'week' | 'month' | 'older' | 'unknown';
    accountStanding?: 'ok' | 'suspended';
    verifiedCompany?: boolean;
  };

  const tierLevel = profile.data.verificationLevel as
    | VerificationLevel
    | undefined;
  // KYC identity badge — only when no premium tier badge is already shown.
  const showIdentityVerifiedBadge =
    !!data.identityVerified && (!tierLevel || tierLevel === 'BASIC');

  return (
    <div className="glass-panel rounded-xl md:rounded-2xl p-3 md:p-4 mb-2 md:mb-3 relative border border-white/5 shadow-2xl backdrop-blur-2xl">
      <AboutAccountDialog
        isOpen={showAbout}
        onClose={() => setShowAbout(false)}
        account={{
          username: data.username,
          fullName: data.fullName ?? undefined,
          avatar: data.avatar ?? undefined,
          joinedAt: data.joinedAt ?? data.user?.createdAt,
          emailConfirmed: data.emailConfirmed,
          identityVerified: data.identityVerified,
          accountType: data.accountType,
          signupCountry: data.signupCountry,
          strikeCount: data.strikeCount,
          botLabeled: data.botLabeled,
          lastActiveBucket: data.lastActiveBucket,
          accountStanding: data.accountStanding,
          verificationLevel: data.verificationLevel,
        }}
      />
      {showMuteModal && profile.data.username ? (
        <MuteDurationModal
          isOpen={showMuteModal}
          username={profile.data.username}
          onClose={() => setShowMuteModal(false)}
        />
      ) : null}
      {/* Background Accent Gradient (Parallax Effect) */}
      <div className="absolute inset-0 overflow-hidden rounded-xl md:rounded-2xl pointer-events-none -z-10">
        <motion.div
          initial={{ opacity: 0, scale: 0.8 }}
          animate={{ opacity: 1, scale: 1 }}
          transition={{ duration: 1.5, ease: 'easeOut' }}
          className="absolute -top-8 -right-8 md:-top-12 md:-right-12 w-32 md:w-56 h-32 md:h-56 bg-linear-to-br from-[#ff5757]/15 to-[#884cff]/15 blur-[48px] md:blur-[72px] rounded-full"
        />
      </div>

      <div className="flex flex-col gap-3 md:gap-4">
        <div className="flex flex-row md:flex-row items-center md:items-start gap-3 md:gap-4 w-full">
          {/* Profile avatar: 80 px on phones, 96 px from tablet width */}
          <div className="relative shrink-0">
            <UserAvatar
              src={profile.data.avatar}
              thumbnailUrl={profile.data.thumbnailUrl}
              standardUrl={profile.data.standardUrl}
              alt={profile.data.username}
              size="profile"
              hasStory={hasActiveStories}
              onClick={hasActiveStories ? onOpenStories : undefined}
              className="transition-all duration-300"
            />
          </div>

          {/* Stats & Identity Group */}
          <div className="flex-1 flex flex-col justify-center text-left min-w-0">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-1 md:gap-6 md:mb-3">
              {/* Identity (Desktop only, mobile shows below) */}
              <div className="hidden md:block space-y-1">
                <div className="flex items-center justify-start gap-2">
                  <h1 className="text-xl font-black tracking-tight text-white truncate">
                    {profile.data.fullName}
                  </h1>
                  <VerificationBadge
                    level={profile.data.verificationLevel as VerificationLevel}
                    size={20}
                  />
                  {showIdentityVerifiedBadge && (
                    <span
                      title={t('profile.badges.identity')}
                      className="inline-flex"
                    >
                      <ShieldCheck
                        size={18}
                        className="fill-emerald-400 text-white"
                        aria-hidden
                      />
                    </span>
                  )}
                  {data.verifiedCompany && (
                    <span
                      title={t('profile.badges.company')}
                      aria-label={t('profile.badges.company')}
                      role="img"
                      className="inline-flex"
                      data-testid="verified-company-mark"
                    >
                      <Building2
                        size={18}
                        className="text-brand-blue"
                        aria-hidden
                      />
                    </span>
                  )}
                  {data.botLabeled && (
                    <span
                      title={t('profile.badges.bot')}
                      className="inline-flex"
                    >
                      <Bot size={16} className="text-amber-400" aria-hidden />
                    </span>
                  )}
                </div>
                <div className="flex items-center justify-start gap-2 text-zinc-400 font-semibold text-sm">
                  {isMe ? (
                    <ProfileSwitcher
                      username={profile.data.username}
                      className="min-w-0"
                    />
                  ) : (
                    <span className="truncate">@{profile.data.username}</span>
                  )}
                  {profile.data.isPrivate && (
                    <span
                      className="text-xs text-zinc-300 font-medium inline-flex items-center gap-1.5 bg-white/5 px-2.5 py-0.5 rounded-full border border-white/10 shadow-sm shrink-0"
                      title={t('profile.private_account')}
                    >
                      <Lock size={12} className="text-brand-primary-text" />
                      <span>{t('profile.private_label')}</span>
                    </span>
                  )}
                </div>
              </div>

              {/* Stats */}
              <div className="flex items-center justify-between md:justify-start gap-1 md:gap-6 w-full md:w-auto mt-2 md:mt-0">
                <AnimatedCounter
                  value={profile.data._count?.posts || 0}
                  label={t('profile.stats.posts')}
                />
                <button
                  type="button"
                  onClick={() => setShowFollowsModal('followers')}
                  className="min-h-11 min-w-11 shrink-0 flex items-center justify-center rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-white/30"
                >
                  <AnimatedCounter
                    value={profile.data._count?.followers || 0}
                    label={t('profile.stats.followers')}
                  />
                </button>
                <button
                  type="button"
                  onClick={() => setShowFollowsModal('following')}
                  className="min-h-11 min-w-11 shrink-0 flex items-center justify-center rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-white/30"
                >
                  <AnimatedCounter
                    value={profile.data._count?.following || 0}
                    label={t('profile.stats.following')}
                  />
                </button>
              </div>
            </div>

            {/* Action Buttons */}
            <div className="hidden md:flex items-center gap-2.5">
              {isMe ? (
                <>
                  <button
                    type="button"
                    onClick={openCreateMenu}
                    aria-label={t('profile.actions.create_post')}
                    className="p-2 h-11 w-11 bg-brand-primary hover:bg-brand-secondary text-(color:--on-brand-primary) rounded-full border border-brand-primary/50 transition-all duration-300 hover:scale-105 active:scale-95 shadow-lg shadow-brand-primary/20 flex items-center justify-center"
                  >
                    <Plus size={18} strokeWidth={2.5} aria-hidden="true" />
                  </button>
                  <Link
                    to="/accounts"
                    aria-label={t('profile.actions.settings')}
                    className="p-2 h-11 w-11 bg-white/5 hover:bg-white/10 text-white rounded-full border border-white/5 transition-all duration-300 hover:scale-105 active:scale-95 hover:shadow-[0_0_15px_rgba(255,255,255,0.1)] flex items-center justify-center"
                  >
                    <Settings size={18} aria-hidden="true" />
                  </Link>
                  {onOpenCloseFriends && (
                    <button
                      type="button"
                      onClick={onOpenCloseFriends}
                      aria-label={t('profile.actions.close_friends')}
                      title={t('profile.actions.close_friends')}
                      className={`relative p-2 h-11 w-11 rounded-full border transition-all duration-300 hover:scale-105 active:scale-95 flex items-center justify-center ${
                        closeFriendsCount > 0
                          ? 'bg-green-500/15 hover:bg-green-500/25 text-green-400 border-green-500/30'
                          : 'bg-white/5 hover:bg-white/10 text-white border-white/5'
                      }`}
                    >
                      <Star
                        size={18}
                        className={closeFriendsCount > 0 ? 'fill-current' : ''}
                        aria-hidden="true"
                      />
                      {closeFriendsCount > 0 && (
                        <span className="absolute -top-1 -right-1 min-w-5 h-5 px-1 rounded-full bg-green-500 text-xs font-bold text-white flex items-center justify-center">
                          {closeFriendsCount > 99 ? '99+' : closeFriendsCount}
                        </span>
                      )}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setShowAbout(true)}
                    aria-label={t('profile.about.title')}
                    className="h-11 w-11 flex items-center justify-center bg-white/5 hover:bg-white/10 text-white rounded-full border border-white/5 transition-all duration-300 hover:scale-105 active:scale-95"
                  >
                    <Info size={18} aria-hidden="true" />
                  </button>
                </>
              ) : (
                <>
                  <FollowButton username={profile.data.username} />

                  <button
                    type="button"
                    onClick={handleMessageClick}
                    disabled={isCreatingChat}
                    className="px-6 h-11 bg-white/5 hover:bg-white/10 text-white rounded-full border border-white/5 text-sm font-semibold transition-all duration-300 hover:scale-105 active:scale-95 hover:shadow-[0_0_15px_rgba(255,255,255,0.1)] disabled:opacity-50 flex items-center justify-center"
                  >
                    {isCreatingChat
                      ? t('profile.actions.opening')
                      : t('profile.actions.message')}
                  </button>
                  <div className="relative hidden md:block">
                    <ProfileOtherUserMenu
                      username={profile.data.username}
                      isOpen={showMenu}
                      onToggle={() => setShowMenu(!showMenu)}
                      onClose={() => setShowMenu(false)}
                      onAbout={() => setShowAbout(true)}
                      onReport={() => setShowReportModal(true)}
                      onBlock={() => setShowBlockModal(true)}
                      onMute={() => setShowMuteModal(true)}
                      {...favoriteProps}
                    />
                  </div>
                </>
              )}
            </div>
          </div>
        </div>

        {/* Identity (Mobile only) */}
        <div className="block md:hidden space-y-0.5">
          <div className="flex items-center justify-start gap-1.5">
            <h1 className="text-base font-black tracking-tight text-white leading-tight">
              {profile.data.fullName}
            </h1>
            <VerificationBadge
              level={profile.data.verificationLevel as VerificationLevel}
              size={16}
            />
            {showIdentityVerifiedBadge && (
              <ShieldCheck
                size={14}
                className="fill-emerald-400 text-white shrink-0"
                aria-hidden
              />
            )}
            {data.verifiedCompany && (
              <span
                title={t('profile.badges.company')}
                aria-label={t('profile.badges.company')}
                role="img"
                className="inline-flex shrink-0"
              >
                <Building2 size={14} className="text-brand-blue" aria-hidden />
              </span>
            )}
            {data.botLabeled && (
              <Bot size={14} className="text-amber-400 shrink-0" aria-hidden />
            )}
          </div>
          <div className="flex items-center justify-start gap-1.5 text-zinc-400 font-semibold text-[13px]">
            {isMe ? (
              <ProfileSwitcher username={profile.data.username} />
            ) : (
              <span>@{profile.data.username}</span>
            )}
            {profile.data.isPrivate && (
              <Lock size={12} className="text-brand-primary-text" />
            )}
          </div>
        </div>

        {/* Bio & Details Section */}
        <div className="md:px-0 text-left space-y-2">
          <div className="max-w-xl text-left mx-0">
            {profile.data.bio && (
              <p className="text-zinc-400 text-[13px] md:text-base leading-relaxed whitespace-pre-wrap">
                {profile.data.bio}
              </p>
            )}

            {profile.data.creatorCategory && (
              <p
                className="mt-3 flex items-center gap-2 text-xs md:text-sm font-medium text-zinc-300"
                data-testid="creator-category"
              >
                <Sparkles
                  size={16}
                  className="text-brand-primary-text"
                  aria-hidden="true"
                />
                {t(
                  `profile.creator.categories.${profile.data.creatorCategory}`,
                )}
              </p>
            )}

            <BusinessDetails
              category={profile.data.businessCategory}
              email={profile.data.contactEmail}
              phone={profile.data.contactPhone}
              place={profile.data.businessPlace}
              onTap={businessTap}
            />

            {(profile.data.website || profile.data.location) && (
              <div className="flex flex-wrap justify-center md:justify-start gap-x-6 gap-y-2 mt-4 text-xs md:text-sm font-medium">
                {profile.data.location && (
                  <span className="flex items-center gap-2 text-zinc-400">
                    <MapPin
                      size={16}
                      className="text-brand-secondary"
                      aria-hidden="true"
                    />
                    {profile.data.location}
                  </span>
                )}
                {profile.data.website && (
                  <a
                    href={
                      profile.data.website.startsWith('http')
                        ? profile.data.website
                        : `https://${profile.data.website}`
                    }
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={() => businessTap('website')}
                    className="min-h-11 flex items-center gap-2 text-brand-blue hover:text-blue-300 transition-colors"
                  >
                    <LinkIcon size={16} aria-hidden="true" />
                    <span className="underline decoration-white/10 underline-offset-4">
                      {profile.data.website.replace(/^https?:\/\/(www\.)?/, '')}
                    </span>
                    <ExternalLink
                      size={12}
                      className="opacity-40"
                      aria-hidden="true"
                    />
                  </a>
                )}
              </div>
            )}
          </div>

          {/* Mobile Only Action Buttons. Four 44 px buttons and creator mode
              share 390 px: a 4 px gap leaves the label room in Inter. */}
          <div className="flex md:hidden items-center gap-1 pt-1">
            {isMe ? (
              <>
                <button
                  type="button"
                  onClick={openCreateMenu}
                  aria-label={t('profile.actions.create_post')}
                  className="h-11 w-11 shrink-0 bg-brand-primary hover:bg-brand-secondary text-(color:--on-brand-primary) rounded-full border border-brand-primary/50 transition-all flex items-center justify-center shadow-lg shadow-brand-primary/20"
                >
                  <Plus size={18} strokeWidth={2.5} aria-hidden="true" />
                </button>
                {/* Creator mode swaps two entries of the bottom bar on phones,
                    so it is offered only there and only to the accounts
                    that have creator tools. */}
                {hasCreatorTools(profile.data.accountType) ? (
                  <button
                    type="button"
                    onClick={() => setCreatorMode(!isCreatorModeActive)}
                    aria-pressed={isCreatorModeActive}
                    className={`flex-1 min-w-0 px-2 h-11 rounded-full border transition-all flex items-center justify-center text-xs sm:text-sm font-semibold
                      ${
                        isCreatorModeActive
                          ? 'bg-brand-primary text-(color:--on-brand-primary) border-brand-primary/50 shadow-lg shadow-brand-primary/20'
                          : 'bg-white/5 text-gray-300 border-white/10'
                      }`}
                  >
                    <span className="truncate">
                      {t('profile.creator_mode.label')}
                    </span>
                  </button>
                ) : null}
                <Link
                  to="/accounts"
                  aria-label={t('profile.actions.settings')}
                  className="h-11 w-11 shrink-0 bg-white/5 hover:bg-white/10 text-white rounded-full border border-white/5 transition-all flex items-center justify-center"
                >
                  <Settings size={18} aria-hidden="true" />
                </Link>
                {onOpenCloseFriends && (
                  <button
                    type="button"
                    onClick={onOpenCloseFriends}
                    aria-label={t('profile.actions.close_friends')}
                    title={t('profile.actions.close_friends')}
                    className={`relative h-11 w-11 shrink-0 rounded-full border transition-all flex items-center justify-center ${
                      closeFriendsCount > 0
                        ? 'bg-green-500/15 text-green-400 border-green-500/30'
                        : 'bg-white/5 text-white border-white/5'
                    }`}
                  >
                    <Star
                      size={18}
                      className={closeFriendsCount > 0 ? 'fill-current' : ''}
                      aria-hidden="true"
                    />
                    {closeFriendsCount > 0 && (
                      <span className="absolute -top-1 -right-1 min-w-5 h-5 px-1 rounded-full bg-green-500 text-xs font-bold text-white flex items-center justify-center">
                        {closeFriendsCount > 99 ? '99+' : closeFriendsCount}
                      </span>
                    )}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setShowAbout(true)}
                  aria-label={t('profile.about.title')}
                  className="h-11 w-11 shrink-0 bg-white/5 hover:bg-white/10 text-white rounded-full border border-white/5 transition-all flex items-center justify-center"
                >
                  <Info size={18} aria-hidden="true" />
                </button>
              </>
            ) : (
              <div className="flex-1 flex gap-2 min-w-0">
                <div className="flex-1 min-w-0">
                  <FollowButton username={profile.data.username} fill />
                </div>
                <button
                  type="button"
                  onClick={handleMessageClick}
                  disabled={isCreatingChat}
                  className="flex-1 min-w-0 px-3 h-11 bg-white/5 hover:bg-white/10 text-white rounded-full border border-white/5 text-sm font-semibold transition-all flex items-center justify-center disabled:opacity-50"
                >
                  {isCreatingChat
                    ? t('profile.actions.opening')
                    : t('profile.actions.message')}
                </button>
                <ProfileOtherUserMenu
                  username={profile.data.username}
                  isOpen={showMenu}
                  onToggle={() => setShowMenu(!showMenu)}
                  onClose={() => setShowMenu(false)}
                  onAbout={() => setShowAbout(true)}
                  onReport={() => setShowReportModal(true)}
                  onBlock={() => setShowBlockModal(true)}
                  onMute={() => setShowMuteModal(true)}
                  {...favoriteProps}
                  buttonClassName="h-11 w-11 bg-white/5 hover:bg-white/10 text-white rounded-full border border-white/5 transition-all flex items-center justify-center"
                />
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
