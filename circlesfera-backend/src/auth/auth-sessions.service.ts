import * as crypto from 'node:crypto';
import { randomUUID } from 'node:crypto';
import {
  ConflictException,
  Inject,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { type AbuseRequestMeta } from '../abuse/device-signal.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { resolveSessionProfile } from '../team/member-session.js';
import { type RefreshTokenDto } from './dto/index.js';
import { assertSessionOpen, sessionNotKnown } from './open-session.js';
import {
  deleteRefreshTokens,
  retryOnDeadlock,
} from './refresh-token-deletion.js';
import { AccountStateService } from './services/account-state.service.js';

// A renewal whose answer never arrived (the connection dropped, the app was
// closed) leaves the person holding the refresh token it replaced. For this
// long after that renewal, and only while no token issued in its place was
// used, sending the replaced token again, once or more, is taken as that
// retry, not as a stolen token.
export const REFRESH_RETRY_GRACE_MS = 30_000;

// The id the app gives each renewal, a random one it keeps until it has the
// answer. Only the app knows it: a replaced token that comes with the id of
// the renewal that replaced it is that renewal, whenever it arrives.
export const RENEWAL_ID_HEADER = 'x-renewal-id';
const RENEWAL_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// The sessions of an account: the tokens that carry them, how they are renewed,
// listed and closed.
@Injectable()
export class AuthSessionsService {
  private readonly logger = new Logger(AuthSessionsService.name);

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(JwtService) private readonly jwtService: JwtService,
    @Inject(ConfigService) private readonly configService: ConfigService,
    @Inject(AccountStateService)
    private readonly accountStateService: AccountStateService,
  ) {}

  // Computes a SHA-256 cryptographic digest of a refresh token for storage at rest.
  private hashRefreshToken(token: string): string {
    return crypto.createHash('sha256').update(token).digest('hex');
  }

  // Whether a revoked refresh token was revoked recently enough to be the
  // retry of the renewal that revoked it. Only a token stored with
  // its own family qualifies.
  private withinRetryWindow(token: {
    familyId: string | null;
    revokedAt: Date | null;
  }): token is { familyId: string; revokedAt: Date } {
    return (
      Boolean(token.familyId) &&
      token.revokedAt instanceof Date &&
      Date.now() - token.revokedAt.getTime() <= REFRESH_RETRY_GRACE_MS
    );
  }

  // Whether a revoked refresh token comes with the id of the renewal that
  // revoked it. Only a token stored with its own family qualifies.
  private isSameRenewal<
    T extends {
      familyId: string | null;
      revokedAt: Date | null;
      renewalId: string | null;
    },
  >(
    token: T,
    renewalId: string | null,
  ): token is T & { familyId: string; revokedAt: Date } {
    return (
      renewalId !== null &&
      Boolean(token.familyId) &&
      token.revokedAt instanceof Date &&
      token.renewalId === renewalId
    );
  }

  // Whether nothing happened in the session since the renewal that revoked
  // this token: no later renewal in its family, and no live token but those
  // issued in its place. Read inside the transaction that locks the family's
  // live tokens.
  private async isLastRotation(
    db: Pick<PrismaService, 'refreshToken'>,
    userId: string,
    token: { id: string; familyId: string; revokedAt: Date },
  ): Promise<boolean> {
    const { familyId, revokedAt } = token;
    const [renewedSince, live] = await Promise.all([
      db.refreshToken.count({
        where: {
          userId,
          familyId,
          isRevoked: true,
          revokedAt: { gt: revokedAt },
        },
      }),
      db.refreshToken.findMany({
        where: { userId, familyId, isRevoked: false },
        select: { replacesId: true },
      }),
    ]);
    if (renewedSince > 0) return false;
    // One token alone that does not say what it replaced was issued before
    // that was kept: it is the one that renewal issued.
    if (live.length === 1 && live[0].replacesId === null) return true;
    return live.every(({ replacesId }) => replacesId === token.id);
  }

  // A revoked refresh token that is not a retry: taken as stolen, its whole
  // family (the session, on every device) is ended (RFC 6819). The caller
  // refuses the renewal.
  private async endFamilyForReuse(
    db: Pick<PrismaService, 'refreshToken'>,
    token: { id: string; userId: string; familyId: string | null },
    payloadFamilyId: string | undefined,
  ): Promise<void> {
    const familyToRevoke = token.familyId || payloadFamilyId;
    if (familyToRevoke) {
      await db.refreshToken.deleteMany({
        where: { userId: token.userId, familyId: familyToRevoke },
      });
    } else {
      await db.refreshToken.delete({ where: { id: token.id } });
    }
    this.logger.warn(
      `Security alert: Refresh token replay attack detected for user ${token.userId}, family ${familyToRevoke || 'unknown'}`,
    );
  }

  // Rotate a refresh token: validates the old one, deletes it, and issues a new pair.
  // Param dto: Contains the current refresh token
  // Returns New access and refresh token pair
  // Throws UnauthorizedException if token is invalid, expired, revoked, or reused
  async refreshToken(
    dto: RefreshTokenDto,
    meta: AbuseRequestMeta = {},
    sentRenewalId?: string,
  ): Promise<{ accessToken: string; refreshToken: string }> {
    if (!dto.refreshToken) {
      throw new UnauthorizedException('Refresh token required');
    }
    const refreshToken = dto.refreshToken;
    const renewalId =
      sentRenewalId && RENEWAL_ID.test(sentRenewalId)
        ? this.hashRefreshToken(sentRenewalId)
        : null;

    let payload: {
      sub: string;
      email: string;
      profileId?: string;
      signInId?: string;
      familyId?: string;
      jti?: string;
    };
    try {
      // Verify refresh token signature & expiration
      payload = this.jwtService.verify<{
        sub: string;
        email: string;
        profileId?: string;
        signInId?: string;
        familyId?: string;
        jti?: string;
      }>(refreshToken, {
        secret: this.configService.getOrThrow<string>('JWT_REFRESH_SECRET'),
      });
    } catch {
      throw new UnauthorizedException('Invalid refresh token');
    }

    const hashedToken = this.hashRefreshToken(refreshToken);

    // Check if refresh token exists in database (check by hash first, fallback to raw for legacy tokens)
    let storedToken = await this.prisma.refreshToken.findUnique({
      where: { token: hashedToken },
    });

    if (!storedToken) {
      storedToken = await this.prisma.refreshToken.findUnique({
        where: { token: refreshToken },
      });
    }

    if (!storedToken || storedToken.userId !== payload.sub) {
      throw new UnauthorizedException('Invalid refresh token');
    }

    // Token family reuse / replay attack detection (RFC 6819). A revoked
    // token can only be the retry of a renewal whose answer never arrived,
    // within a short window or told by its id, decided below with the family
    // locked.
    if (
      storedToken.isRevoked &&
      !this.withinRetryWindow(storedToken) &&
      !this.isSameRenewal(storedToken, renewalId)
    ) {
      await this.endFamilyForReuse(this.prisma, storedToken, payload.familyId);
      throw new UnauthorizedException('Refresh token reuse detected');
    }

    // Check if token is expired
    if (storedToken.expiresAt < new Date()) {
      await this.prisma.refreshToken.delete({
        where: { id: storedToken.id },
      });
      throw new UnauthorizedException('Refresh token expired');
    }

    // Assert user and profile operational standing before issuing new tokens.
    // The session may act as a Profile the person works on as a team member.
    const user = await this.prisma.user.findUnique({
      where: { id: payload.sub },
    });
    const { profile } = user
      ? await resolveSessionProfile(this.prisma, user.id, payload.profileId)
      : { profile: undefined };
    try {
      this.accountStateService.assertOperational(user, profile);
    } catch (error) {
      await this.prisma.refreshToken.delete({
        where: { id: storedToken.id },
      });
      throw error;
    }

    // The session keeps the sign-in that opened it: the stored token says
    // which. A token that names another one is not this session's.
    if (
      payload.signInId &&
      storedToken.signInId &&
      payload.signInId !== storedToken.signInId
    ) {
      await this.prisma.refreshToken.delete({
        where: { id: storedToken.id },
      });
      throw new UnauthorizedException('Invalid refresh token');
    }
    const sessionSignInId =
      storedToken.signInId ?? payload.signInId ?? undefined;

    // Legitimate rotation: mark current token as revoked and issue a new token within the same family
    const currentFamilyId: string =
      storedToken.familyId || payload.familyId || randomUUID();

    // Renewals of one session run one at a time: with the token sent and the
    // live tokens of its family locked, it is read again, revoked, and the new
    // token written, so the next renewal of the session sees all of it.
    type Renewal =
      | { outcome: 'closed' | 'reused' | 'late' }
      | {
          outcome: 'renewed' | 'retried';
          tokens: { accessToken: string; refreshToken: string };
        };
    // Run again if PostgreSQL ends it to break a deadlock with a sign-out.
    const renewal = await retryOnDeadlock(() =>
      this.prisma.$transaction(async (tx): Promise<Renewal> => {
        await tx.$queryRaw`SELECT id FROM refresh_tokens WHERE id = ${storedToken.id} OR ("familyId" = ${storedToken.familyId} AND "isRevoked" = false) ORDER BY id FOR UPDATE`;
        // Locked again with a new snapshot: a renewal this one waited for may
        // have written a token the first lock could not see.
        if (storedToken.familyId) {
          await tx.$queryRaw`SELECT id FROM refresh_tokens WHERE "familyId" = ${storedToken.familyId} AND "isRevoked" = false ORDER BY id FOR UPDATE`;
        }
        const current = await tx.refreshToken.findUnique({
          where: { id: storedToken.id },
        });
        // The session was closed meanwhile (sign-out, password change, ban).
        if (!current) return { outcome: 'closed' };

        const revoked = { isRevoked: true, revokedAt: new Date() };
        let outcome: 'renewed' | 'retried' = 'renewed';
        if (!current.isRevoked) {
          await tx.refreshToken.update({
            where: { id: current.id },
            data: { ...revoked, renewalId },
          });
          // The person holds this one: any other of the session, whose answer
          // was lost or left behind by a change of Profile, is good for
          // nothing but a theft.
          if (current.familyId) {
            await tx.refreshToken.updateMany({
              where: {
                userId: current.userId,
                familyId: current.familyId,
                isRevoked: false,
              },
              data: revoked,
            });
          }
        } else if (
          // Revoked: by a renewal whose answer never arrived, or by another
          // renewal with the same token just before this one.
          (this.withinRetryWindow(current) ||
            this.isSameRenewal(current, renewalId)) &&
          (await this.isLastRotation(tx, current.userId, current))
        ) {
          // Another is issued beside those of before, as any of the answers
          // may be the one that arrives, in whatever order. The first token
          // used withdraws the rest.
          await tx.refreshToken.updateMany({
            where: {
              userId: current.userId,
              familyId: currentFamilyId,
              replacesId: null,
              isRevoked: false,
            },
            data: { replacesId: current.id },
          });
          outcome = 'retried';
        } else if (this.isSameRenewal(current, renewalId)) {
          // It was given up on and repeated, and the session went on with the
          // other answer: refused as out of date, not as a session that is
          // over, and the session stays as it is.
          return { outcome: 'late' };
        } else {
          await this.endFamilyForReuse(tx, current, payload.familyId);
          return { outcome: 'reused' };
        }

        const tokens = await this.generateTokens(
          payload.sub,
          payload.email,
          meta.userAgent || undefined,
          meta.ip || undefined,
          currentFamilyId,
          profile?.id,
          sessionSignInId,
          tx,
          current.id,
        );
        return { outcome, tokens };
      }),
    );

    if (renewal.outcome === 'late') {
      throw new ConflictException('The session was already renewed');
    }
    if (!('tokens' in renewal)) {
      throw new UnauthorizedException(
        renewal.outcome === 'closed'
          ? 'Invalid refresh token'
          : 'Refresh token reuse detected',
      );
    }
    if (renewal.outcome === 'retried') {
      this.logger.log(
        `Refresh retried after a lost answer for user ${storedToken.userId}, family ${currentFamilyId}`,
      );
    }
    return renewal.tokens;
  }

  // The same session, on another Profile. It takes the refresh token the
  // person holds, not only their access: one replaced or withdrawn is
  // refused, and its renewal decides whether it was stolen. The token sent
  // stays live beside the new one, as this answer may be lost; the first of
  // the two to be used withdraws the other.
  async switchSessionProfile(
    session: {
      userId: string;
      email: string;
      sessionId?: string;
      signInId?: string;
    },
    refreshToken: string,
    profileId: string,
    meta: AbuseRequestMeta = {},
  ): Promise<{ accessToken: string; refreshToken: string }> {
    const { userId, email, sessionId, signInId } = session;
    const sent =
      sessionId && refreshToken
        ? await this.prisma.refreshToken.findFirst({
            where: {
              userId,
              familyId: sessionId,
              token: this.hashRefreshToken(refreshToken),
            },
            select: { id: true },
          })
        : null;
    return retryOnDeadlock(() =>
      this.prisma.$transaction(async (tx) => {
        const held = { id: sent?.id ?? '', isRevoked: false };
        // Waits for a renewal of the session, which may withdraw it.
        await tx.$queryRaw`SELECT id FROM refresh_tokens WHERE id = ${held.id} FOR UPDATE`;
        const isHeld = await tx.refreshToken.count({
          where: { ...held, expiresAt: { gt: new Date() } },
        });
        if (!isHeld) {
          throw new UnauthorizedException('The session must be renewed first');
        }
        return this.generateTokens(
          userId,
          email,
          meta.userAgent || undefined,
          meta.ip || undefined,
          sessionId,
          profileId,
          // Switching asks for no password: the session keeps its sign-in.
          signInId,
          tx,
        );
      }),
    );
  }

  // Invalidate a specific refresh token (or its entire session family) for the given user.
  // Param userId: The authenticated user's ID
  // Param refreshToken: The refresh token to revoke
  async logout(userId: string, refreshToken: string): Promise<void> {
    const hashedToken = this.hashRefreshToken(refreshToken);
    const stored = await this.prisma.refreshToken.findFirst({
      where: {
        userId,
        OR: [{ token: hashedToken }, { token: refreshToken }],
      },
    });

    if (stored?.familyId) {
      await deleteRefreshTokens(this.prisma, {
        userId,
        familyId: stored.familyId,
      });
    } else {
      await deleteRefreshTokens(this.prisma, {
        userId,
        OR: [{ token: hashedToken }, { token: refreshToken }],
      });
    }
  }

  // Get all active sessions for a user.
  async getUserSessions(userId: string, currentSessionId?: string) {
    const tokens = await this.prisma.refreshToken.findMany({
      where: {
        userId,
        isRevoked: false,
        expiresAt: { gt: new Date() },
      },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        familyId: true,
        userAgent: true,
        ipAddress: true,
        createdAt: true,
        expiresAt: true,
      },
    });

    // One row per session: a session that changed Profile holds more than
    // one live token, and the newest stands for it.
    const seen = new Set<string>();
    const sessions = tokens
      .filter((token) => {
        if (!token.familyId) return true;
        if (seen.has(token.familyId)) return false;
        seen.add(token.familyId);
        return true;
      })
      .map(({ familyId, ...session }) => ({
        ...session,
        isCurrent: !!currentSessionId && familyId === currentSessionId,
      }));

    // The session that asks comes first, the rest newest first.
    return [
      ...sessions.filter((session) => session.isCurrent),
      ...sessions.filter((session) => !session.isCurrent),
    ];
  }

  // Revoke a specific session by ID for a user.
  async revokeSession(userId: string, sessionId: string) {
    const session = await this.prisma.refreshToken.findFirst({
      where: { id: sessionId, userId },
    });
    if (session?.familyId) {
      await deleteRefreshTokens(this.prisma, {
        familyId: session.familyId,
        userId,
      });
    } else {
      await deleteRefreshTokens(this.prisma, { id: sessionId, userId });
    }
    return { success: true };
  }

  // Close every session of the account but the one that asks. A request
  // that does not say which session it belongs to closes nothing: closing
  // all of them would sign out the device that asked. Neither does one
  // whose session is already closed: its access token outlives it for a
  // few minutes, and must not be enough to close everyone else's.
  async revokeOtherSessions(userId: string, currentSessionId?: string) {
    if (!currentSessionId) throw sessionNotKnown();
    await assertSessionOpen(this.prisma, {
      userId,
      sessionId: currentSessionId,
    });
    await deleteRefreshTokens(this.prisma, {
      userId,
      OR: [{ familyId: null }, { familyId: { not: currentSessionId } }],
    });
    return { success: true };
  }

  // Generate a new access/refresh token pair and persist the refresh token in the database.
  // Access tokens expire in 15 minutes; refresh tokens expire in 7 days.
  // Refresh tokens are cryptographically hashed with SHA-256 before persistence.
  // Param userId: User ID to encode in the JWT payload
  // Param email: User email to encode in the JWT payload
  // Param userAgent: Optional client browser/device User-Agent string
  // Param ipAddress: Optional client IP address
  // Param familyId: Optional token family identifier for session rotation lineage
  // Param profileId: Optional active profile identifier bound to the session
  // Param signInId: Optional sign-in that opens the session; the first of the account when absent
  // Returns Signed access and refresh token pair
  public async generateTokens(
    userId: string,
    email: string,
    userAgent?: string,
    ipAddress?: string,
    familyId?: string,
    profileId?: string,
    signInId?: string,
    // A renewal writes the new token inside the transaction that locks the
    // session's tokens.
    db: Pick<PrismaService, 'signIn' | 'refreshToken'> = this.prisma,
    // The stored token a renewal took to issue this one.
    replacesId: string | null = null,
  ): Promise<{ accessToken: string; refreshToken: string }> {
    // The sign-in that opens the session, inside this account: the one
    // named, or the first of the account when none is. A sign-in of another
    // account, or none at all, opens no session.
    const sessionSignIn = await db.signIn.findFirst({
      where: { userId, ...(signInId && { id: signInId }) },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { id: true },
    });
    if (!sessionSignIn) {
      throw new UnauthorizedException('Invalid credentials');
    }

    const tokenFamilyId = familyId || randomUUID();
    const payload = {
      sub: userId,
      email,
      ...(profileId ? { profileId } : {}),
      signInId: sessionSignIn.id,
      jti: randomUUID(),
      familyId: tokenFamilyId,
    };

    const accessToken = this.jwtService.sign(
      {
        sub: userId,
        email,
        ...(profileId ? { profileId } : {}),
        signInId: sessionSignIn.id,
        // The session the request belongs to, the same through every
        // renewal.
        sessionId: tokenFamilyId,
        jti: randomUUID(),
      },
      {
        secret: this.configService.getOrThrow<string>('JWT_SECRET'),
        expiresIn: '15m',
      },
    );

    const refreshToken = this.jwtService.sign(payload, {
      secret: this.configService.getOrThrow<string>('JWT_REFRESH_SECRET'),
      expiresIn: '7d',
    });

    const expiresAt = new Date();
    expiresAt.setDate(expiresAt.getDate() + 7); // 7 days

    const hashedToken = this.hashRefreshToken(refreshToken);

    try {
      await db.refreshToken.create({
        data: {
          token: hashedToken,
          userId,
          signInId: sessionSignIn.id,
          familyId: tokenFamilyId,
          replacesId,
          isRevoked: false,
          userAgent: userAgent || null,
          ipAddress: ipAddress || null,
          expiresAt,
        },
      });
    } catch (err) {
      // A failed write ends a transaction: nothing more can run in it.
      if (db !== this.prisma) throw err;
      // Fallback: If familyId, userAgent or ipAddress columns are missing in legacy DB schemas before migration runs
      await this.prisma.refreshToken.create({
        data: {
          token: hashedToken,
          userId,
          expiresAt,
        },
      });
    }

    return { accessToken, refreshToken };
  }
}
