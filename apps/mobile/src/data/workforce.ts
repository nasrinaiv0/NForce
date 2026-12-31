import {correctionRanges,type TimeSpan} from './hourLedger';
import { UserId, addDays, isDateKey, isoWeekday, type DateKey } from '@nforce/core';
import { z } from 'zod';

import { ApiError } from './types';

const day = z
  .string()
  .refine(isDateKey)
  .transform((x) => x as DateKey);
const timestamp = z.string().refine((x) => Number.isFinite(Date.parse(x)));
const person = z.string().min(1).transform(UserId);
const duration = z.number().int().nonnegative();
const workDay = z.object({
  date: day,
  firstIn: timestamp.nullable(),
  lastOut: timestamp.nullable(),
  workedMinutes: duration,
  breakMinutes: duration,
  adjustmentMinutes: z.number().int(),
  open: z.boolean(),
});
const week = z.object({
  userId: person,
  name: z.string(),
  team: z.string().nullable(),
  manager: z.string().nullable(),
  depth: z.number().int().min(-1),
  mode: z.enum(['submit', 'direct', 'view']),
  status: z.enum(['draft', 'submitted', 'approved', 'returned', 'locked']),
  days: z.array(workDay).length(7),
});
const adjustment = z.object({
  id: z.string().min(1),
  userId: person,
  name: z.string(),
  workDate: day,
  deltaMinutes: z
    .number()
    .int()
    .min(-1440)
    .max(1440)
    .refine((x) => x !== 0),
  reason: z.string(),
  status: z.enum(['pending', 'approved', 'returned']),
  issuedBy: z.string(),
  issuedAt: timestamp,
  decidedBy: z.string().nullable(),
  decidedAt: timestamp.nullable(),
  decisionReason: z.string().nullable(),
  ranges: correctionRanges.optional(),
  direct: z.boolean(),
  canDecide: z.boolean(),
});

export type WorkDay = z.output<typeof workDay>;
export type WorkWeek = z.output<typeof week>;
export type TimeChange = z.output<typeof adjustment>;
export interface AdjustmentInput {
  readonly userId: UserId;
  readonly workDate: DateKey;
  readonly deltaMinutes: number;
  readonly ranges?: TimeSpan[];
  readonly reason: string;
  /** Stable through retries, scoped to the author within their workspace. */
  readonly key: string;
}

export const hasTeamTab = (role?: string) => !!role && ['supervisor', 'manager', 'operations', 'executive', 'owner'].includes(role);
const report = z.strictObject({
  userId: person,
  name: z.string(),
  title: z.string(),
  manager: z.string().nullable(),
  department: z.string().nullable(),
  team: z.string().nullable(),
  depth: z.number().int().positive(),
  days: z
    .array(
      z.strictObject({
        date: day,
        kind: z.enum(['shift', 'leave', 'rest', 'holiday']),
        start: timestamp.nullable(),
        end: timestamp.nullable(),
      }),
    )
    .length(7),
});
export type TeamReport = z.output<typeof report>;
export function readTeam(value: unknown, start: DateKey) {
  const rows = z.array(report).parse(value);
  if (
    new Set(rows.map((r) => r.userId)).size !== rows.length ||
    rows.some((r) =>
      r.days.some(
        (d, i) =>
          d.date !== addDays(start, i) ||
          (d.kind === 'shift' ? !d.start || !d.end || Date.parse(d.end) <= Date.parse(d.start) : !!d.start || !!d.end),
      ),
    )
  ) {
    throw new ApiError('invalid', 'Invalid team schedule.');
  }
  return rows;
}

export interface WorkforceApi {
  myTeam(start: DateKey): Promise<TeamReport[]>;
  workforceWeek(start: DateKey): Promise<WorkWeek[]>;
  adjustments(): Promise<TimeChange[]>;
  issueAdjustment(input: AdjustmentInput): Promise<string>;
  decideAdjustment(id: string, decision: 'approve' | 'return', reason?: string): Promise<void>;
}

export function requireWeek(start: DateKey) {
  if (!isDateKey(start) || isoWeekday(start) !== 1) throw new ApiError('invalid', 'Select the Monday of the week.');
}

export function readWeek(data: unknown, start: DateKey): WorkWeek[] {
  requireWeek(start);
  const result = z.array(week).safeParse(data);
  if (
    !result.success ||
    new Set(result.data.map((r) => r.userId)).size !== result.data.length ||
    result.data.some(
      (r) => (r.depth <= 0 && r.mode !== 'view') || r.days.some((d, i) => d.date !== addDays(start, i) || effectiveMinutes(d) < 0),
    )
  ) {
    throw new ApiError('invalid', 'Weekly records unavailable.');
  }
  return result.data;
}

export function readAdjustments(data: unknown): TimeChange[] {
  const result = z.array(adjustment).safeParse(data);
  if (!result.success || result.data.some((x) => (x.canDecide && x.status !== 'pending') || (x.direct && x.status !== 'approved'))) {
    throw new ApiError('invalid', 'Adjustment records unavailable.');
  }
  return result.data;
}

export const effectiveMinutes = (d: WorkDay) => d.workedMinutes + d.adjustmentMinutes;
export const weekTotal = (w: WorkWeek) => w.days.reduce((sum, d) => sum + effectiveMinutes(d), 0);
export const weekDelta = (w: WorkWeek) => w.days.reduce((sum, d) => sum + d.adjustmentMinutes, 0);
export const isReviewNote = (s: string) => s.trim().length >= 3 && s.trim().length <= 500;
export const validAdjustment = (d: WorkDay, minutes: number) =>
  !d.open &&
  Number.isInteger(minutes) &&
  minutes !== 0 &&
  Math.abs(minutes) <= 1440 &&
  effectiveMinutes(d) + minutes >= 0 &&
  effectiveMinutes(d) + minutes <= 1440;
