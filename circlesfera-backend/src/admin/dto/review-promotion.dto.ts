import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsIn, IsNotEmpty, IsString, MaxLength } from 'class-validator';

// Staff reject a promotion, and always say why: the advertiser is told the
// reason and may appeal it. Nobody approves one, as it is shown once paid.
export class ReviewPromotionDto {
  @ApiProperty({ required: true, enum: ['REJECTED'] })
  @IsIn(['REJECTED'])
  status!: 'REJECTED';

  @ApiProperty({ required: true, type: () => String, maxLength: 500 })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  note!: string;
}
