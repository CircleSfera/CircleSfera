import {
  AD_REJECTION_REASON_MAX_LENGTH,
  AD_REJECTION_REASON_MIN_LENGTH,
  AD_REVIEW_STATUSES,
  type AdReviewStatus,
  CAMPAIGN_AD_REJECTION_RULES,
  type CampaignAdRejectionRule,
  type DecideAdInput,
} from '@circlesfera/shared';
import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsISO8601,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
  ValidateIf,
} from 'class-validator';
import { PaginationDto } from '../../common/dto/pagination.dto.js';

// Which ads staff list: those that wait, unless another state is asked for.
export class AdReviewQueryDto extends PaginationDto {
  @ApiProperty({ required: false, enum: AD_REVIEW_STATUSES })
  @IsOptional()
  @IsIn(AD_REVIEW_STATUSES)
  status?: AdReviewStatus;
}

const DECISIONS = ['APPROVED', 'REJECTED'] as const;

// A rejection always names the rule and the facts: the advertiser reads both
// and may appeal them.
export class DecideAdDto implements DecideAdInput {
  @ApiProperty({ enum: DECISIONS })
  @IsIn(DECISIONS)
  decision!: (typeof DECISIONS)[number];

  @ApiProperty({ type: () => String, format: 'date-time' })
  @IsISO8601({ strict: true })
  submittedAt!: string;

  @ApiProperty({ required: false, enum: CAMPAIGN_AD_REJECTION_RULES })
  @ValidateIf((dto: DecideAdDto) => dto.decision === 'REJECTED')
  @IsIn(CAMPAIGN_AD_REJECTION_RULES)
  rule?: CampaignAdRejectionRule;

  @ApiProperty({
    required: false,
    type: () => String,
    minLength: AD_REJECTION_REASON_MIN_LENGTH,
    maxLength: AD_REJECTION_REASON_MAX_LENGTH,
  })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @ValidateIf((dto: DecideAdDto) => dto.decision === 'REJECTED')
  @IsString()
  @MinLength(AD_REJECTION_REASON_MIN_LENGTH)
  @MaxLength(AD_REJECTION_REASON_MAX_LENGTH)
  reason?: string;

  @ApiProperty({ required: false, type: () => Boolean })
  @IsOptional()
  @IsBoolean()
  addressChecked?: boolean;
}
