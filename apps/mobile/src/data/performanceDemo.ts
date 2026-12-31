import { type DateKey } from '@nforce/core';
import { ApiError } from './types';
import {
  checkReview,
  readPerformance,
  observedValue,
  validReviewPeriod,
  type Performance,
  type ReviewRow,
  type ReviewGoal,
  type ReviewMeasure,
  type ReviewPeriod,
  type ReviewPerson,
  type PerformanceApi,
} from './performance';

type Member = Omit<ReviewPerson, 'authority'> & { authority: ReviewPerson['authority'] | null };
type Dependencies = {
  organization: string;
  current: () => string;
  today: () => DateKey;
  context: () => { manage: boolean; organizationScope: boolean; people: Member[] };
  departments: () => readonly { id: string; name: string }[];
  measure: (userId: string, period: ReviewPeriod) => ReviewMeasure;
  next: (kind: string) => string;
  audit: (action: string, id: string) => void;
};
type DemoReview = Omit<ReviewRow, 'actions'> & { author: string | null };
const deny = (): never => {
  throw new ApiError('forbidden', 'This review is unavailable.');
};
const conflict = (): never => {
  throw new ApiError('conflict', 'The review changed. Refresh and try again.');
};

export function demoPerformance(d: Dependencies): PerformanceApi {
  const receipts = new Map<string, { input: string; result: string }>();
  const goals: ReviewGoal[] = [
    { id: 'g_completion', title: 'Task completion', metric: 'completion', target: 90, departmentId: null, archived: false },
    { id: 'g_tasks', title: 'Completed assignments', metric: 'tasks', target: 10, departmentId: null, archived: false },
  ];
  const cycles: DemoReview[] = [];
  const visible = (member: Member): member is ReviewPerson => !!member.authority;
  const rowFor = (cycle: DemoReview, who: ReviewPerson): ReviewRow => {
    const { author, ...c } = cycle;
    const actions: ReviewRow['actions'] = [];
    if (who.authority === 'self') {
      if (c.stage === 'reflect' || c.stage === 'acknowledge') actions.push(c.stage);
      if (c.stage === 'publish') c.stage = 'feedback';
      if (c.stage !== 'acknowledge' && c.stage !== 'completed') {
        c.feedback = null;
        c.score = null;
      }
      c.returned = null;
    } else if (c.stage === 'feedback') actions.push('feedback');
    else if (c.stage === 'publish' && author !== d.current() && ['manager', 'hr'].includes(who.authority))
      actions.push('publish', 'return');
    return { ...c, actions };
  };
  return {
    async performance(period) {
      if (!validReviewPeriod(period.from, period.to, d.today()))
        throw new ApiError('invalid', 'Choose up to 366 days through today.');
      const { manage, organizationScope, people: all } = d.context();
      const people = all.filter(visible);
      const rows = cycles
        .flatMap((c) => {
          const who = people.find((p) => p.id === c.userId);
          if (!who || (c.stage === 'completed' && (c.to < period.from || c.to > period.to))) return [];
          return [rowFor(c, who)];
        })
        .sort((a, b) => b.to.localeCompare(a.to));
      const totals = new Map<string | null, Performance['summary'][number]>();
      for (const p of all) {
        if (!organizationScope && (!p.authority || p.authority === 'self')) continue;
        const m = d.measure(p.id, period);
        const t = totals.get(p.departmentId) ?? {
          department: p.department,
          departmentId: p.departmentId,
          headcount: 0,
          due: 0,
          finished: 0,
          approvedMinutes: 0,
        };
        t.headcount++;
        t.due += m.due;
        t.finished += m.finished;
        t.approvedMinutes += m.approvedMinutes;
        totals.set(p.departmentId, t);
      }
      return readPerformance(
        {
          organizationId: d.organization,
          userId: d.current(),
          ...period,
          manage,
          scope: organizationScope ? 'organization' : people.length > 1 ? 'reports' : 'personal',
          departments: manage ? d.departments() : [],
          goals: goals.filter(
            (g) =>
              rows.some((r) => r.goalId === g.id) ||
              (!g.archived && (manage || !g.departmentId || people.some((p) => p.departmentId === g.departmentId))),
          ),
          people,
          rows,
          summary: [...totals.values()].sort((a, b) => a.department.localeCompare(b.department)),
        },
        d.organization,
        d.current(),
        period,
      );
    },
    async reviewChange(input, receipt) {
      const c = checkReview(input, receipt, d.today());
      const key = d.current() + '|' + receipt;
      const fingerprint = JSON.stringify(c);
      const previous = receipts.get(key);
      if (previous) return previous.input === fingerprint ? previous.result : conflict();
      const { manage, people: members } = d.context(),
        people = members.filter(visible);
      let result: string;
      if (c.action === 'goal') {
        if (!manage || (c.departmentId && !d.departments().some((p) => p.id === c.departmentId))) return deny();
        result = d.next('goal');
        goals.push({
          id: result,
          title: c.title,
          departmentId: c.departmentId,
          metric: c.metric,
          target: c.target,
          archived: false,
        });
      } else if (c.action === 'archive') {
        const g = goals.find((g) => g.id === c.id);
        if (!manage || !g || g.archived) return deny();
        g.archived = true;
        result = g.id;
      } else if (c.action === 'start') {
        const who = people.find((p) => p.id === c.userId);
        const g = goals.find((g) => g.id === c.goalId && !g.archived);
        if (!who || who.authority === 'self' || !g || (g.departmentId && g.departmentId !== who.departmentId)) return deny();
        if (cycles.some((r) => r.userId === c.userId && r.goalId === g.id && r.from === c.from && r.to === c.to))
          throw new ApiError('conflict', 'This employee already has a review for that goal and period.');
        const observed = observedValue(d.measure(c.userId, { from: c.from, to: c.to }), g.metric);
        result = d.next('review');
        cycles.unshift({
          id: result,
          goalId: c.goalId,
          userId: c.userId,
          from: c.from,
          to: c.to,
          observed,
          stage: 'reflect',
          version: 0,
          author: null,
          feedback: null,
          reflection: null,
          returned: null,
          score: null,
        });
      } else {
        const r = cycles.find((r) => r.id === c.id);
        const who = people.find((p) => p.id === r?.userId);
        if (!r || !who || !rowFor(r, who).actions.includes(c.action)) return deny();
        if (c.version !== r.version) return conflict();
        if (c.action === 'reflect') {
          r.reflection = c.note;
          r.stage = 'feedback';
        }
        if (c.action === 'feedback') {
          r.feedback = c.note;
          r.score = c.score;
          r.stage = 'publish';
          r.author = d.current();
          r.returned = null;
        }
        if (c.action === 'return') {
          r.returned = c.note;
          r.stage = 'feedback';
        }
        if (c.action === 'publish') r.stage = 'acknowledge';
        if (c.action === 'acknowledge') r.stage = 'completed';
        r.version++;
        result = r.id;
      }
      receipts.set(key, { input: fingerprint, result });
      d.audit('performance.' + c.action, result);
      return result;
    },
  };
}
