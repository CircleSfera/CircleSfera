// Despite the name, this service does not relay signaling messages — it
// holds call state and authorization only. The actual signal transport
// (SDP/ICE relay, room-targeted emits) is owned by CallsGateway
// (src/socket/calls.gateway.ts).
import * as crypto from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';

export type CallState = 'RINGING' | 'ACTIVE';

// How long an answered call waits for a device whose connection was lost, as
// when a phone goes from wifi to mobile data.
export const CALL_GRACE_MS = 30_000;

// A caller makes a new offer to find the other person again after a loss.
// Apart, and not without end: each makes the other app work.
const OFFER_EVERY_MS = 2_000;
const MAX_OFFERS = 100;

/**
 * What a device in an answered call keeps to take it up again from another
 * connection. Given to that device alone: the other devices of the same
 * person have none, and cannot enter the call.
 */
export interface CallPass {
  callId: string;
  pass: string;
}

export interface CallSession {
  callId: string;
  callerId: string;
  calleeId: string;
  type: 'audio' | 'video';
  state: CallState;
  createdAt: number;
  expiresAt: number;
  // The connection that placed the call, and the one that answered it: a
  // person may be connected from several devices, and only one is in the call.
  callerSocketId: string;
  calleeSocketId: string | null;
  // What the device that answered calls its answer.
  answerId?: string;
  callerPass: string;
  calleePass: string;
  // The offers the caller made, when the last one, and whether it waits for
  // its answer.
  offers: number;
  lastOfferAt: number;
  awaitsAnswer: boolean;
  // Which offer that is, as its caller numbers them.
  awaited: unknown;
  // When the other side is told, or was last told, that each Profile is back.
  toldAt: Map<string, number>;
  // The Profiles whose connection was lost, and until when each is waited for.
  lost: Map<string, NodeJS.Timeout>;
}

/**
 * Who is on the other side of a call, and their device in it: none while it
 * still rings on all of them.
 */
export interface CallPeer {
  peerId: string;
  peerSocketId: string | null;
}

export interface CallAuthorizationResult {
  ok: boolean;
  reason?:
    | 'SELF_CALL'
    | 'BLOCKED'
    | 'NO_CONVERSATION'
    | 'BUSY'
    | 'INVALID_PARTICIPANTS';
  session?: CallSession;
}

@Injectable()
export class WebrtcSignalingService {
  private readonly logger = new Logger(WebrtcSignalingService.name);

  // In-memory call sessions keyed by callId
  private readonly sessions = new Map<string, CallSession>();

  // ProfileId -> callId mapping (a profile can only participate in at most one active call)
  private readonly userCalls = new Map<string, string>();

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Authorizes and initiates a new call from caller to callee.
   * Validates:
   * 1. Participants are valid and not identical.
   * 2. Neither participant is blocked by the other.
   * 3. An active 1-on-1 conversation exists between them.
   * 4. Neither participant is currently busy in an existing call.
   */
  async authorizeAndInitiateCall(
    callerId: string,
    calleeId: string,
    type: 'audio' | 'video',
    callerSocketId: string,
  ): Promise<CallAuthorizationResult> {
    this.pruneExpiredSessions();

    if (!callerId || !calleeId || callerId === calleeId) {
      this.logger.warn(
        `Call rejected: invalid participants (${callerId} -> ${calleeId})`,
      );
      return { ok: false, reason: 'SELF_CALL' };
    }

    // Check if either participant is already in a call (ringing or active)
    if (this.userCalls.has(callerId) || this.userCalls.has(calleeId)) {
      this.logger.warn(
        `Call rejected: participant busy (caller: ${this.userCalls.has(callerId)}, callee: ${this.userCalls.has(calleeId)})`,
      );
      return { ok: false, reason: 'BUSY' };
    }

    // Relationship check: Check block status between caller and callee
    const block = await this.prisma.block.findFirst({
      where: {
        OR: [
          { blockerId: callerId, blockedId: calleeId },
          { blockerId: calleeId, blockedId: callerId },
        ],
      },
      select: { id: true },
    });

    if (block) {
      this.logger.warn(
        `Call blocked: block relationship exists between ${callerId} and ${calleeId}`,
      );
      return { ok: false, reason: 'BLOCKED' };
    }

    // Relationship check: a 1-on-1 conversation both are in and the callee
    // took. A message request is not enough to ring someone.
    const conversation = await this.prisma.conversation.findFirst({
      where: {
        isGroup: false,
        AND: [
          { participants: { some: { profileId: callerId, deletedAt: null } } },
          {
            participants: {
              some: { profileId: calleeId, deletedAt: null, hasAccepted: true },
            },
          },
        ],
      },
      select: { id: true },
    });

    if (!conversation) {
      this.logger.warn(
        `Call blocked: No active 1-on-1 conversation between ${callerId} and ${calleeId}`,
      );
      return { ok: false, reason: 'NO_CONVERSATION' };
    }

    // Another call may have started while the database answered.
    if (this.userCalls.has(callerId) || this.userCalls.has(calleeId)) {
      return { ok: false, reason: 'BUSY' };
    }

    // Authorization passed: Register ringing call session
    const callId = crypto.randomUUID();
    const now = Date.now();
    const session: CallSession = {
      callId,
      callerId,
      calleeId,
      type,
      state: 'RINGING',
      createdAt: now,
      expiresAt: now + 60 * 1000, // 60-second ringing timeout
      callerSocketId,
      calleeSocketId: null,
      callerPass: crypto.randomUUID(),
      calleePass: crypto.randomUUID(),
      offers: 0,
      lastOfferAt: 0,
      awaitsAnswer: false,
      awaited: undefined,
      toldAt: new Map(),
      lost: new Map(),
    };

    this.sessions.set(callId, session);
    this.userCalls.set(callerId, callId);
    this.userCalls.set(calleeId, callId);

    return { ok: true, session };
  }

  /**
   * Authorizes call acceptance by the callee, from one of their devices. The
   * call is from then on between that device and the one that placed it.
   * State check: Must have an active RINGING call session where caller matches payload.
   * A device that says so again is `known`: nobody is to be told twice.
   */
  authorizeAndAcceptCall(
    receiverId: string,
    callerId: string,
    receiverSocketId: string,
    answerId?: string,
  ): { ok: boolean; session?: CallSession; known?: boolean } {
    const current = this.getSessionForUser(receiverId);
    if (
      current?.state === 'ACTIVE' &&
      current.callerId === callerId &&
      (current.calleeSocketId === receiverSocketId ||
        (!!answerId && current.answerId === answerId))
    ) {
      return { ok: true, session: current, known: true };
    }
    const session = this.ringing(receiverId, callerId);
    if (!session) {
      this.logger.warn(
        `Call accept rejected: receiver ${receiverId} has no call ringing from ${callerId}`,
      );
      return { ok: false };
    }

    // Transition to ACTIVE
    session.state = 'ACTIVE';
    session.calleeSocketId = receiverSocketId;
    session.answerId = answerId;
    session.expiresAt = Date.now() + 4 * 60 * 60 * 1000; // 4-hour max active duration

    return { ok: true, session };
  }

  /**
   * Authorizes call decline by the callee, from any of their devices.
   * State check: Must have an active RINGING call session where caller matches payload.
   */
  authorizeAndDeclineCall(
    receiverId: string,
    callerId: string,
  ): { ok: boolean; session?: CallSession } {
    const session = this.ringing(receiverId, callerId);
    if (!session) return { ok: false };

    this.deleteSession(session.callId);
    return { ok: true, session };
  }

  /**
   * Authorizes WebRTC signaling (offers, answers, ICE candidates), and says
   * which connection it goes to. Only between the two devices in a call that
   * was answered: a signal makes the app that receives it open its microphone
   * and camera, so none may arrive before the person has said yes, nor on a
   * device they did not answer on. Only the caller makes offers, one again
   * after each loss of connection, and the other answers each once.
   */
  authorizeSignal(
    senderId: string,
    targetId: string,
    senderSocketId: string,
    kind: unknown,
    restart?: unknown,
  ): { ok: boolean; peerSocketId?: string } {
    const call = this.callOf(senderId, senderSocketId);
    if (
      !call?.peerSocketId ||
      call.peerId !== targetId ||
      call.session.state !== 'ACTIVE'
    ) {
      this.logger.warn(
        `Call signal rejected: ${senderId} is not in an answered call with ${targetId} on this device`,
      );
      return { ok: false };
    }
    if (!this.mayPass(call.session, senderId, kind, restart)) {
      this.logger.warn(
        `Call signal rejected: not one ${senderId} may send now`,
      );
      return { ok: false };
    }
    return { ok: true, peerSocketId: call.peerSocketId };
  }

  /**
   * Authorizes hanging up an active/ringing call, from a device that is in
   * it, or that shows its pass: one that hung up without a connection says so
   * when it has another. Terminates the session and returns whom to notify.
   */
  authorizeAndEndCall(
    senderId: string,
    targetId: string,
    senderSocketId: string,
    held?: Partial<CallPass>,
  ): { ok: boolean; peer?: CallPeer } {
    const call =
      this.callOf(senderId, senderSocketId) ?? this.callHeld(senderId, held);
    if (call?.peerId !== targetId) return { ok: false };

    this.deleteSession(call.session.callId);
    return { ok: true, peer: call };
  }

  /**
   * A connection was lost without the person leaving. A call that was
   * answered waits a while for the device to take it up again, and only then
   * is over, when `onOver` is given whom to notify. One that still rings is
   * over at once, and whom to notify is returned.
   */
  handleSocketLost(
    profileId: string,
    socketId: string,
    onOver: (peer: CallPeer) => void,
  ): CallPeer | null {
    const call = this.callOf(profileId, socketId);
    if (call?.session.state !== 'ACTIVE') {
      return this.handleSocketDisconnect(profileId, socketId);
    }
    const { session } = call;
    clearTimeout(session.lost.get(profileId));
    const waiting = setTimeout(() => {
      this.deleteSession(session.callId);
      onOver(this.peerOf(session, profileId));
    }, CALL_GRACE_MS);
    waiting.unref();
    session.lost.set(profileId, waiting);
    return null;
  }

  /**
   * Takes a call up again from another connection of the same device, which
   * shows the pass it was given. When it was on another connection until now,
   * `onBack` is given whom to tell, once in a while at most, as each time
   * makes the other app work. Returns `answeredBy` when they answered while this
   * device, which placed the call, has made no offer yet: it may not know.
   */
  resumeCall(
    profileId: string,
    socketId: string,
    held: Partial<CallPass> | undefined,
    onBack: (peer: CallPeer) => void,
  ): { ok: boolean; answeredBy?: string } {
    const call = this.callHeld(profileId, held);
    if (!call) return { ok: false };

    const { session } = call;
    clearTimeout(session.lost.get(profileId));
    session.lost.delete(profileId);
    const side =
      session.callerId === profileId ? 'callerSocketId' : 'calleeSocketId';
    if (session[side] === socketId) return { ok: true };
    session[side] = socketId;
    if (session.state !== 'ACTIVE') return { ok: true };
    if (side === 'callerSocketId' && session.offers === 0) {
      return { ok: true, answeredBy: session.calleeId };
    }
    const now = Date.now();
    const at = Math.max(
      now,
      (session.toldAt.get(profileId) ?? 0) + OFFER_EVERY_MS,
    );
    if (at === now) {
      session.toldAt.set(profileId, now);
      onBack(this.peerOf(session, profileId));
    } else if ((session.toldAt.get(profileId) ?? 0) <= now) {
      // Too soon after the last one: told later, and only once.
      session.toldAt.set(profileId, at);
      setTimeout(() => {
        if (this.sessions.has(session.callId)) {
          onBack(this.peerOf(session, profileId));
        }
      }, at - now).unref();
    }
    return { ok: true };
  }

  /**
   * Ends the call a connection was in, when it closes, and returns whom to
   * notify. Another device of the same person closing changes nothing.
   */
  handleSocketDisconnect(profileId: string, socketId: string): CallPeer | null {
    const call = this.callOf(profileId, socketId);
    if (!call) return null;

    this.deleteSession(call.session.callId);
    return call;
  }

  /**
   * Retrieves current call session for a user (for tests or diagnostics).
   */
  getSessionForUser(profileId: string): CallSession | undefined {
    this.pruneExpiredSessions();
    const callId = this.userCalls.get(profileId);
    if (!callId) return undefined;
    return this.sessions.get(callId);
  }

  private mayPass(
    session: CallSession,
    senderId: string,
    kind: unknown,
    restart: unknown,
  ): boolean {
    // Ways to reach the other side, and whether what is seen is a screen.
    if (kind === 'candidate' || kind === 'screen') return true;
    if (senderId === session.callerId) {
      const now = Date.now();
      if (
        kind !== 'offer' ||
        session.offers >= MAX_OFFERS ||
        now - session.lastOfferAt < OFFER_EVERY_MS
      ) {
        return false;
      }
      session.offers += 1;
      session.lastOfferAt = now;
      session.awaitsAnswer = true;
      session.awaited = restart;
      return true;
    }
    // One to an offer that another has replaced does not take its place.
    if (
      kind !== 'answer' ||
      !session.awaitsAnswer ||
      session.awaited !== restart
    ) {
      return false;
    }
    session.awaitsAnswer = false;
    return true;
  }

  private peerOf(session: CallSession, profileId: string): CallPeer {
    return session.callerId === profileId
      ? { peerId: session.calleeId, peerSocketId: session.calleeSocketId }
      : { peerId: session.callerId, peerSocketId: session.callerSocketId };
  }

  /** The call a pass is for, when it is the one of this Profile. */
  private callHeld(
    profileId: string,
    held: Partial<CallPass> | undefined,
  ): (CallPeer & { session: CallSession }) | undefined {
    const session = this.getSessionForUser(profileId);
    if (!session || session.callId !== held?.callId) {
      return undefined;
    }
    const own =
      session.callerId === profileId ? session.callerPass : session.calleePass;
    // Who is called has one only once they answer.
    const given = session.state === 'ACTIVE' || session.callerId === profileId;
    if (!given || held.pass !== own) return undefined;
    return { session, ...this.peerOf(session, profileId) };
  }

  /** The call ringing for someone, from the caller they say. */
  private ringing(
    receiverId: string,
    callerId: string,
  ): CallSession | undefined {
    const session = this.getSessionForUser(receiverId);
    return session?.state === 'RINGING' &&
      session.calleeId === receiverId &&
      session.callerId === callerId
      ? session
      : undefined;
  }

  /** The call a device is in, and who is on the other side of it. */
  private callOf(
    profileId: string,
    socketId: string,
  ): (CallPeer & { session: CallSession }) | undefined {
    const session = this.getSessionForUser(profileId);
    if (!session) return undefined;
    const own =
      session.callerId === profileId
        ? session.callerSocketId
        : session.calleeSocketId;
    if (own !== socketId) return undefined;
    return { session, ...this.peerOf(session, profileId) };
  }

  private deleteSession(callId: string): void {
    const session = this.sessions.get(callId);
    if (session) {
      for (const waiting of session.lost.values()) clearTimeout(waiting);
      this.userCalls.delete(session.callerId);
      this.userCalls.delete(session.calleeId);
      this.sessions.delete(callId);
    }
  }

  private pruneExpiredSessions(): void {
    const now = Date.now();
    for (const [callId, session] of this.sessions.entries()) {
      if (now > session.expiresAt) {
        this.deleteSession(callId);
      }
    }
  }

  /**
   * Retrieves caller profile information for call notifications.
   */
  async getCallerProfile(callerId: string): Promise<{
    id: string;
    profile: {
      username: string;
      fullName?: string;
      avatar: string | null;
    };
  } | null> {
    const callerProfile = await this.prisma.profile.findUnique({
      where: { id: callerId },
      select: {
        id: true,
        username: true,
        fullName: true,
        avatar: true,
      },
    });

    if (!callerProfile) return null;

    return {
      id: callerProfile.id,
      profile: {
        username: callerProfile.username,
        fullName: callerProfile.fullName ?? undefined,
        avatar: callerProfile.avatar,
      },
    };
  }
}
