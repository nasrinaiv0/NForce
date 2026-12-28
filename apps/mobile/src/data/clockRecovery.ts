import { nativeSessionStorage } from './nativeSessionStorage';
import { ApiError, type ClockReceipt, type ClockResolution } from './types';

// Web workspaces keep sensitive state only for the lifetime of the current page.
const memory = new Map<string, string>();
const storage = nativeSessionStorage ?? {
  getItem: async (key: string) => memory.get(key) ?? null,
  setItem: async (key: string, value: string) => {
    memory.set(key, value);
  },
  removeItem: async (key: string) => {
    memory.delete(key);
  },
};
const busy = new Set<string>();

/** One unresolved intent per account. Local state is not an attendance record. */
export function clockRecovery(org: string, user: string) {
  const id = 'clock.' + org + '.' + user;
  const exclusive = async <T>(work: () => Promise<T>) => {
    if (busy.has(id)) throw new ApiError('busy', 'A clock action is already in progress.');
    busy.add(id);
    try {
      return await work();
    } finally {
      busy.delete(id);
    }
  };
  const pending = async (): Promise<ClockReceipt | null> => {
    const raw = await storage.getItem(id);
    if (raw === null) return null;
    const r: ClockReceipt = JSON.parse(raw);
    if (!r || typeof r.key !== 'string' || !['clock_in', 'clock_out', 'break_start', 'break_end'].includes(r.type))
      throw new ApiError('invalid', 'Cannot read the interrupted clock action.');
    // Drop any device timestamp stored by a previous version.
    return { type: r.type, key: r.key, ...(r.manual ? { manual: true } : {}) };
  };
  return {
    pending,
    send: <T>(receipt: ClockReceipt, write: () => Promise<void>, reload: () => Promise<T>) =>
      exclusive(async () => {
        if (await pending()) throw new ApiError('pending', 'Resolve the previous clock action first.');
        await storage.setItem(id, JSON.stringify(receipt));
        try {
          await write();
        } catch (e) {
          // A definite business refusal means there was no write. A timeout or
          // failure while reading back the result may still have committed.
          if (e instanceof ApiError && e.code !== 'server_error') await storage.removeItem(id);
          throw e;
        }
        const snapshot = await reload();
        await storage.removeItem(id);
        return snapshot;
      }),
    resolve: (key: string, mode: 'send' | 'discard', recover: (r: ClockReceipt) => Promise<ClockResolution>) =>
      exclusive(async () => {
        const receipt = await pending();
        if (!receipt || receipt.key !== key) throw new ApiError('conflict', 'Clock action changed. Refresh before retrying.');
        let result: ClockResolution;
        try {
          result = mode === 'discard' ? 'discarded' : await recover(receipt);
        } catch (error) {
          // A refused action must not silently succeed on a later shift.
          if (error instanceof ApiError && error.code !== 'server_error' && error.code !== 'busy') {
            await storage.setItem(id, JSON.stringify({ ...receipt, manual: true }));
          }
          throw error;
        }
        if (!['pending', 'recorded', 'returned', 'cancelled', 'discarded'].includes(result))
          throw new ApiError('server_error', 'Could not confirm clock status.');
        await storage.removeItem(id);
        return result;
      }),
  };
}
