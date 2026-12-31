import { useCallback, useRef, useState } from 'react';
import type { Message } from '../../types';

/** The message being changed, with its text as it was. */
export interface EditedMessage {
  id: string;
  text: string;
}

/**
 * What the person is writing: the text in the box, and the message it answers
 * or changes, one or the other.
 */
export function useMessageDraft() {
  const [text, setText] = useState('');
  const [replyTo, setReplyTo] = useState<Message | null>(null);
  const [editing, setEditing] = useState<EditedMessage | null>(null);
  const boxRef = useRef<HTMLTextAreaElement>(null);
  // Whether something new was started by the time a message comes back unsent.
  const startedRef = useRef(false);
  startedRef.current = Boolean(text || replyTo || editing);

  const startReply = useCallback((message: Message) => {
    setReplyTo(message);
    boxRef.current?.focus();
  }, []);

  const startEdit = useCallback((message: Message, current: string) => {
    setEditing({ id: message.id, text: current });
    setReplyTo(null);
    setText(current);
    setTimeout(() => boxRef.current?.focus(), 50);
  }, []);

  const cancelReply = () => setReplyTo(null);

  const cancelEdit = () => {
    setEditing(null);
    setText('');
  };

  /** Empties the box and answers what was in it. */
  const take = () => {
    setText('');
    setReplyTo(null);
    setEditing(null);
    return { text, replyTo, editing };
  };

  /**
   * Puts back what could not be sent, so it is not lost, unless something new
   * was started. A change goes back as a change: sent again, it would otherwise
   * be a new message.
   */
  const giveBack = (taken: ReturnType<typeof take>) => {
    if (startedRef.current) return;
    setText(taken.text);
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
