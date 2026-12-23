import {
  AD_REJECTION_REASON_MAX_LENGTH,
  AD_REJECTION_REASON_MIN_LENGTH,
  PROMOTION_REJECTION_RULES,
  type PromotionRejectionRule,
} from '@circlesfera/shared';
import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsIn, IsString, MaxLength, MinLength } from 'class-validator';

// Staff reject a promotion, and always name the rule and the facts: the
// advertiser reads both and may appeal them. Nobody approves one, as it is
// shown once paid.
export class ReviewPromotionDto {
  @ApiProperty({ required: true, enum: ['REJECTED'] })
  @IsIn(['REJECTED'])
  status!: 'REJECTED';

  @ApiProperty({ required: true, enum: PROMOTION_REJECTION_RULES })
  @IsIn(PROMOTION_REJECTION_RULES)
  rule!: PromotionRejectionRule;

  @ApiProperty({
    required: true,
    type: () => String,
    minLength: AD_REJECTION_REASON_MIN_LENGTH,
    maxLength: AD_REJECTION_REASON_MAX_LENGTH,
  })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(AD_REJECTION_REASON_MIN_LENGTH)
  @MaxLength(AD_REJECTION_REASON_MAX_LENGTH)
  reason!: string;
}
