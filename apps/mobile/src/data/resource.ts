import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { SessionInfo } from './types';
import { keys, workspaceCall } from './queries';
import { usePreference } from '@/state/preferences';

/** Keep tenant reads and mutation results on the originating session, with no disk cache. */
export function useRevision<T extends { version: number }, C>(
  name: string,
  session: SessionInfo,
  read: () => Promise<T>,
  write: (version: number, change: C) => Promise<T>,
) {
  const qc = useQueryClient();
  const backend = usePreference('backend');
  const call = workspaceCall([backend, session.organization.id, session.user.id, session.role]);
  const key = [...keys.all, name, backend, session.organization.id, session.user.id, session.role];
  const query = useQuery({ queryKey: key, queryFn: () => call(read), staleTime: 0, gcTime: 0, retry: false });
  const change = useMutation({
    networkMode: 'always',
    gcTime: 0,
    mutationFn: (input: { version: number; change: C }) => call(() => write(input.version, input.change)),
    onSuccess: async (data) => {
      if (qc.getQueryState(key) === undefined) return;
      qc.setQueryData(key, data);
      await qc.invalidateQueries({ queryKey: keys.all, predicate: (q) => q.queryKey[1] !== name });
    },
  });
  return {
    query,
    change,
    refresh: () => {
      change.reset();
      void query.refetch();
    },
  };
}
