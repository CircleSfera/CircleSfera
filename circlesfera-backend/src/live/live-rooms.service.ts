import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { type Room, ServerError } from 'livekit-server-sdk';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  canEnterStreamRoom,
  HOST_SHOWN_SELECT,
  hostShown,
} from './live-audience.js';
import {
  alreadyStopped,
  errorText,
  inTime,
  ROOMS_ANSWER_MS,
} from './live-media-answers.js';
import { LiveMediaServer } from './live-media-server.service.js';

// How long the live service is given to look for someone in a room. It asks
// their connection three times, a second each, before it says that nobody answers.
const PERSON_ANSWER_MS = 7000;
// What a broadcast that ends has to stop its recording and close its room
// itself, before the room counts as left open.
const ROOM_CLOSING_MS = 30_000;
// How long is waited before asking again, and once more, for someone the live
// service did not take out of a room.
export const REMOVAL_AGAIN_MS = [2_000, 10_000];
// How far back a block is looked at to find someone it did not take out of a
// room: long past the tries above, and as long as the tokens the live service
// hands to those connected.
export const RECENT_BLOCK_MS = 10 * 60 * 1000;

// The rooms of the lives on the live service: who is in them, taking someone out,
// and closing them when the live ends or was left open.
@Injectable()
export class LiveRoomsService {
  private readonly logger = new Logger(LiveRoomsService.name);

  constructor(
    private readonly server: LiveMediaServer,
    private readonly prisma: PrismaService,
  ) {}

  /**
   * The names of the rooms open at the live service now (a broadcast's room
   * is named by its id), or null when the live service is not set up or did
   * not answer within ROOMS_ANSWER_MS. Never throws.
   */
  async openRooms(): Promise<Set<string> | null> {
    const rooms = await this.readRooms();
    return rooms && new Set(rooms.map((room) => room.name));
  }

  /**
   * How many times someone on screen is sent to someone else in their room
   * now, over every room: what fills the live service. Null when it could not
   * be read. Never throws.
   */
  async peopleSent(): Promise<number | null> {
    const rooms = await this.readRooms();
    return (
      rooms?.reduce(
        (sent, { numParticipants, numPublishers }) =>
          sent + numPublishers * Math.max(0, numParticipants - 1),
        0,
      ) ?? null
    );
  }

  private async readRooms(): Promise<Room[] | null> {
    const [key, secret] = this.server.credentials();
    if (!key || !secret || !this.server.apiUrl()) return null;
    try {
      return await inTime(this.server.rooms().listRooms(), ROOMS_ANSWER_MS);
    } catch (error: unknown) {
      this.logger.warn(
        `The live service's rooms could not be read: ${errorText(error)}`,
      );
      return null;
    }
  }

  /**
   * Whether a Profile is connected to a broadcast's room now, or null when
   * the live service did not answer within PERSON_ANSWER_MS. Never throws.
   *
   * Asked with a change of nothing, which their own connection answers. The
   * list of those in the room is a copy the live service keeps: one it was
   * stopped without clearing still names whoever was there.
   */
  async isInRoom(streamId: string, identity: string): Promise<boolean | null> {
    try {
      await inTime(
        this.server.rooms().updateParticipant(streamId, identity, {}),
        PERSON_ANSWER_MS,
      );
      return true;
    } catch (error: unknown) {
      // Not in the room, or in the copy only, with no connection to answer.
      if (
        error instanceof ServerError &&
        (error.code === 'not_found' || error.code === 'unavailable')
      ) {
        return false;
      }
      this.logger.warn(
        `Who is in the room of stream ${streamId} could not be read: ${errorText(error)}`,
      );
      return null;
    }
  }

  /**
   * Takes one participant out of a broadcast's room at the live service,
   * the broadcast going on for the others. One already gone counts as taken
   * out; any other failure is logged and asked again a little later, if they
   * may still not be in it, while the caller goes on.
   *
   * It revokes no token. The live service we run ignores the option of its
   * library to do so, and the default the library tells of: the token they
   * hold, and the newer ones it hands to those connected, let them back in
   * until they pass. One who comes back is taken out again as the live
   * service tells of their arrival, and one allowed again comes in at once.
   */
  async removeFromRoom(streamId: string, identity: string): Promise<void> {
    if (await this.tryRemoving(streamId, identity)) return;
    void this.removeLater(streamId, identity);
  }

  private async tryRemoving(
    streamId: string,
    identity: string,
  ): Promise<boolean> {
    try {
      await this.server.rooms().removeParticipant(streamId, identity);
      return true;
    } catch (error: unknown) {
      if (alreadyStopped(error)) return true;
      this.logger.warn(
        `Could not take ${identity} out of the room of stream ${streamId}: ${errorText(error)}`,
      );
      return false;
    }
  }

  private async removeLater(streamId: string, identity: string) {
    for (const wait of REMOVAL_AGAIN_MS) {
      await new Promise((done) => {
        setTimeout(done, wait).unref();
      });
      if (!(await this.mustBeOut(streamId, identity))) return;
      if (await this.tryRemoving(streamId, identity)) return;
    }
  }

  // Whether a Profile may not be in a broadcast's room now: one that may not
  // be seen any more (banned, suspended, its account closed), or that may not
  // watch the broadcast. With no answer, `withNoAnswer`: true for one who was
  // asked out a moment ago.
  private async mustBeOut(
    streamId: string,
    profileId: string,
    withNoAnswer = true,
  ): Promise<boolean> {
    try {
      const profile = await this.prisma.profile.findUnique({
        where: { id: profileId },
        select: HOST_SHOWN_SELECT,
      });
      return (
        !profile ||
        !hostShown(profile) ||
        !(await canEnterStreamRoom(this.prisma, streamId, profileId))
      );
    } catch {
      return withNoAnswer;
    }
  }

  /**
   * Takes out of the open rooms whoever a recent block keeps out and is still
   * in one: those no try took out. The blocks of the hosts and of the guests
   * on air are read, almost always none that recent; only for one is its
   * person asked out, whether in the room or not, so it costs the same
   * however many are watching. Never throws.
   */
  private async takeOutBlocked(open: Set<string>, now: Date): Promise<void> {
    try {
      const streams = await this.prisma.liveStream.findMany({
        where: { id: { in: [...open] }, status: 'LIVE' },
        select: {
          id: true,
          hostId: true,
          guests: { where: { status: 'ON_AIR' }, select: { profileId: true } },
        },
      });
      const onAir = streams.map(({ id, hostId, guests }) => ({
        id,
        hostId,
        people: new Set([hostId, ...guests.map(({ profileId }) => profileId)]),
      }));
      const everyone = [...new Set(onAir.flatMap(({ people }) => [...people]))];
      if (everyone.length === 0) return;
      const blocks = await this.prisma.block.findMany({
        where: {
          createdAt: { gte: new Date(now.getTime() - RECENT_BLOCK_MS) },
          OR: [
            { blockerId: { in: everyone } },
            { blockedId: { in: everyone } },
          ],
        },
        select: { blockerId: true, blockedId: true },
      });
      for (const { id, hostId, people } of onAir) {
        const others = new Set(
          blocks.flatMap(({ blockerId, blockedId }) => [
            ...(people.has(blockerId) ? [blockedId] : []),
            ...(people.has(blockedId) ? [blockerId] : []),
          ]),
        );
        others.delete(hostId);
        for (const identity of others) {
          // Not one unblocked since, nor a guest of a block between guests.
          // With no answer they are left for the next time.
          if (await this.mustBeOut(id, identity, false)) {
            await this.tryRemoving(id, identity);
          }
        }
      }
    } catch (error: unknown) {
      this.logger.warn(
        `Those a block keeps out could not be looked for: ${errorText(error)}`,
      );
    }
  }

  /**
   * Takes away one participant's right to publish in a broadcast's room, so
   * their camera and microphone stop for everyone while they may go on
   * watching. One no longer there counts as done; any other failure is
   * logged and the caller goes on.
   */
  async stopPublishing(streamId: string, identity: string): Promise<void> {
    try {
      await this.server.rooms().updateParticipant(streamId, identity, {
        permission: {
          canPublish: false,
          canPublishData: true,
          canSubscribe: true,
        },
      });
    } catch (error: unknown) {
      if (alreadyStopped(error)) return;
      this.logger.warn(
        `Could not stop ${identity} publishing in the room of stream ${streamId}: ${errorText(error)}`,
      );
    }
  }

  /**
   * Closes a broadcast's room at the live service, so whoever is still in it,
   * host and viewers, is taken out at once. A room already gone counts as
   * closed; any other failure is logged and the caller goes on, as
   * `closeRoomsLeftOpen` tries again.
   */
  async closeRoom(streamId: string): Promise<void> {
    try {
      await this.server.rooms().deleteRoom(streamId);
    } catch (error: unknown) {
      if (alreadyStopped(error)) return;
      this.logger.warn(
        `Could not close the room of stream ${streamId}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /**
   * Closes the rooms still open of broadcasts that are over, at most a minute
   * after they ended: one the live service did not close when it was asked
   * would leave whoever is in it on air. Then takes out of the others whoever
   * a recent block keeps out. Read from the rooms themselves, so it needs no
   * memory of what failed. A room of no known broadcast is left alone. Never
   * throws.
   */
  @Cron(CronExpression.EVERY_30_SECONDS)
  async closeRoomsLeftOpen(now: Date = new Date()): Promise<number> {
    const open = await this.openRooms();
    if (!open?.size) return 0;
    const closed = await this.closeRoomsOver(open, now);
    await this.takeOutBlocked(open, now);
    return closed;
  }

  private async closeRoomsOver(open: Set<string>, now: Date): Promise<number> {
    try {
      const over = await this.prisma.liveStream.findMany({
        where: {
          id: { in: [...open] },
          status: 'ENDED',
          endedAt: { lt: new Date(now.getTime() - ROOM_CLOSING_MS) },
        },
        select: { id: true },
      });
      for (const { id } of over) await this.closeRoom(id);
      return over.length;
    } catch (error: unknown) {
      this.logger.warn(
        `The rooms left open could not be closed: ${errorText(error)}`,
      );
      return 0;
    }
  }
}
