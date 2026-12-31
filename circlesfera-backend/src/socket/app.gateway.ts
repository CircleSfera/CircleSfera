import * as crypto from 'node:crypto';
import type {
  ChatConversationCreatedEvent,
  ChatConversationDeletedEvent,
  ChatConversationUpdatedEvent,
  ChatMessageDeletedEvent,
  ChatMessageEditedEvent,
  ChatMessageSentEvent,
  ClientToServerEvents,
  LiveChatMessage,
  NotificationDispatchedEvent,
  ServerToClientEvents,
  UserSessionTerminateEvent,
} from '@circlesfera/shared';
import {
  Inject,
  Logger,
  Optional,
  UseFilters,
  UseInterceptors,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { OnEvent } from '@nestjs/event-emitter';
import { Cron } from '@nestjs/schedule';
import {
  ConnectedSocket,
  MessageBody,
  type OnGatewayConnection,
  type OnGatewayDisconnect,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import type { Server, Socket } from 'socket.io';
import {
  maskConversationFor,
  maskMessage,
} from '../chat/blocked-participants.js';
import { isMature, withPostBlur } from '../chat/shared-post.js';

import {
  isOriginAllowed,
  parseAllowedOrigins,
} from '../common/config/origin.config.js';
import { isEliteLiveReaction } from '../common/constants/live-reactions.constants.js';
import type { ViewerContent } from '../common/content/viewer-content.js';
import { CorrelationContext } from '../common/correlation/correlation.context.js';
import {
  type CallAuthorizationResult,
  type CallPeer,
  WebrtcSignalingService,
} from '../webrtc/webrtc-signaling.service.js';
// Imported as values: the validation reads each message's class when the
// server runs, and a type-only import leaves it none, which refuses them all.
import {
  CallAcceptDeclineDto,
  CallHangupDto,
  CallInviteDto,
  CallPassDto,
  CallSignalDto,
  LiveAskQuestionDto,
  LiveChatDto,
  LiveDeleteCommentDto,
  LiveHighlightQuestionDto,
  LivePinCommentDto,
  LiveReactionDto,
  LiveStreamIdDto,
  MarkReadDto,
  SendReactionDto,
  TypingEventDto,
} from './dto/socket-events.dto.js';
import { Hears } from './hears.decorator.js';
import { ChatRealtimeService } from './services/chat-realtime.service.js';
import {
  LiveRealtimeService,
  type LiveWatching,
} from './services/live-realtime.service.js';
import {
  type JwtPayload,
  SocketAuthService,
  type SocketAuthUser,
} from './services/socket-auth.service.js';
import { SocketPresenceService } from './services/socket-presence.service.js';
import { SocketAllowanceInterceptor } from './socket-allowance.interceptor.js';
import { SocketErrorsFilter } from './socket-errors.filter.js';
import { arrive } from './socket-ready.js';

export type { JwtPayload, SocketAuthUser };

// What an app says it understands when it connects (handshake auth
// `features`). An app that has not said "chat-notices" is an older one that
// would draw a notice from the app as an empty message.
export const CHAT_NOTICES_FEATURE = 'chat-notices';

// The room of a Profile's sockets that understand notices from the app.
export const noticesRoom = (profileId: string) => `chat-notices:${profileId}`;

function declaresFeature(client: Socket, feature: string): boolean {
  const features = (
    client.handshake?.auth as Record<string, unknown> | undefined
  )?.features;
  return Array.isArray(features) && features.includes(feature);
}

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

// The count of who is watching a live: until when the next one waits, and
// that one, if anyone asked for it.
interface ViewerCounting {
  over: Promise<void>;
  next: Promise<LiveWatching | null> | null;
}

// With this many watching, someone comes or goes all the time, and each new
// number goes to all of them: it is counted, and told, no more often than
// this.
export const LARGE_LIVE_WATCHING = 100;
export const LARGE_LIVE_COUNT_MS = 1000;

// A socket may send a burst of this many chat events, then this many a
// second; the rest are dropped. A person typing and reading sends far fewer.
export const CHAT_EVENT_BURST = 20;
export const CHAT_EVENTS_PER_SECOND = 5;

/**
 * Whether this connection is in the room of a live: let in by `live:join`,
 * which asks whether the Profile may watch it, and not taken out of it since
 * by the server (a live hidden from them while a guest in a block with them
 * is on air). The room itself is read, as the server takes connections out
 * of it on every instance.
 */
function inLiveRoom(client: SocketWithAuth, streamId: string): boolean {
  return (
    (client.data?.liveStreamIds?.has(streamId) ?? false) &&
    client.rooms.has(`live:${streamId}`)
  );
}

@UseFilters(SocketErrorsFilter)
@UseInterceptors(SocketAllowanceInterceptor)
@WebSocketGateway({
  cors: {
    credentials: true,
  },
  namespace: 'events',
  path: '/socket.io',
  maxHttpBufferSize: 128 * 1024, // 128 KB max packet size
})
export class AppGateway implements OnGatewayConnection, OnGatewayDisconnect {
  @WebSocketServer()
  server!: RealtimeServer;

  private readonly logger = new Logger(AppGateway.name);

  // The call each connection is placing, until it rings or is refused.
  private readonly callsBeingPlaced = new WeakMap<
    Socket,
    { targetId: string }
  >();

  constructor(
    @Inject(SocketAuthService)
    private readonly socketAuthService: SocketAuthService,
    @Inject(SocketPresenceService)
    private readonly socketPresenceService: SocketPresenceService,
    @Inject(ChatRealtimeService)
    private readonly chatRealtimeService: ChatRealtimeService,
    @Inject(WebrtcSignalingService)
    private readonly webrtcSignalingService: WebrtcSignalingService,
    @Inject(LiveRealtimeService)
    private readonly liveRealtimeService: LiveRealtimeService,
    @Optional()
    @Inject(ConfigService)
    private readonly configService?: ConfigService,
  ) {}

  async handleConnection(client: Socket) {
    // Before anything is awaited: its first messages may already be here.
    const ready = arrive(client);
    try {
      const origin = client.handshake?.headers?.origin;
      if (origin && typeof origin === 'string') {
        const corsOrigin = this.configService?.get<string>('CORS_ORIGIN');
        const isProd =
          this.configService?.get<string>('NODE_ENV') === 'production';
        const allowedOrigins = parseAllowedOrigins(corsOrigin, isProd);

        if (!isOriginAllowed(origin, allowedOrigins)) {
          this.logger.warn(
            `Cross-Site WebSocket Hijacking guard: dropped connection from unauthorized origin: ${origin}`,
          );
          client.disconnect(true);
          return;
        }
      }

      const auth = await this.socketAuthService.authenticate(client);
      // Closed meanwhile: nothing would ever say that they are gone.
      if (client.disconnected) return;

      const rawCorrelation =
        client.handshake?.headers?.['x-correlation-id'] ||
        client.handshake?.headers?.['x-request-id'] ||
        (client.handshake?.auth as Record<string, unknown> | undefined)
          ?.correlationId;

      const correlationId =
        typeof rawCorrelation === 'string' && rawCorrelation.trim() !== ''
          ? rawCorrelation.trim()
          : CorrelationContext.generateId();

      (client as SocketWithAuth).data = {
        user: auth.user,
        conversationIds: auth.conversationIds,
        correlationId,
      };
      ready();

      const profileId = auth.user.profileId;

      await CorrelationContext.run(correlationId, async () => {
        await client.join(`user:${profileId}`);
        if (declaresFeature(client, CHAT_NOTICES_FEATURE)) {
          await client.join(noticesRoom(profileId));
        }

        const followRooms =
          await this.socketPresenceService.getFollowPresenceRooms(profileId);
        if (followRooms.length > 0) {
          await client.join(followRooms);
        }

        await client.join(`presence:${profileId}`);

        await this.socketPresenceService.setUserOnline(auth.user.sub);

        this.server.to(`presence:${profileId}`).emit('user_status', {
          profileId,
          isOnline: true,
        });
      });

      this.logger.log(
        `User connected: ${auth.user.sub} (profile ${profileId})`,
      );
    } catch (e: unknown) {
      this.logger.error(
        `Socket connection failed: ${e instanceof Error ? e.message : 'Unknown'}`,
      );
      if (typeof client.disconnect === 'function') {
        client.disconnect();
      }
    } finally {
      ready();
    }
  }

  // Just before the day ends, so that who has been connected all day is known
  // to have been here. Each server writes those connected to it.
  @Cron('55 23 * * *', { timeZone: 'UTC' })
  async writeStillHere(): Promise<void> {
    const userIds = new Set<string>();
    for (const client of this.connectedSockets()) {
      const user = client.data?.user;
      if (user) userIds.add(user.sub);
    }
    if (userIds.size === 0) return;
    try {
      await this.socketPresenceService.setStillHere([...userIds]);
    } catch (error) {
      this.logger.warn(
        `Who is still connected was not written: ${
          error instanceof Error ? error.message : 'Unknown'
        }`,
      );
    }
  }

  async handleDisconnect(client: Socket, reason?: string) {
    try {
      const user = (client as SocketWithAuth).data?.user;
      if (user) {
        // First, as nothing else may keep the other person in a call that is
        // over. One who left on purpose ends it; one whose connection was
        // lost is waited for.
        const callPeer =
          reason === 'client namespace disconnect' ||
          reason === 'server namespace disconnect'
            ? this.webrtcSignalingService?.handleSocketDisconnect(
                user.profileId,
                client.id,
              )
            : this.webrtcSignalingService?.handleSocketLost(
                user.profileId,
                client.id,
                (peer) => this.tellCallEnded(peer),
              );
        if (callPeer) this.tellCallEnded(callPeer);

        const { lastSeenAt } = await this.socketPresenceService.setUserOffline(
          user.sub,
        );

        this.server.to(`presence:${user.profileId}`).emit('user_status', {
          profileId: user.profileId,
          isOnline: false,
          lastSeenAt: lastSeenAt.toISOString(),
        });

        // The lives this socket never sent live:leave for (tab closed,
        // network drop) are counted again without it.
        const liveStreamIds = (client as SocketWithAuth).data?.liveStreamIds;
        await Promise.all(
          [...(liveStreamIds ?? [])].map((id) => this.countWatching(id)),
        );

        this.logger.log(
          `User disconnected: ${user.sub} (profile ${user.profileId})`,
        );
      }
    } catch (error) {
      this.logger.warn(
        `Failed to update online status for disconnecting user: ${
          error instanceof Error ? error.message : 'Unknown'
        }`,
      );
    }
  }

  // Real-time Notifications
  sendNotification(
    profileId: string,
    notification: {
      id: string;
      type: string;
      content: string;
      [key: string]: unknown;
    },
  ) {
    this.server.to(`user:${profileId}`).emit('notification', notification);
  }

  // Connected sockets for this gateway.
  // Nest injects the `/events` Namespace into `@WebSocketServer()`, so
  // `server.sockets` is already a `Map<id, Socket>`. Treating it as the
  // Root `Server` (`server.sockets.sockets`) throws and 500s after a
  // Message has already been persisted.
  private connectedSockets(): Iterable<SocketWithAuth> {
    const sockets = this.server?.sockets as
      | Map<string, SocketWithAuth>
      | { sockets?: Map<string, SocketWithAuth> }
      | undefined;
    if (!sockets) return [];
    if (sockets instanceof Map) return sockets.values();
    return sockets.sockets?.values() ?? [];
  }

  // Helper to dynamically grant a user in-memory access to a new conversation room.
  addConversationToSocket(profileId: string, conversationId: string) {
    for (const client of this.connectedSockets()) {
      if (client.data?.user?.profileId === profileId) {
        if (!client.data.conversationIds) {
          client.data.conversationIds = new Set();
        }
        client.data.conversationIds.add(conversationId);
      }
    }
  }

  // Takes a conversation away from every socket of this Profile on this
  // server: once they left it, were removed or deleted the chat, their open
  // apps stop typing, reading and reacting in it.
  removeConversationFromSocket(profileId: string, conversationId: string) {
    for (const client of this.connectedSockets()) {
      if (client.data?.user?.profileId === profileId) {
        client.data.conversationIds?.delete(conversationId);
      }
    }
  }

  // Whether this socket may send one more chat event now. Each of them asks
  // the database who is in the conversation, so a socket sending too many has
  // the excess dropped, without an answer; it is logged once per socket.
  private withinChatBudget(client: SocketWithAuth): boolean {
    const now = Date.now();
    client.data.chatBudget ??= {
      tokens: CHAT_EVENT_BURST,
      at: now,
      warned: false,
    };
    const budget = client.data.chatBudget;
    budget.tokens = Math.min(
      CHAT_EVENT_BURST,
      budget.tokens + ((now - budget.at) / 1000) * CHAT_EVENTS_PER_SECOND,
    );
    budget.at = now;
    if (budget.tokens >= 1) {
      budget.tokens -= 1;
      return true;
    }
    if (!budget.warned) {
      budget.warned = true;
      this.logger.warn(
        `A socket of profile ${client.data.user.profileId} sends chat events too fast; the excess is dropped`,
      );
    }
    return false;
  }

  // Whether this socket's Profile may tell the recipient something about the
  // conversation: both must be in it now. What the socket remembers only
  // filters; the database decides, because a member may have left from
  // another device or another server since. A socket whose Profile is no
  // longer in it forgets it.
  private async mayTellAbout(
    client: SocketWithAuth,
    conversationId: string,
    recipientId: string,
  ): Promise<boolean> {
    const profileId = client.data?.user?.profileId;
    if (!profileId) return false;
    if (!client.data.conversationIds?.has(conversationId)) return false;
    if (!this.withinChatBudget(client)) return false;
    const members = await this.chatRealtimeService.membersOf(conversationId, [
      profileId,
      recipientId,
    ]);
    if (!members.has(profileId)) {
      client.data.conversationIds.delete(conversationId);
      return false;
    }
    return members.has(recipientId);
  }

  // Chat Actions (Typing, Reactions, etc.)
  @Hears('typing_start')
  async handleTypingStart(
    @MessageBody() payload: TypingEventDto,
    @ConnectedSocket() client: SocketWithAuth,
  ) {
    if (!payload?.conversationId || !payload?.recipientId) return;
    if (
      !(await this.mayTellAbout(
        client,
        payload.conversationId,
        payload.recipientId,
      ))
    ) {
      return;
    }

    this.server.to(`user:${payload.recipientId}`).emit('user_typing', {
      profileId: client.data.user.profileId,
      conversationId: payload.conversationId,
    });
  }

  @Hears('typing_stop')
  async handleTypingStop(
    @MessageBody() payload: TypingEventDto,
    @ConnectedSocket() client: SocketWithAuth,
  ) {
    if (!payload?.conversationId || !payload?.recipientId) return;
    if (
      !(await this.mayTellAbout(
        client,
        payload.conversationId,
        payload.recipientId,
      ))
    ) {
      return;
    }

    this.server.to(`user:${payload.recipientId}`).emit('user_stopped_typing', {
      profileId: client.data.user.profileId,
      conversationId: payload.conversationId,
    });
  }

  @Hears('send_reaction')
  async handleSendReaction(
    @MessageBody()
    payload: SendReactionDto,
    @ConnectedSocket() client: SocketWithAuth,
  ) {
    if (
      !payload?.messageId ||
      !payload?.conversationId ||
      !payload?.reaction ||
      typeof payload.reaction !== 'string' ||
      payload.reaction.length > 32
    ) {
      return;
    }

    const callerProfileId = client.data?.user?.profileId;
    if (!callerProfileId) return;
    if (!this.withinChatBudget(client)) return;

    // The service checks that the caller is in the conversation now; the
    // socket's own list is not asked.
    const result = await this.chatRealtimeService.addReaction(
      payload.messageId,
      payload.conversationId,
      callerProfileId,
      payload.reaction,
    );

    if (!result.success || !result.reactionRecord) return;

    if (!client.data.conversationIds) {
      client.data.conversationIds = new Set();
    }
    client.data.conversationIds.add(payload.conversationId);

    const eventPayload = {
      messageId: payload.messageId,
      profileId: callerProfileId,
      reaction: result.reactionRecord.reaction,
      id: result.reactionRecord.id,
    };

    result.participantProfileIds?.forEach((pId) => {
      this.server.to(`user:${pId}`).emit('message_reaction', eventPayload);
    });
  }

  @Hears('mark_read')
  async handleMarkRead(
    @MessageBody() payload: MarkReadDto,
    @ConnectedSocket() client: SocketWithAuth,
  ) {
    if (!payload?.conversationId || !payload?.recipientId) return;
    if (
      !(await this.mayTellAbout(
        client,
        payload.conversationId,
        payload.recipientId,
      ))
    ) {
      return;
    }
    // A Profile that restricts the other reads its messages unseen.
    if (
      await this.chatRealtimeService.restricts(
        client.data.user.profileId,
        payload.recipientId,
      )
    ) {
      return;
    }

    this.server.to(`user:${payload.recipientId}`).emit('messages_read', {
      conversationId: payload.conversationId,
      profileId: client.data.user.profileId,
      readAt: new Date().toISOString(),
    });
  }

  // WebRTC VOIP Signaling — this gateway is the sole owner of the signaling
  // transport (SDP/ICE relay, room-targeted emits). WebrtcSignalingService
  // (injected above) only decides whether each action is authorized; ICE
  // server config is a separate REST endpoint in WebrtcModule.

  @Hears('call:invite')
  async handleCallInvite(
    @MessageBody()
    payload: CallInviteDto,
    @ConnectedSocket() client: SocketWithAuth,
  ) {
    const callerId = client.data.user?.profileId;
    const targetId = payload?.targetId || payload?.recipientId;
    if (!callerId || !targetId) return;

    const callType = payload?.type || 'audio';

    // Forgotten if they hang up while the call is being allowed, when there
    // is none yet to end.
    const placing = { targetId };
    this.callsBeingPlaced.set(client, placing);
    const callerProfile =
      await this.webrtcSignalingService.getCallerProfile(callerId);
    // With no one to show on the other phone there is no call to place.
    const authResult: CallAuthorizationResult = callerProfile
      ? await this.webrtcSignalingService.authorizeAndInitiateCall(
          callerId,
          targetId,
          callType,
          client.id,
        )
      : { ok: false };
    // Hung up or gone meanwhile: it would ring for no one.
    if (client.disconnected || this.callsBeingPlaced.get(client) !== placing) {
      if (authResult.ok) {
        this.webrtcSignalingService.handleSocketDisconnect(callerId, client.id);
      }
      return;
    }
    this.callsBeingPlaced.delete(client);

    const { session } = authResult;
    if (!authResult.ok || !session || !callerProfile) {
      this.logger.warn(
        `Call invite from ${callerId} to ${targetId} rejected: ${authResult.reason ?? 'no profile to show'}`,
      );
      // The same answer whatever the reason: without one the caller's phone
      // would keep ringing, and the reason would tell them of a block.
      client.emit('call:declined');
      return;
    }

    this.logger.log(
      `Call invite from ${callerId} to ${targetId} (${callType}) [callId: ${session.callId}]`,
    );

    this.server.to(`user:${targetId}`).emit('call:incoming', {
      callId: session.callId,
      caller: callerProfile,
      type: callType,
      signalData: null,
    });
    // What the device that calls comes back with if its connection is lost.
    const { callId, callerPass } = session;
    return { pass: { callId, pass: callerPass } };
  }

  @Hears('call:accept')
  handleCallAccept(
    @MessageBody() payload: CallAcceptDeclineDto,
    @ConnectedSocket() client: SocketWithAuth,
  ) {
    const receiverId = client.data.user?.profileId;
    if (!receiverId || !payload?.callerId) return;

    const auth = this.webrtcSignalingService.authorizeAndAcceptCall(
      receiverId,
      payload.callerId,
      client.id,
      payload.answerId,
    );

    if (!auth.ok || !auth.session) {
      this.logger.warn(
        `Unauthorized call:accept attempt by ${receiverId} for caller ${payload.callerId}`,
      );
      // The caller hung up, or another device answered: this one already
      // shows the call as taken.
      client.emit('call:ended');
      return;
    }

    // Each of the two devices is given its own pass, to take the call up
    // again if its connection is lost.
    const { callId, callerPass, calleePass } = auth.session;
    const answer = { pass: { callId, pass: calleePass } };
    if (auth.known) {
      // Perhaps from a new connection, when the first answer to it was lost.
      this.handleCallResume(answer.pass, client);
      return answer;
    }
    this.logger.log(
      `Call accepted by ${receiverId} (Caller: ${payload.callerId})`,
    );
    this.server.to(auth.session.callerSocketId).emit('call:accepted', {
      receiverId,
      pass: { callId, pass: callerPass },
    });
    // The other devices of whoever answered stop ringing.
    client.to(`user:${receiverId}`).emit('call:ended');
    return answer;
  }

  // A device in an answered call comes back on another connection.
  @Hears('call:resume')
  handleCallResume(
    @MessageBody() payload: CallPassDto,
    @ConnectedSocket() client: SocketWithAuth,
  ) {
    const profileId = client.data.user?.profileId;
    if (!profileId) return { ok: false };

    const { ok, answeredBy } = this.webrtcSignalingService.resumeCall(
      profileId,
      client.id,
      payload,
      // The other device looks for the way to it again.
      ({ peerSocketId }) => {
        if (peerSocketId) {
          this.server.to(peerSocketId).emit('call:peer_resumed');
        }
      },
    );
    // The answer may have gone to the connection that was lost.
    if (answeredBy) {
      client.emit('call:accepted', { receiverId: answeredBy, pass: payload });
    }
    return { ok };
  }

  @Hears('call:decline')
  handleCallDecline(
    @MessageBody() payload: CallAcceptDeclineDto,
    @ConnectedSocket() client: SocketWithAuth,
  ) {
    const receiverId = client.data.user?.profileId;
    if (!receiverId || !payload?.callerId) return;

    const auth = this.webrtcSignalingService.authorizeAndDeclineCall(
      receiverId,
      payload.callerId,
    );

    if (!auth.ok || !auth.session) {
      this.logger.warn(
        `Unauthorized call:decline attempt by ${receiverId} for caller ${payload.callerId}`,
      );
      return;
    }

    this.logger.log(
      `Call declined by ${receiverId} (Caller: ${payload.callerId})`,
    );
    this.server.to(auth.session.callerSocketId).emit('call:declined');
    client.to(`user:${receiverId}`).emit('call:ended');
  }

  @Hears('call:signal')
  handleCallSignal(
    @MessageBody() payload: CallSignalDto,
    @ConnectedSocket() client: SocketWithAuth,
  ) {
    const senderId = client.data.user?.profileId;
    if (!senderId || !payload?.targetId || !payload?.signal) return;

    try {
      const signalStr =
        typeof payload.signal === 'string'
          ? payload.signal
          : JSON.stringify(payload.signal);
      if (signalStr.length > 32768) {
        this.logger.warn(
          `Dropped oversized call:signal payload from ${senderId}`,
        );
        return;
      }
    } catch {
      return;
    }

    const { ok, peerSocketId } = this.webrtcSignalingService.authorizeSignal(
      senderId,
      payload.targetId,
      client.id,
      (payload.signal as { type?: unknown }).type,
      (payload.signal as { restart?: unknown }).restart,
    );

    if (!ok || !peerSocketId) {
      this.logger.warn(
        `Unauthorized call:signal from ${senderId} to ${payload.targetId} dropped`,
      );
      return;
    }

    // Only the device that is in the call, never all of the person's.
    this.server.to(peerSocketId).emit('call:signal', {
      signal: payload.signal,
      fromId: senderId,
    });
  }

  @Hears('call:hangup')
  handleCallHangup(
    @MessageBody() payload: CallHangupDto,
    @ConnectedSocket() client: SocketWithAuth,
  ) {
    const senderId = client.data.user?.profileId;
    if (!senderId || !payload?.targetId) return;

    // Only that call: one to someone else may be on its way by now.
    if (this.callsBeingPlaced.get(client)?.targetId === payload.targetId) {
      this.callsBeingPlaced.delete(client);
    }
    const endResult = this.webrtcSignalingService.authorizeAndEndCall(
      senderId,
      payload.targetId,
      client.id,
      payload,
    );

    if (!endResult.ok || !endResult.peer) {
      this.logger.warn(
        `Unauthorized call:hangup from ${senderId} for target ${payload.targetId}`,
      );
      return;
    }

    this.tellCallEnded(endResult.peer);
  }

  /** On the other side's device in the call, or on all while it rings. */
  private tellCallEnded(peer: CallPeer) {
    this.server
      .to(peer.peerSocketId ?? `user:${peer.peerId}`)
      .emit('call:ended');
  }

  // Live Streams

  @Hears('live:join')
  async handleLiveJoin(
    @MessageBody() payload: LiveStreamIdDto,
    @ConnectedSocket() client: SocketWithAuth,
  ) {
    if (
      !payload?.streamId ||
      typeof payload.streamId !== 'string' ||
      payload.streamId.length > 64
    )
      return;
    const profileId = client.data?.user?.profileId;
    if (!profileId) return;
    // Only someone who may watch the live is let into its room.
    if (
      !(await this.liveRealtimeService.canEnterRoom(
        payload.streamId,
        profileId,
      ))
    ) {
      return;
    }

    // Joining again from a connection already in the room changes nothing;
    // one the server took out of it is let back in.
    if (inLiveRoom(client, payload.streamId)) return;
    await client.join(`live:${payload.streamId}`);
    if (!client.data.liveStreamIds) {
      client.data.liveStreamIds = new Set();
    }
    client.data.liveStreamIds.add(payload.streamId);

    // A block made while the first answer was being read found nobody in the
    // room to take out: it is seen now, and one made after this finds them.
    // With no answer they are not left inside either.
    let keptOut = true;
    try {
      keptOut = await this.liveRealtimeService.isKeptOut(
        payload.streamId,
        profileId,
      );
    } finally {
      // A block that found them in the room took them out, and told them.
      if (keptOut && client.data.liveStreamIds.delete(payload.streamId)) {
        client.emit('live:unavailable', { streamId: payload.streamId });
        await client.leave(`live:${payload.streamId}`);
        // Another's count may have found them there.
        await this.countWatching(payload.streamId);
      }
    }
    if (keptOut) return;

    const counted = await this.countWatching(payload.streamId);
    // The room was not told a number it already has: only this connection,
    // which has none yet.
    if (counted && !counted.changed) {
      client.emit('live:viewer_count_update', {
        streamId: payload.streamId,
        viewerCount: counted.viewerCount,
      });
    }
  }

  @Hears('live:leave')
  async handleLiveLeave(
    @MessageBody() payload: LiveStreamIdDto,
    @ConnectedSocket() client: SocketWithAuth,
  ) {
    if (
      !payload?.streamId ||
      typeof payload.streamId !== 'string' ||
      payload.streamId.length > 64
    )
      return;
    const profileId = client.data?.user?.profileId;
    // Also one the server took out of the room, of which it was not told.
    if (!profileId || !client.data.liveStreamIds?.has(payload.streamId)) {
      return;
    }

    await client.leave(`live:${payload.streamId}`);
    client.data.liveStreamIds?.delete(payload.streamId);

    await this.countWatching(payload.streamId);
  }

  // The count of each live under way, or just made in a large one.
  private readonly counting = new Map<string, ViewerCounting>();

  /**
   * Counts who is watching a live by who is in its room, on every server,
   * and never by adding and taking away one: a person on several devices or
   * reconnecting counts once, and a connection lost without a word leaves
   * nothing behind. One count at a time for each live, and in a large one no
   * more than one in each LARGE_LIVE_COUNT_MS: those who come or go meanwhile
   * share the next one, which sees them all. Everyone in the room, the host
   * too, is told the number once for each count that changed it.
   */
  private countWatching(streamId: string): Promise<LiveWatching | null> {
    const counting = this.counting.get(streamId);
    if (!counting) return this.startCounting(streamId);
    counting.next ??= counting.over.then(() => this.startCounting(streamId));
    return counting.next;
  }

  private startCounting(streamId: string): Promise<LiveWatching | null> {
    const count = this.readWatching(streamId);
    const counting: ViewerCounting = {
      over: count.then((counted) => {
        if ((counted?.viewerCount ?? 0) < LARGE_LIVE_WATCHING) return;
        return new Promise((done) => {
          setTimeout(done, LARGE_LIVE_COUNT_MS).unref();
        });
      }),
      next: null,
    };
    this.counting.set(streamId, counting);
    void counting.over.then(() => {
      if (!counting.next) this.counting.delete(streamId);
    });
    return count;
  }

  // Never throws: with no answer from another server the number stays as it
  // was until the next person comes or goes.
  private async readWatching(streamId: string): Promise<LiveWatching | null> {
    try {
      const sockets = await this.server.in(`live:${streamId}`).fetchSockets();
      const counted = await this.liveRealtimeService.setWatching(
        streamId,
        sockets.flatMap(
          (socket) =>
            (socket.data as SocketWithAuth['data'])?.user?.profileId ?? [],
        ),
      );
      if (counted?.changed) {
        this.server.to(`live:${streamId}`).emit('live:viewer_count_update', {
          streamId,
          viewerCount: counted.viewerCount,
        });
      }
      return counted;
    } catch (error: unknown) {
      this.logger.warn(
        `Could not count who is watching ${streamId}: ${error instanceof Error ? error.message : 'Unknown'}`,
      );
      return null;
    }
  }

  @Hears('live:chat')
  async handleLiveChat(
    @MessageBody() payload: LiveChatDto,
    @ConnectedSocket() client: SocketWithAuth,
  ) {
    if (
      !payload?.streamId ||
      !payload?.message ||
      typeof payload.streamId !== 'string' ||
      typeof payload.message !== 'string'
    ) {
      return;
    }
    // Only from inside the room: whoever may not watch the live may not
    // write to it either.
    if (!inLiveRoom(client, payload.streamId)) return;
    const cleanMessage = payload.message.trim().slice(0, 500);
    if (!cleanMessage) return;

    const profileId = client.data?.user?.profileId;
    if (!profileId) return;
    const profile = await this.liveRealtimeService.getChatAuthor(profileId);
    // Taken out of the room meanwhile: it does not pass.
    if (!profile || !inLiveRoom(client, payload.streamId)) return;

    const comment: LiveChatMessage = {
      id: crypto.randomUUID(),
      profile,
      message: cleanMessage,
      timestamp: new Date().toISOString(),
    };
    this.server
      .to(`live:${payload.streamId}`)
      .emit('live:chat_message', comment);
  }

  /**
   * Takes every connection of a Profile out of a live's room, on every
   * server: they no longer receive its comments and events, nor may send
   * to it, until they are let in again. Each that was in it is told that the
   * live is unavailable, so an app watching it closes it; no other device of
   * theirs is, as to be told of a live they were not in would say more than
   * that. Answers whether any was in it.
   */
  async leaveLiveRoom(profileId: string, streamId: string): Promise<boolean> {
    const room = `live:${streamId}`;
    let wasIn = false;
    let left = false;
    // Those of this server first, without waiting for any other.
    for (const client of this.connectedSockets()) {
      if (client.data?.user?.profileId !== profileId) continue;
      if (inLiveRoom(client, streamId)) {
        client.emit('live:unavailable', { streamId });
        wasIn = true;
      }
      if (!client.data.liveStreamIds?.delete(streamId)) continue;
      await client.leave(room);
      left = true;
    }
    const everywhere = this.server.in(`user:${profileId}`);
    try {
      for (const socket of await everywhere.fetchSockets()) {
        if (!socket.rooms.has(room)) continue;
        socket.emit('live:unavailable', { streamId });
        wasIn = true;
      }
    } catch (error: unknown) {
      this.logger.warn(
        `Could not tell every device that stream ${streamId} is unavailable: ${error instanceof Error ? error.message : 'Unknown'}`,
      );
    }
    everywhere.socketsLeave(room);
    // Not waited for: in a large live it may have to wait for its turn.
    if (left || wasIn) void this.countWatching(streamId);
    return wasIn;
  }

  // Shared policy for live actions of the host or a guest on air — the one
  // authoritative gate-and-log implementation for pin/unpin comment,
  // highlight/clear question. Only from inside the live's room, and still in
  // it once the answer is read. Returns the caller's
  // profileId when authorized, or null (after logging) when not.
  private async requireStreamHostOrOnAirGuest(
    client: SocketWithAuth,
    streamId: string,
    eventName: string,
  ): Promise<string | null> {
    const callerProfileId = client.data?.user?.profileId;
    if (!callerProfileId || !inLiveRoom(client, streamId)) return null;

    const isAuthorized =
      await this.liveRealtimeService.isStreamHostOrOnAirGuest(
        streamId,
        callerProfileId,
      );
    if (!isAuthorized) {
      this.logger.warn(
        `Unauthorized ${eventName} attempt by profile ${callerProfileId} on stream ${streamId}`,
      );
      return null;
    }
    return inLiveRoom(client, streamId) ? callerProfileId : null;
  }

  @Hears('live:pin_comment')
  async handleLivePinComment(
    @MessageBody()
    payload: LivePinCommentDto,
    @ConnectedSocket() client: SocketWithAuth,
  ) {
    if (
      !payload?.streamId ||
      !payload?.commentId ||
      !payload?.message ||
      typeof payload.message !== 'string'
    ) {
      return;
    }
    const callerProfileId = await this.requireStreamHostOrOnAirGuest(
      client,
      payload.streamId,
      'live:pin_comment',
    );
    if (!callerProfileId) return;

    const cleanMessage = payload.message.trim().slice(0, 500);
    const cleanUsername =
      typeof payload.username === 'string'
        ? payload.username.slice(0, 100)
        : '';

    this.server.to(`live:${payload.streamId}`).emit('live:comment_pinned', {
      commentId: payload.commentId,
      message: cleanMessage,
      username: cleanUsername,
      avatar: payload.avatar,
      pinnedAt: new Date().toISOString(),
    });
  }

  @Hears('live:unpin_comment')
  async handleLiveUnpinComment(
    @MessageBody() payload: LiveStreamIdDto,
    @ConnectedSocket() client: SocketWithAuth,
  ) {
    if (!payload?.streamId || typeof payload.streamId !== 'string') return;

    const callerProfileId = await this.requireStreamHostOrOnAirGuest(
      client,
      payload.streamId,
      'live:unpin_comment',
    );
    if (!callerProfileId) return;

    this.server.to(`live:${payload.streamId}`).emit('live:comment_unpinned', {
      streamId: payload.streamId,
    });
  }

  /**
   * The host takes a comment off the screens of everyone in their live. Only
   * the host, and only while it is on air: a guest may pin, not delete. The
   * server keeps neither the comments nor which one is pinned, so each app
   * takes off what it has of that comment, pinned or not.
   */
  @Hears('live:delete_comment')
  async handleLiveDeleteComment(
    @MessageBody() payload: LiveDeleteCommentDto,
    @ConnectedSocket() client: SocketWithAuth,
  ) {
    const callerProfileId = client.data?.user?.profileId;
    if (!callerProfileId || !inLiveRoom(client, payload.streamId)) return;
    if (
      !(await this.liveRealtimeService.isHostOnAir(
        payload.streamId,
        callerProfileId,
      ))
    ) {
      this.logger.warn(
        `Unauthorized live:delete_comment attempt by profile ${callerProfileId} on stream ${payload.streamId}`,
      );
      return;
    }

    this.server
      .to(`live:${payload.streamId}`)
      .emit('live:comment_deleted', { commentId: payload.commentId });
  }

  // The reaction a viewer may send: the one asked for, unless it is one of
  // the plan reactions and the Profile is not on a plan that includes them.
  // The plan is looked up once per connection for a few minutes, not on
  // every tap.
  private async allowedLiveReaction(
    client: SocketWithAuth,
    profileId: string,
    requested: unknown,
    fallback: string,
  ): Promise<string> {
    if (typeof requested !== 'string' || requested.length > 32) {
      return fallback;
    }
    if (!isEliteLiveReaction(requested)) return requested;

    const cached = client.data.elitePlan;
    if (cached && cached.until > Date.now()) {
      return cached.value ? requested : fallback;
    }
    const value = await this.liveRealtimeService.hasElitePlan(profileId);
    client.data.elitePlan = { value, until: Date.now() + 5 * 60_000 };
    return value ? requested : fallback;
  }

  @Hears('live:heart')
  async handleLiveHeart(
    @MessageBody() payload: LiveReactionDto,
    @ConnectedSocket() client: SocketWithAuth,
  ) {
    if (!payload?.streamId || typeof payload.streamId !== 'string') return;
    if (!inLiveRoom(client, payload.streamId)) return;
    const callerProfileId = client.data?.user?.profileId;
    if (!callerProfileId) return;

    const reaction = await this.allowedLiveReaction(
      client,
      callerProfileId,
      payload.reaction,
      '❤️',
    );
    if (!inLiveRoom(client, payload.streamId)) return;
    this.server.to(`live:${payload.streamId}`).emit('live:heart_received', {
      profileId: callerProfileId,
      reaction,
    });
  }

  @Hears('live:send_reaction')
  async handleLiveSendReaction(
    @MessageBody() payload: LiveReactionDto,
    @ConnectedSocket() client: SocketWithAuth,
  ) {
    if (!payload?.streamId || typeof payload.streamId !== 'string') return;
    if (!inLiveRoom(client, payload.streamId)) return;
    const callerProfileId = client.data?.user?.profileId;
    if (!callerProfileId) return;

    const reaction = await this.allowedLiveReaction(
      client,
      callerProfileId,
      payload.reaction,
      '🔥',
    );
    if (!inLiveRoom(client, payload.streamId)) return;
    this.server.to(`live:${payload.streamId}`).emit('live:reaction_received', {
      profileId: callerProfileId,
      reaction,
    });
  }

  // Phase 2: Q&A

  @Hears('live:ask_question')
  async handleLiveAskQuestion(
    @MessageBody()
    payload: LiveAskQuestionDto,
    @ConnectedSocket() client: SocketWithAuth,
  ) {
    if (
      !payload?.streamId ||
      !payload?.question ||
      typeof payload.streamId !== 'string' ||
      typeof payload.question !== 'string'
    ) {
      return;
    }
    if (!inLiveRoom(client, payload.streamId)) return;
    const callerProfileId = client.data?.user?.profileId;
    if (!callerProfileId) return;

    const cleanQuestion = payload.question.trim().slice(0, 500);
    if (!cleanQuestion) return;
    // Shown as whoever asks, as a comment is: never by the name and picture
    // the app sends.
    const author =
      await this.liveRealtimeService.getChatAuthor(callerProfileId);
    if (!author || !inLiveRoom(client, payload.streamId)) return;

    this.server.to(`live:${payload.streamId}`).emit('live:question_asked', {
      id: crypto.randomUUID(),
      question: cleanQuestion,
      username: author.username,
      avatar: author.avatar,
      createdAt: new Date().toISOString(),
    });
  }

  @Hears('live:highlight_question')
  async handleLiveHighlightQuestion(
    @MessageBody()
    payload: LiveHighlightQuestionDto,
    @ConnectedSocket() client: SocketWithAuth,
  ) {
    if (
      !payload?.streamId ||
      !payload?.questionId ||
      !payload?.question ||
      typeof payload.streamId !== 'string' ||
      typeof payload.question !== 'string'
    ) {
      return;
    }
    const callerProfileId = await this.requireStreamHostOrOnAirGuest(
      client,
      payload.streamId,
      'live:highlight_question',
    );
    if (!callerProfileId) return;

    const cleanQuestion = payload.question.trim().slice(0, 500);
    const cleanUsername =
      typeof payload.username === 'string'
        ? payload.username.slice(0, 100)
        : '';

    this.server
      .to(`live:${payload.streamId}`)
      .emit('live:question_highlighted', {
        id: payload.questionId,
        question: cleanQuestion,
        username: cleanUsername,
        avatar: payload.avatar,
      });
  }

  @Hears('live:clear_question')
  async handleLiveClearQuestion(
    @MessageBody() payload: LiveStreamIdDto,
    @ConnectedSocket() client: SocketWithAuth,
  ) {
    if (!payload?.streamId || typeof payload.streamId !== 'string') return;
    const callerProfileId = await this.requireStreamHostOrOnAirGuest(
      client,
      payload.streamId,
      'live:clear_question',
    );
    if (!callerProfileId) return;

    this.server.to(`live:${payload.streamId}`).emit('live:question_cleared');
  }

  // --- EDA Domain Event Listeners ---

  // The chat events of one conversation leave in the order they happened,
  // also when masking one of them has to read the blocks first.
  private readonly chatOrder = new Map<string, Promise<void>>();

  private inOrder(
    conversationId: string | undefined,
    task: () => Promise<void> | void,
  ): Promise<void> {
    const run = async () => {
      try {
        await task();
      } catch (err) {
        this.logger.error(
          `Chat event for ${conversationId ?? 'a conversation'} failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    };
    if (!conversationId) return run();
    const next = (this.chatOrder.get(conversationId) ?? Promise.resolve()).then(
      run,
    );
    this.chatOrder.set(conversationId, next);
    void next.then(() => {
      if (this.chatOrder.get(conversationId) === next) {
        this.chatOrder.delete(conversationId);
      }
    });
    return next;
  }

  // The blocks among the members, as each sees them; null when they cannot
  // be read, and then people are sent as their ids only.
  private async memberBlocks(
    participants: { profileId: string }[] | undefined,
  ): Promise<Map<string, Set<string>> | null> {
    try {
      return await this.chatRealtimeService.blocksAmong(
        participants?.map((p) => p.profileId) ?? [],
      );
    } catch (err) {
      this.logger.warn(
        `Could not read the blocks of a conversation; sending ids only: ${err instanceof Error ? err.message : String(err)}`,
      );
      return null;
    }
  }

  // What each member asked to see of sensitive content, read only for a post
  // rated mature; null when it cannot be read, and then it goes blurred.
  private async memberContent(
    event: ChatMessageSentEvent['payload'],
  ): Promise<((profileId: string) => ViewerContent) | null> {
    if (!isMature(event.payload)) return null;
    try {
      return await this.chatRealtimeService.contentOf(
        event.participants?.map((p) => p.profileId) ?? [],
      );
    } catch (err) {
      this.logger.warn(
        `Could not read who blurs sensitive content; sending the post blurred: ${err instanceof Error ? err.message : String(err)}`,
      );
      return null;
    }
  }

  private static blockedOf(
    blocks: Map<string, Set<string>> | null,
    profileId: string,
  ): Set<string> | null {
    return blocks === null ? null : (blocks.get(profileId) ?? new Set());
  }

  @OnEvent('chat.message.sent', { async: true })
  handleChatMessageSent(event: ChatMessageSentEvent['payload']) {
    return this.inOrder(event.payload?.conversationId, async () => {
      // Each member gets the sender, and the sender a reply quotes, as they
      // see them: unavailable across a block, either way. And a post it
      // shares, blurred for who sees it so.
      const [blocks, contentOf] = await Promise.all([
        this.memberBlocks(event.participants),
        this.memberContent(event),
      ]);
      const asSeenBy = (profileId: string) =>
        maskMessage(
          withPostBlur(event.payload, contentOf?.(profileId), profileId),
          AppGateway.blockedOf(blocks, profileId),
          profileId,
        );
      // A notice from the app (someone became admin) goes only to the apps
      // that understand it; older ones still get the group's update.
      const kind = event.payload.kind;
      if (kind !== undefined && kind !== 'USER') {
        event.participants?.forEach((p) => {
          this.addConversationToSocket(
            p.profileId,
            event.payload.conversationId,
          );
          this.server
            .to(noticesRoom(p.profileId))
            .emit('receiveMessage', asSeenBy(p.profileId));
        });
        return;
      }
      for (const p of event.participants ?? []) {
        this.addConversationToSocket(p.profileId, event.payload.conversationId);
        this.server
          .to(`user:${p.profileId}`)
          .emit('receiveMessage', asSeenBy(p.profileId));
      }
    });
  }

  @OnEvent('chat.message.deleted', { async: true })
  handleChatMessageDeleted(event: ChatMessageDeletedEvent['payload']) {
    return this.inOrder(event.payload?.conversationId, () => {
      event.participants?.forEach((p) => {
        this.server
          .to(`user:${p.profileId}`)
          .emit('message_deleted', event.payload);
      });
    });
  }

  @OnEvent('chat.message.edited', { async: true })
  handleChatMessageEdited(event: ChatMessageEditedEvent['payload']) {
    return this.inOrder(event.payload?.conversationId, async () => {
      // Each member gets the sender as they see them: unavailable across a
      // block, either way.
      const blocks = await this.memberBlocks(event.participants);
      event.participants?.forEach((p) => {
        this.server
          .to(`user:${p.profileId}`)
          .emit(
            'message_edited',
            maskMessage(
              event.payload,
              AppGateway.blockedOf(blocks, p.profileId),
              p.profileId,
            ),
          );
      });
    });
  }

  @OnEvent('chat.conversation.updated', { async: true })
  handleChatConversationUpdated(
    event: ChatConversationUpdatedEvent['payload'],
  ) {
    return this.inOrder(event.payload?.id, async () => {
      // Each member gets the members as they see them: unavailable across a
      // block, either way.
      const blocks = await this.memberBlocks(event.participants);
      event.participants?.forEach((p) => {
        this.server.to(`user:${p.profileId}`).emit(
          'conversation_updated',
          maskConversationFor(
            event.payload as {
              id: string;
              participants?: { profileId: string; profile?: object | null }[];
            },
            AppGateway.blockedOf(blocks, p.profileId),
          ),
        );
      });
      // Those told who are no longer in the group (removed from it) have it
      // taken from their sockets.
      const members = event.payload?.participants;
      if (!Array.isArray(members)) return;
      const stillIn = new Set(
        members
          .filter(
            (m): m is { profileId: string } =>
              typeof m?.profileId === 'string' && !m.deletedAt,
          )
          .map((m) => m.profileId),
      );
      event.participants?.forEach((p) => {
        if (!stillIn.has(p.profileId)) {
          this.removeConversationFromSocket(p.profileId, event.payload.id);
        }
      });
    });
  }

  @OnEvent('chat.conversation.deleted', { async: true })
  handleChatConversationDeleted(
    event: ChatConversationDeletedEvent['payload'],
  ) {
    return this.inOrder(event.payload?.conversationId, () => {
      event.participants?.forEach((p) => {
        this.removeConversationFromSocket(
          p.profileId,
          event.payload.conversationId,
        );
        this.server
          .to(`user:${p.profileId}`)
          .emit('conversationDeleted', event.payload);
      });
    });
  }

  @OnEvent('chat.conversation.created')
  handleChatConversationCreated(
    event: ChatConversationCreatedEvent['payload'],
  ) {
    event.conversation?.participants?.forEach((p) => {
      this.addConversationToSocket(p.profileId, event.conversation.id);
    });
  }

  @OnEvent('notification.dispatched')
  handleNotificationDispatched(event: NotificationDispatchedEvent['payload']) {
    if (event?.recipientId && event?.notification) {
      this.sendNotification(event.recipientId, event.notification);
    }
  }

  @OnEvent('user.session.terminate')
  handleUserSessionTerminate(event: UserSessionTerminateEvent['payload']) {
    const {
      userId,
      profileId,
      reason = 'Account state changed',
      scope = 'account',
    } = event;
    this.logger.log(
      `Terminating realtime sessions for user=${userId} profile=${profileId} (reason: ${reason})`,
    );

    if (profileId) {
      this.server
        ?.to(`user:${profileId}`)
        ?.emit('session_terminated', { reason });
      if (typeof this.server?.in === 'function') {
        const room = this.server.in(`user:${profileId}`);
        if (typeof room?.disconnectSockets === 'function') {
          room.disconnectSockets(true);
        }
      }
    }

    for (const client of this.connectedSockets()) {
      const authData = client.data;
      const sameProfile =
        !!profileId && authData?.user?.profileId === profileId;
      const sameAccount = scope === 'account' && authData?.user?.sub === userId;
      if (sameProfile || sameAccount) {
        client.emit('session_terminated', { reason });
        client.disconnect(true);
      }
    }
  }
}
