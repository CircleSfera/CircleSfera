import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { PrismaService } from '../prisma/prisma.service.js';
import { LiveService } from './live.service.js';
import { LiveRecordingService } from './recording/live-recording.service.js';

/**
 * How long a host may be out of their live's room before it ends. Longer
 * than their app tries to come back after losing the connection: past it, it
 * has left the live for good.
 */
export const HOST_MISSING_MS = 2 * 60 * 1000;

const errorText = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/**
 * Ends the lives whose host is gone without ending them: the browser was
 * closed, the phone ran out of battery, the connection was lost for good.
 * Nobody else would, and they would be shown as on air to everyone.
 */
@Injectable()
export class LiveHostPresenceService {
  private readonly logger = new Logger(LiveHostPresenceService.name);
  // One round at a time on this server, however slow the live service is.
  private checking = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly live: LiveService,
    private readonly recording: LiveRecordingService,
  ) {}

  /**
   * Looks for the host of each live in its room, as the live service tells.
   * One seen missing is noted with the time, and their live ends, as if they
   * had ended it, when they are still missing HOST_MISSING_MS later. When
   * the live service does not answer nothing is known, and nothing changes.
   * Returns how many lives ended. Never throws.
   */
  @Cron(CronExpression.EVERY_30_SECONDS)
  async endLivesWithoutHost(now: Date = new Date()): Promise<number> {
    if (this.checking) return 0;
    this.checking = true;
    let ended = 0;
    try {
      const lives = await this.prisma.liveStream.findMany({
        where: { status: 'LIVE' },
        select: { id: true, hostId: true, hostMissingSince: true },
        orderBy: { startedAt: 'asc' },
      });
      if (lives.length === 0) return 0;
      const rooms = await this.recording.openRooms();
      if (!rooms) return 0;
      for (const live of lives) {
        try {
          if (await this.checkOne(live, rooms, now)) ended++;
        } catch (error: unknown) {
          this.logger.warn(
            `The host of stream ${live.id} could not be looked for: ${errorText(error)}`,
          );
        }
      }
    } catch (error: unknown) {
      this.logger.error(
        `Looking for lives without their host stopped: ${errorText(error)}`,
      );
    } finally {
      this.checking = false;
    }
    return ended;
  }

  private async checkOne(
    live: { id: string; hostId: string; hostMissingSince: Date | null },
    rooms: Set<string>,
    now: Date,
  ): Promise<boolean> {
    const { id, hostId, hostMissingSince: since } = live;
    const isIn = rooms.has(id)
      ? await this.recording.isInRoom(id, hostId)
      : false;
    if (isIn === null) return false;
    if (isIn || !since) {
      if (isIn && !since) return false;
      await this.prisma.liveStream.updateMany({
        where: { id, status: 'LIVE' },
        data: { hostMissingSince: isIn ? null : now },
      });
      return false;
    }
    if (now.getTime() - since.getTime() < HOST_MISSING_MS) return false;
    const { endedCount } = await this.live.endStream(hostId, id);
    if (endedCount === 0) return false;
    this.logger.log(`Stream ${id} ended: its host was gone`);
    return true;
  }
}
