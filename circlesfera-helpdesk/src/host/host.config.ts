import { Module } from '@nestjs/common';
import { deriveKey, isRelaxedEnvironment, keyOf } from '../auth/auth.config.js';

/** What the calls to the hosts need from the environment, read once at start. */
export interface HostConfig {
  /** The AES-256-GCM key the hosts' signing secrets are kept with. */
  signingSecretKey: Buffer;
  /**
   * Whether a host on this machine may be reached over plain HTTP: in
   * development and test only.
   */
  allowLocalHttp: boolean;
}

export const HOST_CONFIG = Symbol('HOST_CONFIG');

// A key of its own, apart from the sign-in key, with a label for its one use
// so that another use of the same key later gets another derived key.
export const HOST_SIGNING_SECRET_KEY_INFO =
  'circlesfera-helpdesk/host-signing-secret-box/v1';

/**
 * Reads the settings of the calls to the hosts; stops the start when one is
 * missing or malformed, as HELPDESK_AUTH_KEY does.
 */
export function loadHostConfig(env: NodeJS.ProcessEnv = process.env) {
  const config: HostConfig = {
    signingSecretKey: deriveKey(
      keyOf('HELPDESK_HOST_SECRETS_KEY', env.HELPDESK_HOST_SECRETS_KEY),
      HOST_SIGNING_SECRET_KEY_INFO,
    ),
    allowLocalHttp: isRelaxedEnvironment(env),
  };
  return config;
}

/** The settings of the calls to the hosts, read when the app starts. */
@Module({
  providers: [{ provide: HOST_CONFIG, useFactory: () => loadHostConfig() }],
  exports: [HOST_CONFIG],
})
export class HostConfigModule {}
