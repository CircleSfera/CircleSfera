import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsEmail, IsNotEmpty } from 'class-validator';
import { normalizeEmail } from '../../common/utils/email.util.js';

export class RequestResetDto {
  // Read in its one form, trimmed and in lower case, as signing in reads it.
  @ApiProperty({ required: true, type: () => String, format: 'email' })
  @Transform(({ value }) =>
    typeof value === 'string' ? normalizeEmail(value) : value,
  )
  @IsEmail()
  @IsNotEmpty()
  email!: string;
}
