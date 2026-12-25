import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiResponse } from '@nestjs/swagger';
import {
  CurrentUser,
  type CurrentUserData,
} from '../../auth/decorators/current-user.decorator.js';
import { EmailVerifiedGuard } from '../../auth/guards/email-verified.guard.js';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard.js';
import { ShareRecordingDto } from './dto/share-recording.dto.js';
import { LiveRecordingsService } from './live-recordings.service.js';

/**
 * The recordings of broadcasts: the host's archive and choices. Every choice
 * is the host's own, checked here on the server.
 */
@Controller('live-recordings')
@UseGuards(JwtAuthGuard)
export class LiveRecordingsController {
  constructor(private readonly recordings: LiveRecordingsService) {}

  @Get('mine')
  @ApiResponse({ status: 200 })
  listArchive(@CurrentUser() user: CurrentUserData) {
    return this.recordings.listArchive(user.profileId);
  }

  @Get(':streamId')
  @ApiResponse({ status: 200 })
  getOwn(
    @CurrentUser() user: CurrentUserData,
    @Param('streamId', ParseUUIDPipe) streamId: string,
  ) {
    return this.recordings.getOwn(user.profileId, streamId);
  }

  // Makes a post, so it asks what making one does.
  @Post(':streamId/publish')
  @UseGuards(EmailVerifiedGuard)
  @ApiResponse({ status: 201 })
  publish(
    @CurrentUser() user: CurrentUserData,
    @Param('streamId', ParseUUIDPipe) streamId: string,
    @Body() dto: ShareRecordingDto,
  ) {
    return this.recordings.publish(user.profileId, streamId, dto.caption);
  }

  @Delete(':streamId')
  @ApiResponse({ status: 200 })
  remove(
    @CurrentUser() user: CurrentUserData,
    @Param('streamId', ParseUUIDPipe) streamId: string,
  ) {
    return this.recordings.remove(user.profileId, streamId);
  }
}
