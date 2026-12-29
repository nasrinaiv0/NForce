import { UserId, type RoleTemplate } from '@nforce/core';
import { describe, expect, it } from 'vitest';
import { createMockApi } from '@/data/mockApi';
import { changeSchema, type Rule } from '@/data/organization';

function setup() {
  let role: RoleTemplate = 'owner';
  const api = createMockApi({ getPersona: () => role, latencyMs: 0 });
  return {
    api,
    as: (next: RoleTemplate) => {
      role = next;
    },
    rule: (version: number, rule: Rule) => api.updateOrganization(version, { kind: 'access', rule }),
  };
}

describe('organization controls', () => {
  it('adds and revokes sales access without assigning a broader job role', async () => {
    const { api, rule, as } = setup();
    const employee = { scope: 'employee' as const, id: 'u_jordan', blocked: [] };
    await rule(0, { ...employee, sales: 'view' });
    as('staff');
    expect((await api.session()).modules).toContain('crm');
    expect((await api.deals()).length).toBeGreaterThan(0);
    await expect(api.moveDeal('deal_1', 'negotiation')).rejects.toMatchObject({ code: 'forbidden' });
    as('owner');
    await rule(1, { ...employee, sales: 'edit' });
    as('staff');
    expect((await api.session()).capabilities.manageDeals).toBe(true);
    await expect(api.admin()).rejects.toMatchObject({ code: 'forbidden' });
    await expect(api.payroll()).rejects.toMatchObject({ code: 'forbidden' });
    as('owner');
    await rule(2, { scope: 'organization', id: 'all', blocked: ['crm.manage'] });
    as('staff');
    expect((await api.session()).capabilities.manageDeals).toBe(false);
    as('owner');
    await rule(3, employee);
    as('staff');
    await expect(api.deals()).rejects.toMatchObject({ code: 'forbidden' });
    as('owner');
    await expect(rule(4, { scope: 'role', id: 'staff', sales: 'edit', blocked: [] })).rejects.toMatchObject({ code: 'invalid' });
  });
  it('keeps brand changes tenant-local, rejects old revisions and excludes admin contacts from identity', async () => {
    const { api, as } = setup();
    const start = await api.organizationSettings();
    const profile = { ...start.profile, name: 'Winter Labs', color: 'plum' as const, email: 'hello@example.test' };
    await api.updateOrganization(0, { kind: 'profile', profile });
    await expect(api.updateOrganization(0, { kind: 'profile', profile: start.profile })).rejects.toMatchObject({
      code: 'conflict',
    });
    const audit = (await api.admin()).audit.filter((x) => x.action === 'organization.profile');
    expect(audit).toHaveLength(1);
    expect(JSON.stringify(audit)).not.toContain(profile.email);
    as('staff');
    expect((await api.session()).identity).toEqual({ name: 'Winter Labs', logo: '', color: 'plum', blocked: [] });
    expect((await setup().api.session()).organization.name).toBe('Northwind Logistics');
    await expect(api.organizationSettings()).rejects.toMatchObject({ code: 'forbidden' });
    await expect(api.updateOrganization(1, { kind: 'profile', profile })).rejects.toMatchObject({ code: 'forbidden' });
  });
  it('rejects unknown scopes, private permissions and unsafe logos', async () => {
    const { api, rule } = setup();
    const { profile } = await api.organizationSettings();
    for (const logo of ['https://invalid.test/track', 'data:image/svg+xml;base64,asdf', 'data:image/jpeg;base64,wrong']) {
      expect(changeSchema.safeParse({ kind: 'profile', profile: { ...profile, logo } }).success).toBe(false);
    }
    expect(
      changeSchema.safeParse({ kind: 'access', rule: { scope: 'organization', id: 'all', blocked: ['payroll.view'] } }).success,
    ).toBe(false);
    await expect(rule(0, { scope: 'employee', id: 'outside', blocked: ['work.create'] })).rejects.toMatchObject({
      code: 'invalid',
    });
    expect((await api.organizationSettings()).version).toBe(0);
  });
  it('renames by id, preserves assignments and blocks duplicate departments', async () => {
    const { api, as, rule } = setup();
    as('org_admin');
    const start = await api.updateOrganization(0, { kind: 'department', id: null, name: 'Research' });
    expect(start.departments.some((d) => d.name === 'Research')).toBe(true);
    await expect(api.updateOrganization(1, { kind: 'department', id: null, name: ' research ' })).rejects.toMatchObject({
      code: 'conflict',
    });
    await api.updateOrganization(1, { kind: 'department', id: 'dept_ops', name: 'Service delivery' });
    const person = (await api.admin()).members.find((m) => m.person.id === 'u_jordan');
    expect(person).toMatchObject({ departmentKey: 'dept_ops', department: 'Service delivery' });
    await expect(rule(2, { scope: 'employee', id: 'u_jordan', blocked: ['work.create'] })).rejects.toMatchObject({
      code: 'forbidden',
    });
  });
  it('applies role, department, individual and company restrictions to the underlying operations', async () => {
    const { api, as, rule } = setup();
    await rule(0, { scope: 'role', id: 'staff', blocked: ['work.create'] });
    await rule(1, { scope: 'employee', id: 'u_jordan', blocked: ['work.create'] });
    await rule(2, { scope: 'department', id: 'dept_ops', blocked: ['work.assign'] });
    await rule(3, { scope: 'organization', id: 'all', blocked: ['people.manage'] });
    as('supervisor');
    await expect(api.createTask({ title: 'Plan', priority: 'normal', assigneeId: UserId('u_jordan') })).rejects.toMatchObject({
      code: 'forbidden',
    });
    as('hr');
    expect((await api.session()).capabilities.managePeople).toBe(false);
    await expect(api.updateEmployee(UserId('u_jordan'), { title: 'Lead' })).rejects.toMatchObject({ code: 'forbidden' });
    as('owner');
    await rule(4, { scope: 'role', id: 'staff', blocked: [] });
    as('staff');
    await expect(api.createTask({ title: 'Plan', priority: 'normal' })).rejects.toMatchObject({ code: 'forbidden' });
    as('owner');
    await rule(5, { scope: 'employee', id: 'u_jordan', blocked: [] });
    as('staff');
    await expect(api.createTask({ title: 'Plan', priority: 'normal' })).resolves.toMatchObject({ title: 'Plan' });
    await expect(api.admin()).rejects.toMatchObject({ code: 'forbidden' });
  });
});
