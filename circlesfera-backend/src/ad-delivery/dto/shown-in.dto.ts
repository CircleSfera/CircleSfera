import { AD_PLACEMENTS, type AdPlacement } from '@circlesfera/shared';
import { ApiProperty } from '@nestjs/swagger';
import { IsIn } from 'class-validator';

export class ShownInDto {
  @ApiProperty({
    enum: AD_PLACEMENTS,
    description: 'Where the person saw the ad, or opened it.',
  })
  @IsIn(AD_PLACEMENTS)
  placement!: AdPlacement;
}
