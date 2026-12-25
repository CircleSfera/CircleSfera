import { ApiProperty } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength } from 'class-validator';
import { POST_CAPTION_MAX_LENGTH } from '../../../posts/dto/create-post.dto.js';

/** What a host writes with the recording they share. */
export class ShareRecordingDto {
  /** Without one, the title of the live. */
  @ApiProperty({
    required: false,
    type: () => String,
    maxLength: POST_CAPTION_MAX_LENGTH,
  })
  @IsOptional()
  @IsString()
  @MaxLength(POST_CAPTION_MAX_LENGTH)
  caption?: string;
}
