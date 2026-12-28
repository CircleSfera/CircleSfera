import { Inject, Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service.js';

@Injectable()
export class SocketPresenceService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  /**
   * Retrieves presence room IDs for all profiles that the user follows.
   */
  async getFollowPresenceRooms(profileId: string): Promise<string[]> {
    // A Profile that restricts this one keeps its active status from it.
    const following = await this.prisma.follow.findMany({
      where: {
        followerId: profileId,
        following: { restricting: { none: { restrictedId: profileId } } },
      },
      select: { followingId: true },
    });
    return following.map((f) => `presence:${f.followingId}`);
  }

  /**
   * Sets a user's presence state to online. They are here now: a server that
   * stops without saying goodbye would otherwise lose that they came.
   */
  async setUserOnline(userId: string): Promise<void> {
    await this.prisma.user.update({
      where: { id: userId },
      data: { isOnline: true, lastSeenAt: new Date() },
    });
  }

  /**
   * Writes that these people are here now, for whoever stays connected all
   * day: otherwise only coming and leaving is written.
   */
  async setStillHere(userIds: string[]): Promise<void> {
    await this.prisma.user.updateMany({
      where: { id: { in: userIds } },
      data: { lastSeenAt: new Date() },
    });
  }

  /**
   * Sets a user's presence state to offline and updates their lastSeenAt timestamp.
   */
  async setUserOffline(userId: string): Promise<{ lastSeenAt: Date }> {
    const lastSeenAt = new Date();
    await this.prisma.user.update({
      where: { id: userId },
      data: { isOnline: false, lastSeenAt },
    });
    return { lastSeenAt };
  }

  /**
   * Retrieves the current count of online users.
   */
  async getOnlineUsersCount(): Promise<number> {
    return this.prisma.user.count({
      where: { isOnline: true },
    });
  }
}
