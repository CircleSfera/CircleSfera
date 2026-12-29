import { Controller, Get, Inject, Query, UseGuards } from '@nestjs/common';
import { ApiResponse } from '@nestjs/swagger';
import {
  CurrentUser,
  type CurrentUserData,
} from '../auth/decorators/current-user.decorator.js';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { PaginationDto } from '../common/dto/pagination.dto.js';
import { MemberAllowed } from '../team/member-allowed.decorator.js';
import { withoutCloseFriendsForMembers } from './close-friends-for-members.js';
import { BetweenStoriesDto } from './dto/between-stories.dto.js';
import { FeedService } from './feed.service.js';
import { isShownPaid } from './paid-posts-for-members.js';

@Controller('feed')
export class FeedController {
  constructor(@Inject(FeedService) private readonly feedService: FeedService) {}

  // Get personalized hybrid "For You" feed
  @Get('foryou')
  @MemberAllowed('browse')
  @UseGuards(JwtAuthGuard)
  @ApiResponse({ status: 200 })
  async getForYou(
    @CurrentUser() user: CurrentUserData,
    @Query() pagination: PaginationDto,
  ) {
    return withoutCloseFriendsForMembers(
      user,
      await this.feedService.getHybridFeed(
        user.profileId,
        pagination,
        user.userId,
        isShownPaid(user),
      ),
    );
  }

  // Get personalized feed from followed users
  @Get('following')
  @MemberAllowed('browse')
  @UseGuards(JwtAuthGuard)
  @ApiResponse({ status: 200 })
  async getFollowing(
    @CurrentUser() user: CurrentUserData,
    @Query() pagination: PaginationDto,
  ) {
    return this.feedService.getFollowingFeed(
      user.profileId,
      pagination,
      isShownPaid(user),
    );
  }

  // The ads and promoted stories to show between the stories of one person and
  // the next: a promoted story says isStory, an ad is a post.
  @Get('between-stories')
  @MemberAllowed('browse')
  @UseGuards(JwtAuthGuard)
  @ApiResponse({ status: 200 })
  async getBetweenStories(
    @CurrentUser() user: CurrentUserData,
    @Query() { places, watching }: BetweenStoriesDto,
  ) {
    if (!isShownPaid(user)) return { data: [] };
    return {
      data: await this.feedService.betweenStories(
        user.profileId,
        places,
        watching,
      ),
    };
  }

  // Posts of the Profiles the viewer keeps as Favorites, newest first.
  @Get('favorites')
  @MemberAllowed('browse')
  @UseGuards(JwtAuthGuard)
  @ApiResponse({ status: 200 })
  async getFavorites(
    @CurrentUser() user: CurrentUserData,
    @Query() pagination: PaginationDto,
  ) {
    return this.feedService.getFavoritesFeed(user.profileId, pagination);
  }
}
