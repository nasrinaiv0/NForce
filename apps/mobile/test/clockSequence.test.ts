import { describe, it, expect } from 'vitest';
import { clockRecovery } from '@/data/clockRecovery';
import { availableFollowups, clockSequence, maxSequence } from '@/data/clockSequence';
import { defaultHoursRule } from '@/data/hourLedger';
import { ApiError, type ClockIntent } from '@/data/types';

const policy = { rule: defaultHoursRule(), version: 2 };
const meal = { key: 'meal-tag-01', type: 'activity', activity: 'lunch', policyVersion: 2 } as const;
const resume = { key: 'resume-work-01', type: 'break_end' } as const;
const end = { key: 'shift-close-1', type: 'clock_out' } as const;
const start = { type: 'clock_in', key: 'shift-open-1' } as const;
const outage = async () => {
  throw new TypeError('offline');
};

describe('queued clock actions without client timestamps', () => {
  it('retains order across restarts, including paid and unpaid activity labels', async () => {
    const first = clockRecovery('org', 'worker1');
    await expect(first.send(start, outage, async () => null)).rejects.toThrow();
    const meeting = { ...meal, activity: 'meeting', key: 'paid-meeting' } as const;
    await first.append(start.key, meeting, policy);
    await expect(first.append(start.key, meal, policy)).rejects.toMatchObject({ code: 'conflict' });
    await expect(first.append(meeting.key, { ...meeting, key: 'new-meeting' }, policy)).rejects.toThrow();
    await first.append(meeting.key, meal, policy);
    await expect(first.append(meal.key, { ...meeting, key: 'new-meeting' }, policy)).rejects.toThrow();
    const restored = clockRecovery('org', 'worker1');
    expect((await restored.pending())!.queue).toEqual([meeting, meal]);
    expect(await clockRecovery('org', 'worker2').pending()).toBeNull();
    await restored.append(meal.key, resume, policy);
    await restored.append(resume.key, end, policy);
    await expect(restored.append(end.key, start, policy)).rejects.toThrow();
    await expect(restored.resolve(start.key, 'send', outage)).rejects.toThrow();
    const steps = clockSequence((await first.pending())!);
    expect(steps).toEqual([start, meeting, meal, resume, end]);
    expect(JSON.stringify(steps)).not.toMatch(/occurredAt|timestamp|deviceTime/);
    expect(await first.resolve(start.key, 'send', async () => 'recorded')).toBe('recorded');
    expect(await first.pending()).toBeNull();
  });
  it('prevents stale activity changes, duplicate keys, appending after denial or acting on another shift', async () => {
    const first = clockRecovery('org', 'worker2');
    const root = { ...meal, clockInId: 'shift-2' };
    await expect(first.send(root, outage, async () => null)).rejects.toThrow();
    expect(availableFollowups(root, policy)).toEqual(['break_end', 'clock_out']);
    await expect(first.append(meal.key, { ...end, key: meal.key }, policy)).rejects.toThrow();
    await first.append(meal.key, resume, policy);
    await expect(first.append(resume.key, { ...meal, key: 'new-meal', policyVersion: 1 }, policy)).rejects.toThrow();
    await expect(first.append(resume.key, { ...meal, key: 'new-meal', clockInId: 'shift-3' }, policy)).rejects.toThrow();
    await expect(
      first.resolve(meal.key, 'send', async () => {
        throw new ApiError('invalid', 'stale');
      }),
    ).rejects.toThrow();
    const receipt = (await first.pending())!;
    expect(receipt.manual).toBe(true);
    expect(receipt.queue).toEqual([resume]);
    await expect(first.append(resume.key, end, policy)).rejects.toThrow();
    expect(await first.resolve(meal.key, 'discard', async () => 'discarded')).toBe('discarded');
  });
  it('limits size, supports paid lunch and respects hidden choices', () => {
    const custom = { ...policy, rule: { ...policy.rule, unpaid: [], enabled: ['work', 'lunch'] as ('work' | 'lunch')[] } };
    expect(availableFollowups(start, custom)).toEqual(['lunch', 'clock_out']);
    expect(availableFollowups({ ...start, queue: [meal] }, custom)).toEqual(['work', 'clock_out']);
    expect(availableFollowups({ ...start, queue: [meal] }, policy)).toEqual(['break_end', 'clock_out']);
    expect(availableFollowups({ ...start, queue: [meal] }, { ...policy, version: 3 })).toEqual(['clock_out']);
    const queue: ClockIntent[] = Array.from({ length: maxSequence - 1 }, (_, i) => ({ ...meal, key: 'receipt-' + i }));
    expect(availableFollowups({ ...start, queue }, policy)).toEqual([]);
    expect(availableFollowups({ ...start, manual: true }, policy)).toEqual([]);
  });
});
