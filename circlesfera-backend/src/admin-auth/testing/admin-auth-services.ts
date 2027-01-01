import type { ConfigService } from '@nestjs/config';
import type { JwtService } from '@nestjs/jwt';
import type { CryptoService } from '../../common/services/crypto.service.js';
import type { PrismaService } from '../../prisma/prisma.service.js';
import { AdminCredentialsService } from '../admin-credentials.service.js';
import { AdminOwnAccountService } from '../admin-own-account.service.js';
import { AdminSessionsService } from '../admin-sessions.service.js';
import { AdminSetUpService } from '../admin-set-up.service.js';
import { AdminSignInService } from '../admin-sign-in.service.js';
import type { EnrolmentProofService } from '../enrolment-proof.service.js';

/** The services of the staff sign-in, joined as the module joins them. */
export function adminAuthServices(
  prisma: PrismaService,
  jwtService: JwtService,
  config: ConfigService,
  cryptoService: CryptoService,
  enrolmentProof: EnrolmentProofService,
) {
  const sessions = new AdminSessionsService(prisma, jwtService, config);
  const credentials = new AdminCredentialsService(prisma, cryptoService);
  return {
    sessions,
    signIn: new AdminSignInService(
      sessions,
      credentials,
      prisma,
      jwtService,
      cryptoService,
    ),
    setUp: new AdminSetUpService(
      sessions,
      credentials,
      prisma,
      jwtService,
      cryptoService,
      enrolmentProof,
    ),
    account: new AdminOwnAccountService(
      sessions,
      credentials,
      prisma,
      cryptoService,
    ),
  };
}
