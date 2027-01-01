import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Mail } from 'lucide-react';
import { toast } from 'react-hot-toast';
import { useTranslation } from 'react-i18next';
import { authApi, profileApi } from '../../services';
import { useAuthStore } from '../../stores/authStore';
import { queryKeys } from '../../utils/queryKeys';
import { Button } from '../ui';

interface EmailVerificationBannerProps {
  // In-flow banner for immersive routes (/frames) where TopNav is hidden on mobile.
  immersive?: boolean;
  // The room the side menu takes on a wide screen, so the text is not under it.
  besideMenu?: string;
}

// Persistent banner until the signed-in user verifies email. On a computer it
// is part of the page and leaves with it: staying at the top, it would cover
// the bar of a legal page and the menu of the settings, which do stay.
export default function EmailVerificationBanner({
  immersive = false,
  besideMenu = '',
}: EmailVerificationBannerProps) {
  const { t } = useTranslation();
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const queryClient = useQueryClient();

  const { data } = useQuery({
    queryKey: queryKeys.myProfile(),
    queryFn: () => profileApi.getMyProfile(),
    enabled: isAuthenticated,
  });

  const profile = data?.data as
    | {
        emailConfirmed?: boolean;
        emailVerified?: string | null;
        user?: { emailVerified?: string | null };
      }
    | undefined;

  const confirmed =
    profile?.emailConfirmed === true ||
    !!profile?.emailVerified ||
    !!profile?.user?.emailVerified;

  const resend = useMutation({
    mutationFn: () => authApi.resendVerification(),
    onSuccess: () => {
      toast.success(t('auth.verify.resend_success'));
      queryClient.invalidateQueries({ queryKey: queryKeys.myProfile() });
    },
    onError: () => {
      toast.error(t('auth.verify.resend_error'));
    },
  });

  if (!isAuthenticated || !profile || confirmed) return null;

  return (
    <>
      {!immersive && <div className="md:hidden h-10 shrink-0" aria-hidden />}
      <div
        className={
          immersive
            ? 'relative shrink-0 z-40 border-b border-amber-500/20 bg-amber-500/10 px-4 py-2.5 backdrop-blur-md pt-[max(0.625rem,env(safe-area-inset-top))] md:static md:pt-2.5'
            : 'fixed inset-x-0 z-[45] top-[calc(var(--nav-top-height)+env(safe-area-inset-top,0px))] border-b border-amber-500/20 bg-amber-500/10 px-4 py-2.5 backdrop-blur-md md:static'
        }
        role="status"
      >
        <div className={besideMenu}>
          <div className="mx-auto flex w-fit max-w-full items-center gap-3 text-sm">
            <Mail className="size-4 shrink-0 text-amber-400" aria-hidden />
            <p className="min-w-0 text-amber-100/90 text-xs md:text-sm">
              {t('auth.verify.banner')}
            </p>
            <Button
              type="button"
              variant="outline"
              isLoading={resend.isPending}
              onClick={() => resend.mutate()}
              className="shrink-0"
            >
              {t('auth.verify.resend')}
            </Button>
          </div>
        </div>
      </div>
    </>
  );
}
