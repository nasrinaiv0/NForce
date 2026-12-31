import type { RoleTemplate } from '@nforce/core';
import { describe, expect, it } from 'vitest';
import { createMockApi } from '@/data/mockApi';
import { roleChangeSchema } from '@/data/roleProfiles';

const fixture = () => {
  let role: RoleTemplate = 'owner';
  const api = createMockApi({ getPersona: () => role, latencyMs: 0 });
  return {
    api,
    as: (r: RoleTemplate) => {
      role = r;
    },
  };
};
const save = {
  kind: 'save' as const,
  id: null,
  profile: {
    name: 'Support desk',
    sales: 'edit' as const,
    blocked: ['work.create' as const, 'crm.edit' as const, 'people.export' as const],
  },
};
describe('custom access profiles', () => {
  it('applies restrictions and revokes the named add-on without affecting the reporting role', async () => {
    const { api, as } = fixture();
    const id = (await api.updateRoles(0, save)).profiles[0]!.id;
    const assign = { kind: 'assign' as const, id, users: ['u_jordan'] };
    await expect(api.updateRoles(0, assign)).rejects.toMatchObject({ code: 'conflict' });
    await api.updateRoles(1, assign);
    await expect(api.updateRoles(2, { kind: 'delete', id })).rejects.toMatchObject({ code: 'conflict' });
    as('staff');
    const session = await api.session();
    expect(session.identity?.profileName).toBe('Support desk');
    expect(session.role).toBe('staff');
    expect(session.capabilities.approveAnything).toBe(false);
    expect((await api.deals()).length).toBeGreaterThan(0);
    await expect(api.moveDeal('deal_1', 'negotiation')).rejects.toMatchObject({ code: 'forbidden' });
    await expect(api.createTask({ title: 'Follow-up', priority: 'normal' })).rejects.toMatchObject({ code: 'forbidden' });
    await expect(api.authorizeExport('people', 'xlsx', 5)).rejects.toMatchObject({ code: 'forbidden' });
    await api.authorizeExport('time', 'pdf', 3);
    await expect(api.roleCatalog()).rejects.toMatchObject({ code: 'forbidden' });
    as('owner');
    await api.updateRoles(2, { ...assign, id: null });
    await api.updateRoles(3, { kind: 'delete', id });
    as('staff');
    await expect(api.deals()).rejects.toMatchObject({ code: 'forbidden' });
  });
  it('requires an owner, rejects protected names, and fails the entire set if any member is ineligible', async () => {
    const { as, api } = fixture();
    const owner = (await api.session()).user.id;
    expect(roleChangeSchema.safeParse({ ...save, profile: { ...save.profile, name: ' Manager ' } }).success).toBe(false);
    expect(roleChangeSchema.safeParse({ ...save, profile: { ...save.profile, blocked: ['payroll.view'] } }).success).toBe(false);
    const id = (await api.updateRoles(0, save)).profiles[0]!.id;
    for (const user of ['outside', owner])
      await expect(api.updateRoles(1, { kind: 'assign', id, users: ['u_jordan', user] })).rejects.toMatchObject({
        code: 'forbidden',
      });
    expect((await api.roleCatalog()).assignments).toEqual([]);
    as('org_admin');
    expect((await api.roleCatalog()).profiles[0]?.name).toBe('Support desk');
    await expect(api.updateRoles(1, { kind: 'delete', id })).rejects.toMatchObject({ code: 'forbidden' });
  });
});
