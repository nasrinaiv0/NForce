import { type RoleTemplate, UserId } from '@nforce/core';
import type { SupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it, vi } from 'vitest';

import { createMockApi } from '@/data/mockApi';
import {
  availableCredit,
  eligibilityFor,
  firstOfMonth,
  followingMonth,
  parseChange,
  parseSnapshot,
  peopleOpsViewer,
  type Employee,
  type PeopleOpsCommand,
  type Viewer,
} from '@/data/peopleOps';
import { bindPeopleOpsDemoBalances, createPeopleOpsDemo, demoPeopleOps } from '@/data/peopleOpsDemo';
import { livePeopleOps } from '@/data/peopleOpsLive';
import type { LeaveBalance } from '@/data/types';
import { peopleOpsLabel } from '@/i18n/peopleOps';

const today = '2028-02-29';
const now = () => new Date('2028-02-29T06:00:00Z');
const organization = 'fixture';
const makeEmployee = (id: string): Employee => ({
  id,
  name: id,
  title: 'Analyst',
  active: true,
  protected: id === 'owner',
  start: '2026-01-01',
  employment: 'regular',
});
const fixture = () => {
  const db = createPeopleOpsDemo(organization, today);
  const people = ['hr', 'staff', 'sibling', 'manager', 'owner', 'other_hr'].map(makeEmployee);
  const ctx = (id: string, access: Viewer['access'] = 'self') => ({
    organization,
    viewer: id,
    access,
    canExit: access !== 'self',
    people,
    today,
    now: now().toISOString(),
    balance: () => 8.5,
    leaveTypes: [
      { id: 'vacation', name: 'Vacation', half: true },
      { id: 'wellness', name: 'Wellness day', half: false },
    ],
  });
  const hr = ctx('hr', 'hr');
  const employee = ctx('staff');
  return {
    db,
    ctx,
    hr,
    employee,
    owner: ctx('owner', 'owner'),
    manager: ctx('manager'),
    send: (c: PeopleOpsCommand) => db.save(hr, c),
  };
};
function denied(action: () => unknown, code = 'forbidden') {
  expect(action).toThrowError(expect.objectContaining({ code }));
}
const issue = {
  kind: 'issue',
  employee: 'staff',
  category: 'policy',
  title: 'Safety manual',
  body: 'Line one\nLine two',
  shared: true,
} as const;
const plan = { kind: 'plan', name: 'Library', description: 'Personal reading access', wait: 0, eligibility: 'all' } as const;
const schedule = { kind: 'schedule', employee: 'staff', leaveType: 'vacation', amount: 2, cap: 9, next: '2028-02-01' } as const;
const ref = (row: { id: string; version: number }) => ({ id: row.id, version: row.version });

describe('People Ops workflow and confidentiality', () => {
  it('validates input types, dates, allowlists and bounds before touching state', () => {
    const { db, hr } = fixture();
    for (const command of [
      { ...issue, body: 'short' },
      { ...issue, body: 'a'.repeat(24001) },
      { ...issue, body: 'a'.repeat(10) + '\u0000x' },
      { ...issue, url: 'https://example.test' },
      { ...issue, shared: 1 },
      { ...issue, category: 'salary' },
      { ...issue, employee: null },
      { ...issue, version: 2 },
      { ...issue, actor: 'other_hr' },
      { kind: 'start', direction: 'onboarding', employee: 'staff', due: '2028-02-30' },
      { kind: 'apply', contact: 'bad\naddress', position: 'Analyst', name: 'Fictional' },
      { ...plan, wait: '10' },
      { ...plan, eligibility: 'owner' },
      { ...schedule, amount: 0.25 },
      { ...schedule, cap: 1 },
      { ...schedule, next: '2028-02-10' },
      { kind: 'review', id: 'abc', version: 1, planVersion: 1, state: 'declined', note: '  ' },
      { kind: 'setBalance', days: 200 },
      null,
    ])
      denied(() => parseChange(command), 'invalid');
    expect(db.read(hr).documents).toEqual([]);
    denied(() => db.read({ ...hr, organization: 'other' }));
    denied(() => db.read({ ...hr, people: [] }));
  });
  it('moves in sequence and atomically hands off to one active member', () => {
    const { db, hr, send, employee } = fixture();
    const application = {
      kind: 'apply',
      name: 'Fictional Person',
      position: 'Analyst',
      contact: 'fiction@example.test',
    } as const;
    const row = send(application).candidates[0]!;
    const id = row.id;
    denied(() => send({ ...application, contact: application.contact.toUpperCase() }), 'duplicate');
    denied(() => send({ kind: 'advance', id, version: 1, stage: 'interview' }), 'invalid');
    send({ kind: 'advance', id, version: 1, stage: 'screening' });
    denied(() => send({ kind: 'advance', id, version: 1, stage: 'rejected' }), 'stale');
    send({ kind: 'advance', id, version: 2, stage: 'interview' });
    send({ kind: 'advance', id, version: 3, stage: 'offer' });
    const hire = { kind: 'hire', id, version: 4, employee: 'staff', due: today } as const;
    for (const invalid of ['unknown', 'owner', 'hr']) denied(() => send({ ...hire, employee: invalid }));
    expect(db.read(hr).checklists).toEqual([]);
    expect(db.read(hr).candidates[0]?.stage).toBe('offer');
    expect(send(hire).checklists[0]?.tasks).toHaveLength(4);
    expect(db.read(employee).checklists[0]?.tasks).toHaveLength(2);
    expect(db.read(employee).candidates).toEqual([]);
    denied(() => send(hire), 'stale');
    denied(() => send({ kind: 'advance', id, version: 5, stage: 'rejected' }), 'invalid');
    denied(() => send({ kind: 'start', employee: 'staff', direction: 'offboarding', due: today }), 'duplicate');
  });
  it('requires each assignee and HR sign-off, honors exit restrictions and seals the result', () => {
    const { db, hr, employee, send, manager } = fixture();
    const start = { kind: 'start', employee: 'staff', direction: 'offboarding', due: today } as const;
    denied(() => db.save({ ...hr, canExit: false }, start));
    const list = send(start).checklists[0]!;
    const task = { kind: 'task', ...ref(list), task: 'equipment', done: true } as const;
    denied(() => db.save(manager, task));
    denied(() => db.save(employee, { ...task, task: 'access' }));
    denied(() => send(task));
    denied(() => send({ kind: 'clear', ...ref(list) }), 'incomplete');
    db.save(employee, task);
    denied(() => db.save(employee, task), 'stale');
    db.save(employee, { ...task, version: 2, done: false });
    db.save(employee, { ...task, version: 3 });
    db.save(employee, { ...task, version: 4, task: 'handover' });
    denied(() => db.save({ ...hr, canExit: false }, { ...task, version: 5, task: 'assets' }));
    send({ ...task, version: 5, task: 'assets' });
    send({ ...task, version: 6, task: 'access' });
    const clear = { kind: 'clear', id: list.id, version: 7 } as const;
    denied(() => db.save(employee, clear));
    expect(send(clear).checklists[0]?.closed).toBe(today);
    denied(() => send({ ...task, version: 8, task: 'assets', done: false }), 'invalid');
    expect(db.read(employee).people[0]?.active).toBe(true);
  });
  it('keeps bodies off summaries and requires the intended reader to open the exact version', () => {
    const { db, hr, employee, manager, send } = fixture();
    const doc = send(issue).documents[0]!;
    const request = { kind: 'document', ...ref(doc) } as const;
    const ack = { kind: 'acknowledge', ...ref(doc) } as const;
    expect(JSON.stringify(db.read(hr))).not.toContain('Line one');
    db.detail(hr, request);
    denied(() => db.detail(manager, request));
    denied(() => db.save(hr, ack));
    denied(() => db.save(employee, ack), 'unread');
    denied(() => db.detail(employee, { ...request, version: 2 }), 'stale');
    expect(db.detail(employee, request)).toMatchObject({ body: issue.body });
    expect(db.save(employee, ack).documents[0]?.acknowledged).toBe(now().toISOString());
    denied(() => send({ kind: 'archive', ...ref(doc) }), 'stale');
    send({ kind: 'archive', id: doc.id, version: 2 });
    expect(db.read(employee).documents).toEqual([]);
    denied(() => db.detail(employee, { ...request, version: 3 }));
    expect(db.detail(hr, { ...request, version: 3 })).toMatchObject({ body: issue.body });
  });
  it('retains private records and withdraws access on the review date', () => {
    const { db, employee, hr, send } = fixture();
    const hidden = send({ ...issue, shared: false, category: 'certificate' }).documents[0]!;
    denied(() => db.detail(employee, { kind: 'document', ...ref(hidden) }));
    const active = send(issue).documents[0]!;
    expect(active.retainUntil).toBe('2029-02-28');
    expect(db.read({ ...employee, today: '2029-02-27' }).documents).toHaveLength(1);
    expect(db.read({ ...employee, today: active.retainUntil }).documents).toHaveLength(0);
    expect(db.read({ ...hr, today: active.retainUntil }).documents).toHaveLength(2);
  });
  it('keeps disciplinary notes HR-only, including the subject and owner boundary', () => {
    const { db, employee, hr, send, manager, owner, ctx } = fixture();
    const open = {
      kind: 'openCase',
      employee: 'staff',
      category: 'conduct',
      occurred: today,
      note: 'Confidential report',
    } as const;
    denied(() => db.save(owner, open));
    denied(() => send({ ...open, employee: 'hr' }));
    denied(() => send({ ...open, occurred: '2028-03-01' }), 'invalid');
    const row = send(open).cases[0]!;
    for (const unauthorized of [owner, manager, employee]) {
      expect(db.read(unauthorized).cases).toEqual([]);
      denied(() => db.detail(unauthorized, { kind: 'case', ...ref(row) }));
    }
    const update = { kind: 'recordCase', ...ref(row), state: 'investigating', note: 'Review evidence' } as const;
    denied(() => send({ ...update, state: 'closed' }), 'invalid');
    send(update);
    send({ ...update, version: 2, state: 'closed', note: 'Resolved in review' });
    denied(() => send({ ...update, version: 3 }), 'invalid');
    expect(db.detail(hr, { kind: 'case', id: row.id, version: 3 })).toMatchObject({
      notes: [{ state: 'open' }, { state: 'investigating' }, { state: 'closed' }],
    });
    expect(JSON.stringify(db.read(hr))).not.toContain(open.note);
    const own = send({ ...open, employee: 'other_hr' }).cases[0]!;
    denied(() => db.detail(ctx('other_hr', 'hr'), { kind: 'case', ...ref(own) }));
  });
});

describe('People Ops benefits and leave', () => {
  it('checks employment, waiting period and plan status at both request and review', () => {
    const { db, employee, manager, send, hr } = fixture();
    const p = send({ ...plan, wait: 60, eligibility: 'regular' }).plans[0]!;
    const person = makeEmployee('staff');
    expect(eligibilityFor(p, { ...person, start: '2028-01-01' }, today)).toBe('waiting');
    expect(eligibilityFor(p, { ...person, start: '2027-12-31' }, today)).toBe('eligible');
    expect(eligibilityFor(p, { ...person, start: null }, today)).toBe('ineligible');
    expect(eligibilityFor(p, { ...person, employment: 'project' }, today)).toBe('ineligible');
    const request = { kind: 'elect', ...ref(p), state: 'requested', enrollmentVersion: 0 } as const;
    denied(() => db.save({ ...employee, people: [{ ...person, employment: 'unknown' }] }, request), 'ineligible');
    const entry = db.save(employee, request).enrollments[0]!;
    expect(db.read(manager).enrollments).toEqual([]);
    denied(() => db.save(employee, request), 'stale');
    const review = { kind: 'review', ...ref(entry), state: 'enrolled', planVersion: 1, note: 'Welcome' } as const;
    denied(() => db.save(manager, review));
    denied(() => db.save(employee, review));
    const altered = hr.people.map((r) => (r.id === 'staff' ? { ...r, start: today } : r));
    denied(() => db.save({ ...hr, people: altered }, review), 'ineligible');
    send({ kind: 'availability', ...ref(p), open: false });
    denied(() => send(review), 'stale');
    denied(() => send({ ...review, planVersion: 2 }), 'ineligible');
    expect(db.read(manager).plans).toEqual([]);
    expect(db.read(employee).plans[0]?.open).toBe(false);
    send({ kind: 'availability', id: p.id, version: 2, open: true });
    send({ ...review, planVersion: 3 });
    expect(db.read(employee).enrollments[0]).toMatchObject({ state: 'enrolled', note: 'Welcome' });
    const leave = { ...request, version: 3, enrollmentVersion: 2, state: 'withdrawn' } as const;
    expect(db.save(employee, leave).enrollments[0]).toMatchObject({ state: 'withdrawn', note: '' });
    denied(() => db.save(employee, leave), 'stale');
    db.save(employee, { ...request, version: 3, enrollmentVersion: 3 });
    send({ ...review, state: 'declined', version: 4, planVersion: 3, note: 'Check prerequisites' });
    expect(db.read(employee).enrollments[0]).toMatchObject({ state: 'declined', note: 'Check prerequisites' });
  });
  it('does not allow an administrator to approve their own enrollment', () => {
    const { send } = fixture();
    const p = send(plan).plans[0]!;
    const entry = send({ kind: 'elect', ...ref(p), state: 'requested', enrollmentVersion: 0 }).enrollments[0]!;
    denied(() => send({ kind: 'review', ...ref(entry), planVersion: 1, note: '', state: 'enrolled' }));
    denied(() => send({ ...plan, name: 'LIBRARY' }), 'duplicate');
  });
  it('posts once per period, caps against current balance and consumes capped months', () => {
    const { db, hr, send, employee, manager } = fixture();
    const s = send(schedule).schedules[0]!;
    denied(() => send(schedule), 'duplicate');
    const post = { kind: 'accrue', ...ref(s), period: s.next, balance: s.balance } as const;
    denied(() => send({ ...post, period: '2028-03-01' }), 'invalid');
    denied(() => db.save(employee, post));
    denied(() => db.save({ ...hr, balance: () => 9 }, post), 'stale');
    const posted = send(post);
    expect(posted.schedules[0]).toMatchObject({ balance: 9, next: '2028-03-01', version: 2 });
    expect(send(post)).toEqual(posted);
    denied(() => send({ ...post, balance: 1 }), 'stale');
    expect(db.read(employee).credits[0]).toMatchObject({ days: 0.5, posted: today });
    expect(db.read(manager).credits).toEqual([]);
    const next = { ...post, period: '2028-03-01', balance: 9, version: 2 };
    const later = { ...hr, today: '2028-03-01' };
    db.save(later, next);
    expect(db.save(later, next).credits.map((c) => c.days)).toEqual([0, 0.5]);
    expect(db.read(later).schedules[0]?.balance).toBe(9);
  });
  it('carries dates through leap months, pauses safely and rechecks the current leave policy', () => {
    const { db, hr, send } = fixture();
    expect(firstOfMonth(today)).toBe('2028-02-01');
    expect(followingMonth('2027-12-31')).toBe('2028-01-01');
    expect(followingMonth(today)).toBe('2028-03-01');
    expect(availableCredit({ amount: 2, balance: 9.75, cap: 10 }, true)).toBe(0);
    expect(availableCredit({ amount: 2, balance: 8.5, cap: 10 }, false)).toBe(1);
    denied(() => send({ ...schedule, employee: 'hr' }));
    denied(() => send({ ...schedule, leaveType: 'wellness', amount: 0.5 }), 'invalid');
    denied(() => send({ ...schedule, next: '2028-01-01' }), 'invalid');
    const s = send({ ...schedule, amount: 0.5 }).schedules[0]!;
    const post = { kind: 'accrue', ...ref(s), period: s.next, balance: s.balance } as const;
    denied(() => db.save({ ...hr, leaveTypes: hr.leaveTypes.map((l) => ({ ...l, half: false })) }, post), 'invalid');
    send({ kind: 'pause', ...ref(s), active: false });
    denied(() => send({ ...post, version: 2 }), 'invalid');
    expect(
      db.save({ ...hr, today: '2028-08-05' }, { kind: 'pause', id: s.id, version: 2, active: true }).schedules[0]?.next,
    ).toBe('2028-08-01');
  });
});

describe('People Ops adapters', () => {
  it('honors sensitive access denials independently of the management capability', async () => {
    const session = await createMockApi({ getPersona: () => 'hr', latencyMs: 0, now }).session();
    const identity = { ...session.identity!, limits: ['people.view.sensitive' as const] };
    expect(peopleOpsViewer({ ...session, identity })).toMatchObject({ access: 'self', canExit: false });
  });
  it('retains demo state across personas, rejects stale actors and isolates mock instances', async () => {
    let role: RoleTemplate = 'hr';
    const api = createMockApi({ getPersona: () => role, latencyMs: 0, now });
    const ops = async () => demoPeopleOps(api, await api.session(), () => true, now);
    const hr = await ops();
    const result = await hr.save({ ...issue, employee: 'u_jordan' });
    const doc = result.documents[0]!;
    role = 'staff';
    await expect(hr.read()).rejects.toMatchObject({ code: 'forbidden' });
    const staff = await ops();
    const mine = await staff.read();
    expect(mine.people.map((r) => r.id)).toEqual(['u_jordan']);
    expect(mine.cases).toEqual([]);
    await staff.detail({ kind: 'document', ...ref(doc) });
    await staff.save({ kind: 'acknowledge', ...ref(doc) });
    role = 'hr';
    expect((await hr.read()).documents.find((d) => d.id === doc.id)?.acknowledged).toBe(now().toISOString());
    const fresh = createMockApi({ getPersona: () => role, latencyMs: 0, now });
    expect(
      (await demoPeopleOps(fresh, await fresh.session(), () => true, now).read()).documents.some((d) => d.id === doc.id),
    ).toBe(false);
    role = 'owner';
    await api.updateOrganization(0, { kind: 'access', rule: { scope: 'role', id: 'hr', blocked: ['people.manage'] } });
    role = 'hr';
    await expect(hr.save({ ...issue, employee: 'u_jordan' })).rejects.toMatchObject({ code: 'forbidden' });
    expect(peopleOpsViewer(await api.session()).access).toBe('self');
    expect((await (await ops()).read()).documents).toEqual([]);
  });
  it('applies a bridge credit to both available and entitled once without altering other leave types', async () => {
    let role: RoleTemplate = 'staff';
    const api = createMockApi({ getPersona: () => role, latencyMs: 0, now });
    const before = await api.balances();
    const ledger = new Map<UserId, LeaveBalance[]>([[UserId('u_jordan'), before]]);
    const set = vi.fn((id: UserId, items: LeaveBalance[]) => {
      ledger.set(id, items);
    });
    bindPeopleOpsDemoBalances(api, (id) => ledger.get(id) ?? [], set);
    role = 'hr';
    const hr = demoPeopleOps(api, await api.session(), () => true, now);
    const rule = (await hr.read()).schedules[0]!;
    const post = { kind: 'accrue', ...ref(rule), period: rule.next, balance: rule.balance } as const;
    await Promise.all([hr.save(post), hr.save(post)]);
    expect(set).toHaveBeenCalledTimes(1);
    const after = ledger.get(UserId('u_jordan'))!;
    expect(after[0]!.available).toBe(before[0]!.available + 1);
    expect(after[0]!.entitled).toBe(before[0]!.entitled + 1);
    expect(after.slice(1)).toEqual(before.slice(1));
    role = 'staff';
    expect((await demoPeopleOps(api, await api.session(), () => true, now).read()).schedules[0]?.balance).toBe(
      after[0]!.available,
    );
  });
  it('sends only tenant-bound RPC calls and checks returned viewer, access and private details', async () => {
    const { db, hr, employee, send } = fixture();
    const row = send(issue).documents[0]!;
    const s = db.read(employee);
    const request = { kind: 'document', ...ref(row) } as const;
    const ack = { kind: 'acknowledge', ...ref(row) } as const;
    const rpc = vi
      .fn()
      .mockResolvedValueOnce({ data: s, error: null })
      .mockResolvedValueOnce({ data: { ...request, body: issue.body }, error: null })
      .mockResolvedValueOnce({ data: s, error: null });
    const live = livePeopleOps({ rpc } as unknown as SupabaseClient, employee, () => true);
    await live.read();
    await live.detail(request);
    await live.save(ack);
    const expected = { p_organization_id: organization, p_viewer: 'staff', p_access: 'self' };
    expect(rpc.mock.calls).toEqual([
      ['people_ops_workspace', expected],
      ['people_ops_detail', { ...expected, p_request: request }],
      ['people_ops_save', { ...expected, p_change: ack }],
    ]);
    await expect(live.save(plan)).rejects.toMatchObject({ code: 'forbidden' });
    await expect(live.detail({ ...request, kind: 'case' })).rejects.toMatchObject({ code: 'forbidden' });
    expect(rpc).toHaveBeenCalledTimes(3);
    denied(() => parseSnapshot(db.read(hr), employee));
    denied(() => parseSnapshot({ ...s, organization: 'elsewhere' }, employee));
    denied(() => parseSnapshot({ ...s, documents: [{ ...row, shared: false }] }, employee));
    denied(() => parseSnapshot({ ...s, plans: [{ ...plan, id: 'plan', version: 1, open: false }] }, employee), 'unavailable');
    denied(() => parseSnapshot({ ...s, payroll: 42 }, employee), 'unavailable');
    rpc.mockResolvedValueOnce({ data: { ...request, id: 'another', body: issue.body }, error: null });
    await expect(live.detail(request)).rejects.toMatchObject({ code: 'stale' });
  });
  it('fails closed for malformed responses, lost sessions and missing live migrations with sanitized errors', async () => {
    const { hr, db } = fixture();
    let current = true;
    const rpc = vi
      .fn()
      .mockResolvedValueOnce({ data: null, error: { code: '42883', message: 'private input' } })
      .mockResolvedValueOnce({ data: null, error: { code: '40001', message: 'private revisions' } })
      .mockResolvedValueOnce({ data: null, error: null })
      .mockRejectedValueOnce(new Error('network private'))
      .mockImplementationOnce(async () => {
        current = false;
        return { data: db.read(hr), error: null };
      });
    const live = livePeopleOps({ rpc } as unknown as SupabaseClient, hr, () => current);
    await expect(live.read()).rejects.toMatchObject({ code: 'unavailable', message: 'People operations' });
    await expect(live.save(plan)).rejects.toMatchObject({ code: 'stale' });
    await expect(live.read()).rejects.toMatchObject({ code: 'unavailable' });
    await expect(live.read()).rejects.toMatchObject({ code: 'unavailable' });
    await expect(live.read()).rejects.toMatchObject({ code: 'forbidden' });
    await expect(live.save(plan)).rejects.toMatchObject({ code: 'forbidden' });
    expect(rpc).toHaveBeenCalledTimes(5);
  });
  it('provides English, Spanish and Filipino navigation labels', () => {
    for (const key of ['title', 'recruitment', 'clearance', 'documents', 'cases', 'benefits', 'accruals'] as const) {
      const labels = (['en', 'es', 'fil'] as const).map((l) => peopleOpsLabel(l)(key));
      expect(labels.every((l) => l.trim().length > 0)).toBe(true);
      expect(new Set(labels).size).toBeGreaterThan(1);
    }
  });
});
