import { ApiProperty, PickType } from '@nestjs/swagger';
import type { Locale } from '@prisma/client';
import { Transform } from 'class-transformer';
import {
  IsEmail,
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';
import { SUPPORTED_LOCALES } from '../../common/constants/locale.constants.js';
import { CreateTicketDto } from '../../helpdesk/dto/create-ticket.dto.js';

// A request sent without signing in: what a signed-in request asks for, plus
// the address to answer to, the language of the emails and the bot check.
// No account can be named: the address alone is not proof of one.
export class CreateGuestTicketDto extends PickType(CreateTicketDto, [
  'subject',
  'message',
  'category',
] as const) {
  @ApiProperty({
    required: true,
    type: () => String,
    maxLength: 320,
    format: 'email',
  })
  @Transform(({ value }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  )
  @IsEmail()
  @MaxLength(320)
  email!: string;

  @ApiProperty({ required: false, enum: SUPPORTED_LOCALES })
  @IsOptional()
  @IsIn(SUPPORTED_LOCALES)
  locale?: Locale;

  @ApiProperty({ required: false, type: () => String })
  @IsOptional()
  @IsString()
  @MaxLength(4096)
  captchaToken?: string;
}
