import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

/** The link of an email. */
export class SecondStepResetLinkDto {
  @ApiProperty({ required: true, type: () => String })
  @IsString()
  @MaxLength(128)
  token!: string;
}

/** The link, and the password of the sign-in it is for. */
export class ConfirmSecondStepResetDto extends SecondStepResetLinkDto {
  @ApiProperty({ required: true, type: () => String })
  @IsString()
  @IsNotEmpty()
  @MaxLength(1024)
  password!: string;
}
