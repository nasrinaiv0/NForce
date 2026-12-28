import { describe, it, expect } from 'vitest';
import { validRange, includesRow } from '@/data/tableFilters';

describe('workspace table filters', () => {
  const row = {
    name: 'Élena Cruz',
    manager: ['Maya Santos', 'André Reyes'],
    team: 'North',
    status: 'Pending',
    start: '2026-12-28',
    end: '2027-01-03',
  };
  it('combines partial names and managers with exact teams and statuses', () => {
    expect(includesRow(row, { name: '  ELENA ', manager: 'reyes', team: 'North', status: 'Pending' })).toBe(true);
    expect(includesRow(row, { manager: 'Maya', status: 'Returned' })).toBe(false);
    expect(includesRow(row, { manager: 'Maya', team: 'Nor' })).toBe(false);
    expect(includesRow({ ...row, manager: [] }, { manager: 'Maya' })).toBe(false);
  });
  it('includes overlapping weeks and single days across the year boundary', () => {
    expect(includesRow(row, { from: '2027-01-03' })).toBe(true);
    expect(includesRow(row, { to: '2026-12-27' })).toBe(false);
    expect(includesRow(row, { from: '2026-12-30', to: '2026-12-31' })).toBe(true);
    expect(includesRow({ start: '2026-12-31' }, { from: '2027-01-01' })).toBe(false);
    expect(includesRow(row, {})).toBe(true);
    expect(validRange({ from: '2026-02-29' })).toBe(false);
    expect(validRange({ from: '2027-01-01', to: '2026-12-31' })).toBe(false);
  });
});
