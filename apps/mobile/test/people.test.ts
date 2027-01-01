import { UserId, type RoleTemplate } from '@nforce/core';
import { beforeEach, describe, expect, it } from 'vitest';

import { createMockApi } from '@/data/mockApi';
import { assignmentPatch, privateDraft, recordPatch } from '@/data/personnel';
import type { NForceApi } from '@/data/types';

const now = () => new Date('2026-11-23T02:30:00Z');
const jordan = UserId('u_jordan');
const elena = UserId('u_elena');
let persona: RoleTemplate;
let api: NForceApi;
beforeEach(() => {
  persona = 'owner';
  api = createMockApi({ getPersona: () => persona, now, latencyMs: 0 });
});

describe('Personnel changes', () => {
  it('submits only changed assignment fields, explicitly dropping a team when changing department', async () => {
    const profile = await api.profile(jordan);
    const draft = {
      title: profile.person.title,
      role: profile.role,
      managerId: profile.manager!.id,
      departmentId: profile.departmentKey!,
      teamId: profile.teamId!,
      departmentName: '',
      teamName: '',
    };
    expect(assignmentPatch(draft, profile)).toEqual({});
    expect(assignmentPatch({ ...draft, departmentId: 'dept_finance', teamId: '' }, profile)).toEqual({
      departmentId: 'dept_finance',
      teamId: null,
    });
    expect(assignmentPatch({ ...draft, teamId: 'new', teamName: ' North ' }, profile)).toEqual({ newTeam: 'North' });
    expect(
      assignmentPatch(
        {
          ...draft,
          role: 'supervisor',
          title: ' Lead ',
          managerId: elena,
          departmentId: 'new',
          departmentName: ' Repairs ',
          teamId: '',
        },
        profile,
      ),
    ).toEqual({ role: 'supervisor', title: 'Lead', managerId: elena, newDepartment: 'Repairs', teamId: null });
  });

  it('never writes unavailable placeholders, computed tenure, or an unmodified HR field', async () => {
    const profile = await api.profile(jordan);
    const initial = privateDraft({
      ...profile,
      workEmail: '—',
      sensitive: { employeeId: 'E4', hireDate: '2026-04-01', tenureMonths: 3, governmentIds: [] },
    });
    expect(initial).toEqual({ employeeId: 'E4', hireDate: '2026-04-01' });
    expect(recordPatch(initial, { ...initial, employeeId: ' ', emergencyPhone: ' 123 ' })).toEqual({
      employeeId: null,
      emergencyPhone: '123',
    });
    expect(recordPatch(initial, initial)).toBeUndefined();
  });
  it('selects existing units by ID and keeps empty units available for reassignment', async () => {
    const created = await api.createEmployee({
      name: 'Sample Employee',
      title: 'Dispatcher',
      managerId: elena,
      role: 'staff',
      newDepartment: ' Dispatch ',
      newTeam: ' East ',
    });
    expect(created).toMatchObject({ department: 'Dispatch', teamName: 'East', teamId: expect.any(String) });
    const employee = await api.updateEmployee(jordan, {
      managerId: elena,
      role: 'supervisor',
      title: 'Dispatch lead',
      departmentId: created.departmentKey,
      teamId: created.teamId,
    });
    expect(employee).toMatchObject({
      department: 'Dispatch',
      teamName: 'East',
      role: 'supervisor',
      manager: { id: elena },
      person: { title: 'Dispatch lead' },
    });
    await api.updateEmployee(jordan, { teamId: null });
    await api.updateEmployee(created.person.id, { teamId: null });
    expect((await api.profile(jordan)).teamName).toBeUndefined();
    expect((await api.employeeUnits()).teams).toContainEqual({
      id: created.teamId,
      departmentId: created.departmentKey,
      name: 'East',
    });
  });

  it('leaves neither a partial assignment nor a new unit on rejection', async () => {
    const before = await api.directory();
    const units = await api.employeeUnits();
    await expect(
      api.updateEmployee(elena, { managerId: jordan, newDepartment: 'Uncommitted', newTeam: 'West' }),
    ).rejects.toMatchObject({ code: 'reporting_cycle' });
    await expect(
      api.updateEmployee(jordan, { departmentId: 'dept_finance', teamId: 'team_cx', title: 'Accountant' }),
    ).rejects.toMatchObject({ code: 'invalid' });
    await expect(api.updateEmployee(jordan, { departmentId: 'other-org' })).rejects.toMatchObject({ code: 'invalid' });
    await expect(api.updateEmployee(jordan, { teamId: 'other-org' })).rejects.toMatchObject({ code: 'invalid' });
    await expect(api.updateEmployee(jordan, { newDepartment: ' operations ', teamId: null })).rejects.toMatchObject({
      code: 'duplicate_unit',
    });
    expect(await api.directory()).toEqual(before);
    expect(await api.employeeUnits()).toEqual(units);
    persona = 'manager';
    await expect(api.employeeUnits()).rejects.toMatchObject({ code: 'forbidden' });
    await expect(api.updateEmployee(jordan, { newTeam: 'Unapproved' })).rejects.toMatchObject({ code: 'forbidden' });
  });
});

describe('Publish a weekly pattern', () => {
  const schedule = { start: '22:30', end: '07:30', restDays: [7, 1] };
  it('publishes overnight shifts and rest days to the employee and the team', async () => {
    persona = 'manager';
    expect((await api.profile(jordan)).access.canSchedule).toBe(true);
    await api.publishSchedule(jordan, schedule);
    expect(
      (await api.teamSchedule('2026-11-23', '2026-11-24')).find((p) => p.person.id === jordan)?.days.map((d) => d.cell.kind),
    ).toEqual(['shift', 'shift']);
    expect((await api.teamSchedule('2026-11-30','2026-12-01')).find(p=>p.person.id===jordan)?.days.map(d=>d.cell.kind)).toEqual(['off','shift']);
    persona = 'staff';
    expect(await api.profile(jordan)).toMatchObject({ shift: '22:30–07:30', restDays: [1, 7], access: { canSchedule: false } });
    expect(await api.shifts('2026-11-23', '2026-11-24')).toMatchObject([
      { date: '2026-11-23', start:'2026-11-23T01:00:00.000Z', end:'2026-11-23T10:00:00.000Z' },
      { date: '2026-11-24', start: '2026-11-24T14:30:00.000Z', end: '2026-11-24T23:30:00.000Z', night: true },
    ]);
  });

  it('denies invalid times and rest days without changing the shift', async () => {
    const before = await api.profile(jordan);
    for (const change of [
      { start: '24:00' },
      { end: '22:30' },
      { start: '08:60' },
      { restDays: [1, 1] },
      { restDays: [1, 2, 3, 4, 5, 6, 7] },
      { restDays: [0] },
    ]) {
      await expect(api.publishSchedule(jordan, { ...schedule, ...change })).rejects.toMatchObject({ code: 'invalid' });
    }
    expect((await api.profile(jordan)).shift).toBe(before.shift);
  });

  it('preserves scope and owner protection and denies inactive members', async () => {
    for (const role of ['staff', 'supervisor', 'hr', 'payroll', 'org_admin', 'executive'] as const) {
      persona = role;
      expect((await api.profile(jordan)).access.canSchedule).toBe(false);
      await expect(api.publishSchedule(jordan, schedule)).rejects.toMatchObject({ code: 'forbidden' });
    }
    persona = 'manager';
    await expect(api.publishSchedule(elena, schedule)).rejects.toMatchObject({ code: 'forbidden' });
    await expect(api.publishSchedule(UserId('u_hana'), schedule)).rejects.toMatchObject({ code: 'forbidden' });
    persona = 'operations';
    await expect(api.publishSchedule(UserId('u_sofia'), schedule)).rejects.toMatchObject({ code: 'forbidden' });
    await api.publishSchedule(UserId('u_hana'), schedule);
    persona = 'owner';
    await api.offboardEmployee(jordan);
    await expect(api.publishSchedule(jordan, schedule)).rejects.toMatchObject({ code: 'forbidden' });
  });
});
