import { AnimatePresence, motion } from 'framer-motion';
import { ArrowLeft, MoreVertical, Phone, Trash2, Video } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { useSocketStore } from '../../stores/socketStore';
import { type CallType, useCallStore } from '../../stores/useCallStore';
import type { Conversation, Participant } from '../../types';
import { initialsAvatarUrl } from '../../utils/initialsAvatar';
import UserAvatar from '../UserAvatar';
import type { ChatHeading } from './chatHeading';

const HEADER_BUTTON =
  'w-11 h-11 flex items-center justify-center hover:text-white text-white/60 transition-all rounded-full hover:bg-white/10';

function GroupPicture({
  conversation,
  name,
}: {
  conversation: Conversation;
  name: string;
}) {
  const { t } = useTranslation();
  return (
    <div className="w-9 h-9 md:w-10 md:h-10 shrink-0 rounded-full bg-white/10 flex items-center justify-center overflow-hidden">
      {conversation.avatarUrl ? (
        <img
          src={conversation.avatarUrl}
          alt={name || t('common.alt.group')}
          className="w-full h-full object-cover"
        />
      ) : (
        <div className="grid grid-cols-2 gap-0.5 w-full h-full">
          {conversation.participants.slice(0, 4).map((p: Participant) => (
            <img
              key={p.id}
              src={
                p.profile?.thumbnailUrl ||
                p.profile?.avatar ||
                initialsAvatarUrl(p.profile?.username ?? '')
              }
              className="w-full h-full object-cover"
              alt={p.profile?.username || t('chat.user')}
              loading="lazy"
            />
          ))}
        </div>
      )}
    </div>
  );
}

/** Whether the other person is here, or when they last were. */
function LastSeen({
  status,
}: {
  status: { isOnline: boolean; lastSeenAt?: string } | undefined;
}): ReactNode {
  const { t } = useTranslation();
  if (status?.isOnline) {
    return <span className="text-green-500">{t('chat.active_now')}</span>;
  }
  if (!status?.lastSeenAt) return null;
  const mins = Math.floor(
    (Date.now() - new Date(status.lastSeenAt).getTime()) / 60000,
  );
  if (mins < 60) return t('chat.active_mins_ago', { mins });
  const hours = Math.floor(mins / 60);
  if (hours < 24) return t('chat.active_hours_ago', { hours });
  return t('chat.active_recently');
}

/**
 * The top of a chat: who it is with, which opens its details, the calls of a
 * chat of two, and the menu to delete it or leave the group.
 */
export default function ChatHeader({
  conversation,
  heading,
  onOpenDetails,
  onDelete,
}: {
  conversation: Conversation | null;
  heading: ChatHeading;
  onOpenDetails: () => void;
  onDelete: () => void;
}) {
  const { t } = useTranslation();
  const userStatuses = useSocketStore().userStatuses;
  const [showMenu, setShowMenu] = useState(false);
  // Someone unavailable shows no presence and takes no calls.
  const reachableId = heading.unavailable ? null : heading.otherProfileId;
  const status = reachableId ? userStatuses[reachableId] : undefined;

  const call = (profileId: string, type: CallType) =>
    useCallStore.getState().initiateCall(profileId, type, {
      id: profileId,
      profile: {
        username: heading.username,
        fullName: heading.name,
        avatar: heading.avatar,
      },
    });

  return (
    <div className="px-4 md:px-6 pt-[max(0.75rem,env(safe-area-inset-top,0px))] md:pt-[calc(1.2rem+env(safe-area-inset-top,0px))] pb-3 flex items-center justify-between bg-black/20 backdrop-blur-2xl border-b border-white/10 relative z-30 shrink-0 shadow-2xl w-full">
      <div className="flex items-center gap-3 md:gap-4 min-w-0 flex-1 mr-4">
        <Link
          to="/direct/inbox"
          className="md:hidden w-11 h-11 flex items-center justify-center text-white/80 hover:text-white transition-all -ml-2 rounded-full hover:bg-white/10 active:scale-95 shrink-0"
          aria-label={t('chat.back_to_inbox')}
        >
          <ArrowLeft size={24} strokeWidth={2} />
        </Link>
        {conversation ? (
          // The header opens the details of the conversation; the way to the
          // profile is inside them.
          <button
            type="button"
            className="min-h-11 flex items-center gap-3 md:gap-4 cursor-pointer group min-w-0 flex-1 appearance-none bg-transparent border-none p-0 text-left"
            onClick={onOpenDetails}
          >
            {heading.isGroup ? (
              <GroupPicture conversation={conversation} name={heading.name} />
            ) : (
              <div className="relative shrink-0">
                <UserAvatar
                  className="w-9 h-9 md:w-10 md:h-10 transition-all hover:opacity-90 shadow-lg shadow-black/20"
                  src={heading.avatar || undefined}
                  thumbnailUrl={heading.thumbnailUrl || undefined}
                  standardUrl={heading.standardUrl || undefined}
                  // By username, like everywhere else: the same person shows
                  // the same initials on every screen.
                  alt={
                    heading.unavailable ? '' : heading.username || heading.name
                  }
                  isOnline={status?.isOnline ?? false}
                />
              </div>
            )}

            <div className="flex flex-col justify-center gap-0.5 min-w-0 flex-1">
              <div className="font-bold text-white leading-tight text-xs md:text-[15px] group-hover:text-white transition-colors tracking-tight wrap-break-word flex items-center gap-1.5">
                <span>{heading.name}</span>
              </div>
              <div className="text-xs md:text-[12px] font-semibold flex flex-wrap items-center gap-x-1.5 gap-y-0.5 min-w-0 text-white/60">
                {heading.username && (
                  <>
                    <span className="break-all hover:text-white transition-colors">
                      @{heading.username}
                    </span>
                    <span className="shrink-0 hidden xs:inline">•</span>
                  </>
                )}
                <span className="wrap-break-word">
                  {heading.isGroup ? (
                    t('chat.members', {
                      count: conversation.participants.length,
                    })
                  ) : (
                    <LastSeen status={status} />
                  )}
                </span>
              </div>
            </div>
          </button>
        ) : (
          <div className="flex items-center gap-4 animate-pulse min-w-0 flex-1">
            <div className="w-9 h-9 md:w-10 md:h-10 shrink-0 rounded-full bg-white/10"></div>
            <div className="space-y-2 flex-1 min-w-0">
              <div className="h-4 w-32 max-w-full bg-white/10 rounded-sm"></div>
              <div className="h-3 w-16 bg-white/10 rounded-sm"></div>
            </div>
          </div>
        )}
      </div>

      <div className="flex items-center gap-1 md:gap-2 text-white/80 relative shrink-0">
        {reachableId && (
          <>
            <button
              type="button"
              onClick={() => call(reachableId, 'audio')}
              className={`${HEADER_BUTTON} active:scale-90`}
              aria-label={t('chat.audio_call')}
            >
              <Phone size={20} strokeWidth={2} />
            </button>
            <button
              type="button"
              onClick={() => call(reachableId, 'video')}
              className={`${HEADER_BUTTON} active:scale-90`}
              aria-label={t('chat.video_call')}
            >
              <Video size={24} strokeWidth={2} />
            </button>
          </>
        )}
        <div className="relative ml-1">
          {showMenu && (
            <button
              type="button"
              className="fixed inset-0 z-40 bg-transparent cursor-default border-none p-0 w-screen h-screen"
              onClick={() => setShowMenu(false)}
              aria-label={t('common.close_menu')}
            />
          )}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setShowMenu(!showMenu);
            }}
            className={`${HEADER_BUTTON} active:bg-white/20 relative z-50`}
            aria-label={t('chat.more_options')}
          >
            <MoreVertical size={22} strokeWidth={2} />
          </button>

          <AnimatePresence>
            {showMenu && (
              <motion.div
                initial={{ opacity: 0, scale: 0.95, y: -10 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={{ opacity: 0, scale: 0.95, y: -10 }}
                className="absolute right-0 top-full mt-2 w-56 bg-surface-high border border-white/10 rounded-lg shadow-2xl overflow-hidden z-50 backdrop-blur-2xl"
              >
                {/* Deleting a chat removes it from your inbox only; in a
                    group it is leaving it. Nobody deletes it for others. */}
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setShowMenu(false);
                    onDelete();
                  }}
                  className="w-full min-h-11 text-left px-4 text-sm text-brand-secondary hover:bg-brand-secondary/10 transition-colors flex items-center gap-3 font-medium"
                >
                  <Trash2 size={16} />
                  {heading.isGroup
                    ? t('chat.group_details.leave_group')
                    : t('chat.delete_for_me')}
                </button>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </div>
    </div>
  );
}
