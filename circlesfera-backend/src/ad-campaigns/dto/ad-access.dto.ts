import {
  AD_ACCESS_WITHDRAWAL_REASONS,
  AD_REJECTION_REASON_MAX_LENGTH,
  AD_REJECTION_REASON_MIN_LENGTH,
  type AdAccessWithdrawalReason,
  type WithdrawAdAccessInput,
} from '@circlesfera/shared';
import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsIn, IsString, IsUUID, MaxLength, MinLength } from 'class-validator';

// The person reads the reason and the explanation, and may appeal them.
export class WithdrawAdAccessDto implements WithdrawAdAccessInput {
  @ApiProperty({ type: () => String })
  @IsUUID()
  profileId!: string;

  @ApiProperty({ enum: AD_ACCESS_WITHDRAWAL_REASONS })
  @IsIn(AD_ACCESS_WITHDRAWAL_REASONS)
  reason!: AdAccessWithdrawalReason;

  @ApiProperty({
    type: () => String,
    minLength: AD_REJECTION_REASON_MIN_LENGTH,
    maxLength: AD_REJECTION_REASON_MAX_LENGTH,
  })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(AD_REJECTION_REASON_MIN_LENGTH)
  @MaxLength(AD_REJECTION_REASON_MAX_LENGTH)
  explanation!: string;
}
