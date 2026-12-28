import { afterEach, expect, it, vi } from 'vitest';
import { scheduleClockSync } from '@/data/clockSync';
import { ApiError } from '@/data/types';

afterEach(() => vi.useRealTimers());

function connection(online: boolean) {
  const callbacks = new Set<(connected: boolean) => void>();
  return {
    isOnline: () => online,
    subscribe: (fn: (connected: boolean) => void) => {
      callbacks.add(fn);
      return () => {
        callbacks.delete(fn);
      };
    },
    change: (connected: boolean) => {
      online = connected;
      callbacks.forEach((fn) => fn(connected));
    },
  };
}

it('sends once when a browser reconnects and ignores repeated online notices', () => {
  vi.useFakeTimers();
  const network = connection(false);
  const send = vi.fn();
  const stop = scheduleClockSync(network, send, null);
  vi.advanceTimersByTime(30000);
  expect(send).not.toHaveBeenCalled();
  network.change(true);
  network.change(true);
  vi.advanceTimersByTime(30000);
  expect(send).toHaveBeenCalledTimes(1);
  stop();
});

it('retries when no native network signal is available and cancels on workspace change', () => {
  vi.useFakeTimers();
  const network = connection(true);
  const send = vi.fn();
  const stop = scheduleClockSync(network, send, new ApiError('server_error', 'Offline'));
  vi.advanceTimersByTime(5000);
  expect(send).toHaveBeenCalledTimes(1);
  stop();
  const cancel = scheduleClockSync(network, send, new TypeError('Fetch failed'));
  cancel();
  network.change(true);
  vi.advanceTimersByTime(30000);
  expect(send).toHaveBeenCalledTimes(1);
});

it('does not automatically resubmit rejected or locked punches', () => {
  vi.useFakeTimers();
  const network = connection(true);
  const send = vi.fn();
  for (const code of ['forbidden', 'conflict', 'invalid', 'rejected']) {
    const stop = scheduleClockSync(network, send, new ApiError(code, 'Refused'));
    network.change(true);
    vi.advanceTimersByTime(30000);
    stop();
  }
  expect(send).not.toHaveBeenCalled();
});
