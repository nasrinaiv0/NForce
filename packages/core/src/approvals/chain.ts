import type { RoleTemplate } from '../access/permissions';
import type { UserId } from '../ids';
import { err, ok, type DomainError, type Result } from '../result';

/**
 * Hierarchical approval routing.
 *
 * Every request (leave, day off, overtime, timesheet, correction) follows the
 * requester's reporting line:
 *
 *   1. Supervisor review — the nearest supervisor above the requester endorses
 *      or returns it (skipped when the requester has no supervisor below their
 *      manager, e.g. a supervisor's own request).
 *   2. Manager approval — the nearest manager-tier approver gives the FINAL
 *      decision. Managers approve every request in their line and may decide
 *      at any time, which skips any outstanding supervisor review.
 *
 * Nobody can decide their own request. A manager's own request goes to the
 * next manager-tier person above them (e.g. an executive). When nobody above
 * the requester can give final approval (the top of the organization, or a
 * person with no manager), the request goes to another organization owner.
 *
 * When the organization changes (someone is offboarded, moves, or changes
 * role), pending requests are re-routed with `rerouteApproval` so they never
 * wait on someone who can no longer decide them. Decisions already made stay.
 *
 * Organization owners (holders of `org.manage`) may decide ANY request at any
 * stage as an override; the caller must verify that permission and pass
 * `override: true`. Self-approval remains impossible.
 */

/** Applies only to ordinary requests. Workforce time corrections have their own authority. */
export type ApprovalRoute = 'standard' | 'sequential' | 'manager';
export type ApproverLevel = 'supervisor' | 'manager';
export type StepStatus = 'waiting' | 'pending' | 'approved' | 'returned' | 'skipped';
export type ApprovalStatus = 'pending' | 'approved' | 'returned' | 'cancelled';

export interface OrgMember {
  readonly id: UserId;
  readonly managerId?: UserId;
  readonly roles: readonly RoleTemplate[];
}

export interface ApprovalStep {
  readonly level: ApproverLevel;
  readonly approverId: UserId;
  readonly status: StepStatus;
  readonly decidedBy?: UserId;
  readonly decidedAt?: string;
  readonly reason?: string;
}

export interface ApprovalState {
  readonly routing?: ApprovalRoute;
  readonly requesterId: UserId;
  readonly status: ApprovalStatus;
  readonly steps: readonly ApprovalStep[];
}

export type ApprovalErrorCode =
  | 'unknown_requester'
  | 'reporting_cycle'
  | 'no_approver'
  | 'closed'
  | 'self_approval'
  | 'not_approver'
  | 'reason_required';
export type ApprovalError = DomainError<ApprovalErrorCode>;

const SUPERVISOR_TIER: readonly RoleTemplate[] = ['supervisor'];
const MANAGER_TIER: readonly RoleTemplate[] = ['manager', 'executive', 'owner'];
const inTier = (m: OrgMember, tier: readonly RoleTemplate[]) => m.roles.some((r) => tier.includes(r));

/** The requester's managers, nearest first. Fails on unknown people or cycles. */
export function managerChain(
  personId: UserId,
  directory: ReadonlyMap<UserId, OrgMember>,
): Result<UserId[], ApprovalError> {
  const self = directory.get(personId);
  if (self === undefined) return err({ code: 'unknown_requester', message: 'Requester is not in the directory.' });
  const chain: UserId[] = [];
  const seen = new Set<UserId>([personId]);
  let next = self.managerId;
  while (next !== undefined) {
    if (seen.has(next)) return err({ code: 'reporting_cycle', message: 'The reporting line contains a cycle.' });
    seen.add(next);
    chain.push(next);
    next = directory.get(next)?.managerId;
  }
  return ok(chain);
}

/** Build the approval steps for a new request. */
export function buildApprovalChain(
  requesterId: UserId,
  directory: ReadonlyMap<UserId, OrgMember>,
  routing: ApprovalRoute = 'standard',
): Result<ApprovalState, ApprovalError> {
  const chain = managerChain(requesterId, directory);
  if (!chain.ok) return chain;

  let supervisor: UserId | undefined;
  let manager: UserId | undefined;
  for (const id of chain.value) {
    const m = directory.get(id);
    if (m === undefined) continue;
    if (inTier(m, MANAGER_TIER)) {
      manager = id;
      break;
    }
    if (supervisor === undefined && inTier(m, SUPERVISOR_TIER)) supervisor = id;
  }
  // Nobody above can finalize: route to another organization owner.
  manager ??= [...directory.values()]
    .filter((m) => m.id !== requesterId && m.roles.includes('owner'))
    .map((m) => m.id)
    .sort()[0];
  if (manager === undefined) {
    return err({
      code: 'no_approver',
      message: 'Nobody can approve your requests yet: there is no one above you. Set a manager, or add a second organization owner.',
    });
  }

  if (routing === 'manager') supervisor = undefined;
  const steps: ApprovalStep[] = [
    ...(supervisor !== undefined ? [{ level: 'supervisor' as const, approverId: supervisor, status: 'pending' as const }] : []),
    { level: 'manager', approverId: manager, status: supervisor !== undefined ? 'waiting' : 'pending' },
  ];
  return ok({ requesterId, status: 'pending', steps, ...(routing === 'standard' ? {} : { routing }) });
}

/** People who may act on the request right now (current step + final manager). */
export function currentApprovers(state: ApprovalState): UserId[] {
  if (state.status !== 'pending') return [];
  const current = state.steps.find((s) => s.status === 'pending');
  const final = state.routing === 'sequential' ? undefined : state.steps.at(-1);
  return [...new Set([current?.approverId, final?.approverId].filter((x): x is UserId => x !== undefined))];
}

export interface DecideOptions {
  readonly now?: Date;
  readonly reason?: string;
  /** Owner override (caller has verified `org.manage`). Decides as final approver. */
  readonly override?: boolean;
}

/**
 * Apply a decision. The current step's approver decides that step; the final
 * (manager) approver may decide at any time, skipping outstanding steps.
 */
export function decideApproval(
  state: ApprovalState,
  actorId: UserId,
  decision: 'approve' | 'return',
  options: DecideOptions = {},
): Result<ApprovalState, ApprovalError> {
  if (state.status !== 'pending') return err({ code: 'closed', message: 'This request has already been decided.' });
  if (actorId === state.requesterId) return err({ code: 'self_approval', message: 'You cannot decide your own request.' });

  const reason = options.reason?.trim();
  if (decision === 'return' && (reason === undefined || reason.length === 0)) {
    return err({ code: 'reason_required', message: 'Add a reason so the requester knows what to fix.' });
  }

  const currentIndex = state.steps.findIndex((s) => s.status === 'pending');
  const finalIndex = state.steps.length - 1;
  const current = state.steps[currentIndex];
  const final = state.steps[finalIndex];
  if (current === undefined || final === undefined) return err({ code: 'closed', message: 'Nothing left to decide.' });

  let actingIndex: number;
  if (current.approverId === actorId) actingIndex = currentIndex;
  else if (state.routing !== 'sequential' && (final.approverId === actorId || options.override === true)) actingIndex = finalIndex;
  else return err({ code: 'not_approver', message: 'You are not an approver for this request.' });

  const at = (options.now ?? new Date()).toISOString();
  const stamp = { decidedBy: actorId, decidedAt: at, ...(reason !== undefined && reason.length > 0 ? { reason } : {}) };

  const steps = state.steps.map((s, i): ApprovalStep => {
    if (i === actingIndex) return { ...s, status: decision === 'approve' ? 'approved' : 'returned', ...stamp };
    if (i < actingIndex && (s.status === 'pending' || s.status === 'waiting')) return { ...s, status: 'skipped' };
    if (i === actingIndex + 1 && decision === 'approve' && s.status === 'waiting') return { ...s, status: 'pending' };
    return s;
  });

  const status: ApprovalStatus =
    decision === 'return' ? 'returned' : actingIndex === finalIndex ? 'approved' : 'pending';
  return ok({ ...state, status, steps });
}

/**
 * Re-route a pending request after the organization changed. Decided steps
 * are kept as history; undecided steps are rebuilt from the current
 * reporting line. A completed supervisor review is not asked for again.
 * Returns the same object when nothing needs to change.
 */
export function rerouteApproval(
  state: ApprovalState,
  directory: ReadonlyMap<UserId, OrgMember>,
): Result<ApprovalState, ApprovalError> {
  if (state.status !== 'pending') return ok(state);
  const fresh = buildApprovalChain(state.requesterId, directory, state.routing);
  if (!fresh.ok) return fresh;
  const decided = state.steps.filter((s) => s.status === 'approved' || s.status === 'skipped');
  const reviewed = decided.some((s) => s.level === 'supervisor');
  const remaining = (reviewed ? fresh.value.steps.filter((s) => s.level === 'manager') : fresh.value.steps).map(
    (s, i): ApprovalStep => ({ level: s.level, approverId: s.approverId, status: i === 0 ? 'pending' : 'waiting' }),
  );
  const undecided = state.steps.filter((s) => s.status === 'pending' || s.status === 'waiting');
  const same =
    undecided.length === remaining.length &&
    undecided.every((s, i) => s.approverId === remaining[i]?.approverId && s.level === remaining[i]?.level && s.status === remaining[i]?.status);
  return same ? ok(state) : ok({ ...state, steps: [...decided, ...remaining] });
}

/** Close a pending request without a decision (e.g. the requester left). */
export function cancelApproval(state: ApprovalState): ApprovalState {
  if (state.status !== 'pending') return state;
  return {
    ...state,
    status: 'cancelled',
    steps: state.steps.map((s) => (s.status === 'pending' || s.status === 'waiting' ? { ...s, status: 'skipped' as const } : s)),
  };
}
