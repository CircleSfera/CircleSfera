import type { ServerToClientEvents } from '@circlesfera/shared';
import { describe, expect, it } from 'vitest';

/** Why the app does nothing with an event the server sends. */
const HEARD = 'heard';
const OLDER_APPS = 'only the apps still installed with one co-host use it';
const CLOSES = 'the connection closes right after, and that is what it hears';

// One line for each event of the contract: a new one does not compile until
// it is here, and is not heard until a screen listens to it.
const EVENTS: Record<keyof ServerToClientEvents, string> = {
  user_status: HEARD,
  notification: HEARD,
  session_terminated: CLOSES,
  receiveMessage: HEARD,
  message_edited: HEARD,
  message_deleted: HEARD,
  message_reaction: HEARD,
  messages_read: HEARD,
  user_typing: HEARD,
  user_stopped_typing: HEARD,
  conversation_updated: HEARD,
  conversationDeleted: HEARD,
  'call:incoming': HEARD,
  'call:accepted': HEARD,
  'call:declined': HEARD,
  'call:ended': HEARD,
  'call:peer_resumed': HEARD,
  'call:signal': HEARD,
  'live:viewer_count_update': HEARD,
  'live:chat_message': HEARD,
  'live:comment_pinned': HEARD,
  'live:comment_unpinned': HEARD,
  'live:comment_deleted': HEARD,
  'live:heart_received': HEARD,
  'live:reaction_received': HEARD,
  'live:question_asked': HEARD,
  'live:question_highlighted': HEARD,
  'live:question_cleared': HEARD,
  'live:guest_invite': HEARD,
  'live:guest_invite_withdrawn': HEARD,
  'live:guest_invites': HEARD,
  'live:guests_changed': HEARD,
  'live:guest_removed': HEARD,
  'live:unavailable': HEARD,
  'live:cohost_invite': OLDER_APPS,
  'live:cohost_joined': OLDER_APPS,
  'live:cohost_left': OLDER_APPS,
  'live:cohost_removed': OLDER_APPS,
};

const sources = import.meta.glob<string>(
  ['../**/*.{ts,tsx}', '!../**/*.test.*'],
  { eager: true, import: 'default', query: '?raw' },
);

describe('the realtime events the server sends', () => {
  const code = Object.values(sources).join('\n');
  const listened = new Set(
    [...code.matchAll(/ocket\??\s*\.on\(\s*'([\w:]+)'/g)].map(([, e]) => e),
  );

  it.each(Object.entries(EVENTS))('%s: %s', (event, how) => {
    expect(listened.has(event)).toBe(how === HEARD);
  });
});
