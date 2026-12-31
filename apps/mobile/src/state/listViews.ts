import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, currentApi, keys } from '@/data/queries';
import { blankPage, emptyView, pageSave, type ListView, type PagePreferences, type PreferenceSet } from '@/data/savedViews';
import { useViewerKey } from '@/data/workforceQueries';
import type { TableFilter } from '@/data/tableFilters';

export type { ListView };
/** No filter text is put into shared device storage. A single private read primes all the tables. */
export function usePageView(id: string) {
  const viewer = useViewerKey();
  const qc = useQueryClient(),
    queryKey = [...keys.all, 'personal-views', ...viewer];
  const preferences = useQuery({
    queryKey,
    queryFn: () => api.workspaceViews(),
    retry: false,
    enabled: !!viewer[2],
    gcTime: 0,
    staleTime: 60000,
  });
  const [invalid, setInvalid] = useState(false);
  const commit = useMutation({
    scope: { id: [...queryKey, id].join('|') },
    retry: false,
    mutationFn: async (input: { value: PagePreferences; version: number; backend: ReturnType<typeof currentApi> }) => {
      if (currentApi() !== input.backend || !qc.getQueryState(queryKey)) throw new Error('Workspace changed.');
      return input.backend.saveView(id, input.version, input.value);
    },
    onError: () => {
      void qc.invalidateQueries({ queryKey, exact: true });
    },
  });
  const page = preferences.data?.pages[id]?.value ?? blankPage.value;
  const save = (patch: Partial<PagePreferences>) => {
    if (!viewer[2]) return;
    const cached = qc.getQueryData<PreferenceSet>(queryKey) ?? preferences.data;
    if (!cached) {
      setInvalid(true);
      return;
    }
    const prior = cached.pages[id] ?? blankPage;
    try {
      const entry = pageSave(prior, prior.version, { ...prior.value, ...patch });
      void qc.cancelQueries({ queryKey, exact: true });
      qc.setQueryData<PreferenceSet>(queryKey, { ...cached, pages: { ...cached.pages, [id]: entry } });
      setInvalid(false);
      commit.mutate({ version: prior.version, value: entry.value, backend: currentApi() });
    } catch {
      setInvalid(true);
    }
  };
  const update = (patch: Partial<PagePreferences['active']>) =>
    save({ active: { ...(qc.getQueryData<PreferenceSet>(queryKey)?.pages[id]?.value.active ?? page.active), ...patch } });
  const list = (page.active.list ?? emptyView) as ListView;
  return {
    page,
    list,
    save,
    update,
    failed: invalid || commit.isError || preferences.isError,
    ready: !!preferences.data,
    pending: commit.isPending,
    refresh: () => {
      commit.reset();
      setInvalid(false);
      void preferences.refetch();
    },
    defaults: preferences.data?.defaults,
  };
}
export function useTableFilter(id: string): [TableFilter, (v: TableFilter) => void] {
  const { page, update } = usePageView(id);
  return [page.active.filters ?? {}, (filters) => update({ filters })];
}
export function useDashboard() {
  const p = usePageView('home');
  const { order, hidden } = p.page.active.dashboard ?? p.defaults ?? { order: [], hidden: [] };
  return { ...p, order, hidden };
}
