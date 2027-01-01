import { useCallback, useRef, useState } from 'react';
import { useUnsentMessagesStore } from '../../stores/unsentMessagesStore';
import type { Message } from '../../types';

/** The message being changed, with its text as it was. */
export interface EditedMessage {
  id: string;
  text: string;
}

/**
 * What the person is writing: the text in the box, and the message it answers
 * or changes, one or the other. A new message is kept under `chatKey` while
 * the app is open; a change is not, and what was being written before it comes
 * back after it.
 */
export function useMessageDraft(chatKey: string) {
  const unsent = useUnsentMessagesStore((state) => state.texts[chatKey] ?? '');
  const write = useUnsentMessagesStore((state) => state.write);
  const [changed, setChanged] = useState('');
  const [replyTo, setReplyTo] = useState<Message | null>(null);
  const [editing, setEditing] = useState<EditedMessage | null>(null);
  const boxRef = useRef<HTMLTextAreaElement>(null);
  // Whether an answer or a change was started by the time a message comes back
  // unsent.
  const startedRef = useRef(false);
  startedRef.current = Boolean(replyTo || editing);

  const text = editing ? changed : unsent;
  const setText = (value: string) =>
    editing ? setChanged(value) : write(chatKey, value);

  const startReply = useCallback((message: Message) => {
    setReplyTo(message);
    setEditing(null);
    boxRef.current?.focus();
  }, []);

  const startEdit = useCallback((message: Message, current: string) => {
    setEditing({ id: message.id, text: current });
    setReplyTo(null);
    setChanged(current);
    setTimeout(() => boxRef.current?.focus(), 50);
  }, []);

  const cancelReply = () => setReplyTo(null);

  const cancelEdit = () => setEditing(null);

  /** Takes what is in the box and answers it, with what is left there. */
  const take = () => {
    if (!editing) write(chatKey, '');
    setReplyTo(null);
    setEditing(null);
    return { text, replyTo, editing, left: editing ? unsent : '' };
  };

  /**
   * Puts back what could not be sent, so it is not lost, unless something new
   * was started. A change goes back as a change: sent again, it would otherwise
   * be a new message. A new message is there again also for who left the chat.
   */
  const giveBack = (taken: ReturnType<typeof take>) => {
    const now = useUnsentMessagesStore.getState().texts[chatKey] ?? '';
    if (startedRef.current || now !== taken.left) return;
    if (taken.editing) setChanged(taken.text);
    else write(chatKey, taken.text);
    setReplyTo(taken.replyTo);
    setEditing(taken.editing);
  };

  return {
    text,
    setText,
    replyTo,
    editing,
    boxRef,
    startReply,
    startEdit,
    cancelReply,
    cancelEdit,
    take,
    giveBack,
  };
}

export type MessageDraft = ReturnType<typeof useMessageDraft>;
