import {
  addDays,
  dateRange,
  isoWeekday,
  localDateKey,
  UserId,
  type AttendanceEvent,
  type DateKey,
  type WorkSession,
} from '@nforce/core';
import {
  checkPeriod,
  defaultHoursRule,
  effectiveSpans,
  hoursConfig,
  validActivityChange,
  workThresholds,
  isPaid,
  readLedger,
  readTags,
  subtractSpans,
  validateCorrection,
  type Activity,
  type HourDay,
  type HoursApi,
  type HoursConfig,
  type HoursRule,
  type ShiftPlan,
  type TagHistory,
  type TimeSpan,
} from './hourLedger';
import type { DirectoryPerson as Person } from './mockApi';
import type { TimeChange } from './workforce';
import { ApiError } from './types';

type Context = {
  org: string;
  zone: string;
  actor: () => Person;
  now: () => Date;
  access: (employee: UserId) => 'view' | 'submit' | 'direct' | undefined;
  employee: (id: UserId) => Person;
  canSeeAudit: (uid: UserId, start: DateKey, end: DateKey, revision: number) => Promise<boolean>;
  allow: (permission: 'clock' | 'view' | 'admin') => void;
  audit: (action: string, detail: string) => void;
  locked: (id: UserId, date: DateKey) => boolean;
  plan: (employee: Person, d: DateKey, r: HoursRule) => ShiftPlan | null;
  overtime: (employee: Person, d: DateKey) => number;
  changes: (id: UserId, d: DateKey) => TimeChange[];
  sessions: (p: Person, from: DateKey, to: DateKey) => readonly WorkSession[];
  events: (id: UserId) => readonly AttendanceEvent[];
  startUnpaid: (key: string, at: string) => void;
};
type Marker = { label?: string; clockIn: string; tag: Activity; key: string; paid: boolean; at: string };
const denied = () => new ApiError('forbidden', 'Time data unavailable.');
const conflict = () => new ApiError('conflict', 'The clock or activity changed. Refresh and try again.');
const monday = (d: DateKey) => addDays(d, 1 - isoWeekday(d));
const overlaps = (a: TimeSpan, b: TimeSpan) => Date.parse(a.start) < Date.parse(b.end) && Date.parse(b.start) < Date.parse(a.end);
export function createDemoHours(src: Context) {
  const marks = new Map<UserId, Marker[]>();
  const versions: HoursConfig[] = [{ version: 0, rule: defaultHoursRule(), effective: null }];
  const planHistory = new Map<string, Pick<HourDay, 'schedule' | 'rule' | 'nextCalendar'>>();
  const today = () => localDateKey(src.now(), src.zone);
  const latest = () => versions[versions.length - 1]!;
  const ruleFor = (d: DateKey) => [...versions].reverse().find((v) => !v.effective || v.effective <= d)!.rule;
  const lastSession = (p: Person) => src.sessions(p, addDays(today(), -90), today()).at(-1);
  function history(id: UserId, s: WorkSession): TagHistory['items'] {
    const list = (marks.get(id) ?? []).filter((m) => m.clockIn === s.clockIn);
    const result: TagHistory['items'] = [{ at: s.clockIn, tag: 'work', paid: true }];
    for (const m of list) result.push({ at: m.at, tag: m.tag, paid: m.paid, ...(m.label ? { label: m.label } : {}) });
    for (const b of s.breaks) {
      if (!list.some((m) => !m.paid && m.at === b.start)) {
        const seed = src
          .events(id)
          .some((e) => e.type === 'break_start' && e.occurredAt === b.start && e.idempotencyKey.startsWith('seed_'));
        result.push({ at: b.start, tag: seed ? 'lunch' : 'break', paid: false });
      }
      if (b.end && b.end !== s.clockOut) result.push({ at: b.end, tag: 'work', paid: true });
    }
    return result.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  }
  function tagHistory() {
    src.allow('view');
    const p = src.actor(),
      s = lastSession(p);
    const items = s && (!s.clockOut || s.workDate === today()) ? history(p.id, s) : [];
    const date = s && !s.clockOut ? s.workDate : today();
    const duty = src.plan(p, date, ruleFor(date));
    const minutes =
      duty?.start && duty.end
        ? Math.max(0, Math.floor((Date.parse(duty.end) - Date.parse(duty.start)) / 60000) - duty.unpaid)
        : 0;
    return readTags(
      {
        schedule: { date, minutes },
        version: latest().version,
        userId: p.id,
        organizationId: src.org,
        rule: latest().rule,
        active: s?.clockOut ? null : (items.at(-1)?.tag ?? null),
        since: s?.clockOut ? null : (items.at(-1)?.at ?? null),
        items,
      },
      src.org,
      p.id,
    );
  }
  function followingDay(p: Person, date: DateKey) {
    const next = addDays(date, 1),
      plan = src.plan(p, next, ruleFor(next));
    return plan ? { nextCalendar: { rest: plan.rest, holiday: plan.holiday } } : {};
  }
  function day(p: Person, date: DateKey, sessions: readonly WorkSession[]): HourDay {
    const frozen = planHistory.get(p.id + '|' + date);
    const rule = frozen?.rule ?? ruleFor(date);
    const schedule = frozen ? frozen.schedule : src.plan(p, date, rule);
    const locked = src.locked(p.id, date);
    const entries = src.changes(p.id, date);
    const work: TimeSpan[] = [],
      tags: HourDay['tags'] = [];
    let open = false;
    for (const s of sessions) {
      if (s.workDate !== date) continue;
      if (!s.clockOut) open = true;
      // A stale missed punch must never generate days of phantom worked time.
      const end = new Date(
        Math.min(Date.parse(s.clockIn) + 86400000, s.clockOut ? Date.parse(s.clockOut) : src.now().getTime()),
      ).toISOString();
      if (Date.parse(end) <= Date.parse(s.clockIn)) continue;
      const pauses = s.breaks
        .map((b) => ({ start: b.start, end: b.end ?? end }))
        .filter((b) => Date.parse(b.end) > Date.parse(b.start));
      work.push(...subtractSpans([{ start: s.clockIn, end }], pauses));
      const items = history(p.id, s);
      for (const [i, m] of items.entries()) {
        const until = new Date(Math.min(Date.parse(items[i + 1]?.at ?? end), Date.parse(end))).toISOString();
        if (m.tag !== 'work' && Date.parse(m.at) < Date.parse(until))
          tags.push({ start: m.at, end: until, tag: m.tag, paid: m.paid, ...(m.label ? { label: m.label } : {}) });
      }
    }
    const adjustments = entries
      .filter((r) => r.status === 'approved')
      .map((r) => ({ minutes: r.deltaMinutes, ranges: r.ranges ?? [] }));
    const calendar = frozen ? { nextCalendar: frozen.nextCalendar } : followingDay(p, date);
    const source: HourDay = {
      date,
      rule,
      schedule,
      ...calendar,
      work,
      tags,
      open,
      locked,
      pending: entries.some((c) => c.status === 'pending'),
      approvedOT: Math.min(1440, src.overtime(p, date)),
      adjustments,
    };
    if (!locked) return source;
    return {
      ...source,
      work: effectiveSpans(source),
      lockedAdjustment: adjustments.reduce((n, c) => n + c.minutes, 0),
      adjustments: [],
    };
  }
  const api: HoursApi = {
    async hoursSettings() {
      src.allow('admin');
      return hoursConfig.parse(latest());
    },
    async saveHoursSettings(version, rule) {
      src.allow('admin');
      if (latest().version !== version) throw new ApiError('conflict', 'Refresh organization settings first.');
      const conf = hoursConfig.safeParse({ version: version + 1, rule, effective: addDays(today(), 1) });
      if (!conf.success || !validActivityChange(latest().rule, conf.data.rule))
        throw new ApiError('invalid', 'Check activity rules and time thresholds.');
      versions.push(conf.data);
      src.audit('time.policy_updated', String(version + 1));
      return hoursConfig.parse(conf.data);
    },
    async saveWorkThresholds(version, thresholds) {
      src.allow('admin');
      if (latest().version !== version) throw new ApiError('conflict', 'Refresh organization settings first.');
      const parsed = workThresholds.safeParse(thresholds);
      if (!parsed.success) throw new ApiError('invalid', 'Check time thresholds.');
      const conf = hoursConfig.parse({
        version: version + 1,
        rule: { ...latest().rule, ...parsed.data },
        effective: addDays(today(), 1),
      });
      versions.push(conf);
      src.audit('time.thresholds_updated', String(version + 1));
      return hoursConfig.parse(conf);
    },
    async clockActivities() {
      return tagHistory();
    },
    async tagActivity(tag, key, clockInId, policyVersion) {
      src.allow('clock');
      const p = src.actor(),
        at = src.now().toISOString(),
        s = lastSession(p);
      const items = marks.get(p.id) ?? [];
      const same = items.find((t) => t.key === key);
      if (same) {
        if (
          same.tag !== tag ||
          (clockInId &&
            !src.events(p.id).some((e) => e.type === 'clock_in' && e.id === clockInId && e.occurredAt === same.clockIn))
        )
          throw conflict();
        return;
      }
      if (policyVersion !== undefined && policyVersion !== latest().version)
        throw new ApiError('policy_changed', 'Clock activities changed. Review your activity and select it again.');
      if (key.trim().length < 8 || key.length > 128 || src.events(p.id).some((e) => e.idempotencyKey === key)) throw conflict();
      if (
        !s ||
        s.clockOut ||
        (clockInId && !src.events(p.id).some((e) => e.type === 'clock_in' && e.id === clockInId && e.occurredAt === s.clockIn)) ||
        s.breaks.some((b) => !b.end) ||
        src.locked(p.id, s.workDate) ||
        !latest().rule.enabled.includes(tag) ||
        Date.parse(at) - Date.parse(s.clockIn) > 86400000
      )
        throw conflict();
      const prev = history(p.id, s).at(-1);
      if (prev && (prev.tag === tag || Date.parse(at) < Date.parse(prev.at))) throw conflict();
      const paid = isPaid(tag, latest().rule);
      if (!paid) src.startUnpaid(key, at);
      items.push({ clockIn: s.clockIn, tag, at, paid, key, label: latest().rule.labels?.[tag] });
      marks.set(p.id, items);
      src.audit('attendance.tag', tag);
    },
    async workingHours(q) {
      checkPeriod(q);
      const viewer = src.actor().id,
        uid = UserId(q.userId),
        mode = src.access(uid);
      if (!mode) throw denied();
      if (q.revision && !(await src.canSeeAudit(uid, q.from, q.to, q.revision))) throw denied();
      if (viewer !== src.actor().id || src.access(uid) !== mode) throw denied();
      const employee = src.employee(uid);
      const sessions = src.sessions(employee, q.from, q.to);
      return readLedger(
        {
          organizationId: src.org,
          viewerId: viewer,
          userId: uid,
          zone: src.zone,
          mode: q.revision ? 'view' : mode,
          at: src.now().toISOString(),
          from: q.from,
          to: q.to,
          revision: q.revision ?? null,
          days: dateRange(q.from, q.to).map((d) => day(employee, d, sessions)),
        },
        q,
        src.org,
        viewer,
      );
    },
  };
  return {
    api,
    ruleFor,
    labels: () => ({ ...latest().rule.labels }),
    paidLunchOn: (date: DateKey) => isPaid('lunch', ruleFor(date)),
    checkKey(id: UserId, key: string) {
      if (marks.get(id)?.some((m) => m.key === key)) throw conflict();
    },
    checkRanges(uid: UserId, d: DateKey, delta: number, ranges: TimeSpan[]) {
      const p = src.employee(uid);
      const sessions = src.sessions(p, addDays(d, -1), addDays(d, 1));
      const row = day(p, d, sessions);
      if (row.adjustments.some((c) => !c.ranges.length))
        throw new ApiError('invalid', 'An earlier correction needs payroll review.');
      validateCorrection({ ...row, pending: false }, ranges, delta, src.zone, src.now());
      if (delta > 0) {
        for (const offset of [-1, 1]) {
          const adjacent = day(p, addDays(d, offset), sessions);
          if (effectiveSpans(adjacent).some((a) => ranges.some((b) => overlaps(a, b)))) throw conflict();
        }
      }
    },
    freeze(p: Person, start: DateKey) {
      for (const date of dateRange(monday(start), addDays(monday(start), 6))) {
        const rule = ruleFor(date),
          schedule = src.plan(p, date, rule);
        const key = p.id + '|' + date;
        if (!planHistory.has(key))
          planHistory.set(key, {
            rule,
            ...followingDay(p, date),
            schedule: schedule ? { ...schedule, source: 'snapshot' } : null,
          });
      }
    },
  };
}
