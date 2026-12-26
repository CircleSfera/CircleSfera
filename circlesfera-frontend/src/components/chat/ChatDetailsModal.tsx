import { ShieldCheck, ShieldMinus, Trash2, UserRound } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useRestriction } from '../../hooks/useRestriction';
import { CREATE_GLASS_CHIP, CREATE_PANEL } from '../create-post/createStyles';
import UserAvatar from '../UserAvatar';
import { buttonLook } from '../ui/buttonLook';
import { Dialog } from '../ui/Dialog';
import ChatPreferences, { type ChatPreferenceValues } from './ChatPreferences';

interface ChatDetailsModalProps {
  isOpen: boolean;
  onClose: () => void;
  person: {
    username: string;
    name: string;
    avatar?: string | null;
    thumbnailUrl?: string | null;
    standardUrl?: string | null;
    // In a block with the viewer: no picture of theirs and no way to their
    // Profile.
    unavailable?: boolean;
  };
  isEncrypted: boolean;
  onViewProfile?: () => void;
  onDeleteForMe: () => void;
  // The viewer's own mute and pin for this chat, changed from here.
  preferences?: ChatPreferenceValues & {
    conversationId: string;
    canPin: boolean;
    onChange: (values: ChatPreferenceValues) => void;
  };
}

/**
 * The details of a conversation with one person, opened from its header:
 * who it is, the way to their profile and what can be done with the
 * conversation. The header opens this instead of leaving for the profile.
 */
export default function ChatDetailsModal({
  isOpen,
  onClose,
  person,
  isEncrypted,
  onViewProfile,
  onDeleteForMe,
  preferences,
}: ChatDetailsModalProps) {
  const { t } = useTranslation();
  // Someone in a block with the viewer cannot be restricted from here: they
  // have no name to act on.
  const canRestrict = Boolean(person.username) && !person.unavailable;
  const restriction = useRestriction(person.username, isOpen && canRestrict);

  const deletions = [
    {
      label: t('chat.delete_for_me'),
      hint: t('chat.details.delete_for_me_hint'),
      onClick: onDeleteForMe,
    },
  ];

  return (
    <Dialog
      isOpen={isOpen}
      onClose={onClose}
      maxWidth="sm"
      ariaLabel={t('chat.details.title')}
      className="rounded-2xl! overflow-hidden"
      noPadding
    >
      {/* The person, over a soft wash of the brand colours. */}
      <div className="relative px-6 pt-10 pb-6 flex flex-col items-center text-center">
        <div
          className="absolute inset-x-0 top-0 h-36 bg-linear-to-b from-brand-primary/25 via-brand-blue/10 to-transparent pointer-events-none"
          aria-hidden="true"
        />
        <div className="relative rounded-full p-1 bg-linear-to-br from-brand-secondary to-brand-primary shadow-2xl shadow-brand-primary/25">
          <div className="rounded-full bg-surface-base p-0.5">
            <UserAvatar
              src={person.avatar || undefined}
              thumbnailUrl={person.thumbnailUrl || undefined}
              standardUrl={person.standardUrl || undefined}
              alt={person.unavailable ? '' : person.username || person.name}
              size="profile"
            />
          </div>
        </div>
        <h2 className="relative mt-4 max-w-full wrap-break-word text-xl font-bold text-white tracking-tight">
          {person.name}
        </h2>
        {person.username && (
          <p className="relative max-w-full wrap-break-word text-sm text-white/60">
            @{person.username}
          </p>
        )}
        {isEncrypted && (
          <p
            className={`relative mt-3 gap-1.5 text-emerald-400! ${CREATE_GLASS_CHIP}`}
            title={t('chat.encrypted_on_servers')}
          >
            <ShieldCheck size={14} className="shrink-0" aria-hidden="true" />
            {t('chat.details.encrypted')}
          </p>
        )}

        {onViewProfile && (
          <button
            type="button"
            onClick={onViewProfile}
            className={`relative mt-6 button-alone ${buttonLook('primary')}`}
          >
            <UserRound size={18} aria-hidden="true" />
            {t('chat.details.view_profile')}
          </button>
        )}
      </div>

      {/* What can be done with the conversation. */}
      <div className="px-4 pb-4 flex flex-col gap-3">
        {preferences && <ChatPreferences {...preferences} />}
        <div className={`${CREATE_PANEL} overflow-hidden`}>
          {canRestrict && (
            <button
              type="button"
              disabled={!restriction.isKnown || restriction.isPending}
              onClick={restriction.toggle}
              className="w-full min-h-16 px-4 py-2.5 flex items-center gap-3 text-left transition-colors hover:bg-white/5 outline-none focus-visible:bg-white/8 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-white/40 border-b border-white/8 disabled:opacity-50"
            >
              <span className="w-10 h-10 shrink-0 rounded-full bg-white/8 text-white flex items-center justify-center">
                <ShieldMinus size={18} aria-hidden="true" />
              </span>
              <span className="min-w-0">
                <span className="block text-sm font-semibold text-white">
                  {restriction.restricted
                    ? t('restrict.unrestrict')
                    : t('restrict.restrict')}
                </span>
                <span className="block text-xs text-white/60">
                  {t('restrict.hint')}
                </span>
              </span>
            </button>
          )}
          {deletions.map(({ label, hint, onClick }, index) => (
            <button
              key={label}
              type="button"
              onClick={onClick}
              className={`w-full min-h-16 px-4 py-2.5 flex items-center gap-3 text-left transition-colors hover:bg-white/5 outline-none focus-visible:bg-white/8 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-white/40 ${
                index > 0 ? 'border-t border-white/8' : ''
              }`}
            >
              <span className="w-10 h-10 shrink-0 rounded-full bg-brand-secondary/12 text-brand-secondary flex items-center justify-center">
                <Trash2 size={18} aria-hidden="true" />
              </span>
              <span className="min-w-0">
                <span className="block text-sm font-semibold text-brand-secondary">
                  {label}
                </span>
                <span className="block text-xs text-white/60">{hint}</span>
              </span>
            </button>
          ))}
        </div>
      </div>
    </Dialog>
  );
}
