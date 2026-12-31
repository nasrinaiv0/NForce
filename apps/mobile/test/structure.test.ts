import { type RoleTemplate, UserId } from '@nforce/core';
import { describe, expect, it } from 'vitest';
import { parseCsv, previewImport } from '@/data/directoryBatch';
import { createMockApi } from '@/data/mockApi';
import { numberPreview, validField } from '@/data/structure';

function fixture() {
  let role: RoleTemplate = 'owner';
  const api = createMockApi({ getPersona: () => role, latencyMs: 0 });
  return {
    api,
    as: (r: RoleTemplate) => {
      role = r;
    },
  };
}
describe('employee directory extensions', () => {
  it('keeps the private and reporting-chain views separate and does not let an administrator widen populated fields', async () => {
    const { api, as } = fixture();
    const first = await api.updateStructure(0, {
      kind: 'node',
      id: null,
      data: { kind: 'branch', code: 'EA', name: 'East', address: '', parentId: null },
    });
    const site = first.nodes[0]!.id;
    const field = await api.updateStructure(1, {
      kind: 'field',
      id: null,
      data: { label: 'Notes', kind: 'text', options: [], audience: 'private' },
    });
    const privateKey = field.fields[0]!.id;
    const shared = (
      await api.updateStructure(2, {
        kind: 'field',
        id: null,
        data: { label: 'Badge date', kind: 'date', options: [], audience: 'chain' },
      })
    ).fields.at(-1)!;
    as('hr');
    const users = ['u_jordan'];
    await expect(
      api.updateStructure(3, { kind: 'edit', users: [...users, 'other-org'], patch: { nodeId: site } }),
    ).rejects.toMatchObject({ code: 'forbidden' });
    await expect(
      api.updateStructure(3, { kind: 'edit', users, patch: { values: { [shared.id]: '2026-02-29' } } }),
    ).rejects.toMatchObject({ code: 'invalid' });
    const full = await api.updateStructure(3, {
      kind: 'edit',
      users,
      patch: { nodeId: site, values: { [shared.id]: '2028-02-29', [privateKey]: 'internal' } },
    });
    expect(full.records.find((r) => r.userId === users[0])?.values[privateKey]).toBe('internal');
    as('manager');
    const team = (await api.companyStructure()).records.find((r) => r.userId === users[0]);
    expect(team?.employeeId).toBeUndefined();
    expect(team?.values).toEqual({ [shared.id]: '2028-02-29' });
    as('staff');
    const self = await api.companyStructure();
    expect(self.records).toHaveLength(1);
    expect(self.records[0]!.values[privateKey]).toBeUndefined();
    as('org_admin');
    expect((await api.companyStructure()).records.find((r) => r.userId === users[0])).toBeUndefined();
    await expect(
      api.updateStructure(4, {
        kind: 'field',
        id: privateKey,
        data: { label: 'Notes', kind: 'text', audience: 'chain', options: [] },
      }),
    ).rejects.toMatchObject({ code: 'invalid' });
    await expect(api.updateStructure(4, { kind: 'remove', target: 'node', id: site })).rejects.toMatchObject({ code: 'invalid' });
    expect(validField({ kind: 'choice', options: ['ONE', 'one'], label: 'Region', audience: 'self' })).toBe(false);
  });
  it('preserves existing IDs, enforces uniqueness, and writes to the same employee profile', async () => {
    const { api } = fixture();
    const jordan = UserId('u_jordan');
    const n = await api.updateStructure(0, { kind: 'numbering', data: { prefix: 'D-', next: 12345, width: 2 } });
    expect(numberPreview(n.numbering!)).toBe('D-12345');
    await api.updateStructure(1, { kind: 'edit', users: [jordan], patch: { employeeId: null } });
    await api.updateStructure(2, { kind: 'edit', users: [jordan, 'u_maya'], patch: { generate: true } });
    expect((await api.profile(jordan)).sensitive?.employeeId).toBe('D-12345');
    await expect(api.updateEmployee(UserId('u_maya'), { record: { employeeId: 'd-12345' } })).rejects.toMatchObject({
      code: 'invalid',
    });
    await api.updateEmployee(jordan, { record: { employeeId: 'R-99', workEmail: 'staff@example.test' } });
    expect((await api.companyStructure()).records.find((r) => r.userId === jordan)?.employeeId).toBe('R-99');
    expect((await api.profile(jordan)).workEmail).toBe('staff@example.test');
  });
  it('parses quoted Excel CSV, reviews errors and stages all changes before committing employees', async () => {
    const { api } = fixture();
    const header = 'name,email,title,role,manager,department,team';
    const row = '"Reyes, Sam",sam@example.test,"QA ""Lead""",staff,u_maya,,';
    const text = '\uFEFF' + header + '\r\n' + row;
    expect(parseCsv(text)[1]?.[2]).toBe('QA "Lead"');
    expect(() => parseCsv('"oops')).toThrow();
    const staff = await api.directory(),
      units = await api.employeeUnits();
    const good = previewImport(text, staff, units, ['staff']);
    expect(good.issues).toEqual([]);
    expect(previewImport(text + '\n' + row, staff, units, ['staff']).issues[0]!.key).toBe('duplicate');
    expect(previewImport(text.replace('u_maya', 'unknown'), staff, units, ['staff']).issues[0]!.key).toBe('manager');
    await api.directoryBatch(0, { kind: 'invite', rows: good.rows });
    const next = (await api.directory()).find((p) => p.person.name === 'Reyes, Sam')!;
    expect(next.manager?.id).toBe('u_maya');
    await expect(
      api.directoryBatch(1, { kind: 'transfer', users: [next.person.id, 'u_maya'], change: { managerId: next.person.id } }),
    ).rejects.toMatchObject({ code: 'invalid' });
    expect((await api.profile(next.person.id)).manager?.id).toBe('u_maya');
    await api.directoryBatch(1, {
      kind: 'transfer',
      users: [next.person.id],
      change: { managerId: 'u_elena', title: 'Associate' },
    });
    expect((await api.profile(next.person.id)).manager?.id).toBe('u_elena');
    await expect(api.directoryBatch(1, { kind: 'invite', rows: good.rows })).rejects.toMatchObject({ code: 'conflict' });
  });
});
