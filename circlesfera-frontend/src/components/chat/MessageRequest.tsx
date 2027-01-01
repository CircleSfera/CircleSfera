import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'react-hot-toast';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { chatApi } from '../../services/index';
import { logger } from '../../utils/logger';
import { queryKeys } from '../../utils/queryKeys';
import { Button } from '../ui';
import { BUTTON_ROW } from '../ui/buttonWidth';

/**
 * In place of the box, for a chat someone the person does not follow opened:
 * it is accepted before writing in it, and they do not know it was read.
 */
export default function MessageRequest({
  conversationId,
  onAccepted,
}: {
  conversationId: string;
  onAccepted: () => void;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const accept = async () => {
    try {
      await chatApi.acceptRequest(conversationId);
      onAccepted();
      await chatApi.markAsRead(conversationId);
      queryClient.invalidateQueries({ queryKey: queryKeys.conversations() });
      queryClient.invalidateQueries({ queryKey: queryKeys.unreadMessages() });
      toast.success(t('chat.request_accepted'));
    } catch (err) {
      logger.error('Failed to accept message request', err);
      toast.error(t('chat.request_accept_error'));
    }
  };

  const decline = async () => {
    try {
      await chatApi.declineRequest(conversationId);
      queryClient.invalidateQueries({ queryKey: queryKeys.conversations() });
      toast.success(t('chat.request_declined'));
      navigate('/direct/inbox');
    } catch (err) {
      logger.error('Failed to decline message request', err);
      toast.error(t('chat.request_decline_error'));
    }
  };

  return (
    <div className="flex flex-col items-center gap-3 p-4 glass-panel border border-white/10 rounded-2xl shadow-2xl shadow-black/50">
      <div className="text-center">
        <p className="text-sm font-semibold text-white">
          {t('chat.request_title')}
        </p>
        <p className="text-xs text-white/60 mt-1 max-w-md">
          {t('chat.request_description')}
        </p>
      </div>
      <div className={`${BUTTON_ROW} flex-wrap items-center gap-3`}>
        <Button variant="danger" type="button" onClick={decline}>
          {t('chat.decline')}
        </Button>
        <Button variant="primary" type="button" onClick={accept}>
          {t('chat.accept')}
        </Button>
      </div>
    </div>
  );
}
