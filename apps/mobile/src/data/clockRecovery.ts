import { appendClockIntent, clockSequence, restoredClock } from './clockSequence';
import { nativeSessionStorage } from './nativeSessionStorage';
import { ApiError, type ClockReceipt, type ClockResolution, type ClockIntent, type ClockPolicy } from './types';
import { webClockAvailable, webClockStorage, withClockLock } from './webClockStorage';

const memory = new Map<string, string>();
const volatileStorage = {
  getItem: async (key: string) => memory.get(key) ?? null,
  setItem: async (key: string, value: string) => {
    memory.set(key, value);
  },
  removeItem: async (key: string) => {
    memory.delete(key);
  },
};
const busy = new Set<string>();
type Binding = { org: string; user: string; current: () => boolean };
let binding: Binding | undefined;

/** A clock receipt survives logout. Permission to act on it does not. */
export function bindClockSession(org: string, user: string, current: () => boolean) {
  const active = { org, user, current };
  binding = active;
  return () => {
    if (binding === active) binding = undefined;
  };
}

function validated(raw: unknown): ClockReceipt {
  const receipt = restoredClock(raw);
  if (
    (receipt.type === 'clock_in' ? !!receipt.clockInId : !receipt.clockInId) ||
    (receipt.clockInId && !/^[a-zA-Z0-9_-]+$/.test(receipt.clockInId)) ||
    clockSequence(receipt).some(
      (step) => !/^[a-zA-Z0-9_-]{8,128}$/.test(step.key) || (step.type === 'activity' && step.policyVersion === undefined),
    )
  )
    throw new ApiError('invalid', 'Refresh the current shift first.');
  return receipt;
}

/** One interrupted shift per account. Local state is not an attendance record. */
export function clockRecovery(org: string, user: string) {
  const web = !nativeSessionStorage && typeof window !== 'undefined';
  const bound = web || !!nativeSessionStorage;
  const id = nativeSessionStorage
    ? 'clock.' + org + '.' + user
    : JSON.stringify([process.env.EXPO_PUBLIC_SUPABASE_URL, org, user]);
  const storage = nativeSessionStorage ?? (web && webClockAvailable() ? webClockStorage : volatileStorage);
  // Automatic retry authority never goes to disk. A new tab or login must
  // explicitly review a restored action, even when its original key is valid.
  let automatic: string | undefined;
  let observed: string | undefined;
  let session: Binding | undefined;
  function guard(expected?: Binding) {
    if (!bound) return;
    if (!binding || binding.org !== org || binding.user !== user || !binding.current() || (expected && binding !== expected)) {
      automatic = observed = undefined;
      throw new ApiError('forbidden', 'Sign in to the same workspace before recovering clock actions.');
    }
    if (session !== binding) {
      session = binding;
      automatic = observed = undefined;
    }
    return session;
  }
  const exclusive = async <T>(work: (check: () => void) => Promise<T>) => {
    const started = guard();
    const check = () => {
      guard(started);
    };
    if (storage === webClockStorage)
      return withClockLock(id, () => {
        check();
        return work(check);
      });
    if (busy.has(id)) throw new ApiError('busy', 'A clock action is already in progress.');
    busy.add(id);
    try {
      return await work(check);
    } finally {
      busy.delete(id);
    }
  };
  const read = async (): Promise<ClockReceipt | null> => {
    const match = guard();
    const raw = await storage.getItem(id);
    guard(match);
    if (raw === null) return null;
    try {
      const receipt = web ? validated(JSON.parse(raw)) : restoredClock(JSON.parse(raw));
      if (web && JSON.stringify(receipt) !== raw) throw new Error();
      return receipt;
    } catch {
      throw new ApiError('invalid', 'Cannot read the interrupted clock action.');
    }
  };
  const pending = async () => {
    const receipt = await read();
    observed = receipt ? JSON.stringify(receipt) : undefined;
    return bound && receipt && automatic !== observed ? { ...receipt, manual: true } : receipt;
  };
  const save = async (receipt: ClockReceipt) => {
    const raw = JSON.stringify(receipt);
    const match = guard();
    await storage.setItem(id, raw);
    guard(match);
    observed = raw;
    automatic = receipt.manual ? undefined : raw;
  };
  const clear = async () => {
    automatic = observed = undefined;
    await storage.removeItem(id);
  };
  return {
    pending,
    append: (tail: string, next: ClockIntent, policy?: ClockPolicy) =>
      exclusive(async () => {
        const updated = validated(appendClockIntent(await pending(), tail, next, policy));
        if (policy && clockSequence(updated).some((step) => step.type === 'activity' && step.policyVersion !== policy.version))
          throw new ApiError('conflict', 'Activity settings changed. Check your clock before adding another action.');
        await save(updated);
      }),
    send: <T>(receipt: ClockReceipt, write: () => Promise<void>, reload: () => Promise<T>) =>
      exclusive(async (check) => {
        if (await read()) throw new ApiError('pending', 'Resolve the previous clock action first.');
        const intent = validated(receipt);
        if (intent.queue || intent.manual) throw new ApiError('invalid', 'Start with a single clock action.');
        await save(intent);
        check();
        try {
          await write();
        } catch (e) {
          // A definite business refusal means there was no write. A timeout or
          // failure while reading back the result may still have committed.
          check();
          if (e instanceof ApiError && e.code !== 'server_error') await clear();
          throw e;
        }
        check();
        const snapshot = await reload();
        check();
        await clear();
        return snapshot;
      }),
    resolve: (key: string, mode: 'send' | 'discard', recover: (r: ClockReceipt) => Promise<ClockResolution>) =>
      exclusive(async (check) => {
        const seen = observed;
        const receipt = await read();
        if (!receipt || receipt.key !== key || (bound && seen !== JSON.stringify(receipt)))
          throw new ApiError('conflict', 'Clock action changed. Refresh before retrying.');
        check();
        // Old native releases could store an action without a shift ID.
        // It can be reviewed and discarded, never sent against a later shift.
        if (mode === 'send') validated(receipt);
        let result: ClockResolution;
        try {
          result = mode === 'discard' ? 'discarded' : await recover(receipt);
        } catch (error) {
          check();
          // A refused action must not silently succeed on a later shift.
          if (error instanceof ApiError && error.code !== 'server_error' && error.code !== 'busy') {
            automatic = undefined;
            await save(validated({ ...receipt, manual: true }));
          }
          throw error;
        }
        check();
        if (mode === 'send' && !['pending', 'recorded', 'returned', 'cancelled'].includes(result))
          throw new ApiError('server_error', 'Could not confirm clock status.');
        await clear();
        return result;
      }),
  };
}
