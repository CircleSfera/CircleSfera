import { ApiProperty } from '@nestjs/swagger';
import { TicketCategory } from '@prisma/client';
import {
  IsEmail,
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  ValidateIf,
} from 'class-validator';

export class CreateTicketDto {
  @ApiProperty({ required: false, type: () => String, format: 'email' })
  @IsOptional()
  @IsEmail()
  email?: string;

  @ApiProperty({ required: true, type: () => String, maxLength: 100 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  subject!: string;

  @ApiProperty({ required: true, type: () => String, maxLength: 2000 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  message!: string;

  // What the ticket is about; a ticket without one is filed under OTHER.
  // Not null: @IsOptional would let null through, and the column has no
  // empty value, so the insert would fail with a 500 instead of a 400.
  @ApiProperty({
    required: false,
    enum: ['OTHER', 'ACCOUNT', 'PAYMENTS', 'CONTENT'],
  })
  @ValidateIf((_dto, value) => value !== undefined)
  @IsEnum(TicketCategory)
  category?: TicketCategory;

  @ApiProperty({ required: false, type: () => String })
  @IsOptional()
  @IsString()
  userId?: string;
}
