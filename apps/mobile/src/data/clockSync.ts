import { ApiError } from './types';

interface Connection {
  isOnline(): boolean;
  subscribe(listener: (online: boolean) => void): () => void;
}

/** Schedule a single attempt. Only a transient error schedules another one.
 * Web sends a reconnect signal. Native clients can lack that signal, so
 * retry while the app runs and an unresolved receipt exists. */
export function scheduleClockSync(network: Connection, send: () => void, error: unknown) {
  if (error instanceof ApiError && error.code !== 'server_error' && error.code !== 'busy') {
    return () => {};
  }
  let active = true;
  const attempt = () => {
    if (!active || !network.isOnline()) return;
    active = false;
    send();
  };
  const unsubscribe = network.subscribe((online) => {
    if (online) attempt();
  });
  const timer = setTimeout(attempt, error ? 5000 : 0);
  return () => {
    active = false;
    unsubscribe();
    clearTimeout(timer);
  };
}
