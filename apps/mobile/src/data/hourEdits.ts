import { addDays } from '@nforce/core';
import { bounds } from './rosterPlanner';
import {
  computeHourDay,
  effectiveSpans,
  shiftMinutes,
  spanMinutes,
  suggestedGaps,
  validateCorrection,
  type HourDay,
  type TimeSpan,
} from './hourLedger';

export type EditMode = 'end' | 'add' | 'remove' | 'gaps';
export type EditDraft = { mode: EditMode; minutes: string; negative: boolean; from: string; to: string; tomorrow: boolean };

export function previewEdit(day: HourDay, draft: EditDraft, zone: string, at: string) {
  try {
    if (day.adjustments.some((c) => !c.ranges.length)) return;
    const { mode, negative, from, to, tomorrow } = draft;
    let ranges: TimeSpan[];
    if (mode === 'end') {
      const minutes = Number(draft.minutes);
      if (!/^\d{1,4}$/.test(draft.minutes) || minutes < 1 || minutes > 1440) return;
      const end = effectiveSpans(day).at(-1)?.end;
      if (!end) return;
      const other = shiftMinutes(end, minutes * (negative ? -1 : 1));
      ranges = negative ? [{ start: other, end }] : [{ start: end, end: other }];
    } else if (mode === 'gaps') ranges = suggestedGaps(day, at);
    else {
      if (from === to || (tomorrow && from > to)) return;
      const date = tomorrow ? addDays(day.date, 1) : day.date;
      if (![from, to].every((t) => /^([01]\d|2[0-3]):[0-5]\d$/.test(t))) return;
      const { start, end } = bounds(date, { start: from, end: to }, zone);
      ranges = [{ start, end }];
    }
    const delta = Math.round(spanMinutes(ranges)) * (mode === 'remove' || (mode === 'end' && negative) ? -1 : 1);
    validateCorrection(day, ranges, delta, zone, new Date(at));
    const row = computeHourDay({ ...day, adjustments: [...day.adjustments, { minutes: delta, ranges }] }, zone, at);
    return { row, ranges, delta };
  } catch {
    return;
  }
}
