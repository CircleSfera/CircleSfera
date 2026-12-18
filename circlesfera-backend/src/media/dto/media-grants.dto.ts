import { ApiProperty } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsString,
  MaxLength,
} from 'class-validator';

// How many files one request may ask grants for, and how long an address
// may be.
export const MEDIA_GRANT_PATHS_MAX = 100;
export const MEDIA_GRANT_PATH_MAX_LENGTH = 1024;

// The stored files a session asks grants for, by their /uploads/ address.
export class CreateMediaGrantsDto {
  @ApiProperty({
    type: [String],
    minItems: 1,
    maxItems: MEDIA_GRANT_PATHS_MAX,
    example: ['/uploads/3f2b8c1e-9a4d-4c7b-8e21-5d6f7a8b9c0d.jpg'],
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MEDIA_GRANT_PATHS_MAX)
  @IsString({ each: true })
  @MaxLength(MEDIA_GRANT_PATH_MAX_LENGTH, { each: true })
  paths!: string[];
}

// The granted address of each file asked for, by the address it was asked
// with, and when they stop working. A file that cannot be granted is left
// out.
export class MediaGrantsDto {
  @ApiProperty({ format: 'date-time' })
  expiresAt!: string;

  @ApiProperty({
    type: 'object',
    additionalProperties: { type: 'string' },
    example: {
      '/uploads/3f2b8c1e-9a4d-4c7b-8e21-5d6f7a8b9c0d.jpg':
        '/uploads/g/<grant>/3f2b8c1e-9a4d-4c7b-8e21-5d6f7a8b9c0d.jpg',
    },
  })
  urls!: Record<string, string>;
}
