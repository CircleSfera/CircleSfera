import { ApiProperty } from '@nestjs/swagger';
import { Equals, IsIn, IsInt, IsUUID, Min, ValidateIf } from 'class-validator';

export class PlanChangeQueryDto {
  @ApiProperty({ required: true, type: () => String, format: 'uuid' })
  @IsUUID()
  planId!: string;
}

export class ChangePlanDto {
  @ApiProperty({ required: true, type: () => String, format: 'uuid' })
  @IsUUID()
  planId!: string;

  // What the payer was shown: a higher-priced plan that starts now, or a
  // lower-priced one at the next renewal. Another one by now is refused.
  @ApiProperty({ required: true, enum: ['up', 'down'] })
  @IsIn(['up', 'down'])
  direction!: 'up' | 'down';

  // The amount shown for today, in cents: never an amount to charge. The
  // server works out what is owed right before charging it, and refuses the
  // change when that is more than this.
  @ApiProperty({ required: false, type: () => Number })
  @ValidateIf((body: ChangePlanDto) => body.direction === 'up')
  @IsInt()
  @Min(0)
  amountDueCents?: number;

  // A higher-priced plan starts at once: the payer asks for it and accepts
  // paying for the part used if they withdraw, as at checkout.
  @ApiProperty({ required: false, type: () => Boolean })
  @ValidateIf((body: ChangePlanDto) => body.direction === 'up')
  @Equals(true, { message: 'withdrawalConsent must be true' })
  withdrawalConsent?: true;
}
