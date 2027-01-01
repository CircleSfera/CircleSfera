import { create } from 'zustand';
import type { Message } from '../types';

/** A message not sent yet: its text and the message it answers. */
export interface UnsentMessage {
  text: string;
  replyTo: Message | null;
}

interface UnsentMessagesState {
  messages: Record<string, UnsentMessage>;
  write: (key: string, message: UnsentMessage) => void;
  forget: (key: string) => void;
}

/**
 * What was being written in each chat, so that it is there on coming back. It
 * is kept in memory only, never on the device: a message is private, and it is
 * gone once the app is closed or loaded again, as it is on signing out or
 * changing Profile. An empty one is not kept.
 */
export const useUnsentMessagesStore = create<UnsentMessagesState>((set) => ({
  messages: {},
  write: (key, message) =>
    set(({ messages }) => {
      const { [key]: _before, ...others } = messages;
      return {
        messages:
          message.text || message.replyTo
            ? { ...others, [key]: message }
            : others,
      };
    }),
  forget: (key) =>
    set(({ messages: { [key]: _gone, ...others } }) => ({ messages: others })),
}));

/** The name of a chat as one Profile sees it: nobody else reads what it wrote. */
export const unsentKey = (profileId: string, conversationId: string) =>
  `${profileId}:${conversationId}`;
