import { Body, Controller, Inject, Post, UseGuards } from '@nestjs/common';
import { ApiResponse } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import {
  CurrentUser,
  type CurrentUserData,
} from '../auth/decorators/current-user.decorator.js';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { StoredFilesService } from '../uploads/services/stored-files.service.js';
import { AIService } from './ai.service.js';
import { GenerateAltTextDto } from './dto/generate-alt-text.dto.js';

@Controller('ai')
@UseGuards(JwtAuthGuard)
export class AIController {
  constructor(
    @Inject(AIService)
    private readonly aiService: AIService,
    @Inject(StoredFilesService)
    private readonly storedFiles: StoredFilesService,
  ) {}

  @Post('alt-text')
  @Throttle({ short: { limit: 10, ttl: 60000 } })
  @ApiResponse({ status: 201 })
  async generateAltText(
    @CurrentUser() user: CurrentUserData,
    @Body() body: GenerateAltTextDto,
  ) {
    // A stored picture is described only to the Profile it belongs to.
    await this.storedFiles.assertOwnedBy(user.profileId, [body.imageUrl]);
    const text = await this.aiService.generateAltText(body.imageUrl);
    return { text };
  }
}
