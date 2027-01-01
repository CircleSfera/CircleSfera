import { createHash, randomUUID } from 'node:crypto';
import { Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService, type JwtSignOptions } from '@nestjs/jwt';
import { ADMIN_JWT_AUDIENCE } from '../auth/strategies/admin-jwt.strategy.js';
import { getAdminJwtSecret } from '../common/config/admin-jwt.config.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  ACCESS_TTL,
  type AdminTokenPair,
  type ReviewerSession,
} from './admin-auth-tokens.js';
import {
  accessHasExpired,
  isExternalReviewer,
  REVIEWER_SESSION_MAX_MS,
  reviewerAccessIsValid,
} from './external-reviewer.js';

const REFRESH_TTL_MS = 8 * 60 * 60 * 1000;

// The sessions of staff: opened, renewed, listed and closed, and the tokens that
// carry them.
@Injectable()
export class AdminSessionsService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(JwtService) private readonly jwtService: JwtService,
    @Inject(ConfigService) private readonly config: ConfigService,
  ) {}

  adminSecret(): string {
    return getAdminJwtSecret(this.config);
  }

  hashRefresh(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }

  signAdminToken(
    payload: Record<string, unknown>,
    expiresIn: JwtSignOptions['expiresIn'],
  ): string {
    return this.jwtService.sign(payload, {
      secret: this.adminSecret(),
      expiresIn,
      audience: ADMIN_JWT_AUDIENCE,
    });
  }

  // A staff session after the second factor. An external reviewer's also
  // carries when it began and never outlasts its working day nor the
  // reviewer's access (both still ahead: sign-in and renewal check).
  async issueSession(
    adminId: string,
    email: string,
    meta: { ip?: string; userAgent?: string },
    reviewer?: ReviewerSession,
    details?: string,
  ): Promise<AdminTokenPair> {
    const now = Date.now();
    const mark = reviewer
      ? { mfa: true, rev: true, sst: Math.floor(reviewer.startedAt / 1000) }
      : { mfa: true };
    const refreshTtlMs = reviewer
      ? Math.min(
          REFRESH_TTL_MS,
          reviewer.startedAt + REVIEWER_SESSION_MAX_MS - now,
          reviewer.accessExpiresAt.getTime() - now,
        )
      : REFRESH_TTL_MS;

    const jti = randomUUID();
    const accessToken = this.signAdminToken(
      { sub: adminId, email, jti, typ: 'access', ...mark },
      ACCESS_TTL,
    );
    const refreshToken = this.signAdminToken(
      { sub: adminId, email, jti: randomUUID(), typ: 'refresh', ...mark },
      Math.ceil(refreshTtlMs / 1000),
    );

    await this.prisma.adminRefreshToken.create({
      data: {
        token: this.hashRefresh(refreshToken),
        adminId,
        userAgent: meta.userAgent,
        ipAddress: meta.ip,
        expiresAt: new Date(now + refreshTtlMs),
      },
    });

    await this.prisma.adminIdentity.update({
      where: { id: adminId },
      data: { lastLoginAt: new Date(), lastActivityAt: new Date() },
    });

    await this.prisma.adminAuditLog.create({
      data: {
        adminId,
        action: 'ADMIN_LOGIN',
        targetType: 'admin',
        targetId: adminId,
        details,
        ipAddress: meta.ip,
        userAgent: meta.userAgent,
      },
    });

    return { accessToken, refreshToken };
  }

  async refresh(
    rawRefresh: string,
    meta: { ip?: string; userAgent?: string },
  ): Promise<AdminTokenPair> {
    if (!rawRefresh) {
      throw new UnauthorizedException('Refresh token required');
    }
    let payload: {
      sub: string;
      email: string;
      jti: string;
      aud?: string;
      typ?: string;
      mfa?: boolean;
      rev?: boolean;
      sst?: number;
    };
    try {
      payload = this.jwtService.verify(rawRefresh, {
        secret: this.adminSecret(),
        audience: ADMIN_JWT_AUDIENCE,
      });
    } catch {
      throw new UnauthorizedException('Invalid refresh token');
    }
    // Only a refresh token issued after a verified second factor renews a
    // session; a token without that mark, an external reviewer's included,
    // is refused.
    const reviewerToken =
      payload.rev === true && typeof payload.sst === 'number';
    if (payload.typ !== 'refresh' || payload.mfa !== true) {
      throw new UnauthorizedException('Sign in again');
    }

    const hashed = this.hashRefresh(rawRefresh);
    const stored = await this.prisma.adminRefreshToken.findUnique({
      where: { token: hashed },
    });
    if (!stored || stored.adminId !== payload.sub) {
      throw new UnauthorizedException('Refresh token revoked');
    }
    if (stored.expiresAt < new Date()) {
      await this.prisma.adminRefreshToken.delete({ where: { id: stored.id } });
      throw new UnauthorizedException('Refresh token expired');
    }

    await this.prisma.adminRefreshToken.delete({ where: { id: stored.id } });

    // A staff member who is no longer active, whose access ran out, or whose
    // second factor was reset, is not renewed: they sign in again.
    const admin = await this.prisma.adminIdentity.findUnique({
      where: { id: payload.sub },
      select: {
        status: true,
        totpEnabled: true,
        accessExpiresAt: true,
        roles: { select: { role: { select: { name: true } } } },
      },
    });
    if (
      admin?.status !== 'ACTIVE' ||
      accessHasExpired(admin.accessExpiresAt) ||
      !admin.totpEnabled
    ) {
      throw new UnauthorizedException('Sign in again');
    }

    if (reviewerToken) {
      // Still a reviewer only, still with an end date, and within the
      // session's working day counted from its sign-in.
      const startedAt = (payload.sst as number) * 1000;
      if (
        !isExternalReviewer(admin.roles.map((r) => r.role.name)) ||
        !reviewerAccessIsValid(admin.accessExpiresAt) ||
        startedAt + REVIEWER_SESSION_MAX_MS <= Date.now()
      ) {
        throw new UnauthorizedException('Sign in again');
      }
      return this.issueSession(payload.sub, payload.email, meta, {
        startedAt,
        accessExpiresAt: admin.accessExpiresAt,
      });
    }

    // A member of staff's session is never renewed for an identity that is
    // now a reviewer: they sign in as one, with the cap.
    if (isExternalReviewer(admin.roles.map((r) => r.role.name))) {
      throw new UnauthorizedException('Sign in again');
    }
    return this.issueSession(payload.sub, payload.email, meta);
  }

  async logout(
    adminId: string,
    rawRefresh?: string,
    meta?: { ip?: string; userAgent?: string },
  ) {
    if (rawRefresh) {
      const hashed = this.hashRefresh(rawRefresh);
      await this.prisma.adminRefreshToken.deleteMany({
        where: { token: hashed, adminId },
      });
    } else {
      await this.prisma.adminRefreshToken.deleteMany({ where: { adminId } });
    }
    await this.prisma.adminAuditLog.create({
      data: {
        adminId,
        action: 'ADMIN_LOGOUT',
        targetType: 'admin',
        targetId: adminId,
        ipAddress: meta?.ip,
        userAgent: meta?.userAgent,
      },
    });
  }

  async listSessions(adminId: string) {
    return this.prisma.adminRefreshToken.findMany({
      where: { adminId },
      select: {
        id: true,
        userAgent: true,
        ipAddress: true,
        createdAt: true,
        expiresAt: true,
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  async revokeSession(adminId: string, sessionId: string) {
    await this.prisma.adminRefreshToken.deleteMany({
      where: { id: sessionId, adminId },
    });
  }
}
