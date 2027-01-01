import { useQueryClient } from '@tanstack/react-query';
import { type Dispatch, type SetStateAction, useState } from 'react';
import { toast } from 'react-hot-toast';
import { useTranslation } from 'react-i18next';
import type { ChatGif } from '../../services/gifs.service';
import { chatApi, uploadApi } from '../../services/index';
import type { Message, ProfileWithUser } from '../../types';
import { logger } from '../../utils/logger';
import { queryKeys } from '../../utils/queryKeys';
import { upsertSentMessage, withEdit } from './mergeChatMessages';

const IMAGE_MAX_BYTES = 50 * 1024 * 1024;

export interface VoiceNote {
  voiceUrl: string;
  voiceDuration: number;
  voiceWaveform: number[];
}

type Outgoing = Parameters<typeof chatApi.sendMessage>[0];

/**
 * Sends to a chat. Each message shows at once and is then replaced by the
 * server's; one that cannot be sent goes away and says so. Each answers
 * whether it went through, so whoever wrote it does not lose the text.
 */
export function useMessageSender(
  id: string | undefined,
  viewer: ProfileWithUser | null,
  setMessages: Dispatch<SetStateAction<Message[]>>,
) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [isUploading, setIsUploading] = useState(false);

  /**
   * `shown` is what the message looks like while it is on its way, and
   * `kept` what of it stays over the server's answer.
   */
  const send = async (
    outgoing: Outgoing,
    shown: Partial<Message>,
    kept: Partial<Message> = {},
  ): Promise<boolean> => {
    const tempId =
      Date.now().toString() + Math.random().toString(36).substring(2, 9);
    const now = new Date().toISOString();
    setMessages((prev) => [
      ...prev,
      {
        id: tempId,
        content: outgoing.content,
        conversationId: id ?? '',
        senderId: viewer?.id ?? '',
        createdAt: now,
        updatedAt: now,
        reactions: [],
        ...shown,
        tempId,
      },
    ]);
    try {
      const { data } = await chatApi.sendMessage({
        conversationId: id,
        ...outgoing,
        tempId,
      });
      setMessages((prev) =>
        upsertSentMessage(prev, {
          ...data,
          ...kept,
          tempId,
          content: outgoing.content,
        }),
      );
      queryClient.invalidateQueries({ queryKey: queryKeys.conversations() });
      return true;
    } catch (err) {
      logger.error('Failed to send message', err);
      setMessages((prev) => prev.filter((m) => m.tempId !== tempId));
      toast.error(t('chat.send_error'));
      return false;
    }
  };

  const sendText = (text: string, replyTo: Message | null) =>
    send(
      { content: text, replyToId: replyTo?.id },
      {
        sender: viewer ?? undefined,
        replyToId: replyTo?.id,
        replyTo: replyTo ?? undefined,
      },
      { replyTo: replyTo ?? undefined },
    );

  // A GIF goes on its own, with no text; the server keeps it as GIPHY
  // describes it.
  const sendGif = (gif: ChatGif) =>
    send({ content: '', gifId: gif.id }, { gif });

  const sendVoice = (voice: VoiceNote) =>
    send({ content: t('chat.voice_note'), ...voice }, voice, voice);

  const sendImage = async (file: File) => {
    if (file.size > IMAGE_MAX_BYTES) {
      toast.error(t('chat.file_too_large'));
      return;
    }
    setIsUploading(true);
    try {
      const formData = new FormData();
      formData.append('file', file);
      const { url } = (await uploadApi.upload(formData)).data;
      const image = { url, mediaType: 'image' };
      await send(
        {
          content: JSON.stringify({
            text: t('chat.sent_image'),
            originalName: file.name,
            originalType: file.type,
          }),
          mediaUrl: url,
          mediaType: 'image',
        },
        image,
        image,
      );
    } catch (err) {
      logger.error('Upload failed', err);
      toast.error(t('chat.send_error'));
    } finally {
      setIsUploading(false);
    }
  };

  /** Changes a message already sent. */
  const edit = async (messageId: string, text: string): Promise<boolean> => {
    try {
      // The live event brings the same message; applying the answer keeps
      // the text right when the live connection is down.
      const { data: edited } = await chatApi.editMessage(messageId, text);
      if (edited?.id) {
        setMessages((prev) =>
          prev.map((m) => (m.id === edited.id ? withEdit(m, edited) : m)),
        );
      }
      return true;
    } catch (err) {
      logger.error('Failed to edit message', err);
      toast.error(t('chat.send_error'));
      return false;
    }
  };

  return { isUploading, sendText, sendGif, sendVoice, sendImage, edit };
}
