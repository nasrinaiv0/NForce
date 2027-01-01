import { addDays, isDateKey, parseDateKey, type DateKey } from '@nforce/core';
import { z } from 'zod';

import {
  ApiError,
  type EmployeeInput,
  type EmployeeRecordField,
  type EmployeeRecordPatch,
  type EmployeeUnits,
  type PersonProfile,
  type WeeklySchedule,
} from './types';

const time = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const wallMinute = (s:string) => Number(s.slice(0,2))*60+Number(s.slice(3));
export function mealDuration(value:WeeklySchedule) {
  const span=(wallMinute(value.end)-wallMinute(value.start)+1440)%1440;
  return value.mealMinutes??(span>60?60:0);
}
export function validSchedule({ start, end, restDays, effectiveFrom, mealStart, mealMinutes }: WeeklySchedule): boolean {
  const span=(wallMinute(end)-wallMinute(start)+1440)%1440;
  const duration=mealMinutes??(span>60?60:0);
  const offset=mealStart?(wallMinute(mealStart)-wallMinute(start)+1440)%1440:0;
  return (
    (effectiveFrom===undefined||isDateKey(effectiveFrom))&&
    Number.isInteger(duration)&&duration>=0&&duration<=180&&duration<span&&
    (mealStart===undefined|| (time.test(mealStart)&&duration>0&&offset>0&&offset+duration<span))&&
    time.test(start) &&
    time.test(end) &&
    start !== end &&
    restDays.length <= 6 &&
    new Set(restDays).size === restDays.length &&
    restDays.every((d) => Number.isInteger(d) && d >= 1 && d <= 7)
  );
}

export function validEffectiveDay(date: DateKey, today: DateKey, latest?: DateKey) {
  return isDateKey(date)&&date>today&&date<=addDays(today,366)&&(!latest||date>=latest);
}

export function scheduleForSave(pattern: WeeklySchedule, today?:DateKey, latest?:DateKey): WeeklySchedule {
  if (today && !validEffectiveDay(pattern.effectiveFrom??addDays(today,1),today,latest)) {
    throw new ApiError('invalid','Choose a future work date on or after the latest schedule, within 366 days.');
  }
  if (!validSchedule(pattern)) throw new ApiError('invalid', 'Check the shift times and rest days.');
  return { ...pattern, restDays: [...pattern.restDays].sort((a, b) => a - b) };
}

export type AssignmentDraft = Pick<EmployeeInput, 'title' | 'role'> & {
  managerId?: EmployeeInput['managerId'];
  departmentId: string;
  departmentName: string;
  teamId: string;
  teamName: string;
};

export function assignmentPatch(draft: AssignmentDraft, original?: PersonProfile): Partial<EmployeeInput> {
  const dept = original?.departmentKey === 'unassigned' ? '' : original?.departmentKey;
  const changedDepartment = draft.departmentId !== dept;
  return {
    ...(draft.title.trim() !== original?.person.title ? { title: draft.title.trim() } : {}),
    ...(draft.role !== original?.role ? { role: draft.role } : {}),
    ...(draft.managerId !== original?.manager?.id ? { managerId: draft.managerId } : {}),
    ...(changedDepartment
      ? draft.departmentId === 'new'
        ? { newDepartment: draft.departmentName.trim() }
        : { departmentId: draft.departmentId || null }
      : {}),
    ...(changedDepartment || draft.teamId !== (original?.teamId ?? '')
      ? draft.teamId === 'new'
        ? { newTeam: draft.teamName.trim() }
        : { teamId: draft.teamId || null }
      : {}),
  };
}

export type RecordDraft = Partial<Record<EmployeeRecordField, string>>;

export function privateDraft(profile?: PersonProfile): RecordDraft {
  if (!profile?.sensitive) return {};
  const { governmentIds: _ids, tenureMonths: _months, emergencyContact, ...fields } = profile.sensitive;
  return {
    ...fields,
    ...(profile.workEmail !== '—' ? { workEmail: profile.workEmail } : {}),
    ...(emergencyContact?.name ? { emergencyName: emergencyContact.name } : {}),
    ...(emergencyContact?.relationship ? { emergencyRelationship: emergencyContact.relationship } : {}),
    ...(emergencyContact?.phone ? { emergencyPhone: emergencyContact.phone } : {}),
  };
}

export function recordPatch(initial: RecordDraft, draft: RecordDraft): EmployeeRecordPatch | undefined {
  const changes: EmployeeRecordPatch = {};
  for (const key of Object.keys(draft) as EmployeeRecordField[]) {
    const value = draft[key]?.trim() ?? '';
    if (value !== (initial[key] ?? '')) changes[key] = value || null;
  }
  return Object.keys(changes).length > 0 ? changes : undefined;
}

export const validEmail = (value: string) => value.trim().length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());
const field = z.string().trim().min(1).max(200);
const email = field.refine(validEmail);
const date = z.iso.date().transform((v) => v as DateKey);
const privateRecord = z
  .strictObject({
    employeeId: field,
    workEmail: email,
    mobile: field,
    hireDate: date,
    payGrade: field,
    employmentType: z.enum(['regular', 'probationary', 'project']),
    workArrangement: z.enum(['onsite', 'hybrid', 'remote']),
    regularizedOn: date,
    birthday: date,
    personalEmail: email,
    address: field,
    emergencyName: field,
    emergencyRelationship: field,
    emergencyPhone: field,
  })
  .partial();

export const validRecord = (raw: unknown) => {
  const parsed = privateRecord.safeParse(raw);
  if (!parsed.success) return false;
  const { hireDate, regularizedOn, birthday } = parsed.data;
  return !hireDate || ((!regularizedOn || regularizedOn >= hireDate) && (!birthday || birthday < hireDate));
};

function wholeMonths(start: DateKey, today: DateKey): number {
  const a = parseDateKey(start);
  const b = parseDateKey(today);
  return Math.max(0, (b.year - a.year) * 12 + b.month - a.month - Number(b.day < a.day));
}

/** Only the person-specific RPC may populate a live profile's confidential fields. */
export function withPrivateRecord(profile: PersonProfile, raw: unknown, today: DateKey): PersonProfile {
  if (raw === null || !profile.canViewRecord) return profile;
  const parsed = privateRecord.safeParse(raw);
  if (!parsed.success || !validRecord(parsed.data)) throw new ApiError('invalid_record', 'Invalid employee record.');
  const { workEmail, emergencyName, emergencyPhone, emergencyRelationship, ...fields } = parsed.data;
  return {
    ...profile,
    workEmail: workEmail ?? '—',
    sensitive: {
      ...fields,
      governmentIds: [],
      ...(fields.hireDate ? { tenureMonths: wholeMonths(fields.hireDate, today) } : {}),
      ...(emergencyName || emergencyRelationship || emergencyPhone
        ? { emergencyContact: { name: emergencyName, relationship: emergencyRelationship, phone: emergencyPhone } }
        : {}),
    },
  };
}

const invalidUnit = () => new ApiError('invalid', 'Choose a department and team in this organization.');
function byName(name: string, options: readonly { id: string; name: string }[]): string {
  const matches = options.filter((d) => d.name === name || d.id === name);
  if (matches.length !== 1 || !matches[0]) throw invalidUnit();
  return matches[0].id;
}

/** Never infer a missing or ambiguous unit from the manager or a directory sample. */
export function employeeChanges(input: Partial<EmployeeInput>, units?: EmployeeUnits) {
  const { department, teamName, departmentId, teamId, newDepartment, newTeam, record, title, managerId, role } = input;
  if (
    [department, departmentId, newDepartment].filter((v) => v !== undefined).length > 1 ||
    [teamName, teamId, newTeam].filter((v) => v !== undefined).length > 1 ||
    [newDepartment, newTeam].some((s) => s !== undefined && (!s.trim() || s.trim().length > 120))
  )
    throw invalidUnit();
  const dept = department === undefined ? departmentId : byName(department, units?.departments ?? []);
  const team =
    teamName === undefined
      ? teamId
      : byName(
          teamName,
          (units?.teams ?? []).filter((t) => dept === undefined || t.departmentId === dept),
        );
  if (record && !validRecord(Object.fromEntries(Object.entries(record).filter(([, value]) => value !== null)))) {
    throw new ApiError('invalid_record', 'Check the HR fields.');
  }
  if (title !== undefined && (title.trim().length < 2 || title.trim().length > 120))
    throw new ApiError('invalid', 'Check the job title.');
  return {
    ...(title !== undefined ? { title: title.trim() } : {}),
    ...(managerId !== undefined ? { managerId } : {}),
    ...(role !== undefined ? { role } : {}),
    ...(dept !== undefined ? { departmentId: dept } : {}),
    ...(team !== undefined ? { teamId: team } : {}),
    ...(newDepartment !== undefined ? { newDepartment: newDepartment.trim() } : {}),
    ...(newTeam !== undefined ? { newTeam: newTeam.trim() } : {}),
    ...(record !== undefined ? { record } : {}),
  };
}

/** Prepare an isolated demo assignment; the caller commits it after hierarchy validation. */
export function stageAssignment(
  input: Partial<EmployeeInput>,
  units: EmployeeUnits,
  current: { departmentId: string | null; teamId?: string },
  nextId: (kind: string) => string,
) {
  const patch = employeeChanges(input, units);
  const departments = [...units.departments];
  const teams = [...units.teams];
  let departmentId = patch.departmentId === undefined ? current.departmentId : patch.departmentId;
  let teamId = patch.teamId === undefined ? current.teamId : patch.teamId;
  const duplicate = () => new ApiError('duplicate_unit', 'Choose the existing department or team.');
  if (patch.newDepartment) {
    const name = patch.newDepartment;
    if (departments.some((d) => d.name.toLowerCase() === name.toLowerCase())) throw duplicate();
    departmentId = nextId('department');
    departments.push({ id: departmentId, name });
  }
  if (departmentId !== null && !departments.some((d) => d.id === departmentId)) throw invalidUnit();
  if (patch.newTeam) {
    const name = patch.newTeam;
    if (teams.some((t) => t.departmentId === departmentId && t.name.toLowerCase() === name.toLowerCase())) throw duplicate();
    teamId = nextId('team');
    teams.push({ id: teamId, name, departmentId });
  }
  const team = teams.find((t) => t.id === teamId && t.departmentId === departmentId);
  if (teamId !== null && teamId !== undefined && !team) throw invalidUnit();
  return { departments, teams, departmentId, team };
}
