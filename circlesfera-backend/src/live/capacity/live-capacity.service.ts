import { Injectable, Logger } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service.js';
import { JOIN_TOKEN_TTL_SECONDS } from '../live-kit-token.service.js';
import { LiveRoomsService } from '../live-rooms.service.js';
import { LiveRecordingService } from '../recording/live-recording.service.js';

/**
 * How long a live just started counts as on air before its room is open at
 * the live service: as long as the host's join token is valid (they may join at
 * any moment of it), and a minute more for the join itself.
 */
export const ROOM_GRACE_MS = JOIN_TOKEN_TTL_SECONDS * 1000 + 60 * 1000;

/**
 * When the live service cannot be asked, the lives marked on air that still
 * count: those started in the last 6 hours. Long enough for most lives, and
 * short enough that those left marked on air by a host who never ended them
 * do not pile up in the count.
 */
export const UNREAD_ROOMS_WINDOW_MS = 6 * 60 * 60 * 1000;

/**
 * How long one reading of the live service's rooms answers the Operations
 * page.
 */
export const ROOMS_CACHE_MS = 5 * 1000;

/** The lives on air and the recordings running, for the Operations page. */
export interface LiveCapacityReport {
  generatedAt: string;
  lives: {
    onAir: number;
    // Marked on air but with no room at the live service: their host left
    // without ending them. They do not count. 0 when the rooms could not
    // be read.
    withoutRoom: number;
    // False when the live service could not be asked: the lives marked on
    // air in the last UNREAD_ROOMS_WINDOW_MS are counted.
    roomsRead: boolean;
  };
  recordings: { running: number; enabled: boolean };
}

/** What fills the live service and the recorder, for the alerts. */
export interface LiveLoad {
  // Each is null when it could not be read.
  peopleSent: number | null;
  tracksRecorded: number | null;
}

/**
 * How many lives and recordings run now on CircleSfera's own live server,
 * for staff. Nothing is refused by these counts.
 */
@Injectable()
export class LiveCapacityService {
  private readonly logger = new Logger(LiveCapacityService.name);
  // One reading of the rooms, shared by every caller while it is under
  // ROOMS_CACHE_MS old, answered or not: callers never pile up on a live
  // service that is slow (each reading gives up after 3 seconds).
  private roomsRead?: { at: number; rooms: Promise<Set<string> | null> };

  constructor(
    private readonly prisma: PrismaService,
    private readonly recording: LiveRecordingService,
    private readonly rooms: LiveRoomsService,
  ) {}

  // The rooms read a moment ago.
  private recentRooms(now: number): Promise<Set<string> | null> {
    if (!this.roomsRead || now - this.roomsRead.at >= ROOMS_CACHE_MS) {
      this.roomsRead = { at: now, rooms: this.rooms.openRooms() };
    }
    return this.roomsRead.rooms;
  }

  /**
   * Which lives marked on air count, from the rooms open at the live
   * service: those whose room is open, and those started within
   * ROOM_GRACE_MS. A live whose room is gone (its host's app was closed
   * without ending it) does not. When the live service could not be asked,
   * those started within UNREAD_ROOMS_WINDOW_MS.
   */
  onAirWhere(
    rooms: Set<string> | null,
    now: Date = new Date(),
  ): { where: Prisma.LiveStreamWhereInput; roomsRead: boolean } {
    const since = (ms: number) => new Date(now.getTime() - ms);
    if (!rooms) {
      this.logger.warn(
        'Lives counted without the live service: those started in the last 6 hours',
      );
      return {
        where: {
          status: 'LIVE',
          startedAt: { gte: since(UNREAD_ROOMS_WINDOW_MS) },
        },
        roomsRead: false,
      };
    }
    return {
      where: {
        status: 'LIVE',
        OR: [
          { id: { in: [...rooms] } },
          { startedAt: { gte: since(ROOM_GRACE_MS) } },
        ],
      },
      roomsRead: true,
    };
  }

  /**
   * What the lives and their recordings take now. One that cannot be read
   * does not lose the other. Never throws.
   */
  async load(): Promise<LiveLoad> {
    const [peopleSent, tracksRecorded] = await Promise.all([
      this.rooms.peopleSent(),
      this.recording.tracksRecorded(),
    ]);
    return { peopleSent, tracksRecorded };
  }

  /** The counts, for staff. */
  async report(): Promise<LiveCapacityReport> {
    const now = new Date();
    const rooms = await this.recentRooms(now.getTime());
    const { where, roomsRead } = this.onAirWhere(rooms, now);
    const enabled = this.recording.isEnabled();
    const [onAir, marked, running] = await Promise.all([
      this.prisma.liveStream.count({ where }),
      this.prisma.liveStream.count({ where: { status: 'LIVE' } }),
      this.recording.recordingsRunning(),
    ]);
    return {
      generatedAt: new Date().toISOString(),
      lives: {
        onAir,
        // Only known from the rooms: when they could not be read, the lives
        // left out are those older than UNREAD_ROOMS_WINDOW_MS, whose rooms
        // nobody knows, and none is said to have no room.
        withoutRoom: roomsRead ? Math.max(0, marked - onAir) : 0,
        roomsRead,
      },
      recordings: { running, enabled },
    };
  }
}
