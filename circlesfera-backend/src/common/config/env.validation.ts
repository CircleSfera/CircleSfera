import { plainToInstance, Transform, Type } from 'class-transformer';
import {
  IsEnum,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  MinLength,
  validateSync,
} from 'class-validator';

/** The organization the Help Desk's own commands create for CircleSfera. */
export const DEFAULT_HELPDESK_HOST_ORGANIZATION = 'circlesfera';
/** An organization slug, as the Help Desk accepts one. */
export const HELPDESK_ORGANIZATION_SLUG =
  /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;
/**
 * The Help Desk makes each signing secret from 32 random bytes (43
 * characters in base64url); a shorter one is not one of them.
 */
export const HELPDESK_HOST_SIGNING_SECRET_MIN_LENGTH = 32;

export enum Environment {
  Development = 'development',
  Production = 'production',
  Test = 'test',
}

export class EnvironmentVariables {
  @IsEnum(Environment)
  @IsOptional()
  NODE_ENV: Environment = Environment.Development;

  @Type(() => Number)
  @IsNumber()
  @IsOptional()
  PORT = 3000;

  @IsString()
  @IsOptional()
  DATABASE_URL?: string;

  @IsString()
  @IsOptional()
  JWT_SECRET?: string;

  @IsString()
  @IsOptional()
  JWT_ADMIN_SECRET?: string;

  @IsString()
  @IsOptional()
  CSRF_SECRET?: string;

  @IsString()
  @IsOptional()
  FRONTEND_URL = 'http://localhost:5173';

  @IsString()
  @IsOptional()
  REDIS_HOST = 'localhost';

  @Type(() => Number)
  @IsNumber()
  @IsOptional()
  REDIS_PORT = 6379;

  @IsString()
  @IsOptional()
  REDIS_PASSWORD?: string;

  @IsString()
  @IsOptional()
  SLACK_WEBHOOK_URL?: string;

  @IsString()
  @IsOptional()
  SLACK_WEBHOOK_ALERTS?: string;

  @IsString()
  @IsOptional()
  SLACK_WEBHOOK_MODERATION?: string;

  @IsString()
  @IsOptional()
  SLACK_WEBHOOK_PAYMENTS?: string;

  @IsString()
  @IsOptional()
  SLACK_WEBHOOK_SUPPORT?: string;

  // Help Desk email in. With any of the three missing it is off.
  @IsString()
  @IsOptional()
  HELPDESK_REPLY_DOMAIN?: string;

  @IsString()
  @IsOptional()
  HELPDESK_REPLY_SECRET?: string;

  @IsString()
  @IsOptional()
  HELPDESK_INBOUND_TOKEN?: string;

  // CircleSfera as the host of the Help Desk: the secret the Help Desk signs
  // its calls with for CircleSfera's organization. Unset or blank, the
  // routes the Help Desk calls do not exist. Trimmed before its length is
  // checked, as the routes trim it before signing with it.
  @Transform(({ value }) =>
    typeof value === 'string' ? value.trim() || undefined : value,
  )
  @IsString()
  @MinLength(HELPDESK_HOST_SIGNING_SECRET_MIN_LENGTH)
  @IsOptional()
  HELPDESK_HOST_SIGNING_SECRET?: string;

  // The slug of CircleSfera's organization in the Help Desk. Blank, it is
  // the default, as the routes the Help Desk calls take it.
  @Transform(({ value }) =>
    typeof value === 'string' && value.trim() === ''
      ? DEFAULT_HELPDESK_HOST_ORGANIZATION
      : value,
  )
  @Matches(HELPDESK_ORGANIZATION_SLUG)
  @IsOptional()
  HELPDESK_HOST_ORGANIZATION = DEFAULT_HELPDESK_HOST_ORGANIZATION;
}

/**
 * Validates and transforms environment variables for the centralized config boundary.
 * Enforces production invariants for critical security credentials.
 */
export function validateEnv(
  config: Record<string, unknown>,
): EnvironmentVariables {
  const validatedConfig = plainToInstance(EnvironmentVariables, config, {
    enableImplicitConversion: true,
  });

  const errors = validateSync(validatedConfig, {
    skipMissingProperties: false,
  });

  if (errors.length > 0) {
    throw new Error(`Environment validation failed: ${errors.toString()}`);
  }

  // Enforce production security invariants
  if (validatedConfig.NODE_ENV === Environment.Production) {
    if (!validatedConfig.JWT_SECRET) {
      throw new Error(
        'Missing JWT_SECRET: A platform JWT secret is strictly required in production environments.',
      );
    }
    if (!validatedConfig.JWT_ADMIN_SECRET) {
      throw new Error(
        'Missing JWT_ADMIN_SECRET: A dedicated admin JWT secret is strictly required in production environments.',
      );
    }
    if (validatedConfig.JWT_SECRET === validatedConfig.JWT_ADMIN_SECRET) {
      throw new Error(
        'Invalid JWT_ADMIN_SECRET: Admin JWT secret cannot be identical to user platform JWT_SECRET in production.',
      );
    }
    if (!validatedConfig.CSRF_SECRET) {
      throw new Error(
        'Missing CSRF_SECRET: CSRF_SECRET is strictly required in production environments.',
      );
    }
  }

  return validatedConfig;
}
