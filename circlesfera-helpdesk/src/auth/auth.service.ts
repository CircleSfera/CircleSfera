import { Inject, Injectable } from '@nestjs/common';
import type {
  HelpdeskAgent,
  HelpdeskAgentAuthEventKind,
  HelpdeskChallengeKind,
  HelpdeskOrganization,
  HelpdeskSignInChallenge,
  Prisma,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { normalizeEmail } from './agent-email.js';
import { AUTH_CONFIG, type AuthConfig } from './auth.config.js';
import { AuthErrorCode, authError } from './auth.errors.js';
import { recordAuthEvent } from './auth-events.js';
import { passwords } from './passwords.js';
import { openSecret, sealSecret } from './secret-box.js';
import { SessionsService, type SignedIn } from './sessions.service.js';
import {
  newRecoveryCode,
  newToken,
  RECOVERY_CODE_COUNT,
  recoveryCodeHash,
  tokenHash,
} from './tokens.js';
import { totp } from './totp.js';

const MINUTE_MS = 60 * 1000;
/** Wrong passwords and codes in a row before an agent is locked. */
export const LOCK_AFTER_FAILURES = 5;
export const LOCK_MS = 15 * MINUTE_MS;
/** How long the step between the password and the session lasts. */
export const CHALLENGE_MS = 5 * MINUTE_MS;
export const CHALLENGE_MAX_ATTEMPTS = 5;

export type ChallengeStep =
  | { step: 'second_factor'; challenge: string }
  | { step: 'enroll'; challenge: string; otpauthUri: string };

export type SecondFactorInput = { challenge: string } & (
  | { code: string }
  | { recoveryCode: string }
);

type LiveChallenge = {
  challenge: HelpdeskSignInChallenge;
  agent: HelpdeskAgent;
  secret: string;
};

type Db = Prisma.TransactionClient;

const invalidCredentials = () => authError(AuthErrorCode.INVALID_CREDENTIALS);
const invalidChallenge = () => authError(AuthErrorCode.INVALID_CHALLENGE);
const invalidCode = () => authError(AuthErrorCode.INVALID_CODE);
const invalidInvitation = () => authError(AuthErrorCode.INVALID_INVITATION);

/** An agent that may try now: not disabled, and not locked. */
function mayTry(now = new Date()) {
  return {
    disabledAt: null,
    OR: [{ lockedUntil: null }, { lockedUntil: { lte: now } }],
  } satisfies Prisma.HelpdeskAgentWhereInput;
}

function isLocked(agent: HelpdeskAgent, now: number): boolean {
  return agent.lockedUntil !== null && agent.lockedUntil.getTime() > now;
}

/** Uses a challenge once; a second use, at the same time or later, fails. */
async function takeChallenge(db: Db, id: string) {
  const taken = await db.helpdeskSignInChallenge.updateMany({
    where: { id, usedAt: null },
    data: { usedAt: new Date() },
  });
  if (taken.count !== 1) throw invalidChallenge();
}

/** Locks an agent that is not locked yet, and starts its count again. */
async function lockAgent(db: Db, agent: HelpdeskAgent) {
  const now = new Date();
  const locked = await db.helpdeskAgent.updateMany({
    where: {
      id: agent.id,
      OR: [{ lockedUntil: null }, { lockedUntil: { lte: now } }],
    },
    data: {
      failedSignIns: 0,
      lockedUntil: new Date(now.getTime() + LOCK_MS),
    },
  });
  if (locked.count === 1) {
    await recordAuthEvent(db, agent.organizationId, agent.id, 'LOCKED');
  }
}

/**
 * The agents' own sign-in: a password, then a mandatory second factor
 * (TOTP, or one of ten recovery codes), then an opaque session.
 *
 * Every password or code is counted before it is checked, by one guarded
 * write that refuses a locked or disabled agent: requests sent side by side
 * cannot check more than five between them.
 */
@Injectable()
export class AuthService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AUTH_CONFIG) private readonly config: AuthConfig,
    @Inject(SessionsService) private readonly sessions: SessionsService,
  ) {}

  /**
   * The password step. Every refusal is the same answer, and takes as long:
   * without an agent to compare against, a dummy hash is.
   */
  async signIn(input: {
    organization: string;
    email: string;
    password: string;
  }): Promise<ChallengeStep> {
    const organization = await this.prisma.helpdeskOrganization.findUnique({
      where: { slug: input.organization },
    });
    const agent =
      organization === null
        ? null
        : await this.prisma.helpdeskAgent.findUnique({
            where: {
              organizationId_email: {
                organizationId: organization.id,
                email: normalizeEmail(input.email),
              },
            },
          });
    if (
      organization === null ||
      agent === null ||
      agent.passwordHash === null
    ) {
      await passwords.matches(await passwords.dummyHash(), input.password);
      if (organization !== null) {
        await recordAuthEvent(
          this.prisma,
          organization.id,
          agent?.id ?? null,
          'SIGN_IN_FAILED',
        );
      }
      throw invalidCredentials();
    }
    const claimed = await this.claimAttempt(agent);
    if (claimed === null) {
      // Locked or disabled: refused whatever the password, and as slowly.
      await passwords.matches(await passwords.dummyHash(), input.password);
      throw invalidCredentials();
    }
    if (!(await passwords.matches(agent.passwordHash, input.password))) {
      await this.recordFailure(agent, 'SIGN_IN_FAILED', claimed);
      throw invalidCredentials();
    }
    // A right password is not a failure: its count is given back.
    await this.prisma.helpdeskAgent.updateMany({
      where: { id: agent.id, failedSignIns: { gt: 0 } },
      data: { failedSignIns: { decrement: 1 } },
    });
    return this.openChallenge(agent, organization);
  }

  /**
   * Sets the first password with an invitation, then goes on to enrolling
   * the second factor.
   */
  async acceptInvitation(input: {
    token: string;
    password: string;
  }): Promise<ChallengeStep> {
    if (!passwords.acceptable(input.password)) {
      throw authError(AuthErrorCode.PASSWORD_NOT_ACCEPTED);
    }
    const invitation = await this.prisma.helpdeskAgentInvitation.findUnique({
      where: { tokenHash: tokenHash(input.token) },
      include: { agent: { include: { organization: true } } },
    });
    if (
      invitation === null ||
      invitation.usedAt !== null ||
      invitation.expiresAt.getTime() <= Date.now() ||
      invitation.agent.disabledAt !== null
    ) {
      throw invalidInvitation();
    }
    const passwordHash = await passwords.hash(input.password);
    const { agent } = invitation;
    await this.prisma.$transaction(async (tx) => {
      const taken = await tx.helpdeskAgentInvitation.updateMany({
        where: { id: invitation.id, usedAt: null },
        data: { usedAt: new Date() },
      });
      if (taken.count !== 1) throw invalidInvitation();
      await tx.helpdeskAgent.update({
        where: { id: agent.id },
        data: { passwordHash },
      });
      await recordAuthEvent(
        tx,
        agent.organizationId,
        agent.id,
        'INVITATION_ACCEPTED',
      );
    });
    return this.openChallenge(agent, agent.organization);
  }

  /**
   * Enrolling: a right code made with the offered secret turns the second
   * factor on, gives the ten recovery codes (shown this once) and a session.
   */
  async enroll(input: {
    challenge: string;
    code: string;
  }): Promise<{ recoveryCodes: string[]; session: string }> {
    const { challenge, agent, secret } = await this.liveChallenge(
      input.challenge,
      'ENROLL',
    );
    const claimed = await this.claimCodeAttempt(challenge, agent);
    const step = totp.timeStep(secret, input.code);
    if (step === null) {
      await this.recordFailure(agent, 'SECOND_FACTOR_FAILED', claimed);
      throw invalidCode();
    }
    const recoveryCodes = Array.from(
      { length: RECOVERY_CODE_COUNT },
      newRecoveryCode,
    );
    const session = await this.prisma.$transaction(async (tx) => {
      await takeChallenge(tx, challenge.id);
      // Only an agent without a second factor enrols one: two enrolments
      // started side by side do not both win.
      const enrolled = await tx.helpdeskAgent.updateMany({
        where: { id: agent.id, totpEnabledAt: null },
        data: {
          totpSecret: challenge.totpSecret,
          totpEnabledAt: new Date(),
          totpLastTimeStep: step,
        },
      });
      if (enrolled.count !== 1) throw invalidChallenge();
      await tx.helpdeskRecoveryCode.deleteMany({
        where: { agentId: agent.id },
      });
      await tx.helpdeskRecoveryCode.createMany({
        data: recoveryCodes.map((code) => ({
          agentId: agent.id,
          codeHash: recoveryCodeHash(this.config.recoveryCodeKey, code),
        })),
      });
      return this.finishSignIn(tx, agent, 'ENROLLED');
    });
    return { recoveryCodes, session };
  }

  /** The second factor: a TOTP code or a recovery code; returns a session. */
  async secondFactor(input: SecondFactorInput): Promise<string> {
    const { challenge, agent, secret } = await this.liveChallenge(
      input.challenge,
      'SECOND_FACTOR',
    );
    const claimed = await this.claimCodeAttempt(challenge, agent);
    if ('recoveryCode' in input) {
      return this.withRecoveryCode(
        challenge,
        agent,
        input.recoveryCode,
        claimed,
      );
    }
    const step = totp.timeStep(secret, input.code);
    const last = agent.totpLastTimeStep;
    // A code already taken, or an earlier one, is a wrong code.
    if (step === null || (last !== null && step <= last)) {
      await this.recordFailure(agent, 'SECOND_FACTOR_FAILED', claimed);
      throw invalidCode();
    }
    return this.prisma.$transaction(async (tx) => {
      await takeChallenge(tx, challenge.id);
      // Kept by the same write that checks it: the same code sent twice at
      // once is taken once.
      const taken = await tx.helpdeskAgent.updateMany({
        where: {
          id: agent.id,
          OR: [{ totpLastTimeStep: null }, { totpLastTimeStep: { lt: step } }],
        },
        data: { totpLastTimeStep: step },
      });
      if (taken.count !== 1) throw invalidCode();
      return this.finishSignIn(tx, agent);
    });
  }

  /** Ends this session. */
  async signOut(signedIn: SignedIn): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await this.sessions.revoke(tx, signedIn.sessionId);
      await recordAuthEvent(
        tx,
        signedIn.organization.id,
        signedIn.agent.id,
        'SIGNED_OUT',
      );
    });
  }

  /** Ends every session of the agent, this one included. */
  async signOutEverywhere(signedIn: SignedIn): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await this.sessions.revokeAll(tx, signedIn.agent.id);
      await recordAuthEvent(
        tx,
        signedIn.organization.id,
        signedIn.agent.id,
        'SIGNED_OUT_EVERYWHERE',
      );
    });
  }

  private async withRecoveryCode(
    challenge: HelpdeskSignInChallenge,
    agent: HelpdeskAgent,
    recoveryCode: string,
    claimed: number,
  ): Promise<string> {
    const stored = await this.prisma.helpdeskRecoveryCode.findUnique({
      where: {
        agentId_codeHash: {
          agentId: agent.id,
          codeHash: recoveryCodeHash(this.config.recoveryCodeKey, recoveryCode),
        },
      },
    });
    if (stored === null || stored.usedAt !== null) {
      await this.recordFailure(agent, 'SECOND_FACTOR_FAILED', claimed);
      throw invalidCode();
    }
    return this.prisma.$transaction(async (tx) => {
      await takeChallenge(tx, challenge.id);
      const taken = await tx.helpdeskRecoveryCode.updateMany({
        where: { id: stored.id, usedAt: null },
        data: { usedAt: new Date() },
      });
      if (taken.count !== 1) throw invalidCode();
      return this.finishSignIn(tx, agent, 'RECOVERY_CODE_USED');
    });
  }

  /** The step after a right password: a code, or enrolling a second factor. */
  private async openChallenge(
    agent: HelpdeskAgent,
    organization: HelpdeskOrganization,
  ): Promise<ChallengeStep> {
    const challenge = newToken();
    const data = {
      agentId: agent.id,
      tokenHash: tokenHash(challenge),
      expiresAt: new Date(Date.now() + CHALLENGE_MS),
    };
    if (agent.totpEnabledAt !== null) {
      await this.prisma.helpdeskSignInChallenge.create({
        data: { ...data, kind: 'SECOND_FACTOR' },
      });
      return { step: 'second_factor', challenge };
    }
    // The secret is kept on the challenge until a code made with it is right.
    const secret = totp.newSecret();
    await this.prisma.helpdeskSignInChallenge.create({
      data: {
        ...data,
        kind: 'ENROLL',
        totpSecret: sealSecret(this.config.totpKey, secret),
      },
    });
    const otpauthUri = totp.uri(
      `${organization.name} Help Desk`,
      agent.email,
      secret,
    );
    return { step: 'enroll', challenge, otpauthUri };
  }

  /**
   * A challenge that can still be used, with its agent and the TOTP secret
   * to check against: the offered one while enrolling, the agent's after.
   */
  private async liveChallenge(
    token: string,
    kind: HelpdeskChallengeKind,
  ): Promise<LiveChallenge> {
    const found = await this.prisma.helpdeskSignInChallenge.findUnique({
      where: { tokenHash: tokenHash(token) },
      include: { agent: true },
    });
    const now = Date.now();
    if (
      found === null ||
      found.kind !== kind ||
      found.usedAt !== null ||
      found.expiresAt.getTime() <= now ||
      found.attempts >= CHALLENGE_MAX_ATTEMPTS ||
      found.agent.disabledAt !== null ||
      isLocked(found.agent, now)
    ) {
      throw invalidChallenge();
    }
    const { agent, ...challenge } = found;
    const sealed = kind === 'ENROLL' ? challenge.totpSecret : agent.totpSecret;
    if (sealed === null) throw invalidChallenge();
    return {
      challenge,
      agent,
      secret: openSecret(this.config.totpKey, sealed),
    };
  }

  /**
   * Counts one password or code of an agent before it is checked, in one
   * guarded UPDATE ... RETURNING: the new count, or null when the agent is
   * locked or disabled. What was read before does not decide.
   */
  private async claimAttempt(agent: HelpdeskAgent): Promise<number | null> {
    const [claimed] = await this.prisma.helpdeskAgent.updateManyAndReturn({
      where: { id: agent.id, ...mayTry() },
      data: { failedSignIns: { increment: 1 } },
      select: { failedSignIns: true },
    });
    if (claimed === undefined) return null;
    if (claimed.failedSignIns > LOCK_AFTER_FAILURES) {
      // More were sent at once than may be checked: this one is not.
      await lockAgent(this.prisma, agent);
      return null;
    }
    return claimed.failedSignIns;
  }

  /** The same for a code, counted on its challenge too. */
  private async claimCodeAttempt(
    challenge: HelpdeskSignInChallenge,
    agent: HelpdeskAgent,
  ): Promise<number> {
    const [counted] =
      await this.prisma.helpdeskSignInChallenge.updateManyAndReturn({
        where: {
          id: challenge.id,
          usedAt: null,
          attempts: { lt: CHALLENGE_MAX_ATTEMPTS },
        },
        data: { attempts: { increment: 1 } },
        select: { id: true },
      });
    const claimed =
      counted === undefined ? null : await this.claimAttempt(agent);
    if (claimed === null) throw invalidChallenge();
    return claimed;
  }

  /**
   * A wrong password or code, already counted: recorded, and the fifth in a
   * row locks the agent for 15 minutes.
   */
  private async recordFailure(
    agent: HelpdeskAgent,
    kind: HelpdeskAgentAuthEventKind,
    claimed: number,
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await recordAuthEvent(tx, agent.organizationId, agent.id, kind);
      if (claimed >= LOCK_AFTER_FAILURES) await lockAgent(tx, agent);
    });
  }

  /**
   * A whole sign-in: the count starts again and a session opens, unless the
   * agent was locked or disabled in the meantime.
   */
  private async finishSignIn(
    tx: Db,
    agent: HelpdeskAgent,
    event?: HelpdeskAgentAuthEventKind,
  ): Promise<string> {
    const finished = await tx.helpdeskAgent.updateMany({
      where: { id: agent.id, ...mayTry() },
      data: { failedSignIns: 0 },
    });
    if (finished.count !== 1) throw invalidChallenge();
    if (event !== undefined) {
      await recordAuthEvent(tx, agent.organizationId, agent.id, event);
    }
    await recordAuthEvent(tx, agent.organizationId, agent.id, 'SIGNED_IN');
    return this.sessions.open(tx, agent.id);
  }
}
