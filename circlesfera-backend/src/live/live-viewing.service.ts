import { Injectable } from '@nestjs/common';
import {
  getBlockedProfileIds,
  isBlockedEitherWay,
  visibleToViewerWhere,
} from '../common/policies/block.policy.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  GUESTS_WITH_PLACE,
  type GuestRow,
  guestView,
  HOST_SHOWN_WHERE,
  LIVE_ANSWER,
  streamNotFound,
} from './live-answers.js';
import {
  canWatchStream,
  HOST_SHOWN_SELECT,
  hostShown,
  listedForViewer,
} from './live-audience.js';
import { LiveGuestsService } from './live-guests.service.js';

// What whoever may watch is answered: the list of the lives on air, and a live
// by its id, also once it ended.
@Injectable()
export class LiveViewingService {
  constructor(
    private readonly guests: LiveGuestsService,
    private readonly prisma: PrismaService,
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
      (await this.guests.blockedWithAnyOf(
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
            recorded: this.guests.isRecorded(recordingStatus),
          }
        : null,
    };
  }
}
