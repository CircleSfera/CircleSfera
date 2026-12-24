import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { AD_CAMPAIGNS_PAGE_DEFAULT } from '../ad-campaigns.service.js';

const AD_CAMPAIGNS_PAGE_MAX = 50;

// Which page of the posts to advertise is asked for.
export class AdPostsQueryDto {
  @ApiProperty({ required: false, type: () => String, maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  cursor?: string;
}

// Which page of the campaigns is asked for.
export class AdCampaignsQueryDto extends AdPostsQueryDto {
  @ApiProperty({
    required: false,
    type: () => Number,
    default: AD_CAMPAIGNS_PAGE_DEFAULT,
    minimum: 1,
    maximum: AD_CAMPAIGNS_PAGE_MAX,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(AD_CAMPAIGNS_PAGE_MAX)
  limit?: number;
}
