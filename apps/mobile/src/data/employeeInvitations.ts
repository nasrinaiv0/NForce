import { ROLE_TEMPLATES } from '@nforce/core';
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';

import { toApiError } from './liveDataset';
import { employeeChanges, validEmail } from './personnel';
import { ApiError, type EmployeeInput } from './types';

const details = {
  role: z.enum(ROLE_TEMPLATES),
  title: z.string().min(2).max(120),
  expiresAt: z.iso.datetime({ offset: true }),
};
const pending = z.strictObject({ ...details, id: z.guid(), email: z.string().refine(validEmail),
  delivery:z.enum(['in_app','queued','accepted','failed']).optional() });
const incoming = z.strictObject({ ...details, token: z.guid(), organizationName: z.string().min(1).max(200) });
export type PendingInvitation = z.infer<typeof pending>;
export type IncomingInvitation = z.infer<typeof incoming>;

/** Incoming offers can be read before the account belongs to any workspace. */
export function employeeInvitations(client: SupabaseClient) {
  const rpc = async (fn: string, args: Record<string, unknown> = {}): Promise<unknown> => {
    const { data, error } = await client.rpc(fn, args);
    if (error !== null) throw toApiError(error);
    return data;
  };
  return {
    async create(org: string, input: EmployeeInput) {
      const email = input.email?.trim() ?? '';
      if (!validEmail(email) || input.record !== undefined) throw new ApiError('invalid', 'Check the invitation fields.');
      return z.guid().parse(
        await rpc('create_employee_invitation', {
          p_organization_id: org,
          p_email: email,
          p_changes: employeeChanges(input),
        }),
      );
    },
    async pending(org: string) {
      return z.array(pending).parse(await rpc('pending_employee_invitations', { p_organization_id: org }));
    },
    async revoke(org: string, id: string) {
      await rpc('revoke_employee_invitation', { p_organization_id: org, p_id: id });
    },
    async mine() {
      return z.array(incoming).parse(await rpc('my_employee_invitations'));
    },
    async accept(token: string) {
      return z.guid().parse(await rpc('accept_employee_invitation', { p_token: token }));
    },
  };
}
