import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useState } from 'react';
import { toast } from 'react-hot-toast';
import { useTranslation } from 'react-i18next';
import { useNavigate, useParams } from 'react-router-dom';
import { chatApi } from '../../services/index';
import { useAuthStore } from '../../stores/authStore';
import {
  unsentKey,
  useUnsentMessagesStore,
} from '../../stores/unsentMessagesStore';
import type { Message, Participant } from '../../types';
import { logger } from '../../utils/logger';
import { queryKeys } from '../../utils/queryKeys';
import ConfirmModal from '../modals/ConfirmModal';
import ChatDetailsModal from './ChatDetailsModal';
import ChatHeader from './ChatHeader';
import type { ChatPreferenceValues } from './ChatPreferences';
import ChooseAdminSheet from './ChooseAdminSheet';
import { chatHeading } from './chatHeading';
import ForwardMessageSheet from './ForwardMessageSheet';
import GroupDetailsModal from './GroupDetailsModal';
import { adminCandidates, needsSuccessor } from './groupAdmins';
import MessageComposer from './MessageComposer';
import MessageList from './MessageList';
import MessageRequest from './MessageRequest';
import { isUnavailable } from './unavailable';
import { useGroupChanges } from './useGroupChanges';
import { useMessageDraft } from './useMessageDraft';
import { useMessageSender } from './useMessageSender';
import { useOpenChat } from './useOpenChat';

/** What is open over the chat, one at a time. */
type Panel = 'details' | 'delete' | 'choose-admin' | null;

/**
 * The chat of the address. Each has its own window: what is being written,
 * answered or changed in one, and what is on its way from it, never reaches
 * the next one opened. The text is there again on coming back.
 */
export default function ChatWindow() {
  const { id } = useParams();
  return <OpenChat key={id} id={id} />;
}

/** A chat: its header, its messages and where to write, with what they open. */
function OpenChat({ id }: { id: string | undefined }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const profile = useAuthStore((state) => state.profile);
  const viewerId = profile?.id || '';
  const chat = useOpenChat(id, viewerId);
  const { conversation, setConversation } = chat;
  const sender = useMessageSender(id, profile, chat.setMessages);
  const group = useGroupChanges(id, setConversation);
  const chatKey = unsentKey(viewerId, id ?? '');
  const draft = useMessageDraft(chatKey);
  const [panel, setPanel] = useState<Panel>(null);
  const [forwarding, setForwarding] = useState<Message | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const closePanel = () => setPanel(null);

  const heading = chatHeading(conversation, profile, t);
  // The only admin of a group first chooses who is admin after them.
  const mustChooseAdmin =
    !!conversation && needsSuccessor(conversation, viewerId);
  // A block either way with anyone of the conversation: the server refuses
  // to send, so nobody is offered to write in it.
  const cannotWrite = !!conversation?.participants.some(
    (p: Participant) => p.profileId !== viewerId && isUnavailable(p.profile),
  );

  // The viewer's own mute or pin changed: the chat keeps the server's answer.
  const updateOwnPreferences = useCallback(
    (values: ChatPreferenceValues) =>
      setConversation((prev) => (prev ? { ...prev, ...values } : prev)),
    [setConversation],
  );

  const showAccepted = () =>
    setConversation(
      (prev) =>
        prev && {
          ...prev,
          participants: prev.participants.map((p) =>
            p.profileId === viewerId ? { ...p, hasAccepted: true } : p,
          ),
        },
    );

  // Deleting asks first: it cannot be undone.
  const deleteConversation = async () => {
    if (!id) return;
    setIsDeleting(true);
    try {
      await chatApi.deleteConversation(id, 'me');
      useUnsentMessagesStore.getState().write(chatKey, '');
      queryClient.invalidateQueries({ queryKey: queryKeys.conversations() });
      navigate('/direct/inbox');
    } catch (error) {
      logger.error('Failed to delete conversation', error);
      toast.error(t('chat.delete_chat_error'));
    } finally {
      setIsDeleting(false);
      closePanel();
    }
  };

  const insteadOfBox = () => {
    if (cannotWrite) {
      return (
        <p
          role="status"
          className="p-4 glass-panel border border-white/10 rounded-2xl text-center text-sm text-white/80"
        >
          {t('chat.cannot_write_blocked')}
        </p>
      );
    }
    if (id && chat.isPendingRequest) {
      return <MessageRequest conversationId={id} onAccepted={showAccepted} />;
    }
    return null;
  };

  return (
    <div className="flex flex-col h-full min-h-0 flex-1 bg-surface-elevated relative overflow-hidden">
      <ChatHeader
        conversation={conversation}
        heading={heading}
        onOpenDetails={() => setPanel('details')}
        onDelete={() => setPanel(mustChooseAdmin ? 'choose-admin' : 'delete')}
      />

      <MessageList
        messages={chat.messages}
        conversation={conversation}
        viewerId={viewerId}
        isLoading={chat.isLoading}
        isLoadingOlder={chat.isLoadingOlder}
        isUploading={sender.isUploading}
        prependedRef={chat.prependedRef}
        onReachTop={() => void chat.loadOlder()}
        onReply={draft.startReply}
        onReact={chat.react}
        onEdit={draft.startEdit}
        onDelete={chat.deleteMessage}
        onForward={setForwarding}
      />

      <MessageComposer
        conversationId={id ?? ''}
        otherProfileId={heading.otherProfileId}
        draft={draft}
        sender={sender}
        instead={insteadOfBox()}
      />

      {forwarding?.id && (
        <ForwardMessageSheet
          messageId={forwarding.id}
          currentProfileId={viewerId}
          fromConversationId={conversation?.id}
          onClose={() => setForwarding(null)}
        />
      )}

      {panel === 'details' && conversation && !heading.isGroup && (
        <ChatDetailsModal
          isOpen
          onClose={closePanel}
          person={heading}
          isEncrypted={Boolean(heading.otherProfileId)}
          onViewProfile={
            heading.unavailable
              ? undefined
              : () => {
                  closePanel();
                  if (heading.username) navigate(`/${heading.username}`);
                }
          }
          onDeleteForMe={() => setPanel('delete')}
          preferences={{
            conversationId: conversation.id,
            mutedUntil: conversation.mutedUntil,
            pinnedAt: conversation.pinnedAt,
            canPin: !chat.isPendingRequest,
            onChange: updateOwnPreferences,
          }}
        />
      )}
      {panel === 'details' && conversation && heading.isGroup && (
        <GroupDetailsModal
          isOpen
          conversation={conversation}
          onClose={closePanel}
          onUpdate={group.update}
          onRemoveParticipant={group.remove}
          onMakeAdmin={group.makeAdmin}
          onLeaveGroup={() =>
            mustChooseAdmin ? setPanel('choose-admin') : void group.leave()
          }
          onPreferencesChange={updateOwnPreferences}
        />
      )}
      <ConfirmModal
        isOpen={panel === 'delete'}
        onClose={closePanel}
        onConfirm={deleteConversation}
        title={t(
          heading.isGroup
            ? 'chat.group_details.leave_group'
            : 'chat.delete_confirm.me_title',
        )}
        message={t(
          heading.isGroup
            ? 'chat.group_details.leave_confirm'
            : 'chat.delete_confirm.me_message',
        )}
        confirmText={t(
          heading.isGroup
            ? 'chat.group_details.leave_group'
            : 'chat.delete_for_me',
        )}
        cancelText={t('chat.cancel')}
        isLoading={isDeleting}
      />
      {conversation?.isGroup && (
        <ChooseAdminSheet
          isOpen={panel === 'choose-admin'}
          onClose={closePanel}
          candidates={adminCandidates(conversation, viewerId)}
          onLeave={(successorId) => void group.leave(successorId)}
          isLoading={group.isLeaving}
        />
      )}
    </div>
  );
}
