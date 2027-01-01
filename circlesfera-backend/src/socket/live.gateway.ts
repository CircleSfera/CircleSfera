import * as crypto from 'node:crypto';
import type { LiveChatMessage } from '@circlesfera/shared';
import { Inject, Logger } from '@nestjs/common';
import {
  ConnectedSocket,
  MessageBody,
  WebSocketServer,
} from '@nestjs/websockets';
import { isEliteLiveReaction } from '../common/constants/live-reactions.constants.js';
// Imported as values: the validation reads each message's class when the
// server runs, and a type-only import leaves it none, which refuses them all.
import {
  LiveAskQuestionDto,
  LiveChatDto,
  LiveDeleteCommentDto,
  LiveHighlightQuestionDto,
  LivePinCommentDto,
  LiveReactionDto,
  LiveStreamIdDto,
} from './dto/socket-events.dto.js';
import { Hears } from './hears.decorator.js';
import { inLiveRoom } from './live-room.js';
import {
  connectedSockets,
  RealtimeGateway,
  type RealtimeServer,
  type SocketWithAuth,
} from './realtime-gateway.js';
import {
  LiveRealtimeService,
  type LiveWatching,
} from './services/live-realtime.service.js';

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

// The lives in real time: who is in the room of one, how many are watching it and
// what is said in it.
@RealtimeGateway()
export class LiveGateway {
  private readonly logger = new Logger(LiveGateway.name);

  @WebSocketServer()
  server!: RealtimeServer;

  constructor(
    @Inject(LiveRealtimeService)
    private readonly liveRealtimeService: LiveRealtimeService,
  ) {}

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
  countWatching(streamId: string): Promise<LiveWatching | null> {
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
    for (const client of connectedSockets(this.server)) {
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
}
