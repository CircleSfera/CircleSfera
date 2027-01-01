import { ErrorCode } from '@circlesfera/shared';
import { Injectable, Logger } from '@nestjs/common';
import {
  type LiveGuestStatus,
  type LiveRecordingStatus,
  type Prisma,
} from '@prisma/client';
import { AppException } from '../common/errors/app.exception.js';
import {
  getBlockedProfileIds,
  isBlockedEitherWay,
} from '../common/policies/block.policy.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { LiveGateway } from '../socket/live.gateway.js';
import { SystemSettingsService } from '../system-settings/system-settings.service.js';
import {
  GUESTS_WITH_PLACE,
  guestView,
  type LiveGuestView,
  streamNotFound,
} from './live-answers.js';
import { isStreamHost } from './live-authorization.js';
import { assertLiveEnabled } from './live-enabled.js';
import {
  GUEST_PLACE_STATUSES,
  type GuestRefusal,
  hasPlace,
  refuseAccept,
  refuseDecline,
  refuseInvite,
  refuseLeave,
  refuseRemove,
} from './live-guest.policy.js';
import { LiveKitTokenService } from './live-kit-token.service.js';
import { LiveRoomsService } from './live-rooms.service.js';
import { LiveRecordingService } from './recording/live-recording.service.js';

const refused = (refusal: GuestRefusal): AppException => {
  switch (refusal.kind) {
    case 'NOT_FOUND':
      return AppException.NotFound(refusal.code, refusal.message);
    case 'CONFLICT':
      return AppException.Conflict(refusal.code, refusal.message);
    default:
      return AppException.Forbidden(refusal.code, refusal.message);
  }
};

// The guests of a live: invited by its host, on air once they accept, and off it
// when they leave or the host removes them.
@Injectable()
export class LiveGuestsService {
  private readonly logger = new Logger(LiveGuestsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly gateway: LiveGateway,
    private readonly systemSettings: SystemSettingsService,
    private readonly liveKitTokenService: LiveKitTokenService,
    private readonly recording: LiveRecordingService,
    private readonly rooms: LiveRoomsService,
  ) {}

  // Whether whoever goes on air in a live is recorded, as they are while its
  // host is: told with the invitation, before it is answered.
  isRecorded(status: LiveRecordingStatus): boolean {
    return status === 'RECORDING' && this.recording.isEnabled();
  }

  /** A live's guests with a place, as the app is told of them. */
  async listGuests(streamId: string): Promise<LiveGuestView[]> {
    const rows = await this.prisma.liveGuest.findMany({
      where: { streamId, ...GUESTS_WITH_PLACE.where },
      select: GUESTS_WITH_PLACE.select,
      orderBy: GUESTS_WITH_PLACE.orderBy,
    });
    return rows.map(guestView);
  }

  // Everyone in the live's room is told who is on air with the host; the
  // host alone is told who is invited too, as an invite is between them and
  // the invitee.
  private async announceGuests(streamId: string): Promise<LiveGuestView[]> {
    const [guests, stream] = await Promise.all([
      this.listGuests(streamId),
      this.prisma.liveStream.findUnique({
        where: { id: streamId },
        select: { hostId: true },
      }),
    ]);
    this.gateway.server.to(`live:${streamId}`).emit('live:guests_changed', {
      streamId,
      guests: guests.filter((guest) => guest.status === 'ON_AIR'),
    });
    if (stream) {
      this.gateway.server
        .to(`user:${stream.hostId}`)
        .emit('live:guest_invites', { streamId, guests });
    }
    return guests;
  }

  // One guest's change at a time per live, so the count of places read is
  // the one written against.
  private lockStream(tx: Prisma.TransactionClient, streamId: string) {
    return tx.$queryRaw`SELECT id FROM "live_streams" WHERE id = ${streamId} FOR UPDATE`;
  }

  /**
   * Invites a Profile to be a guest of the host's live. A Profile who
   * declined, left or was removed may be invited again. Nobody already in
   * the live loses their place to an invite.
   */
  async inviteGuest(
    streamId: string,
    hostProfileId: string,
    invitee: { profileId: string } | { userId: string },
  ) {
    await assertLiveEnabled(this.systemSettings);
    const stream = await this.prisma.liveStream.findUnique({
      where: { id: streamId },
      select: {
        id: true,
        hostId: true,
        status: true,
        title: true,
        recordingStatus: true,
      },
    });
    if (!stream) throw streamNotFound();

    const [inviteeProfile, hostProfile] = await Promise.all([
      this.prisma.profile.findFirst({
        where:
          'profileId' in invitee
            ? { id: invitee.profileId }
            : { userId: invitee.userId },
        orderBy: { createdAt: 'asc' },
        select: { id: true, username: true },
      }),
      this.prisma.profile.findUnique({
        where: { id: hostProfileId },
        select: { id: true, username: true, avatar: true },
      }),
    ]);

    const inviteeId = await this.prisma.$transaction(async (tx) => {
      await this.lockStream(tx, streamId);
      const [current, guests] = await Promise.all([
        tx.liveStream.findUnique({
          where: { id: streamId },
          select: { hostId: true, status: true },
        }),
        tx.liveGuest.findMany({
          where: { streamId },
          select: { profileId: true, status: true },
        }),
      ]);
      const profileId = inviteeProfile?.id ?? null;
      // A block with the host, or with any guest invited or on air. Read
      // under the live's lock: one made after this waits for it to take the
      // place back, and so finds it.
      const blocked =
        profileId !== null &&
        ((await isBlockedEitherWay(tx, hostProfileId, profileId)) ||
          (await this.blockedWithAnyOf(
            tx,
            profileId,
            guests
              .filter((g) => hasPlace(g.status) && g.profileId !== profileId)
              .map((g) => g.profileId),
          )));
      const refusal = refuseInvite({
        stream: current ?? stream,
        callerId: hostProfileId,
        inviteeId: profileId,
        blocked,
        inviteeStatus:
          guests.find((guest) => guest.profileId === profileId)?.status ?? null,
        withPlace: guests.filter((guest) => hasPlace(guest.status)).length,
      });
      if (refusal || profileId === null) {
        throw refused(refusal as GuestRefusal);
      }
      const invitedAt = new Date();
      // A row of a guest who declined, left or was removed is used again.
      await tx.liveGuest.upsert({
        where: { streamId_profileId: { streamId, profileId } },
        create: { streamId, profileId, status: 'INVITED', invitedAt },
        update: {
          status: 'INVITED',
          invitedAt,
          joinedAt: null,
          endedAt: null,
        },
      });
      return profileId;
    });

    const host = {
      id: hostProfile?.id,
      username: hostProfile?.username,
      avatar: hostProfile?.avatar,
    };
    this.gateway.server.to(`user:${inviteeId}`).emit('live:guest_invite', {
      streamId,
      streamTitle: stream.title,
      host,
      recorded: this.isRecorded(stream.recordingStatus),
    });
    // Kept for the apps still installed that answer the invite of a
    // co-host.
    this.gateway.server.to(`user:${inviteeId}`).emit('live:cohost_invite', {
      streamId,
      streamTitle: stream.title,
      host,
      recorded: this.isRecorded(stream.recordingStatus),
    });
    await this.announceGuests(streamId);

    this.logger.log(
      `Profile ${inviteeId} invited as a guest of stream ${streamId}`,
    );
    return {
      success: true,
      profileId: inviteeId,
      guests: await this.listGuests(streamId),
    };
  }

  /**
   * The invited Profile goes on air: answered with a token that may publish
   * video and sound, and recorded as a part of its own when the app says it
   * told them. A guest already on air asks again for a token to rejoin, maybe
   * from another device: only whether that app told them of the recording
   * changes.
   */
  async acceptGuestInvite(
    streamId: string,
    profileId: string,
    toldRecorded = false,
  ) {
    await assertLiveEnabled(this.systemSettings);
    const stream = await this.prisma.liveStream.findUnique({
      where: { id: streamId },
      select: { hostId: true, status: true },
    });
    if (!stream) throw streamNotFound();

    const wentOnAir = await this.prisma.$transaction(async (tx) => {
      await this.lockStream(tx, streamId);
      const [current, guests] = await Promise.all([
        tx.liveStream.findUnique({
          where: { id: streamId },
          select: { hostId: true, status: true },
        }),
        tx.liveGuest.findMany({
          where: { streamId },
          select: { profileId: true, status: true },
        }),
      ]);
      const status =
        guests.find((guest) => guest.profileId === profileId)?.status ?? null;
      // A block with the host, or with any other guest invited or on air,
      // read under the live's lock as an invite does.
      const blocked =
        (await isBlockedEitherWay(tx, stream.hostId, profileId)) ||
        (await this.blockedWithAnyOf(
          tx,
          profileId,
          guests
            .filter((g) => hasPlace(g.status) && g.profileId !== profileId)
            .map((g) => g.profileId),
        ));
      const refusal = refuseAccept({
        stream: current ?? stream,
        guestStatus: status,
        blocked,
        onAir: guests.filter((guest) => guest.status === 'ON_AIR').length,
      });
      if (refusal) throw refused(refusal);
      if (status === 'ON_AIR') {
        await tx.liveGuest.updateMany({
          where: { streamId, profileId, status: 'ON_AIR' },
          data: { toldRecorded },
        });
        return false;
      }
      // Only from the invite read: one removed or declined meanwhile is not
      // put on air, and gets no token.
      const { count } = await tx.liveGuest.updateMany({
        where: { streamId, profileId, status: 'INVITED' },
        // Their camera and microphone are recorded, as they begin to be
        // sent, only if their app told them so.
        data: {
          status: 'ON_AIR',
          joinedAt: new Date(),
          wasOnAir: true,
          endedAt: null,
          toldRecorded,
        },
      });
      if (count === 0) throw refused(refuseDecline(null) as GuestRefusal);
      return true;
    });

    const token = await this.liveKitTokenService.createToken(
      streamId,
      profileId,
      true,
    );

    if (wentOnAir) {
      // Those in a block with the guest leave the live's room before it is
      // told who went on air; their video connection is cut without being
      // waited for.
      const hidden = await this.hideFromBlocked(
        streamId,
        stream.hostId,
        profileId,
      );
      void this.removeFromVideoRoom(streamId, hidden);
      const profile = await this.prisma.profile.findUnique({
        where: { id: profileId },
        select: { username: true },
      });
      // Kept for the apps still installed that show one co-host.
      this.gateway.server.to(`live:${streamId}`).emit('live:cohost_joined', {
        coHostId: profileId,
        coHostUsername: profile?.username,
      });
      await this.announceGuests(streamId);
      this.logger.log(`Profile ${profileId} went on air in stream ${streamId}`);
    }

    return { token, streamId };
  }

  /**
   * A guest just went on air: the live is hidden from every Profile in a
   * block with them, whoever blocked whom, while they are on air. The host
   * and the live's guests are left alone, and the host is not told. Here,
   * their connections in its room are told the live is unavailable and
   * leave it; answers the Profiles hidden, for their video connection
   * to be cut after. Each Profile is handled on its own, so one that fails
   * leaves the others hidden. Never throws.
   */
  private async hideFromBlocked(
    streamId: string,
    hostId: string,
    guestProfileId: string,
  ): Promise<string[]> {
    try {
      const blocked = await getBlockedProfileIds(this.prisma, guestProfileId);
      if (blocked.length === 0) return [];
      const guests = await this.prisma.liveGuest.findMany({
        where: { streamId, status: { in: [...GUEST_PLACE_STATUSES] } },
        select: { profileId: true },
      });
      const inLive = new Set([hostId, ...guests.map((g) => g.profileId)]);
      const hidden = blocked.filter((viewer) => !inLive.has(viewer));
      await Promise.allSettled(
        hidden.map((viewer) => this.gateway.leaveLiveRoom(viewer, streamId)),
      );
      return hidden;
    } catch (error: unknown) {
      this.logger.warn(
        `Could not hide stream ${streamId} from those in a block with a guest: ${error instanceof Error ? error.message : String(error)}`,
      );
      return [];
    }
  }

  // Cuts the video connection of each Profile hidden from a live, by their
  // watching identity; one that fails leaves the others. Never throws.
  private async removeFromVideoRoom(streamId: string, profileIds: string[]) {
    await Promise.allSettled(
      profileIds.map((id) => this.rooms.removeFromRoom(streamId, id)),
    );
  }

  // Whether a Profile is in a block, either way, with any of the others.
  async blockedWithAnyOf(
    client: Pick<Prisma.TransactionClient, 'block'>,
    profileId: string,
    others: string[],
  ): Promise<boolean> {
    if (others.length === 0) return false;
    const block = await client.block.findFirst({
      where: {
        OR: [
          { blockerId: profileId, blockedId: { in: others } },
          { blockedId: profileId, blockerId: { in: others } },
        ],
      },
      select: { id: true },
    });
    return block !== null;
  }

  /** The invited Profile says no; the host may invite them again. */
  async declineGuestInvite(streamId: string, profileId: string) {
    const guest = await this.prisma.liveGuest.findUnique({
      where: { streamId_profileId: { streamId, profileId } },
      select: { status: true },
    });
    const refusal = refuseDecline(guest?.status ?? null);
    if (refusal) throw refused(refusal);
    const { count } = await this.prisma.liveGuest.updateMany({
      where: { streamId, profileId, status: 'INVITED' },
      data: { status: 'DECLINED', endedAt: new Date() },
    });
    // Answered or removed meanwhile.
    if (count === 0) throw refused(refuseDecline(null) as GuestRefusal);
    // Declined on one of their devices: the others stop showing it.
    this.gateway.server
      .to(`user:${profileId}`)
      .emit('live:guest_invite_withdrawn', { streamId });
    await this.announceGuests(streamId);
    return { success: true };
  }

  /** A guest on air leaves the live, which goes on for the others. */
  async leaveAsGuest(streamId: string, profileId: string) {
    const guest = await this.prisma.liveGuest.findUnique({
      where: { streamId_profileId: { streamId, profileId } },
      select: { status: true },
    });
    const refusal = refuseLeave(guest?.status ?? null);
    if (refusal) throw refused(refusal);
    if (!(await this.takeGuestOff(streamId, profileId, 'LEFT'))) {
      throw refused(refuseLeave(null) as GuestRefusal);
    }
    return { success: true };
  }

  /** The host removes one guest, invited or on air. */
  async removeGuest(
    streamId: string,
    hostProfileId: string,
    guestProfileId: string,
  ) {
    const stream = await this.prisma.liveStream.findUnique({
      where: { id: streamId },
      select: { hostId: true },
    });
    if (!stream) throw streamNotFound();
    const guest = await this.prisma.liveGuest.findUnique({
      where: {
        streamId_profileId: { streamId, profileId: guestProfileId },
      },
      select: { status: true },
    });
    const refusal = refuseRemove({
      stream,
      callerId: hostProfileId,
      guestStatus: guest?.status ?? null,
    });
    if (refusal) throw refused(refusal);
    if (!(await this.takeGuestOff(streamId, guestProfileId, 'REMOVED'))) {
      throw refused(
        refuseRemove({
          stream,
          callerId: hostProfileId,
          guestStatus: null,
        }) as GuestRefusal,
      );
    }
    this.logger.log(`Guest removed from stream ${streamId}`);
    return { success: true };
  }

  /**
   * The host removes every guest invited or on air: what removing the one
   * co-host did, kept for the apps still installed with it.
   */
  async removeAllGuests(streamId: string, hostProfileId: string) {
    const stream = await this.prisma.liveStream.findUnique({
      where: { id: streamId },
      select: { hostId: true },
    });
    if (!stream) throw streamNotFound();
    if (!isStreamHost(stream, hostProfileId))
      throw AppException.Forbidden(
        ErrorCode.ONLY_HOST_CAN_REMOVE,
        'Only the host can remove a guest',
      );
    const guests = await this.prisma.liveGuest.findMany({
      where: { streamId, status: { in: [...GUEST_PLACE_STATUSES] } },
      select: { profileId: true },
    });
    for (const guest of guests) {
      await this.takeGuestOff(streamId, guest.profileId, 'REMOVED');
    }
    this.logger.log(`Guests removed from stream ${streamId}`);
    return { success: true };
  }

  /**
   * Takes a guest with a place out of a live, as leaving or removed. One on
   * air has their recording part stopped and is taken out of the video
   * room; the live goes on for the others. Only from the state read: a
   * guest who changed meanwhile is left as they are, and false answered.
   *
   * A guest who leaves or is removed by the host goes back to watching with
   * the same identity, so they are not disconnected: their publishing is
   * revoked, which takes their camera and microphone off for everyone and
   * leaves alone a watching connection that may already have replaced the
   * one on air. A sanctioned guest is disconnected.
   */
  async takeGuestOff(
    streamId: string,
    profileId: string,
    to: Extract<LiveGuestStatus, 'LEFT' | 'REMOVED'>,
    room: 'keep-watching' | 'disconnect' = 'keep-watching',
  ): Promise<boolean> {
    // Under the live's lock, as invite and accept are: a guest is never put
    // on air and taken off at the same moment.
    const was = await this.prisma.$transaction(async (tx) => {
      await this.lockStream(tx, streamId);
      const guest = await tx.liveGuest.findUnique({
        where: { streamId_profileId: { streamId, profileId } },
        select: { status: true },
      });
      if (!guest || !hasPlace(guest.status)) return null;
      const { count } = await tx.liveGuest.updateMany({
        where: { streamId, profileId, status: guest.status },
        data: { status: to, endedAt: new Date() },
      });
      return count === 0 ? null : guest.status;
    });
    if (was === null) return false;

    if (was === 'INVITED') {
      // The invite is no longer theirs to answer: their apps stop showing it.
      this.gateway.server
        .to(`user:${profileId}`)
        .emit('live:guest_invite_withdrawn', { streamId });
    }
    if (to === 'REMOVED') {
      // The app is told first, so it goes back to watching instead of
      // taking the disconnection that follows for a lost connection.
      this.gateway.server
        .to(`user:${profileId}`)
        .emit('live:guest_removed', { streamId });
      // Kept for the apps still installed that know one co-host.
      this.gateway.server
        .to(`user:${profileId}`)
        .emit('live:cohost_removed', { streamId });
    }
    if (was === 'ON_AIR') {
      // Done by the live service too, so their camera stops for everyone
      // even if their app does not react.
      if (room === 'disconnect') {
        await this.rooms.removeFromRoom(streamId, profileId);
      } else {
        await this.rooms.stopPublishing(streamId, profileId);
      }
      // After that, and not waited for: the recorder may take its time to
      // close a file. Never throws.
      void this.recording.stopCoHost(streamId, profileId);
    }
    const guests = await this.announceGuests(streamId);
    if (was === 'ON_AIR') {
      // Kept for the apps still installed that show one co-host: the
      // co-host leaves only when nobody is on air any more; otherwise the
      // first guest still on air is shown as the co-host.
      const first = guests.find((guest) => guest.status === 'ON_AIR');
      const room = this.gateway.server.to(`live:${streamId}`);
      if (first) {
        room.emit('live:cohost_joined', {
          coHostId: first.profileId,
          coHostUsername: first.username,
        });
      } else {
        room.emit('live:cohost_left', { coHostId: profileId });
      }
    }
    return true;
  }
}
