import { useQuery } from '@tanstack/react-query';
import { storiesApi } from '../services';

/**
 * Whether the Profile in use has Stories Plus, as the server says. Asked once
 * a minute at most, and only while something needs it.
 */
export function useStoriesPlus(enabled = true) {
  const query = useQuery({
    queryKey: ['stories-plus'],
    queryFn: () => storiesApi.getPlus(),
    enabled,
    staleTime: 60_000,
    retry: 1,
  });
  return {
    plus: query.data?.plus === true,
    /** The server has answered. */
    known: query.data !== undefined,
  };
}
