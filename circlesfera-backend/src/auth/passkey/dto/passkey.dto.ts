import { ApiProperty } from '@nestjs/swagger';
import type {
  AuthenticationResponseJSON,
  RegistrationResponseJSON,
} from '@simplewebauthn/server';
import { IsNotEmpty, IsObject, IsOptional, IsString } from 'class-validator';

export class RegisterPasskeyDto {
  @ApiProperty({ required: true, type: () => Object })
  @IsNotEmpty()
  @IsObject()
  registrationResponse!: RegistrationResponseJSON;

  @ApiProperty({ required: false, type: () => String })
  @IsOptional()
  @IsString()
  label?: string;
}

export class GetPasskeyOptionsDto {
  // Not read: an app opened before signing in named nobody still sends it.
  @ApiProperty({ required: false, deprecated: true, type: () => String })
  @IsOptional()
  @IsString()
  email?: string;
}

// Body of DELETE /auth/passkey/:id: a fresh passkey assertion (step-up).
export class DeletePasskeyDto {
  @ApiProperty({ required: true, type: () => Object })
  @IsNotEmpty()
  @IsObject()
  authenticationResponse!: AuthenticationResponseJSON;
}

export class AuthenticatePasskeyDto {
  // Not read, as in GetPasskeyOptionsDto: the passkey says whose it is.
  @ApiProperty({ required: false, deprecated: true, type: () => String })
  @IsOptional()
  @IsString()
  email?: string;

  @ApiProperty({ required: true, type: () => Object })
  @IsNotEmpty()
  @IsObject()
  authenticationResponse!: AuthenticationResponseJSON;
}
