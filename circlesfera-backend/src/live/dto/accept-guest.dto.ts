import { ApiProperty } from '@nestjs/swagger';
import { IsBoolean, IsOptional } from 'class-validator';

export class AcceptGuestDto {
  /**
   * Whether the app told the guest that they are recorded. One not told is
   * not recorded.
   */
  @ApiProperty({ required: false, type: () => Boolean })
  @IsOptional()
  @IsBoolean()
  toldRecorded?: boolean;
}
