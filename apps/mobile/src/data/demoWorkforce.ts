import {
  addDays,
  dateRange,
  isDateKey,
  isoWeekday,
  sessionTotals,
  timeAuthority,
  type DateKey,
  type OrgMember,
  type TimesheetStatus,
  type UserId,
  type WorkSession,
} from '@nforce/core';

import type { DirectoryPerson } from './mockApi';
import { ApiError } from './types';
import {
  isReviewNote,
  requireWeek,
  validAdjustment,
  type AdjustmentInput,
  type TimeChange,
  type WorkDay,
  type WorkWeek,
} from './workforce';

interface WorkforceSource {
  actor(): DirectoryPerson;
  people(): DirectoryPerson[];
  person(id: UserId): DirectoryPerson;
  members: ReadonlyMap<UserId, OrgMember>;
  sessions(p: DirectoryPerson, start: DateKey, end: DateKey): readonly WorkSession[];
  effectiveSessions(p: DirectoryPerson, start: DateKey, end: DateKey): readonly WorkSession[];
  status(userId: UserId, period: DateKey): TimesheetStatus;
  checkRanges(user: UserId, date: DateKey, delta: number, ranges: NonNullable<AdjustmentInput['ranges']>): void;
  today(): DateKey;
  now(): Date;
  nextId(prefix: string): string;
  audit(actor: UserId, action: string, detail: string): void;
}
interface Revision {
  author: UserId;
  key: string;
  row: TimeChange;
}

const monday = (day: DateKey) => addDays(day, 1 - isoWeekday(day));
const denied = () => new ApiError('forbidden', 'This action is outside your reporting line.');

/** Demo ledger for the selected organization. No demo data is used by live RPCs. */
export function demoWorkforce(src: WorkforceSource) {
  const changes: Revision[] = [];
  const scope = (me: DirectoryPerson, employee: UserId) =>
    timeAuthority(me.id, employee, src.members) ??
    (me.role === 'payroll' && src.members.has(me.id) && src.members.has(employee)
      ? { depth: -1, mode: 'view' as const }
      : undefined);
  const forWeek = (uid: UserId, start: DateKey) =>
    changes.filter((c) => c.row.userId === uid && c.row.workDate >= start && c.row.workDate <= addDays(start, 6));
  const delta = (uid: UserId, date: DateKey) =>
    changes.reduce(
      (n, { row }) => n + (row.userId === uid && row.workDate === date && row.status === 'approved' ? row.deltaMinutes : 0),
      0,
    );
  const readDay = (p: DirectoryPerson, date: DateKey, sessions: readonly WorkSession[]): WorkDay => {
    const logs = sessions.filter((s) => s.workDate === date);
    const closed = logs.filter((s) => s.clockOut !== undefined);
    const open = closed.length !== logs.length;
    const adjusted =
      !open && changes.some(({ row }) => row.userId === p.id && row.workDate === date && row.status === 'approved' && row.ranges);
    const active = adjusted ? src.effectiveSessions(p, date, date) : logs;
    const totals = closed.map((s) => sessionTotals(s, src.now()));
    return {
      date,
      open,
      firstIn: active[0]?.clockIn ?? null,
      lastOut: open ? null : (active.at(-1)?.clockOut ?? null),
      workedMinutes: totals.reduce((n, x) => n + Math.floor(x.workedMs / 60000), 0),
      breakMinutes: totals.reduce((n, x) => n + Math.floor(x.breakMs / 60000), 0),
      adjustmentMinutes: delta(p.id, date),
    };
  };
  const checkChange = (uid: UserId, date: DateKey, minutes: number) => {
    if (!isDateKey(date) || date > src.today()) throw new ApiError('invalid', 'Choose a date up to today.');
    if (src.status(uid, monday(date)) === 'locked') throw new ApiError('closed', 'This period is locked.');
    const p = src.person(uid);
    if (!validAdjustment(readDay(p, date, src.sessions(p, date, date)), minutes)) {
      throw new ApiError('invalid', 'Check the shift, minutes and resulting total.');
    }
  };
  const canDecide = (me: DirectoryPerson, change: Revision) =>
    change.row.status === 'pending' &&
    change.author !== me.id &&
    timeAuthority(me.id, change.row.userId, src.members)?.mode === 'direct';

  return {
    delta,
    forWeek,
    changes: (id: UserId, start: DateKey, end: DateKey) =>
      changes.filter((c) => c.row.userId === id && c.row.workDate >= start && c.row.workDate <= end),
    scope,
    week(start: DateKey): WorkWeek[] {
      requireWeek(start);
      const me = src.actor();
      const end = addDays(start, 6);
      return src.people().flatMap((p) => {
        const access = scope(me, p.id);
        if (!access) return [];
        const sessions = src.sessions(p, start, end);
        return [
          {
            userId: p.id,
            name: p.name,
            team: p.teamName ?? null,
            manager: p.managerId ? src.person(p.managerId).name : null,
            ...access,
            status: src.status(p.id, start),
            days: dateRange(start, end).map((date) => readDay(p, date, sessions)),
          },
        ];
      });
    },
    list(): TimeChange[] {
      const me = src.actor();
      return changes
        .filter((c) => scope(me, c.row.userId))
        .map((c) => ({
          ...c.row,
          ...(c.row.ranges ? { ranges: c.row.ranges.map((s) => ({ ...s })) } : {}),
          canDecide: canDecide(me, c),
        }))
        .reverse();
    },
    issue(input: AdjustmentInput): string {
      const me = src.actor();
      const { userId, workDate, deltaMinutes, key } = input;
      const mode = scope(me, userId)?.mode;
      if (mode !== 'submit' && mode !== 'direct') throw denied();
      const reason = input.reason.trim();
      const old = changes.find((c) => c.author === me.id && c.key === key)?.row;
      if (old) {
        if (
          old.userId === userId &&
          old.workDate === workDate &&
          old.deltaMinutes === deltaMinutes &&
          old.reason === reason &&
          JSON.stringify(old.ranges) === JSON.stringify(input.ranges)
        )
          return old.id;
        throw new ApiError('conflict', 'That request has already been used.');
      }
      if (!isReviewNote(reason) || key.trim().length < 8 || key.length > 128)
        throw new ApiError('invalid', 'Enter a reason (3–500 characters).');
      checkChange(userId, workDate, deltaMinutes);
      if (changes.some((c) => c.row.userId === userId && c.row.workDate === workDate && c.row.status === 'pending')) {
        throw new ApiError('conflict', 'An adjustment is already pending for this day.');
      }
      if (input.ranges) src.checkRanges(userId, workDate, deltaMinutes, input.ranges);
      const direct = mode === 'direct';
      const timestamp = src.now().toISOString();
      const id = src.nextId('adj');
      changes.push({
        author: me.id,
        key,
        row: {
          id,
          userId,
          name: src.person(userId).name,
          workDate,
          deltaMinutes,
          ...(input.ranges ? { ranges: input.ranges.map((s) => ({ ...s })) } : {}),
          reason,
          direct,
          status: direct ? 'approved' : 'pending',
          issuedBy: me.name,
          issuedAt: timestamp,
          decidedBy: direct ? me.name : null,
          decidedAt: direct ? timestamp : null,
          decisionReason: null,
          canDecide: false,
        },
      });
      src.audit(me.id, direct ? 'time.applied' : 'time.proposed', id);
      return id;
    },
    decide(id: string, decision: 'approve' | 'return', reason?: string) {
      const me = src.actor();
      const item = changes.find((c) => c.row.id === id);
      if (!item || !canDecide(me, item)) throw denied();
      if (decision === 'return' && !isReviewNote(reason ?? ''))
        throw new ApiError('invalid', 'Add a reason for returning this change.');
      if (decision === 'approve') {
        if (timeAuthority(item.author, item.row.userId, src.members)?.mode !== 'submit') throw denied();
        checkChange(item.row.userId, item.row.workDate, item.row.deltaMinutes);
        if (item.row.ranges) src.checkRanges(item.row.userId, item.row.workDate, item.row.deltaMinutes, item.row.ranges);
      }
      item.row = {
        ...item.row,
        status: decision === 'approve' ? 'approved' : 'returned',
        decidedBy: me.name,
        decidedAt: src.now().toISOString(),
        decisionReason: reason?.trim() || null,
      };
      src.audit(me.id, 'time.' + item.row.status, id);
    },
  };
}
