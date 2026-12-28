import { managerChain, type OrgMember } from '../approvals/chain';
import type { UserId } from '../ids';

export interface TimeAuthority {
  readonly depth: number;
  readonly mode: 'view' | 'submit' | 'direct';
}

/**
 * An operational time decision requires both a current role assignment and
 * a reporting relationship. Payroll review is evaluated separately. Pass
 * active members from just one tenant. Ignore department and team labels.
 */
export function timeAuthority(viewer: UserId, employee: UserId, members: ReadonlyMap<UserId, OrgMember>): TimeAuthority | undefined {
  const actor = members.get(viewer);
  if (!actor || !members.has(employee)) return undefined;
  if (viewer === employee) return { depth: 0, mode: 'view' };
  const line = managerChain(employee, members);
  if (!line.ok) return undefined;
  const depth = line.value.indexOf(viewer) + 1;
  if (!depth) return undefined;
  if (actor.roles.includes('manager')) return { depth, mode: 'direct' };
  if (!actor.roles.includes('supervisor')) return undefined;
  const canRoute = line.value.some((id) => members.get(id)?.roles.includes('manager'));
  return { depth, mode: canRoute ? 'submit' : 'view' };
}
