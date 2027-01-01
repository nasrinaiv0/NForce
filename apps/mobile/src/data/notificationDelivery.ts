import { z } from 'zod';
import { ApiError } from './types';

const options = { email: z.boolean(), push: z.boolean(), version: z.int().nonnegative() };
const settings = z.strictObject({
  organizationId: z.string().min(1),
  actor: z.string().min(1),
  ...options,
  canEmail: z.boolean(),
  canPush: z.boolean(),
  admin: z
    .strictObject({
      ...options,
      invitations: z.boolean(),
      emailReady: z.boolean(),
      pushReady: z.boolean(),
      pending: z.int().nonnegative(),
      failed: z.int().nonnegative(),
      accepted: z.int().nonnegative(),
    })
    .nullable(),
});
const change = z.strictObject({ scope: z.enum(['personal', 'organization']), ...options, invitations: z.boolean() });
export type DeliverySettings = z.infer<typeof settings>;
export type DeliveryChange = z.infer<typeof change>;
export type DeliveryViewer = { organizationId: string; actor: string; admin: boolean };
const invalid = (): never => {
  throw new ApiError('forbidden', 'Refresh delivery settings.');
};
export function readDelivery(raw: unknown, v: DeliveryViewer) {
  const value = settings.safeParse(raw);
  if (
    !value.success ||
    value.data.actor !== v.actor ||
    value.data.organizationId !== v.organizationId ||
    !!value.data.admin !== v.admin
  )
    return invalid();
  return value.data;
}
export function deliveryArguments(v: DeliveryViewer, data: DeliverySettings, request: DeliveryChange) {
  const { admin, ...own } = readDelivery(data, v);
  const parsed = change.safeParse(request);
  if (!parsed.success) return invalid();
  const { scope, version, email, push, invitations } = parsed.data;
  if (scope === 'organization') {
    if (
      !admin ||
      version !== admin.version ||
      (email && !admin.email && !admin.emailReady) ||
      (push && !admin.push && !admin.pushReady) ||
      (invitations && !admin.invitations && !admin.emailReady)
    )
      return invalid();
  } else if (
    invitations ||
    version !== own.version ||
    (email && !own.email && !own.canEmail) ||
    (push && !own.push && !own.canPush)
  )
    return invalid();
  return {
    p_actor: v.actor,
    p_organization_id: v.organizationId,
    p_scope: scope,
    p_version: version,
    p_email: email,
    p_push: push,
    p_invitations: invitations,
  };
}
export function confirmedDelivery(raw: unknown, v: DeliveryViewer, request: DeliveryChange) {
  const next = readDelivery(raw, v);
  const target = request.scope === 'organization' ? next.admin : next;
  if (
    !target ||
    target.version !== request.version + 1 ||
    target.email !== request.email ||
    target.push !== request.push ||
    (request.scope === 'organization' && next.admin?.invitations !== request.invitations)
  )
    return invalid();
  return next;
}

/** Separate ephemeral preferences for the fictional company. Never creates jobs. */
export function sampleDelivery() {
  const off = { version: 0, email: false, push: false };
  const orgs = new Map<string, typeof off & { invitations: boolean }>(),
    people = new Map<string, typeof off>();
  const id = ({ organizationId, actor }: DeliveryViewer) => JSON.stringify([organizationId, actor]);
  function read(v: DeliveryViewer) {
    const policy = orgs.get(v.organizationId) ?? { ...off, invitations: false };
    return readDelivery(
      {
        organizationId: v.organizationId,
        actor: v.actor,
        ...(people.get(id(v)) ?? off),
        canPush: policy.push,
        canEmail: policy.email,
        admin: v.admin ? { ...policy, emailReady: true, pushReady: true, failed: 0, pending: 0, accepted: 0 } : null,
      },
      v,
    );
  }
  function save(v: DeliveryViewer, request: DeliveryChange) {
    deliveryArguments(v, read(v), request);
    const { scope, version, email, push, invitations } = request;
    if (scope === 'personal') people.set(id(v), { version: version + 1, email, push });
    else orgs.set(v.organizationId, { version: version + 1, email, push, invitations });
    return confirmedDelivery(read(v), v, request);
  }
  return { read, save };
}
