import type { DateKey } from '@nforce/core';
import type { ChangeDay } from './rosterPlanner';

// Demo only. A saved pattern belongs to a single in-memory API instance.
// Plan validation still reads the original roster and applies the revision once.
const schedules = new WeakMap<object, Map<string, ChangeDay['shift']>>();
export function recordPublishedShift(api: object, change: ChangeDay) {
  const entries = schedules.get(api) ?? new Map<string, ChangeDay['shift']>();
  schedules.set(api, entries);
  entries.set(change.userId + '|' + change.date, change.shift);
}
export function publishedShift(api: object, user: string, date: DateKey) {
  const entry = schedules.get(api)?.get(user + '|' + date);
  return entry === 'default' ? undefined : entry;
}
