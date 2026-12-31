import type {
  ClientToServerEvents,
  ServerToClientEvents,
} from '@circlesfera/shared';
import type { Socket } from 'socket.io-client';
import type { Conversation, Message, Notification } from '../types';

/**
 * The app's end of the realtime channel: only the events the contract shared
 * with the server has, each with what it carries.
 */
export type AppSocket = Socket<
  ServerToClientEvents<Message, Conversation, Notification>,
  ClientToServerEvents
>;
