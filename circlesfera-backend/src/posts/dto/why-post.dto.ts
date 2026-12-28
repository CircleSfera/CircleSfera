import { ApiProperty } from '@nestjs/swagger';
import { IsIn, IsOptional } from 'class-validator';
import type { WhyPlace } from '../post-why.service.js';

export class WhyPostDto {
  @ApiProperty({
    required: false,
    enum: ['FRAMES'],
    description: 'Where the post was seen, when that place has its own order',
  })
  @IsOptional()
  @IsIn(['FRAMES'])
  place?: WhyPlace;
}
