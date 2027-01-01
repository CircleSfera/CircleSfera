import { useQueryClient } from '@tanstack/react-query';
import { type Dispatch, type SetStateAction, useState } from 'react';
import { toast } from 'react-hot-toast';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { chatApi } from '../../services/index';
import type { Conversation } from '../../types';
import { apiErrorMessage } from '../../utils/apiErrorMessage';
import { logger } from '../../utils/logger';
import { queryKeys } from '../../utils/queryKeys';
import { withGroupChange } from './conversationCache';

/** What a person does to a group they are in; a refusal says why. */
export function useGroupChanges(
  id: string | undefined,
  setConversation: Dispatch<SetStateAction<Conversation | null>>,
) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [isLeaving, setIsLeaving] = useState(false);

  const change = async (
    ask: () => Promise<{ data: Conversation }>,
    refusal: string,
  ) => {
    try {
      const { data } = await ask();
      setConversation((prev) => (prev ? withGroupChange(prev, data) : data));
      queryClient.invalidateQueries({ queryKey: queryKeys.conversations() });
    } catch (err) {
      logger.error('Failed to change the group', err);
      toast.error(apiErrorMessage(err, t, refusal));
    }
  };

  const update = async (data: { name?: string; avatarUrl?: string | null }) => {
    if (!id) return;
    await change(
      () => chatApi.updateGroup(id, data),
      'chat.update_group_error',
    );
  };

  const remove = async (profileId: string) => {
    if (!id) return;
    await change(
      () => chatApi.removeParticipant(id, profileId),
      'chat.update_group_error',
    );
  };

  const makeAdmin = async (profileId: string) => {
    if (!id) return;
    await change(
      () => chatApi.makeAdmin(id, profileId),
      'chat.make_admin_error',
    );
  };

  // With a member named, they become admin and the person leaves, together.
  const leave = async (successorId?: string) => {
    if (!id) return;
    setIsLeaving(true);
    try {
      await (successorId
        ? chatApi.leaveGroup(id, successorId)
        : chatApi.leaveGroup(id));
      queryClient.invalidateQueries({ queryKey: queryKeys.conversations() });
      navigate('/direct/inbox');
    } catch (err) {
      logger.error('Failed to leave group', err);
      toast.error(apiErrorMessage(err, t, 'chat.leave_group_error'));
    } finally {
      setIsLeaving(false);
    }
  };

  return { isLeaving, update, remove, makeAdmin, leave };
}
