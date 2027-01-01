import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { defaultHoursRule } from '@/data/hourLedger';

const start = { type: 'clock_in', key: 'shift-open-1' } as const;
const meal = { type: 'activity', activity: 'lunch', key: 'lunch-0001', policyVersion: 2 } as const;
const policy = { rule: defaultHoursRule(), version: 2 };
const offline = async () => {
  throw new TypeError('offline');
};
const reload = async () => null;

// Only the browser's I/O boundary survives resetModules. The rendered smoke
// additionally runs the real IndexedDB and Web Locks implementations.
const rows = new Map<string, unknown>();
let abortWrite = false;
beforeEach(() => {
  rows.clear();
  abortWrite = false;
  const held = new Set<string>();
  vi.stubGlobal('window', {});
  vi.stubGlobal('navigator', {
    locks: {
      async request(name: string, _: unknown, work: (lock: object | null) => Promise<unknown>) {
        if (held.has(name)) return work(null);
        held.add(name);
        try {
          return await work({});
        } finally {
          held.delete(name);
        }
      },
    },
  });
  const db = {
    close() {},
    transaction() {
      const tx = {
        onabort: () => {},
        oncomplete: () => {},
        objectStore: () => ({
          get: (key: string) => {
            queueMicrotask(() => tx.oncomplete());
            return { result: structuredClone(rows.get(key)) };
          },
          put: (value: unknown, key: string) => change(() => rows.set(key, structuredClone(value))),
          delete: (key: string) => change(() => rows.delete(key)),
        }),
      };
      function change(write: () => void) {
        queueMicrotask(() => {
          if (abortWrite) return tx.onabort();
          write();
          tx.oncomplete();
        });
        return {};
      }
      return tx;
    },
  };
  vi.stubGlobal('indexedDB', {
    open() {
      const request = { result: db, onsuccess: () => {} };
      queueMicrotask(() => request.onsuccess());
      return request;
    },
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

async function tab(org = 'org', user = 'staff') {
  vi.resetModules();
  const { clockRecovery, bindClockSession } = await import('@/data/clockRecovery');
  bindClockSession(org, user, () => true);
  return clockRecovery(org, user);
}

it('recovers only a minimal ordered receipt after a fresh JS runtime and requires review before sync', async () => {
  const first = await tab();
  const extra = { ...start, occurredAt: 'device-time', employee: 'Fictional', note: 'private' };
  await expect(first.send(extra, offline, reload)).rejects.toThrow('offline');
  await first.append(start.key, meal, policy);
  await expect(first.pending()).resolves.toEqual({ ...start, queue: [meal] });
  await expect((await tab('other')).pending()).resolves.toBeNull();
  await expect((await tab('org', 'other')).pending()).resolves.toBeNull();
  const restored = await tab();
  await expect(restored.pending()).resolves.toEqual({ ...start, manual: true, queue: [meal] });
  await expect(restored.append(meal.key, { key: 'end-0001', type: 'clock_out' })).rejects.toMatchObject({ code: 'conflict' });
  await expect(restored.resolve(start.key, 'send', offline)).rejects.toThrow('offline');
  const retry = await tab();
  await expect(retry.pending()).resolves.toMatchObject({ manual: true });
  await retry.resolve(start.key, 'send', async (receipt) => {
    expect(receipt).toEqual({ ...start, queue: [meal] });
    return 'recorded';
  });
  await expect((await tab()).pending()).resolves.toBeNull();
  expect(rows.size).toBe(0);
});

it('refuses a second tab during a write and rejects a stale send or discard after a new tail', async () => {
  const first = await tab();
  const second = await tab();
  await expect(
    first.send(
      start,
      async () => {
        await expect(second.send({ ...start, key: 'other-open' }, offline, reload)).rejects.toMatchObject({ code: 'busy' });
        throw new Error('connection lost');
      },
      reload,
    ),
  ).rejects.toThrow('connection lost');
  await expect(second.pending()).resolves.toMatchObject({ manual: true });
  await first.append(start.key, meal, policy);
  const recover = vi.fn(async () => 'recorded' as const);
  for (const mode of ['send', 'discard'] as const)
    await expect(second.resolve(start.key, mode, recover)).rejects.toMatchObject({ code: 'conflict' });
  expect(recover).not.toHaveBeenCalled();
  await expect(second.pending()).resolves.toMatchObject({ queue: [meal] });
  await expect(second.resolve(start.key, 'discard', recover)).resolves.toBe('discarded');
  await expect(first.resolve(start.key, 'send', recover)).rejects.toMatchObject({ code: 'conflict' });
  expect(recover).not.toHaveBeenCalled();
});

it('requires a committed receipt before sending and never overwrites a durable prefix on storage failure', async () => {
  const first = await tab();
  const write = vi.fn(async () => {});
  abortWrite = true;
  await expect(first.send(start, write, reload)).rejects.toMatchObject({ code: 'clock_storage' });
  expect(write).not.toHaveBeenCalled();
  abortWrite = false;
  await expect(first.send(start, offline, reload)).rejects.toThrow('offline');
  abortWrite = true;
  await expect(first.append(start.key, meal, policy)).rejects.toMatchObject({ code: 'clock_storage' });
  await expect((await tab()).pending()).resolves.toEqual({ ...start, manual: true });
});

it('does not replay or silently replace a copied or damaged record', async () => {
  const a = await tab('org.a', 'employee');
  const b = await tab('org.b', 'employee');
  await expect(a.send(start, offline, reload)).rejects.toThrow('offline');
  await expect(b.send({ ...start, key: 'second-open' }, offline, reload)).rejects.toThrow('offline');
  expect(rows.size).toBe(2);
  const [[firstKey, firstValue], [secondKey]] = [...rows] as [[string, unknown], [string, unknown]];
  rows.set(secondKey, firstValue);
  rows.set(firstKey, 'broken');
  for (const api of [a, b]) {
    const write = vi.fn(async () => {});
    await expect(api.pending()).rejects.toMatchObject({ code: 'invalid' });
    await expect(api.send(start, write, reload)).rejects.toMatchObject({ code: 'invalid' });
    expect(write).not.toHaveBeenCalled();
  }
});

it('does not read or send from an unmounted or signed-out web workspace', async () => {
  const { clockRecovery } = await import('@/data/clockRecovery');
  const api = clockRecovery('org', 'staff');
  const write = vi.fn(async () => {});
  await expect(api.pending()).rejects.toMatchObject({ code: 'forbidden' });
  await expect(api.send(start, write, reload)).rejects.toMatchObject({ code: 'forbidden' });
  expect(write).not.toHaveBeenCalled();
});

it('drops automatic replay permission on an account or organization switch, even if the API instance survives', async () => {
  const { clockRecovery, bindClockSession } = await import('@/data/clockRecovery');
  const api = clockRecovery('org', 'staff');
  const close = bindClockSession('org', 'staff', () => true);
  await expect(api.send(start, offline, reload)).rejects.toThrow('offline');
  close();
  const recover = vi.fn(async () => 'recorded' as const);
  await expect(api.resolve(start.key, 'send', recover)).rejects.toMatchObject({ code: 'forbidden' });
  bindClockSession('different', 'staff', () => true);
  await expect(api.pending()).rejects.toMatchObject({ code: 'forbidden' });
  bindClockSession('org', 'other', () => true);
  await expect(api.pending()).rejects.toMatchObject({ code: 'forbidden' });
  bindClockSession('org', 'staff', () => true);
  await expect(api.resolve(start.key, 'send', recover)).rejects.toMatchObject({ code: 'conflict' });
  expect(recover).not.toHaveBeenCalled();
  await expect(api.pending()).resolves.toEqual({ ...start, manual: true });
});

it('rechecks a live session after local I/O and before starting a network request', async () => {
  const { clockRecovery, bindClockSession } = await import('@/data/clockRecovery');
  const api = clockRecovery('org', 'staff');
  let active = true;
  bindClockSession('org', 'staff', () => active);
  await expect(api.send(start, offline, reload)).rejects.toThrow('offline');
  const recover = vi.fn(async () => 'recorded' as const);
  const inFlight = api.resolve(start.key, 'send', recover);
  active = false;
  await expect(inFlight).rejects.toMatchObject({ code: 'forbidden' });
  expect(recover).not.toHaveBeenCalled();
  await expect((await tab()).pending()).resolves.toEqual({ ...start, manual: true });
});
