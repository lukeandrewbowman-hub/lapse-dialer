import { queryOptions } from '@tanstack/react-query';
import type { Activity, Campaign, ClientFile, Folder, Outcome, QueueEntry, Sort, Stats } from '@npd/shared';
import { api } from './api';
import { startOfToday } from './format';

export const campaignsQuery = queryOptions({ queryKey: ['campaigns'], queryFn: () => api<Campaign[]>('/campaigns'), refetchInterval: 30_000 });
export const foldersQuery = queryOptions({ queryKey: ['folders'], queryFn: () => api<Folder[]>('/folders') });
export const outcomesQuery = queryOptions({ queryKey: ['outcomes'], queryFn: () => api<Outcome[]>('/outcomes'), staleTime: 5 * 60_000 });
export const rulesQuery = queryOptions({
  queryKey: ['rules'],
  queryFn: () => api<{ outcomeAutoSaveSeconds: number; answeredTalkSeconds: number }>('/rules'),
  staleTime: 5 * 60_000,
});
export const statsQuery = queryOptions({
  queryKey: ['stats'],
  queryFn: () => api<Stats>(`/stats/me?since=${encodeURIComponent(startOfToday())}`),
  refetchInterval: 60_000,
});
export const activityQuery = queryOptions({ queryKey: ['activity'], queryFn: () => api<Activity[]>('/activity'), refetchInterval: 60_000 });
export const entriesQuery = (campaignId: string, sort: Sort) =>
  queryOptions({
    queryKey: ['entries', campaignId, sort],
    queryFn: () => api<QueueEntry[]>(`/campaigns/${campaignId}/entries?sort=${sort}&since=${encodeURIComponent(startOfToday())}`),
    refetchInterval: 15_000,
  });
export const clientQuery = (phone: string) =>
  queryOptions({ queryKey: ['client', phone], queryFn: () => api<ClientFile>(`/clients/${phone}`), enabled: !!phone });
