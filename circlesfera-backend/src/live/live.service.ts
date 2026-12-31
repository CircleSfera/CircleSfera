import {
  DEFAULT_LIVE_AUDIENCE,
  ErrorCode,
  type UserSessionTerminateEvent,
} from '@circlesfera/shared';
import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { type LiveAudience, type Prisma } from '@prisma/client';
import { AppException } from '../common/errors/app.exception.js';
import { isBlockedEitherWay } from '../common/policies/block.policy.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { SystemSettingsService } from '../system-settings/system-settings.service.js';
import { HOST_SHOWN_WHERE, LIVE_ANSWER } from './live-answers.js';
import {
  canWatchStream,
  HOST_SHOWN_SELECT,
  hostShown,
} from './live-audience.js';
import { assertLiveEnabled } from './live-enabled.js';
import { GUEST_PLACE_STATUSES } from './live-guest.policy.js';
import { LiveGuestsService } from './live-guests.service.js';
import { LiveKitTokenService } from './live-kit-token.service.js';
import { LiveRoomsService } from './live-rooms.service.js';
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

const scheduledLiveNotFound = () =>
  AppException.NotFound(
    ErrorCode.SCHEDULED_LIVE_NOT_FOUND,
    'Scheduled live not found',
  );

// A host's live: its start and its end, also when staff sanction the host, and the
// key to watch it.
@Injectable()
export class LiveService {
  private readonly logger = new Logger(LiveService.name);

  /** Serializes concurrent stream-start operations per host. */
  private readonly startStreamInFlight = new Map<string, Promise<any>>();

  constructor(
    private readonly guests: LiveGuestsService,
    private readonly prisma: PrismaService,
    private readonly systemSettings: SystemSettingsService,
    private readonly liveKitTokenService: LiveKitTokenService,
    private readonly recording: LiveRecordingService,
    private readonly rooms: LiveRoomsService,
  ) {}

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
    await assertLiveEnabled(this.systemSettings);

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
          await this.rooms.closeRoom(id);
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
    await assertLiveEnabled(this.systemSettings);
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
      await this.rooms.closeRoom(stream.id);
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
          await this.rooms.closeRoom(stream.id);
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
          await this.guests.takeGuestOff(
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
}
