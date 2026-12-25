import { useMutation } from '@tanstack/react-query';
import { CheckCircle, MailX, XCircle } from 'lucide-react';
import { Link, useSearchParams } from 'react-router-dom';
import LayoutWrapper from '../../layouts/LayoutWrapper';
import { Button } from '../ui';
import { BUTTON_FIT, BUTTON_ROW } from '../ui/buttonWidth';

interface Props {
  title: string;
  body: string;
  button: string;
  doneTitle: string;
  doneBody: string;
  error: string;
  home: string;
  /** Leaves with the signed token of the link. */
  leave: (token: string) => Promise<unknown>;
}

/**
 * The page of a link in an email that leaves what sent it, without signing
 * in. It waits for the person to press the button: a mail scanner that opens
 * the link must not take anyone out.
 */
export default function LeaveFromEmail({
  title,
  body,
  button,
  doneTitle,
  doneBody,
  error,
  home,
  leave,
}: Props) {
  const [searchParams] = useSearchParams();
  const token = searchParams.get('token');
  const leaving = useMutation({ mutationFn: () => leave(token ?? '') });

  const failed = !token || leaving.isError;

  return (
    <LayoutWrapper showNavigation={false}>
      <div className="min-h-dvh flex items-center justify-center p-4 relative z-10">
        <div className="modal-glass w-fit max-w-full rounded-2xl px-6 py-8 text-center">
          {leaving.isSuccess ? (
            <>
              <CheckCircle
                className="mx-auto mb-4 h-14 w-14 text-green-400"
                strokeWidth={1.5}
                aria-hidden
              />
              <h1 className="mx-auto mb-2 max-w-72 text-balance text-xl font-bold tracking-tight text-white">
                {doneTitle}
              </h1>
              <p className="mx-auto max-w-72 text-pretty text-sm text-white/80">
                {doneBody}
              </p>
            </>
          ) : failed ? (
            <>
              <XCircle
                className="mx-auto mb-4 h-14 w-14 text-brand-secondary"
                strokeWidth={1.5}
                aria-hidden
              />
              <h1 className="mx-auto mb-2 max-w-72 text-balance text-xl font-bold tracking-tight text-white">
                {title}
              </h1>
              <p
                className="mx-auto max-w-72 text-pretty text-sm text-white/80"
                role="alert"
              >
                {error}
              </p>
            </>
          ) : (
            <>
              <MailX
                className="mx-auto mb-4 h-14 w-14 text-brand-primary-text"
                strokeWidth={1.5}
                aria-hidden
              />
              <h1 className="mx-auto mb-2 max-w-72 text-balance text-xl font-bold tracking-tight text-white">
                {title}
              </h1>
              <p className="mx-auto mb-6 max-w-72 text-pretty text-sm text-white/80">
                {body}
              </p>
              <div className={BUTTON_ROW}>
                <Button
                  type="button"
                  variant="primary"
                  isLoading={leaving.isPending}
                  disabled={leaving.isPending}
                  onClick={() => leaving.mutate()}
                  className={BUTTON_FIT}
                >
                  {button}
                </Button>
              </div>
            </>
          )}
          <Link
            to="/"
            className="mt-6 inline-flex min-h-11 items-center justify-center text-sm font-bold text-brand-primary-text hover:underline"
          >
            {home}
          </Link>
        </div>
      </div>
    </LayoutWrapper>
  );
}
