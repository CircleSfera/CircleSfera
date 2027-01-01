import { useCallback, useRef, useState } from 'react';
import {
  type UnsentMessage,
  useUnsentMessagesStore,
} from '../../stores/unsentMessagesStore';
import type { Message } from '../../types';

/** The message being changed, with its text as it was. */
export interface EditedMessage {
  id: string;
  text: string;
}

const EMPTY: UnsentMessage = { text: '', replyTo: null };

/** What is kept of a chat now, whoever asks: also once its window is closed. */
const keptNow = (chatKey: string): UnsentMessage =>
  useUnsentMessagesStore.getState().messages[chatKey] ?? EMPTY;

/**
 * What the person is writing: the text in the box, and the message it answers
 * or changes, one or the other. A new message is kept under `chatKey` while
 * the app is open; a change is not, and what was being written before it comes
 * back after it.
 */
export function useMessageDraft(chatKey: string) {
  const unsent = useUnsentMessagesStore(
    (state) => state.messages[chatKey] ?? EMPTY,
  );
  const write = useUnsentMessagesStore((state) => state.write);
  const forget = useUnsentMessagesStore((state) => state.forget);
  const [changed, setChanged] = useState('');
  const [editing, setEditing] = useState<EditedMessage | null>(null);
  const boxRef = useRef<HTMLTextAreaElement>(null);
  // Whether a change was started by the time a message comes back unsent.
  const isEditingRef = useRef(false);
  isEditingRef.current = Boolean(editing);

  const text = editing ? changed : unsent.text;
  const replyTo = editing ? null : unsent.replyTo;
  const setText = (value: string) =>
    editing
      ? setChanged(value)
      : write(chatKey, { ...keptNow(chatKey), text: value });

  const startReply = useCallback(
    (message: Message) => {
      write(chatKey, { ...keptNow(chatKey), replyTo: message });
      setEditing(null);
      boxRef.current?.focus();
    },
    [chatKey, write],
  );

  const startEdit = useCallback((message: Message, current: string) => {
    setEditing({ id: message.id, text: current });
    setChanged(current);
    setTimeout(() => boxRef.current?.focus(), 50);
  }, []);

  const cancelReply = () =>
    write(chatKey, { ...keptNow(chatKey), replyTo: null });

  const cancelEdit = () => setEditing(null);

  /** Takes what is in the box and answers it, with what is left there. */
  const take = () => {
    if (editing) setEditing(null);
    else forget(chatKey);
    return { text, replyTo, editing, left: keptNow(chatKey) };
  };

  /**
   * Puts back what could not be sent, so it is not lost, unless something new
   * was started. A change goes back as a change: sent again, it would otherwise
   * be a new message. A new message is there again also for who left the chat.
   */
  const giveBack = (taken: ReturnType<typeof take>) => {
    if (isEditingRef.current || keptNow(chatKey) !== taken.left) return;
    if (taken.editing) {
      setChanged(taken.text);
      setEditing(taken.editing);
    } else {
      write(chatKey, { text: taken.text, replyTo: taken.replyTo });
    }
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
