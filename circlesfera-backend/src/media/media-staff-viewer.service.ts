import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import type { Request } from 'express';
import type { CurrentAdminData } from '../auth/decorators/current-admin.decorator.js';
import { staffHoldsPermission } from '../auth/guards/admin.guard.js';
import {
  ADMIN_JWT_AUDIENCE,
  type AdminJwtPayload,
  AdminJwtStrategy,
} from '../auth/strategies/admin-jwt.strategy.js';
import { getAdminJwtSecret } from '../common/config/admin-jwt.config.js';
import { ADMIN_ACCESS_TOKEN_COOKIE } from '../common/config/cookie.config.js';

/**
 * The staff session a request for a file carries: the staff session of the
 * staff sites, checked as their own routes check it (signed for staff,
 * second factor verified, identity active). The staff cookie belongs to the
 * staff site only, so a file is recognised as staff's only when asked for
 * there. Never throws: a missing or bad session is simply none.
 *
 * An external reviewer's session reads the review area only, which shows no
 * file: it is not a staff session for files.
 */
@Injectable()
export class MediaStaffViewerService {
  constructor(
    @Inject(JwtService) private readonly jwt: JwtService,
    @Inject(ConfigService) private readonly config: ConfigService,
    @Inject(AdminJwtStrategy) private readonly staffSessions: AdminJwtStrategy,
  ) {}

  async session(
    req: Pick<Request, 'cookies'>,
  ): Promise<CurrentAdminData | null> {
    const token = (req.cookies as Record<string, string> | undefined)?.[
      ADMIN_ACCESS_TOKEN_COOKIE
    ];
    if (!token) return null;
    try {
      const payload = await this.jwt.verifyAsync<AdminJwtPayload>(token, {
        secret: getAdminJwtSecret(this.config),
        audience: ADMIN_JWT_AUDIENCE,
      });
      // A file is not the person's activity: the page asks for it by itself.
      const staff = await this.staffSessions.sessionOf(payload);
      return staff.externalReviewer ? null : staff;
    } catch {
      return null;
    }
  }

  // Whether a staff session moderates content, or lives.
  moderates(staff: CurrentAdminData | null, what: 'content' | 'live'): boolean {
    return !!staff && staffHoldsPermission(staff, what);
  }

  async isContentStaff(req: Pick<Request, 'cookies'>): Promise<boolean> {
    return this.moderates(await this.session(req), 'content');
  }
}
