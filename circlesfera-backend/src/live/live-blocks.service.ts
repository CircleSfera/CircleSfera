import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { AppGateway } from '../socket/app.gateway.js';
import { GUEST_PLACE_STATUSES } from './live-guest.policy.js';
import { LiveGuestsService } from './live-guests.service.js';
import { LiveRecordingService } from './recording/live-recording.service.js';

// What a block just made does to the lives on air now.
@Injectable()
export class LiveBlocksService {
  private readonly logger = new Logger(LiveBlocksService.name);

  constructor(
    private readonly guests: LiveGuestsService,
    private readonly prisma: PrismaService,
    private readonly gateway: AppGateway,
    private readonly recording: LiveRecordingService,
  ) {}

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
        const wasGuest = await this.guests
          .takeGuestOff(id, profileId, 'REMOVED', 'disconnect')
          .catch((error: unknown) => {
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
}
