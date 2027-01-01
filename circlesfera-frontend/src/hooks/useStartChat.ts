import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { chatApi } from '../services';
import { apiErrorCode } from '../utils/apiErrorMessage';
import { queryKeys } from '../utils/queryKeys';

// Opens the conversation with a Profile, and says so when it cannot.
export function useStartChat() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [isStarting, setIsStarting] = useState(false);

  const startChat = async (profileId: string) => {
    setIsStarting(true);
    try {
      const res = await chatApi.createGroup({ participantIds: [profileId] });
      queryClient.invalidateQueries({ queryKey: queryKeys.conversations() });
      navigate(`/direct/inbox/t/${res.data.id}`);
    } catch (err) {
      console.error(err);
      // A reached message-request cap already shows its own notice.
      const errorCode = apiErrorCode(err);
      if (errorCode === 'MESSAGE_REQUESTS_OFF') {
        toast.error(t('errors.codes.MESSAGE_REQUESTS_OFF'));
      } else if (errorCode !== 'ACTION_LIMIT_REACHED') {
        toast.error(t('profile.messages.chat_error'));
      }
    } finally {
      setIsStarting(false);
    }
  };

  return { startChat, isStarting };
}
