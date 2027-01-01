import type {
  ChatConversationCreatedEvent,
  ChatConversationDeletedEvent,
  ChatConversationUpdatedEvent,
  ChatMessageDeletedEvent,
  ChatMessageEditedEvent,
  ChatMessageSentEvent,
} from '@circlesfera/shared';
import { Inject, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import {
  ConnectedSocket,
  MessageBody,
  WebSocketServer,
} from '@nestjs/websockets';
import {
  maskConversationFor,
  maskMessage,
} from '../chat/blocked-participants.js';
import { isMature, withPostBlur } from '../chat/shared-post.js';
import type { ViewerContent } from '../common/content/viewer-content.js';
import { noticesRoom } from './chat-notices.js';
// Imported as values: the validation reads each message's class when the
// server runs, and a type-only import leaves it none, which refuses them all.
import {
  MarkReadDto,
  SendReactionDto,
  TypingEventDto,
} from './dto/socket-events.dto.js';
import { Hears } from './hears.decorator.js';
import {
  connectedSockets,
  RealtimeGateway,
  type RealtimeServer,
  type SocketWithAuth,
} from './realtime-gateway.js';
import { ChatRealtimeService } from './services/chat-realtime.service.js';

// A socket may send a burst of this many chat events, then this many a
// second; the rest are dropped. A person typing and reading sends far fewer.
export const CHAT_EVENT_BURST = 20;
export const CHAT_EVENTS_PER_SECOND = 5;

function blockedOf(
  blocks: Map<string, Set<string>> | null,
  profileId: string,
): Set<string> | null {
  return blocks === null ? null : (blocks.get(profileId) ?? new Set());
}

// The chat in real time: what the apps say of a conversation, and what its
// members are told of it.
@RealtimeGateway()
export class ChatGateway {
  private readonly logger = new Logger(ChatGateway.name);

  @WebSocketServer()
  server!: RealtimeServer;

  constructor(
    @Inject(ChatRealtimeService)
    private readonly chatRealtimeService: ChatRealtimeService,
  ) {}

  // Helper to dynamically grant a user in-memory access to a new conversation room.
  addConversationToSocket(profileId: string, conversationId: string) {
    for (const client of connectedSockets(this.server)) {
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
    for (const client of connectedSockets(this.server)) {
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
          blockedOf(blocks, profileId),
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
              blockedOf(blocks, p.profileId),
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
            blockedOf(blocks, p.profileId),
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
}
