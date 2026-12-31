import { describe, it, expect } from 'vitest';
import type { RoleTemplate } from '@nforce/core';
import { matchReports, readReports } from '@/data/reportLookup';
import { createMockApi } from '@/data/mockApi';

const person = { userId: 'employee', title: 'Agent', team: 'West', name: 'Lee', department: 'Operations' };
describe('report lookup', () => {
  it('only returns the public fields of direct or indirect reports', async () => {
    let role: RoleTemplate = 'manager';
    const api = createMockApi({ getPersona: () => role, latencyMs: 0 });
    const found = await api.findReports('jordan');
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ name: 'Jordan Lee' });
    expect(Object.keys(found[0]!).sort()).toEqual(['department', 'name', 'team', 'title', 'userId']);
    role = 'staff';
    expect(await api.findReports('Maya')).toEqual([]);
    role = 'supervisor';
    expect(await api.findReports('Elena')).toEqual([]);
    expect(await api.findReports('%_')).toEqual([]);
  });
  it('ranks name matches first and limits the result set', () => {
    const people = [
      ...Array.from({ length: 25 }, (_, i) => ({ ...person, userId: String(i), name: 'Person ' + i + ' Lee' })),
      person,
    ];
    expect(matchReports(people, ' L ')).toEqual([]);
    expect(matchReports(people, 'Lee')).toHaveLength(12);
    expect(matchReports(people, 'Lee')[0]).toEqual(person);
    expect(matchReports(people, 'operat')).toHaveLength(12);
  });
  it('fails closed on extra private data, self, duplicate and oversized responses', () => {
    for (const result of [
      [{ ...person, email: 'a@example.invalid' }],
      [{ ...person, userId: 'actor' }],
      [person, person],
      new Array(13).fill(person),
    ])
      expect(() => readReports(result, 'actor')).toThrow();
  });
});
