import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createSecureSessionStorage } from '@/data/secureSessionStorage';
import { ApiError } from '@/data/types';

// Use the actual vault manifest/chunk implementation. Only OS persistence is simulated.
const persisted = new Map<string, string>();
let seq = 0;
let afterVaultWrite: (() => void) | undefined;
function newStore() {
  return createSecureSessionStorage(
    {
      get: async (k) => persisted.get(k) ?? null,
      set: async (k, v) => {
        persisted.set(k, v);
        if (k.endsWith('.manifest')) afterVaultWrite?.();
      },
      remove: async (k) => {
        persisted.delete(k);
      },
    },
    () => String(++seq),
    async () => {},
  );
}
const input = { type: 'clock_in', key: 'native-shift-100' } as const;
const offline = async () => {
  throw new TypeError('offline');
};
const refresh = async () => null;
beforeEach(() => {
  persisted.clear();
  afterVaultWrite = undefined;
  vi.doMock('@/data/nativeSessionStorage', () => ({ nativeSessionStorage: newStore() }));
});
afterEach(() => {
  vi.doUnmock('@/data/nativeSessionStorage');
  vi.resetModules();
});
async function login(org = 'org', user = 'staff') {
  vi.resetModules();
  const { clockRecovery, bindClockSession } = await import('@/data/clockRecovery');
  const signOut = bindClockSession(org, user, () => true);
  return { api: clockRecovery(org, user), signOut };
}
it('keeps a queue in the OS vault across a process restart and requires an explicit review', async () => {
  const { api, signOut } = await login();
  await expect(api.send(input, offline, refresh)).rejects.toThrow('offline');
  await expect(api.pending()).resolves.toEqual(input);
  signOut();
  await expect(api.pending()).rejects.toMatchObject({ code: 'forbidden' });
  expect(await (await login('org', 'peer')).api.pending()).toBeNull();
  expect(await (await login('other', 'staff')).api.pending()).toBeNull();
  const { api: restored } = await login();
  const recover = vi.fn(async () => 'recorded' as const);
  await expect(restored.resolve(input.key, 'send', recover)).rejects.toMatchObject({ code: 'conflict' });
  expect(recover).not.toHaveBeenCalled();
  expect(await restored.pending()).toEqual({ ...input, manual: true });
  await restored.resolve(input.key, 'send', recover);
  expect(recover).toHaveBeenCalledOnce();
  expect(persisted.size).toBe(0);
});
it('cannot dispatch after a switch during vault persistence and keeps the receipt for the originating account', async () => {
  const { api, signOut } = await login();
  afterVaultWrite = signOut;
  const send = vi.fn(async () => {});
  await expect(api.send(input, send, refresh)).rejects.toMatchObject({ code: 'forbidden' });
  expect(send).not.toHaveBeenCalled();
  expect(await (await login()).api.pending()).toEqual({ ...input, manual: true });
});
it('requires review of previous releases and never sends a clock-out missing its original shift', async () => {
  await newStore().setItem('clock.org.staff', JSON.stringify({ key: 'native-previous', type: 'clock_out' }));
  const { api } = await login();
  expect(await api.pending()).toMatchObject({ manual: true });
  const send = vi.fn(async () => 'recorded' as const);
  await expect(api.resolve('native-previous', 'send', send)).rejects.toMatchObject({ code: 'invalid' });
  expect(send).not.toHaveBeenCalled();
  expect(await api.resolve('native-previous', 'discard', send)).toBe('discarded');
  expect(persisted.size).toBe(0);
});
it('does not erase a saved action if the login changes during a network refusal', async () => {
  const { api, signOut } = await login();
  const send = async () => {
    signOut();
    throw new ApiError('forbidden', 'Session ended');
  };
  await expect(api.send(input, send, refresh)).rejects.toMatchObject({ code: 'forbidden' });
  expect(await (await login()).api.pending()).toEqual({ ...input, manual: true });
});
