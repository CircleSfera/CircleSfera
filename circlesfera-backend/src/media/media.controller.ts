import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  HttpStatus,
  Logger,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiExcludeEndpoint, ApiResponse, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Request, Response } from 'express';
import type { CurrentAdminData } from '../auth/decorators/current-admin.decorator.js';
import {
  CurrentUser,
  type CurrentUserData,
} from '../auth/decorators/current-user.decorator.js';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { JwtOptionalGuard } from '../auth/guards/jwt-optional.guard.js';
import { MemberAllowed } from '../team/member-allowed.decorator.js';
import {
  CreateMediaGrantsDto,
  MediaGrantsDto,
} from './dto/media-grants.dto.js';
import { MediaAuthService } from './media-auth.service.js';
import { MediaGrantService } from './media-grant.service.js';
import { MediaStaffViewerService } from './media-staff-viewer.service.js';
import {
  canonicalUploadPath,
  GRANT_PREFIX,
  loggableUploadUri,
} from './upload-path.js';

@ApiTags('Media')
@Controller('media')
export class MediaController {
  private readonly logger = new Logger(MediaController.name);

  constructor(
    private readonly mediaAuthService: MediaAuthService,
    private readonly staffViewer: MediaStaffViewerService,
    private readonly mediaGrants: MediaGrantService,
  ) {}

  /**
   * Internal endpoint called by Nginx `auth_request /internal/media-auth`.
   *
   * Nginx passes the original request URI via the `X-Original-URI` header.
   * This endpoint returns:
   *   - 204 No Content  → Nginx serves the file.
   *   - 403 Forbidden   → Nginx returns 403 to the client.
   *
   * Content needs an account, its files too: a request with neither a
   * person's session nor a staff session of the staff sites is refused
   * before any file is looked up. With one, the file's own rules decide
   * (MediaAuthService). The JwtOptionalGuard never throws; it leaves
   * `req.user` empty when there is no person's session.
   *
   * An address of the grant form (/uploads/g/<grant>/<path>) is decided by
   * the grant alone, whatever cookie comes with it: the grant stands for
   * the session that asked for it (MediaGrantService), and the file's own
   * rules decide for that session's viewer.
   *
   * Open to team members, as any file may be of something they are shown:
   * the file's own rules close what their role does not open.
   */
  @ApiExcludeEndpoint()
  @UseGuards(JwtOptionalGuard)
  @MemberAllowed('browse')
  @Get('auth-check')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiResponse({ status: HttpStatus.NO_CONTENT })
  async authCheck(
    @Req()
    req: Request & {
      user?: Partial<
        Pick<CurrentUserData, 'userId' | 'profileId' | 'memberRole'>
      >;
    },
    @Res({ passthrough: true }) _res: Response,
  ): Promise<void> {
    const originalUri =
      (req.headers['x-original-uri'] as string | undefined) ?? '';

    const canonical = canonicalUploadPath(originalUri);
    if (canonical?.startsWith(`${GRANT_PREFIX}/`)) {
      return this.grantCheck(canonical);
    }

    const viewerUserId = req.user?.userId ?? null;
    const viewerProfileId = req.user?.profileId ?? null;

    // The staff session is read at most once a request: on a staff site, to
    // let the request in at all, and for a file only staff see: of removed
    // content, or of a live ended by staff.
    let staffSession: Promise<CurrentAdminData | null> | undefined;
    const staff = () => {
      staffSession ??= this.staffViewer.session(req);
      return staffSession;
    };

    if (!viewerUserId && !(await staff())) {
      this.logger.debug('auth-check denied — no session');
      throw new ForbiddenException();
    }

    const allowed = await this.mediaAuthService.isAccessAllowed(
      originalUri,
      viewerUserId,
      viewerProfileId,
      async (what) => this.staffViewer.moderates(await staff(), what),
      req.user?.memberRole ?? null,
    );

    if (!allowed) {
      this.logger.debug(
        `auth-check denied — uri=${loggableUploadUri(originalUri)} user=${viewerUserId ?? 'staff'}`,
      );
      throw new ForbiddenException();
    }
  }

  /**
   * Grants to read stored files, for a client that cannot send the session
   * cookie with a file request (the native apps load files from another
   * origin). Each address answered carries a short-lived grant for this
   * session; the file's own rules still run on every use, so nothing is
   * checked here. A file that cannot be granted (an address not written
   * canonically, a grant address, an export) is left out of the answer.
   *
   * Open to team members: their grant opens nothing by itself either, and
   * each use is decided for the role they have then.
   */
  @Post('grants')
  @UseGuards(JwtAuthGuard)
  @MemberAllowed('browse')
  @Throttle({ short: { limit: 120, ttl: 60000 } })
  @HttpCode(HttpStatus.OK)
  @ApiResponse({ status: HttpStatus.OK, type: MediaGrantsDto })
  createGrants(
    @CurrentUser() user: CurrentUserData,
    @Body() body: CreateMediaGrantsDto,
  ): MediaGrantsDto {
    if (!user.profileId || !user.signInId) {
      throw new ForbiddenException();
    }
    const viewer = {
      userId: user.userId,
      profileId: user.profileId,
      signInId: user.signInId,
      memberRole: user.memberRole,
    };
    const now = Date.now();
    const urls: Record<string, string> = {};
    for (const asked of body.paths) {
      if (!asked.startsWith('/uploads/')) continue;
      const path = canonicalUploadPath(asked);
      if (
        path === null ||
        path.split('/', 1)[0] === GRANT_PREFIX ||
        path.startsWith('exports/')
      ) {
        continue;
      }
      const token = this.mediaGrants.issue(viewer, path, now);
      const address = path.split('/').map(encodeURIComponent).join('/');
      urls[asked] = `/uploads/${GRANT_PREFIX}/${token}/${address}`;
    }
    return {
      expiresAt: new Date(this.mediaGrants.expiresAt(now)).toISOString(),
      urls,
    };
  }

  // The grant form of the check: the grant names the viewer, who must still
  // be able to come in, and the file's own rules decide for them. A staff
  // session plays no part.
  private async grantCheck(canonical: string): Promise<void> {
    const [, token, ...rest] = canonical.split('/');
    const path = rest.join('/');
    const viewer = path
      ? await this.mediaGrants.grantedViewer(token, path)
      : null;
    if (
      !viewer ||
      !(await this.mediaAuthService.isPathAllowed(
        path,
        viewer.userId,
        viewer.profileId,
        undefined,
        viewer.memberRole,
      ))
    ) {
      this.logger.debug(`auth-check denied — granted address of ${path}`);
      throw new ForbiddenException();
    }
  }
}
