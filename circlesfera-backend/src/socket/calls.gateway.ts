import { Inject, Logger } from '@nestjs/common';
import {
  ConnectedSocket,
  MessageBody,
  WebSocketServer,
} from '@nestjs/websockets';
import type { Socket } from 'socket.io';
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
} from './dto/socket-events.dto.js';
import { Hears } from './hears.decorator.js';
import {
  RealtimeGateway,
  type RealtimeServer,
  type SocketWithAuth,
} from './realtime-gateway.js';

// The calls between two people: who rings, who answers and what their devices
// say to each other.
@RealtimeGateway()
export class CallsGateway {
  private readonly logger = new Logger(CallsGateway.name);

  @WebSocketServer()
  server!: RealtimeServer;

  // The call each connection is placing, until it rings or is refused.
  private readonly callsBeingPlaced = new WeakMap<
    Socket,
    { targetId: string }
  >();

  constructor(
    @Inject(WebrtcSignalingService)
    private readonly webrtcSignalingService: WebrtcSignalingService,
  ) {}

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
  tellCallEnded(peer: CallPeer) {
    this.server
      .to(peer.peerSocketId ?? `user:${peer.peerId}`)
      .emit('call:ended');
  }
}
