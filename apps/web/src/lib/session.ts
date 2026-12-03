import { queryOptions } from '@tanstack/react-query';
import type { User } from '@npd/shared';
import { api, ApiError } from './api';

export const meQuery = queryOptions({
  queryKey: ['me'],
  queryFn: () => api<User>('/me').catch((e) => {
    if (e instanceof ApiError && e.status === 401) return null;
    throw e;
  }),
  staleTime: 60_000,
});
