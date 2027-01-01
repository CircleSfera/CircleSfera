import { create } from 'zustand';

interface UnsentMessagesState {
  texts: Record<string, string>;
  write: (key: string, text: string) => void;
}

/**
 * What was being written in each chat, so that it is there on coming back. It
 * is kept in memory only, never on the device: a message is private, and it is
 * gone once the app is closed or loaded again, as it is on signing out or
 * changing Profile.
 */
export const useUnsentMessagesStore = create<UnsentMessagesState>((set) => ({
  texts: {},
  write: (key, text) =>
    set(({ texts: { [key]: _before, ...others } }) => ({
      texts: text ? { ...others, [key]: text } : others,
    })),
}));

/** The name of a chat as one Profile sees it: nobody else reads what it wrote. */
export const unsentKey = (profileId: string, conversationId: string) =>
  `${profileId}:${conversationId}`;
