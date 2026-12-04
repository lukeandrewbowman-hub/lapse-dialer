import { queryOptions } from '@tanstack/react-query';
import type { Activity, Callback, Campaign, ClientFile, Dashboard, Directory, Folder, Outcome, Product, QueueEntry, Settings, Sort, Stats, TldFile } from '@npd/shared';
import { api } from './api';
import { myTimeZone, startOfToday } from './format';

export const campaignsQuery = queryOptions({ queryKey: ['campaigns'], queryFn: () => api<Campaign[]>('/campaigns'), refetchInterval: 30_000 });
export const foldersQuery = queryOptions({ queryKey: ['folders'], queryFn: () => api<Folder[]>('/folders') });
export const outcomesQuery = queryOptions({ queryKey: ['outcomes'], queryFn: () => api<Outcome[]>('/outcomes'), staleTime: 5 * 60_000 });
export const voicemailQuery = queryOptions({ queryKey: ['voicemail'], queryFn: () => api<{ on: boolean }>('/voicemail'), staleTime: Infinity });
export const rulesQuery = queryOptions({
  queryKey: ['rules'],
  queryFn: () => api<Settings>('/rules'),
  staleTime: 5 * 60_000,
});
export const statsQuery = queryOptions({
  queryKey: ['stats'],
  queryFn: () => api<Stats>(`/stats/me?since=${encodeURIComponent(startOfToday())}`),
  refetchInterval: 60_000,
});
export const dashboardQuery = queryOptions({
  queryKey: ['dashboard'],
  queryFn: () => api<Dashboard>(`/dashboard?timeZone=${encodeURIComponent(myTimeZone())}`),
  refetchInterval: 15_000,
});
export const callbacksQuery = queryOptions({ queryKey: ['callbacks'], queryFn: () => api<Callback[]>('/callbacks'), refetchInterval: 30_000 });
export const activityQuery = queryOptions({ queryKey: ['activity'], queryFn: () => api<Activity[]>('/activity'), refetchInterval: 60_000 });
export const entriesQuery = (campaignId: string, sort: Sort) =>
  queryOptions({
    queryKey: ['entries', campaignId, sort],
    queryFn: () => api<QueueEntry[]>(`/campaigns/${campaignId}/entries?sort=${sort}&since=${encodeURIComponent(startOfToday())}`),
    refetchInterval: 15_000,
  });
export const clientQuery = (phone: string) =>
  queryOptions({ queryKey: ['client', phone], queryFn: () => api<ClientFile>(`/clients/${phone}`), enabled: !!phone });
export const tldQuery = (phone: string) =>
  queryOptions({ queryKey: ['tld', phone], queryFn: () => api<TldFile>(`/clients/${phone}/tld`), enabled: !!phone, staleTime: 10 * 60_000, retry: false });
export const directoryQuery = queryOptions({ queryKey: ['directory'], queryFn: () => api<Directory>('/ctm/directory'), staleTime: 10 * 60_000 });
export const productsQuery = queryOptions({ queryKey: ['products'], queryFn: () => api<Product[]>('/products'), staleTime: 60_000 });
export const productNamesQuery = queryOptions({ queryKey: ['product-names'], queryFn: () => api<Record<string, string>>('/product-names'), staleTime: 5 * 60_000 });
