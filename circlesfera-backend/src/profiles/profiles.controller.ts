import { ErrorCode } from '@circlesfera/shared';
import {
  Body,
  Controller,
  Delete,
  Get,
  Inject,
  Param,
  Post,
  Put,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiResponse, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { clientIp } from '../abuse/device-signal.service.js';
import { AuthSessionsService } from '../auth/auth-sessions.service.js';
import {
  CurrentUser,
  type CurrentUserData,
} from '../auth/decorators/current-user.decorator.js';
import { EmailVerifiedGuard } from '../auth/guards/email-verified.guard.js';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import {
  ACCESS_TOKEN_COOKIE,
  accessTokenCookieOptions,
  REFRESH_TOKEN_COOKIE,
  refreshTokenCookieOptions,
} from '../common/config/cookie.config.js';
import { AppException } from '../common/errors/app.exception.js';
import { MemberAllowed } from '../team/member-allowed.decorator.js';
import { RecordsActivity } from '../team/records-activity.decorator.js';
import { CreateProfileDto } from './dto/create-profile.dto.js';
import { UpdateProfileDto } from './dto/update-profile.dto.js';
import { OwnProfilesService } from './own-profiles.service.js';
import { ProfileEditingService } from './profile-editing.service.js';
import { ProfileNamesService } from './profile-names.service.js';
import { ProfilesService } from './profiles.service.js';

// REST controller for user profiles, username validation, multi-profile management, and account lifecycle.
@ApiTags('Profiles')
@Controller('profiles')
export class ProfilesController {
  constructor(
    @Inject(ProfilesService) private readonly profilesService: ProfilesService,
    @Inject(OwnProfilesService) private readonly own: OwnProfilesService,
    @Inject(ProfileEditingService)
    private readonly editing: ProfileEditingService,
    @Inject(ProfileNamesService) private readonly names: ProfileNamesService,
    @Inject(AuthSessionsService) private readonly sessions: AuthSessionsService,
  ) {}

  // Search for profiles by username or full name. Hidden from either side of a block.
  @Get('search')
  @MemberAllowed('browse')
  @UseGuards(JwtAuthGuard)
  @ApiResponse({ status: 200 })
  async searchProfiles(
    @Query('q') query: string,
    @CurrentUser() user: CurrentUserData,
  ) {
    return this.profilesService.searchProfiles(query, user.profileId);
  }

  // Get all profiles owned by the authenticated identity.
  @Get('my-profiles')
  @UseGuards(JwtAuthGuard)
  @MemberAllowed('session')
  @ApiResponse({ status: 200 })
  async getMyProfiles(@CurrentUser() user: CurrentUserData) {
    return this.own.getMyProfiles(user.userId);
  }

  // Create an additional profile under the authenticated user identity (max 5 per identity).
  @Post()
  @UseGuards(JwtAuthGuard, EmailVerifiedGuard)
  @ApiResponse({ status: 201 })
  async createProfile(
    @CurrentUser() user: CurrentUserData,
    @Body() dto: CreateProfileDto,
  ) {
    return this.editing.createProfile(user.userId, dto);
  }

  // Switch the active session profile and reissue authentication cookies.
  @Post('switch/:profileId')
  @UseGuards(JwtAuthGuard)
  @MemberAllowed('session')
  @ApiResponse({ status: 201 })
  async switchProfile(
    @CurrentUser() user: CurrentUserData,
    @Param('profileId') profileId: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const activeProfile = await this.own.switchProfile(user.userId, profileId);

    const cookies = req.cookies as Record<string, string> | undefined;
    const tokens = await this.sessions.switchSessionProfile(
      user,
      cookies?.[REFRESH_TOKEN_COOKIE] ?? '',
      activeProfile.id,
      {
        userAgent: req.headers['user-agent'] as string | undefined,
        ip: clientIp(req) || undefined,
      },
    );

    res.cookie(
      ACCESS_TOKEN_COOKIE,
      tokens.accessToken,
      accessTokenCookieOptions,
    );
    res.cookie(
      REFRESH_TOKEN_COOKIE,
      tokens.refreshToken,
      refreshTokenCookieOptions,
    );

    return {
      message: 'Profile switched successfully',
      profile: activeProfile,
    };
  }

  // Get the authenticated user's own active profile.
  @Get('me')
  @UseGuards(JwtAuthGuard)
  @MemberAllowed('session')
  @ApiResponse({ status: 200, type: Object })
  async getMyProfile(@CurrentUser() user: CurrentUserData) {
    // A team member sees the Profile as anyone does, and their role.
    if (user.memberRole) {
      return this.profilesService.getMemberProfile(
        user.profileId,
        user.memberRole,
      );
    }
    return this.own.getMyProfile(user.profileId, user.signInId);
  }

  // Check if a username is available and valid.
  @Get('check-username/:username')
  @ApiResponse({ status: 200 })
  checkUsername(@Param('username') username: string) {
    return this.names.checkUsernameAvailability(username);
  }

  // Get a profile by username, to a signed-in viewer. Hidden from
  // either side of a block.
  @Get(':username')
  @UseGuards(JwtAuthGuard)
  @MemberAllowed('browse')
  @ApiResponse({ status: 200, type: Object })
  async getProfile(
    @Param('username') username: string,
    @CurrentUser() user: CurrentUserData,
  ) {
    return this.profilesService.getProfile(username, user.profileId);
  }

  // Update the authenticated user's active profile.
  @Put('me')
  @UseGuards(JwtAuthGuard, EmailVerifiedGuard)
  @MemberAllowed('profile.edit')
  @RecordsActivity('PROFILE_EDITED')
  @ApiResponse({ status: 200, type: Object })
  async updateProfile(
    @CurrentUser() user: CurrentUserData,
    @Body() dto: UpdateProfileDto,
  ) {
    // Changing the kind of Profile would take it out of Business, which is
    // the owner's call.
    if (user.memberRole && dto.accountType !== undefined) {
      throw AppException.Forbidden(
        ErrorCode.TEAM_MEMBER_NOT_ALLOWED,
        'Only the owner changes the kind of this profile',
      );
    }
    const updated = await this.editing.updateProfile(user.profileId, dto);
    // A member gets the Profile as a member sees it: the answer of the
    // update carries the owner's account (email, role).
    if (user.memberRole) {
      return this.profilesService.getMemberProfile(
        user.profileId,
        user.memberRole,
      );
    }
    return updated;
  }

  // Deactivate the authenticated user's account.
  @Post('me/deactivate')
  @UseGuards(JwtAuthGuard)
  @ApiResponse({ status: 201 })
  async deactivateAccount(@CurrentUser() user: CurrentUserData) {
    return this.own.deactivateAccount(user.userId, user.profileId);
  }

  // Schedule deletion of the authenticated user's account (30-day grace).
  @Delete('me')
  @UseGuards(JwtAuthGuard)
  @ApiResponse({ status: 200 })
  async deleteAccount(@CurrentUser() user: CurrentUserData) {
    return this.own.deleteAccount(user.userId, user.profileId);
  }
}
