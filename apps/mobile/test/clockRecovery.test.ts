import { describe, expect, it, vi } from 'vitest';
import { clockRecovery } from '@/data/clockRecovery';
import { defaultHoursRule } from '@/data/hourLedger';
import type { ClockReceipt } from '@/data/types';

const start = { type: 'clock_in', key: 'shift-open-1' } as const;
const meeting = { type: 'activity', activity: 'meeting', key: 'paid-meeting', policyVersion: 2 } as const;
const policy = { rule: defaultHoursRule(), version: 2 };
const offline = async () => {
  throw new TypeError('offline');
};
const reload = async () => null;

describe('receipt boundaries', () => {
  it('does not conflate scopes with the same delimiter-separated spelling', async () => {
    const owner = clockRecovery('org.one', 'staff');
    await expect(owner.send(start, offline, reload)).rejects.toThrow('offline');
    await expect(clockRecovery('org', 'one.staff').pending()).resolves.toBeNull();
    await expect(clockRecovery('org.one', 'other').pending()).resolves.toBeNull();
    await expect(owner.pending()).resolves.toEqual(start);
  });

  it.each<ClockReceipt>([
    { type: 'clock_out', key: 'end-unbound' },
    { type: 'break_end', key: 'end-unbound' },
    { ...start, clockInId: 'wrong-shift' },
    { ...meeting, clockInId: 'shift-2', policyVersion: undefined },
    meeting,
    { ...start, key: 'short' },
    { ...start, queue: [meeting] },
    { ...start, manual: true },
  ])('rejects an invalid first action before sending $type / $key', async (input) => {
    const api = clockRecovery('org', 'bad-' + JSON.stringify(input));
    const write = vi.fn(async () => {});
    await expect(api.send(input, write, reload)).rejects.toMatchObject({ code: 'invalid' });
    expect(write).not.toHaveBeenCalled();
    await expect(api.pending()).resolves.toBeNull();
  });

  it('does not mix activity policy versions even after resuming work', async () => {
    const api = clockRecovery('org', 'policy');
    await expect(api.send(start, offline, reload)).rejects.toThrow('offline');
    await api.append(start.key, { ...meeting, activity: 'lunch' }, policy);
    await api.append(meeting.key, { type: 'break_end', key: 'resume-work' }, policy);
    await expect(
      api.append('resume-work', { ...meeting, key: 'new-policy', policyVersion: 3 }, { ...policy, version: 3 }),
    ).rejects.toMatchObject({ code: 'conflict' });
    expect((await api.pending())?.queue).toHaveLength(2);
  });

  it('never treats a server response of discarded as a local discard', async () => {
    const api = clockRecovery('org', 'result');
    await expect(api.send(start, offline, reload)).rejects.toThrow('offline');
    await expect(api.resolve(start.key, 'send', async () => 'discarded')).rejects.toMatchObject({ code: 'server_error' });
    await expect(api.pending()).resolves.toEqual(start);
  });
});
