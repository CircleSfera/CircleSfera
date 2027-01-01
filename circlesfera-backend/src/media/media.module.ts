import { Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import { AdminAuthModule } from '../admin-auth/admin-auth.module.js';
import { PrismaModule } from '../prisma/prisma.module.js';
import { UploadsModule } from '../uploads/uploads.module.js';
import { MediaController } from './media.controller.js';
import { MediaAuthService } from './media-auth.service.js';
import { MediaGrantService } from './media-grant.service.js';
import { MediaStaffAccess } from './media-staff-access.js';
import { MediaStaffViewerService } from './media-staff-viewer.service.js';
import { MediaUsesService } from './media-uses.service.js';
import { MediaViewerAccess } from './media-viewer-access.js';
import { MemberFilesInterceptor } from './member-files.interceptor.js';

// AccountStateService, which MediaGrantService reads a viewer's standing
// with, comes from the global AccountStateModule, as for the session guards.
@Module({
  imports: [
    PrismaModule,
    UploadsModule,
    AdminAuthModule,
    JwtModule.register({}),
  ],
  controllers: [MediaController],
  providers: [
    MediaAuthService,
    MediaUsesService,
    MediaViewerAccess,
    MediaStaffAccess,
    MediaStaffViewerService,
    MediaGrantService,
    // Every route: a team member names only files they may open.
    { provide: APP_INTERCEPTOR, useClass: MemberFilesInterceptor },
  ],
})
export class MediaModule {}
