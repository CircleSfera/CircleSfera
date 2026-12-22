// Despite the name, this service does not relay signaling messages — it
// holds call state and authorization only. The actual signal transport
// (SDP/ICE relay, room-targeted emits) is owned by AppGateway
// (src/socket/app.gateway.ts).
import * as crypto from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';

export type CallState = 'RINGING' | 'ACTIVE';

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
  // What has already passed between them that may pass only once.
  passed: Set<'offer' | 'answer'>;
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
      passed: new Set(),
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
   */
  authorizeAndAcceptCall(
    receiverId: string,
    callerId: string,
    receiverSocketId: string,
  ): { ok: boolean; session?: CallSession } {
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
   * device they did not answer on. The caller makes the one offer of a call
   * and the other the one answer: a second offer would open them again.
   */
  authorizeSignal(
    senderId: string,
    targetId: string,
    senderSocketId: string,
    kind: unknown,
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
    if (kind !== 'candidate' && !this.passOnce(call.session, senderId, kind)) {
      this.logger.warn(
        `Call signal rejected: not one ${senderId} may send now`,
      );
      return { ok: false };
    }
    return { ok: true, peerSocketId: call.peerSocketId };
  }

  /**
   * Authorizes hanging up an active/ringing call, from a device that is in
   * it. Terminates the session and returns whom to notify.
   */
  authorizeAndEndCall(
    senderId: string,
    targetId: string,
    senderSocketId: string,
  ): { ok: boolean; peer?: CallPeer } {
    const call = this.callOf(senderId, senderSocketId);
    if (call?.peerId !== targetId) return { ok: false };

    this.deleteSession(call.session.callId);
    return { ok: true, peer: call };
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

  private passOnce(
    session: CallSession,
    senderId: string,
    kind: unknown,
  ): boolean {
    const own = senderId === session.callerId ? 'offer' : 'answer';
    if (kind !== own || session.passed.has(own)) return false;
    session.passed.add(own);
    return true;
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
    if (session.callerId === profileId && session.callerSocketId === socketId) {
      return {
        session,
        peerId: session.calleeId,
        peerSocketId: session.calleeSocketId,
      };
    }
    if (session.calleeId === profileId && session.calleeSocketId === socketId) {
      return {
        session,
        peerId: session.callerId,
        peerSocketId: session.callerSocketId,
      };
    }
    return undefined;
  }

  private deleteSession(callId: string): void {
    const session = this.sessions.get(callId);
    if (session) {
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
