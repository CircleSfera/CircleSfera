import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { PrismaService } from '../prisma/prisma.service.js';
import { LiveService } from './live.service.js';
import { LiveRecordingService } from './recording/live-recording.service.js';

/**
 * How long a host may be out of their live's room before it ends. Longer
 * than their app tries to come back after losing the connection, about three
 * minutes on the worst of networks: past it, it has left the live for good.
 */
export const HOST_MISSING_MS = 4 * 60 * 1000;
/**
 * How far apart two looks may be to say that a host was missing all along.
 * With more time between them, unseen, the count starts again.
 */
export const LOOKS_APART_MS = 90 * 1000;
/** How many hosts are looked for at once: one gone takes seconds to say. */
const AT_ONCE = 10;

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
  // The hosts seen missing, by live: since when, and when last seen so. Kept
  // by each server for itself: one that starts begins to count again.
  private readonly missing = new Map<string, { since: Date; seen: Date }>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly live: LiveService,
    private readonly recording: LiveRecordingService,
  ) {}

  /**
   * Looks for the host of each live in its room, as the live service tells.
   * The live of one missing in every look for HOST_MISSING_MS ends, as if
   * they had ended it. When the live service does not answer nothing is
   * known, and nothing ends.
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
        select: { id: true, hostId: true },
        orderBy: { startedAt: 'asc' },
      });
      const onAir = new Set(lives.map(({ id }) => id));
      for (const id of this.missing.keys()) {
        if (!onAir.has(id)) this.missing.delete(id);
      }
      if (lives.length === 0) return 0;
      const rooms = await this.recording.openRooms();
      if (!rooms) return 0;
      for (let from = 0; from < lives.length; from += AT_ONCE) {
        const looks = lives
          .slice(from, from + AT_ONCE)
          .map((live) => this.checkSafely(live, rooms, now));
        ended += (await Promise.all(looks)).filter(Boolean).length;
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

  // One that cannot be looked for leaves the others to be.
  private async checkSafely(
    live: { id: string; hostId: string },
    rooms: Set<string>,
    now: Date,
  ): Promise<boolean> {
    try {
      return await this.checkOne(live, rooms, now);
    } catch (error: unknown) {
      this.logger.warn(
        `The host of stream ${live.id} could not be looked for: ${errorText(error)}`,
      );
      return false;
    }
  }

  private async checkOne(
    { id, hostId }: { id: string; hostId: string },
    rooms: Set<string>,
    now: Date,
  ): Promise<boolean> {
    const isIn = rooms.has(id)
      ? await this.recording.isInRoom(id, hostId)
      : false;
    if (isIn === null) return false;
    if (isIn) {
      this.missing.delete(id);
      return false;
    }
    const before = this.missing.get(id);
    const isSameAbsence =
      before && now.getTime() - before.seen.getTime() <= LOOKS_APART_MS;
    const since = isSameAbsence ? before.since : now;
    this.missing.set(id, { since, seen: now });
    if (now.getTime() - since.getTime() < HOST_MISSING_MS) return false;
    const { endedCount } = await this.live.endStream(hostId, id);
    if (endedCount === 0) return false;
    this.logger.log(`Stream ${id} ended: its host was gone`);
    return true;
  }
}
