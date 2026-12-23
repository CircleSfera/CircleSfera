import {
  AD_NAME_MAX_LENGTH,
  AD_OBJECTIVES,
  type AdObjective,
} from '@circlesfera/shared';
import { ApiProperty, PartialType } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsIn, IsNotEmpty, IsString, MaxLength } from 'class-validator';
import { IsOneLine } from './one-line.js';

export class CreateAdCampaignDto {
  @ApiProperty({ type: () => String, maxLength: AD_NAME_MAX_LENGTH })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @IsNotEmpty()
  @MaxLength(AD_NAME_MAX_LENGTH)
  @IsOneLine()
  name!: string;

  @ApiProperty({ enum: AD_OBJECTIVES })
  @IsIn(AD_OBJECTIVES)
  objective!: AdObjective;
}

// Only what changes; a null is refused, not taken for nothing.
export class UpdateAdCampaignDto extends PartialType(CreateAdCampaignDto, {
  skipNullProperties: false,
}) {}
