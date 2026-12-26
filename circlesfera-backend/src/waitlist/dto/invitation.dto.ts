import { ApiProperty } from '@nestjs/swagger';
import { IsString, MaxLength } from 'class-validator';

export class InvitationDto {
  @ApiProperty({ required: true, type: () => String, maxLength: 256 })
  @IsString()
  @MaxLength(256)
  token!: string;
}
