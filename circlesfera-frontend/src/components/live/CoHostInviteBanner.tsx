import { AnimatePresence, motion } from 'framer-motion';
import { Radio, UserPlus, X } from 'lucide-react';
import { toast } from 'react-hot-toast';
import { useTranslation } from 'react-i18next';
import { liveApi } from '../../services/live';
import { Button } from '../ui';
import { BUTTON_PAIR } from '../ui/buttonWidth';

interface CoHostInvite {
  streamId: string;
  streamTitle?: string | null;
  // Whether who goes on air is recorded, as the server says.
  recorded?: boolean;
  host: {
    id?: string;
    username?: string;
    avatar?: string | null;
  };
}

interface CoHostInviteBannerProps {
  invite: CoHostInvite | null;
  onAccepted: (token: string, streamId: string) => void;
  onDismiss: () => void;
}

export default function CoHostInviteBanner({
  invite,
  onAccepted,
  onDismiss,
}: CoHostInviteBannerProps) {
  const { t } = useTranslation();
  const handleAccept = async () => {
    if (!invite) return;
    try {
      const res = await liveApi.acceptGuestInvite(
        invite.streamId,
        invite.recorded === true,
      );
      onAccepted(res.token, res.streamId ?? invite.streamId);
    } catch {
      // Three are on air already, or the invite was taken back.
      toast.error(t('live.guests.accept_failed'));
      onDismiss();
    }
  };

  // Saying no tells the host; the invite goes either way.
  const handleDecline = () => {
    if (invite)
      void liveApi.declineGuestInvite(invite.streamId).catch(() => {});
    onDismiss();
  };

  return (
    <AnimatePresence>
      {invite && (
        <motion.div
          initial={{ opacity: 0, y: -80, scale: 0.95 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: -60, scale: 0.95 }}
          transition={{ type: 'spring', stiffness: 300, damping: 28 }}
          className="pointer-events-auto absolute inset-x-(--live-side) top-[calc(var(--live-top)+3.5rem)] z-50 mx-auto max-w-sm"
        >
          <div className="bg-black/90 backdrop-blur-xl border border-brand-primary/40 rounded-2xl p-4 shadow-2xl shadow-brand-primary/20">
            <div className="flex items-center gap-2 mb-3">
              <span className="relative flex h-2.5 w-2.5">
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-brand-secondary opacity-75" />
                <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-brand-secondary" />
              </span>
              <span className="text-xs font-bold text-brand-secondary ">
                {t('live.cohost_invite.badge')}
              </span>
            </div>

            <div className="flex items-center gap-3 mb-4">
              <div className="relative shrink-0">
                {invite.host.avatar ? (
                  <img
                    src={invite.host.avatar}
                    alt={invite.host.username || t('common.alt.host')}
                    className="w-12 h-12 rounded-full object-cover border-2 border-brand-primary"
                  />
                ) : (
                  <div className="w-12 h-12 rounded-full bg-gradient-to-br from-brand-primary to-brand-blue flex items-center justify-center">
                    <span className="text-white font-bold text-lg">
                      {(invite.host.username?.[0] || '?').toUpperCase()}
                    </span>
                  </div>
                )}
                <span className="absolute -bottom-1 -right-1 bg-brand-secondary rounded-full p-0.5">
                  <Radio size={10} className="text-white" />
                </span>
              </div>

              <div className="flex-1 min-w-0">
                <p className="text-white font-semibold text-sm leading-tight">
                  <span className="text-brand-primary-text">
                    @{invite.host.username || t('live.anonymous')}
                  </span>{' '}
                  {t('live.cohost_invite.body')}
                </p>
                {invite.streamTitle && (
                  <p className="text-white/60 text-xs mt-0.5 truncate">
                    "{invite.streamTitle}"
                  </p>
                )}
                {invite.recorded && (
                  <p className="text-white/80 text-xs mt-1">
                    {t('live.cohost_invite.recorded')}
                  </p>
                )}
              </div>

              <button
                type="button"
                onClick={onDismiss}
                className="shrink-0 w-11 h-11 flex items-center justify-center text-white/60 hover:text-white transition-colors rounded-full hover:bg-white/10"
                aria-label={t('common.close')}
              >
                <X size={16} />
              </button>
            </div>

            <div className={`${BUTTON_PAIR}`}>
              <Button variant="primary" type="button" onClick={handleAccept}>
                <UserPlus size={16} />
                {t('live.cohost_invite.join')}
              </Button>
              <Button variant="secondary" type="button" onClick={handleDecline}>
                {t('live.cohost_invite.decline')}
              </Button>
            </div>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
