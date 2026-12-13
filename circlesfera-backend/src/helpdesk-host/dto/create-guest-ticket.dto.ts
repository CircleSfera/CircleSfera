import { ApiProperty, PickType } from '@nestjs/swagger';
import { type Locale, TicketCategory } from '@prisma/client';
import { Transform } from 'class-transformer';
import {
  IsEmail,
  IsEnum,
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
  ValidateIf,
} from 'class-validator';
import { SUPPORTED_LOCALES } from '../../common/constants/locale.constants.js';
import { CreateTicketDto } from '../../helpdesk/dto/create-ticket.dto.js';

// A request sent without signing in: what a signed-in request asks for, plus
// the address to answer to, the language of the emails and the bot check.
// No account can be named: the address alone is not proof of one.
export class CreateGuestTicketDto extends PickType(CreateTicketDto, [
  'subject',
  'message',
] as const) {
  // Left out, the request is filed under OTHER. Not null: @IsOptional would
  // let null through, and the column has no empty value, so the insert would
  // fail after the bot check and the limit had counted the request.
  @ApiProperty({
    required: false,
    enum: ['OTHER', 'ACCOUNT', 'PAYMENTS', 'CONTENT'],
  })
  @ValidateIf((_dto, value) => value !== undefined)
  @IsEnum(TicketCategory)
  category?: TicketCategory;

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
