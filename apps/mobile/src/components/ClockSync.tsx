import { onlineManager } from '@tanstack/react-query';
import { createContext, useContext, useEffect, type ReactNode } from 'react';

import { scheduleClockSync } from '@/data/clockSync';
import { currentApi, usePendingClock, useResolveClock, useSession } from '@/data/queries';

type SyncState = {
  pending: ReturnType<typeof usePendingClock>;
  resolve: ReturnType<typeof useResolveClock>;
};
const ClockContext = createContext<SyncState | null>(null);

/** Keep recovery active across tabs, including when the Clock screen unmounts. */
export function ClockSync({ children }: { children: ReactNode }) {
  const { data: session } = useSession();
  const pending = usePendingClock(session?.organization.id, session?.user.id);
  const resolve = useResolveClock();
  const key = pending.data?.manual ? undefined : pending.data?.key;
  const { mutate, variables, status, error } = resolve;
  const attempted = variables?.key;

  // Even a durable receipt needs a new login and explicit review after reload.
  const hasPending = !!pending.data;
  useEffect(() => {
    if (!hasPending || typeof window === 'undefined' || !window.addEventListener) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [hasPending]);

  useEffect(() => {
    if (!key || status === 'pending' || (key === attempted && status === 'success')) return;
    const backend = currentApi();
    return scheduleClockSync(
      onlineManager,
      () => {
        if (currentApi() === backend) mutate({ key, mode: 'send' });
      },
      attempted === key ? error : null,
    );
  }, [key, attempted, status, error, mutate]);

  return <ClockContext.Provider value={{ pending, resolve }}>{children}</ClockContext.Provider>;
}

export function useClockSync() {
  const state = useContext(ClockContext);
  if (!state) throw new Error('ClockSync provider required');
  return state;
}
