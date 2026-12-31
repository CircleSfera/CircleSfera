import { Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { type WebhookEvent, WebhookReceiver } from 'livekit-server-sdk';
import { isBlockedEitherWay } from '../common/policies/block.policy.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { canWatchStream, type StreamAudienceFields } from './live-audience.js';
import { LiveRoomsService } from './live-rooms.service.js';
import { LiveRecordingService } from './recording/live-recording.service.js';

/**
 * A person in a room, as the live service tells the kind of a participant
 * (its protocol's ParticipantInfo.Kind STANDARD). The recorder and other
 * services join as other kinds, and are never taken out.
 */
const PERSON_PARTICIPANT = 0;

/** The events of the live service that can let someone in the room. */
const ENTRY_EVENTS: ReadonlySet<string> = new Set([
  'participant_joined',
  'track_published',
]);

/**
 * Keeps a live's video room to those allowed in it, as the live service
 * tells of each arrival. A join token stays valid for minutes, so someone
 * taken off the air, or from whom the live was hidden, could come back with
 * the token they already hold:
 * - one who may publish but is neither the host nor a guest on air keeps
 *   watching, without the right to publish;
 * - one in a block with the host or a guest on air, or who may no longer
 *   watch the live's audience, is taken out of the room.
 *
 * What the host or a guest on air begins to send is recorded from then on,
 * when the live is recorded.
 */
@Injectable()
export class LiveRoomWebhookService {
  private readonly logger = new Logger(LiveRoomWebhookService.name);
  private receiver?: WebhookReceiver;

  constructor(
    private readonly config: ConfigService,
    private readonly prisma: PrismaService,
    private readonly recording: LiveRecordingService,
    private readonly rooms: LiveRoomsService,
  ) {}

  // The live service signs each event with the same key and secret the
  // backend uses to call it.
  private webhookReceiver(): WebhookReceiver {
    if (!this.receiver) {
      const key = this.config.get<string>('LIVEKIT_API_KEY');
      const secret = this.config.get<string>('LIVEKIT_API_SECRET');
      if (!key || !secret) {
        // Said in the log: without it nobody is kept out of the rooms.
        this.logger.warn(
          'Live events refused: the live service key is not set',
        );
        throw new UnauthorizedException('Live events are not configured');
      }
      this.receiver = new WebhookReceiver(key, secret);
    }
    return this.receiver;
  }

  /**
   * Reads an event the live service sent, checking its signature against
   * the exact bytes received, and acts on it. One not signed is refused.
   */
  async receive(rawBody: Buffer, authorization?: string): Promise<void> {
    let event: WebhookEvent;
    try {
      event = await this.webhookReceiver().receive(
        rawBody.toString('utf8'),
        authorization,
      );
    } catch (error: unknown) {
      if (error instanceof UnauthorizedException) throw error;
      throw new UnauthorizedException('Live event not signed');
    }
    await this.enforce(event);
  }

  /** What an event of someone arriving asks for; any other event, nothing. */
  async enforce(event: WebhookEvent): Promise<void> {
    if (!ENTRY_EVENTS.has(event.event)) return;
    const streamId = event.room?.name;
    const profileId = event.participant?.identity;
    if (!streamId || !profileId) return;
    if (
      (event.participant?.kind ?? PERSON_PARTICIPANT) !== PERSON_PARTICIPANT
    ) {
      return;
    }

    const stream = await this.prisma.liveStream.findUnique({
      where: { id: streamId },
      select: {
        id: true,
        status: true,
        hostId: true,
        audience: true,
        guests: { where: { status: 'ON_AIR' }, select: { profileId: true } },
      },
    });
    // A live that ended, or none: the room is closed with it.
    if (stream?.status !== 'LIVE') return;
    if (profileId === stream.hostId) {
      this.record(stream.id, profileId, event);
      return;
    }

    const onAir = stream.guests.some((guest) => guest.profileId === profileId);
    if (await this.mayNotBeIn(stream, profileId, onAir)) {
      this.logger.log(`Took a Profile out of the room of stream ${stream.id}`);
      await this.rooms.removeFromRoom(stream.id, profileId);
      return;
    }
    if (onAir) {
      this.record(stream.id, profileId, event);
      return;
    }
    if (event.participant?.permission?.canPublish) {
      this.logger.log(
        `Took the right to publish from a Profile in stream ${stream.id}`,
      );
      await this.rooms.stopPublishing(stream.id, profileId);
    }
  }

  // Not waited for: the live goes on whether or not the recorder has started.
  private record(streamId: string, profileId: string, event: WebhookEvent) {
    if (event.event !== 'track_published' || !event.track) return;
    void this.recording.recordTrack(streamId, profileId, event.track);
  }

  // A block with the host keeps out anyone, a guest on air too, whose place
  // may not have been taken from them yet. Anyone else who is on air may be
  // in it; the others, as the live's audience allows, which also keeps out
  // one in a block with a guest on air.
  private async mayNotBeIn(
    stream: StreamAudienceFields,
    profileId: string,
    onAir: boolean,
  ): Promise<boolean> {
    if (await isBlockedEitherWay(this.prisma, profileId, stream.hostId)) {
      return true;
    }
    return !onAir && !(await canWatchStream(this.prisma, stream, profileId));
  }
}
