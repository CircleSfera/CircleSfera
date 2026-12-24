import { useQuery } from '@tanstack/react-query';
import { authApi } from '../services/auth.service';

/**
 * Whether an account can be created now; while it cannot, the public pages
 * offer the waitlist instead. Undefined until the server answers. If it does
 * not, it is taken as open: the server still refuses a sign-up on its own.
 */
export function useRegistrationOpen(): boolean | undefined {
  const { data, isError } = useQuery({
    queryKey: ['registration-open'],
    queryFn: async () => (await authApi.registration()).data?.open !== false,
    staleTime: 60_000,
    retry: false,
  });
  return isError ? true : data;
}
