import {
  startAuthentication,
  startRegistration,
} from '@simplewebauthn/browser';
import {
  AlertCircle,
  CheckCircle,
  Fingerprint,
  Key,
  Loader2,
  Plus,
  Shield,
  Trash2,
} from 'lucide-react';
import type React from 'react';
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { passkeyApi } from '../../services';
import {
  MAX_PASSKEYS_PER_ACCOUNT,
  type PasskeyInfo,
  type SignInProof,
} from '../../services/passkey.service';
import { apiErrorCode, apiErrorMessage } from '../../utils/apiErrorMessage';
import { forgetPasskey } from '../../utils/forgetPasskey';
import { logger } from '../../utils/logger';
import { Button } from '../ui';
import { PasskeyProofDialog } from './PasskeyProofDialog';

/** The change that waits for a confirmation: a new one, or one to remove. */
type PasskeyChange = 'add' | PasskeyInfo;

/** What the browser needs to create a passkey. */
type NewPasskey = Parameters<typeof startRegistration>[0]['optionsJSON'];

/**
 * How long creating a passkey may wait for its press. The server takes it for
 * five minutes: this leaves one for the device to ask the person.
 */
const CREATE_WITHIN_MS = 4 * 60 * 1000;

export const PasskeySettings: React.FC = () => {
  const { t, i18n } = useTranslation();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);
  const [passkeys, setPasskeys] = useState<PasskeyInfo[]>([]);
  const [loadingPasskeys, setLoadingPasskeys] = useState(true);
  // The list could not be read: how many there are is not known.
  const [loadFailed, setLoadFailed] = useState(false);
  // What waits for the person to say who they are, and why it was refused.
  const [change, setChange] = useState<PasskeyChange | null>(null);
  const [proofError, setProofError] = useState<string | null>(null);
  // The person is known and the new passkey is still to be created.
  const [newPasskey, setNewPasskey] = useState<{
    options: NewPasskey;
    before: number;
  } | null>(null);
  const [isBiometricSupported, setIsBiometricSupported] = useState<
    boolean | null
  >(null);

  const fetchPasskeys = useCallback(async () => {
    try {
      setLoadingPasskeys(true);
      const response = await passkeyApi.listPasskeys();
      // Anything but a list is a failed load, not "no passkeys".
      if (!Array.isArray(response.data)) {
        throw new Error('The list of passkeys is not a list');
      }
      setPasskeys(response.data);
      setLoadFailed(false);
    } catch (err) {
      logger.error('Failed to fetch passkeys:', err);
      setLoadFailed(true);
    } finally {
      setLoadingPasskeys(false);
    }
  }, []);

  useEffect(() => {
    fetchPasskeys();

    // Check platform biometric capabilities
    if (
      typeof window !== 'undefined' &&
      window.PublicKeyCredential &&
      PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable
    ) {
      PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable()
        .then((available) => setIsBiometricSupported(available))
        .catch(() => setIsBiometricSupported(false));
    } else {
      setIsBiometricSupported(false);
    }
  }, [fetchPasskeys]);

  // Stays while the answer is on its way: it is said in the dialog.
  const closeProof = useCallback(() => {
    if (!loading) setChange(null);
  }, [loading]);

  const atLimit = passkeys.length >= MAX_PASSKEYS_PER_ACCOUNT;

  const ask = (next: PasskeyChange) => {
    setError(null);
    setProofError(null);
    setNewPasskey(null);
    setSuccess(false);
    setChange(next);
  };

  const beginRegister = async (
    prove: () => Promise<SignInProof>,
    refusal: (err: unknown) => string,
    next: (options: NewPasskey) => unknown,
  ) => {
    setLoading(true);
    setProofError(null);
    try {
      const { data } = await passkeyApi.getRegistrationOptions(await prove());
      await next(data as NewPasskey);
    } catch (err: unknown) {
      // The browser and server texts are technical and not translated.
      logger.error('Passkey registration error:', err);
      setProofError(refusal(err));
    } finally {
      setLoading(false);
    }
  };

  // Its failures are said on the page: the dialog is closed by then.
  const createPasskey = async (optionsJSON: NewPasskey) => {
    setChange(null);
    setLoading(true);
    try {
      const attestationResponse = await startRegistration({ optionsJSON });
      await passkeyApi.verifyRegistration(
        attestationResponse as unknown as Record<string, unknown>,
      );

      setSuccess(true);
      fetchPasskeys();
    } catch (err: unknown) {
      logger.error('Passkey registration error:', err);
      setError(registerErrorOf(err));
    } finally {
      setLoading(false);
    }
  };

  const registerErrorOf = (
    err: unknown,
    fallback = 'settings.passkey_settings.register_error',
  ) =>
    apiErrorCode(err) === 'PASSKEY_LIMIT_REACHED'
      ? t('settings.passkey_settings.limit_reached', {
          max: MAX_PASSKEYS_PER_ACCOUNT,
        })
      : apiErrorMessage(err, t, fallback);

  const remove = async (
    { id, credentialID }: PasskeyInfo,
    prove: () => Promise<SignInProof>,
    refusal: (err: unknown) => string,
  ) => {
    setLoading(true);
    setProofError(null);
    try {
      const { data } = await passkeyApi.deletePasskey(id, await prove());
      setChange(null);
      setPasskeys((prev) => prev.filter((p) => p.id !== id));
      void forgetPasskey(data?.rpId, credentialID);
    } catch (err) {
      logger.error('Failed to delete passkey:', err);
      // Removed already, from another device: the list is read again.
      if (apiErrorCode(err) === 'PASSKEY_NOT_FOUND') {
        setChange(null);
        setError(t('errors.codes.PASSKEY_NOT_FOUND'));
        fetchPasskeys();
      } else {
        setProofError(refusal(err));
      }
    } finally {
      setLoading(false);
    }
  };

  const onPassword = (currentPassword: string) => {
    const prove = async () => ({ currentPassword });
    if (change === 'add') {
      void beginRegister(prove, registerErrorOf, createPasskey);
    } else if (change) {
      void remove(change, prove, (err) =>
        apiErrorMessage(err, t, 'settings.passkey_settings.remove_failed'),
      );
    }
  };

  const provePasskey = async (): Promise<SignInProof> => {
    const options = await passkeyApi.getStepUpOptions();
    const assertion = await startAuthentication({ optionsJSON: options.data });
    return {
      passkeyAssertion: assertion as unknown as Record<string, unknown>,
    };
  };

  // A passkey refused by the device or by the server is answered the same
  // way: trying again. Any other failure says what it is.
  const passkeyErrorOf = (err: unknown) => {
    const refused = 'settings.passkey_settings.proof.passkey_error';
    if (apiErrorCode(err) === 'SIGN_IN_PROOF_INVALID') return t(refused);
    return registerErrorOf(err, refused);
  };

  const onPasskey = () => {
    if (change === 'add') {
      // Browsers may ask for one passkey per press only: creating the new one
      // takes another.
      void beginRegister(provePasskey, passkeyErrorOf, (options) =>
        setNewPasskey({ options, before: Date.now() + CREATE_WITHIN_MS }),
      );
    } else if (change) {
      void remove(change, provePasskey, passkeyErrorOf);
    }
  };

  // Too late, the device would keep a passkey the server refuses: who the
  // person is gets asked again.
  const onCreate =
    newPasskey &&
    (() => {
      if (Date.now() < newPasskey.before) {
        void createPasskey(newPasskey.options);
      } else {
        setNewPasskey(null);
        setProofError(t('errors.codes.PASSKEY_NOT_ADDED'));
      }
    });

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4">
        <div className="flex items-start gap-3">
          <div className="p-3 bg-brand-primary/10 rounded-2xl text-brand-primary-text border border-brand-primary/20">
            <Fingerprint size={24} />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-lg font-bold text-white tracking-tight">
                {t('settings.passkey_settings.title')}
              </h3>
              {isBiometricSupported === true && (
                <span className="px-2 py-0.5 text-xs font-semibold bg-green-500/10 text-green-400 border border-green-500/20 rounded-full">
                  {t('settings.passkey_settings.biometric_available')}
                </span>
              )}
            </div>
            <p className="text-xs text-white/60 mt-0.5">
              {t('settings.passkey_settings.desc')}
            </p>
          </div>
        </div>

        <Button
          onClick={() => ask('add')}
          disabled={loading || loadingPasskeys || loadFailed || atLimit}
          className="button-alone"
        >
          {loading ? (
            <Loader2 size={16} className="animate-spin" />
          ) : (
            <Plus size={16} />
          )}
          {t('settings.passkey_settings.add_new')}
        </Button>
      </div>

      {atLimit && !error && (
        <p className="text-xs text-white/60">
          {t('settings.passkey_settings.limit_reached', {
            max: MAX_PASSKEYS_PER_ACCOUNT,
          })}
        </p>
      )}

      {error && (
        <div className="flex items-center gap-3 p-4 bg-red-500/10 border border-red-500/20 rounded-xl text-red-400 text-sm">
          <AlertCircle size={18} className="shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {success && (
        <div className="flex items-center gap-3 p-4 bg-green-500/10 border border-green-500/20 rounded-xl text-green-400 text-sm">
          <CheckCircle size={18} className="shrink-0" />
          <span>{t('settings.passkey_settings.success')}</span>
        </div>
      )}

      {/* Registered Passkeys List */}
      <div className="bg-white/5 border border-white/10 rounded-2xl overflow-hidden">
        <div className="px-5 py-3 border-b border-white/10 bg-white/5 flex items-center justify-between">
          <span className="text-xs font-bold text-white/60">
            {t('settings.passkey_settings.registered')}
          </span>
          <span className="text-xs font-bold text-white/60">
            {loadFailed ? '–' : passkeys.length} / {MAX_PASSKEYS_PER_ACCOUNT}
          </span>
        </div>

        {loadingPasskeys ? (
          <div className="p-8 flex justify-center">
            <Loader2 size={24} className="animate-spin text-white/60" />
          </div>
        ) : loadFailed ? (
          <p role="alert" className="p-8 text-center text-sm text-red-400">
            {t('settings.passkey_settings.load_error')}
          </p>
        ) : passkeys.length === 0 ? (
          <div className="p-8 text-center text-white/60 text-sm font-medium">
            <Key size={32} className="mx-auto mb-2 opacity-30" />
            {t('settings.passkey_settings.empty')}
          </div>
        ) : (
          <div className="divide-y divide-white/5">
            {passkeys.map((key) => (
              <div
                key={key.id}
                className="p-4 flex items-center justify-between hover:bg-white/5 transition-colors"
              >
                <div className="flex items-center gap-3">
                  <div className="p-2 rounded-xl bg-white/5 text-white/80">
                    <Shield size={18} />
                  </div>
                  <div>
                    <p className="text-sm font-bold text-white font-mono">
                      {t('settings.passkey_settings.passkey')} (
                      {key.credentialID
                        ? `${key.credentialID.slice(0, 16)}...`
                        : key.id}
                      )
                    </p>
                    <p className="text-xs text-white/60 font-medium">
                      {t('settings.passkey_settings.created_on', {
                        date: new Date(key.createdAt).toLocaleDateString(
                          i18n.language,
                        ),
                      })}
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => ask(key)}
                  disabled={loading}
                  className="flex size-11 items-center justify-center rounded-lg text-white/60 transition-all hover:bg-red-500/10 hover:text-red-400"
                  title={t('settings.passkey_settings.remove')}
                  aria-label={t('settings.passkey_settings.remove')}
                >
                  <Trash2 size={16} />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      <PasskeyProofDialog
        change={change && (change === 'add' ? 'add' : 'remove')}
        isPending={loading}
        error={proofError}
        onPassword={onPassword}
        onPasskey={passkeys.length > 0 ? onPasskey : undefined}
        onCreate={onCreate ?? undefined}
        onClose={closeProof}
      />
    </div>
  );
};

export default PasskeySettings;
