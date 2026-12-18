import {
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  HttpStatus,
  Logger,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiExcludeEndpoint, ApiResponse, ApiTags } from '@nestjs/swagger';
import { Request, Response } from 'express';
import type { CurrentAdminData } from '../auth/decorators/current-admin.decorator.js';
import { JwtOptionalGuard } from '../auth/guards/jwt-optional.guard.js';
import { MediaAuthService } from './media-auth.service.js';
import { MediaStaffViewerService } from './media-staff-viewer.service.js';

@ApiTags('Media')
@Controller('media')
export class MediaController {
  private readonly logger = new Logger(MediaController.name);

  constructor(
    private readonly mediaAuthService: MediaAuthService,
    private readonly staffViewer: MediaStaffViewerService,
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
   */
  @ApiExcludeEndpoint()
  @UseGuards(JwtOptionalGuard)
  @Get('auth-check')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiResponse({ status: HttpStatus.NO_CONTENT })
  async authCheck(
    @Req()
    req: Request & { user?: { userId?: string; profileId?: string } },
    @Res({ passthrough: true }) _res: Response,
  ): Promise<void> {
    const originalUri =
      (req.headers['x-original-uri'] as string | undefined) ?? '';

    const viewerUserId = req.user?.userId ?? null;
    const viewerProfileId = req.user?.profileId ?? null;

    // The staff session is read at most once a request: on a staff site, to
    // let the request in at all, and for a file of removed content, which
    // only staff who moderate content see.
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
      async () => this.staffViewer.moderatesContent(await staff()),
    );

    if (!allowed) {
      this.logger.debug(
        `auth-check denied — uri=${originalUri} user=${viewerUserId ?? 'staff'}`,
      );
      throw new ForbiddenException();
    }
  }
}
