import { ADS_BETWEEN_STORIES_MAX } from '@circlesfera/shared';
import { ApiProperty } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsInt,
  IsOptional,
  IsUUID,
  Max,
  Min,
} from 'class-validator';

// As many as fit in an address without a server on the way refusing it.
export const STORIES_WATCHED_MAX = 100;

// Read no further than the first one too many.
const idsIn = ({ value }: { value: unknown }) =>
  typeof value === 'string'
    ? value.split(',', STORIES_WATCHED_MAX + 1).filter(Boolean)
    : value;

export class BetweenStoriesDto {
  @ApiProperty({
    description:
      'The stories being watched, by id and separated by commas: none of them is given as a promoted one. Promoted stories are given only when it is sent, even empty',
    required: false,
    type: String,
  })
  @IsOptional()
  @Transform(idsIn)
  @IsArray()
  @ArrayMaxSize(STORIES_WATCHED_MAX)
  @IsUUID(undefined, { each: true })
  watching?: string[];

  @ApiProperty({
    description:
      'How many ads and promoted stories fit between the stories being watched',
    minimum: 1,
    maximum: ADS_BETWEEN_STORIES_MAX,
  })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(ADS_BETWEEN_STORIES_MAX)
  places!: number;
}
