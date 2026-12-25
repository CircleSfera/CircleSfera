import type { UserSessionTerminateEvent } from '@circlesfera/shared';
import { DEFAULT_LIVE_AUDIENCE, ErrorCode } from '@circlesfera/shared';
import { ForbiddenException, Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import type {
  LiveAudience,
  LiveGuestStatus,
  LiveRecordingStatus,
  Prisma,
} from '@prisma/client';
import { AppException } from '../common/errors/app.exception.js';
import {
  getBlockedProfileIds,
  isBlockedEitherWay,
  visibleToViewerWhere,
} from '../common/policies/block.policy.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { AppGateway } from '../socket/app.gateway.js';
import { SYSTEM_SETTING_KEYS } from '../system-settings/system-settings.constants.js';
import { SystemSettingsService } from '../system-settings/system-settings.service.js';
import {
  canWatchStream,
  HOST_SHOWN_SELECT,
  hostShown,
  listedForViewer,
} from './live-audience.js';
import { isStreamHost } from './live-authorization.js';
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
import {
  LiveRecordingService,
  type RecordingStart,
} from './recording/live-recording.service.js';

// A ban of the Profile or of the whole account, or a suspension still
// running: a decision of staff.
function sanctionedByStaff(host: {
  isAccountBanned: boolean;
  suspendedUntil: Date | null;
  user: { isRootBanned: boolean } | null;
}): boolean {
  return (
    host.isAccountBanned ||
    !!host.user?.isRootBanned ||
    (!!host.suspendedUntil && host.suspendedUntil > new Date())
  );
}

const HOST_SHOWN_WHERE = (): Prisma.ProfileWhereInput => ({
  isAccountBanned: false,
  OR: [{ suspendedUntil: null }, { suspendedUntil: { lt: new Date() } }],
  user: { isActive: true, deactivatedAt: null },
});

// A live's guests with a place, as a live answers them: those on air first,
// in the order they went on air, then those invited, in the order invited.
const GUESTS_WITH_PLACE = {
  where: { status: { in: [...GUEST_PLACE_STATUSES] } },
  select: {
    profileId: true,
    status: true,
    profile: { select: { username: true, avatar: true } },
  },
  orderBy: [{ joinedAt: { sort: 'asc', nulls: 'last' } }, { invitedAt: 'asc' }],
} satisfies Prisma.LiveStream$guestsArgs;

// What anyone who may watch a live is told of it. The rest of its row is not
// theirs: the recording belongs to the host, and that staff ended it is
// between the host and them.
const LIVE_ANSWER = {
  id: true,
  hostId: true,
  title: true,
  audience: true,
  status: true,
  viewerCount: true,
  startedAt: true,
  endedAt: true,
} satisfies Prisma.LiveStreamSelect;

interface GuestRow {
  profileId: string;
  status: LiveGuestStatus;
  profile: { username: string; avatar: string | null };
}

/** One guest of a live, as the app is answered and told of it. */
export interface LiveGuestView {
  profileId: string;
  username: string;
  avatar: string | null;
  status: LiveGuestStatus;
}

const guestView = (row: GuestRow): LiveGuestView => ({
  profileId: row.profileId,
  username: row.profile.username,
  avatar: row.profile.avatar,
  status: row.status,
});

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

const scheduledLiveNotFound = () =>
  AppException.NotFound(
    ErrorCode.SCHEDULED_LIVE_NOT_FOUND,
    'Scheduled live not found',
  );

const streamNotFound = () =>
  AppException.NotFound(ErrorCode.STREAM_NOT_FOUND, 'Stream not found');

@Injectable()
export class LiveService {
  private readonly logger = new Logger(LiveService.name);
  /** Serializes concurrent stream-start operations per host. */
  private readonly startStreamInFlight = new Map<string, Promise<any>>();

  constructor(
    private prisma: PrismaService,
    private gateway: AppGateway,
    private systemSettings: SystemSettingsService,
    private liveKitTokenService: LiveKitTokenService,
    private recording: LiveRecordingService,
  ) {}

  private mapStreamHost(
    profile: { id: string; username: string; avatar: string | null } | null,
  ) {
    if (!profile) return null;
    return {
      id: profile.id,
      profile: {
        username: profile.username,
        avatar: profile.avatar,
      },
    };
  }

  /**
   * A live's guests as a viewer is answered them: those on air, and to the
   * host of the live those invited too, as an invite is between the host
   * and the invitee. With the first guest on air in the shape of the one
   * co-host a live had: kept for the apps still installed that read
   * `coHostId` and `coHost`.
   */
  private guestsAnswer(rows: GuestRow[], toHost: boolean) {
    const guests = rows
      .filter((row) => toHost || row.status === 'ON_AIR')
      .map(guestView);
    const first = guests.find((guest) => guest.status === 'ON_AIR');
    return {
      guests,
      coHostId: first?.profileId ?? null,
      coHost: first
        ? this.mapStreamHost({
            id: first.profileId,
            username: first.username,
            avatar: first.avatar,
          })
        : null,
    };
  }

  // While staff have live streams switched off, nobody starts, joins or is
  // invited to be a guest of one.
  private async assertLiveEnabled() {
    const liveEnabled = await this.systemSettings.isEnabled(
      SYSTEM_SETTING_KEYS.LIVE_STREAMS_ENABLED,
    );
    if (!liveEnabled) {
      throw new ForbiddenException('LIVE_STREAMS_DISABLED');
    }
  }

  // The guests with a place in lives that ended are out of them.
  private async endGuests(
    client: Pick<PrismaService, 'liveGuest'>,
    streamIds: string[],
  ) {
    if (streamIds.length === 0) return;
    await client.liveGuest.updateMany({
      where: {
        streamId: { in: streamIds },
        status: { in: [...GUEST_PLACE_STATUSES] },
      },
      data: { status: 'LEFT', endedAt: new Date() },
    });
  }

  /**
   * Starts a live of the host's. From a scheduled live of their own, still
   * upcoming, the live takes its title and audience, and the scheduled live
   * is started and points to it; any other id is answered "not found".
   * Recorded only when the app says it told the host: one left open since
   * before lives were recorded does not.
   */
  async startStream(
    hostProfileId: string,
    title?: string,
    audience: LiveAudience = DEFAULT_LIVE_AUDIENCE,
    scheduledLiveId?: string,
    toldRecorded = false,
  ) {
    await this.assertLiveEnabled();

    // Serialize concurrent startStream calls per-host so that at most
    // one stream transition runs at a time for the same host.
    const inFlight = this.startStreamInFlight.get(hostProfileId);
    if (inFlight) {
      return inFlight;
    }

    const streamPromise = (async () => {
      try {
        let replaced: string[] = [];
        // Atomic: terminate previous streams and create the new one in a single transaction.
        const stream = await this.prisma.$transaction(async (tx) => {
          if (scheduledLiveId) {
            const scheduled = await tx.scheduledLive.findFirst({
              where: {
                id: scheduledLiveId,
                hostId: hostProfileId,
                status: 'SCHEDULED',
              },
              select: { title: true, audience: true },
            });
            if (!scheduled) throw scheduledLiveNotFound();
            title = scheduled.title;
            audience = scheduled.audience;
          }
          const previous = await tx.liveStream.findMany({
            where: { hostId: hostProfileId, status: 'LIVE' },
            select: { id: true },
          });
          await tx.liveStream.updateMany({
            where: { hostId: hostProfileId, status: 'LIVE' },
            data: { status: 'ENDED', endedAt: new Date() },
          });
          await this.endGuests(
            tx,
            previous.map((stream) => stream.id),
          );
          const created = await tx.liveStream.create({
            data: {
              hostId: hostProfileId,
              title,
              audience,
              status: 'LIVE',
            },
            select: LIVE_ANSWER,
          });
          replaced = previous.map(({ id }) => id);
          if (scheduledLiveId) {
            // Only from where it was read: one started or cancelled at the
            // same time leaves no live behind.
            const started = await tx.scheduledLive.updateMany({
              where: { id: scheduledLiveId, status: 'SCHEDULED' },
              data: { status: 'STARTED', liveStreamId: created.id },
            });
            if (started.count !== 1) throw scheduledLiveNotFound();
          }
          return created;
        });
        // Nobody stays watching, or on air, in a live that ended above.
        for (const id of replaced) {
          await this.recording.stop(id);
          await this.recording.closeRoom(id);
        }

        const token = await this.liveKitTokenService.createToken(
          stream.id,
          hostProfileId,
          true,
        );
        // A practice is only for checking light, sound and connection: it
        // is not recorded. Otherwise the recording is opened now, so the host
        // is told whether the live is recorded; the recorder is asked as the
        // host's camera and microphone begin to be sent.
        let recording: RecordingStart = 'OFF';
        if (toldRecorded && audience !== 'PRACTICE') {
          recording = await this.recording.place(stream.id);
        }
        return { stream, token, recording };
      } finally {
        this.startStreamInFlight.delete(hostProfileId);
      }
    })();

    this.startStreamInFlight.set(hostProfileId, streamPromise);
    return streamPromise;
  }

  /**
   * A token to watch a live, for the Profile the person acts as: it is their
   * identity in the video room, the one a guest of theirs goes on air with
   * and the one a block takes out. A session with no Profile watches nothing,
   * and the host does not watch their own live: a second connection with
   * their identity would take the place of the one on air.
   */
  async getViewerToken(streamId: string, viewerProfileId: string) {
    await this.assertLiveEnabled();
    if (!viewerProfileId) {
      throw AppException.NotFound(
        ErrorCode.STREAM_NOT_FOUND,
        'Stream not found or ended',
      );
    }
    const stream = await this.prisma.liveStream.findUnique({
      where: { id: streamId },
      include: { host: { select: HOST_SHOWN_SELECT } },
    });
    if (stream?.status === 'LIVE' && stream.hostId === viewerProfileId) {
      throw AppException.Conflict(
        ErrorCode.ALREADY_ON_AIR,
        'The host is on air in this live',
      );
    }

    if (
      stream?.status !== 'LIVE' ||
      !hostShown(stream.host) ||
      (await isBlockedEitherWay(this.prisma, viewerProfileId, stream.hostId)) ||
      !(await canWatchStream(this.prisma, stream, viewerProfileId))
    ) {
      throw AppException.NotFound(
        ErrorCode.STREAM_NOT_FOUND,
        'Stream not found or ended',
      );
    }

    const token = await this.liveKitTokenService.createToken(
      stream.id,
      viewerProfileId,
      false,
    );
    return { token };
  }

  // The live ends for everyone: its room is closed, so a guest is off air and
  // those watching are told, as their app asks why the video stopped.
  async endStream(hostProfileId: string, streamId?: string) {
    const activeStreams = await this.prisma.liveStream.findMany({
      where: {
        hostId: hostProfileId,
        status: 'LIVE',
        ...(streamId ? { id: streamId } : {}),
      },
      select: { id: true },
    });

    // The replay is set once the recording is made into one, never here.
    for (const stream of activeStreams) {
      await this.prisma.liveStream.update({
        where: { id: stream.id },
        data: { status: 'ENDED', endedAt: new Date() },
      });
      await this.endGuests(this.prisma, [stream.id]);
      await this.recording.stop(stream.id);
      await this.recording.closeRoom(stream.id);
    }

    return { success: true, endedCount: activeStreams.length };
  }

  // A Profile that may no longer be seen while on air (banned, suspended, or
  // its account closed or being deleted): as host, its broadcast ends at
  // once and its room is closed, so nobody still connected keeps watching; as
  // a guest, it is removed from every live where it is invited or on air,
  // which go on. The Profile's state is read, not the reason of the event,
  // so a session ended for any other reason (a password change) leaves the
  // broadcast alone. Only a staff sanction (a ban or a suspension) marks the
  // broadcast as ended by staff, which keeps its replay from the host; an
  // account closed or being deleted ends it as the host ending it would.
  @OnEvent('user.session.terminate', { async: true })
  async endBroadcastsOfSanctionedHost(
    event: UserSessionTerminateEvent['payload'],
  ) {
    const gone: Prisma.ProfileWhereInput =
      event.scope === 'profile' && event.profileId
        ? { id: event.profileId, NOT: HOST_SHOWN_WHERE() }
        : { userId: event.userId, NOT: HOST_SHOWN_WHERE() };
    try {
      const streams = await this.prisma.liveStream.findMany({
        where: { status: 'LIVE', host: gone },
        select: {
          id: true,
          host: {
            select: {
              isAccountBanned: true,
              suspendedUntil: true,
              user: { select: { isRootBanned: true } },
            },
          },
        },
      });
      // Each broadcast on its own: one that fails leaves the others to end.
      for (const stream of streams) {
        try {
          await this.prisma.liveStream.update({
            where: { id: stream.id },
            data: {
              status: 'ENDED',
              endedAt: new Date(),
              endedByStaff: sanctionedByStaff(stream.host),
            },
          });
          await this.endGuests(this.prisma, [stream.id]);
          await this.recording.stop(stream.id);
          await this.recording.closeRoom(stream.id);
        } catch (error: unknown) {
          this.logger.error(
            `Could not end broadcast ${stream.id} of a sanctioned host: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }

      const places = await this.prisma.liveGuest.findMany({
        where: {
          status: { in: [...GUEST_PLACE_STATUSES] },
          profile: gone,
          stream: { status: 'LIVE' },
        },
        select: { streamId: true, profileId: true },
      });
      for (const place of places) {
        try {
          await this.takeGuestOff(
            place.streamId,
            place.profileId,
            'REMOVED',
            'disconnect',
          );
        } catch (error: unknown) {
          this.logger.error(
            `Could not take a sanctioned guest off broadcast ${place.streamId}: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
    } catch (error: unknown) {
      this.logger.error(
        `Could not end the broadcasts of a sanctioned host: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  // Bounded, not paginated: concurrent live streams are
  // self-limiting in practice, unlike a growing social history, so a safety
  // cap is proportionate here rather than full cursor pagination.
  async getActiveStreams(viewerProfileId?: string) {
    const streams = await this.prisma.liveStream.findMany({
      // Hosts in a block relation with the viewer are hidden.
      where: {
        status: 'LIVE',
        host: {
          ...(await visibleToViewerWhere(this.prisma, viewerProfileId)),
          AND: [HOST_SHOWN_WHERE()],
        },
        // Who each live is for: a practice is never listed.
        AND: [
          listedForViewer(
            viewerProfileId,
            await getBlockedProfileIds(this.prisma, viewerProfileId),
          ),
        ],
      },
      select: {
        ...LIVE_ANSWER,
        host: {
          select: { id: true, username: true, avatar: true },
        },
        guests: GUESTS_WITH_PLACE,
      },
      orderBy: { startedAt: 'desc' },
      take: 200,
    });

    return streams.map(({ guests, ...stream }) => ({
      ...stream,
      host: this.mapStreamHost(stream.host),
      ...this.guestsAnswer(
        guests,
        !!viewerProfileId && stream.hostId === viewerProfileId,
      ),
    }));
  }

  async getStream(streamId: string, viewerProfileId?: string) {
    const stream = await this.prisma.liveStream.findUnique({
      where: { id: streamId },
      select: {
        ...LIVE_ANSWER,
        host: {
          select: {
            id: true,
            username: true,
            avatar: true,
            ...HOST_SHOWN_SELECT,
          },
        },
        guests: {
          ...GUESTS_WITH_PLACE,
          select: { ...GUESTS_WITH_PLACE.select, invitedAt: true },
        },
        recordingStatus: true,
      },
    });

    if (
      !stream ||
      !hostShown(stream.host) ||
      (await isBlockedEitherWay(this.prisma, viewerProfileId, stream.hostId)) ||
      !(await canWatchStream(this.prisma, stream, viewerProfileId))
    )
      throw streamNotFound();

    const { guests, recordingStatus, ...rest } = stream;
    // The invite this Profile has still to answer, for whoever was not on
    // the live's screen when it was sent. Only their own: that someone else
    // is invited is between that person and the host. One they could not
    // accept, for a block with another of the guests, is not shown.
    let invited =
      viewerProfileId && stream.status === 'LIVE'
        ? guests.find(
            (guest) =>
              guest.profileId === viewerProfileId && guest.status === 'INVITED',
          )
        : undefined;
    if (
      invited &&
      (await this.blockedWithAnyOf(
        this.prisma,
        invited.profileId,
        guests
          .map((guest) => guest.profileId)
          .filter((id) => id !== viewerProfileId),
      ))
    ) {
      invited = undefined;
    }
    return {
      ...rest,
      host: this.mapStreamHost(stream.host),
      ...this.guestsAnswer(
        guests,
        !!viewerProfileId && stream.hostId === viewerProfileId,
      ),
      invitation: invited
        ? {
            invitedAt: invited.invitedAt,
            recorded: this.isRecorded(recordingStatus),
          }
        : null,
    };
  }

  // Whether whoever goes on air in a live is recorded, as they are while its
  // host is: told with the invitation, before it is answered.
  private isRecorded(status: LiveRecordingStatus): boolean {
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
    await this.assertLiveEnabled();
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
    await this.assertLiveEnabled();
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
      profileIds.map((id) => this.recording.removeFromRoom(streamId, id)),
    );
  }

  // Whether a Profile is in a block, either way, with any of the others.
  private async blockedWithAnyOf(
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

  /**
   * A block was just made between two Profiles, whoever blocked whom:
   * - a live that one of them hosts is over for the other, watching it,
   *   invited to it or on air in it;
   * - a live where one of them is a guest on air is hidden from the other, as
   *   it is from those in a block with a guest who goes on air, unless the
   *   other is a guest of it too;
   * - an invite to a live where both are guests can no longer be accepted, so
   *   whoever has not answered theirs stops being shown it.
   * Two who only watch the same live go on watching it. Called without being
   * waited for by the one who blocks; never throws.
   */
  async hideOnBlock(profileA: string, profileB: string): Promise<void> {
    await Promise.all([
      this.partGuests(profileA, profileB),
      this.takeOutOfLivesOf(profileA, profileB),
      this.takeOutOfLivesOf(profileB, profileA),
    ]);
  }

  // Takes a Profile out of the lives another hosts now: first out of what
  // the server holds, so the live service cannot keep them in by not
  // answering; then off its guests, so that they cannot come back to the
  // video as one; then out of the video. What they wrote stays. Never throws.
  private async takeOutOfLivesOf(hostId: string, profileId: string) {
    try {
      const lives = await this.prisma.liveStream.findMany({
        where: { hostId, status: 'LIVE' },
        select: { id: true },
      });
      for (const { id } of lives) {
        const wasIn = await this.gateway.leaveLiveRoom(profileId, id);
        const wasGuest = await this.takeGuestOff(
          id,
          profileId,
          'REMOVED',
          'disconnect',
        ).catch((error: unknown) => {
          this.logger.warn(
            `Could not take a blocked guest off stream ${id}: ${error instanceof Error ? error.message : String(error)}`,
          );
          return false;
        });
        // A guest knows of the live without being in its room.
        if (wasGuest && !wasIn) {
          this.gateway.server
            .to(`user:${profileId}`)
            .emit('live:unavailable', { streamId: id });
        }
        await this.recording.removeFromRoom(id, profileId);
      }
    } catch (error: unknown) {
      this.logger.warn(
        `Could not take a blocked Profile out of the lives of a host: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  // The lives where one of the two is a guest and neither is the host. A
  // place stays as it is, on air or invited: the host is not told of a block
  // that is not theirs. Never throws.
  private async partGuests(profileA: string, profileB: string) {
    try {
      const places = await this.prisma.liveGuest.findMany({
        where: {
          status: { in: [...GUEST_PLACE_STATUSES] },
          profileId: { in: [profileA, profileB] },
          stream: { status: 'LIVE' },
        },
        select: {
          streamId: true,
          profileId: true,
          status: true,
          stream: {
            select: {
              hostId: true,
              guests: {
                where: { status: { in: [...GUEST_PLACE_STATUSES] } },
                select: { profileId: true },
              },
            },
          },
        },
      });
      await Promise.allSettled(
        places.flatMap(({ streamId, profileId, status, stream }) => {
          const other = profileId === profileA ? profileB : profileA;
          if (stream.hostId === other) return [];
          const bothGuests = stream.guests.some(
            (guest) => guest.profileId === other,
          );
          if (bothGuests && status === 'INVITED') {
            this.gateway.server
              .to(`user:${profileId}`)
              .emit('live:guest_invite_withdrawn', { streamId });
          }
          return !bothGuests && status === 'ON_AIR'
            ? [this.hideLiveFrom(streamId, other)]
            : [];
        }),
      );
    } catch (error: unknown) {
      this.logger.warn(
        `Could not hide the lives of a new block: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /**
   * Hides a live from one Profile: their connections in its room for
   * comments are told it is unavailable and leave it; and they are taken out
   * of the video room by their watching identity, the Profile's id, so
   * another Profile of the same person stays.
   */
  private async hideLiveFrom(streamId: string, profileId: string) {
    await this.gateway.leaveLiveRoom(profileId, streamId);
    await this.recording.removeFromRoom(streamId, profileId);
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
  private async takeGuestOff(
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
        await this.recording.removeFromRoom(streamId, profileId);
      } else {
        await this.recording.stopPublishing(streamId, profileId);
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
