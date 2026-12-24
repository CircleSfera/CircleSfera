import axios from 'axios';
import { isSessionOver, type RenewalPath } from './sessionFreshness';

// With no answer by then, the renewal is asked for once more. The server
// takes the token it replaced again only for half a minute, so waiting for
// the first one to fail would be too late.
export const SECOND_TRY_MS = 10_000;

// A renewal with no answer is given up on, as the server's own proxy does.
export const RENEWAL_LIMIT_MS = 60_000;

// A session of staff takes each of its tokens once: sent again, it ends.
const TAKES_IT_AGAIN: Record<RenewalPath, boolean> = {
  '/auth/refresh': true,
  '/admin-auth/refresh': false,
};

// Asks for a renewal, and for a second one beside it when the first gets no
// answer. The first is not left: on a connection that is only slow its answer
// comes, and any of the two is good. Ends with the first answer that renews
// the session or says it is over. The other one may still be on its way
// (`rest`): until it ends nothing else may use the session's token, or the
// server would take the late one as stolen.
export function sendRenewal(
  apiUrl: string,
  path: RenewalPath,
): Promise<{ rest?: Promise<unknown> }> {
  return new Promise((resolve, reject) => {
    const onItsWay = new Set<Promise<void>>();
    let secondTry: ReturnType<typeof setTimeout> | undefined;
    const send = (timeout: number) => {
      const request: Promise<void> = axios
        .post(`${apiUrl}${path}`, {}, { withCredentials: true, timeout })
        .then(
          () => {
            onItsWay.delete(request);
            clearTimeout(secondTry);
            resolve(onItsWay.size > 0 ? { rest: Promise.all(onItsWay) } : {});
          },
          (error) => {
            onItsWay.delete(request);
            // Another may still renew it.
            if (onItsWay.size > 0 && !isSessionOver(error)) return;
            clearTimeout(secondTry);
            reject(error);
          },
        );
      onItsWay.add(request);
    };
    if (TAKES_IT_AGAIN[path]) {
      secondTry = setTimeout(
        () => send(RENEWAL_LIMIT_MS - SECOND_TRY_MS),
        SECOND_TRY_MS,
      );
    }
    send(RENEWAL_LIMIT_MS);
  });
}
