import type {
  NotificationDispatchedEvent,
  UserSessionTerminateEvent,
} from '@circlesfera/shared';
import { Inject, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { OnEvent } from '@nestjs/event-emitter';
import { Cron } from '@nestjs/schedule';
import {
  type OnGatewayConnection,
  type OnGatewayDisconnect,
  WebSocketServer,
} from '@nestjs/websockets';
import type { Socket } from 'socket.io';
import {
  isOriginAllowed,
  parseAllowedOrigins,
} from '../common/config/origin.config.js';
import { CorrelationContext } from '../common/correlation/correlation.context.js';
import { WebrtcSignalingService } from '../webrtc/webrtc-signaling.service.js';
import { CallsGateway } from './calls.gateway.js';
import { CHAT_NOTICES_FEATURE, noticesRoom } from './chat-notices.js';
import { LiveGateway } from './live.gateway.js';
import {
  connectedSockets,
  RealtimeGateway,
  type RealtimeServer,
  type SocketWithAuth,
} from './realtime-gateway.js';
import { SocketAuthService } from './services/socket-auth.service.js';
import { SocketPresenceService } from './services/socket-presence.service.js';
import { arrive } from './socket-ready.js';

function declaresFeature(client: Socket, feature: string): boolean {
  const features = (
    client.handshake?.auth as Record<string, unknown> | undefined
  )?.features;
  return Array.isArray(features) && features.includes(feature);
}

// The connections of the apps: who is connected, what each is told of who they
// follow, and the end of a session.
@RealtimeGateway()
export class AppGateway implements OnGatewayConnection, OnGatewayDisconnect {
  private readonly logger = new Logger(AppGateway.name);

  @WebSocketServer()
  server!: RealtimeServer;

  constructor(
    @Inject(CallsGateway) private readonly calls: CallsGateway,
    @Inject(LiveGateway) private readonly live: LiveGateway,
    @Inject(SocketAuthService)
    private readonly socketAuthService: SocketAuthService,
    @Inject(SocketPresenceService)
    private readonly socketPresenceService: SocketPresenceService,
    @Inject(WebrtcSignalingService)
    private readonly webrtcSignalingService: WebrtcSignalingService,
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
    for (const client of connectedSockets(this.server)) {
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
                (peer) => this.calls.tellCallEnded(peer),
              );
        if (callPeer) this.calls.tellCallEnded(callPeer);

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
          [...(liveStreamIds ?? [])].map((id) => this.live.countWatching(id)),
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

    for (const client of connectedSockets(this.server)) {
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
