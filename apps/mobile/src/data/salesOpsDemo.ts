import type { DateKey, Deal } from '@nforce/core';
import { ApiError } from './types';
import {
  commissionMinor,
  readSales,
  salesInput,
  type SalesAccount,
  type SalesApi,
  type SalesCredit,
  type SalesPlan,
} from './salesOps';

type Rep = { id: string; name: string; enabled: boolean };
type Deps = {
  organization: string;
  actor: () => { id: string; enabled: boolean; owner: boolean; manage: boolean };
  reps: () => Rep[];
  deals: readonly Deal[];
  today: () => DateKey;
  next: (kind: string) => string;
  audit: (action: string, subject: string) => void;
};
const deny = (): never => {
  throw new ApiError('forbidden', 'This sales record is unavailable.');
};
const stale = (): never => {
  throw new ApiError('conflict', 'The record changed. Reopen it before saving.');
};
const norm = (name: string) => name.trim().toLowerCase();
export function demoSales(d: Deps) {
  const plans = new Map<string, SalesPlan>(),
    accounts = new Map<string, SalesAccount>(),
    scope = new Map<string, { limited: boolean; version: number }>();
  const credits = new Map<string, SalesCredit & { account: string }>();
  const keys = new Map<string, { payload: string; result: string }>();
  const addAccount = (name: string) => {
    const key = norm(name);
    if (!accounts.has(key)) accounts.set(key, { id: 'account_' + (accounts.size + 1), name, version: 0, planId: null });
    return accounts.get(key)!;
  };
  for (const deal of d.deals) addAccount(deal.account);
  const current = (member: string) => scope.get(member) ?? { limited: false, version: 0 };
  const limited = () => !d.actor().owner && current(d.actor().id).limited;
  const assigned = (name: string) => plans.get(accounts.get(norm(name))?.planId ?? '')?.userId === d.actor().id;
  const visible = (name: string) => !limited() || assigned(name);
  const capture = (deal: Deal) => {
    const a = addAccount(deal.account),
      p = plans.get(a.planId ?? '');
    if (deal.stage !== 'won' || deal.currency !== 'PHP' || credits.has(deal.id) || !p?.userId) return;
    const rep = d.reps().find((r) => r.id === p.userId);
    const date = d.today();
    if (!rep?.enabled || date < p.from || date > p.to) return;
    credits.set(deal.id, {
      id: deal.id,
      account: deal.account,
      dealName: deal.name,
      planName: p.name,
      planId: p.id,
      planVersion: p.version,
      baseMinor: deal.amountMinor,
      creditMinor: commissionMinor(deal.amountMinor, p.rateBps),
      rateBps: p.rateBps,
      userId: p.userId,
      rep: rep.name,
      date,
      reversed: false,
      reason: null,
    });
  };
  const api: SalesApi = {
    async salesWorkspace() {
      const actor = d.actor();
      if (!actor.enabled) return deny();
      const manage = actor.manage;
      return readSales(
        {
          organizationId: d.organization,
          userId: actor.id,
          manage,
          limited: limited(),
          members: manage ? d.reps().map((p) => ({ ...p, ...current(p.id) })) : [],
          accounts: [...accounts.values()].filter((a) => manage || assigned(a.name)).sort((a, b) => a.name.localeCompare(b.name)),
          plans: [...plans.values()].filter((p) => manage || p.userId === actor.id).sort((a, b) => a.name.localeCompare(b.name)),
          credits: [...credits.values()]
            .reverse()
            .filter((c) => manage || c.userId === actor.id)
            .map(({ account, ...c }) => ({
              ...c,
              dealName: visible(account) ? c.dealName : null,
              reason: manage ? c.reason : null,
            })),
        },
        d.organization,
        actor.id,
      );
    },
    async salesChange(input, receipt) {
      const actor = d.actor();
      if (!actor.enabled || !actor.manage) return deny();
      const cmd = salesInput(input, receipt),
        key = actor.id + '|' + receipt,
        payload = JSON.stringify(cmd);
      const prior = keys.get(key);
      if (prior) return prior.payload === payload ? prior.result : stale();
      let result: string;
      if (cmd.action === 'plan') {
        const p = cmd.id ? plans.get(cmd.id) : null;
        if ((cmd.id && !p) || (cmd.userId && !d.reps().some((r) => r.id === cmd.userId))) return deny();
        if (cmd.version !== (p?.version ?? 0)) return stale();
        if ([...plans.values()].some((other) => other.id !== cmd.id && norm(other.name) === norm(cmd.name)))
          throw new ApiError('invalid', 'Choose another territory name.');
        result = p?.id ?? d.next('territory');
        plans.set(result, {
          id: result,
          version: cmd.version + 1,
          name: cmd.name,
          userId: cmd.userId,
          from: cmd.from,
          to: cmd.to,
          quotaMinor: cmd.quotaMinor,
          rateBps: cmd.rateBps,
        });
        if (cmd.userId && !current(cmd.userId).limited)
          scope.set(cmd.userId, { limited: true, version: current(cmd.userId).version + 1 });
      } else if (cmd.action === 'scope') {
        if (!d.reps().some((p) => p.id === cmd.id)) return deny();
        if (current(cmd.id).version !== cmd.version) return stale();
        if (!cmd.limited && [...plans.values()].some((p) => p.userId === cmd.id))
          throw new ApiError('invalid', 'Unassign this representative first.');
        scope.set(cmd.id, { version: cmd.version + 1, limited: cmd.limited });
        result = cmd.id;
      } else if (cmd.action === 'account') {
        const a = [...accounts.values()].find((a) => a.id === cmd.id);
        if (!a) return deny();
        if (a.version !== cmd.version || (cmd.planId && plans.get(cmd.planId)?.version !== cmd.planVersion)) return stale();
        a.planId = cmd.planId;
        a.version++;
        result = a.id;
      } else {
        const c = credits.get(cmd.id);
        if (!c) return deny();
        if (c.reversed) return stale();
        c.reason = cmd.reason;
        c.reversed = true;
        result = c.id;
      }
      keys.set(key, { result, payload });
      d.audit('sales.' + cmd.action, result);
      return result;
    },
  };
  return {
    api,
    visible,
    capture,
    offboard: (userId: string) => {
      for (const p of plans.values())
        if (p.userId === userId) {
          p.userId = null;
          p.version++;
        }
    },
  };
}
