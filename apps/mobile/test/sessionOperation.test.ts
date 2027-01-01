import { expect, it, vi } from 'vitest';
import { failureKind, sessionOperation, type ActiveView } from '@/data/sessionOperation';
import { ApiError } from '@/data/types';

const actor: ActiveView = { view: ['live', 'org', 'employee', 'manager'], membership: 'one', generation: 1 };
const switches: ActiveView[] = [
  { ...actor, view: ['demo', 'org', 'employee', 'manager'] },
  { ...actor, view: ['live', 'another', 'employee', 'manager'] },
  { ...actor, view: ['live', 'org', 'other', 'manager'] },
  { ...actor, view: ['live', 'org', 'employee', 'staff'] },
  { ...actor, view: ['live', undefined, undefined, undefined] },
  { ...actor, membership: 'two' },
  { ...actor, generation: 2 },
];
it('rejects a paused write before dispatch on organization, user, role, membership or session change', async () => {
  for (const replacement of switches) {
    let current = actor;
    const work = vi.fn(async () => 'response');
    const call = sessionOperation(
      actor.view,
      () => current,
      () => 1,
    );
    current = replacement;
    await expect(call(work)).rejects.toMatchObject({ code: 'forbidden' });
    expect(work).not.toHaveBeenCalled();
    if (replacement.view !== actor.view)
      await expect(
        sessionOperation(
          actor.view,
          () => current,
          () => 1,
        )(work),
      ).rejects.toMatchObject({ code: 'forbidden' });
    expect(work).not.toHaveBeenCalled();
  }
});
it('does not attach stale records or server messages to the replacement session', async () => {
  let current = actor;
  const call = sessionOperation(
    actor.view,
    () => current,
    () => 7,
  );
  expect(await call(async (source) => source + 1)).toBe(8);
  for (const replacement of switches) {
    current = actor;
    await expect(
      call(async () => {
        current = replacement;
        return 'old result';
      }),
    ).rejects.toMatchObject({ code: 'forbidden' });
    current = actor;
    await expect(
      call(async () => {
        current = replacement;
        throw new Error('old error');
      }),
    ).rejects.toMatchObject({ code: 'forbidden' });
  }
});
it('limits diagnostics to fixed labels for service, clock, size and unexpected errors', () => {
  const privateText = 'person@example.invalid employee-amount';
  expect(failureKind(new Error(privateText))).toBe('unexpected');
  expect(failureKind(new ApiError(privateText, privateText))).toBeNull();
  expect(failureKind(new TypeError(privateText))).toBe('transport-or-type');
  expect(failureKind(new ApiError('clock_storage', privateText))).toBe('local-storage');
  expect(failureKind(new ApiError('too_large', privateText))).toBe('record-limit');
  expect(failureKind(new ApiError('server_error', privateText))).toBe('service');
});
