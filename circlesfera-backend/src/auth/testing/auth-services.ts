import type { ConfigService } from '@nestjs/config';
import type { JwtService } from '@nestjs/jwt';
import type { Queue } from 'bullmq';
import type { Cache } from 'cache-manager';
import type { DeviceSignalService } from '../../abuse/device-signal.service.js';
import type { TurnstileService } from '../../abuse/turnstile.service.js';
import type { CryptoService } from '../../common/services/crypto.service.js';
import type { AccountEmailsService } from '../../email/account-emails.service.js';
import type { EmailDeliveryService } from '../../email/email-delivery.service.js';
import type { PrismaService } from '../../prisma/prisma.service.js';
import type { SystemSettingsService } from '../../system-settings/system-settings.service.js';
import type { WaitlistService } from '../../waitlist/waitlist.service.js';
import { AuthService } from '../auth.service.js';
import { AuthSessionsService } from '../auth-sessions.service.js';
import type { PasswordChangeLimit } from '../password-change-limit.js';
import { PasswordsService } from '../passwords.service.js';
import { RegistrationService } from '../registration.service.js';
import type { AccountStateService } from '../services/account-state.service.js';
import type { SignInNotices } from '../sign-in-notices.js';
import type { TwoFactorTries } from '../two-factor/two-factor-tries.js';

/** The services of accounts and sign-ins, joined as the module joins them. */
export function authServices(fakes: {
  prisma: unknown;
  jwt?: unknown;
  config?: unknown;
  emails?: unknown;
  delivery?: unknown;
  queue?: unknown;
  settings?: unknown;
  turnstile?: unknown;
  devices?: unknown;
  cache?: unknown;
  crypto?: unknown;
  accountState?: unknown;
  passwordTries?: unknown;
  waitlist?: unknown;
  codeTries?: unknown;
  notices?: unknown;
}) {
  const prisma = fakes.prisma as PrismaService;
  const jwt = fakes.jwt as JwtService;
  const config = fakes.config as ConfigService;
  const emails = fakes.emails as AccountEmailsService;
  const turnstile = fakes.turnstile as TurnstileService;
  const devices = fakes.devices as DeviceSignalService;
  const cache = fakes.cache as Cache;
  const passwords = new PasswordsService(
    prisma,
    emails,
    fakes.passwordTries as PasswordChangeLimit,
  );
  const sessions = new AuthSessionsService(
    prisma,
    jwt,
    config,
    fakes.accountState as AccountStateService,
  );
  return {
    passwords,
    sessions,
    signIn: new AuthService(
      passwords,
      sessions,
      prisma,
      jwt,
      config,
      emails,
      fakes.queue as Queue,
      turnstile,
      devices,
      cache,
      fakes.crypto as CryptoService,
      fakes.codeTries as TwoFactorTries,
      fakes.notices as SignInNotices,
    ),
    registration: new RegistrationService(
      sessions,
      prisma,
      emails,
      fakes.delivery as EmailDeliveryService,
      fakes.settings as SystemSettingsService,
      turnstile,
      devices,
      cache,
      fakes.waitlist as WaitlistService,
    ),
  };
}
