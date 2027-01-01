import type {
  ClientToServerEvents,
  ServerToClientEvents,
} from '@circlesfera/shared';
import { applyDecorators, UseFilters, UseInterceptors } from '@nestjs/common';
import { WebSocketGateway } from '@nestjs/websockets';
import type { Server, Socket } from 'socket.io';
import type { SocketAuthUser } from './services/socket-auth.service.js';
import { SocketAllowanceInterceptor } from './socket-allowance.interceptor.js';
import { SocketErrorsFilter } from './socket-errors.filter.js';

/** The server's end of the realtime channel, with the events it may send. */
export type RealtimeServer = Server<ClientToServerEvents, ServerToClientEvents>;

export interface SocketWithAuth
  extends Socket<ClientToServerEvents, ServerToClientEvents> {
  data: {
    user: SocketAuthUser;
    conversationIds?: Set<string>;
    correlationId?: string;
    // Whether this Profile is on a plan with the plan reactions, remembered
    // for a few minutes so a tap on a reaction does not query the database.
    elitePlan?: { value: boolean; until: number };
    // Live streams this socket has joined via live:join, tracked separately
    // from Socket.IO's own room membership because rooms are already left
    // by the time the 'disconnect' event fires, so handleDisconnect can't
    // read client.rooms to know which lives have to be counted again.
    liveStreamIds?: Set<string>;
    // What is left of this socket's allowance of chat events (typing, read
    // receipts, reactions), each of which reads the database.
    chatBudget?: { tokens: number; at: number; warned: boolean };
  };
}

/**
 * A part of the realtime channel. Every part is on the one channel of the apps,
 * with the same connections, and its messages go through the same allowance of
 * the account and the same filter of errors.
 */
export const RealtimeGateway = (): ClassDecorator =>
  applyDecorators(
    UseFilters(SocketErrorsFilter),
    UseInterceptors(SocketAllowanceInterceptor),
    WebSocketGateway({
      cors: {
        credentials: true,
      },
      namespace: 'events',
      path: '/socket.io',
      maxHttpBufferSize: 128 * 1024, // 128 KB max packet size
    }),
  );

// The connections of this server.
// Nest injects the `/events` Namespace into `@WebSocketServer()`, so
// `server.sockets` is already a `Map<id, Socket>`. Treating it as the
// Root `Server` (`server.sockets.sockets`) throws and 500s after a
// Message has already been persisted.
export function connectedSockets(
  server: RealtimeServer | undefined,
): Iterable<SocketWithAuth> {
  const sockets = server?.sockets as
    | Map<string, SocketWithAuth>
    | { sockets?: Map<string, SocketWithAuth> }
    | undefined;
  if (!sockets) return [];
  if (sockets instanceof Map) return sockets.values();
  return sockets.sockets?.values() ?? [];
}
