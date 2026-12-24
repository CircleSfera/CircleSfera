import { useQuery } from '@tanstack/react-query';
import { authApi } from '../services/auth.service';

const KEY = ['registration-open'];

/**
 * Whether an account can be created now; while it cannot, the public pages
 * offer the Waitlist instead. Undefined until the first answer. When the
 * server does not answer, what it last said stands, so a page never changes
 * under someone who is filling it in; if it said nothing yet, it is taken as
 * open: the server still refuses a sign-up on its own.
 */
export function useRegistrationOpen(): boolean | undefined {
  const { data } = useQuery({
    queryKey: KEY,
    queryFn: async ({ client }) => {
      try {
        return (await authApi.registration()).data?.open !== false;
      } catch {
        return client.getQueryData<boolean>(KEY) ?? true;
      }
    },
    staleTime: 60_000,
    // Asked even when the device says it is offline: it fails at once and the
    // page is shown.
    networkMode: 'always',
  });
  return data;
}
