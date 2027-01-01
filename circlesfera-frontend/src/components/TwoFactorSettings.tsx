import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { QrCode, ShieldAlert, ShieldCheck } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'react-hot-toast';
import { useTranslation } from 'react-i18next';
import { useBackGuard } from '../hooks/useBackGuard';
import { useLeaveGuard, useUnloadGuard } from '../hooks/useLeaveGuard';
import { authApi, type OpenTwoStepReset } from '../services/auth.service';
import { passkeyApi, type SignInProof } from '../services/passkey.service';
import { useAuthStore } from '../stores/authStore';
import { apiErrorCode, apiErrorMessage } from '../utils/apiErrorMessage';
import { formatMoment } from '../utils/format';
import { passkeyProofError, provePasskey } from '../utils/passkeyProof';
import { queryKeys } from '../utils/queryKeys';
import { SignInProofDialog } from './settings/SignInProofDialog';
import { RecoveryCodesOnce } from './two-factor/RecoveryCodesOnce';
import {
  type SecondStepCode,
  TwoFactorCodeForm,
} from './two-factor/TwoFactorCodeForm';
import { Button } from './ui';

const STATUS_KEY = ['twoFactorStatus'];

/**
 * That the second step is about to be taken off, as whoever lost the app and
 * the codes asks support, and the button that stops it.
 */
function OpenReset({ reset }: { reset: OpenTwoStepReset }) {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  // Until the person confirms it, nothing is going to change.
  const isWaiting = reset.state === 'WAITING';
  const canStop = reset.canStop !== false;
  const how = reset.removesPasskeys ? '_passkeys' : '';
  const stop = useMutation({
    mutationFn: () => authApi.stopTwoStepReset(),
    onSuccess: () => {
      toast.success(t(`settings.security.2fa.reset.stopped${how}`));
    },
    onError: (error) => {
      toast.error(
        apiErrorMessage(error, t, 'settings.security.2fa.reset.stop_error'),
      );
    },
    // Also when it failed: it may have ended meanwhile.
    onSettled: () => queryClient.invalidateQueries({ queryKey: STATUS_KEY }),
  });

  return (
    <section
      aria-labelledby="two-step-reset"
      className="space-y-4 border-t border-white/5 pt-4"
    >
      <div className="space-y-1">
        <h4
          id="two-step-reset"
          className="text-base font-semibold text-amber-400"
        >
          {t(
            isWaiting
              ? `settings.security.2fa.reset.title${how}`
              : `settings.security.2fa.reset.asked_title${how}`,
          )}
        </h4>
        <p className="text-sm text-white/80">
          {t(
            isWaiting
              ? `settings.security.2fa.reset.waiting${how}`
              : `settings.security.2fa.reset.unconfirmed${how}`,
            { when: formatMoment(reset.until, i18n.language) },
          )}{' '}
          {t(
            canStop
              ? 'settings.security.2fa.reset.if_not_you'
              : 'settings.security.2fa.reset.decided',
          )}
        </p>
      </div>
      {canStop && (
        <Button
          variant="primary"
          type="button"
          onClick={() => stop.mutate()}
          isLoading={stop.isPending}
          disabled={stop.isPending}
          className="button-alone button-alone-wide"
        >
          {t('settings.security.2fa.reset.stop')}
        </Button>
      )}
    </section>
  );
}

export function TwoFactorSettings({
  passwordVersion = 0,
}: {
  /** Another one each time the password is changed. */
  passwordVersion?: number;
}) {
  const { t } = useTranslation();
  const profile = useAuthStore((state) => state.profile);
  const setProfile = useAuthStore((state) => state.setProfile);
  const queryClient = useQueryClient();

  // A new password ends the set-up that was begun before it: its code would
  // never be right.
  const [setUp, setSetUp] = useState<{
    qrCodeDataUrl: string;
    passwordVersion: number;
  } | null>(null);
  const qrCodeDataUrl =
    setUp?.passwordVersion === passwordVersion ? setUp.qrCodeDataUrl : null;
  // Setting it up asks first who the person is, and says why it was refused.
  const [isProving, setIsProving] = useState(false);
  const [proofError, setProofError] = useState<string | null>(null);
  // Turning it off and making new recovery codes take a current code as well:
  // the form that asks for it opens from its button.
  const [open, setOpen] = useState<'disable' | 'codes' | null>(null);
  // The recovery codes just made: nothing else is shown until the person says
  // they are saved.
  const [newCodes, setNewCodes] = useState<string[] | null>(null);

  const is2FAEnabled = profile?.user?.isTwoFactorEnabled || false;
  const status = useQuery({
    queryKey: STATUS_KEY,
    queryFn: async () => (await authApi.get2faStatus()).data,
    // A code used to sign in from another device is told the next time.
    staleTime: 0,
  });
  const showAs = (isTwoFactorEnabled: boolean) => {
    if (profile?.user) {
      setProfile({ ...profile, user: { ...profile.user, isTwoFactorEnabled } });
    }
    queryClient.invalidateQueries({ queryKey: queryKeys.myProfile() });
    queryClient.removeQueries({ queryKey: STATUS_KEY });
  };
  // A server from before the recovery codes answers none: the person is then
  // told to make theirs.
  const showCodes = async (codes: string[] = []) => {
    if (codes.length > 0) setNewCodes(codes);
    // A count asked for before these were made must not take their place.
    await queryClient.cancelQueries({ queryKey: STATUS_KEY });
    queryClient.setQueryData(STATUS_KEY, {
      isTwoFactorEnabled: true,
      recoveryCodesLeft: codes.length,
    });
  };

  // Turned on elsewhere since this screen was read, or by a try whose answer
  // was lost: it offers to turn it off or to make codes, not to set it up.
  const showIfAlreadyOn = (error: unknown) => {
    if (apiErrorCode(error) !== 'TWO_FACTOR_ALREADY_ON') return;
    setSetUp(null);
    showAs(true);
  };
  // Its password was changed from another tab or device: it begins again.
  const closeIfEnded = (error: unknown) => {
    if (apiErrorCode(error) === 'TWO_FACTOR_SETUP_ENDED') setSetUp(null);
  };

  const generateMutation = useMutation({
    mutationFn: async (given: { currentPassword: string } | 'passkey') => {
      const proof: SignInProof =
        given === 'passkey' ? await provePasskey() : given;
      const { data } = await authApi.generate2fa(proof);
      return { qrCodeDataUrl: data.qrCodeDataUrl, passwordVersion };
    },
    // With no connection it says so, instead of waiting for it.
    networkMode: 'always',
    onMutate: () => setProofError(null),
    onSuccess: (begun) => {
      setIsProving(false);
      setSetUp(begun);
    },
    onError: (error, given) => {
      if (apiErrorCode(error) === 'TWO_FACTOR_ALREADY_ON') {
        setIsProving(false);
        toast.error(t('errors.codes.TWO_FACTOR_ALREADY_ON'));
        showIfAlreadyOn(error);
        return;
      }
      setProofError(
        given === 'passkey'
          ? passkeyProofError(error, t)
          : apiErrorMessage(error, t, 'settings.security.2fa.generate_error'),
      );
    },
  });
  // Without the list, or while it comes, the password is what is asked for.
  const passkeys = useQuery({
    queryKey: ['passkeys', 'forProof'],
    queryFn: async () => (await passkeyApi.listPasskeys()).data,
    enabled: isProving,
    staleTime: 0,
  });
  const hasPasskey = Array.isArray(passkeys.data) && passkeys.data.length > 0;

  const enableMutation = useMutation({
    mutationFn: (code: string) => authApi.enable2fa({ code }),
    onSuccess: (res) => {
      toast.success(t('settings.security.2fa.enable_success'));
      setSetUp(null);
      showAs(true);
      return showCodes(res.data.recoveryCodes);
    },
    onError: (error) => {
      toast.error(
        apiErrorMessage(error, t, 'settings.security.2fa.invalid_code'),
      );
      showIfAlreadyOn(error);
      closeIfEnded(error);
    },
  });

  const makeCodesMutation = useMutation({
    mutationFn: (code: string) => authApi.makeRecoveryCodes({ code }),
    onSuccess: async (res) => {
      setOpen(null);
      await showCodes(res.data.recoveryCodes);
      // A request to take it off goes on: it is shown again with the codes.
      void queryClient.invalidateQueries({ queryKey: STATUS_KEY });
    },
    onError: (error) => {
      toast.error(
        apiErrorMessage(error, t, 'settings.security.2fa.recovery.make_error'),
      );
    },
  });

  const disableMutation = useMutation({
    mutationFn: (given: SecondStepCode) => authApi.disable2fa(given),
    onSuccess: () => {
      toast.success(t('settings.security.2fa.disable_success'));
      setOpen(null);
      showAs(false);
    },
    onError: (error, given) => {
      // The words for a wrong code of the app ask to wait for the next one.
      const wrongRecoveryCode =
        'recoveryCode' in given &&
        apiErrorCode(error) === 'TWO_FACTOR_CODE_INVALID';
      toast.error(
        wrongRecoveryCode
          ? t('settings.security.2fa.recovery.invalid')
          : apiErrorMessage(error, t, 'settings.security.2fa.disable_error'),
      );
    },
  });

  // The codes come in the answer, once: whoever left before it would never
  // see them, with the ones they had already gone.
  const codesOnTheirWay =
    enableMutation.isPending || makeCodesMutation.isPending;
  const askToWait = () =>
    toast(t('settings.security.2fa.recovery.wait'), { id: 'codes-coming' });
  useLeaveGuard(codesOnTheirWay, askToWait);
  useBackGuard(askToWait, codesOnTheirWay);
  useUnloadGuard(codesOnTheirWay);

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <div className="w-10 h-10 shrink-0 rounded-xl bg-blue-500/10 flex items-center justify-center">
          {is2FAEnabled ? (
            <ShieldCheck size={20} className="text-green-400" />
          ) : (
            <ShieldAlert size={20} className="text-white/80" />
          )}
        </div>
        <div>
          <h3 className="font-bold text-white text-lg tracking-tight">
            {t('settings.security.2fa.title')}
          </h3>
          <p className="text-xs text-white/80">
            {is2FAEnabled
              ? t('settings.security.2fa.status_enabled')
              : t('settings.security.2fa.status_disabled')}
          </p>
        </div>
      </div>

      {/* One that removes the passkeys goes on with the second step off. */}
      {!newCodes && status.data?.reset && (
        <OpenReset reset={status.data.reset} />
      )}
      {newCodes ? (
        <RecoveryCodesOnce codes={newCodes} onSaved={() => setNewCodes(null)} />
      ) : is2FAEnabled ? (
        <>
          {open !== 'disable' && (
            <section
              aria-labelledby="recovery-codes"
              className="space-y-4 border-t border-white/5 pt-4"
            >
              <div className="space-y-1">
                <h4
                  id="recovery-codes"
                  className="text-base font-semibold text-white"
                >
                  {t('settings.security.2fa.recovery.title')}
                </h4>
                {status.data ? (
                  <p
                    className={`text-sm ${status.data.recoveryCodesLeft > 0 ? 'text-white/80' : 'text-amber-400'}`}
                  >
                    {status.data.recoveryCodesLeft > 0
                      ? t('settings.security.2fa.recovery.left', {
                          count: status.data.recoveryCodesLeft,
                        })
                      : t('settings.security.2fa.recovery.none_left')}
                  </p>
                ) : status.isError ? (
                  <p className="text-sm text-white/80">
                    {t('settings.security.2fa.recovery.load_error')}
                  </p>
                ) : null}
              </div>
              {open === 'codes' ? (
                <>
                  <p className="text-sm text-white/80">
                    {t('settings.security.2fa.recovery.make_instructions')}
                  </p>
                  <TwoFactorCodeForm
                    submitLabel={t(
                      'settings.security.2fa.recovery.make_submit',
                    )}
                    isPending={makeCodesMutation.isPending}
                    onCode={(code) => makeCodesMutation.mutate(code)}
                    onCancel={() => setOpen(null)}
                  />
                </>
              ) : (
                <Button
                  variant="secondary"
                  type="button"
                  onClick={() => setOpen('codes')}
                  className="button-alone button-alone-wide"
                >
                  {t(
                    status.data?.recoveryCodesLeft === 0
                      ? 'settings.security.2fa.recovery.make_first'
                      : 'settings.security.2fa.recovery.make_new',
                  )}
                </Button>
              )}
            </section>
          )}

          {open === 'disable' && (
            <div className="space-y-4">
              <p className="text-sm text-white/80 font-medium">
                {t('settings.security.2fa.confirm_disable')}{' '}
                {t('settings.security.2fa.disable_instructions')}
              </p>
              <TwoFactorCodeForm
                submitLabel={t('settings.security.2fa.disable_submit')}
                variant="danger"
                isPending={disableMutation.isPending}
                onCode={(code) => disableMutation.mutate({ code })}
                onRecoveryCode={(recoveryCode) =>
                  disableMutation.mutate({ recoveryCode })
                }
                onCancel={() => setOpen(null)}
              />
            </div>
          )}
          {open === null && (
            <Button
              variant="danger"
              type="button"
              onClick={() => setOpen('disable')}
              className="button-alone button-alone-wide"
            >
              {t('settings.security.2fa.disable_btn')}
            </Button>
          )}
        </>
      ) : qrCodeDataUrl ? (
        <div className="space-y-4">
          <p className="text-sm text-white/80 font-medium">
            {t('settings.security.2fa.instructions')}
          </p>
          <img
            src={qrCodeDataUrl}
            alt={t('settings.security.2fa.qr_alt')}
            className="mx-auto h-56 w-56 rounded-xl bg-white p-4"
          />
          <TwoFactorCodeForm
            submitLabel={t('settings.security.2fa.verify_btn')}
            isPending={enableMutation.isPending}
            onCode={(code) => enableMutation.mutate(code)}
            onCancel={() => setSetUp(null)}
          />
        </div>
      ) : (
        <Button
          variant="secondary"
          type="button"
          onClick={() => {
            setProofError(null);
            setIsProving(true);
          }}
          className="button-alone"
        >
          <QrCode size={16} />
          {t('settings.security.2fa.setup_btn')}
        </Button>
      )}
      <SignInProofDialog
        change={isProving ? 'twoStep' : null}
        isPending={generateMutation.isPending}
        error={proofError}
        onPassword={(currentPassword) =>
          generateMutation.mutate({ currentPassword })
        }
        onPasskey={
          hasPasskey ? () => generateMutation.mutate('passkey') : undefined
        }
        // Stays while the answer is on its way: it is said in the dialog.
        onClose={() => {
          if (!generateMutation.isPending) setIsProving(false);
        }}
      />
    </div>
  );
}
