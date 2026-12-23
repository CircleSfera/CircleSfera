import type { LiveChatAuthor } from '@circlesfera/shared';
import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  canEnterStreamRoom,
  isKeptOutByBlock,
} from '../../live/live-audience.js';
import {
  isStreamHost,
  isStreamHostOrOnAirGuest,
} from '../../live/live-authorization.js';
import { PrismaService } from '../../prisma/prisma.service.js';

/**
 * How many are watching a live, its host not among them, and whether that is
 * another number than the one before.
 */
export interface LiveWatching {
  viewerCount: number;
  changed: boolean;
}

@Injectable()
export class LiveRealtimeService {
  private readonly logger = new Logger(LiveRealtimeService.name);

  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  /** Whether this Profile may be in the room of this live. */
  canEnterRoom(streamId: string, profileId: string): Promise<boolean> {
    return canEnterStreamRoom(this.prisma, streamId, profileId);
  }

  /** Whether a block keeps this Profile out of this live, read again. */
  isKeptOut(streamId: string, profileId: string): Promise<boolean> {
    return isKeptOutByBlock(this.prisma, streamId, profileId);
  }

  /**
   * Whether this Profile is on the Elite Creator or Business plan, which is
   * what the plan reactions of a broadcast need.
   */
  async hasElitePlan(profileId: string): Promise<boolean> {
    const profile = await this.prisma.profile.findUnique({
      where: { id: profileId },
      select: { verificationLevel: true },
    });
    return (
      profile?.verificationLevel === 'ELITE' ||
      profile?.verificationLevel === 'BUSINESS'
    );
  }

  /**
   * How many watch a live, from the Profile of each connection in its room:
   * a Profile once, however many connections it has, and never the host. The
   * number is kept on the live, so the answers that carry it say the same as
   * the room is told. Null when it could not be known; never throws.
   */
  async setWatching(
    streamId: string,
    profileIds: Iterable<string>,
  ): Promise<LiveWatching | null> {
    try {
      const stream = await this.prisma.liveStream.findUnique({
        where: { id: streamId },
        select: { hostId: true },
      });
      if (!stream) return null;
      const watching = new Set(profileIds);
      watching.delete(stream.hostId);
      const viewerCount = watching.size;
      const { count } = await this.prisma.liveStream.updateMany({
        where: { id: streamId, viewerCount: { not: viewerCount } },
        data: { viewerCount },
      });
      return { viewerCount, changed: count > 0 };
    } catch (error) {
      this.logger.warn(
        `Failed to count who is watching ${streamId}: ${
          error instanceof Error ? error.message : 'Unknown'
        }`,
      );
      return null;
    }
  }

  /** Whether this Profile is the host of a live that is on air. */
  async isHostOnAir(streamId: string, profileId: string): Promise<boolean> {
    const stream = await this.prisma.liveStream.findUnique({
      where: { id: streamId },
      select: { hostId: true, status: true },
    });
    return stream?.status === 'LIVE' && isStreamHost(stream, profileId);
  }

  /**
   * Whether the given profile is the host of a stream, or a guest on air
   * in it.
   */
  async isStreamHostOrOnAirGuest(
    streamId: string,
    profileId: string,
  ): Promise<boolean> {
    if (!streamId || !profileId) return false;
    const stream = await this.prisma.liveStream.findUnique({
      where: { id: streamId },
      select: {
        hostId: true,
        guests: { where: { profileId }, select: { status: true } },
      },
    });
    if (!stream) return false;
    return isStreamHostOrOnAirGuest(
      stream,
      profileId,
      stream.guests[0]?.status,
    );
  }

  /**
   * Who a comment on a live is shown as: the Profile the person is using.
   */
  async getChatAuthor(profileId: string): Promise<LiveChatAuthor | null> {
    return this.prisma.profile.findUnique({
      where: { id: profileId },
      select: { id: true, username: true, avatar: true },
    });
  }
}
