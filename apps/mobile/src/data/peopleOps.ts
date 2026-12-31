import { addDays, type DateKey } from '@nforce/core';
import { z } from 'zod';

import { ApiError, type SessionInfo } from './types';

/** The same narrow wire format is used for the SQL projections and the demo. */
const id = z.string().regex(/^[A-Za-z0-9_-]{1,100}$/);
const text = (max: number, min = 2) =>
  z
    .string()
    .trim()
    .min(min)
    .max(max)
    .refine((s) => !/\p{Cc}/u.test(s));
const day = z.iso.date().refine((s) => s >= '1900-01-01' && s <= '9998-12-31');
const instant = z.iso.datetime({ offset: true });
const version = z.int().positive();
const ref = { id, version };
const title = text(120);
const note = text(800, 4);
const employment = z.enum(['regular', 'probationary', 'project', 'unknown']);
const phase = z.enum(['applied', 'screening', 'interview', 'offer', 'hired', 'rejected']);
const direction = z.enum(['onboarding', 'offboarding']);
const category = z.enum(['policy', 'certificate', 'letter']);
const decision = z.enum(['requested', 'enrolled', 'declined', 'withdrawn', 'ended']);
const caseState = z.enum(['open', 'investigating', 'closed']);
const task = z.enum(['profile', 'orientation', 'provision', 'intro', 'equipment', 'handover', 'assets', 'access']);
const caseType = z.enum(['conduct', 'attendance', 'performance', 'safety']);
const leaveType = z.string().regex(/^[a-z_]{1,80}$/);
const amount = z.number().min(0.5).max(5).multipleOf(0.5);
const cap = z.number().min(0.5).max(366).multipleOf(0.5);
const month = day.refine((s) => s.endsWith('-01'));
const wait = z.int().min(0).max(730);
const eligibility = z.enum(['all', 'regular', 'probationary', 'project']);
const access = z.enum(['self', 'hr', 'owner']);
export const documentText = z
  .string()
  .trim()
  .min(8)
  .max(24000)
  .refine((s) => !/\p{Cc}/u.test(s.replace(/[\n\r\t]/g, '')));
// Private plain text only. No file URLs, bucket paths or HTML rendering.
const person = z.strictObject({
  id,
  name: z.string().min(1).max(180),
  title: z.string().max(240),
  active: z.boolean(),
  protected: z.boolean(),
  start: day.nullable(),
  employment,
});
const candidate = z.strictObject({
  ...ref,
  name: title,
  position: title,
  contact: text(160),
  stage: phase,
  employee: id.nullable(),
  updated: day,
});
const checklist = z.strictObject({
  ...ref,
  employee: id,
  direction,
  due: day,
  closed: day.nullable(),
  tasks: z.array(z.strictObject({ key: task, owner: z.enum(['employee', 'hr']), done: z.boolean() })).min(1),
});
const document = z.strictObject({
  ...ref,
  employee: id,
  title,
  category,
  shared: z.boolean(),
  issued: day,
  retainUntil: day,
  acknowledged: instant.nullable(),
  archived: z.boolean(),
});
const incident = z.strictObject({ ...ref, employee: id, category: caseType, occurred: day, state: caseState, updated: day });
const plan = z.strictObject({ ...ref, name: title, description: text(600), eligibility, wait, open: z.boolean() });
const enrollment = z.strictObject({ ...ref, employee: id, plan: id, state: decision, note: text(800, 0), updated: day });
const schedule = z.strictObject({
  ...ref,
  employee: id,
  leaveType,
  amount,
  cap,
  next: month,
  active: z.boolean(),
  balance: z.number(),
});
const credit = z.strictObject({ rule: id, period: month, days: z.number().min(0).max(5), posted: day });
const snapshot = z.strictObject({
  organization: id,
  viewer: id,
  access,
  canExit: z.boolean(),
  today: day,
  people: z.array(person),
  candidates: z.array(candidate),
  checklists: z.array(checklist),
  documents: z.array(document),
  cases: z.array(incident),
  plans: z.array(plan),
  enrollments: z.array(enrollment),
  leaveTypes: z.array(z.strictObject({ id: leaveType, name: z.string().min(1), half: z.boolean() })),
  schedules: z.array(schedule),
  credits: z.array(credit),
});
export const detailRef = z.strictObject({ ...ref, kind: z.enum(['document', 'case']) });
export const detailSchema = z.discriminatedUnion('kind', [
  z.strictObject({ ...ref, kind: z.literal('document'), body: documentText }),
  z.strictObject({
    ...ref,
    kind: z.literal('case'),
    notes: z
      .array(
        z.strictObject({
          state: caseState,
          body: note,
          at: instant,
          author: z.string().min(1),
        }),
      )
      .min(1),
  }),
]);

export const peopleOpsCommand = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('apply'), name: title, position: title, contact: text(160) }),
  z.strictObject({ kind: z.literal('advance'), ...ref, stage: z.enum(['screening', 'interview', 'offer', 'rejected']) }),
  z.strictObject({ kind: z.literal('hire'), ...ref, employee: id, due: day }),
  z.strictObject({ kind: z.literal('start'), employee: id, direction, due: day }),
  z.strictObject({ kind: z.literal('task'), ...ref, task, done: z.boolean() }),
  z.strictObject({ kind: z.literal('clear'), ...ref }),
  z.strictObject({ kind: z.literal('issue'), employee: id, title, category, body: documentText, shared: z.boolean() }),
  z.strictObject({ kind: z.literal('acknowledge'), ...ref }),
  z.strictObject({ kind: z.literal('archive'), ...ref }),
  z.strictObject({ kind: z.literal('openCase'), employee: id, category: caseType, occurred: day, note }),
  z.strictObject({ kind: z.literal('recordCase'), ...ref, state: z.enum(['investigating', 'closed']), note }),
  z.strictObject({ kind: z.literal('plan'), name: title, description: text(600), eligibility, wait }),
  z.strictObject({ kind: z.literal('availability'), ...ref, open: z.boolean() }),
  z.strictObject({
    kind: z.literal('elect'),
    ...ref,
    enrollmentVersion: z.int().nonnegative(),
    state: z.enum(['requested', 'withdrawn']),
  }),
  z.strictObject({
    kind: z.literal('review'),
    ...ref,
    planVersion: version,
    state: z.enum(['enrolled', 'declined', 'ended']),
    note: text(800, 0),
  }),
  z.strictObject({ kind: z.literal('schedule'), employee: id, leaveType, amount, cap, next: month }),
  z.strictObject({ kind: z.literal('pause'), ...ref, active: z.boolean() }),
  z.strictObject({
    kind: z.literal('accrue'),
    ...ref,
    period: month,
    balance: z.number().min(-1000000).max(1000000).multipleOf(0.01),
  }),
]);
export type PeopleOpsCommand = z.infer<typeof peopleOpsCommand>;
export type PeopleOpsSnapshot = z.infer<typeof snapshot>;
export type DetailRef = z.infer<typeof detailRef>;
export type PeopleOpsDetail = z.infer<typeof detailSchema>;
export type Employee = z.infer<typeof person>;
export type Candidate = z.infer<typeof candidate>;
export type Checklist = z.infer<typeof checklist>;
export type DocumentRecord = z.infer<typeof document>;
export type Incident = z.infer<typeof incident>;
export type Plan = z.infer<typeof plan>;
export type Enrollment = z.infer<typeof enrollment>;
export type Schedule = z.infer<typeof schedule>;
export type PeopleOpsAccess = z.infer<typeof access>;
export type Viewer = { organization: string; viewer: string; access: PeopleOpsAccess; canExit: boolean };
export interface PeopleOpsApi {
  read(): Promise<PeopleOpsSnapshot>;
  detail(request: DetailRef): Promise<PeopleOpsDetail>;
  save(command: PeopleOpsCommand): Promise<PeopleOpsSnapshot>;
}

export const retentionDays = { policy: 365, certificate: 730, letter: 1095 } as const;
export const nextStage = { applied: 'screening', screening: 'interview', interview: 'offer' } as const;
export const taskOwners = {
  profile: 'employee',
  orientation: 'employee',
  provision: 'hr',
  intro: 'hr',
  equipment: 'employee',
  handover: 'employee',
  assets: 'hr',
  access: 'hr',
} as const;
export const tasksFor = (kind: Checklist['direction']): Checklist['tasks'] => {
  const keys =
    kind === 'onboarding'
      ? (['profile', 'orientation', 'provision', 'intro'] as const)
      : (['equipment', 'handover', 'assets', 'access'] as const);
  return keys.map((key) => ({ key, owner: taskOwners[key], done: false }));
};
export const offsetDate = (s: string, n: number) => addDays(s as DateKey, n);
export const firstOfMonth = (date: string) => date.slice(0, 7) + '-01';
export const followingMonth = (date: string) => firstOfMonth(offsetDate(firstOfMonth(date), 32));
export function availableCredit(rule: Pick<Schedule, 'amount' | 'cap' | 'balance'>, half: boolean) {
  const step = half ? 50 : 100;
  return Math.max(
    0,
    Math.min(rule.amount, (Math.floor((Math.round(rule.cap * 100) - Math.round(rule.balance * 100)) / step) * step) / 100),
  );
}
export function eligibilityFor(p: Plan, employee: Employee | undefined, today: string) {
  if (!p.open) return 'paused';
  if (!employee?.active || !employee.start || (p.eligibility !== 'all' && employee.employment !== p.eligibility))
    return 'ineligible';
  return offsetDate(employee.start, p.wait) > today ? 'waiting' : 'eligible';
}
export function hasPeopleOpsLimit(s: SessionInfo, key: string) {
  const profile = s.identity && 'limits' in s.identity ? s.identity.limits : undefined;
  return !!s.identity?.blocked.some((k) => k === key) || (Array.isArray(profile) && profile.some((v) => v === key));
}
export function peopleOpsViewer(s: SessionInfo): Viewer {
  const manager =
    s.capabilities.managePeople && !hasPeopleOpsLimit(s, 'people.manage') && !hasPeopleOpsLimit(s, 'people.view.sensitive');
  const access = manager && (s.role === 'hr' || s.role === 'owner') ? s.role : 'self';
  return {
    organization: s.organization.id,
    viewer: s.user.id,
    access,
    canExit: access !== 'self' && s.capabilities.offboard && !hasPeopleOpsLimit(s, 'people.offboard'),
  };
}
export const canManage = (v: Viewer, p: Employee | undefined) =>
  !!p?.active && p.id !== v.viewer && v.access !== 'self' && (!p.protected || v.access === 'owner');
export function canChangeTask(v: Viewer, list: Checklist, key: Checklist['tasks'][number]['key'], p: Employee | undefined) {
  return (
    !list.closed &&
    (taskOwners[key] === 'employee'
      ? list.employee === v.viewer && !!p?.active
      : canManage(v, p) && (list.direction === 'onboarding' || v.canExit))
  );
}
export function isVisibleDocument(doc: DocumentRecord, viewer: Viewer, today: string) {
  return doc.employee === viewer.viewer ? doc.shared && !doc.archived && today < doc.retainUntil : viewer.access !== 'self';
}
export function fail(
  code: 'invalid' | 'stale' | 'forbidden' | 'duplicate' | 'unavailable' | 'ineligible' | 'incomplete' | 'unread',
): never {
  throw new ApiError(code, 'People operations');
}
export function parseChange(input: unknown) {
  const parsed = peopleOpsCommand.safeParse(input);
  if (!parsed.success) fail('invalid');
  const c = parsed.data;
  if (c.kind === 'review' && c.state !== 'enrolled' && c.note.length < 4) fail('invalid');
  if (c.kind === 'schedule' && c.amount > c.cap) fail('invalid');
  return c;
}
export function parseSnapshot(input: unknown, v: Viewer): PeopleOpsSnapshot {
  const parsed = snapshot.safeParse(input);
  if (!parsed.success) fail('unavailable');
  const s = parsed.data;
  const self = v.access === 'self';
  if (
    s.organization !== v.organization ||
    s.viewer !== v.viewer ||
    s.access !== v.access ||
    s.canExit !== v.canExit ||
    !s.people.some((p) => p.id === v.viewer && p.active) ||
    s.cases.some((c) => v.access !== 'hr' || c.employee === v.viewer) ||
    s.documents.some((d) => !isVisibleDocument(d, v, s.today)) ||
    s.checklists.some((c) =>
      c.tasks.some((t) => taskOwners[t.key] !== t.owner || (c.employee === v.viewer && t.owner === 'hr')),
    ) ||
    (self &&
      (s.candidates.length ||
        s.people.length !== 1 ||
        [...s.checklists, ...s.enrollments, ...s.schedules].some((r) => r.employee !== v.viewer) ||
        s.plans.some((p) => !p.open && !s.enrollments.some((r) => r.plan === p.id)) ||
        s.credits.some((r) => !s.schedules.some((a) => a.id === r.rule))))
  )
    fail('forbidden');
  return s;
}
export function guardCommand(v: Viewer, c: PeopleOpsCommand) {
  if ((c.kind === 'openCase' || c.kind === 'recordCase') && v.access !== 'hr') fail('forbidden');
  if (v.access === 'self' && !['task', 'acknowledge', 'elect'].includes(c.kind)) fail('forbidden');
  if (c.kind === 'start' && c.direction === 'offboarding' && !v.canExit) fail('forbidden');
}
