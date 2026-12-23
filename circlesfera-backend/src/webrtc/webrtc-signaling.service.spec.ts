import { Test, type TestingModule } from '@nestjs/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  CALL_GRACE_MS,
  type CallPass,
  WebrtcSignalingService,
} from './webrtc-signaling.service.js';

describe('WebrtcSignalingService', () => {
  let service: WebrtcSignalingService;

  const mockPrismaService = {
    block: {
      findFirst: vi.fn(),
    },
    conversation: {
      findFirst: vi.fn(),
    },
    profile: {
      findUnique: vi.fn(),
    },
  };

  beforeEach(async () => {
    vi.clearAllMocks();
    mockPrismaService.block.findFirst.mockResolvedValue(null);
    mockPrismaService.conversation.findFirst.mockResolvedValue({
      id: 'conv-1',
      isGroup: false,
    });

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        WebrtcSignalingService,
        { provide: PrismaService, useValue: mockPrismaService },
      ],
    }).compile();

    service = module.get<WebrtcSignalingService>(WebrtcSignalingService);
  });

  describe('authorizeAndInitiateCall', () => {
    it('rejects self-calling', async () => {
      const result = await service.authorizeAndInitiateCall(
        'user-1',
        'user-1',
        'audio',
        'phone-1',
      );
      expect(result.ok).toBe(false);
      expect(result.reason).toBe('SELF_CALL');
    });

    it('rejects call if either user blocked the other', async () => {
      mockPrismaService.block.findFirst.mockResolvedValue({ id: 'block-1' });

      const result = await service.authorizeAndInitiateCall(
        'user-1',
        'user-2',
        'video',
        'phone-1',
      );
      expect(result.ok).toBe(false);
      expect(result.reason).toBe('BLOCKED');
    });

    it('rejects call if no active 1-on-1 conversation exists', async () => {
      mockPrismaService.conversation.findFirst.mockResolvedValue(null);

      const result = await service.authorizeAndInitiateCall(
        'user-1',
        'user-2',
        'audio',
        'phone-1',
      );
      expect(result.ok).toBe(false);
      expect(result.reason).toBe('NO_CONVERSATION');
    });

    // Anyone may send a message request; it must not let them ring too.
    it('asks for a conversation the person called has taken', async () => {
      await service.authorizeAndInitiateCall(
        'user-1',
        'user-2',
        'audio',
        'phone-1',
      );

      const [{ where }] =
        mockPrismaService.conversation.findFirst.mock.calls[0];
      expect(where.AND).toEqual([
        { participants: { some: { profileId: 'user-1', deletedAt: null } } },
        {
          participants: {
            some: { profileId: 'user-2', deletedAt: null, hasAccepted: true },
          },
        },
      ]);
    });

    it('successfully initiates call when relationship checks pass', async () => {
      const result = await service.authorizeAndInitiateCall(
        'user-1',
        'user-2',
        'video',
        'phone-1',
      );
      expect(result.ok).toBe(true);
      expect(result.session).toBeDefined();
      expect(result.session?.state).toBe('RINGING');
      expect(result.session?.callerId).toBe('user-1');
      expect(result.session?.calleeId).toBe('user-2');
    });

    it('rejects if caller is already in a call (BUSY)', async () => {
      await service.authorizeAndInitiateCall(
        'user-1',
        'user-2',
        'audio',
        'phone-1',
      );

      // Attempt second call from user-1
      const secondCall = await service.authorizeAndInitiateCall(
        'user-1',
        'user-3',
        'audio',
        'phone-1',
      );
      expect(secondCall.ok).toBe(false);
      expect(secondCall.reason).toBe('BUSY');
    });

    it('lets only one of two calls placed at once ring the same person', async () => {
      const calls = await Promise.all([
        service.authorizeAndInitiateCall(
          'user-1',
          'user-2',
          'audio',
          'phone-1',
        ),
        service.authorizeAndInitiateCall(
          'user-3',
          'user-2',
          'audio',
          'phone-3',
        ),
      ]);
      expect(calls.map(({ ok }) => ok)).toEqual([true, false]);
      expect(calls[1].reason).toBe('BUSY');
    });

    it('rejects if callee is already in a call (BUSY)', async () => {
      await service.authorizeAndInitiateCall(
        'user-1',
        'user-2',
        'audio',
        'phone-1',
      );

      // Attempt call to busy user-2 from user-3
      const secondCall = await service.authorizeAndInitiateCall(
        'user-3',
        'user-2',
        'audio',
        'phone-1',
      );
      expect(secondCall.ok).toBe(false);
      expect(secondCall.reason).toBe('BUSY');
    });
  });

  describe('authorizeAndAcceptCall', () => {
    it('rejects acceptance if no ringing call exists for receiver', () => {
      const result = service.authorizeAndAcceptCall(
        'user-2',
        'user-1',
        'phone-2',
      );
      expect(result.ok).toBe(false);
    });

    it('rejects acceptance if caller does not match initiating caller', async () => {
      await service.authorizeAndInitiateCall(
        'user-1',
        'user-2',
        'audio',
        'phone-1',
      );

      const result = service.authorizeAndAcceptCall(
        'user-2',
        'attacker-user',
        'phone-2',
      );
      expect(result.ok).toBe(false);
    });

    it('accepts ringing call and transitions state to ACTIVE', async () => {
      await service.authorizeAndInitiateCall(
        'user-1',
        'user-2',
        'audio',
        'phone-1',
      );

      const result = service.authorizeAndAcceptCall(
        'user-2',
        'user-1',
        'phone-2',
      );
      expect(result.ok).toBe(true);
      expect(result.session?.state).toBe('ACTIVE');

      // Another device cannot accept it too (already active)
      const secondAccept = service.authorizeAndAcceptCall(
        'user-2',
        'user-1',
        'phone-3',
      );
      expect(secondAccept.ok).toBe(false);
    });
  });

  describe('authorizeAndDeclineCall', () => {
    it('rejects decline if no ringing call exists', () => {
      const result = service.authorizeAndDeclineCall('user-2', 'user-1');
      expect(result.ok).toBe(false);
    });

    it('declines call, removes session, and frees participants', async () => {
      await service.authorizeAndInitiateCall(
        'user-1',
        'user-2',
        'audio',
        'phone-1',
      );

      const decline = service.authorizeAndDeclineCall('user-2', 'user-1');
      expect(decline.ok).toBe(true);

      // Now user-1 should be free to call again
      const newCall = await service.authorizeAndInitiateCall(
        'user-1',
        'user-3',
        'audio',
        'phone-1',
      );
      expect(newCall.ok).toBe(true);
    });
  });

  describe('authorizeSignal', () => {
    it('rejects signal if sender is not in any call', () => {
      expect(
        service.authorizeSignal('user-1', 'user-2', 'phone-1', 'offer').ok,
      ).toBe(false);
    });

    it('rejects signal if target is not the authorized peer', async () => {
      await service.authorizeAndInitiateCall(
        'user-1',
        'user-2',
        'audio',
        'phone-1',
      );
      service.authorizeAndAcceptCall('user-2', 'user-1', 'phone-2');

      // user-1 tries to signal user-3
      expect(
        service.authorizeSignal('user-1', 'user-3', 'phone-1', 'offer').ok,
      ).toBe(false);
      // attacker tries to signal user-1
      expect(
        service.authorizeSignal('attacker', 'user-1', 'phone-x', 'offer').ok,
      ).toBe(false);
    });

    it('authorizes signal between caller and callee in active call', async () => {
      await service.authorizeAndInitiateCall(
        'user-1',
        'user-2',
        'audio',
        'phone-1',
      );
      service.authorizeAndAcceptCall('user-2', 'user-1', 'phone-2');

      expect(
        service.authorizeSignal('user-1', 'user-2', 'phone-1', 'offer'),
      ).toEqual({
        ok: true,
        peerSocketId: 'phone-2',
      });
      expect(
        service.authorizeSignal('user-2', 'user-1', 'phone-2', 'answer'),
      ).toEqual({
        ok: true,
        peerSocketId: 'phone-1',
      });
    });
  });

  it('lets the caller offer and the other answer each offer once, and routes at any time', async () => {
    await service.authorizeAndInitiateCall(
      'user-1',
      'user-2',
      'audio',
      'phone-1',
    );
    service.authorizeAndAcceptCall('user-2', 'user-1', 'phone-2');
    const caller = (kind: unknown) =>
      service.authorizeSignal('user-1', 'user-2', 'phone-1', kind).ok;
    const called = (kind: unknown) =>
      service.authorizeSignal('user-2', 'user-1', 'phone-2', kind).ok;

    expect([called('offer'), caller('answer')]).toEqual([false, false]);
    expect([caller('offer'), caller('offer')]).toEqual([true, false]);
    expect([called('answer'), called('answer')]).toEqual([true, false]);
    expect([caller('candidate'), caller('candidate')]).toEqual([true, true]);
    expect([called('candidate'), called('other'), called(undefined)]).toEqual([
      true,
      false,
      false,
    ]);
  });

  describe('a device in an answered call that loses its connection', () => {
    const over = vi.fn();
    const back = vi.fn();
    let caller: CallPass;
    let callee: CallPass;

    beforeEach(async () => {
      vi.useFakeTimers();
      await service.authorizeAndInitiateCall(
        'user-1',
        'user-2',
        'audio',
        'phone-1',
      );
      const { session } = service.authorizeAndAcceptCall(
        'user-2',
        'user-1',
        'phone-2',
      );
      caller = {
        callId: session?.callId ?? '',
        pass: session?.callerPass ?? '',
      };
      callee = { ...caller, pass: session?.calleePass ?? '' };
      back.mockClear();
    });
    afterEach(() => vi.useRealTimers());

    const lose = () => service.handleSocketLost('user-1', 'phone-1', over);
    const busy = () => !!service.getSessionForUser('user-2');

    it('is waited for, and the call is over for both when it does not come back', () => {
      expect(lose()).toBeNull();
      vi.advanceTimersByTime(CALL_GRACE_MS - 1);
      expect([busy(), over.mock.calls]).toEqual([true, []]);

      vi.advanceTimersByTime(1);
      expect(busy()).toBe(false);
      expect(over.mock.calls).toEqual([
        [{ peerId: 'user-2', peerSocketId: 'phone-2' }],
      ]);
      expect(service.resumeCall('user-1', 'phone-1b', caller, back)).toEqual({
        ok: false,
      });
    });

    it('is no longer waited for once it is back, on the connection it has now', () => {
      service.authorizeSignal('user-1', 'user-2', 'phone-1', 'offer');
      lose();
      vi.advanceTimersByTime(CALL_GRACE_MS - 1);
      expect(service.resumeCall('user-1', 'phone-1b', caller, back)).toEqual({
        ok: true,
      });
      expect(back.mock.calls).toEqual([
        [{ peerId: 'user-2', peerSocketId: 'phone-2' }],
      ]);
      // Asked again from the same one, the other side is not told again.
      expect(service.resumeCall('user-1', 'phone-1b', caller, back)).toEqual({
        ok: true,
      });

      vi.advanceTimersByTime(CALL_GRACE_MS);
      expect(back).toHaveBeenCalledOnce();
      expect([busy(), over.mock.calls]).toEqual([true, []]);
      expect(
        service.authorizeSignal('user-2', 'user-1', 'phone-2', 'candidate'),
      ).toEqual({ ok: true, peerSocketId: 'phone-1b' });
      expect(
        service.authorizeSignal('user-1', 'user-2', 'phone-1', 'candidate').ok,
      ).toBe(false);
    });

    it('has the other person told once in a while at most, and never misses the last one', () => {
      service.authorizeSignal('user-1', 'user-2', 'phone-1', 'offer');
      for (const id of ['a', 'b', 'a', 'b']) {
        service.resumeCall('user-1', id, caller, back);
      }
      expect(back).toHaveBeenCalledOnce();
      // The other side coming back is told at once all the same.
      service.resumeCall('user-2', 'phone-2b', callee, back);
      expect(back.mock.lastCall).toEqual([
        { peerId: 'user-1', peerSocketId: 'b' },
      ]);

      vi.advanceTimersByTime(2_000);
      expect(back).toHaveBeenCalledTimes(3);
      // To the connection the other one has by then.
      expect(back.mock.lastCall).toEqual([
        { peerId: 'user-2', peerSocketId: 'phone-2b' },
      ]);
      vi.advanceTimersByTime(10_000);
      expect(back).toHaveBeenCalledTimes(3);
    });

    it('takes the answer to the last offer though one to an earlier offer comes first', () => {
      const offer = (restart: number) =>
        service.authorizeSignal('user-1', 'user-2', 'phone-1', 'offer', restart)
          .ok;
      const reply = (restart: number) =>
        service.authorizeSignal(
          'user-2',
          'user-1',
          'phone-2',
          'answer',
          restart,
        ).ok;
      expect(offer(1)).toBe(true);
      vi.advanceTimersByTime(2_000);
      expect(offer(2)).toBe(true);
      expect([reply(1), reply(2), reply(2)]).toEqual([false, true, false]);
    });

    it('leaves nothing waiting when the other person hangs up meanwhile', () => {
      lose();
      expect(
        service.authorizeAndEndCall('user-2', 'user-1', 'phone-2').ok,
      ).toBe(true);
      vi.advanceTimersByTime(CALL_GRACE_MS);
      expect(over).not.toHaveBeenCalled();
    });

    it('may make a new offer after a while, answered once, and not without end', () => {
      const offer = () =>
        service.authorizeSignal('user-1', 'user-2', 'phone-1', 'offer').ok;
      const reply = () =>
        service.authorizeSignal('user-2', 'user-1', 'phone-2', 'answer').ok;

      expect([offer(), offer(), reply(), reply()]).toEqual([
        true,
        false,
        true,
        false,
      ]);
      vi.advanceTimersByTime(2_000);
      expect([offer(), reply(), reply()]).toEqual([true, true, false]);

      let made = 2;
      for (let at = 0; at < 200; at += 1) {
        vi.advanceTimersByTime(2_000);
        if (offer()) made += 1;
      }
      expect(made).toBe(100);
    });

    it('may say twice that it answered, from the same connection only', () => {
      const accept = (socketId: string) =>
        service.authorizeAndAcceptCall('user-2', 'user-1', socketId);
      expect(accept('phone-2')).toMatchObject({ ok: true, known: true });
      expect(accept('phone-3').ok).toBe(false);
      // Nor from another one that only makes up an id, as this has none.
      expect(
        service.authorizeAndAcceptCall('user-2', 'user-1', 'phone-3', 'x').ok,
      ).toBe(false);
    });

    it('is told that they answered when it lost the connection while it rang', async () => {
      service.authorizeAndEndCall('user-1', 'user-2', 'phone-1');
      const { session } = await service.authorizeAndInitiateCall(
        'user-1',
        'user-2',
        'audio',
        'phone-1',
      );
      const { callId = '', callerPass = '', calleePass } = session ?? {};
      const mine = { callId, pass: callerPass };
      // Who is called has none until they answer.
      expect(
        service.resumeCall('user-2', 'x', { callId, pass: calleePass }, back)
          .ok,
      ).toBe(false);

      expect(service.resumeCall('user-1', 'phone-1b', mine, back)).toEqual({
        ok: true,
      });
      service.authorizeAndAcceptCall('user-2', 'user-1', 'phone-2');
      expect(service.resumeCall('user-1', 'phone-1c', mine, back)).toEqual({
        ok: true,
        answeredBy: 'user-2',
      });
    });

    it('ends a call that was still ringing at once', async () => {
      service.authorizeAndEndCall('user-1', 'user-2', 'phone-1');
      await service.authorizeAndInitiateCall(
        'user-1',
        'user-2',
        'audio',
        'phone-1',
      );
      expect(lose()).toMatchObject({ peerId: 'user-2', peerSocketId: null });
      expect(busy()).toBe(false);
    });
  });

  describe('authorizeAndEndCall', () => {
    it('rejects hangup if not in a call with target', () => {
      expect(
        service.authorizeAndEndCall('user-1', 'user-2', 'phone-1'),
      ).toEqual({
        ok: false,
      });
    });

    it('ends call and cleans up session', async () => {
      await service.authorizeAndInitiateCall(
        'user-1',
        'user-2',
        'audio',
        'phone-1',
      );
      service.authorizeAndAcceptCall('user-2', 'user-1', 'phone-2');

      const end = service.authorizeAndEndCall('user-1', 'user-2', 'phone-1');
      expect(end).toMatchObject({
        ok: true,
        peer: { peerId: 'user-2', peerSocketId: 'phone-2' },
      });

      // After hangup, signaling is rejected
      expect(
        service.authorizeSignal('user-1', 'user-2', 'phone-1', 'offer').ok,
      ).toBe(false);
    });
  });

  describe('handleSocketDisconnect', () => {
    it('cleans up session and returns peer to notify', async () => {
      await service.authorizeAndInitiateCall(
        'user-1',
        'user-2',
        'audio',
        'phone-1',
      );
      service.authorizeAndAcceptCall('user-2', 'user-1', 'phone-2');

      const terminated = service.handleSocketDisconnect('user-1', 'phone-1');
      expect(terminated).toMatchObject({
        peerId: 'user-2',
        peerSocketId: 'phone-2',
      });

      // User 2 is now free
      expect(service.getSessionForUser('user-2')).toBeUndefined();
    });

    it('returns nothing when the connection was in no call', () => {
      expect(service.handleSocketDisconnect('user-idle', 'phone')).toBeNull();
    });
  });

  describe('getCallerProfile', () => {
    it('returns formatted caller profile when profile exists', async () => {
      mockPrismaService.profile.findUnique.mockResolvedValue({
        id: 'prof-1',
        username: 'caller1',
        fullName: 'Caller One',
        avatar: 'avatar.jpg',
      });

      const result = await service.getCallerProfile('prof-1');

      expect(mockPrismaService.profile.findUnique).toHaveBeenCalledWith({
        where: { id: 'prof-1' },
        select: {
          id: true,
          username: true,
          fullName: true,
          avatar: true,
        },
      });
      expect(result).toEqual({
        id: 'prof-1',
        profile: {
          username: 'caller1',
          fullName: 'Caller One',
          avatar: 'avatar.jpg',
        },
      });
    });

    it('returns null when caller profile is not found', async () => {
      mockPrismaService.profile.findUnique.mockResolvedValue(null);

      const result = await service.getCallerProfile('nonexistent');
      expect(result).toBeNull();
    });
  });
});
