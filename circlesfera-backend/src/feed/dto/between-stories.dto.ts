import { ADS_BETWEEN_STORIES_MAX } from '@circlesfera/shared';
import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, Max, Min } from 'class-validator';

export class BetweenStoriesDto {
  @ApiProperty({
    description: 'How many ads fit between the stories being watched',
    minimum: 1,
    maximum: ADS_BETWEEN_STORIES_MAX,
  })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(ADS_BETWEEN_STORIES_MAX)
  places!: number;
}
