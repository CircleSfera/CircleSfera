import { ApiProperty } from '@nestjs/swagger';
import { IsInt, Max, Min } from 'class-validator';
import { TOLD_AT_ONCE } from '../../waitlist/waitlist-inviter.service.js';

export class TellWaitlistDto {
  // How many are written to now, those who have waited longest first.
  @ApiProperty({ required: true, type: () => Number, maximum: TOLD_AT_ONCE })
  @IsInt()
  @Min(1)
  @Max(TOLD_AT_ONCE)
  count!: number;
}
